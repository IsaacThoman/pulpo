// @vitest-environment node
import type { FileNode } from '@pulpo/contracts'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../api/client', () => ({ ApiError: class extends Error {}, isNetworkError: () => false }))

const { fileItemActions, fileOpenTarget, isGalleryMedia, trashItemActions } = await import('./itemActions')
const { trashFolderNode } = await import('../trash/folder')

const folder = (systemRole: FileNode['systemRole']) => ({ id: 'folder', kind: 'folder', name: 'Folder', status: 'ready', pinned: false, systemRole }) as unknown as FileNode

describe('Files item menus', () => {
  it('offer Pin on built-in folders, except the Chats folder the sidebar already lists', () => {
    const ids = (node: FileNode) => fileItemActions(node, { agent: 'none', selectable: true }).map((action) => action.id)
    expect(ids(folder('archive'))).toContain('pin')
    expect(ids(folder('chats'))).not.toContain('pin')
    expect(ids(folder(null))).toContain('pin')
  })

  it('leave the trash where it is, offering only to open it and give it a color', () => {
    const actions = fileItemActions(trashFolderNode(), { agent: 'none', selectable: true })
    expect(actions.map((action) => action.id)).toEqual(['open', 'appearance'])
    expect(actions.at(-1)?.title).toBe('Color…')
  })

  it('offer a color and icon for files and folders, but not chats or shortcuts (as on the web)', () => {
    const appearance = (node: FileNode) => fileItemActions(node, { agent: 'none', selectable: true }).find((action) => action.id === 'appearance')?.title
    expect(appearance(folder(null))).toBe('Color and Icon…')
    expect(appearance({ ...folder(null), kind: 'doc' } as FileNode)).toBe('Color and Icon…')
    expect(appearance(folder('archive'))).toBe('Color…')
    expect(appearance({ ...folder(null), kind: 'chat' } as FileNode)).toBeUndefined()
    expect(appearance({ ...folder(null), kind: 'shortcut' } as FileNode)).toBeUndefined()
  })

  it('offer saving a ready file to the device on Android, and photos and videos to the gallery', () => {
    const file = (name: string, mimeType: string, status = 'ready') => ({ id: 'file', kind: 'blob', name, status, mimeType, pinned: false }) as unknown as FileNode
    const saving = (node: FileNode) => fileItemActions(node, { agent: 'none', selectable: true, deviceSaving: { gallery: true, deviceLabel: 'Save to Downloads' } })
      .filter((action) => action.id === 'save-to-gallery' || action.id === 'save-to-device').map((action) => action.title)
    expect(saving(file('beach.jpg', 'image/jpeg'))).toEqual(['Save to gallery', 'Save to Downloads'])
    expect(saving(file('clip.mov', 'application/octet-stream'))).toEqual(['Save to gallery', 'Save to Downloads'])
    expect(saving(file('report.pdf', 'application/pdf'))).toEqual(['Save to Downloads'])
    expect(saving(file('beach.jpg', 'image/jpeg', 'pending'))).toEqual([])
    expect(saving({ ...folder(null), kind: 'doc' } as FileNode)).toEqual([])
    expect(fileItemActions(file('beach.jpg', 'image/jpeg'), { agent: 'none', selectable: true }).map((action) => action.id)).not.toContain('save-to-device')
  })

  it('tell photos and videos from other files', () => {
    expect(isGalleryMedia({ name: 'beach.png', mimeType: 'image/png' })).toBe(true)
    expect(isGalleryMedia({ name: 'clip.mp4', mimeType: null })).toBe(true)
    expect(isGalleryMedia({ name: 'song.mp3', mimeType: 'audio/mpeg' })).toBe(false)
    expect(isGalleryMedia({ name: 'notes.txt', mimeType: 'text/plain' })).toBe(false)
  })

  it('restore or delete trashed items, and open trashed folders', () => {
    const ids = (node: FileNode, files: boolean) => trashItemActions(node, { files, selectable: true }).map((action) => action.id)
    expect(ids(folder(null), true)).toEqual(['open', 'restore', 'restore-to', 'select', 'delete-forever'])
    expect(ids({ ...folder(null), kind: 'chat' } as FileNode, false)).toEqual(['restore', 'select', 'delete-forever'])
  })
})

describe('opening Files items', () => {
  const blob = (name: string) => ({ id: 'file', kind: 'blob', name, status: 'ready', mimeType: 'application/json' }) as unknown as FileNode

  it('takes quizzes in the app, and previews other files', () => {
    expect(fileOpenTarget(blob('Capitals.QUIZ'))).toEqual({ type: 'quiz', id: 'file', name: 'Capitals.QUIZ' })
    expect(fileOpenTarget(blob('Notes.md'))).toMatchObject({ type: 'markdown' })
    expect(fileOpenTarget(blob('data.json'))).toMatchObject({ type: 'file', id: 'file' })
  })

  it('takes a quiz behind a shortcut in the app', () => {
    const shortcut = { id: 'shortcut', kind: 'shortcut', name: 'Capitals.quiz', status: 'ready', target: { id: 'file', kind: 'blob', name: 'Capitals.quiz', available: true } } as unknown as FileNode
    expect(fileOpenTarget(shortcut)).toEqual({ type: 'quiz', id: 'file', name: 'Capitals.quiz' })
  })
})

describe('Office targets', () => {
  it.each(['docx', 'doc', 'odt', 'rtf', 'xlsx', 'xls', 'csv', 'ods', 'pptx', 'ppt', 'odp', 'pdf'])('previews an uploaded %s directly and through shortcuts', (ext) => {
    const node = { id: 'item', name: 'File.' + ext.toUpperCase(), kind: 'blob', status: 'ready' } as FileNode
    const shortcut = { kind: 'shortcut', target: { ...node, available: true } } as unknown as FileNode
    for (const item of [node, shortcut]) expect(fileOpenTarget(item)).toEqual({ type: 'office', id: 'item', name: node.name })
    expect(fileOpenTarget({ ...node, status: 'pending' })).toMatchObject({ type: 'unavailable' })
  })
  it('opens a live workbook directly and through shortcuts', () => {
    const node = { id: 'book', kind: 'doc', docKind: 'spreadsheet', name: 'Book.xlsx' } as FileNode
    const shortcut = { kind: 'shortcut', target: { ...node, available: true } } as unknown as FileNode
    for (const item of [node, shortcut]) expect(fileOpenTarget(item)).toMatchObject({ type: 'document', id: 'book', kind: 'spreadsheet' })
  })
})
