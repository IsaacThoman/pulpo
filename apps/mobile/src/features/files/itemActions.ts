import { importKindForName, type DocKind } from '@pulpo/contracts/doc-kinds'
import type { FileNode } from '@pulpo/contracts'
import { isMarkdownName } from '@pulpo/contracts'
import { mediaMimeType } from '@pulpo/client-core/files'
import { isQuizFileName } from '@pulpo/client-core/quiz'
import type { ContextMenuAction } from '../../native/ItemContextMenuView'
import { isTrashFolder } from '../trash/folder'
import { appearanceActionTitle, hasAppearance } from './appearance'
import { isBuiltIn, openedKind } from './display'

export type FileItemActionId =
  | 'open'
  | 'add-to-chat'
  | 'open-in-new-chat'
  | 'rename'
  | 'appearance'
  | 'move'
  | 'duplicate'
  | 'pin'
  | 'unpin'
  | 'share'
  | 'save-to-gallery'
  | 'save-to-device'
  | 'accept-suggestion'
  | 'reject-suggestion'
  | 'trash'
  | 'select'

export interface FileItemActionContext {
  /** Agent actions are offered where a chat can take Files (Files on, not a temporary chat). */
  agent: 'new-chat' | 'current-chat' | 'none'
  /** Whether the list can enter selection mode from this menu. */
  selectable: boolean
  /**
   * Where Android can keep a copy of an uploaded file: the gallery (photos and videos), and
   * Downloads or a chosen place, under `deviceLabel`. iOS menus leave it out.
   */
  deviceSaving?: { gallery: boolean; deviceLabel: string }
}

/** Whether a file is a photo or video, which the gallery takes. */
export function isGalleryMedia(node: Pick<FileNode, 'name' | 'mimeType'>): boolean {
  const mime = (node.mimeType ?? '').toLowerCase()
  return mime.startsWith('image/') || Boolean(mediaMimeType(node.name, mime)?.startsWith('video/'))
}

/** The menu for an item, as on the web's context menu, in the order iOS menus put them. */
export function fileItemActions(node: FileNode, context: FileItemActionContext): ContextMenuAction[] {
  const actions: ContextMenuAction[] = [{ id: 'open', title: 'Open', systemImage: openedKind(node) === 'folder' ? 'folder' : 'arrow.up.forward.app', section: 0 }]
  // Chats and shortcuts cannot be attached to a chat; trashed shortcut targets cannot be opened.
  const attachable = node.kind !== 'chat' && node.kind !== 'shortcut' && node.status === 'ready'
  if (attachable && context.agent === 'current-chat') {
    actions.push({ id: 'add-to-chat', title: 'Add to Chat', systemImage: 'plus.bubble', section: 0 })
    actions.push({ id: 'open-in-new-chat', title: 'Open in New Chat', systemImage: 'square.and.pencil', section: 0 })
  } else if (attachable && context.agent === 'new-chat') {
    actions.push({ id: 'open-in-new-chat', title: 'Open in New Chat', systemImage: 'square.and.pencil', section: 0 })
  }
  if (node.suggestion) {
    actions.push({ id: 'accept-suggestion', title: 'Keep Suggested Item', systemImage: 'checkmark.circle', section: 1 })
    actions.push({ id: 'reject-suggestion', title: 'Remove Suggested Item', systemImage: 'xmark.circle', section: 1, destructive: true })
  }
  if (isBuiltIn(node)) {
    // The Chats folder is the sidebar's own list of chats, so it can't be pinned to it, and the
    // trash isn't stored in Files (as on the web).
    if (node.systemRole !== 'chats' && !isTrashFolder(node)) actions.push({ id: node.pinned ? 'unpin' : 'pin', title: node.pinned ? 'Unpin' : 'Pin', systemImage: node.pinned ? 'pin.slash' : 'pin', section: 2 })
    // They keep their own icons, but can be given a color (the trash's is a setting).
    actions.push(appearanceAction(node))
    return actions
  }
  actions.push({ id: 'rename', title: 'Rename', systemImage: 'pencil', section: 2 })
  if (hasAppearance(node)) actions.push(appearanceAction(node))
  actions.push({ id: 'move', title: 'Move…', systemImage: 'folder', section: 2 })
  if (node.kind !== 'chat') actions.push({ id: 'duplicate', title: 'Duplicate', systemImage: 'plus.square.on.square', section: 2 })
  actions.push({ id: node.pinned ? 'unpin' : 'pin', title: node.pinned ? 'Unpin' : 'Pin', systemImage: node.pinned ? 'pin.slash' : 'pin', section: 2 })
  if ((node.kind === 'blob' || node.kind === 'doc') && node.status === 'ready') actions.push({ id: 'share', title: node.kind === 'doc' ? 'Export…' : 'Share…', systemImage: 'square.and.arrow.up', section: 2 })
  if (context.deviceSaving && node.kind === 'blob' && node.status === 'ready') {
    if (context.deviceSaving.gallery && isGalleryMedia(node)) actions.push({ id: 'save-to-gallery', title: 'Save to gallery', systemImage: 'photo.on.rectangle', section: 2 })
    actions.push({ id: 'save-to-device', title: context.deviceSaving.deviceLabel, systemImage: 'square.and.arrow.down', section: 2 })
  }
  if (context.selectable) actions.push({ id: 'select', title: 'Select', systemImage: 'checkmark.circle', section: 3 })
  actions.push({ id: 'trash', title: node.kind === 'chat' ? 'Delete Chat' : 'Move to Trash', systemImage: 'trash', section: 4, destructive: true })
  return actions
}

