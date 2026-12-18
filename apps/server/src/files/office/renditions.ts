import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import { and, eq, inArray, lt, ne, or, sql } from 'drizzle-orm'
import * as Y from 'yjs'
import { fileExtension, importFormatForName, liveExtension, type FileRenditionFormat, type FileRenditionStatus, type OfficeDocKind } from '@pulpo/contracts'
import { db } from '../../database/client.js'
import { fileDocs, fileNodes, fileRenditions } from '../../database/schema.js'
import { officeRenderQueue } from '../../jobs.js'
import { AppError, notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { getBlobStore } from '../../storage/index.js'
import { resolveFileAccess, type FileNodeRow } from '../access.js'
import { readDocAsset } from '../doc-assets.js'
import { adapterOf, ydocFromState } from '../doc-kinds.js'
import { loadDocUpdate } from '../doc-store.js'
import { conversionFailureCode, isTransientConversionError, METAFILE_MAX_PIXELS, OFFICE_CONVERTER_MAX_INPUT_BYTES, officeConversionAvailable, requestOfficeConversion, TRANSIENT_CONVERSION_FAILURE_CODES } from './converter.js'

type RenditionRow = typeof fileRenditions.$inferSelect

/** Failed renditions are tried again after this long, in case the service or the file changed. */
const FAILED_RENDITION_RETENTION_MS = 86_400_000
/** A rendition still pending after this long lost its job (a worker restart); asking again requeues it. */
const STALE_PENDING_RENDITION_MS = 3_600_000
const DOC_RENDITION_RETENTION_MS = 7 * 86_400_000
/**
 * A rendition that failed because the service was busy, slow, or down (or hit an unexpected
 * runtime/storage error) is retried passively after this long, or immediately on an explicit
 * `?retry=1` subject to the shorter manual cooldown below.
 */
const TRANSIENT_FAILURE_RETRY_MS = 30_000
const MANUAL_RETRY_COOLDOWN_MS = 5_000
const manualRetryAt = new Map<string, number>()
/**
 * Spreadsheets can print to thousands of pages; their PDF previews stop here and say so
 * (`truncated`). Previews are for looking, the editor and downloads have the whole sheet.
 */
export const SHEET_PREVIEW_MAX_PAGES = 200
/** Uploaded Windows metafiles get PNG previews; they are pictures, not documents. */
const METAFILE_EXTENSIONS: ReadonlySet<string> = new Set(['.emf', '.wmf'])

export const RENDITION_CONTENT_TYPES: Readonly<Record<FileRenditionFormat, string>> = Object.freeze({
  pdf: 'application/pdf',
  png: 'image/png',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
})

export function renditionContentUrl(nodeId: string, format: FileRenditionFormat): string {
  return `/api/files/${nodeId}/rendition/${format}/content`
}

/** What a rendition of a node is made from, or why it cannot have one. */
type RenditionSource =
  | { kind: 'blob'; checksum: string; from: string; objectKey: string; sizeBytes: number; docKind: OfficeDocKind | null }
  | { kind: 'doc'; checksum: string; state: Uint8Array; docKind: OfficeDocKind }
  | { unavailable: string; code: string }

/**
 * The digest a live document's renditions are keyed by: its state vector (every insertion) and
 * delete set (every deletion), which together identify its content. Unlike the stored bytes they
 * stay the same when compaction re-encodes an unchanged document, so compacting does not make
 * every preview stale.
 */
export function docRenditionChecksum(state: Uint8Array): string {
  const stateVector = Y.encodeStateVectorFromUpdate(state)
  const deletions = Y.diffUpdate(state, stateVector)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(stateVector.byteLength)
  return `doc-${createHash('sha256').update(length).update(stateVector).update(deletions).digest('base64url')}`
}

/**
 * Uploads in a format the conversion service reads get PDF previews, thumbnails, and (legacy and
 * OpenDocument files) their kind's Office format. Live documents get PDFs and thumbnails of their
 * native export once their kind has a codec.
 */
async function renditionSource(node: FileNodeRow, format: FileRenditionFormat): Promise<RenditionSource> {
  if (node.kind === 'blob') {
    const extension = fileExtension(node.name)
    if (METAFILE_EXTENSIONS.has(extension) && node.objectKey) {
      if (format !== 'png') return { unavailable: `Pictures cannot be converted to .${format}`, code: 'office_conversion_unsupported' }
      if (node.sizeBytes > OFFICE_CONVERTER_MAX_INPUT_BYTES) return { unavailable: 'This file is too large to preview', code: 'office_file_too_large' }
      if (!node.checksum) return { unavailable: 'This file has no checksum yet', code: 'file_not_ready' }
      return { kind: 'blob', checksum: node.checksum, from: extension.slice(1), objectKey: node.objectKey, sizeBytes: node.sizeBytes, docKind: null }
    }
    const importFormat = importFormatForName(node.name)
    if (!importFormat || !node.objectKey) return { unavailable: 'Pulpo cannot make previews of this kind of file', code: 'office_conversion_unsupported' }
    // Delimited text is shown as text; the converter does not read it.
    if (importFormat.delimited) return { unavailable: 'Previews of this kind of file are made by the app', code: 'office_conversion_unsupported' }
    if ((format === 'docx' || format === 'xlsx' || format === 'pptx') && (`.${format}` !== liveExtension(importFormat.kind) || importFormat.extension === `.${format}`)) {
      return { unavailable: `This file cannot be converted to .${format}`, code: 'office_conversion_unsupported' }
    }
    if (node.sizeBytes > OFFICE_CONVERTER_MAX_INPUT_BYTES) return { unavailable: 'This file is too large to preview', code: 'office_file_too_large' }
    if (!node.checksum) return { unavailable: 'This file has no checksum yet', code: 'file_not_ready' }
    return { kind: 'blob', checksum: node.checksum, from: importFormat.extension.slice(1), objectKey: node.objectKey, sizeBytes: node.sizeBytes, docKind: importFormat.kind }
  }
  if (node.kind === 'doc') {
    if (format !== 'pdf' && format !== 'png') return { unavailable: `Live documents are not converted to .${format}`, code: 'office_conversion_unsupported' }
    const adapter = adapterOf(node)
    if (adapter.kind === 'markdown' || !adapter.exportFile) return { unavailable: 'Previews of this kind of document are not available yet', code: 'office_codec_unavailable' }
    const state = await loadDocUpdate(node.id)
    return { kind: 'doc', checksum: docRenditionChecksum(state), state, docKind: adapter.kind }
  }
  return { unavailable: 'Only files and documents have previews', code: 'office_conversion_unsupported' }
}

async function deleteRenditions(rows: Array<Pick<RenditionRow, 'id' | 'objectKey'>>): Promise<void> {
  if (!rows.length) return
  // Rows first: a reader never finds a row whose object is gone; a leftover object is unreachable.
  await db.delete(fileRenditions).where(inArray(fileRenditions.id, rows.map((row) => row.id)))
  for (const row of rows) if (row.objectKey) await getBlobStore().delete(row.objectKey).catch(() => undefined)
}

async function enqueueRendition(id: string): Promise<void> {
  const jobId = `render-${id}`
  // Clear any leftover failed job with this deterministic id so BullMQ does not silently drop re-enqueueing.
  if (typeof officeRenderQueue.getJob === 'function') {
    const existing = await officeRenderQueue.getJob(jobId)
    if (existing && await existing.getState() === 'failed') await existing.remove().catch(() => undefined)
  }
  await officeRenderQueue.add('render', { renditionId: id }, { jobId })
}

function statusOf(row: RenditionRow, retryAfterSeconds?: number): FileRenditionStatus {
  if (row.status === 'ready') return { status: 'ready', url: renditionContentUrl(row.nodeId, row.format as FileRenditionFormat), ...row.truncated ? { truncated: true } : {} }
  if (row.status === 'failed') {
    const code = row.error ? conversionFailureCode(row.error) : undefined
    return {
      status: 'failed',
      ...row.error ? { error: row.error } : {},
      ...code ? { code } : {},
      ...retryAfterSeconds ? { retryAfterSeconds } : {},
    }
  }
  return { status: 'pending' }
}

/**
 * Whether a failed rendition may succeed if tried again: a passing converter outage/busy/timeout
 * or an unexpected runtime/storage error (no known permanent `office_*` code). Matches the web
 * client's retryability rule so "Try again" never silently no-ops.
 */
function isRetryableFailure(row: RenditionRow): boolean {
  const code = row.error ? conversionFailureCode(row.error) : undefined
  return code === undefined || TRANSIENT_CONVERSION_FAILURE_CODES.has(code)
}

function recordManualRetry(id: string, now: number): void {
  if (manualRetryAt.size > 1_000) {
    for (const [key, timestamp] of manualRetryAt) {
      if (now - timestamp >= MANUAL_RETRY_COOLDOWN_MS) manualRetryAt.delete(key)
    }
  }
  manualRetryAt.set(id, now)
}

/** Whether a failed rendition should be queued again now, or how long an explicit retry must wait. */
function retriesNow(row: RenditionRow, options: { retry?: boolean; now?: number } = {}): { retry: boolean; retryAfterSeconds?: number } {
  if (!isRetryableFailure(row)) return { retry: false }
  const now = options.now ?? Date.now()
  if (options.retry) {
    const previous = manualRetryAt.get(row.id)
    if (previous !== undefined && now - previous < MANUAL_RETRY_COOLDOWN_MS) {
      return { retry: false, retryAfterSeconds: Math.max(1, Math.ceil((MANUAL_RETRY_COOLDOWN_MS - (now - previous)) / 1_000)) }
    }
    return { retry: true }
  }
  return { retry: now - row.updatedAt.getTime() >= TRANSIENT_FAILURE_RETRY_MS }
}

async function liveNodeForRendition(userId: string, nodeId: string): Promise<FileNodeRow> {
  const access = await resolveFileAccess(db, userId, nodeId)
  if (!access || access.node.status !== 'ready') throw notFound('File')
  return access.node
}

/**
 * `GET /api/files/:id/rendition?format=`: the rendition of the item's current content, queued
 * when missing. Renditions of earlier contents are dropped on the way.
 */
export async function renditionStatus(userId: string, nodeId: string, format: FileRenditionFormat, options: { retry?: boolean } = {}): Promise<FileRenditionStatus> {
  const node = await liveNodeForRendition(userId, nodeId)
  const source = await renditionSource(node, format)
  if ('unavailable' in source) return { status: 'unavailable', error: source.unavailable, code: source.code }
  if (!officeConversionAvailable()) {
    return { status: 'unavailable', error: 'Previews of this file need the Office conversion service, which this server does not have', code: 'office_converter_unavailable' }
  }
  const stale = await db.select({ id: fileRenditions.id, objectKey: fileRenditions.objectKey }).from(fileRenditions)
    .where(and(eq(fileRenditions.nodeId, nodeId), ne(fileRenditions.sourceChecksum, source.checksum)))
  await deleteRenditions(stale)
  const [existing] = await db.select().from(fileRenditions).where(and(
    eq(fileRenditions.nodeId, nodeId), eq(fileRenditions.sourceChecksum, source.checksum), eq(fileRenditions.format, format),
  )).limit(1)
  if (existing) {
    // Queued again when its job was lost; BullMQ keeps one job per id while it waits or runs.
    if (existing.status === 'pending') await enqueueRendition(existing.id)
    if (existing.status === 'failed') {
      const now = Date.now()
      const decision = retriesNow(existing, { retry: options.retry, now })
      if (decision.retry) {
        const [retried] = await db.update(fileRenditions).set({ status: 'pending', error: null, updatedAt: new Date() })
          .where(and(eq(fileRenditions.id, existing.id), eq(fileRenditions.status, 'failed'))).returning()
        if (retried) {
          if (options.retry) recordManualRetry(retried.id, now)
          await enqueueRendition(retried.id)
          return statusOf(retried)
        }
      }
      return statusOf(existing, decision.retryAfterSeconds)
    }
    return statusOf(existing)
  }
  const [created] = await db.insert(fileRenditions).values({
    id: newId(), nodeId, userId, sourceChecksum: source.checksum, format, status: 'pending',
  }).onConflictDoNothing().returning()
  if (created) {
    await enqueueRendition(created.id)
    return statusOf(created)
  }
  // Another request created it meanwhile.
  const [raced] = await db.select().from(fileRenditions).where(and(
    eq(fileRenditions.nodeId, nodeId), eq(fileRenditions.sourceChecksum, source.checksum), eq(fileRenditions.format, format),
  )).limit(1)
  return raced ? statusOf(raced) : { status: 'pending' }
}

/** A ready rendition of the item's current content, for streaming it. */
export async function readyRendition(userId: string, nodeId: string, format: FileRenditionFormat): Promise<{ node: FileNodeRow; row: RenditionRow & { objectKey: string } }> {
  const node = await liveNodeForRendition(userId, nodeId)
  const source = await renditionSource(node, format)
  if ('unavailable' in source) throw notFound('Rendition')
  const row = await readyRenditionFor(nodeId, source.checksum, format)
  if (!row) throw notFound('Rendition')
  return { node, row }
}

/** A ready rendition of exactly this source content, if one was made. */
export async function readyRenditionFor(nodeId: string, sourceChecksum: string, format: FileRenditionFormat): Promise<(RenditionRow & { objectKey: string }) | null> {
  const [row] = await db.select().from(fileRenditions).where(and(
    eq(fileRenditions.nodeId, nodeId), eq(fileRenditions.sourceChecksum, sourceChecksum),
    eq(fileRenditions.format, format), eq(fileRenditions.status, 'ready'),
  )).limit(1)
  return row?.objectKey ? { ...row, objectKey: row.objectKey } : null
}

async function readObject(key: string, maxBytes: number): Promise<Uint8Array> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of await getBlobStore().getStream(key) as Readable) {
    const buffer = Buffer.from(chunk as Uint8Array)
    size += buffer.byteLength
    if (size > maxBytes) throw new AppError(413, 'office_file_too_large', 'This file is too large to convert')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

/** The bytes the conversion service starts from, and their format. */
async function sourceBytes(node: FileNodeRow, source: Exclude<RenditionSource, { unavailable: string }>): Promise<{ bytes: Uint8Array; from: string }> {
  if (source.kind === 'blob') return { bytes: await readObject(source.objectKey, OFFICE_CONVERTER_MAX_INPUT_BYTES), from: source.from }
  const adapter = adapterOf(node)
  const exported = await adapter.exportFile!(ydocFromState(source.state), {
    nodeId: node.id, name: node.name, forConversion: true, format: liveExtension(adapter.kind).slice(1) as 'docx' | 'xlsx' | 'pptx',
    readAsset: (sha256) => readDocAsset(node.id, sha256),
  })
  return { bytes: exported.bytes, from: exported.extension.replace(/^\./, '') }
}

function failureMessage(error: unknown): string {
  return error instanceof AppError ? error.message : 'Making this preview failed'
}

/**
 * Worker (`office-render`): makes one rendition. Renditions whose item is gone or changed are
 * dropped. Busy or unreachable services are retried by the queue; on the last attempt, and for
 * every other failure (a damaged file, no conversion service), the rendition is marked failed so
 * clients stop waiting.
 */
export async function processRendition(renditionId: string, options: { finalAttempt: boolean }): Promise<void> {
  const [row] = await db.select().from(fileRenditions).where(eq(fileRenditions.id, renditionId)).limit(1)
  if (!row || row.status !== 'pending') return
  const [node] = await db.select().from(fileNodes).where(eq(fileNodes.id, row.nodeId)).limit(1)
  const source = node && node.status === 'ready' ? await renditionSource(node, row.format as FileRenditionFormat).catch(() => null) : null
  if (!node || !source || 'unavailable' in source || source.checksum !== row.sourceChecksum) {
    await deleteRenditions([row])
    return
  }
  const objectKey = `users/${row.userId}/files/renditions/${row.id}`
  let stored = false
  try {
    const input = await sourceBytes(node, source)
    const format = row.format as FileRenditionFormat
    const result = await requestOfficeConversion({
      bytes: input.bytes, from: input.from, to: format,
      ...format === 'pdf' && source.docKind === 'spreadsheet' ? { maxPages: SHEET_PREVIEW_MAX_PAGES } : {},
      ...source.docKind === null ? { maxPixels: METAFILE_MAX_PIXELS } : {},
    })
    const output = result.bytes
    await getBlobStore().put(objectKey, output, { contentType: RENDITION_CONTENT_TYPES[format], contentLength: output.byteLength })
    stored = true
    const [ready] = await db.update(fileRenditions).set({ status: 'ready', objectKey, sizeBytes: output.byteLength, truncated: result.truncated, error: null, updatedAt: new Date() })
      .where(and(eq(fileRenditions.id, row.id), eq(fileRenditions.status, 'pending'))).returning({ id: fileRenditions.id })
    // Dropped meanwhile (the file changed or was deleted): the object has no row to find it by.
    if (!ready) await getBlobStore().delete(objectKey).catch(() => undefined)
  } catch (error) {
    if (stored) await getBlobStore().delete(objectKey).catch(() => undefined)
    if (isTransientConversionError(error) && !options.finalAttempt) throw error
    console.error(JSON.stringify({ level: 'error', event: 'files.rendition_failed', renditionId, format: row.format, error: error instanceof Error ? error.message : String(error) }))
    await db.update(fileRenditions).set({ status: 'failed', error: failureMessage(error).slice(0, 500), updatedAt: new Date() })
      .where(and(eq(fileRenditions.id, row.id), eq(fileRenditions.status, 'pending')))
  }
}

/**
 * Maintenance: drops renditions of contents their item no longer has (an upload replaced, a
 * document edited since, or an upload turned into a live document), failed ones past a day so
 * they can be tried again, and pending ones whose job was lost. Readers never see stale ones in
 * the meantime: they only take renditions whose source checksum matches the current content.
 * `scope.userId` limits a run to one account's renditions (suites sharing a database).
 */
export async function cleanupRenditions(now = new Date(), scope: { userId?: string } = {}): Promise<number> {
  const rows = await db.select({ id: fileRenditions.id, objectKey: fileRenditions.objectKey }).from(fileRenditions)
    .innerJoin(fileNodes, eq(fileNodes.id, fileRenditions.nodeId))
    .leftJoin(fileDocs, eq(fileDocs.nodeId, fileRenditions.nodeId))
    .where(and(scope.userId ? eq(fileRenditions.userId, scope.userId) : undefined, or(
      and(eq(fileNodes.kind, 'blob'), sql`${fileNodes.checksum} is distinct from ${fileRenditions.sourceChecksum}`),
      // A live document's renditions follow its edits: ones made before its last edit are of an
      // older state, and ones nobody asked for in a week are dropped.
      and(eq(fileNodes.kind, 'doc'), or(
        sql`${fileRenditions.sourceChecksum} not like 'doc-%'`,
        lt(fileRenditions.createdAt, fileDocs.lastEditedAt),
        lt(fileRenditions.updatedAt, new Date(now.getTime() - DOC_RENDITION_RETENTION_MS)),
      )),
      and(eq(fileRenditions.status, 'failed'), lt(fileRenditions.updatedAt, new Date(now.getTime() - FAILED_RENDITION_RETENTION_MS))),
      and(eq(fileRenditions.status, 'pending'), lt(fileRenditions.updatedAt, new Date(now.getTime() - STALE_PENDING_RENDITION_MS))),
    ))).limit(500)
  await deleteRenditions(rows)
  return rows.length
}

