import type { FileNode } from '@pulpo/contracts'
import { expect, it } from 'vitest'
import { newDocName, renameBase, renameValue } from './docKinds'

it.each([['document', '.docx'], ['spreadsheet', '.xlsx'], ['presentation', '.pptx']] as const)('creates and renames %s without swapping the extension', (docKind, ext) => {
  const name = newDocName(docKind, [])
  const node = { name, kind: 'doc', docKind } as FileNode
  const copy = newDocName(docKind, [node])
  expect(copy).not.toBe(name)
  expect(copy.endsWith(ext)).toBe(true)
  expect(renameBase(node)).toBe(name.slice(0, -ext.length))
  expect(renameValue(node, ' Budget Q1.2 ')).toBe('Budget Q1.2' + ext)
  expect(renameValue(node, 'Budget' + ext)).toBe('Budget' + ext)
  for (const suffix of ['.md', '.pdf', '.odt', '.csv', '.pptx', '.xlsx', '.docx'].filter((item) => item !== ext)) {
    expect(renameValue(node, 'Budget' + suffix)).toBeNull()
  }
})

it('leaves uploaded files and Markdown eligible for ordinary renames', () => {
  for (const kind of ['blob', 'doc'] as const) expect(renameValue({ kind, docKind: 'markdown' }, 'Notes.txt')).toBe('Notes.txt')
})
