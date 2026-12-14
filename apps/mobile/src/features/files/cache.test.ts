// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { MOBILE_SCHEMA } from '../../data/schema'

const database = vi.hoisted(() => ({ current: null as DatabaseSync | null }))

const paths = vi.hoisted(() => new Set<string>())
vi.mock('expo-file-system', () => {
  class Directory {
    uri: string
    constructor(...parts: string[]) { this.uri = parts.join('/') }
    get exists() { return paths.has(this.uri) }
    get parentDirectory(): Directory { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))) }
    list() { return [...paths].filter((path) => path.startsWith(this.uri + '/')) }
    delete() { paths.delete(this.uri) }
  }
  return { File: Directory, Directory, Paths: { cache: '/cache' } }
})
vi.mock('../../store/preferences', () => ({ usePreferencesStore: { getState: () => ({ attachmentCacheMb: 100 }) } }))
vi.mock('../../data/database', () => ({
  getValue: async () => null,
  setValue: async () => undefined,
  withMobileDatabase: async <T,>(operation: (db: unknown) => Promise<T>) => operation({
    getFirstAsync: async (source: string, ...params: string[]) => database.current!.prepare(source).get(...params),
    getAllAsync: async (source: string, ...params: string[]) => database.current!.prepare(source).all(...params),
    runAsync: async (source: string, ...params: Array<string | number | null>) => database.current!.prepare(source).run(...params),
  }),
}))

const { forgetStaleDocCopies, recordCachedFile } = await import('./cache')

const NAMESPACE = 'https://pulpo.test|a'

function storeCopy(id: string) {
  database.current!.prepare('INSERT INTO file_docs(namespace, doc_id, state, schema_version, dirty, size_bytes, opened_at) VALUES (?, ?, ?, 2, 1, 1, 1)').run(NAMESPACE, id, new Uint8Array([0]))
  database.current!.prepare('INSERT INTO file_doc_updates(namespace, doc_id, data) VALUES (?, ?, ?)').run(NAMESPACE, id, new Uint8Array([0]))
}

describe('stored document copies', () => {
  it('are forgotten for items that are no longer documents, even with unsynced edits', async () => {
    database.current = new DatabaseSync(':memory:')
    database.current.exec(MOBILE_SCHEMA)
    storeCopy('became-a-file')
    storeCopy('still-a-document')
    await forgetStaleDocCopies(NAMESPACE, [
      { id: 'BECAME-A-FILE', kind: 'blob' },
      { id: 'still-a-document', kind: 'doc' },
      { id: 'a-folder', kind: 'folder' },
    ])
    const docs = database.current.prepare('SELECT doc_id FROM file_docs ORDER BY doc_id').all()
    const updates = database.current.prepare('SELECT doc_id FROM file_doc_updates ORDER BY doc_id').all()
    expect(docs).toEqual([{ doc_id: 'still-a-document' }])
    expect(updates).toEqual([{ doc_id: 'still-a-document' }])
  })
})

it('prunes empty Office download directories on eviction and preserves siblings', async () => {
  database.current = new DatabaseSync(':memory:')
  database.current.exec(MOBILE_SCHEMA)
  const item = '/cache/files/id'
  const old = item + '/old/preview.pdf'
  const current = item + '/current/preview.pdf'
  for (const path of ['/cache/files', item, item + '/old', old, item + '/current', current]) paths.add(path)
  const record = (uri: string) => recordCachedFile(NAMESPACE, 'pdf:id', uri, { uri, size: 100 } as Parameters<typeof recordCachedFile>[3])
  await record(old)
  await record(current)
  expect([...paths]).toEqual(['/cache/files', item, item + '/current', current])
})
