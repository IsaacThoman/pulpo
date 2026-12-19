import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import type { FileNode } from '@pulpo/contracts'
import { chats, fileNodes } from '../database/schema.js'
import { AppError, notFound } from '../lib/errors.js'
import { accessibleChatCondition } from '../chats/temporary.js'
import { resolveFileAccess, type FileExecutor, type FileNodeRow } from './access.js'
import { topChatOrder, topSortOrder } from './order.js'

type ChatRow = typeof chats.$inferSelect

/**
 * Chats filed in Files folders are listed as `chat` items. A chat with no folder sits directly
 * in the Chats folder, which is the sidebar's unfiled list, unless it is at the top of My files.
 */
export function chatToFileNode(chat: Pick<ChatRow, 'id' | 'folderId' | 'inFilesRoot' | 'title' | 'pinned' | 'sortOrder' | 'createdAt' | 'updatedAt'>, chatsFolderId: string | null): FileNode {
  return {
    id: chat.id,
    parentId: chat.inFilesRoot ? null : chat.folderId ?? chatsFolderId,
    kind: 'chat',
    name: chat.title,
    status: 'ready',
    mimeType: null,
    sizeBytes: 0,
    revision: 0,
    trashedAt: null,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
    systemRole: null,
    sortOrder: chat.sortOrder,
    pinned: chat.pinned,
  }
}

const liveChat = (userId: string) => and(
  eq(chats.userId, userId),
  isNull(chats.deletedAt),
  eq(chats.temporary, false),
  accessibleChatCondition(),
)

const chatFileNodeColumns = {
  id: chats.id,
  folderId: chats.folderId,
  inFilesRoot: chats.inFilesRoot,
  title: chats.title,
  pinned: chats.pinned,
  sortOrder: chats.sortOrder,
  createdAt: chats.createdAt,
  updatedAt: chats.updatedAt,
} as const

/** The chats inside `folder` (null is the top of My files). */
export async function listFolderChats(executor: FileExecutor, userId: string, folder: FileNodeRow | null): Promise<FileNode[]> {
  if (!folder) {
    const rows = await executor.select(chatFileNodeColumns).from(chats).where(and(liveChat(userId), isNull(chats.folderId), eq(chats.inFilesRoot, true)))
    return rows.map((chat) => chatToFileNode(chat, null))
  }
  const rows = await executor.select(chatFileNodeColumns).from(chats).where(and(
    liveChat(userId),
    folder.systemRole === 'chats'
      ? or(eq(chats.folderId, folder.id), and(isNull(chats.folderId), eq(chats.inFilesRoot, false)))
      : eq(chats.folderId, folder.id),
  ))
  return rows.map((chat) => chatToFileNode(chat, folder.systemRole === 'chats' ? folder.id : null))
}

/** Which of `ids` are the account's live chats rather than Files items. */
export async function liveChatIds(executor: FileExecutor, userId: string, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set()
  const rows = await executor.select({ id: chats.id }).from(chats).where(and(liveChat(userId), inArray(chats.id, [...new Set(ids)])))
  return new Set(rows.map((row) => row.id))
}

/**
 * The `chats.folder_id` for filing a chat in `parentId`: a live folder the account owns. The
 * Chats folder and the top of My files both mean the sidebar's unfiled list (null).
 */
export async function chatFolderId(executor: FileExecutor, userId: string, parentId: string | null): Promise<string | null> {
  if (!parentId) return null
  const access = await resolveFileAccess(executor, userId, parentId)
  if (!access || access.node.trashedAt || access.node.status !== 'ready') throw notFound('Folder')
  if (access.node.kind !== 'folder') throw new AppError(400, 'file_parent_not_folder', 'Items can only be placed in folders')
  return access.node.systemRole === 'chats' ? null : access.node.id
}

/**
 * Files chats into folders (null is the top of My files), at the top of each. Pinned chats stay
 * pinned, in their place in the pinned list, as other Files items do. Returns them as items, as
 * they now appear in Files.
 */
export async function moveChatsInTx(executor: FileExecutor, userId: string, items: Array<{ id: string; parentId: string | null }>, chatsFolderId: string | null): Promise<FileNode[]> {
  const moved: FileNode[] = []
  for (const item of items) {
    const [chat] = await executor.select({ pinned: chats.pinned }).from(chats).where(and(eq(chats.id, item.id), liveChat(userId)))
    if (!chat) throw notFound('Chat')
    const inFilesRoot = item.parentId === null
    const folderId = inFilesRoot ? null : await chatFolderId(executor, userId, item.parentId)
    const sortOrder = chat.pinned ? undefined : inFilesRoot ? await topSortOrder(executor, userId, null) : await topChatOrder(executor, userId, folderId)
    const [row] = await executor.update(chats).set({ folderId, inFilesRoot, sortOrder }).where(and(eq(chats.id, item.id), liveChat(userId))).returning()
    moved.push(chatToFileNode(row!, chatsFolderId))
  }
  return moved
}

/** The account's Chats folder, if it has been created. */
export async function chatsFolderIdOf(executor: FileExecutor, userId: string): Promise<string | null> {
  const [row] = await executor.select({ id: fileNodes.id }).from(fileNodes)
    .where(and(eq(fileNodes.ownerUserId, userId), eq(fileNodes.systemRole, 'chats'))).limit(1)
  return row?.id ?? null
}
