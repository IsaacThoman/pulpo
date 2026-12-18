import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'
import { gunzipSync, gzipSync } from 'node:zlib'
import { and, desc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { DOC_KINDS, type FileAccessMode } from '@pulpo/contracts'
import { mimeTypeFromName } from '../../attachments/generated.js'
import { canonicalUploadedMimeType } from '../../attachments/policy.js'
import { db } from '../../database/client.js'
import { fileChanges, fileNodes, fileVersions } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { getBlobStore } from '../../storage/index.js'
import type { FileExecutor, FileNodeRow } from '../access.js'
import { lockFileTree } from '../tree-service.js'
import type { CommitEffects, DatabaseTransaction } from './commit.js'

/** One stored content of an uploaded file, as change rows record it. */
export const blobSnapshotSchema = z.object({
  objectKey: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  checksum: z.string().nullable(),
  mimeType: z.string().nullable(),
})
export type BlobSnapshot = z.infer<typeof blobSnapshotSchema>

export function blobSnapshot(node: FileNodeRow): BlobSnapshot {
  return { objectKey: node.objectKey!, sizeBytes: node.sizeBytes, checksum: node.checksum, mimeType: node.mimeType }
}

export function parseBlobSnapshot(value: unknown): BlobSnapshot | null {
  return blobSnapshotSchema.safeParse(value).data ?? null
}

/** MIME type for gzip-compressed live document undo/proposal snapshots stored in `file_versions`. */
export const DOC_SNAPSHOT_MIME = 'application/x-pulpo-doc-snapshot'

/** Maximum compressed bytes allowed when storing or loading a document snapshot. */
export const MAX_DOC_SNAPSHOT_COMPRESSED_BYTES = 32 * 1024 * 1024
/** Maximum decompressed JSON bytes allowed when storing or loading a document snapshot. */
export const MAX_DOC_SNAPSHOT_DECOMPRESSED_BYTES = 64 * 1024 * 1024

/** Reference to a gzip-compressed document model snapshot stored in `file_versions`. */
export const docSnapshotRefSchema = z.object({
  objectKey: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  checksum: z.string().min(1).optional(),
})
export type DocSnapshotRef = z.infer<typeof docSnapshotRefSchema>

const spreadsheetProposalStatsSchema = z.object({
  changedCells: z.number().int().nonnegative(),
  changedSheets: z.number().int().nonnegative(),
  addedSheets: z.array(z.string()),
  deletedSheets: z.array(z.string()),
  touchedSheets: z.array(z.string()),
  structuralChanges: z.boolean(),
  reorderedSheets: z.boolean(),
})

const presentationProposalStatsSchema = z.object({
  modifiedSlides: z.number().int().nonnegative(),
  addedSlides: z.number().int().nonnegative(),
  deletedSlides: z.number().int().nonnegative(),
  reordered: z.boolean(),
})

/** Structured diff summary attached to a spreadsheet or presentation suggest-mode proposal. */
export const docProposalSummarySchema = z.object({
  summary: z.string(),
  count: z.number().int().nonnegative(),
  kind: z.enum(['spreadsheet', 'presentation']).optional(),
  stats: z.union([spreadsheetProposalStatsSchema, presentationProposalStatsSchema]).optional(),
})
export type DocProposalSummary = z.infer<typeof docProposalSummarySchema>

/** Document change state stored in `file_changes.before` / `file_changes.after` for large or Office docs. */
export const docChangeStateSchema = z.object({
  hash: z.string().min(1),
  snapshot: docSnapshotRefSchema,
  docKind: z.enum(DOC_KINDS).optional(),
  proposal: z.boolean().optional(),
  diffSummary: docProposalSummarySchema.optional(),
  assetDigests: z.array(z.string()).optional(),
})
export type DocChangeState = z.infer<typeof docChangeStateSchema>

export function parseDocChangeState(value: unknown): DocChangeState | null {
  return docChangeStateSchema.safeParse(value).data ?? null
}

export function isDocProposal(value: unknown): value is DocChangeState & { proposal: true } {
  const parsed = parseDocChangeState(value)
  return Boolean(parsed?.proposal)
}

/** Gzip-compresses a JSON document snapshot and stores it in object storage for `file_versions`. */
export async function storeDocSnapshot(userId: string, payload: unknown): Promise<BlobSnapshot> {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8')
  if (raw.byteLength > MAX_DOC_SNAPSHOT_DECOMPRESSED_BYTES) {
    throw new AppError(413, 'doc_snapshot_too_large', 'Document snapshot exceeds maximum size limit')
  }
  const compressed = gzipSync(raw)
  if (compressed.byteLength > MAX_DOC_SNAPSHOT_COMPRESSED_BYTES) {
    throw new AppError(413, 'doc_snapshot_too_large', 'Compressed document snapshot exceeds maximum size limit')
  }
  const snapshot: BlobSnapshot = {
    objectKey: `users/${userId}/files/${newId()}`,
    sizeBytes: compressed.byteLength,
    checksum: contentChecksum(compressed),
    mimeType: DOC_SNAPSHOT_MIME,
  }
  await getBlobStore().put(snapshot.objectKey, compressed, { contentType: DOC_SNAPSHOT_MIME, contentLength: compressed.byteLength })
  return snapshot
}

export interface LoadDocSnapshotOptions {
  /** Expected SHA-256 base64url checksum of the compressed object bytes. */
  expectedChecksum?: string | null
  maxCompressedBytes?: number
  maxDecompressedBytes?: number
}

/**
 * Loads and decompresses a stored JSON document snapshot from object storage with strict
 * compressed & decompressed byte caps and SHA-256 integrity verification.
 */
export async function loadDocSnapshot<T = unknown>(
  objectKey: string,
  options: LoadDocSnapshotOptions = {},
): Promise<T> {
  const maxCompressed = options.maxCompressedBytes ?? MAX_DOC_SNAPSHOT_COMPRESSED_BYTES
  const maxDecompressed = options.maxDecompressedBytes ?? MAX_DOC_SNAPSHOT_DECOMPRESSED_BYTES
  const stream = await getBlobStore().getStream(objectKey) as Readable
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of stream) {
      const buf = Buffer.from(chunk as Uint8Array)
      total += buf.byteLength
      if (total > maxCompressed) {
        stream.destroy()
        throw new AppError(413, 'doc_snapshot_too_large', 'Stored document snapshot exceeds maximum compressed size')
      }
      chunks.push(buf)
    }
  } catch (error) {
    if (!stream.destroyed) stream.destroy()
    throw error
  }
  const compressed = Buffer.concat(chunks)
  if (options.expectedChecksum && contentChecksum(compressed) !== options.expectedChecksum) {
    throw new AppError(500, 'doc_snapshot_corrupt', 'Stored document snapshot failed checksum verification', 'server_error')
  }
  let decompressed: Buffer
  try {
    decompressed = gunzipSync(compressed, { maxOutputLength: maxDecompressed })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) {
      throw new AppError(413, 'doc_snapshot_too_large', 'Stored document snapshot exceeds maximum decompressed size')
    }
    throw error
  }
  return JSON.parse(decompressed.toString('utf8')) as T
}

