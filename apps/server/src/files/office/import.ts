import type { Readable } from 'node:stream'
import { and, eq, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import {
  importFormatForName,
  liveExtension,
  liveNameFor,
  nextAvailableName,
  type DocImportFormat,
  type FileImportPreview,
  type FileImportResult,
  type ImportOfficeFile,
  type OfficeDocKind,
  type OfficeImportIssue,
} from '@pulpo/contracts'
import { db } from '../../database/client.js'
import { fileDocAssets, fileDocs, fileNodes, fileRenditions, fileVersions } from '../../database/schema.js'
import { AppError, notFound } from '../../lib/errors.js'
import { getBlobStore } from '../../storage/index.js'
import { resolveFileAccess, type FileNodeRow } from '../access.js'
import { deleteObjectKeys, storeImportedAssets } from '../doc-assets.js'
import { assertUpdateRoots, deriveDocText, docAdapter, docKindOf, officeCodecUnavailable, storedDocKind, type DocImportResult } from '../doc-kinds.js'
import { docTooLarge } from '../doc-state.js'
import { liveSiblingNames, mutateFileTree, toFileNode } from '../tree-service.js'
import { convertOfficeFile, OFFICE_CONVERTER_MAX_INPUT_BYTES, officeConversionAvailable, officeConverterUnavailable } from './converter.js'

/** Uploads larger than this stay read-only files: parsing them would hold too much in memory. */
export const MAX_OFFICE_IMPORT_BYTES = OFFICE_CONVERTER_MAX_INPUT_BYTES

const notImportable = () => new AppError(400, 'file_not_importable', 'This kind of file cannot be edited in Pulpo')
const fileChanged = () => new AppError(409, 'file_changed', 'This file changed since it was checked; review it again before editing')

/** An uploaded file that can become a live document, with what it would become. */
interface ImportPlan {
  node: FileNodeRow
  format: DocImportFormat
  kind: OfficeDocKind
  targetName: string
}

/** The import's own notes, before the codec's: renaming, converting, macros, templates, CSV. */
function formatIssues(plan: ImportPlan): OfficeImportIssue[] {
  const issues: OfficeImportIssue[] = []
  if (plan.targetName !== plan.node.name) issues.push({ code: 'renamed', message: `The file will be renamed to "${plan.targetName}"` })
  if (plan.format.needsConverter) issues.push({ code: 'converted', message: `The ${plan.format.extension} file will be converted to ${liveExtension(plan.kind)} first` })
  if (plan.format.macroEnabled) issues.push({ code: 'macros_removed', message: 'Macros in this file will be removed' })
  if (plan.format.template) issues.push({ code: 'template', message: 'This template will become an ordinary file' })
  if (plan.format.delimited) issues.push({ code: 'delimited', message: 'The text will become one sheet; delimited files have no formatting, formulas, or other sheets' })
  return issues
}

/** Issues from both sources, the first of each code kept. */
function mergeIssues(...lists: OfficeImportIssue[][]): OfficeImportIssue[] {
  const seen = new Set<string>()
  return lists.flat().filter((issue) => !seen.has(issue.code) && Boolean(seen.add(issue.code)))
}

/**
 * Checks that an upload can be imported here, before any bytes are read: an importable,
 * ready file of a size we parse, whose kind has a codec, and the conversion service when the
 * format needs one.
 */
async function importPlan(executor: typeof db, userId: string, nodeId: string): Promise<ImportPlan> {
  const access = await resolveFileAccess(executor, userId, nodeId)
  if (!access || access.node.trashedAt || access.node.status !== 'ready') throw notFound('File')
  const node = access.node
  if (node.kind !== 'blob' || !node.objectKey) throw notImportable()
  const format = importFormatForName(node.name)
  if (!format) throw notImportable()
  if (node.sizeBytes > MAX_OFFICE_IMPORT_BYTES) throw new AppError(413, 'file_too_large_to_edit', 'This file is too large to edit')
  // Legacy and OpenDocument files go through the conversion service before the codec reads them.
  if (format.needsConverter && !officeConversionAvailable()) throw officeConverterUnavailable()
  if (!docAdapter(format.kind).importFile) throw officeCodecUnavailable(format.kind, 'import')
  const desired = liveNameFor(format.kind, node.name)
  const targetName = desired === node.name ? desired : nextAvailableName(desired, await liveSiblingNames(executor, userId, node.parentId, node.id))
  return { node, format, kind: format.kind, targetName }
}

async function readUpload(node: FileNodeRow): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of await getBlobStore().getStream(node.objectKey!) as Readable) {
    const buffer = Buffer.from(chunk as Uint8Array)
    size += buffer.byteLength
    if (size > MAX_OFFICE_IMPORT_BYTES) throw new AppError(413, 'file_too_large_to_edit', 'This file is too large to edit')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/**
 * Runs the import outside any lock: reads the upload, converts legacy and OpenDocument formats
 * with the conversion service, and parses the result with the kind's codec. Stores nothing.
 */
async function runImport(plan: ImportPlan, options: { dryRun?: boolean; signal?: AbortSignal } = {}): Promise<{ result: DocImportResult; state: Uint8Array; text: string }> {
  const adapter = docAdapter(plan.kind)
  let bytes = await readUpload(plan.node)
  if (plan.format.needsConverter) {
    bytes = await convertOfficeFile({ bytes, from: plan.format.extension, to: liveExtension(plan.kind).slice(1) as 'docx' | 'xlsx' | 'pptx', signal: options.signal })
  }
  const result = await adapter.importFile!(bytes, {
    name: plan.node.name,
    format: plan.format,
    converted: plan.format.needsConverter,
    ...options.dryRun ? { dryRun: true } : {},
    ...options.signal ? { signal: options.signal } : {},
  })
  if (options.dryRun) return { result, state: new Uint8Array(), text: '' }
  assertUpdateRoots(plan.kind, result.update)
  const doc = new Y.Doc()
  try {
    Y.applyUpdate(doc, result.update)
    const state = Y.encodeStateAsUpdate(doc)
    if (state.byteLength > adapter.maxStateBytes) throw docTooLarge()
    return { result, state, text: deriveDocText(plan.kind, doc) }
  } finally {
    doc.destroy()
  }
}

/** `GET /api/files/:id/import-preview`: what Edit would do to an uploaded Office file, without changing it. */
export async function previewOfficeImport(userId: string, nodeId: string, signal?: AbortSignal): Promise<FileImportPreview> {
  const plan = await importPlan(db, userId, nodeId)
  const { result } = await runImport(plan, { dryRun: true, signal })
  return {
    kind: plan.kind,
    targetName: plan.targetName,
    needsConverter: plan.format.needsConverter,
    warnings: mergeIssues(formatIssues(plan), result.warnings),
    unsupported: mergeIssues(result.unsupported),
    summary: result.summary,
  }
}

/**
 * `POST /api/files/:id/import` (Edit): turns an uploaded Office file into a live document in
 * place, so links, shortcuts, and agent scopes keep working. The slow part (conversion and
 * parsing) runs first; a short tree transaction then swaps the node, after checking that it is
 * still the same upload. The upload is kept as the document's original version.
 */
export async function importOfficeFile(userId: string, nodeId: string, input: ImportOfficeFile, signal?: AbortSignal): Promise<FileImportResult> {
  const existing = (await resolveFileAccess(db, userId, nodeId))?.node
  // Edit on a document that is already live (a retried request) changes nothing.
  if (existing && !existing.trashedAt && existing.kind === 'doc' && docKindOf(existing) !== 'markdown') {
    return { node: toFileNode(existing), warnings: [], unsupported: [] }
  }
  const plan = await importPlan(db, userId, nodeId)
  if (input.expectedChecksum !== undefined && input.expectedChecksum !== plan.node.checksum) throw fileChanged()
  const { result, state, text } = await runImport(plan, { signal })
  const assets = await storeImportedAssets(userId, nodeId, result.assets)
  const assetBytes = assets.reduce((total, asset) => total + asset.sizeBytes, 0)
  const adapter = docAdapter(plan.kind)
  let committed = false
  try {
    const swapped = await mutateFileTree(userId, async (tx) => {
      const current = (await resolveFileAccess(tx, userId, nodeId))?.node
      if (!current || current.trashedAt || current.status !== 'ready' || current.kind !== 'blob'
        || current.objectKey !== plan.node.objectKey || current.checksum !== plan.node.checksum || current.name !== plan.node.name) {
        throw fileChanged()
      }
      // The name was free when planned; someone may have taken it since.
      const name = plan.targetName === current.name ? current.name : nextAvailableName(plan.targetName, await liveSiblingNames(tx, userId, current.parentId, current.id))
      await tx.insert(fileVersions).values({
        objectKey: current.objectKey!, userId, nodeId, sizeBytes: current.sizeBytes, mimeType: current.mimeType,
        checksum: current.checksum, reason: 'original', name: current.name,
      })
      await tx.insert(fileDocs).values({ nodeId, state, stateBytes: state.byteLength, markdown: text, schemaVersion: adapter.schemaVersion })
      if (assets.length) await tx.insert(fileDocAssets).values(assets)
      // Previews of the upload are of a file that no longer exists as such.
      const renditions = await tx.delete(fileRenditions).where(eq(fileRenditions.nodeId, nodeId)).returning({ key: fileRenditions.objectKey })
      const [row] = await tx.update(fileNodes).set({
        kind: 'doc', docKind: storedDocKind(plan.kind), name, objectKey: null, checksum: null, mimeType: adapter.mimeType,
        sizeBytes: state.byteLength, revision: sql`${fileNodes.revision} + 1`, updatedAt: new Date(),
      }).where(and(eq(fileNodes.id, nodeId), eq(fileNodes.kind, 'blob'))).returning()
      return { row: row!, renditionKeys: renditions.flatMap((rendition) => rendition.key ?? []) }
    }, ['files', 'folders'], { reserveBytes: state.byteLength + assetBytes })
    committed = true
    await deleteObjectKeys(swapped.renditionKeys)
    return {
      node: toFileNode(swapped.row),
      warnings: mergeIssues(formatIssues(plan), result.warnings),
      unsupported: mergeIssues(result.unsupported),
    }
  } finally {
    if (!committed) await deleteObjectKeys(assets.map((asset) => asset.objectKey))
  }
}
