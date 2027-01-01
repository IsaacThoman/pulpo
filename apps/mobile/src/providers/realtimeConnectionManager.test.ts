import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import { create } from 'zustand'

const mocks = vi.hoisted(() => ({
  platform: 'android',
  appState: 'background',
  syncShelf: vi.fn(),
  replayOutbox: vi.fn(async (..._args: unknown[]) => ({ replayed: 0, rejected: 0 })),
  io: vi.fn(),
  bindPhoneTools: vi.fn(),
  unbindPhoneTools: vi.fn(),
  hydratePhoneTools: vi.fn(async () => undefined),
  networkListener: undefined as ((state: { type?: string; isConnected?: boolean; isInternetReachable?: boolean }) => void) | undefined,
  removeNetworkListener: vi.fn(),
}))
vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  AppState: { get currentState() { return mocks.appState }, addEventListener: () => ({ remove() {} }) },
}))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'client-id' }))
vi.mock('expo-network', () => ({
  addNetworkStateListener: (listener: typeof mocks.networkListener) => { mocks.networkListener = listener; return { remove: mocks.removeNetworkListener } },
  getNetworkStateAsync: async () => ({}),
}))
vi.mock('socket.io-client', () => ({ io: mocks.io }))
vi.mock('../store/session', () => ({ useSessionStore: session }))
vi.mock('../api/client', () => ({ apiOrigin: () => 'https://pulpo.test', mobileApi: { me: vi.fn() } }))
vi.mock('../features/chat/shelf', () => ({
  bindMobileShelfSocket: () => () => {},
  mobileShelf: () => ({ sync: mocks.syncShelf }),
}))
vi.mock('../features/chat/composerSync', () => ({ bindMobileComposerSocket: () => () => {} }))
vi.mock('../features/files/realtime', () => ({ bindMobileFilesSocket: () => () => {} }))
vi.mock('../features/chat/chatStarted', () => ({ mobileChatStarted: { receive: vi.fn() } }))
vi.mock('../features/phone-tools/service', () => ({ bindMobilePhoneToolsSocket: mocks.bindPhoneTools }))
vi.mock('../features/phone-tools/store', () => ({ usePhoneToolsStore: { getState: () => ({ hydrate: mocks.hydratePhoneTools }) } }))
vi.mock('../data/outbox', () => ({ replayOutbox: mocks.replayOutbox }))
vi.mock('../data/database', () => ({
  getValue: async () => 'tab-id', setValue: async () => {},
  responseCursors: async () => ({}), saveResponseCursors: async () => {},
  deleteResponseCursor: async () => {}, pendingOutbox: async () => [],
}))

const session = create(() => ({ user: { id: 'user-1', stateRevision: 3 } as { id: string; stateRevision: number } | null }))
const { acquireRealtimeConnection, openRealtimeConnectionCount } = await import('./realtimeConnectionManager')
const { subscribeToResponse, useRealtimeStore } = await import('./realtimeStore')

type FakeSocket = ReturnType<typeof fakeSocket>
let sockets: FakeSocket[]
const RESERVED_EVENTS = new Set(['connect', 'disconnect', 'connect_error'])
function fakeSocket() {
  const handlers = new Map<string, (...args: any[]) => void>()
  const anyListeners: ((...args: any[]) => void)[] = []
  const managerHandlers = new Map<string, () => void>()
  const socket = {
    connected: false,
    on: vi.fn((event: string, listener: (...args: any[]) => void) => { handlers.set(event, listener) }),
    onAny: vi.fn((listener: (...args: any[]) => void) => { anyListeners.push(listener) }),
    io: { on: vi.fn((event: string, listener: () => void) => { managerHandlers.set(event, listener) }), off: vi.fn() },
    emit: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
    timeout: vi.fn((_ms: number): unknown => socket),
    fire(event: string, ...args: any[]) {
      if (!RESERVED_EVENTS.has(event)) anyListeners.forEach((listener) => listener(event, ...args))
      handlers.get(event)?.(...args)
    },
    ping() { managerHandlers.get('ping')?.() },
  }
  return socket
}
const queryClient = { invalidateQueries: vi.fn(), getQueryData: vi.fn() }
const options = (token = 'token-1') => ({
  instanceUrl: 'https://pulpo.test',
  token,
  userId: 'user-1',
  namespace: 'https://pulpo.test|user-1',
  queryClient: queryClient as never,
})

