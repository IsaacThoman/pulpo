import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onlineManager } from '@tanstack/react-query'
import { create } from 'zustand'

const mocks = vi.hoisted(() => ({
  platform: 'android',
  appState: 'background',
  replayOutbox: vi.fn(async (..._args: unknown[]) => ({ replayed: 0, rejected: 0 })),
  io: vi.fn(),
  bindPhoneTools: vi.fn(),
  unbindPhoneTools: vi.fn(),
  hydratePhoneTools: vi.fn(async () => undefined),
}))
vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  AppState: { get currentState() { return mocks.appState }, addEventListener: () => ({ remove() {} }) },
}))
vi.mock('expo-crypto', () => ({ randomUUID: () => 'client-id' }))
vi.mock('socket.io-client', () => ({ io: mocks.io }))
vi.mock('../store/session', () => ({ useSessionStore: session }))
vi.mock('../api/client', () => ({ apiOrigin: () => 'https://pulpo.test', mobileApi: { me: vi.fn() } }))
vi.mock('../features/chat/shelf', () => ({ bindMobileShelfSocket: () => () => {} }))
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
const { useRealtimeStore } = await import('./realtimeStore')

type FakeSocket = ReturnType<typeof fakeSocket>
let sockets: FakeSocket[]
function fakeSocket() {
  const handlers = new Map<string, (...args: any[]) => void>()
  return {
    connected: false,
    on: vi.fn((event: string, listener: (...args: any[]) => void) => { handlers.set(event, listener) }),
    emit: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
    fire(event: string, ...args: any[]) { handlers.get(event)?.(...args) },
  }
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
    expect(mocks.replayOutbox).toHaveBeenCalledExactlyOnceWith('https://pulpo.test|user-1', queryClient, { ignoreBackoff: true })
    // The sync that follows a connection runs its own ordinary pass.
    await vi.waitFor(() => expect(mocks.replayOutbox).toHaveBeenCalledTimes(2))
    expect(mocks.replayOutbox).toHaveBeenLastCalledWith('https://pulpo.test|user-1', queryClient, { ignoreBackoff: false })

    onlineManager.setOnline(false)
    expect(mocks.replayOutbox).toHaveBeenCalledTimes(2)
    onlineManager.setOnline(true)
    expect(mocks.replayOutbox).toHaveBeenCalledTimes(3)
    expect(mocks.replayOutbox).toHaveBeenLastCalledWith('https://pulpo.test|user-1', queryClient, { ignoreBackoff: true })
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
})
