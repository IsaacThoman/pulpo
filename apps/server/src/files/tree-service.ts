import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, sql, type SQL } from 'drizzle-orm'
import { DOC_KIND_MIME, docKindForName, FILE_TREE_MAX_DEPTH, isLiveNameForKind, isMarkdownName, nextAvailableName, type DocKind, type FileColor, type FileIcon, type FileListing, type FileNode, type FileNodeKind, type FileSystemRole, type StateInvalidationScope } from '@pulpo/contracts'
import { assertStorageCapacity, assertStorageWithinLimit, lockAccountStorage, storageUsedBytes } from '../attachments/storage-quota.js'
import { db } from '../database/client.js'
import { chats, fileDocAssets, fileDocs, fileNodes, fileRenditions, fileVersions, userPreferences, users } from '../database/schema.js'
import { bumpAccountRevisions, publishScopedStateChanges, type AccountRevisionChange } from '../friends/sync.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { getBlobStore } from '../storage/index.js'
import { resolveFileAccess, type FileExecutor, type FileNodeRow } from './access.js'
import { convertDocToBlobInTx } from './conversion.js'
import { docAdapter, docExtensionLocked, docKindOf, stateDocKinds } from './doc-kinds.js'
import { mergedDocState } from './doc-state.js'
import { publishDocsClosed } from './doc-events.js'
import { chatsFolderIdOf, chatToFileNode, liveChatIds, listFolderChats, moveChatsInTx } from './chat-items.js'
import { recoverChats, trashChats } from '../chats/trash-service.js'
import { fileTrashRetentionSql, legacyFileTrashKeptSql } from '../chats/trash.js'
import { ensureUnifiedTrashSince } from '../trash/unified-since.js'
import { toFileNodes } from './shortcuts.js'
import { topSortOrder } from './order.js'

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export const PENDING_FILE_UPLOAD_TTL_MS = 86_400_000

export function toFileNode(row: FileNodeRow): FileNode {
  return {
    id: row.id,
    parentId: row.parentId,
    kind: row.kind as FileNodeKind,
    name: row.name,
    status: row.status as FileNode['status'],
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    contentChecksum: row.kind === 'blob' ? row.checksum : null,
    revision: row.revision,
    trashedAt: row.trashedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    systemRole: (row.systemRole as FileSystemRole | null) ?? null,
    color: (row.color as FileColor | null) ?? null,
    icon: (row.icon as FileIcon | null) ?? null,
    sortOrder: row.sortOrder,
    pinned: row.pinned,
    suggestion: row.suggestionChangeId ? { changeId: row.suggestionChangeId } : null,
    // Null for Markdown, as stored, and for every other kind of item.
    docKind: (row.docKind as DocKind | null) ?? null,
  }
}

export const systemFolderLocked = () =>
  new AppError(400, 'file_system_folder', 'This folder is built in and cannot be renamed, moved, trashed, or given an icon')

/** Changes to Files that also move or trash chats must refresh chat lists too. */
const CHAT_SCOPES: StateInvalidationScope[] = ['files', 'folders', 'chats']

export const nameConflict = (name: string) =>
  new AppError(409, 'file_name_conflict', `An item named "${name}" already exists here`)

export async function lockFileTree(tx: DatabaseTransaction, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pulpo-files:${userId}`}))`)
}

/**
 * Takes the account's Files lock for a new upload (a file, or a document's asset), then refuses it
 * once account deletion has started. The deletion check share-locks the user row, so it comes after
 * the tree lock: every tree mutation bumps that row's revision while holding the tree lock, and
 * taking the two the other way round deadlocks when files are uploaded several at a time.
 */
export async function lockFileTreeForUpload(tx: DatabaseTransaction, userId: string): Promise<void> {
  await lockFileTree(tx, userId)
  // Do not mint upload URLs after deletion starts; acceptance waits for this short lock.
  const [owner] = await tx.select({ deleting: users.deletionRequestedAt }).from(users).where(eq(users.id, userId)).for('share')
  if (!owner || owner.deleting) throw new AppError(403, 'account_deleting', 'Account deletion has started')
}

/**
 * Runs a tree mutation under the account's Files lock, then tells the account's other sessions to
 * refetch. With `reserveBytes` or `enforceStorageQuota`, the account's storage lock is taken
 * first (matching upload reservations' `storage -> tree -> docs` order).
 */
