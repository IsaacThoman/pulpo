import type { FileNode } from '@pulpo/contracts'
import { expect, it, vi } from 'vitest'
import { fileIcon, fileKindLabel } from './display'

vi.mock('../../api/client', () => ({}))

it.each([
  ['document', 'docx', 'Document', '#0A84FF'], ['spreadsheet', 'xlsx', 'Spreadsheet', '#059669'],
  ['presentation', 'pptx', 'Presentation', '#EA580C'], ['markdown', 'md', 'Markdown', '#8E8E93'],
] as const)('distinguishes live %s and uploaded files', (docKind, ext, label, tint) => {
  const node = { kind: 'doc', name: 'Draft.' + ext, docKind } as FileNode
  expect(fileIcon(node).tint).toBe(tint)
  expect(fileKindLabel(node)).toBe(label)
  expect(fileIcon({ ...node, kind: 'blob', docKind: null }).tint).toBe(tint)
  expect(fileIcon({ ...node, color: 'red' }).tint).toBe('#FF3B30')
})

it('labels PDF and legacy uploads', () => {
  for (const [name, label] of [['Brief.pdf', 'PDF'], ['Report.odt', 'OpenDocument text'], ['Data.csv', 'CSV'], ['Talk.ppt', 'PowerPoint presentation']]) {
    expect(fileKindLabel({ kind: 'blob', name } as FileNode)).toBe(label)
  }
})