/** Color and Icon… (Color… for a built-in folder), for files and folders as on the web. */
function appearanceAction(node: FileNode): ContextMenuAction {
  return { id: 'appearance', title: appearanceActionTitle([node]), systemImage: 'paintpalette', section: 2 }
}

export type TrashItemActionId = 'open' | 'restore' | 'restore-to' | 'select' | 'delete-forever'

/**
 * The menu for an item in the trash, as on the web: trashed folders can be looked through, and
 * anything can be restored (into a chosen folder while Files is on) or deleted for good.
 */
export function trashItemActions(node: FileNode, context: { files: boolean; selectable: boolean }): ContextMenuAction[] {
  const actions: ContextMenuAction[] = []
  if (node.kind === 'folder') actions.push({ id: 'open', title: 'Open', systemImage: 'folder', section: 0 })
  actions.push({ id: 'restore', title: 'Restore', systemImage: 'arrow.uturn.backward.circle', section: 1 })
  if (context.files) actions.push({ id: 'restore-to', title: 'Restore To…', systemImage: 'folder', section: 1 })
  if (context.selectable) actions.push({ id: 'select', title: 'Select', systemImage: 'checkmark.circle', section: 2 })
  actions.push({ id: 'delete-forever', title: 'Delete Forever', systemImage: 'trash', section: 3, destructive: true })
  return actions
}

/** How an item opens: a folder in a new Files screen, a document in the editor, and so on. */
export type FileOpenTarget =
  | { type: 'folder'; id: string; name: string }
  | { type: 'document'; id: string; name: string; kind: DocKind }
  | { type: 'office'; id: string; name: string }
  | { type: 'markdown'; id: string; name: string }
  /** A `.quiz` file, taken in the app. */
  | { type: 'quiz'; id: string; name: string }
  /** An uploaded file; `node` is missing behind a shortcut, whose target's details load first. */
  | { type: 'file'; id: string; node?: FileNode }
  | { type: 'chat'; id: string }
  | { type: 'unavailable'; reason: string }

export function fileOpenTarget(node: FileNode): FileOpenTarget {
  if (node.kind === 'shortcut') {
    const target = node.target
    if (!target) return { type: 'unavailable', reason: 'This shortcut’s item no longer exists.' }
    if (!target.available) return { type: 'unavailable', reason: `“${target.name}” is in the trash. Restore it to open this shortcut.` }
    if (target.kind === 'folder') return { type: 'folder', id: target.id, name: target.name }
    if (target.kind === 'chat') return { type: 'chat', id: target.id }
    if (target.kind === 'doc') return { type: 'document', id: target.id, name: target.name, kind: target.docKind ?? 'markdown' }
    if (importKindForName(target.name) || /\.pdf$/i.test(target.name) || target.mimeType === 'application/pdf') return { type: 'office', id: target.id, name: target.name }
    if (isMarkdownName(target.name)) return { type: 'markdown', id: target.id, name: target.name }
    return isQuizFileName(target.name) ? { type: 'quiz', id: target.id, name: target.name } : { type: 'file', id: target.id }
  }
  if (node.status === 'pending') return { type: 'unavailable', reason: `“${node.name}” is still uploading.` }
  if (node.kind === 'folder') return { type: 'folder', id: node.id, name: node.name }
  if (node.kind === 'chat') return { type: 'chat', id: node.id }
  if (node.kind === 'doc') return { type: 'document', id: node.id, name: node.name, kind: node.docKind ?? 'markdown' }
  if (importKindForName(node.name) || /\.pdf$/i.test(node.name) || node.mimeType === 'application/pdf') return { type: 'office', id: node.id, name: node.name }
  if (isMarkdownName(node.name)) return { type: 'markdown', id: node.id, name: node.name }
  if (isQuizFileName(node.name)) return { type: 'quiz', id: node.id, name: node.name }
  return { type: 'file', id: node.id, node }
}
