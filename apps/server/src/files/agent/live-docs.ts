/**
 * Unified live-document operations for `pulpo files` (`cat`, `grep`, `pull`, `push`, undo/redo):
 * content sniffing, proposed-view text projection with selectors, canonical model hashing,
 * proposed-view OOXML export, and lock-free import preparation.
 */
import { createHash } from 'node:crypto'
import * as Y from 'yjs'
import {
  DOC_KIND_MIME,
  importFormatForName,
  liveExtension,
  type DocKind,
  type OfficeDocKind,
} from '@pulpo/contracts'
import { docJSONToMarkdown, docView, ydocToNode } from '@pulpo/client-core/doc-schema'
import {
  documentAssetReferences,
  documentModelHash,
  documentProposedModel,
  documentToText,
  readDocumentModel,
  writeDocumentModel,
  type DocumentModel,
} from '@pulpo/office/document'
import { readZip, ZipError } from '@pulpo/office/ooxml'
import {
  deckAssetDigests,
  deckProjection,
  modelHash as deckModelHash,
  readDeck,
  slideProjection,
  type Deck,
} from '@pulpo/office/presentation'
import {
  ProjectionRangeError,
  modelHash as workbookModelHash,
  projectWorkbook,
  workbookSnapshot,
  type WorkbookSnapshot,
} from '@pulpo/office/spreadsheet'
import { db } from '../../database/client.js'
import { AppError } from '../../lib/errors.js'
import type { FileNodeRow } from '../access.js'
import { readDocAsset } from '../doc-assets.js'
import { assertUpdateRoots, deriveDocText, docAdapter, docKindOf, type DocImportAsset } from '../doc-kinds.js'
import { loadYDoc } from '../doc-store.js'
import { computeWorkbookValues } from '../office/codecs/spreadsheet.js'
import type { CommandContext } from './command-context.js'
import { docFromJSON, markdownVersion, proposedMarkdown, readProposedMarkdown } from './docs.js'
import { FilesCommandError, modeFor } from './scope.js'
import { loadDocSnapshot, pendingDocProposal } from './versions.js'

export interface CatSelectors {
  sheet?: string
  range?: string
  slide?: number
}

const TOOL_BY_KIND: Record<OfficeDocKind, string> = {
  document: 'python-docx',
  spreadsheet: 'openpyxl',
  presentation: 'python-pptx',
}

const KIND_NOUN: Record<OfficeDocKind, string> = {
  document: 'Word document (.docx)',
  spreadsheet: 'Excel spreadsheet (.xlsx)',
  presentation: 'PowerPoint presentation (.pptx)',
}

const OOXML_MARKERS: Record<OfficeDocKind, { part: string; contentType: string }> = {
  document: { part: 'word/document.xml', contentType: 'wordprocessingml.document.main' },
  spreadsheet: { part: 'xl/workbook.xml', contentType: 'spreadsheetml.sheet.main' },
  presentation: { part: 'ppt/presentation.xml', contentType: 'presentationml.presentation.main' },
}

function isZipMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)
}

function isOle2Magic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 8
    && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
    && bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1
}

function looksLikePlainText(bytes: Uint8Array): boolean {
  if (!bytes.byteLength) return true
  const sample = bytes.subarray(0, Math.min(4096, bytes.byteLength))
  for (const byte of sample) if (byte === 0) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample)
    return true
  } catch {
    return false
  }
}

/**
 * Validates that `bytes` is a valid OOXML package of the expected Office kind before parsing,
 * returning clear, actionable instructions when text, a legacy binary format, or another Office
 * family was pushed by mistake.
 */