export async function mutateFileTree<T>(
  userId: string,
  mutation: (tx: DatabaseTransaction) => Promise<T>,
  scopes: StateInvalidationScope[] = ['files', 'folders'],
  options: {
    reserveBytes?: number
    /** Enforce net positive storage delta (inserted assets/versions + uncompacted growth minus releases) before commit. */
    enforceStorageQuota?: boolean
    /** Returns additional uncompacted positive byte growth to include in the post-mutation quota check. */
    extraStorageBytes?: () => number
    /** Invoked immediately after the database transaction commits, before post-commit notifications. */
    onCommit?: () => void
  } = {},
): Promise<T> {
  let changes: AccountRevisionChange[] = []
  const result = await db.transaction(async (tx) => {
    // Storage before tree, matching upload reservations, so the two locks cannot deadlock.
    let beforeUsedBytes: number | null = null
    if (options.enforceStorageQuota) {
      await lockAccountStorage(tx, userId)
      beforeUsedBytes = await storageUsedBytes(tx, userId)
    } else if (options.reserveBytes !== undefined) {
      await assertStorageCapacity(tx, userId, options.reserveBytes, { perFileLimit: false })
    }
    await lockFileTree(tx, userId)
    const value = await mutation(tx)
    if (options.enforceStorageQuota && beforeUsedBytes !== null) {
      const extra = Math.max(0, options.extraStorageBytes?.() ?? 0)
      const afterUsedBytes = (await storageUsedBytes(tx, userId)) + extra
      if (afterUsedBytes > beforeUsedBytes) {
        await assertStorageWithinLimit(tx, userId, extra)
      }
    }
    changes = await bumpAccountRevisions(tx, [userId])
    return value
  })
  options.onCommit?.()
  // The transaction has already committed; notification failures must never roll back or trigger
  // object cleanup of committed blobs/assets.
  try {
    await publishScopedStateChanges(changes, scopes)
  } catch (error) {
    console.error(JSON.stringify({
      level: 'error',
      event: 'files.publish_state_changes_failed',
      userId,
      error: error instanceof Error ? error.message : String(error),
    }))
  }
  return result
}

/** Ids from `startId` up to the root, nearest first. The start node is included. */
export async function chainIds(executor: FileExecutor, userId: string, startId: string): Promise<string[]> {
  const rows = await executor.execute<{ id: string }>(sql`
    with recursive chain(id, parent_id, depth) as (
      select id, parent_id, 0 from file_nodes where id = ${startId} and owner_user_id = ${userId}
      union all
      select node.id, node.parent_id, chain.depth + 1 from file_nodes node
      join chain on node.id = chain.parent_id
      where chain.depth < ${FILE_TREE_MAX_DEPTH * 2}
    )
    select id::text as id from chain order by depth
  `)
  return rows.map((row) => row.id)
}

/** Every node below `rootId` (inclusive), live or trashed, with its distance from the root. */
async function subtree(executor: FileExecutor, userId: string, rootId: string): Promise<Array<{ id: string; depth: number }>> {
  const rows = await executor.execute<{ id: string; depth: number }>(sql`
    with recursive subtree(id, depth) as (
      select id, 0 from file_nodes where id = ${rootId} and owner_user_id = ${userId}
      union all
      select node.id, subtree.depth + 1 from file_nodes node
      join subtree on node.parent_id = subtree.id
      where subtree.depth < ${FILE_TREE_MAX_DEPTH * 2}
    )
    select id::text as id, depth from subtree
  `)
  return rows.map((row) => ({ id: row.id, depth: Number(row.depth) }))
}

async function ancestorsOf(executor: FileExecutor, userId: string, node: FileNodeRow): Promise<FileNodeRow[]> {
  if (!node.parentId) return []
  const ids = await chainIds(executor, userId, node.parentId)
  const rows = await executor.select().from(fileNodes).where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, ids)))
  const byId = new Map(rows.map((row) => [row.id, row]))
  return [...ids].reverse().map((id) => byId.get(id)).filter((row): row is FileNodeRow => Boolean(row))
}

async function liveNode(executor: FileExecutor, userId: string, id: string): Promise<FileNodeRow> {
  const access = await resolveFileAccess(executor, userId, id)
  if (!access || access.node.trashedAt) throw notFound('File')
  return access.node
}

/** Validates a destination folder and returns the depth its children would have (root children are depth 1). */
export async function destinationDepth(executor: FileExecutor, userId: string, parentId: string | null): Promise<number> {
  if (!parentId) return 1
  const parent = await liveNode(executor, userId, parentId).catch(() => { throw notFound('Folder') })
  if (parent.kind !== 'folder') throw new AppError(400, 'file_parent_not_folder', 'Items can only be placed in folders')
  return (await chainIds(executor, userId, parentId)).length + 1
}