beforeEach(() => {
  mocks.platform = 'android'
  mocks.appState = 'background'
  mocks.replayOutbox.mockClear()
  mocks.syncShelf.mockClear()
  sockets = []
  mocks.io.mockReset().mockImplementation(() => { const socket = fakeSocket(); sockets.push(socket); return socket })
  mocks.bindPhoneTools.mockReset().mockImplementation(() => mocks.unbindPhoneTools)
  mocks.unbindPhoneTools.mockReset()
  mocks.hydratePhoneTools.mockClear()
  session.setState({ user: { id: 'user-1', stateRevision: 3 } })
  useRealtimeStore.setState({ connectionPhase: 'idle', connected: false, syncError: null })
})
afterEach(() => {
  expect(openRealtimeConnectionCount()).toBe(0)
})

describe('acquireRealtimeConnection', () => {
  it('shares one socket and one phone-tools host between holders of the same session', () => {
    const releaseApp = acquireRealtimeConnection(options())
    const releaseAssistant = acquireRealtimeConnection(options())
    expect(mocks.io).toHaveBeenCalledOnce()
    expect(mocks.bindPhoneTools).toHaveBeenCalledOnce()
    expect(sockets[0]!.connect).toHaveBeenCalledOnce()
    expect(openRealtimeConnectionCount()).toBe(1)

    releaseApp()
    expect(sockets[0]!.disconnect).not.toHaveBeenCalled()
    expect(mocks.unbindPhoneTools).not.toHaveBeenCalled()

    releaseAssistant()
    expect(sockets[0]!.disconnect).toHaveBeenCalledOnce()
    expect(mocks.unbindPhoneTools).toHaveBeenCalledOnce()
    expect(useRealtimeStore.getState().connectionPhase).toBe('idle')
  })

  it('closes on the last release whichever holder releases first', () => {
    const releaseApp = acquireRealtimeConnection(options())
    const releaseAssistant = acquireRealtimeConnection(options())
    releaseAssistant()
    expect(sockets[0]!.disconnect).not.toHaveBeenCalled()
    releaseApp()
    expect(sockets[0]!.disconnect).toHaveBeenCalledOnce()
  })

  it('ignores a repeated release so it cannot drop another holder', () => {
    const releaseApp = acquireRealtimeConnection(options())
    const releaseAssistant = acquireRealtimeConnection(options())
    releaseApp()
    releaseApp()
    expect(sockets[0]!.disconnect).not.toHaveBeenCalled()
    releaseAssistant()
    expect(sockets[0]!.disconnect).toHaveBeenCalledOnce()
  })

  it('opens a new socket after the last holder released the previous one', () => {
    acquireRealtimeConnection(options())()
    const release = acquireRealtimeConnection(options())
    expect(mocks.io).toHaveBeenCalledTimes(2)
    expect(sockets[1]!.disconnect).not.toHaveBeenCalled()
    release()
  })

  it('keeps sessions with different tokens apart', () => {
    const releaseFirst = acquireRealtimeConnection(options('token-1'))
    const releaseSecond = acquireRealtimeConnection(options('token-2'))
    expect(mocks.io).toHaveBeenCalledTimes(2)
    expect(mocks.io.mock.calls.map((call) => call[1].auth.sessionToken)).toEqual(['token-1', 'token-2'])
    releaseFirst()
    expect(sockets[0]!.disconnect).toHaveBeenCalledOnce()
    expect(sockets[1]!.disconnect).not.toHaveBeenCalled()
    releaseSecond()
  })

  it('skips binding or hydrating phone tools on iOS', () => {
    mocks.platform = 'ios'
    const release = acquireRealtimeConnection(options())
    expect(mocks.bindPhoneTools).not.toHaveBeenCalled()
    expect(mocks.hydratePhoneTools).not.toHaveBeenCalled()
    release()
  })

  it('syncs from the newest account revision the session has seen', async () => {
    const release = acquireRealtimeConnection(options())
    session.setState({ user: { id: 'user-1', stateRevision: 9 } })
    session.setState({ user: { id: 'other-user', stateRevision: 50 } })
    const socket = sockets[0]!
    socket.connected = true
    socket.fire('connect')
    await vi.waitFor(() => expect(socket.emit).toHaveBeenCalledWith('client.sync', expect.objectContaining({ accountRevision: 9 }), expect.any(Function)))
    release()
  })

  it('retries queued changes without waiting out their backoff once the server is reachable again', async () => {
    mocks.appState = 'active'
    const release = acquireRealtimeConnection(options())
    expect(mocks.replayOutbox).not.toHaveBeenCalled()

    const socket = sockets[0]!
    socket.connected = true
    socket.fire('connect')
    expect(mocks.replayOutbox).toHaveBeenCalledExactlyOnceWith('https://pulpo.test|user-1', queryClient, { ignoreBackoff: true, isCurrent: expect.any(Function) })
    // The sync that follows a connection runs its own ordinary pass.
    await vi.waitFor(() => expect(mocks.replayOutbox).toHaveBeenCalledTimes(2))
    expect(mocks.replayOutbox).toHaveBeenLastCalledWith('https://pulpo.test|user-1', queryClient, { ignoreBackoff: false, isCurrent: expect.any(Function) })

    onlineManager.setOnline(false)
    expect(mocks.replayOutbox).toHaveBeenCalledTimes(2)
    onlineManager.setOnline(true)
    expect(mocks.replayOutbox).toHaveBeenCalledTimes(3)
    expect(mocks.replayOutbox).toHaveBeenLastCalledWith('https://pulpo.test|user-1', queryClient, { ignoreBackoff: true, isCurrent: expect.any(Function) })
    release()
  })

  it('leaves queued changes alone while the app is in the background', () => {
    const release = acquireRealtimeConnection(options())
    const socket = sockets[0]!
    socket.connected = true
    socket.fire('connect')
    expect(mocks.replayOutbox).not.toHaveBeenCalled()
    release()
  })

  it('invalidates only matching scopes on scoped account revisions without refetching chats', async () => {
    vi.useFakeTimers()
    const release = acquireRealtimeConnection(options())
    const socket = sockets[0]!
    queryClient.invalidateQueries.mockClear()

    socket.fire('account.revision', { revision: 4, scopes: ['settings'] })
    await vi.advanceTimersByTimeAsync(20)
    expect(queryClient.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: ['settings', 'https://pulpo.test|user-1'] }],
    ])

    queryClient.invalidateQueries.mockClear()
    socket.fire('account.revision', { revision: 5 })
    await vi.advanceTimersByTimeAsync(20)
    expect(queryClient.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: ['chats', 'https://pulpo.test|user-1'] }],
      [{ queryKey: ['deleted-chats', 'https://pulpo.test|user-1'] }],
      [{ queryKey: ['settings', 'https://pulpo.test|user-1'] }],
    ])

    queryClient.invalidateQueries.mockClear()
    socket.fire('chat.changed', { chatId: 'chat-1', revision: 6 })
    await vi.advanceTimersByTimeAsync(20)
    expect(queryClient.invalidateQueries.mock.calls).toEqual([
      [{ queryKey: ['chats', 'https://pulpo.test|user-1'] }],
      [{ queryKey: ['deleted-chats', 'https://pulpo.test|user-1'] }],
      [{ queryKey: ['chat', 'https://pulpo.test|user-1', 'chat-1'] }],
    ])

    release()
    vi.useRealTimers()
  })
})

