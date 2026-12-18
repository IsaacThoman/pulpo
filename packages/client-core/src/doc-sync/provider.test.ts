import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { FakeServer, FakeSocket } from './testing.js'
import { SocketIOYProvider, type DocSocket } from './provider.js'
import { MARKDOWN_LAYOUT, type DocLayout } from './layout.js'
import { DOC_SCHEMA_VERSION } from '../doc-schema/version.js'

const text = (doc: Y.Doc) => doc.getText('t').toString()

describe('SocketIOYProvider', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  function open(server: FakeServer) {
    const doc = new Y.Doc()
    const socket = new FakeSocket(server)
    const provider = new SocketIOYProvider('doc-1', doc)
    provider.attach(socket as unknown as DocSocket)
    return { doc, socket, provider }
  }

  it('converges two sessions through the server and does not echo remote updates back', () => {
    const server = new FakeServer()
    const a = open(server)
    const b = open(server)
    a.doc.getText('t').insert(0, 'hello')
    vi.advanceTimersByTime(100)
    expect(text(b.doc)).toBe('hello')
    expect(server.received).toBe(1)
    b.doc.getText('t').insert(5, ' world')
    vi.advanceTimersByTime(100)
    expect(text(a.doc)).toBe('hello world')
    expect(text(server.doc)).toBe('hello world')
    expect(server.received).toBe(2)
    expect(a.provider.status.state).toBe('synced')
  })

  it('batches rapid keystrokes into one update', () => {
    const server = new FakeServer()
    const a = open(server)
    for (const character of 'typing') a.doc.getText('t').insert(a.doc.getText('t').length, character)
    vi.advanceTimersByTime(100)
    expect(server.received).toBe(1)
    expect(text(server.doc)).toBe('typing')
  })

  it('uploads edits made while offline when the connection returns', () => {
    const server = new FakeServer()
    const a = open(server)
    const b = open(server)
    a.socket.disconnect()
    expect(a.provider.status.state).toBe('offline')
    a.doc.getText('t').insert(0, 'offline ')
    b.doc.getText('t').insert(0, 'online')
    vi.advanceTimersByTime(100)
    expect(text(server.doc)).toBe('online')
    a.socket.reconnect()
    vi.advanceTimersByTime(100)
    expect(text(server.doc)).toBe(text(a.doc))
    expect(text(b.doc)).toBe(text(a.doc))
    expect(text(a.doc)).toContain('offline ')
  })

  it('stops syncing and clears peers when the document is closed', () => {
    const server = new FakeServer()
    const a = open(server)
    a.socket.deliver('doc.closed', { docId: 'doc-1', reason: 'trashed' })
    expect(a.provider.status).toEqual({ state: 'closed', reason: 'trashed' })
    a.doc.getText('t').insert(0, 'late')
    vi.advanceTimersByTime(100)
    expect(server.received).toBe(0)
  })

  it('shares cursor state between sessions and drops it when a peer leaves', () => {
    const server = new FakeServer()
    const a = open(server)
    const b = open(server)
    a.provider.awareness.setLocalStateField('user', { name: 'Chrome on macOS' })
    expect(b.provider.awareness.getStates().get(a.doc.clientID)).toMatchObject({ user: { name: 'Chrome on macOS' } })
    b.socket.deliver('doc.peer-left', { docId: 'doc-1', clientIds: [a.doc.clientID] })
    expect(b.provider.awareness.getStates().has(a.doc.clientID)).toBe(false)
  })

  describe('document kinds', () => {
    const sheet: DocLayout = { kind: 'spreadsheet', schemaVersion: 201, hasContent: (doc) => doc.getMap('workbook').size > 0 }

    function join(server: FakeServer, options: ConstructorParameters<typeof SocketIOYProvider>[2]) {
      const doc = new Y.Doc()
      const provider = new SocketIOYProvider('DOC-1', doc, options)
      provider.attach(new FakeSocket(server) as unknown as DocSocket)
      return { doc, provider, input: server.joins.at(-1)! }
    }

    it('joins Markdown documents exactly as before kinds existed', () => {
      const server = new FakeServer()
      const { provider, input } = join(server, {})
      expect(provider.layout).toBe(MARKDOWN_LAYOUT)
      expect(Object.keys(input).sort()).toEqual(['awarenessClientId', 'docId', 'schemaVersion', 'stateVector'])
      expect(input).toMatchObject({ docId: 'doc-1', schemaVersion: DOC_SCHEMA_VERSION })
    })

    it("sends another kind and that kind's schema version", () => {
      const server = new FakeServer()
      expect(join(server, { layout: sheet }).input).toMatchObject({ docKind: 'spreadsheet', schemaVersion: 201 })
      // Clients that ship their editor separately override the version, not the kind.
      expect(join(server, { layout: sheet, schemaVersion: 202 }).input).toMatchObject({ docKind: 'spreadsheet', schemaVersion: 202 })
    })

    it('stops with the refusal when the server hosts another kind', () => {
      const server = new FakeServer()
      server.join = (input) => (input.docKind ?? 'markdown') === 'spreadsheet' ? null : 'schema_outdated'
      const markdown = join(server, {})
      expect(markdown.provider.status).toEqual({ state: 'error', error: 'schema_outdated' })
      markdown.doc.getXmlFragment('default').push([new Y.XmlElement('paragraph')])
      vi.advanceTimersByTime(100)
      expect(server.received).toBe(0)
      const spreadsheet = join(server, { layout: sheet })
      expect(spreadsheet.provider.status).toEqual({ state: 'synced' })
      spreadsheet.doc.getMap('workbook').set('name', 'Budget')
      vi.advanceTimersByTime(100)
      expect(server.doc.getMap('workbook').get('name')).toBe('Budget')
    })

    it('tells the server when it leaves', () => {
      const server = new FakeServer()
      const { provider } = join(server, { layout: sheet })
      provider.destroy()
      expect(server.leaves).toBe(1)
    })
  })
})