export function toDocSnapshotRef(snapshot: BlobSnapshot): DocSnapshotRef {
  return {
    objectKey: snapshot.objectKey,
    sizeBytes: snapshot.sizeBytes,
    ...(snapshot.checksum ? { checksum: snapshot.checksum } : {}),
  }
}

/** The checksum Files keeps for uploaded bytes (see `inspectAttachmentStream`). */
export function contentChecksum(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('base64url')
}

/** The opaque version the agent sees for an uploaded file's content. */
export function blobVersion(snapshot: BlobSnapshot): string {
  // Files stored before checksums were kept still need a token; content changes always get new keys.
  return snapshot.checksum ?? `key-${createHash('sha256').update(snapshot.objectKey).digest('hex')}`
}

const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|jsonl|ya?ml|toml|xml|html?|css|js|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cpp|hpp|cs|php|sh|sql|log|ini|cfg|conf|env)$/i

/** Whether an uploaded file can be shown and searched as text. */
export function readsAsText(name: string, mimeType: string | null): boolean {
  const mime = mimeType ?? ''
  return mime.startsWith('text/') || /json|xml|yaml|csv|javascript|typescript|markdown/.test(mime) || TEXT_EXTENSIONS.test(name)
}

function blobMimeType(name: string, bytes: Uint8Array, fallback: string | null): string {
  const expected = mimeTypeFromName(name) ?? (TEXT_EXTENSIONS.test(name) ? 'text/plain' : fallback ?? 'application/octet-stream')
  // Image types are believed only when the bytes are that image.
  return canonicalUploadedMimeType(expected, bytes)
}