export async function liveSiblingNames(executor: FileExecutor, userId: string, parentId: string | null, excludeId?: string): Promise<Set<string>> {
  const rows = await executor.select({ name: fileNodes.name }).from(fileNodes).where(and(
    eq(fileNodes.ownerUserId, userId),
    parentId ? eq(fileNodes.parentId, parentId) : isNull(fileNodes.parentId),
    isNull(fileNodes.trashedAt),
    excludeId ? ne(fileNodes.id, excludeId) : undefined,
  ))
  return new Set(rows.map((row) => row.name.toLowerCase()))
}

export async function assertNameAvailable(executor: FileExecutor, userId: string, parentId: string | null, name: string, excludeId?: string): Promise<void> {
  if ((await liveSiblingNames(executor, userId, parentId, excludeId)).has(name.toLowerCase())) throw nameConflict(name)
}

export async function availableName(executor: FileExecutor, userId: string, parentId: string | null, desired: string): Promise<string> {
  return nextAvailableName(desired, await liveSiblingNames(executor, userId, parentId))
}

export async function listFolder(userId: string, parentId: string | null): Promise<FileListing> {
  const folder = parentId ? await liveNode(db, userId, parentId) : null
  if (folder && folder.kind !== 'folder') throw notFound('Folder')
  const [ancestors, children] = await Promise.all([
    folder ? ancestorsOf(db, userId, folder) : Promise.resolve([]),
    // Pending uploads stay private to the uploading session until confirmed.
    db.select().from(fileNodes).where(and(
      eq(fileNodes.ownerUserId, userId),
      parentId ? eq(fileNodes.parentId, parentId) : isNull(fileNodes.parentId),
      isNull(fileNodes.trashedAt),
      eq(fileNodes.status, 'ready'),
    )).orderBy(desc(sql`${fileNodes.kind} = 'folder'`), asc(sql`lower(${fileNodes.name})`)),
  ])
  const chatItems = await listFolderChats(db, userId, folder)
  return { folder: folder && toFileNode(folder), ancestors: ancestors.map(toFileNode), children: [...await toFileNodes(db, userId, children), ...chatItems] }
}

export async function getFileNode(userId: string, id: string): Promise<{ node: FileNode; ancestors: FileNode[] }> {
  const access = await resolveFileAccess(db, userId, id)
  if (!access) throw notFound('File')
  return { node: (await toFileNodes(db, userId, [access.node]))[0]!, ancestors: (await ancestorsOf(db, userId, access.node)).map(toFileNode) }
}

export const treeTooDeep = () => new AppError(400, 'file_tree_too_deep', `Folders can be nested at most ${FILE_TREE_MAX_DEPTH} levels deep`)

/** Checks that a new item can be placed in `parentId` (a live folder, or the root). */
export async function assertDestination(executor: FileExecutor, userId: string, parentId: string | null): Promise<void> {
  if (await destinationDepth(executor, userId, parentId) > FILE_TREE_MAX_DEPTH) throw treeTooDeep()
}

export async function createFolderInTx(tx: DatabaseTransaction, userId: string, input: {
  parentId: string | null
  name: string
  suggestionChangeId?: string | null
}): Promise<FileNodeRow> {
  await assertDestination(tx, userId, input.parentId)
  await assertNameAvailable(tx, userId, input.parentId, input.name)
  const [created] = await tx.insert(fileNodes).values({
    id: newId(), ownerUserId: userId, parentId: input.parentId, kind: 'folder', name: input.name,
    sortOrder: await topSortOrder(tx, userId, input.parentId), suggestionChangeId: input.suggestionChangeId ?? null,
  }).returning()
  return created!
}

export async function createFolder(userId: string, input: { parentId: string | null; name: string }): Promise<FileNode> {
  return mutateFileTree(userId, async (tx) => toFileNode(await createFolderInTx(tx, userId, input)))
}

const revisionConflict = () => new AppError(409, 'file_revision_conflict', 'This item changed on another device. Refresh and try again.')

/** Checks that `node` can go into `parentId`: a live folder that is not inside it, within the depth limit. */
export async function assertMovable(tx: DatabaseTransaction, userId: string, node: FileNodeRow, parentId: string | null): Promise<void> {
  if (parentId === node.parentId) return
  if (parentId && (await chainIds(tx, userId, parentId)).includes(node.id)) {
    throw new AppError(400, 'file_move_cycle', 'A folder cannot be moved into itself')
  }
  const height = Math.max(...(await subtree(tx, userId, node.id)).map((row) => row.depth))
  if (await destinationDepth(tx, userId, parentId) + height > FILE_TREE_MAX_DEPTH) throw treeTooDeep()
}

