import { describe, expect, it, vi } from 'vitest'
import { createNewDoc, newDocLabel, newDocName } from './new-docs'

const createDoc = vi.hoisted(() => vi.fn(async () => ({ id: 'new' })))
vi.mock('./api', () => ({ createDoc }))

describe('new documents', () => {
  it('names new documents by kind with their live extension', () => {
    expect(newDocName('markdown')).toBe('Untitled.md')
    expect(newDocName('document')).toBe('Untitled document.docx')
    expect(newDocName('spreadsheet')).toBe('Untitled spreadsheet.xlsx')
    expect(newDocName('presentation')).toBe('Untitled presentation.pptx')
  })

  it('keeps "New file" while Markdown is the only kind on offer', () => {
    expect(newDocLabel('markdown', true)).toBe('New file')
    expect(newDocLabel('markdown', false)).toBe('Markdown note')
    expect(newDocLabel('spreadsheet', false)).toBe('Spreadsheet')
  })

  it('creates documents of the kind asked for', async () => {
    await createNewDoc('folder', 'presentation')
    expect(createDoc).toHaveBeenCalledWith('folder', 'Untitled presentation.pptx', { docKind: 'presentation' })
    await createNewDoc(null, 'markdown', 'Notes.md')
    expect(createDoc).toHaveBeenLastCalledWith(null, 'Notes.md', { docKind: 'markdown' })
  })
})
