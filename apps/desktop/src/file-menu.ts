import type { MenuItemConstructorOptions } from 'electron'
import type { DesktopCommand, DesktopNewFileKind } from './globals'

const NEW_FILE_ITEMS: Record<DesktopNewFileKind, { label: string; command: DesktopCommand }> = {
  document: { label: 'New Document', command: 'files-new-document' },
  spreadsheet: { label: 'New Spreadsheet', command: 'files-new-spreadsheet' },
  presentation: { label: 'New Presentation', command: 'files-new-presentation' },
  markdown: { label: 'New Markdown Note', command: 'files-new-markdown' },
}

const NEW_FILE_ORDER: readonly DesktopNewFileKind[] = ['document', 'spreadsheet', 'presentation', 'markdown']

/** Validates the kinds the page asks the File menu to offer; anything else is refused. */
export function newFileKinds(value: unknown): DesktopNewFileKind[] {
  if (!Array.isArray(value) || value.length > NEW_FILE_ORDER.length || value.some((kind) => !NEW_FILE_ORDER.includes(kind))) {
    throw new Error('Invalid menu state.')
  }
  return NEW_FILE_ORDER.filter((kind) => value.includes(kind))
}

/**
 * The File menu. While the page shows Files tabs it gets browser-style tab items: Cmd/Ctrl+W
 * closes the active tab, and closing the window moves to Shift+Cmd/Ctrl+W. With Files on, it
 * offers new documents of the kinds the signed-in server hosts.
 */
export function fileMenuItems(filesTabs: boolean, send: (command: DesktopCommand) => void, newFiles: readonly DesktopNewFileKind[] = []): MenuItemConstructorOptions[] {
  const newChat: MenuItemConstructorOptions = { label: 'New Chat', accelerator: 'CmdOrCtrl+N', click: () => send('new-chat') }
  const newDocs: MenuItemConstructorOptions[] = newFiles.map((kind) => ({ label: NEW_FILE_ITEMS[kind].label, click: () => send(NEW_FILE_ITEMS[kind].command) }))
  const creating: MenuItemConstructorOptions[] = newDocs.length ? [newChat, ...newDocs] : [newChat]
  if (!filesTabs) return [...creating, { type: 'separator' }, { role: 'close' }]
  return [
    ...creating,
    { type: 'separator' },
    { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: () => send('files-new-tab') },
    { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+T', click: () => send('files-reopen-tab') },
    { type: 'separator' },
    { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => send('files-close-tab') },
    { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' },
  ]
}