/**
 * Moves and/or renames one live node inside a tree transaction. On a name clash it either fails
 * (explicit renames) or keeps both by suffixing, the way file managers do for moves. Renaming a
 * Markdown document away from .md turns it into an ordinary file holding its Markdown; an Office
 * document keeps its extension, so renaming it to another is refused. Every rename path (the
 * API, agents' moves, undo, and review) goes through here.
 */
export async function moveNodeInTx(tx: DatabaseTransaction, userId: string, node: FileNodeRow, target: {
  parentId: string | null
  name: string
  onConflict: 'fail' | 'rename'
}): Promise<{ row: FileNodeRow; converted: boolean }> {
  if (node.status !== 'ready') throw notFound('File')
  if (node.systemRole && (target.parentId !== node.parentId || target.name !== node.name)) throw systemFolderLocked()
  const kind = docKindOf(node)
  if (kind && kind !== 'markdown' && !isLiveNameForKind(target.name, kind)) throw docExtensionLocked(kind)
  await assertMovable(tx, userId, node, target.parentId)
  if (target.parentId === node.parentId && target.name === node.name) return { row: node, converted: false }
  const taken = await liveSiblingNames(tx, userId, target.parentId, node.id)
  let name = target.name
  if (taken.has(name.toLowerCase())) {
    if (target.onConflict === 'fail') throw nameConflict(name)
    name = nextAvailableName(name, taken)
  }
  // Moved elsewhere, an item goes to the top of its new folder; a pinned one keeps its place in
  // the pinned list.
  const [updated] = await tx.update(fileNodes).set({
    name, parentId: target.parentId, revision: sql`${fileNodes.revision} + 1`, updatedAt: new Date(),
    ...target.parentId !== node.parentId && !node.pinned ? { sortOrder: await topSortOrder(tx, userId, target.parentId) } : {},
  }).where(eq(fileNodes.id, node.id)).returning()
  if (kind === 'markdown' && !isMarkdownName(name)) return { row: await convertDocToBlobInTx(tx, userId, updated!), converted: true }
  return { row: updated!, converted: false }
}

/**
 * Drops ids whose ancestor is also listed, so acting on a folder and its contents together
 * treats the contents as part of the folder, like a file manager selection.
 */
export async function topLevelIds(tx: DatabaseTransaction, userId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)]
  const listed = new Set(unique)
  const result: string[] = []
  for (const id of unique) {
    const ancestors = (await chainIds(tx, userId, id)).slice(1)
    if (!ancestors.some((ancestor) => listed.has(ancestor))) result.push(id)
  }
  return result
}

export async function updateFileNode(userId: string, id: string, input: {
  name?: string
  parentId?: string | null
  expectedRevision?: number
  /** With `rename`, a name already taken in the folder gets a " (n)" suffix instead of failing. */
  onConflict?: 'fail' | 'rename'
  color?: FileColor | null
  icon?: FileIcon | null
}): Promise<FileNode> {
  const restyled = input.color !== undefined || input.icon !== undefined
  if ((await liveChatIds(db, userId, [id])).size) {
    if (restyled) throw new AppError(400, 'validation_error', 'Chats cannot be given a color or icon')
    return updateChatItem(userId, id, input)
  }
  const { node, converted } = await mutateFileTree(userId, async (tx) => {
    let current = await liveNode(tx, userId, id)
    if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) throw revisionConflict()
    if (restyled) {
      // Built-in folders can take a color, but keep their own icon.
      if (current.systemRole && input.icon !== undefined) throw systemFolderLocked()
      // Appearance is not content: the revision and modified time stay as they are.
      const [restyledRow] = await tx.update(fileNodes).set({
        ...input.color !== undefined ? { color: input.color } : {},
        ...input.icon !== undefined ? { icon: input.icon } : {},
      }).where(eq(fileNodes.id, current.id)).returning()
      current = restyledRow!
    }
    const result = await moveNodeInTx(tx, userId, current, {
      parentId: input.parentId === undefined ? current.parentId : input.parentId,
      name: input.name ?? current.name,
      onConflict: input.onConflict ?? 'fail',
    })
    return { node: toFileNode(result.row), converted: result.converted }
  })
  if (converted) await publishDocsClosed([node.id], 'converted')
  return node
}

