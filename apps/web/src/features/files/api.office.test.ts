// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { createDoc, downloadDoc, downloadDocExport, downloadDocMarkdown, downloadOriginalVersion, fetchImportPreview, fetchOriginalVersion, fileExportPath, importOfficeFile, restoreOriginalVersion } from './api'

const lib = vi.hoisted(() => ({ apiRequest: vi.fn(), fetchApiBlob: vi.fn() }))
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), ...lib }))
vi.mock('@/stores/auth', () => ({ useAuth: { getState: () => ({}) } }))

let saved: Array<{ name: string }>
beforeEach(() => {
  saved = []
  // jsdom has no object URLs; this file's environment is its own.
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push({ name: this.download }) })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Office file API', () => {
  it('creates documents of a kind, sending no kind for Markdown', async () => {
    lib.apiRequest.mockResolvedValue({ id: 'new' })
    await createDoc('folder', 'Budget.xlsx', { docKind: 'spreadsheet' })
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/docs', { method: 'POST', body: { parentId: 'folder', name: 'Budget.xlsx', docKind: 'spreadsheet', markdown: undefined } })
    await createDoc(null, 'Notes.md', { docKind: 'markdown', markdown: '# Hi' })
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/docs', { method: 'POST', body: { parentId: null, name: 'Notes.md', docKind: undefined, markdown: '# Hi' } })
  })

  it('builds export paths', () => {
    expect(fileExportPath('doc', 'native')).toBe('/api/files/doc/export?format=native')
    expect(fileExportPath('doc', 'csv', 'Q3 & Q4')).toBe('/api/files/doc/export?format=csv&sheet=Q3+%26+Q4')
  })

  it('downloads exports under the base name with the format extension', async () => {
    lib.fetchApiBlob.mockResolvedValue(new Blob(['x']))
    await downloadDocExport({ id: 'doc', name: 'Budget.xlsx' }, 'spreadsheet', 'csv', { sheet: 'Q3' })
    expect(lib.fetchApiBlob).toHaveBeenCalledWith('/api/files/doc/export?format=csv&sheet=Q3')
    expect(saved.at(-1)!.name).toBe('Budget.csv')
    await downloadDocExport({ id: 'doc', name: 'Budget.xlsx' }, 'spreadsheet', 'native')
    expect(saved.at(-1)!.name).toBe('Budget.xlsx')
  })

  it('downloads each live document in its own format', async () => {
    lib.fetchApiBlob.mockResolvedValue(new Blob(['x']))
    lib.apiRequest.mockResolvedValue({ name: 'Notes.md', markdown: '# Notes' })
    await downloadDoc({ id: 'deck', name: 'Deck.pptx', docKind: 'presentation' })
    expect(lib.fetchApiBlob).toHaveBeenLastCalledWith('/api/files/deck/export?format=native')
    expect(saved.at(-1)!.name).toBe('Deck.pptx')
    // Nodes cached before kinds existed tell by their extension.
    await downloadDoc({ id: 'sheet', name: 'Budget.xlsx' })
    expect(lib.fetchApiBlob).toHaveBeenLastCalledWith('/api/files/sheet/export?format=native')
    await downloadDoc({ id: 'notes', name: 'Notes.md', docKind: null })
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/notes/markdown')
    expect(saved.at(-1)!.name).toBe('Notes.md')
  })

  it('keeps Markdown names and adds .md to names without it', async () => {
    await downloadDocMarkdown({ id: 'notes', name: 'Notes.markdown' }, '# Notes')
    expect(saved.at(-1)!.name).toBe('Notes.markdown')
    await downloadDocMarkdown({ id: 'notes', name: 'Notes' }, '# Notes')
    expect(saved.at(-1)!.name).toBe('Notes.md')
  })

  it('previews and runs imports', async () => {
    lib.apiRequest.mockResolvedValue({})
    await fetchImportPreview('upload')
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/upload/import-preview', undefined)
    const signal = new AbortController().signal
    await fetchImportPreview('upload', signal)
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/upload/import-preview', { signal })
    await importOfficeFile('upload', { expectedChecksum: 'abc' })
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/upload/import', { method: 'POST', body: { expectedChecksum: 'abc' } })
  })

  it('reads, downloads, and restores the upload a document came from', async () => {
    lib.apiRequest.mockResolvedValueOnce({ name: 'Report.doc' })
    expect(await fetchOriginalVersion('doc')).toEqual({ name: 'Report.doc' })
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/doc/original')
    // None kept (never imported, or past its retention).
    lib.apiRequest.mockRejectedValueOnce(new ApiError(404, 'not_found', 'gone'))
    expect(await fetchOriginalVersion('doc')).toBeNull()
    lib.apiRequest.mockRejectedValueOnce(new ApiError(500, 'server_error', 'down'))
    await expect(fetchOriginalVersion('doc')).rejects.toMatchObject({ status: 500 })
    lib.fetchApiBlob.mockResolvedValue(new Blob(['x']))
    await downloadOriginalVersion('doc', { name: 'Report.doc' })
    expect(lib.fetchApiBlob).toHaveBeenLastCalledWith('/api/files/doc/original/content')
    expect(saved.at(-1)!.name).toBe('Report.doc')
    lib.apiRequest.mockResolvedValueOnce({ id: 'restored' })
    await restoreOriginalVersion('doc')
    expect(lib.apiRequest).toHaveBeenLastCalledWith('/api/files/doc/original/restore', { method: 'POST' })
  })
})