export function sniffOfficeBytes(bytes: Uint8Array, kind: OfficeDocKind, path: string): void {
  const ext = liveExtension(kind)
  const tool = TOOL_BY_KIND[kind]
  if (!bytes.byteLength) {
    throw new FilesCommandError(`"${path}" is empty; edit the pulled ${ext} file with ${tool} instead of writing an empty file`)
  }
  if (isOle2Magic(bytes)) {
    throw new FilesCommandError(`"${path}" looks like a legacy binary or password-protected Office file, not a valid ${ext}. Pull the live file and edit it with ${tool}`)
  }
  if (!isZipMagic(bytes)) {
    if (looksLikePlainText(bytes)) {
      throw new FilesCommandError(`"${path}" is a live ${KIND_NOUN[kind]}, not a plain text or Markdown file. Pull it and edit the ${ext} file with ${tool} instead of writing text into it`)
    }
    throw new FilesCommandError(`"${path}" is not a valid ${ext} file (not a ZIP archive). Pull the live file and edit it with ${tool}`)
  }
  let zip
  try {
    zip = readZip(bytes, { maxTotalBytes: 150 * 1024 * 1024, maxEntryBytes: 64 * 1024 * 1024 })
  } catch (error) {
    if (error instanceof ZipError) {
      throw new FilesCommandError(`"${path}" could not be read as a ${ext} file (${error.message})`)
    }
    throw new FilesCommandError(`"${path}" is not a valid ${ext} archive`)
  }
  if (!zip.has('[Content_Types].xml')) {
    throw new FilesCommandError(`"${path}" is a ZIP archive, not a valid ${ext} Office document (missing [Content_Types].xml)`)
  }
  const contentTypes = zip.readText('[Content_Types].xml') ?? ''
  const expected = OOXML_MARKERS[kind]
  if (zip.has(expected.part) || contentTypes.includes(expected.contentType)) return

  for (const other of ['document', 'spreadsheet', 'presentation'] as const) {
    if (other === kind) continue
    const marker = OOXML_MARKERS[other]
    if (zip.has(marker.part) || contentTypes.includes(marker.contentType)) {
      throw new FilesCommandError(`"${path}" contains a ${KIND_NOUN[other]}, not a ${KIND_NOUN[kind]}`)
    }
  }
  throw new FilesCommandError(`"${path}" is not a valid ${KIND_NOUN[kind]} (missing ${expected.part})`)
}

/** Loads the proposed `WorkbookSnapshot` for this chat (pending proposal in Suggest mode, else live). */
export async function loadAgentWorkbookSnapshot(
  ctx: Pick<CommandContext, 'chatId' | 'scope'>,
  node: Pick<FileNodeRow, 'id'>,
): Promise<WorkbookSnapshot> {
  const proposal = await pendingDocProposal(db, ctx.chatId, node.id)
  if (proposal && await modeFor(ctx.scope, node.id) === 'suggest') {
    try {
      return await loadDocSnapshot<WorkbookSnapshot>(proposal.after.snapshot.objectKey, { expectedChecksum: proposal.after.snapshot.checksum })
    } catch {
      // Fall back to live doc if snapshot is missing.
    }
  }
  const ydoc = await loadYDoc(node.id)
  try {
    return workbookSnapshot(ydoc)
  } finally {
    ydoc.destroy()
  }
}

/** Loads the proposed `Deck` for this chat (pending proposal in Suggest mode, else live). */
export async function loadAgentDeck(
  ctx: Pick<CommandContext, 'chatId' | 'scope'>,
  node: Pick<FileNodeRow, 'id'>,
): Promise<Deck> {
  const proposal = await pendingDocProposal(db, ctx.chatId, node.id)
  if (proposal && await modeFor(ctx.scope, node.id) === 'suggest') {
    try {
      return await loadDocSnapshot<Deck>(proposal.after.snapshot.objectKey, { expectedChecksum: proposal.after.snapshot.checksum })
    } catch {
      // Fall back to live doc if snapshot is missing.
    }
  }
  const ydoc = await loadYDoc(node.id)
  try {
    return readDeck(ydoc)
  } finally {
    ydoc.destroy()
  }
}

