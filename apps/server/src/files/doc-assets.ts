import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import { and, asc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import type * as Y from 'yjs'
import type { FileDocAsset, FileDocAssetReservation, ReserveFileDocAsset } from '@pulpo/contracts'
import { canonicalUploadedMimeType } from '../attachments/policy.js'
import { attachmentUploadContentType } from '../attachments/routes.js'
import { withReservedStorage } from '../attachments/storage-quota.js'
import { inspectAttachmentStream } from '../attachments/streams.js'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import { fileChanges, fileDocAssets, fileDocs, fileNodes, fileVersions, users } from '../database/schema.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { getBlobStore } from '../storage/index.js'
import { resolveFileAccess, type FileNodeRow } from './access.js'
import { docKindOf, referencedAssetDigests, ydocFromState, type DocImportAsset } from './doc-kinds.js'
import { mergedDocState } from './doc-state.js'
import { loadYDoc } from './doc-store.js'
import { lockFileTree } from './tree-service.js'

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
export type FileDocAssetRow = typeof fileDocAssets.$inferSelect

/** Reserved assets whose bytes never arrived are dropped after this long. */
export const PENDING_DOC_ASSET_TTL_MS = 86_400_000
/** Assets a document stopped referring to stay this long after that, so undo in an open editor still finds them. */
export const UNREFERENCED_DOC_ASSET_RETENTION_MS = 7 * 86_400_000
/** Upload URLs for asset bytes stay valid this long. */
const ASSET_UPLOAD_URL_TTL_SECONDS = 900

/** Images browsers show safely inline; everything else is served as a download. */
const INLINE_ASSET_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** Under the account's Files prefix, so local uploads are routed through Files. */
export function docAssetKey(userId: string, assetId: string): string {
  return `users/${userId}/files/assets/${assetId}`
}

export function docAssetUrl(nodeId: string, sha256: string): string {
  return `/api/files/${nodeId}/assets/${sha256}`
}

export function toFileDocAsset(row: FileDocAssetRow): FileDocAsset {
  return {
    sha256: row.sha256,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    url: docAssetUrl(row.nodeId, row.sha256),
  }
}

/** How an asset is served: inline only for images that are what they say they are. */
export function docAssetResponseType(mimeType: string): { contentType: string; disposition: 'inline' | 'attachment' } {
  return INLINE_ASSET_TYPES.has(mimeType)
    ? { contentType: mimeType, disposition: 'inline' }
    : { contentType: 'application/octet-stream', disposition: 'attachment' }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** `type/subtype`, lowercase and without parameters; anything else is stored as opaque bytes. */
function normalizeMimeType(mimeType: string): string {
  const base = mimeType.split(';')[0]!.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/.test(base) ? base : 'application/octet-stream'
}

/** A live Office document of the account, inside or outside a transaction. */
async function assetDocument(executor: typeof db | DatabaseTransaction, userId: string, docId: string): Promise<FileNodeRow> {
  const access = await resolveFileAccess(executor, userId, docId)
  if (!access || access.node.kind !== 'doc' || access.node.trashedAt || access.node.status !== 'ready') throw notFound('Document')
  if (docKindOf(access.node) === 'markdown') {
    throw new AppError(400, 'file_doc_assets_unsupported', 'Markdown documents do not store images or other parts beside their text')
  }
  return access.node
}

async function findAsset(executor: typeof db | DatabaseTransaction, nodeId: string, sha256: string): Promise<FileDocAssetRow | undefined> {
  const [row] = await executor.select().from(fileDocAssets).where(and(eq(fileDocAssets.nodeId, nodeId), eq(fileDocAssets.sha256, sha256))).limit(1)
  return row
}

function uploadHeaders(mimeType: string): Record<string, string> {
  return { 'content-type': attachmentUploadContentType(getConfig().STORAGE_DRIVER, mimeType) }
}

/**
 * Reserves an asset for a document (`POST /api/files/:docId/assets`). Assets are addressed by
 * content: bytes the document already has come back without an upload URL, and a reservation
 * whose upload never finished gets a fresh URL. New ones reserve storage like uploads.
 */
export async function reserveDocAsset(userId: string, docId: string, input: ReserveFileDocAsset): Promise<FileDocAssetReservation> {
  const mimeType = normalizeMimeType(input.mimeType)
  const existing = await findAsset(db, docId, input.sha256)
  if (existing) {
    await assetDocument(db, userId, docId)
    if (existing.status === 'ready') return { asset: toFileDocAsset(existing), uploadUrl: null, uploadHeaders: {} }
    if (existing.sizeBytes !== input.sizeBytes) {
      throw new AppError(409, 'file_doc_asset_conflict', 'These bytes are already being uploaded with another size')
    }
    const uploadUrl = await getBlobStore().createUploadUrl(existing.objectKey, { contentType: existing.mimeType, contentLength: existing.sizeBytes }, ASSET_UPLOAD_URL_TTL_SECONDS)
    return { asset: toFileDocAsset(existing), uploadUrl, uploadHeaders: uploadHeaders(existing.mimeType) }
  }
  const id = newId()
  const objectKey = docAssetKey(userId, id)
  const row = await withReservedStorage(userId, input.sizeBytes, async (tx) => {
    // Do not mint upload URLs after deletion starts; acceptance waits for this short lock.
    const [owner] = await tx.select({ deleting: users.deletionRequestedAt }).from(users).where(eq(users.id, userId)).for('share')
    if (!owner || owner.deleting) throw new AppError(403, 'account_deleting', 'Account deletion has started')
    await lockFileTree(tx, userId)
    await assetDocument(tx, userId, docId)
    const [inserted] = await tx.insert(fileDocAssets).values({
      id, nodeId: docId, userId, sha256: input.sha256, objectKey, mimeType, sizeBytes: input.sizeBytes,
      width: input.width ?? null, height: input.height ?? null, status: 'pending',
    }).onConflictDoNothing().returning()
    return inserted ?? await findAsset(tx, docId, input.sha256)
  })
  if (!row) throw new AppError(409, 'file_doc_asset_conflict', 'This asset changed while it was reserved; try again')
  if (row.status === 'ready') return { asset: toFileDocAsset(row), uploadUrl: null, uploadHeaders: {} }
  const uploadUrl = await getBlobStore().createUploadUrl(row.objectKey, { contentType: row.mimeType, contentLength: row.sizeBytes }, ASSET_UPLOAD_URL_TTL_SECONDS)
  return { asset: toFileDocAsset(row), uploadUrl, uploadHeaders: uploadHeaders(row.mimeType) }
}

/** Drops a reservation whose bytes did not check out, releasing its storage. */
async function dropPendingAsset(row: FileDocAssetRow): Promise<void> {
  await db.delete(fileDocAssets).where(and(eq(fileDocAssets.id, row.id), eq(fileDocAssets.status, 'pending')))
  await getBlobStore().delete(row.objectKey).catch(() => undefined)
}

/**
 * Confirms an asset's upload (`POST /api/files/:docId/assets/:sha256/confirm`): the stored bytes
 * must have the reserved size and digest. Image types are believed only when the bytes are that
 * image, as for uploads.
 */
export async function confirmDocAsset(userId: string, docId: string, sha256: string): Promise<FileDocAsset> {
  await assetDocument(db, userId, docId)
  const row = await findAsset(db, docId, sha256)
  if (!row || row.userId !== userId) throw notFound('Asset')
  if (row.status === 'ready') return toFileDocAsset(row)
  let inspected: Awaited<ReturnType<typeof inspectAttachmentStream>>
  try {
    inspected = await inspectAttachmentStream(await getBlobStore().getStream(row.objectKey), row.sizeBytes)
  } catch {
    await dropPendingAsset(row)
    throw new AppError(400, 'attachment_validation_failed', 'The uploaded bytes could not be verified')
  }
  if (Buffer.from(inspected.checksum, 'base64url').toString('hex') !== row.sha256) {
    await dropPendingAsset(row)
    throw new AppError(400, 'file_doc_asset_digest_mismatch', 'The uploaded bytes do not match their SHA-256 digest')
  }
  const [ready] = await db.update(fileDocAssets).set({ status: 'ready', mimeType: canonicalUploadedMimeType(row.mimeType, inspected.prefix) })
    .where(and(eq(fileDocAssets.id, row.id), eq(fileDocAssets.status, 'pending'))).returning()
  if (ready) return toFileDocAsset(ready)
  const current = await findAsset(db, docId, sha256)
  if (current?.status !== 'ready') throw notFound('Asset')
  return toFileDocAsset(current)
}

/** A document's ready asset, for serving it to its owner. */
export async function docAssetForOwner(userId: string, docId: string, sha256: string): Promise<FileDocAssetRow> {
  const access = await resolveFileAccess(db, userId, docId)
  if (!access || access.node.kind !== 'doc') throw notFound('Asset')
  const row = await findAsset(db, docId, sha256)
  if (!row || row.status !== 'ready') throw notFound('Asset')
  return row
}

/** An asset's bytes, for exports and agents. Null when the document has no such ready asset. */
export async function readDocAsset(nodeId: string, sha256: string): Promise<Uint8Array | null> {
  const row = await findAsset(db, nodeId, sha256)
  if (!row || row.status !== 'ready') return null
  const chunks: Buffer[] = []
  for await (const chunk of await getBlobStore().getStream(row.objectKey) as Readable) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks)
}

/**
 * Stores imported assets' bytes before the import's transaction, deduplicated by digest. Returns
 * the rows to insert with the document; the caller deletes `objectKey`s if it does not commit.
 */
export async function storeImportedAssets(userId: string, nodeId: string, assets: DocImportAsset[]): Promise<Array<typeof fileDocAssets.$inferInsert & { objectKey: string }>> {
  const rows: Array<typeof fileDocAssets.$inferInsert & { objectKey: string }> = []
  const seen = new Set<string>()
  try {
    for (const asset of assets) {
      const sha256 = sha256Hex(asset.bytes)
      if (sha256 !== asset.sha256) throw new AppError(500, 'office_import_invalid', 'The import produced an asset whose digest does not match its bytes', 'server_error')
      if (seen.has(sha256)) continue
      seen.add(sha256)
      const id = newId()
      const objectKey = docAssetKey(userId, id)
      const mimeType = canonicalUploadedMimeType(normalizeMimeType(asset.mimeType), asset.bytes.subarray(0, 16))
      await getBlobStore().put(objectKey, asset.bytes, { contentType: mimeType, contentLength: asset.bytes.byteLength })
      rows.push({
        id, nodeId, userId, sha256, objectKey, mimeType, sizeBytes: asset.bytes.byteLength,
        width: asset.width ?? null, height: asset.height ?? null, status: 'ready',
      })
    }
  } catch (error) {
    await deleteObjectKeys(rows.map((row) => row.objectKey))
    throw error
  }
  return rows
}

export async function deleteObjectKeys(keys: Iterable<string>): Promise<void> {
  for (const key of keys) await getBlobStore().delete(key).catch(() => undefined)
}

/**
 * Whether undo history or kept contents of the document still mention an asset: change rows
 * (before and after snapshots) and versions kept for the node.
 */
async function assetsMentionedInHistory(executor: typeof db | DatabaseTransaction, nodeId: string, digests: string[]): Promise<Set<string>> {
  if (!digests.length) return new Set()
  const rows = await executor.select({ text: sql<string>`coalesce(${fileChanges.before}::text, '') || coalesce(${fileChanges.after}::text, '')` })
    .from(fileChanges).where(eq(fileChanges.nodeId, nodeId))
  const versions = await executor.select({ key: fileVersions.objectKey, name: fileVersions.name }).from(fileVersions).where(eq(fileVersions.nodeId, nodeId))
  const text = [...rows.map((row) => row.text), ...versions.map((version) => `${version.key} ${version.name ?? ''}`)].join('\n')
  return new Set(digests.filter((digest) => text.includes(digest)))
}

/** How often maintenance checks a document's assets against its state. */
const DOC_ASSET_CHECK_INTERVAL_MS = 86_400_000

/**
 * Maintenance: drops asset reservations whose bytes never arrived, and assets their document has
 * not referred to for a week (neither its current state, with updates not yet compacted, nor its
 * undo history). Each document is checked at most once a day, least recently checked first, so
 * every document gets its turn however many there are.
 */
export async function cleanupDocAssets(now = new Date(), limit = 100): Promise<number> {
  const abandoned = await db.select().from(fileDocAssets).where(and(
    eq(fileDocAssets.status, 'pending'),
    lt(fileDocAssets.createdAt, new Date(now.getTime() - PENDING_DOC_ASSET_TTL_MS)),
  )).limit(500)
  for (const row of abandoned) {
    await getBlobStore().delete(row.objectKey).catch(() => undefined)
    await db.delete(fileDocAssets).where(and(eq(fileDocAssets.id, row.id), eq(fileDocAssets.status, 'pending')))
  }
  // Rows rather than documents, oldest check first (an index serves it); documents in order of
  // their least recently checked asset.
  const due = await db.select({ nodeId: fileDocAssets.nodeId, userId: fileDocAssets.userId }).from(fileDocAssets).where(and(
    eq(fileDocAssets.status, 'ready'),
    lt(fileDocAssets.checkedAt, new Date(now.getTime() - DOC_ASSET_CHECK_INTERVAL_MS)),
  )).orderBy(asc(fileDocAssets.checkedAt)).limit(limit * 10)
  const candidates = [...new Map(due.map((row) => [row.nodeId, row])).values()].slice(0, limit)
  let deleted = abandoned.length
  for (const { nodeId, userId } of candidates) {
    // One document's failure must not block cleanup for the others; it is tried again tomorrow.
    deleted += await collectDocAssets(nodeId, userId, now).catch((error: unknown) => {
      console.error(JSON.stringify({ level: 'error', event: 'files.doc_assets_cleanup_failed', nodeId, error: error instanceof Error ? error.message : String(error) }))
      return 0
    })
  }
  return deleted
}

async function collectDocAssets(nodeId: string, userId: string, now: Date): Promise<number> {
  const ready = and(eq(fileDocAssets.nodeId, nodeId), eq(fileDocAssets.status, 'ready'))
  // Marked checked first, so a document that cannot be read does not hold up the others.
  const assets = await db.update(fileDocAssets).set({ checkedAt: now }).where(ready).returning()
  const [node] = await db.select({ kind: fileNodes.kind, docKind: fileNodes.docKind }).from(fileNodes).where(eq(fileNodes.id, nodeId))
  const kind = node && docKindOf(node)
  if (!kind || !assets.length) return 0
  // Decided outside the lock (reading a large document takes a while), then checked again under it.
  const referenced = referencedAssetDigests(kind, await loadYDoc(nodeId), assets.map((row) => row.sha256))
  const inUse = assets.filter((row) => referenced.has(row.sha256) && row.unreferencedAt)
  if (inUse.length) await db.update(fileDocAssets).set({ unreferencedAt: null }).where(inArray(fileDocAssets.id, inUse.map((row) => row.id)))
  const unused = assets.filter((row) => !referenced.has(row.sha256))
  const newlyUnused = unused.filter((row) => !row.unreferencedAt)
  if (newlyUnused.length) {
    await db.update(fileDocAssets).set({ unreferencedAt: now })
      .where(and(inArray(fileDocAssets.id, newlyUnused.map((row) => row.id)), isNull(fileDocAssets.unreferencedAt)))
  }
  const expired = unused.filter((row) => row.unreferencedAt && row.unreferencedAt.getTime() <= now.getTime() - UNREFERENCED_DOC_ASSET_RETENTION_MS)
  if (!expired.length) return 0
  const dropped = await db.transaction(async (tx) => {
    await lockFileTree(tx, userId)
    // Checked again under the locks against the latest state and history.
    const doc = await loadYDocInTx(tx, nodeId)
    const stillReferenced = referencedAssetDigests(kind, doc, expired.map((row) => row.sha256))
    const mentioned = await assetsMentionedInHistory(tx, nodeId, expired.map((row) => row.sha256))
    const back = expired.filter((row) => stillReferenced.has(row.sha256))
    if (back.length) await tx.update(fileDocAssets).set({ unreferencedAt: null }).where(inArray(fileDocAssets.id, back.map((row) => row.id)))
    const drop = expired.filter((row) => !stillReferenced.has(row.sha256) && !mentioned.has(row.sha256))
    if (!drop.length) return []
    await tx.delete(fileDocAssets).where(inArray(fileDocAssets.id, drop.map((row) => row.id)))
    return drop.map((row) => row.objectKey)
  })
  // Objects go only once their rows are gone, so a rolled-back cleanup leaves nothing dangling.
  await deleteObjectKeys(dropped)
  return dropped.length
}

async function loadYDocInTx(tx: DatabaseTransaction, nodeId: string): Promise<Y.Doc> {
  // Compaction holds this row while it rewrites the state; waiting for it gives a consistent read.
  await tx.select({ nodeId: fileDocs.nodeId }).from(fileDocs).where(eq(fileDocs.nodeId, nodeId)).for('update')
  return ydocFromState(await mergedDocState(tx, nodeId))
}