/**
 * Stores new contents for an uploaded file under a key no node has used, so earlier contents
 * kept as versions are never overwritten. Callers delete the object if they do not commit it.
 */
export async function storeBlob(userId: string, name: string, bytes: Uint8Array, fallbackMimeType: string | null = null): Promise<BlobSnapshot> {
  const snapshot = {
    objectKey: `users/${userId}/files/${newId()}`,
    sizeBytes: bytes.byteLength,
    checksum: contentChecksum(bytes),
    mimeType: blobMimeType(name, bytes, fallbackMimeType),
  }
  await getBlobStore().put(snapshot.objectKey, bytes, { contentType: snapshot.mimeType, contentLength: bytes.byteLength })
  return snapshot
}

/** Makes `content` an uploaded file's current content. */
export async function setBlobContent(tx: DatabaseTransaction, nodeId: string, content: BlobSnapshot): Promise<void> {
  await tx.update(fileNodes).set({ ...content, revision: sql`${fileNodes.revision} + 1`, updatedAt: new Date() }).where(eq(fileNodes.id, nodeId))
}

/** Records a non-current content so it counts toward storage and is deleted with its file. */
export async function keepVersion(tx: DatabaseTransaction, userId: string, nodeId: string, snapshot: BlobSnapshot): Promise<void> {
  await tx.insert(fileVersions).values({ userId, nodeId, ...snapshot }).onConflictDoNothing()
}

/** A kept content became current again: it is charged through its file from now on. */
export async function dropVersion(tx: DatabaseTransaction, objectKey: string): Promise<void> {
  await tx.delete(fileVersions).where(eq(fileVersions.objectKey, objectKey))
}

export async function hasVersion(executor: FileExecutor, objectKey: string): Promise<boolean> {
  const [row] = await executor.select({ key: fileVersions.objectKey }).from(fileVersions).where(eq(fileVersions.objectKey, objectKey)).limit(1)
  return Boolean(row)
}

/**
 * Change rows that still need an object: Write-mode rows keep both sides for undo and redo,
 * and pending suggestions keep what they propose (including base+proposed snapshots for 3-way merge).
 */
function referencesObject(objectKey: string | typeof fileVersions.objectKey) {
  return sql`(
    (${fileChanges.mode} = 'write' and (
      ${fileChanges.before}->>'objectKey' = ${objectKey}
      or ${fileChanges.after}->>'objectKey' = ${objectKey}
      or ${fileChanges.before}->'snapshot'->>'objectKey' = ${objectKey}
      or ${fileChanges.after}->'snapshot'->>'objectKey' = ${objectKey}
    ))
    or (${fileChanges.status} = 'pending' and (
      ${fileChanges.after}->>'objectKey' = ${objectKey}
      or ${fileChanges.before}->'snapshot'->>'objectKey' = ${objectKey}
      or ${fileChanges.after}->'snapshot'->>'objectKey' = ${objectKey}
    ))
  )`
}

/**
 * Releases a stored document snapshot object if no active change row still references it.
 * Used when a write row's `after` snapshot is replaced or a proposal is accepted/rejected/superseded.
 */
export async function releaseDocSnapshot(
  tx: DatabaseTransaction,
  effects: CommitEffects,
  nodeId: string,
  ref: DocSnapshotRef,
): Promise<void> {
  const [needed] = await tx.select({ id: fileChanges.id }).from(fileChanges)
    .where(and(eq(fileChanges.nodeId, nodeId), referencesObject(ref.objectKey))).limit(1)
  if (needed) return
  await dropVersion(tx, ref.objectKey)
  effects.deletedKeys.push(ref.objectKey)
}

/** This chat's pending proposal for a live spreadsheet or presentation, if any. */
export async function pendingDocProposal(
  executor: FileExecutor,
  chatId: string,
  nodeId: string,
): Promise<{ id: string; responseId: string; before: DocChangeState; after: DocChangeState } | null> {
  const [row] = await executor.select({
    id: fileChanges.id,
    responseId: fileChanges.responseId,
    before: fileChanges.before,
    after: fileChanges.after,
  }).from(fileChanges).where(and(
    eq(fileChanges.chatId, chatId),
    eq(fileChanges.nodeId, nodeId),
    eq(fileChanges.kind, 'update'),
    eq(fileChanges.mode, 'suggest'),
    eq(fileChanges.status, 'pending'),
  )).orderBy(desc(fileChanges.seq)).limit(1)
  if (!row) return null
  const before = parseDocChangeState(row.before)
  const after = parseDocChangeState(row.after)
  return before && after?.proposal ? { id: row.id, responseId: row.responseId, before, after } : null
}

