import { and, eq, inArray, sql } from 'drizzle-orm'
import { FILE_TREE_MAX_DEPTH, nextAvailableName, type FileNode } from '@pulpo/contracts'
import { assertStorageCapacity, lockAccountStorage } from '../attachments/storage-quota.js'
import { db } from '../database/client.js'
import { fileDocAssets, fileDocs, fileNodes } from '../database/schema.js'
import { bumpAccountRevisions, publishScopedStateChanges } from '../friends/sync.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { getBlobStore } from '../storage/index.js'
import type { FileNodeRow } from './access.js'
import { docAssetKey } from './doc-assets.js'
import { deriveDocText, docAdapter, docKindOf, ydocFromState } from './doc-kinds.js'
import { mergedDocState } from './doc-state.js'
import {
  chainIds,
  destinationDepth,
  liveSiblingNames,
  lockFileTree,
  mutateFileTree,
  topLevelIds,
  toFileNode,
  treeTooDeep,
} from './tree-service.js'
import { topSortOrder } from './order.js'

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Live, ready nodes under `rootId` (inclusive), parents before children. Trashed branches are skipped. */
async function liveSubtree(tx: DatabaseTransaction, userId: string, rootId: string): Promise<Array<FileNodeRow & { depth: number }>> {
  const rows = await tx.execute<{ id: string; depth: number }>(sql`
    with recursive subtree(id, depth) as (
      select id, 0 from file_nodes
      where id = ${rootId} and owner_user_id = ${userId} and trashed_at is null and status = 'ready'
      union all
      select node.id, subtree.depth + 1 from file_nodes node
      join subtree on node.parent_id = subtree.id
      where node.trashed_at is null and node.status = 'ready' and subtree.depth < ${FILE_TREE_MAX_DEPTH * 2}
    )
    select id::text as id, depth from subtree
  `)
  if (!rows.length) return []
  const depths = new Map(rows.map((row) => [row.id, Number(row.depth)]))
  const nodes = await tx.select().from(fileNodes).where(inArray(fileNodes.id, [...depths.keys()]))
  return nodes.map((node) => ({ ...node, depth: depths.get(node.id)! })).sort((left, right) => left.depth - right.depth)
}

interface ObjectCopy {
  /** The copied node that becomes ready once every object it needs is copied. */
  nodeId: string
  source: string
  target: string
}

/**
 * Copies items (with their contents) into `parentId`, keeping both when names clash.
 *
 * Folders and documents are written in one transaction that also reserves storage. Uploaded
 * files, and documents with assets (images and other parts stored beside their state), are
 * inserted as pending, their objects copied in the object store after commit, then marked
 * ready, so a failed object copy never leaves a visible item without its bytes.
 */
