import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { queryClient } from '../../database/client.js'
import { appendDocUpdate, createDoc, loadYDoc } from '../doc-store.js'
import { undoFileChanges } from './history.js'
import { filesFixture, requireDisposableDatabase, type FilesFixture } from './test-fixtures.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('./test-blob-store.js')
  return { getBlobStore: () => memoryBlobStore(objects) }
})
vi.mock('../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../doc-events.js', () => ({ publishDocsClosed: vi.fn(), publishDocUpdate: vi.fn() }))
vi.mock('../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: vi.fn() } }))

const enabled = process.env.PULPO_FILES_TESTS === 'true'
let files: FilesFixture

/** A live document whose body holds `lines`, one paragraph each. */
async function liveDocument(name: string, parentId: string, lines: string[]) {
  const doc = await createDoc(files.userId, { parentId, name, docKind: 'document' })
  const replica = await loadYDoc(doc.id)
  const vector = Y.encodeStateVector(replica)
  const body = replica.getXmlFragment('body')
  body.delete(0, body.length)
  body.push(lines.map((line) => {
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText(line)])
    return paragraph
  }))
  await appendDocUpdate({ nodeId: doc.id, actorUserId: files.userId, update: Y.encodeStateAsUpdate(replica, vector), origin: 'client' })
  return doc.id
}

describe.skipIf(!enabled)('agents and live Office documents', () => {
  beforeEach(async () => {
    requireDisposableDatabase()
    files = await filesFixture()
  })
  afterAll(async () => { await queryClient.end() })

  it('reads and searches their text and names their kind', async () => {
    const projects = await files.folder('Projects')
    await liveDocument('Memo.docx', projects, ['Quarterly memo', 'Ship the relay'])
    await createDoc(files.userId, { parentId: projects, name: 'Budget.xlsx', docKind: 'spreadsheet' })
    await files.attach({ [projects]: 'read' })
    expect((await files.ok('cat', { path: 'Projects/Memo.docx' })).output).toBe('Quarterly memo\n\nShip the relay')
    expect((await files.ok('cat', { path: 'Projects/Budget.xlsx' })).output).toBe('## Sheet1')
    expect((await files.ok('grep', { pattern: 'relay', path: 'Projects' })).output).toBe('Projects/Memo.docx:3: Ship the relay')
    const listing = (await files.ok('ls', { path: 'Projects' })).output
    expect(listing).toMatch(/Budget\.xlsx {2}\(live spreadsheet \(\.xlsx\)/)
    expect(listing).toMatch(/Memo\.docx {2}\(live document \(\.docx\)/)
  })

  it('does not pull or push them yet, and says so', async () => {
    const projects = await files.folder('Projects')
    await liveDocument('Memo.docx', projects, ['Memo'])
    await files.doc('Notes.md', projects, '# Notes')
    await files.attach({ [projects]: 'write' })
    expect(await files.error('pull', { path: 'Projects/Memo.docx', dest: '/workspace/files/Memo.docx' })).toMatch(/live Office document; pulling it as a file is not supported yet/)
    const pulled = await files.ok('pull', { path: 'Projects', dest: '/workspace/files/Projects' })
    expect(pulled.output).toMatch(/Not pulled: 1 live Office document/)
    expect(pulled.output).toMatch(/ {2}Projects\/Memo\.docx/)
    expect((pulled.data as { files: Array<{ remote: string }> }).files.map((file) => file.remote)).toEqual(['Projects/Notes.md'])
    expect(files.workspace.files.has('/workspace/files/Projects/Memo.docx')).toBe(false)

    files.put('/workspace/files/Memo.docx', 'replacement')
    const result = await files.relay('push', { items: [{ local: '/workspace/files/Memo.docx', remote: 'Projects/Memo.docx', force: true }] })
    expect(result.ok ? JSON.stringify(result.data) : result.error).toMatch(/changing it by pushing a file is not supported yet/)
    expect((await files.ok('cat', { path: 'Projects/Memo.docx' })).output).toBe('Memo')
  })

  it('renames them only within their extension, and undoes a rename', async () => {
    const projects = await files.folder('Projects')
    const memo = await liveDocument('Memo.docx', projects, ['Memo'])
    await files.attach({ [projects]: 'write' })
    expect(await files.error('mv', { from: 'Projects/Memo.docx', to: 'Projects/Memo.md' })).toMatch(/Live documents keep their \.docx extension/)
    expect(await files.error('mv', { from: 'Projects/Memo.docx', to: 'Projects/Memo.pdf' })).toMatch(/keep their \.docx extension/)
    expect((await files.ok('mv', { from: 'Projects/Memo.docx', to: 'Projects/Final.docx' })).output).toMatch(/to "Projects\/Final\.docx"/)
    expect(await files.node(memo)).toMatchObject({ kind: 'doc', docKind: 'document', name: 'Final.docx' })
    await undoFileChanges(files.userId, files.responseId)
    expect(await files.node(memo)).toMatchObject({ kind: 'doc', docKind: 'document', name: 'Memo.docx' })
  })
})