/** Formats a spreadsheet snapshot with server-side headless formula evaluation and number formatting. */
async function formatWorkbookProjection(snapshot: WorkbookSnapshot, selectors?: { sheet?: string; range?: string }): Promise<string> {
  if (!snapshot.sheets.length) return ''
  const values = await computeWorkbookValues(snapshot)
  const hasFormats = Object.values(snapshot.styles).some((style) => style.numFmt)
  const formatFn = hasFormats ? (await import('@pulpo/office/spreadsheet/formula/helpers')).formatNumber : undefined
  const date1904 = snapshot.calc.date1904
  const format = formatFn ? (value: number, numFmt: string) => formatFn(value, numFmt, { date1904 }) : undefined
  try {
    const projected = projectWorkbook(snapshot, {
      sheet: selectors?.sheet,
      range: selectors?.range,
      values: values ?? undefined,
      format,
    })
    return projected.replace(
      /\[truncated: (\d+) more cells not shown; read a smaller range\]$/,
      '[truncated: $1 more cells not shown; narrow with --sheet <name> --range <A1:Z50>]',
    )
  } catch (error) {
    if (error instanceof ProjectionRangeError) {
      if (error.reason === 'unknown_sheet') {
        const names = snapshot.sheets.map((s) => `"${s.name}"`).join(', ')
        throw new FilesCommandError(`${error.message}. Available sheets: ${names}`)
      }
      throw new FilesCommandError(`${error.message}. Use an A1 range like A1:Z50 or 'Sheet1'!A1:F20`)
    }
    throw error
  }
}

/**
 * Reads a live document's proposed-view text projection for `cat` and `grep`, honoring optional
 * `--sheet`, `--range`, and `--slide` selectors.
 */
export async function readLiveDocText(
  ctx: Pick<CommandContext, 'chatId' | 'scope'>,
  node: Pick<FileNodeRow, 'id' | 'kind' | 'docKind'>,
  selectors?: CatSelectors,
): Promise<string> {
  const kind = docKindOf(node)!
  if ((selectors?.sheet !== undefined || selectors?.range !== undefined) && kind !== 'spreadsheet') {
    throw new FilesCommandError('--sheet and --range are only supported for live spreadsheets (.xlsx)')
  }
  if (selectors?.slide !== undefined && kind !== 'presentation') {
    throw new FilesCommandError('--slide is only supported for live presentations (.pptx)')
  }
  switch (kind) {
    case 'markdown':
      return readProposedMarkdown(node.id)
    case 'document': {
      const ydoc = await loadYDoc(node.id)
      try {
        return documentToText(ydoc, { view: 'proposed', headersFooters: true })
      } finally {
        ydoc.destroy()
      }
    }
    case 'spreadsheet': {
      const snapshot = await loadAgentWorkbookSnapshot(ctx, node)
      return formatWorkbookProjection(snapshot, selectors)
    }
    case 'presentation': {
      const deck = await loadAgentDeck(ctx, node)
      if (selectors?.slide !== undefined) {
        if (!deck.slides.length) throw new FilesCommandError('This presentation has no slides')
        if (selectors.slide < 1 || selectors.slide > deck.slides.length) {
          throw new FilesCommandError(`Slide ${selectors.slide} does not exist; this presentation has ${deck.slides.length} slide${deck.slides.length === 1 ? '' : 's'} (1–${deck.slides.length})`)
        }
        return slideProjection(deck.slides[selectors.slide - 1]!, selectors.slide)
      }
      return deckProjection(deck)
    }
  }
}

export interface PulledLiveDoc {
  bytes: Uint8Array
  version: string
  docKind: DocKind
}

/**
 * Exports a live document from its proposed view for `pulpo files pull`, computing BOTH the file
 * bytes and the canonical model version from the same loaded snapshot so they always match.
 */
