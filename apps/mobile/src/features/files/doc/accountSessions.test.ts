import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  dirtyIds: [] as string[],
  yjsLoaded: 0,
  sessionsLoaded: 0,
  storeLoaded: 0,
  appStateListeners: new Set<(state: string) => void>(),
  attachedSockets: [] as unknown[],
  flushDirtyCalls: 0,
  flushOpenCalls: 0,
  destroyCalls: 0,
}))

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mocks.appStateListeners.add(listener)
      return { remove: () => { mocks.appStateListeners.delete(listener) } }
    },
  },
}))

vi.mock('../../../data/database', () => ({
  cacheNamespace: (instanceUrl: string, userId: string) => `${new URL(instanceUrl).origin}|${userId}`,
  withMobileDatabase: async <T,>(operation: (database: { getAllAsync: () => Promise<Array<{ doc_id: string }>> }) => Promise<T>) => operation({
    getAllAsync: async () => mocks.dirtyIds.map((doc_id) => ({ doc_id })),
  }),
}))

vi.mock('yjs', () => {
  mocks.yjsLoaded += 1
  return {}
})

vi.mock('./sessions', () => {
  mocks.sessionsLoaded += 1
  const registries = new Map<string, unknown>()
  class DocSessionRegistry {
    attach = (socket: unknown) => { mocks.attachedSockets.push(socket) }
    flushDirty = async () => { mocks.flushDirtyCalls += 1 }
    flushOpen = async () => { mocks.flushOpenCalls += 1 }
    destroy = async () => { mocks.destroyCalls += 1 }
  }
  return {
    DocSessionRegistry,
    docSessions: (namespace: string, create: () => DocSessionRegistry) => {
      let existing = registries.get(namespace) as DocSessionRegistry | undefined
      if (!existing) {
        existing = create()
        registries.set(namespace, existing)
      }
      return existing
    },
    closeDocSessions: async (namespace: string) => {
      const existing = registries.get(namespace) as DocSessionRegistry | undefined
      registries.delete(namespace)
      await existing?.destroy()
    },
  }
})

vi.mock('./store', () => {
  mocks.storeLoaded += 1
  return { DocStore: class DocStore {} }
})

function makeSocket(connected = true) {
  const listeners = new Set<() => void>()
  return {
    connected,
    on: vi.fn((_event: 'connect', listener: () => void) => { listeners.add(listener) }),
    off: vi.fn((_event: 'connect', listener: () => void) => { listeners.delete(listener) }),
    emit: vi.fn(),
    fireConnect() {
      this.connected = true
      for (const listener of listeners) listener()
    },
  }
}

describe('accountSessions lazy Yjs loading', () => {
  beforeEach(() => {
    vi.resetModules()
    mocks.dirtyIds = []
    mocks.yjsLoaded = 0
    mocks.sessionsLoaded = 0
    mocks.storeLoaded = 0
    mocks.appStateListeners.clear()
    mocks.attachedSockets = []
    mocks.flushDirtyCalls = 0
    mocks.flushOpenCalls = 0
    mocks.destroyCalls = 0
  })

  it('does not load yjs, sessions, or store on cold start with 0 dirty docs or on sign-out', async () => {
    const mod = await import('./accountSessions')
    const socket = makeSocket(true)

    const unbind = mod.bindMobileDocSocket('https://pulpo.test|u1', socket as never)
    await vi.waitFor(() => expect(socket.on).toHaveBeenCalledOnce())
    await Promise.resolve()
    await Promise.resolve()

    expect(await mod.unsyncedDocumentCount('https://pulpo.test|u1')).toBe(0)
    expect(await mod.unsyncedEditsNote('https://pulpo.test', ['u1'])).toBe('')
    for (const listener of mocks.appStateListeners) listener('background')
    await Promise.resolve()

    expect(mocks.yjsLoaded).toBe(0)
    expect(mocks.sessionsLoaded).toBe(0)
    expect(mocks.storeLoaded).toBe(0)
    expect(mocks.flushDirtyCalls).toBe(0)
    expect(mocks.flushOpenCalls).toBe(0)

    unbind()
    await mod.closeDocSessions('https://pulpo.test|u1')
    expect(mocks.yjsLoaded).toBe(0)
    expect(mocks.sessionsLoaded).toBe(0)
    expect(mocks.storeLoaded).toBe(0)
    expect(mocks.destroyCalls).toBe(0)
  })

  it('loads sessions and flushes when dirty docs exist on connect', async () => {
    const mod = await import('./accountSessions')
    mocks.dirtyIds = ['doc-1']
    const socket = makeSocket(true)

    const unbind = mod.bindMobileDocSocket('https://pulpo.test|u1', socket as never)
    await vi.waitFor(() => expect(mocks.flushDirtyCalls).toBe(1))

    expect(mocks.sessionsLoaded).toBe(1)
    expect(mocks.storeLoaded).toBe(1)
    expect(mocks.attachedSockets).toEqual([socket])

    for (const listener of mocks.appStateListeners) listener('background')
    expect(mocks.flushOpenCalls).toBe(1)

    unbind()
    expect(mocks.attachedSockets).toEqual([socket, null])
    await mod.closeDocSessions('https://pulpo.test|u1')
    expect(mocks.destroyCalls).toBe(1)
  })

  it('attaches the bound socket when a document session is opened lazily later', async () => {
    const mod = await import('./accountSessions')
    const socket = makeSocket(true)

    const unbind = mod.bindMobileDocSocket('https://pulpo.test|u1', socket as never)
    await Promise.resolve()
    expect(mocks.attachedSockets).toEqual([])

    const registry = await mod.loadAccountDocSessions('https://pulpo.test|u1')
    expect(mod.accountDocSessions('https://pulpo.test|u1')).toBe(registry)
    expect(mocks.attachedSockets).toEqual([socket])

    unbind()
    expect(mocks.attachedSockets).toEqual([socket, null])
    await mod.closeDocSessions('https://pulpo.test|u1')
    expect(mocks.destroyCalls).toBe(1)
  })

  it('keeps static yjs and session imports out of the startup realtime chain', () => {
    const startupFiles = [
      join(__dirname, 'dirtyDocIds.ts'),
      join(__dirname, 'accountSessions.ts'),
      join(__dirname, '../realtime.ts'),
      join(__dirname, '../../../providers/realtimeConnectionManager.ts'),
    ]
    for (const file of startupFiles) {
      const source = readFileSync(file, 'utf8')
      expect(source, file).not.toMatch(/^import (?!type )[^\n]*from '(yjs|y-protocols|lib0|\.\/sessions|\.\/store)'/m)
    }
  })
})