/** Renames (retitles) or refiles a chat listed in Files. */
async function updateChatItem(userId: string, id: string, input: { name?: string; parentId?: string | null }): Promise<FileNode> {
  return mutateFileTree(userId, async (tx) => {
    const chatsFolderId = await chatsFolderIdOf(tx, userId)
    if (input.name !== undefined) {
      await tx.update(chats).set({ title: input.name.slice(0, 200), updatedAt: new Date() }).where(and(eq(chats.id, id), eq(chats.userId, userId)))
    }
    if (input.parentId !== undefined) return (await moveChatsInTx(tx, userId, [{ id, parentId: input.parentId }], chatsFolderId))[0]!
    const [row] = await tx.select().from(chats).where(and(eq(chats.id, id), eq(chats.userId, userId)))
    return chatToFileNode(row!, chatsFolderId)
  }, CHAT_SCOPES)
}

/** Moves several items atomically. Name clashes keep both items; the response has the final names. */
export async function moveFileNodes(userId: string, items: Array<{ id: string; parentId: string | null; name?: string }>): Promise<FileNode[]> {
  const chatIds = await liveChatIds(db, userId, items.map((item) => item.id))
  const { moved, converted } = await mutateFileTree(userId, async (tx) => {
    const moved: FileNode[] = []
    const converted: string[] = []
    const chatItems = items.filter((item) => chatIds.has(item.id))
    if (chatItems.length) moved.push(...await moveChatsInTx(tx, userId, chatItems, await chatsFolderIdOf(tx, userId)))
    const nodeItems = items.filter((item) => !chatIds.has(item.id))
    const ids = new Set(await topLevelIds(tx, userId, nodeItems.map((item) => item.id)))
    for (const item of nodeItems) {
      if (!ids.delete(item.id)) continue
      const node = await liveNode(tx, userId, item.id)
      const result = await moveNodeInTx(tx, userId, node, { parentId: item.parentId, name: item.name ?? node.name, onConflict: 'rename' })
      moved.push(toFileNode(result.row))
      if (result.converted) converted.push(node.id)
    }
    return { moved, converted }
  }, chatIds.size ? CHAT_SCOPES : undefined)
  await publishDocsClosed(converted, 'converted')
  return moved
}

export async function trashNodeInTx(tx: DatabaseTransaction, userId: string, node: FileNodeRow): Promise<string[]> {
  if (node.status !== 'ready') throw notFound('File')
  if (node.systemRole) throw systemFolderLocked()
  const ids = (await subtree(tx, userId, node.id)).map((row) => row.id)
  // Chats are not trashed with their folder; they go back to the sidebar's unfiled list.
  await tx.update(chats).set({ folderId: null }).where(and(eq(chats.userId, userId), inArray(chats.folderId, ids)))
  // Descendants trashed earlier keep their own trash root so they can still be restored separately.
  const trashed = await tx.update(fileNodes).set({ trashedAt: new Date(), trashRootId: node.id, updatedAt: new Date() })
    .where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, ids), isNull(fileNodes.trashedAt)))
    .returning({ id: fileNodes.id, kind: fileNodes.kind })
  return trashed.filter((row) => row.kind === 'doc').map((row) => row.id)
}

/**
 * Trashes several items atomically and returns the ids that became trash entries (for undo).
 * Chats among them go to the chat trash instead, after the Files items.
 */
export async function trashFileNodes(userId: string, ids: string[]): Promise<string[]> {
  const chatIds = await liveChatIds(db, userId, ids)
  const nodeIds = ids.filter((id) => !chatIds.has(id))
  const { roots, docIds } = !nodeIds.length ? { roots: [], docIds: [] } : await mutateFileTree(userId, async (tx) => {
    const roots = await topLevelIds(tx, userId, nodeIds)
    const docIds: string[] = []
    for (const id of roots) docIds.push(...await trashNodeInTx(tx, userId, await liveNode(tx, userId, id)))
    return { roots, docIds }
  }, CHAT_SCOPES)
  await publishDocsClosed(docIds, 'trashed')
  const trashedChats = chatIds.size ? await mutateFileTree(userId, () => trashChats(userId, [...chatIds]), CHAT_SCOPES) : []
  return [...roots, ...trashedChats]
}

export async function trashFileNode(userId: string, id: string): Promise<void> {
  await trashFileNodes(userId, [id])
}

/**
 * Restores a trashed item with what was trashed along with it. Without a destination it goes back
 * where it was, or to the top level when that folder is still in the trash (as for items inside a
 * trashed folder). With one it goes there instead, like a move.
 */
