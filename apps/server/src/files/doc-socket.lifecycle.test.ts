import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { DOC_SCHEMA_VERSION } from '@pulpo/client-core/doc-schema'
import { OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts'

vi.mock('./doc-store.js', () => ({ appendDocUpdate: vi.fn(), loadDocUpdate: vi.fn(), MAX_DOC_UPDATE_BYTES: 1_000_000 }))
vi.mock('./request.js', () => ({ filesFeatureEnabled: vi.fn() }))
vi.mock('./access.js', () => ({ resolveFileAccess: vi.fn() }))
vi.mock('../database/client.js', () => ({ db: {} }))

const { appendDocUpdate, loadDocUpdate } = await import('./doc-store.js')
const { filesFeatureEnabled } = await import('./request.js')
const { resolveFileAccess } = await import('./access.js')
const { bindDocSocket, docRoom } = await import('./doc-socket.js')
const docId = 'abcdefab-0000-4000-8000-000000000001'

function socketFixture() {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  const socket = {
    connected: true,
    data: { user: { id: 'owner' }, actorUser: { id: 'owner' } },
    rooms: new Set<string>(),
    on: (event: string, handler: (...args: unknown[]) => void) => handlers.set(event, handler),
    join: vi.fn(async (room: string) => { socket.rooms.add(room) }),
    leave: vi.fn(async (room: string) => { socket.rooms.delete(room) }),
    to: () => ({ emit: vi.fn(), volatile: { emit: vi.fn() } }),
  }
  bindDocSocket(socket as unknown as Parameters<typeof bindDocSocket>[0])
  return {
    socket,
    emit: (event: string, data?: unknown) => handlers.get(event)!(data),
    request: (event: string, data: unknown) => new Promise<unknown>((resolve) => handlers.get(event)!(data, resolve)),
    join: (requestedId = docId, editor: { docKind?: string; schemaVersion?: number } = {}) => new Promise<unknown>((resolve) => handlers.get('doc.join')!({
      docId: requestedId, stateVector: Y.encodeStateVector(new Y.Doc()), awarenessClientId: 1, schemaVersion: DOC_SCHEMA_VERSION, ...editor,
    }, resolve)),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(filesFeatureEnabled).mockResolvedValue(true)
  vi.mocked(resolveFileAccess).mockResolvedValue({ role: 'owner', node: { id: docId, kind: 'doc', trashedAt: null } } as Awaited<ReturnType<typeof resolveFileAccess>>)
  vi.mocked(loadDocUpdate).mockResolvedValue(Y.encodeStateAsUpdate(new Y.Doc()))
  vi.mocked(appendDocUpdate).mockResolvedValue(undefined)
})

describe('document socket lifecycle', () => {
  it('uses the canonical UUID room for mixed-case joins, writes, and leaves', async () => {
    const fixture = socketFixture()
    expect(await fixture.join(docId.toUpperCase())).toMatchObject({ ok: true })
    expect(fixture.socket.rooms).toEqual(new Set([docRoom(docId)]))
    expect(await fixture.request('doc.update', { docId: docId.toUpperCase(), update: new Uint8Array([0, 0]) })).toMatchObject({ ok: true })
    expect(appendDocUpdate).toHaveBeenCalledWith(expect.objectContaining({ nodeId: docId, ownerUserId: 'owner' }))
    fixture.emit('doc.leave', { docId: docId.toUpperCase() })
    expect(fixture.socket.rooms.size).toBe(0)
  })

  it('drops an earlier membership when a rejoin is denied', async () => {
    const fixture = socketFixture()
    expect(await fixture.join()).toMatchObject({ ok: true })
    vi.mocked(filesFeatureEnabled).mockResolvedValue(false)
    expect(await fixture.join()).toMatchObject({ ok: false, error: 'unauthorized' })
    expect(fixture.socket.rooms.size).toBe(0)
  })
  it('cancels a join when the editor leaves while its document is loading', async () => {
    const fixture = socketFixture()
    let finish!: (update: Uint8Array) => void
    vi.mocked(loadDocUpdate).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const joining = fixture.join()
    await vi.waitFor(() => expect(loadDocUpdate).toHaveBeenCalled())
    fixture.emit('doc.leave', { docId })
    finish(Y.encodeStateAsUpdate(new Y.Doc()))
    expect(await joining).toMatchObject({ ok: false })
    expect(fixture.socket.rooms.has(docRoom(docId))).toBe(false)
  })

  it('does not join after disconnecting during the access check', async () => {
    const fixture = socketFixture()
    let finish!: (enabled: boolean) => void
    vi.mocked(filesFeatureEnabled).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const joining = fixture.join()
    fixture.socket.connected = false
    fixture.emit('disconnecting')
    finish(true)
    expect(await joining).toMatchObject({ ok: false })
    expect(fixture.socket.join).not.toHaveBeenCalled()
  })

  it('rechecks Files being disabled for an already joined socket', async () => {
    const fixture = socketFixture()
    expect(await fixture.join()).toMatchObject({ ok: true })
    vi.mocked(filesFeatureEnabled).mockResolvedValue(false)
    expect(await fixture.request('doc.update', { docId, update: new Uint8Array([0, 0]) })).toMatchObject({ ok: false, error: 'unauthorized' })
    expect(appendDocUpdate).not.toHaveBeenCalled()
  })

  it('drops room membership after a failed join instead of relaying further document updates', async () => {
    const fixture = socketFixture()
    vi.mocked(loadDocUpdate).mockRejectedValueOnce(new Error('failed read'))
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await fixture.join()).toMatchObject({ ok: false })
      expect(fixture.socket.rooms.has(docRoom(docId))).toBe(false)
    } finally { error.mockRestore() }
  })

  it.each([
    ['an old client opening a Markdown document', null, {}, true],
    ['a Markdown editor naming its kind', null, { docKind: 'markdown' }, true],
    ['a Markdown editor of another schema version', null, { schemaVersion: DOC_SCHEMA_VERSION - 1 }, false],
    ['a Docs editor opening a Markdown document', null, { docKind: 'document', schemaVersion: OFFICE_SCHEMA_VERSIONS.document }, false],
    ['an old client opening a spreadsheet', 'spreadsheet', {}, false],
    ['a Markdown editor naming its kind for a spreadsheet', 'spreadsheet', { docKind: 'markdown' }, false],
    ['a Sheets editor at the hosted version', 'spreadsheet', { docKind: 'spreadsheet', schemaVersion: OFFICE_SCHEMA_VERSIONS.spreadsheet }, true],
    ['an older Sheets editor', 'spreadsheet', { docKind: 'spreadsheet', schemaVersion: OFFICE_SCHEMA_VERSIONS.spreadsheet - 1 }, false],
    ['a newer Sheets editor', 'spreadsheet', { docKind: 'spreadsheet', schemaVersion: OFFICE_SCHEMA_VERSIONS.spreadsheet + 1 }, false],
    ['a Docs editor opening a spreadsheet', 'spreadsheet', { docKind: 'document', schemaVersion: OFFICE_SCHEMA_VERSIONS.document }, false],
    ['a Sheets editor claiming the Docs version', 'spreadsheet', { docKind: 'spreadsheet', schemaVersion: OFFICE_SCHEMA_VERSIONS.document }, false],
    ['a Docs editor at the hosted version', 'document', { docKind: 'document', schemaVersion: OFFICE_SCHEMA_VERSIONS.document }, true],
    ['a Slides editor at the hosted version', 'presentation', { docKind: 'presentation', schemaVersion: OFFICE_SCHEMA_VERSIONS.presentation }, true],
    ['an editor of a kind this server does not know', 'presentation', { docKind: 'drawing', schemaVersion: OFFICE_SCHEMA_VERSIONS.presentation }, false],
  ] as const)('checks the kind and schema version of %s', async (_name, docKind, editor, ok) => {
    vi.mocked(resolveFileAccess).mockResolvedValue({ role: 'owner', node: { id: docId, kind: 'doc', docKind, trashedAt: null } } as Awaited<ReturnType<typeof resolveFileAccess>>)
    const fixture = socketFixture()
    const result = await fixture.join(docId, editor)
    if (ok) {
      expect(result).toMatchObject({ ok: true })
      expect(fixture.socket.rooms.has(docRoom(docId))).toBe(true)
    } else {
      expect(result).toEqual({ ok: false, error: 'schema_outdated' })
      expect(fixture.socket.join).not.toHaveBeenCalled()
      expect(loadDocUpdate).not.toHaveBeenCalled()
      // A denied editor cannot write either.
      expect(await fixture.request('doc.update', { docId, update: new Uint8Array([0, 0]) })).toMatchObject({ ok: false, error: 'unauthorized' })
    }
  })

  it('refuses to join a document whose stored kind this server does not know', async () => {
    vi.mocked(resolveFileAccess).mockResolvedValue({ role: 'owner', node: { id: docId, kind: 'doc', docKind: 'drawing', trashedAt: null } } as Awaited<ReturnType<typeof resolveFileAccess>>)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const fixture = socketFixture()
      expect(await fixture.join()).toMatchObject({ ok: false })
      expect(fixture.socket.join).not.toHaveBeenCalled()
    } finally { error.mockRestore() }
  })
})
