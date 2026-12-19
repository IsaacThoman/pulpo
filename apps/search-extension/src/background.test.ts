import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomBang } from './bang-resolver'
import { defaultOrigin } from './instance'

function createEvent<Args extends unknown[]>() {
  const listeners: Array<(...args: Args) => unknown> = []
  return {
    addListener: (listener: (...args: Args) => unknown) => { listeners.push(listener) },
    emit: (...args: Args) => listeners.map(listener => listener(...args)),
  }
}

function createArea(initial: Record<string, unknown> = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    data,
    get: vi.fn(async (keys: string | string[] | null) => {
      const out: Record<string, unknown> = {}
      const list = keys === null ? Array.from(data.keys()) : Array.isArray(keys) ? keys : [keys]
      for (const key of list) {
        if (data.has(key)) out[key] = data.get(key)
      }
      return out
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(items)) data.set(k, v)
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key)
    }),
  }
}

const bangDocs: CustomBang = { trigger: 'docs', name: 'Docs', url: 'https://docs.example.org/?q={query}' }
const bangCode: CustomBang = { trigger: 'code', name: 'Code', url: 'https://code.example.org/?q={query}' }

function setupBackground(localInitial: Record<string, unknown> = {}) {
  const local = createArea(localInitial)
  const sync = createArea()
  const storageChanged = createEvent<[Record<string, { oldValue?: unknown; newValue?: unknown }>, string]>()
  const onInputChanged = createEvent<[string, (suggestions: { content: string; description: string }[]) => void]>()
  const onInputEntered = createEvent<[string, 'currentTab' | 'newForegroundTab' | 'newBackgroundTab']>()
  const onMessage = createEvent<[unknown, { id?: string }, (response: unknown) => void]>()
  const tabsUpdate = vi.fn(async () => undefined)
  const tabsCreate = vi.fn(async () => undefined)

  vi.stubGlobal('chrome', {
    storage: { local, sync, onChanged: storageChanged },
    permissions: {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      onAdded: createEvent<[]>(),
      onRemoved: createEvent<[]>(),
    },
    declarativeNetRequest: {
      updateDynamicRules: vi.fn(async () => undefined),
    },
    runtime: {
      id: 'ext-id',
      getURL: (path: string) => 'chrome-extension://ext-id/' + path,
      onInstalled: createEvent<[]>(),
      onStartup: createEvent<[]>(),
      sendMessage: vi.fn(async () => undefined),
      onMessage,
    },
    tabs: { update: tabsUpdate, create: tabsCreate },
    omnibox: {
      setDefaultSuggestion: vi.fn(),
      onInputChanged,
      onInputEntered,
    },
  })

  return { local, sync, storageChanged, onInputChanged, onInputEntered, onMessage, tabsUpdate, tabsCreate }
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve()
}

beforeEach(() => {
  vi.resetModules()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('background settings cache', () => {
  it('resolves repeated omnibox keystrokes and navigation from memory without extra storage IPC calls', async () => {
    const env = setupBackground({
      snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangDocs], theme: 'dark', updatedAt: 1_000 },
    })
    await import('./background')

    const suggest1 = vi.fn()
    const suggest2 = vi.fn()
    const suggest3 = vi.fn()

    env.onInputChanged.emit('!d', suggest1)
    await flushMicrotasks()
    env.onInputChanged.emit('!do', suggest2)
    await flushMicrotasks()
    env.onInputChanged.emit('!doc', suggest3)
    await flushMicrotasks()
    env.onInputEntered.emit('!docs hello', 'currentTab')
    await flushMicrotasks()

    expect(env.local.get).toHaveBeenCalledTimes(1)
    expect(env.sync.get).toHaveBeenCalledTimes(1)
    expect(suggest3).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ content: '!docs ', description: '!docs · Docs' }),
    ]))
    expect(env.tabsUpdate).toHaveBeenCalledExactlyOnceWith({ url: 'https://docs.example.org/?q=hello' })
  })

  it('invalidates the settings cache on storage.onChanged', async () => {
    const env = setupBackground({
      snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangDocs], theme: 'dark', updatedAt: 1_000 },
    })
    await import('./background')

    const suggestBefore = vi.fn()
    env.onInputChanged.emit('!co', suggestBefore)
    await flushMicrotasks()
    expect(env.local.get).toHaveBeenCalledTimes(1)

    env.local.data.set('snapshot', { origin: defaultOrigin, accountId: 'u1', bangs: [bangCode], theme: 'dark', updatedAt: 2_000 })
    env.storageChanged.emit({ snapshot: {} }, 'local')

    const suggestAfter = vi.fn()
    env.onInputChanged.emit('!co', suggestAfter)
    await flushMicrotasks()

    expect(env.local.get).toHaveBeenCalledTimes(2)
    expect(suggestAfter).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ content: '!code ', description: '!code · Code' }),
    ]))
  })

  it('invalidates the settings cache after origin changes and account refreshes', async () => {
    const env = setupBackground({
      snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangDocs], theme: 'dark', updatedAt: 1_000 },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      user: { id: 'u1' },
      preferences: { bangs: [bangCode] },
      appearance: { theme: 'light' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })))

    await import('./background')

    // Prime cache.
    env.onInputChanged.emit('!d', vi.fn())
    await flushMicrotasks()
    expect(env.local.get).toHaveBeenCalledTimes(1)

    // Trigger refresh message.
    const refreshResult = await new Promise(resolve => {
      env.onMessage.emit('refresh', { id: 'ext-id' }, resolve)
    })
    expect(refreshResult).toBe('synced')

    const suggestAfterRefresh = vi.fn()
    env.onInputChanged.emit('!co', suggestAfterRefresh)
    await flushMicrotasks()
    expect(suggestAfterRefresh).toHaveBeenCalledWith(expect.arrayContaining([
      expect.objectContaining({ content: '!code ' }),
    ]))

    // Change origin message invalidates cache immediately without needing storage.onChanged.
    const originChanged = await new Promise(resolve => {
      env.onMessage.emit({ origin: 'https://custom.search.example' }, { id: 'ext-id' }, resolve)
    })
    expect(originChanged).toBe(true)

    env.onInputEntered.emit('hello world', 'currentTab')
    await flushMicrotasks()
    expect(env.tabsUpdate).toHaveBeenCalledWith({ url: 'https://custom.search.example/search?q=hello+world' })
  })
})