export async function restoreNodeInTx(tx: DatabaseTransaction, userId: string, id: string, destination?: { parentId: string | null }): Promise<FileNodeRow> {
  const access = await resolveFileAccess(tx, userId, id)
  if (!access || !access.node.trashedAt || !access.node.trashRootId) throw notFound('Trashed item')
  const node = access.node
  const trashRootId = access.node.trashRootId
  const below = await subtree(tx, userId, node.id)
  let parentId: string | null
  if (destination) {
    const height = Math.max(...below.map((row) => row.depth))
    if (await destinationDepth(tx, userId, destination.parentId) + height > FILE_TREE_MAX_DEPTH) throw treeTooDeep()
    parentId = destination.parentId
  } else {
    const parent = node.parentId ? (await resolveFileAccess(tx, userId, node.parentId))?.node : null
    parentId = parent && !parent.trashedAt ? parent.id : null
  }
  const name = await availableName(tx, userId, parentId, node.name)
  // Rename while still trashed; the live-name index only applies once the batch is restored. Put
  // somewhere new, an item goes to the top of that folder, as moved items do.
  await tx.update(fileNodes).set({
    parentId, name, revision: sql`${fileNodes.revision} + 1`,
    ...destination && parentId !== node.parentId && !node.pinned ? { sortOrder: await topSortOrder(tx, userId, parentId) } : {},
  }).where(eq(fileNodes.id, node.id))
  // Items inside that were trashed earlier, on their own, stay in the trash.
  await tx.update(fileNodes).set({ trashedAt: null, trashRootId: null, updatedAt: new Date() }).where(and(
    eq(fileNodes.ownerUserId, userId),
    eq(fileNodes.trashRootId, trashRootId),
    inArray(fileNodes.id, below.map((row) => row.id)),
  ))
  const [restored] = await tx.select().from(fileNodes).where(eq(fileNodes.id, node.id))
  return restored!
}

/**
 * Restores trashed items, including items inside trashed folders; ids of trashed chats (from
 * undoing a trash in Files) recover the chats. With `destination`, everything goes there.
 */
export async function restoreFileNodes(userId: string, ids: string[], destination?: { parentId: string | null }): Promise<FileNode[]> {
  const nodeRows = await db.select({ id: fileNodes.id }).from(fileNodes)
    .where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, [...new Set(ids)])))
  const nodeIds = new Set(nodeRows.map((row) => row.id))
  const chatIds = ids.filter((id) => !nodeIds.has(id))
  return mutateFileTree(userId, async (tx) => {
    // Checked first: recovering chats is not part of this transaction.
    if (destination) await assertDestination(tx, userId, destination.parentId)
    const restored: FileNode[] = []
    const topLevel = await topLevelIds(tx, userId, [...nodeIds])
    for (const id of topLevel) restored.push(toFileNode(await restoreNodeInTx(tx, userId, id, destination)))
    // Items trashed on their own before a folder above them was are not restored with that folder.
    // Listed too, they go back into it, outer ones first so inner ones find their folders live.
    const inner = [...nodeIds].filter((id) => !topLevel.includes(id))
    const depths = new Map(await Promise.all(inner.map(async (id) => [id, (await chainIds(tx, userId, id)).length] as const)))
    for (const id of inner.sort((a, b) => depths.get(a)! - depths.get(b)!)) {
      const [row] = await tx.select({ trashedAt: fileNodes.trashedAt }).from(fileNodes).where(eq(fileNodes.id, id))
      if (row?.trashedAt) restored.push(toFileNode(await restoreNodeInTx(tx, userId, id)))
    }
    if (chatIds.length) {
      const chatsFolderId = await chatsFolderIdOf(tx, userId)
      const recovered = await recoverChats(userId, chatIds)
      restored.push(...destination
        ? await moveChatsInTx(tx, userId, recovered.map((chat) => ({ id: chat.id, parentId: destination.parentId })), chatsFolderId)
        : recovered.map((chat) => chatToFileNode(chat, chatsFolderId)))
    }
    return restored
  }, chatIds.length ? CHAT_SCOPES : undefined)
}

export async function restoreFileNode(userId: string, id: string): Promise<FileNode> {
  return (await restoreFileNodes(userId, [id]))[0]!
}

export async function listTrash(userId: string): Promise<FileNode[]> {
  const rows = await db.select().from(fileNodes).where(and(
    eq(fileNodes.ownerUserId, userId),
    isNotNull(fileNodes.trashedAt),
    eq(fileNodes.trashRootId, fileNodes.id),
  )).orderBy(desc(fileNodes.trashedAt))
  return toFileNodes(db, userId, rows)
}

