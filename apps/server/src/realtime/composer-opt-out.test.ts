import { createServer } from 'node:http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyComposerState } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  connection: null as null | ((socket: unknown) => void),
  message: null as null | ((channel: string, message: string) => void),
  enabled: true, access: vi.fn(), to: vi.fn(), emit: vi.fn(), local: vi.fn(), volatile: vi.fn(),
  dbSelect: vi.fn(),
  rooms: null as null | Map<string, Set<string>>,
}))
vi.mock('../database/client.js', () => ({ db: { select: () => {
  mocks.dbSelect()
  return { from: () => ({ where: () => ({ limit: async () => [{ values: { composerSyncEnabled: mocks.enabled } }] }) }) }
} } }))
vi.mock('socket.io', () => ({ Server: class {
  use() {}
  on(event: string, callback: (socket: unknown) => void) { if (event === 'connection') mocks.connection = callback }
  of() { return { adapter: { rooms: mocks.rooms } } }
  to(room: string) { mocks.to(room); return this }
  get local() { mocks.local(); return this }
  get volatile() { mocks.volatile(); return this }
  emit(...args: unknown[]) { mocks.emit(...args) }
} }))
vi.mock('@socket.io/redis-streams-adapter', () => ({ createAdapter: vi.fn() }))
vi.mock('../redis.js', () => ({ createRedis: () => ({
  subscribe: async () => {},
  on: (_event: string, callback: typeof mocks.message) => { mocks.message = callback },
}) }))
vi.mock('../config.js', () => ({ getConfig: () => ({}), isAllowedOrigin: () => true }))
vi.mock('../composer/service.js', () => ({ accessComposer: mocks.access }))
import { createSocketServer } from './socket.js'