/**
 * Called when content stops being current or proposed: it stays as a version while a change
 * row needs it, and is otherwise deleted once the transaction commits. Content that is a
 * file's current content (say, a proposal accepted meanwhile) is never touched.
 */
export async function releaseBlob(tx: DatabaseTransaction, effects: CommitEffects, userId: string, nodeId: string, snapshot: BlobSnapshot): Promise<void> {
  const [current] = await tx.select({ id: fileNodes.id }).from(fileNodes).where(eq(fileNodes.objectKey, snapshot.objectKey)).limit(1)
  if (current) return dropVersion(tx, snapshot.objectKey)
  const [needed] = await tx.select({ id: fileChanges.id }).from(fileChanges)
    .where(and(eq(fileChanges.nodeId, nodeId), referencesObject(snapshot.objectKey))).limit(1)
  if (needed) return keepVersion(tx, userId, nodeId, snapshot)
  await dropVersion(tx, snapshot.objectKey)
  effects.deletedKeys.push(snapshot.objectKey)
}

/** This chat's pending proposal of new content for an uploaded file, if any. */
export async function pendingBlobProposal(executor: FileExecutor, chatId: string, nodeId: string): Promise<{ id: string; responseId: string; after: BlobSnapshot } | null> {
  const [row] = await executor.select({ id: fileChanges.id, responseId: fileChanges.responseId, after: fileChanges.after }).from(fileChanges).where(and(
    eq(fileChanges.chatId, chatId),
    eq(fileChanges.nodeId, nodeId),
    eq(fileChanges.kind, 'update'),
    eq(fileChanges.mode, 'suggest'),
    eq(fileChanges.status, 'pending'),
  )).orderBy(desc(fileChanges.seq)).limit(1)
  const after = parseBlobSnapshot(row?.after)
  return row && after ? { id: row.id, responseId: row.responseId, after } : null
}

/**
 * What an agent in `chatId` sees of an uploaded file: its chat's pending proposal while it may
 * only suggest changes to the file (`mode`, asked only when there is one), else the file itself,
 * which is what its direct changes replace.
 */
export async function agentBlobView(executor: FileExecutor, chatId: string, node: FileNodeRow, mode: () => Promise<FileAccessMode | null>): Promise<BlobSnapshot> {
  const proposal = await pendingBlobProposal(executor, chatId, node.id)
  return proposal && await mode() === 'suggest' ? proposal.after : blobSnapshot(node)
}

/** How long the upload an Office document was imported from is kept after Edit. */
export const ORIGINAL_VERSION_RETENTION_DAYS = 30

/**
 * Kept contents nothing needs any more: undo and review contents no change row needs, and
 * imported originals past their retention.
 */
const unusedVersion = sql`case when ${fileVersions.reason} = 'original'
  then ${fileVersions.createdAt} < now() - interval '${sql.raw(String(ORIGINAL_VERSION_RETENTION_DAYS))} days'
  else not exists (
    select 1 from ${fileChanges} where ${fileChanges.nodeId} = ${fileVersions.nodeId} and ${referencesObject(fileVersions.objectKey)}
  )
end`

/**
 * Maintenance: deletes kept contents nothing needs any more, object first so a failed delete is
 * retried. Runs per account under its Files lock, so no change can claim one meanwhile.
 */
export async function deleteUnusedVersions(limit = 500): Promise<number> {
  const accounts = await db.select({ userId: fileVersions.userId }).from(fileVersions).where(unusedVersion)
    .groupBy(fileVersions.userId).limit(limit)
  let deleted = 0
  for (const { userId } of accounts) {
    // One account's storage failure must not block cleanup for the others.
    deleted += await db.transaction(async (tx) => {
      await lockFileTree(tx, userId)
      const unused = await tx.select({ key: fileVersions.objectKey }).from(fileVersions)
        .where(and(eq(fileVersions.userId, userId), unusedVersion)).limit(limit)
      for (const { key } of unused) {
        await getBlobStore().delete(key)
        await dropVersion(tx, key)
      }
      return unused.length
    }).catch(() => 0)
  }
  return deleted
}