/**
 * A trashed folder's contents as they were trashed with it, and the trashed folders above it up to
 * the one that was trashed (which the trash lists).
 */
export async function listTrashedFolder(userId: string, id: string): Promise<FileListing> {
  const access = await resolveFileAccess(db, userId, id)
  const folder = access?.node
  if (!folder?.trashedAt || !folder.trashRootId || folder.kind !== 'folder') throw notFound('Folder')
  const [ancestors, children] = await Promise.all([
    ancestorsOf(db, userId, folder),
    db.select().from(fileNodes).where(and(
      eq(fileNodes.ownerUserId, userId),
      eq(fileNodes.parentId, folder.id),
      eq(fileNodes.trashRootId, folder.trashRootId),
      eq(fileNodes.status, 'ready'),
    )).orderBy(desc(sql`${fileNodes.kind} = 'folder'`), asc(sql`lower(${fileNodes.name})`)),
  ])
  return {
    folder: toFileNode(folder),
    ancestors: ancestors.filter((row) => row.trashRootId === folder.trashRootId).map(toFileNode),
    children: await toFileNodes(db, userId, children),
  }
}

/**
 * Permanently deletes items and everything below them, live or trashed, inside a tree
 * transaction. Stored objects (current contents and kept versions) go before rows so a failed
 * purge can be retried without orphaning blobs; a transaction that does more work after the
 * purge passes `deferredKeys` instead and deletes them after commit, so a rollback never leaves
 * rows without their objects. Returns the purged document ids so open editors can be closed
 * after commit. Callers decide what may be purged.
 */
export async function purgeNodesInTx(tx: DatabaseTransaction, userId: string, rootIds: string[], deferredKeys?: string[]): Promise<string[]> {
  if (!rootIds.length) return []
  const ids = new Set<string>()
  for (const rootId of rootIds) for (const row of await subtree(tx, userId, rootId)) ids.add(row.id)
  if (!ids.size) return []
  const rows = await tx.select({ id: fileNodes.id, kind: fileNodes.kind, key: fileNodes.objectKey }).from(fileNodes)
    .where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, [...ids])))
  const versions = await tx.select({ key: fileVersions.objectKey }).from(fileVersions)
    .where(and(eq(fileVersions.userId, userId), inArray(fileVersions.nodeId, [...ids])))
  const assets = await tx.select({ key: fileDocAssets.objectKey }).from(fileDocAssets)
    .where(and(eq(fileDocAssets.userId, userId), inArray(fileDocAssets.nodeId, [...ids])))
  const renditions = await tx.select({ key: fileRenditions.objectKey }).from(fileRenditions)
    .where(and(eq(fileRenditions.userId, userId), inArray(fileRenditions.nodeId, [...ids])))
  const keys = [
    ...rows.flatMap((row) => row.key ?? []),
    ...versions.map((version) => version.key),
    ...assets.map((asset) => asset.key),
    ...renditions.flatMap((rendition) => rendition.key ?? []),
  ]
  if (deferredKeys) deferredKeys.push(...keys)
  else for (const key of keys) await getBlobStore().delete(key)
  // Children, document state, update logs, versions, assets, renditions, and change rows cascade
  // from their nodes.
  await tx.delete(fileNodes).where(and(eq(fileNodes.ownerUserId, userId), inArray(fileNodes.id, rootIds)))
  return rows.filter((row) => row.kind === 'doc').map((row) => row.id)
}

/** Permanently deletes trashed items, or cancels uploads that were never confirmed. */
export async function deleteFileNodes(userId: string, ids: string[]): Promise<void> {
  await mutateFileTree(userId, async (tx) => {
    const unique = [...new Set(ids)]
    for (const id of unique) {
      const access = await resolveFileAccess(tx, userId, id)
      if (!access) throw notFound('File')
      if (!access.node.trashedAt && access.node.status !== 'pending') {
        throw new AppError(409, 'file_not_trashed', 'Move this item to the trash before deleting it permanently')
      }
    }
    return purgeNodesInTx(tx, userId, unique)
  }).then((docIds) => publishDocsClosed(docIds, 'deleted'))
}

export async function deleteFileNode(userId: string, id: string): Promise<void> {
  await deleteFileNodes(userId, [id])
}