export async function copyFileNodes(userId: string, ids: string[], parentId: string | null): Promise<FileNode[]> {
  const planned = await db.transaction(async (tx) => {
    // Storage before tree, matching upload reservations, so the two locks cannot deadlock.
    await lockAccountStorage(tx, userId)
    await lockFileTree(tx, userId)
    const roots = await topLevelIds(tx, userId, ids)
    const trees = await Promise.all(roots.map((rootId) => liveSubtree(tx, userId, rootId)))
    if (trees.some((tree) => !tree.length)) throw notFound('File')
    const baseDepth = await destinationDepth(tx, userId, parentId)
    const ancestors = parentId ? new Set(await chainIds(tx, userId, parentId)) : new Set<string>()
    for (const tree of trees) {
      if (ancestors.has(tree[0]!.id)) throw new AppError(400, 'file_move_cycle', 'A folder cannot be copied into itself')
      if (baseDepth + Math.max(...tree.map((node) => node.depth)) > FILE_TREE_MAX_DEPTH) throw treeTooDeep()
    }
    const sourceIds = trees.flat().filter((node) => node.kind === 'doc').map((node) => node.id)
    const assets = sourceIds.length
      ? await tx.select().from(fileDocAssets).where(and(eq(fileDocAssets.userId, userId), inArray(fileDocAssets.nodeId, sourceIds), eq(fileDocAssets.status, 'ready')))
      : []
    const assetsByNode = new Map<string, typeof assets>()
    for (const asset of assets) assetsByNode.set(asset.nodeId, [...assetsByNode.get(asset.nodeId) ?? [], asset])
    const bytes = trees.flat().reduce((total, node) => total + node.sizeBytes, 0) + assets.reduce((total, asset) => total + asset.sizeBytes, 0)
    await assertStorageCapacity(tx, userId, bytes, { perFileLimit: false })

    const taken = await liveSiblingNames(tx, userId, parentId)
    const newIds = new Map<string, string>()
    const rootIds: string[] = []
    let top = await topSortOrder(tx, userId, parentId)
    const objectCopies: ObjectCopy[] = []
    for (const tree of trees) {
      for (const node of tree) {
        const id = newId()
        newIds.set(node.id, id)
        const root = node.depth === 0
        const name = root ? nextAvailableName(node.name, taken) : node.name
        if (root) {
          taken.add(name.toLowerCase())
          rootIds.push(id)
        }
        const objectKey = node.kind === 'blob' ? `users/${userId}/files/${id}` : null
        const nodeAssets = assetsByNode.get(node.id) ?? []
        await tx.insert(fileNodes).values({
          id, ownerUserId: userId, parentId: root ? parentId : newIds.get(node.parentId!)!,
          kind: node.kind, docKind: node.docKind, name, mimeType: node.mimeType, sizeBytes: node.sizeBytes,
          checksum: node.checksum, objectKey, status: node.kind === 'blob' || nodeAssets.length ? 'pending' : 'ready',
          // A copied shortcut still opens the same item.
          targetNodeId: node.targetNodeId, targetChatId: node.targetChatId,
          color: node.color, icon: node.icon,
          // Copies land at the top of the destination; their contents keep their order.
          sortOrder: root ? top-- : node.sortOrder,
        })
        if (node.kind === 'doc') {
          const kind = docKindOf(node)!
          const state = await mergedDocState(tx, node.id)
          await tx.insert(fileDocs).values({
            nodeId: id, state, stateBytes: state.byteLength, markdown: deriveDocText(kind, ydocFromState(state)), schemaVersion: docAdapter(kind).schemaVersion,
          })
          // Assets keep their digests, which is how the copied state refers to them.
          for (const asset of nodeAssets) {
            const assetId = newId()
            const target = docAssetKey(userId, assetId)
            await tx.insert(fileDocAssets).values({ ...asset, id: assetId, nodeId: id, objectKey: target, status: 'pending', createdAt: new Date(), checkedAt: new Date(), unreferencedAt: null })
            objectCopies.push({ nodeId: id, source: asset.objectKey, target })
          }
        }
        if (objectKey) objectCopies.push({ nodeId: id, source: node.objectKey!, target: objectKey })
      }
    }
    return { rootIds, objectCopies, changes: await bumpAccountRevisions(tx, [userId]) }
  })
  await publishScopedStateChanges(planned.changes, ['files'])

  const pending = new Set(planned.objectCopies.map((copy) => copy.nodeId))
  const failedIds = new Set<string>()
  const written = new Map<string, string[]>()
  for (const copy of planned.objectCopies) {
    if (failedIds.has(copy.nodeId)) continue
    try {
      await getBlobStore().copy(copy.source, copy.target)
      written.set(copy.nodeId, [...written.get(copy.nodeId) ?? [], copy.target])
    } catch {
      failedIds.add(copy.nodeId)
    }
  }
  const copied = [...pending].filter((id) => !failedIds.has(id))
  const failed = [...failedIds]
  // A document missing some of its assets is not kept; neither are the assets already copied for it.
  const orphaned = failed.flatMap((id) => written.get(id) ?? [])
  const nodes = await mutateFileTree(userId, async (tx) => {
    if (copied.length) {
      await tx.update(fileNodes).set({ status: 'ready', updatedAt: new Date() })
        .where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, copied)))
      await tx.update(fileDocAssets).set({ status: 'ready' })
        .where(and(eq(fileDocAssets.userId, userId), inArray(fileDocAssets.nodeId, copied)))
    }
    // Nothing was stored for these; drop the placeholders so they stop counting against storage.
    if (failed.length) await tx.delete(fileNodes).where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, failed)))
    const rows = await tx.select().from(fileNodes).where(inArray(fileNodes.id, planned.rootIds))
    const order = new Map(planned.rootIds.map((id, index) => [id, index]))
    return rows.sort((left, right) => order.get(left.id)! - order.get(right.id)!).map(toFileNode)
  })
  for (const key of orphaned) await getBlobStore().delete(key).catch(() => undefined)
  if (failed.length) throw new AppError(502, 'file_copy_failed', 'Some files could not be copied')
  return nodes
}