describe('chat refreshes on iOS', () => {
  let release: () => void
  let socket: FakeSocket
  const namespace = options().namespace
  const keys = () => queryClient.invalidateQueries.mock.calls.map(([input]) => input.queryKey)
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.platform = 'ios'
    release = acquireRealtimeConnection(options())
    socket = sockets[0]!
    queryClient.invalidateQueries.mockClear()
  })
  afterEach(() => { release(); vi.useRealTimers() })

  it('refreshes each chat once when parallel responses finish together', async () => {
    socket.fire('response.completed', { chatId: 'a', responseId: '1' })
    await vi.advanceTimersByTimeAsync(42)
    socket.fire('response.completed', { chatId: 'a', responseId: '2' })
    socket.fire('response.completed', { chatId: 'b', responseId: '3' })
    await vi.advanceTimersByTimeAsync(58)
    expect(keys()).toEqual([['chats', namespace], ['chat', namespace, 'a'], ['chat', namespace, 'b']])
    expect(mocks.syncShelf).not.toHaveBeenCalled()
    queryClient.invalidateQueries.mockClear()
    socket.fire('response.completed', { chatId: 'a', responseId: '4' })
    await vi.advanceTimersByTimeAsync(100)
    expect(keys()).toEqual([['chats', namespace], ['chat', namespace, 'a']])
  })

  it('delivers the next branch selection promptly and skips unrelated shelf reads', async () => {
    socket.fire('response.completed', { chatId: 'a', responseId: '1' })
    socket.fire('account.revision', { revision: 4 })
    socket.fire('chat.changed', { chatId: 'a', revision: 4 })
    await vi.advanceTimersByTimeAsync(20)
    expect(keys()).toEqual([['chats', namespace], ['deleted-chats', namespace], ['chat', namespace, 'a']])
    await vi.advanceTimersByTimeAsync(100)
    expect(keys()).toHaveLength(3)
    expect(mocks.syncShelf).not.toHaveBeenCalled()
  })

  it('syncs explicit shelf changes and unpaired account revisions even with simultaneous chat changes', async () => {
    socket.fire('account.revision', { revision: 4, scopes: ['shelved-drafts'] })
    socket.fire('account.revision', { revision: 5 })
    socket.fire('chat.changed', { chatId: 'chat', revision: 5 })
    await vi.advanceTimersByTimeAsync(20)
    expect(mocks.syncShelf).toHaveBeenCalledTimes(1)
    socket.fire('account.revision', { revision: 6 })
    socket.fire('account.revision', { revision: 7 })
    socket.fire('chat.changed', { chatId: 'chat', revision: 7 })
    await vi.advanceTimersByTimeAsync(20)
    expect(mocks.syncShelf).toHaveBeenCalledTimes(2)
  })

  it('deduplicates list and settings scopes while preserving the Files trash refresh', async () => {
    socket.fire('account.revision', { revision: 4, scopes: ['chats', 'settings'] })
    socket.fire('chat.changed', { chatId: 'a', revision: 4 })
    socket.fire('account.revision', { revision: 5 })
    await vi.advanceTimersByTimeAsync(20)
    expect(keys()).toHaveLength(5)
    expect(keys()).toEqual(expect.arrayContaining([
      ['chats', namespace], ['deleted-chats', namespace], ['files', namespace, 'trash'],
      ['chat', namespace, 'a'], ['settings', namespace],
    ]))
  })

  it('cancels queued refreshes on sign out', async () => {
    socket.fire('response.completed', { chatId: 'a', responseId: '1' })
    socket.fire('account.revision', { revision: 4, scopes: ['shelved-drafts'] })
    release()
    socket.fire('response.completed', { chatId: 'a', responseId: '2' })
    socket.fire('account.revision', { revision: 5 })
    await vi.advanceTimersByTimeAsync(200)
    expect(keys()).toEqual([])
    expect(mocks.syncShelf).not.toHaveBeenCalled()
  })
})