export async function emptyTrash(userId: string): Promise<void> {
  await mutateFileTree(userId, async (tx) => {
    const roots = await tx.select({ id: fileNodes.id }).from(fileNodes).where(and(
      eq(fileNodes.ownerUserId, userId),
      isNotNull(fileNodes.trashedAt),
      eq(fileNodes.trashRootId, fileNodes.id),
    ))
    return purgeNodesInTx(tx, userId, roots.map((row) => row.id))
  }).then((docIds) => publishDocsClosed(docIds, 'deleted'))
}

/**
 * Maintenance: drop uploads that were never confirmed and trash past the account's retention
 * setting (all accounts, or just `userId` after it changes its setting).
 */
export async function cleanupFiles(now = new Date(), userId?: string): Promise<void> {
  await ensureUnifiedTrashSince()
  const abandoned = and(
    eq(fileNodes.status, 'pending'),
    lt(fileNodes.createdAt, new Date(now.getTime() - PENDING_FILE_UPLOAD_TTL_MS)),
  )
  const expired = and(
    eq(fileNodes.trashRootId, fileNodes.id),
    sql`${fileNodes.trashedAt} + ${fileTrashRetentionSql(userPreferences.values)} <= ${now.toISOString()}::timestamptz`,
    sql`not ${legacyFileTrashKeptSql(fileNodes.trashedAt, now)}`,
  )
  const due = (executor: FileExecutor, where: SQL | undefined, filter: SQL | undefined) => executor
    .select({ id: fileNodes.id, userId: fileNodes.ownerUserId }).from(fileNodes)
    .leftJoin(userPreferences, eq(userPreferences.userId, fileNodes.ownerUserId))
    .where(and(where, filter)).limit(500)
  // Retention is filtered in SQL so items kept indefinitely never crowd expired ones out of the batch.
  const account = userId ? eq(fileNodes.ownerUserId, userId) : undefined
  const rows = [...await due(db, abandoned, account), ...await due(db, expired, account)]
  const byUser = new Map<string, string[]>()
  for (const row of rows) byUser.set(row.userId, [...byUser.get(row.userId) ?? [], row.id])
  for (const [owner, ids] of byUser) {
    // One account's storage failure must not block cleanup for the others.
    await mutateFileTree(owner, async (tx) => {
      // Checked again under the account's lock: an item restored, or an upload confirmed, since
      // the batch was read stays.
      const scope = and(eq(fileNodes.ownerUserId, owner), inArray(fileNodes.id, ids))
      const still = [...await due(tx, abandoned, scope), ...await due(tx, expired, scope)]
      return purgeNodesInTx(tx, owner, [...new Set(still.map((row) => row.id))])
    })
      .then((docIds) => publishDocsClosed(docIds, 'deleted'))
      .catch(() => undefined)
  }
}

/**
 * Maintenance repair: Markdown documents whose names lack a Markdown extension (created before
 * renames converted them) become ordinary files holding their Markdown, so the extension alone
 * decides. Office documents (`doc_kind` set) are never touched: their state is not Markdown. One
 * that lost its kind (copied by a binary from before kinds) gets it back from its name when its
 * state is of that kind, and is otherwise left alone (`convertDocToBlobInTx` refuses it).
 */
export async function convertMisnamedDocs(limit = 200): Promise<number> {
  const rows = await db.select({ id: fileNodes.id, userId: fileNodes.ownerUserId }).from(fileNodes).where(and(
    eq(fileNodes.kind, 'doc'),
    isNull(fileNodes.docKind),
    sql`${fileNodes.name} !~* '\\.(md|markdown)$'`,
  )).limit(limit)
  let converted = 0
  for (const row of rows) {
    const done = await mutateFileTree(row.userId, async (tx) => {
      const [node] = await tx.select().from(fileNodes).where(eq(fileNodes.id, row.id)).for('update')
      if (!node || docKindOf(node) !== 'markdown' || isMarkdownName(node.name)) return false
      const named = docKindForName(node.name)
      if (named && named !== 'markdown') {
        const held = stateDocKinds(await mergedDocState(tx, node.id))
        if (held.includes(named) && !held.includes('markdown')) {
          await tx.update(fileNodes).set({ docKind: named, mimeType: DOC_KIND_MIME[named], updatedAt: new Date() }).where(eq(fileNodes.id, node.id))
          await tx.update(fileDocs).set({ schemaVersion: docAdapter(named).schemaVersion }).where(eq(fileDocs.nodeId, node.id))
          return 'repaired'
        }
      }
      await convertDocToBlobInTx(tx, row.userId, node)
      return true
    }).catch(() => false)
    if (done === true) {
      converted += 1
      await publishDocsClosed([row.id], 'converted')
    }
  }
  return converted
}
