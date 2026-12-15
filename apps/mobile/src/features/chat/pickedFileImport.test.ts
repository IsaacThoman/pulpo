import { describe, expect, it, vi } from 'vitest'
import { importedFileAttachment, importPickedFiles, pickedFileImports, type ImportedPickedFile } from './pickedFileImport'

function ids() {
  let next = 0
  return () => `file-${++next}`
}

describe('picked file imports', () => {
  it('makes a placeholder for each picked file in the draft it was picked for', () => {
    expect(pickedFileImports([
      { uri: 'content://a', name: 'report.pdf', mimeType: 'application/pdf', size: 1200 },
      { uri: 'content://b', name: 'notes', mimeType: null, size: null },
    ], 'chat:1', ids())).toEqual([
      { id: 'file-1', scope: 'chat:1', name: 'report.pdf', mimeType: 'application/pdf', size: 1200, source: 'content://a' },
      { id: 'file-2', scope: 'chat:1', name: 'notes', mimeType: 'application/octet-stream', size: undefined, source: 'content://b' },
    ])
  })

  it('copies the wanted files one at a time and reports the ones that fail', async () => {
    const items = pickedFileImports([
      { uri: 'content://a', name: 'a.txt' },
      { uri: 'content://b', name: 'b.txt' },
      { uri: 'content://c', name: 'c.txt' },
      { uri: 'content://d', name: 'd.txt' },
    ], null, ids())
    const order: string[] = []
    const importFile = vi.fn(async (source: string): Promise<ImportedPickedFile> => {
      order.push(source)
      if (source === 'content://b') throw new Error('The file is no longer available.')
      if (source === 'content://d') throw new Error('')
      return { uri: `file:///copies/${source.slice(-1)}`, name: `${source.slice(-1)}.txt`, mimeType: 'text/plain', size: 3 }
    })
    const settled: Array<[string, string | null]> = []

    const problems = await importPickedFiles(items, importFile, (item) => item.name !== 'c.txt', (item, file) => settled.push([item.name, file?.uri ?? null]))

    expect(order).toEqual(['content://a', 'content://b', 'content://d'])
    expect(settled).toEqual([['a.txt', 'file:///copies/a'], ['b.txt', null], ['c.txt', null], ['d.txt', null]])
    expect(problems).toEqual(['b.txt: The file is no longer available.', 'd.txt: Pulpo couldn’t read this file.'])
  })

  it('turns a finished copy into a local attachment under the placeholder id', () => {
    expect(importedFileAttachment('file-1', { uri: 'file:///copies/photo.png', name: 'photo.png', mimeType: 'image/png', size: 10 })).toEqual({
      id: 'file-1', localId: 'file-1', kind: 'image', mimeType: 'image/png', name: 'photo.png', size: 10, uri: 'file:///copies/photo.png', state: 'local',
    })
    expect(importedFileAttachment('file-2', { uri: 'file:///copies/a.pdf', name: 'a.pdf', mimeType: 'application/pdf', size: 10 }).kind).toBe('file')
  })
})