function connect(auth = {}, adminChatAccess: unknown = null) {
  const handlers = new Map<string, (...args: any[]) => unknown>()
  const rooms = new Set(['composer:user']) // Recovered sockets can restore previous rooms.
  const socket = {
    data: { user: { id: 'user' }, actorUser: { id: 'user' }, adminChatAccess, composerSyncEnabled: true },
    handshake: { auth },
    join: (room: string) => rooms.add(room), leave: (room: string) => rooms.delete(room),
    on: (event: string, callback: (...args: any[]) => unknown) => handlers.set(event, callback),
  }
  mocks.connection!(socket)
  return { socket, rooms, call: (event: string, ...args: unknown[]) => handlers.get(event)!(...args) }
}
beforeEach(async () => {
  vi.clearAllMocks()
  mocks.enabled = true
  mocks.rooms = null
  await createSocketServer(createServer())
  mocks.access.mockResolvedValue({ ok: true, snapshot: { draftId: 'new', revision: 1, clearedRevision: 0, mutationId: null, state: emptyComposerState() } })
})
describe('composer socket opt-out', () => {
  it('delivers chat starts only to the owning composer room without persisting recovery packets', async () => {
    mocks.message!('pulpo:chat-started', JSON.stringify({ userId: 'owner', chatId: 'chat', responseId: 'response' }))
    await vi.waitFor(() => expect(mocks.emit).toHaveBeenCalledWith('chat.started', { chatId: 'chat', responseId: 'response' }))
    expect(mocks.to.mock.calls).toEqual([['composer:owner']])
    expect(mocks.local).toHaveBeenCalledOnce()
    expect(mocks.volatile).toHaveBeenCalledOnce()
  })
  it('suppresses chat starts when the account has opted out', async () => {
    mocks.enabled = false
    mocks.message!('pulpo:chat-started', JSON.stringify({ userId: 'owner', chatId: 'chat', responseId: 'response' }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.emit).not.toHaveBeenCalled()
  })
  it('enforces account opt-out even for older clients and suppresses broadcasts', async () => {
    mocks.enabled = false
    const client = connect(), ack = vi.fn()
    await client.call('composer.read', { draftId: 'new' }, ack)
    await client.call('composer.write', { draftId: 'new' }, ack)
    expect(mocks.access).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(ack).toHaveBeenLastCalledWith({ ok: false, error: 'composer_sync_disabled' }))
    mocks.message!('pulpo:composer-changes', JSON.stringify({ userId: 'user', snapshot: {} }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.emit).not.toHaveBeenCalled()
  })
  it('defaults older clients to enabled and broadcasts only to composer subscribers', async () => {
    const client = connect(), ack = vi.fn()
    expect(client.rooms.has('composer:user')).toBe(true)
    await client.call('composer.read', { draftId: 'new' }, ack)
    await vi.waitFor(() => expect(mocks.access).toHaveBeenCalledWith('user', 'new', undefined))
    await vi.waitFor(() => expect(mocks.to).toHaveBeenLastCalledWith('composer:user'))
    mocks.message!('pulpo:composer-changes', JSON.stringify({ userId: 'user', snapshot: {} }))
    await vi.waitFor(() => expect(mocks.to).toHaveBeenLastCalledWith('composer:user'))
  })
  it('removes restored subscriptions and rejects reads and writes while opted out', async () => {
    const client = connect({ composerSyncEnabled: false }), ack = vi.fn()
    expect(client.rooms.has('composer:user')).toBe(false)
    expect(client.rooms.has('user:user')).toBe(true)
    await client.call('composer.read', { draftId: 'new' }, ack)
    await client.call('composer.write', { draftId: 'new' }, ack)
    expect(mocks.access).not.toHaveBeenCalled()
    expect(ack).toHaveBeenLastCalledWith({ ok: false, error: 'unauthorized' })
    client.call('composer.configure', { enabled: true })
    await client.call('composer.read', { draftId: 'new' }, ack)
    await vi.waitFor(() => expect(mocks.access).toHaveBeenCalledOnce())
    expect(client.rooms.has('composer:user')).toBe(true)
    client.call('composer.configure', { enabled: false })
    expect(client.rooms.has('composer:user')).toBe(false)
  })
  it('does not let administrative access sessions enable composer sync', () => {
    const client = connect({}, {})
    client.call('composer.configure', { enabled: true })
    expect(client.rooms.has('composer:user')).toBe(false)
    expect(client.socket.data.composerSyncEnabled).toBe(false)
  })
})

it('does not broadcast temporary composer snapshots from older publishers', async () => {
  mocks.message!('pulpo:composer-changes', JSON.stringify({ userId: 'user', snapshot: {
    draftId: 'new', revision: 1, state: { ...emptyComposerState(), temporary: true, content: 'private draft' },
  } }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(mocks.emit).not.toHaveBeenCalled()
})

it('short-circuits pulpo:chat-started before querying DB when no local socket is in the composer room', async () => {
  mocks.rooms = new Map()
  mocks.message!('pulpo:chat-started', JSON.stringify({ userId: 'owner', chatId: 'chat', responseId: 'response' }))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(mocks.dbSelect).not.toHaveBeenCalled()
  expect(mocks.emit).not.toHaveBeenCalled()

  mocks.rooms.set('composer:owner', new Set(['sock-1']))
  mocks.message!('pulpo:chat-started', JSON.stringify({ userId: 'owner', chatId: 'chat', responseId: 'response' }))
  await vi.waitFor(() => expect(mocks.emit).toHaveBeenCalledWith('chat.started', { chatId: 'chat', responseId: 'response' }))
  expect(mocks.dbSelect).toHaveBeenCalledTimes(1)
})

it('checks composerAccountEnabled only once per composerTask write instead of twice', async () => {
  const client = connect(), ack = vi.fn()
  await client.call('composer.read', { draftId: 'new' }, ack)
  await vi.waitFor(() => expect(mocks.emit).toHaveBeenCalledWith('composer.changed', expect.anything()))
  expect(mocks.dbSelect).toHaveBeenCalledTimes(1)
})
