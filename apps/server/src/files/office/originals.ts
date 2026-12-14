import { and, desc, eq } from 'drizzle-orm'
import type { FileNode, FileOriginalVersion } from '@pulpo/contracts'
import { db } from '../../database/client.js'
import { fileNodes, fileVersions } from '../../database/schema.js'
import { notFound } from '../../lib/errors.js'
import { newId } from '../../lib/ids.js'
import { getBlobStore } from '../../storage/index.js'
import { resolveFileAccess } from '../access.js'
import { ORIGINAL_VERSION_RETENTION_DAYS } from '../agent/versions.js'
import { topSortOrder } from '../order.js'
import { availableName, mutateFileTree, toFileNode } from '../tree-service.js'

type OriginalRow = typeof fileVersions.$inferSelect

/** The newest upload a live document was imported from, if it is still kept. */
async function findOriginal(userId: string, nodeId: string): Promise<OriginalRow | undefined> {
  const access = await resolveFileAccess(db, userId, nodeId)
  if (!access || access.node.kind !== 'doc') throw notFound('Original file')
  const [row] = await db.select().from(fileVersions).where(and(
    eq(fileVersions.nodeId, nodeId), eq(fileVersions.userId, userId), eq(fileVersions.reason, 'original'),
  )).orderBy(desc(fileVersions.createdAt)).limit(1)
  return row
}

async function originalOf(userId: string, nodeId: string): Promise<OriginalRow> {
  const row = await findOriginal(userId, nodeId)
  if (!row) throw notFound('Original file')
  return row
}

function describe(row: OriginalRow): FileOriginalVersion {
  return {
    name: row.name ?? 'Original',
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
    expiresAt: new Date(row.createdAt.getTime() + ORIGINAL_VERSION_RETENTION_DAYS * 86_400_000).toISOString(),
  }
}

/** `GET /api/files/:id/original`: an owned live document may have no upload, including after retention expires. */
export async function getOriginalVersion(userId: string, nodeId: string): Promise<FileOriginalVersion | null> {
  const row = await findOriginal(userId, nodeId)
  return row ? describe(row) : null
}

/** `GET /api/files/:id/original/content`: the original bytes, streamed through the API. */
export async function originalContent(userId: string, nodeId: string): Promise<{ original: FileOriginalVersion; objectKey: string }> {
  const row = await originalOf(userId, nodeId)
  if (!row) throw notFound('Original file')
  return { original: describe(row), objectKey: row.objectKey }
}

/**
 * `POST /api/files/:id/original/restore`: puts the original upload back as an ordinary file next
 * to the document (which stays as it is), under its own name or a free one. Charged like any upload.
 */
export async function restoreOriginalVersion(userId: string, nodeId: string): Promise<FileNode> {
  const row = await originalOf(userId, nodeId)
  if (!row) throw notFound('Original file')
  const id = newId()
  const objectKey = `users/${userId}/files/${id}`
  await getBlobStore().copy(row.objectKey, objectKey)
  try {
    return await mutateFileTree(userId, async (tx) => {
      const document = (await resolveFileAccess(tx, userId, nodeId))?.node
      if (!document || document.kind !== 'doc' || document.trashedAt) throw notFound('Original file')
      const parentId = document.parentId
      const [created] = await tx.insert(fileNodes).values({
        id, ownerUserId: userId, parentId, kind: 'blob', name: await availableName(tx, userId, parentId, row.name ?? document.name),
        status: 'ready', mimeType: row.mimeType, sizeBytes: row.sizeBytes, objectKey, checksum: row.checksum,
        sortOrder: await topSortOrder(tx, userId, parentId),
      }).returning()
      return toFileNode(created!)
    }, ['files', 'folders'], { reserveBytes: row.sizeBytes })
  } catch (error) {
    await getBlobStore().delete(objectKey).catch(() => undefined)
    throw error
  }
}