export async function exportLiveDocForPull(
  ctx: Pick<CommandContext, 'chatId' | 'scope'>,
  node: Pick<FileNodeRow, 'id' | 'name' | 'kind' | 'docKind'>,
): Promise<PulledLiveDoc> {
  const kind = docKindOf(node)!
  const title = node.name.replace(/\.[^.]+$/, '') || node.name
  const readAsset = (sha256: string) => readDocAsset(node.id, sha256)

  switch (kind) {
    case 'markdown': {
      const markdown = await readProposedMarkdown(node.id)
      const bytes = Buffer.from(markdown && !markdown.endsWith('\n') ? `${markdown}\n` : markdown, 'utf8')
      return { bytes, version: markdownVersion(markdown), docKind: 'markdown' }
    }
    case 'document': {
      const ydoc = await loadYDoc(node.id)
      try {
        const proposed = documentProposedModel(readDocumentModel(ydoc))
        const version = documentModelHash(proposed, 'proposed')
        const { exportDocx } = await import('@pulpo/office/document/docx')
        const { bytes } = await exportDocx(proposed, { readAsset })
        return { bytes, version, docKind: 'document' }
      } finally {
        ydoc.destroy()
      }
    }
    case 'spreadsheet': {
      const snapshot = await loadAgentWorkbookSnapshot(ctx, node)
      const version = workbookModelHash(snapshot)
      const values = await computeWorkbookValues(snapshot) ?? undefined
      const { writeXlsx } = await import('@pulpo/office/spreadsheet/xlsx')
      const bytes = await writeXlsx(snapshot, { values, readAsset, title })
      return { bytes, version, docKind: 'spreadsheet' }
    }
    case 'presentation': {
      const deck = await loadAgentDeck(ctx, node)
      const version = deckModelHash(deck)
      const digests = [...deckAssetDigests(deck)]
      const assets = new Map<string, Uint8Array>()
      for (let start = 0; start < digests.length; start += 8) {
        const batch = digests.slice(start, start + 8)
        const loaded = await Promise.all(batch.map((sha) => readAsset(sha)))
        loaded.forEach((data, idx) => { if (data) assets.set(batch[idx]!, data) })
      }
      const { writePptx } = await import('@pulpo/office/presentation/pptx')
      const { bytes } = writePptx(deck, { assets, title })
      return { bytes, version, docKind: 'presentation' }
    }
  }
}

export type OfficeModel =
  | { kind: 'document'; model: DocumentModel }
  | { kind: 'spreadsheet'; model: WorkbookSnapshot }
  | { kind: 'presentation'; model: Deck }

export interface PreparedOfficeImport {
  kind: OfficeDocKind
  model: DocumentModel | WorkbookSnapshot | Deck
  update: Uint8Array
  state: Uint8Array
  text: string
  assets: DocImportAsset[]
  assetDigests: string[]
  proposedVersion: string
  stateHash: string
}

/**
 * Sniffs, parses, validates, and extracts assets from pushed Office bytes **outside** any Files
 * advisory lock or database transaction.
 */
export async function prepareOfficeImport(
  kind: OfficeDocKind,
  bytes: Uint8Array,
  name: string,
  signal?: AbortSignal,
): Promise<PreparedOfficeImport> {
  sniffOfficeBytes(bytes, kind, name)
  const adapter = docAdapter(kind)
  if (!adapter.importFile) {
    throw new FilesCommandError(`Importing ${KIND_NOUN[kind]} files is not available on this server`)
  }
  const format = importFormatForName(name) ?? importFormatForName(`file${liveExtension(kind)}`)!
  let imported
  try {
    imported = await adapter.importFile(bytes, { name, format, converted: false, signal })
  } catch (error) {
    if (error instanceof FilesCommandError) throw error
    if (error instanceof AppError) {
      if (error.code === 'office_file_too_large') {
        throw new FilesCommandError(`"${name}" is too large to edit live; push it as an uploaded file under another name`)
      }
      throw new FilesCommandError(error.message)
    }
    throw new FilesCommandError(`Could not parse "${name}" as a ${KIND_NOUN[kind]}: ${error instanceof Error ? error.message : String(error)}`)
  }
  assertUpdateRoots(kind, imported.update)
  const ydoc = new Y.Doc()
  try {
    Y.applyUpdate(ydoc, imported.update)
    const state = Y.encodeStateAsUpdate(ydoc)
    if (state.byteLength > adapter.maxStateBytes) {
      throw new FilesCommandError(`"${name}" is too large to edit live; push it as an uploaded file under another name`)
    }
    const text = deriveDocText(kind, ydoc)
    if (kind === 'document') {
      const model = readDocumentModel(ydoc)
      return {
        kind,
        model,
        update: imported.update,
        state,
        text,
        assets: imported.assets,
        assetDigests: [...documentAssetReferences(model)].sort(),
        proposedVersion: documentModelHash(model, 'proposed'),
        stateHash: documentModelHash(model, 'full'),
      }
    }
    if (kind === 'spreadsheet') {
      const model = workbookSnapshot(ydoc)
      const hash = workbookModelHash(model)
      return {
        kind,
        model,
        update: imported.update,
        state,
        text,
        assets: imported.assets,
        assetDigests: [...(adapter.referencedAssets?.(ydoc) ?? [])].sort(),
        proposedVersion: hash,
        stateHash: hash,
      }
    }
    const model = readDeck(ydoc)
    const hash = deckModelHash(model)
    return {
      kind,
      model,
      update: imported.update,
      state,
      text,
      assets: imported.assets,
      assetDigests: [...deckAssetDigests(model)].sort(),
      proposedVersion: hash,
      stateHash: hash,
    }
  } finally {
    ydoc.destroy()
  }
}