describe('realtime liveness', () => {
  const syncs = (socket: FakeSocket) => socket.emit.mock.calls.filter((call) => call[0] === 'client.sync')
  const answerSync = (socket: FakeSocket, index: number, error: Error | null) =>
    syncs(socket)[index]![2](error, { accountRevision: 3, invalidate: [], snapshots: [], events: [] })
  const connect = async (socket: FakeSocket, expectedSyncs: number) => {
    socket.connected = true
    socket.fire('connect')
    await vi.waitFor(() => expect(syncs(socket)).toHaveLength(expectedSyncs))
  }

  it('reconnects at once when a sync goes unanswered, then waits longer for the next one', async () => {
    const release = acquireRealtimeConnection(options())
    const socket = sockets[0]!
    await connect(socket, 1)
    expect(socket.timeout).toHaveBeenLastCalledWith(8_000)
    socket.connect.mockClear()

    answerSync(socket, 0, new Error('operation has timed out'))
    expect(socket.disconnect).toHaveBeenCalledOnce()
    expect(socket.connect).toHaveBeenCalledOnce()

    await connect(socket, 2)
    expect(socket.timeout).toHaveBeenLastCalledWith(16_000)
    answerSync(socket, 1, null)
    await connect(socket, 3)
    expect(socket.timeout).toHaveBeenLastCalledWith(8_000)
    release()
  })

  it('asks again on a live connection whose sync is slow instead of reconnecting', async () => {
    vi.useFakeTimers()
    const release = acquireRealtimeConnection(options())
    const socket = sockets[0]!
    socket.connected = true
    socket.fire('connect')
    await vi.advanceTimersByTimeAsync(0)
    expect(syncs(socket)).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(3_000)
    socket.ping()
    await vi.advanceTimersByTimeAsync(5_000)
    answerSync(socket, 0, new Error('operation has timed out'))
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(syncs(socket)).toHaveLength(2)
    expect(socket.timeout).toHaveBeenLastCalledWith(16_000)

    await vi.advanceTimersByTimeAsync(4_000)
    socket.fire('chat.changed', { chatId: 'chat-1', revision: 4 })
    answerSync(socket, 1, new Error('operation has timed out'))
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(syncs(socket)).toHaveLength(3)

    await vi.advanceTimersByTimeAsync(32_000)
    answerSync(socket, 2, new Error('operation has timed out'))
    expect(socket.disconnect).toHaveBeenCalledOnce()
    release()
    vi.useRealTimers()
  })

  it('ignores a sync that went unanswered on a connection that has since been replaced', async () => {
    const release = acquireRealtimeConnection(options())
    const socket = sockets[0]!
    await connect(socket, 1)
    await connect(socket, 2)
    answerSync(socket, 0, new Error('socket has been disconnected'))
    expect(socket.disconnect).not.toHaveBeenCalled()
    release()
  })

  it('checks the connection when the phone moves to another network', async () => {
    const release = acquireRealtimeConnection(options())
    const socket = sockets[0]!
    await connect(socket, 1)
    answerSync(socket, 0, null)

    mocks.networkListener!({ type: 'WIFI', isConnected: true, isInternetReachable: true })
    mocks.networkListener!({ type: 'WIFI', isConnected: true, isInternetReachable: true })
    await Promise.resolve()
    expect(syncs(socket)).toHaveLength(1)

    mocks.networkListener!({ type: 'CELLULAR', isConnected: true, isInternetReachable: true })
    await vi.waitFor(() => expect(syncs(socket)).toHaveLength(2))
    release()
    expect(mocks.removeNetworkListener).toHaveBeenCalled()
  })

  it('checks the connection when a running response goes quiet', async () => {
    mocks.appState = 'active'
    vi.useFakeTimers()
    const release = acquireRealtimeConnection(options())
    const unsubscribe = subscribeToResponse('response-1', 0)
    useRealtimeStore.getState().receiveSnapshot({ responseId: 'response-1', sequence: 1, status: 'in_progress', output: [], usage: null, error: null, updatedAt: '2026-12-14' } as never)
    const socket = sockets[0]!
    socket.connected = true
    socket.fire('connect')
    await vi.advanceTimersByTimeAsync(0)
    expect(syncs(socket)).toHaveLength(1)
    answerSync(socket, 0, null)

    await vi.advanceTimersByTimeAsync(10_000)
    socket.fire('response.event', { responseId: 'response-1', sequence: 2, type: 'response.output_text.delta', payload: { delta: 'Hi' } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(syncs(socket)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5_500)
    expect(syncs(socket)).toHaveLength(2)

    // Nothing is checked once the response has finished.
    answerSync(socket, 1, null)
    useRealtimeStore.getState().receiveSnapshot({ responseId: 'response-1', sequence: 3, status: 'completed', output: [], usage: null, error: null, updatedAt: '2026-12-14' } as never)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(syncs(socket)).toHaveLength(2)

    unsubscribe()
    release()
    useRealtimeStore.getState().resetSnapshots()
    vi.useRealTimers()
  })
})
