import type { SidebarFolder, SidebarState } from '@pulpo/contracts'
import { expect, it } from 'vitest'
import { folderOutline } from './folder-outline'

function folder(id: string, parentId: string | null, name = id): SidebarFolder {
  return { id, parentId, name, systemRole: null }
}

const sidebar: SidebarState = {
  chatsFolderId: 'chats',
  archiveFolderId: 'archive',
  folders: [
    folder('ten', 'chats', 'Project 10'),
    folder('chats', null),
    folder('old', 'archive'),
    folder('nested', 'child'),
    folder('child', 'two'),
    folder('two', 'chats', 'project 2'),
    folder('tie', 'chats', 'PROJECT 2'),
    folder('pinned', 'outside'),
    folder('archive', null),
  ],
}

it('sorts each level naturally and stably, then appends Archive without including unrelated pinned trees', () => {
  const before = structuredClone(sidebar)
  const rows = folderOutline(sidebar, true)
  expect(rows.map(({ folder, depth }) => [folder.id, depth])).toEqual([
    ['two', 0], ['child', 1], ['nested', 2], ['tie', 0], ['ten', 0], ['archive', 0], ['old', 1],
  ])
  expect(rows.every((row) => !row.blocked)).toBe(true)
  expect(sidebar).toEqual(before)
})

it('omits the entire Archive tree without Files and handles missing roots', () => {
  expect(folderOutline(sidebar, false).map(({ folder }) => folder.id)).toEqual(['two', 'child', 'nested', 'tie', 'ten'])
  expect(folderOutline({ ...sidebar, folders: [] }, true)).toEqual([])
})

it('blocks only selected folders and their descendants across both trees', () => {
  const blocked = (...ids: string[]) => folderOutline(sidebar, true, ids).filter((row) => row.blocked).map(({ folder }) => folder.id)
  expect(blocked('child')).toEqual(['child', 'nested'])
  expect(blocked('two', 'child', 'archive', 'chat-id')).toEqual(['two', 'child', 'nested', 'archive', 'old'])
  expect(blocked('file-id', 'chat-id')).toEqual([])
})