/** Canonical state hash of a live `Y.Doc` (including suggestions), for undo/redo conflict checks. */
export function liveDocStateHash(kind: DocKind, ydoc: Y.Doc): string {
  switch (kind) {
    case 'markdown':
      return createHash('sha256').update(JSON.stringify(ydocToNode(ydoc).toJSON())).digest('hex')
    case 'document':
      return documentModelHash(readDocumentModel(ydoc), 'full')
    case 'spreadsheet':
      return workbookModelHash(ydoc)
    case 'presentation':
      return deckModelHash(readDeck(ydoc))
  }
}

/** Extracts the plain serializable model payload from a live `Y.Doc` for compressed undo snapshots. */
export function liveDocSnapshotPayload(kind: DocKind, ydoc: Y.Doc): unknown {
  switch (kind) {
    case 'markdown':
      return ydocToNode(ydoc).toJSON()
    case 'document':
      return readDocumentModel(ydoc)
    case 'spreadsheet':
      return workbookSnapshot(ydoc)
    case 'presentation':
      return readDeck(ydoc)
  }
}

/** Asset SHA-256 digests referenced by a live Office `Y.Doc`, kept in change rows so asset GC retains them. */
export function liveDocAssetDigests(kind: DocKind, ydoc: Y.Doc): string[] {
  if (kind === 'markdown') return []
  return [...(docAdapter(kind).referencedAssets?.(ydoc) ?? [])].sort()
}

/** Readable text projection from a live `Y.Doc` (for undo/redo conflict dialogs). */
export function liveDocConflictText(kind: DocKind, ydoc: Y.Doc): string {
  switch (kind) {
    case 'markdown':
      return proposedMarkdown(ydocToNode(ydoc))
    case 'document':
      return documentToText(ydoc, { view: 'proposed' })
    case 'spreadsheet':
      return projectWorkbook(workbookSnapshot(ydoc))
    case 'presentation':
      return deckProjection(readDeck(ydoc))
  }
}

/** Readable text projection from a stored snapshot payload (for undo/redo conflict dialogs). */
export function snapshotConflictText(kind: DocKind, payload: unknown): string {
  switch (kind) {
    case 'markdown':
      return docJSONToMarkdown(docView(docFromJSON(payload), 'proposed').toJSON())
    case 'document': {
      const ydoc = new Y.Doc()
      try {
        writeDocumentModel(ydoc, payload as DocumentModel)
        return documentToText(ydoc, { view: 'proposed' })
      } finally {
        ydoc.destroy()
      }
    }
    case 'spreadsheet':
      return projectWorkbook(payload as WorkbookSnapshot)
    case 'presentation':
      return deckProjection(payload as Deck)
  }
}

export function officeMimeType(kind: DocKind): string {
  return DOC_KIND_MIME[kind]
}
