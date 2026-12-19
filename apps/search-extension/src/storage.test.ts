import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CustomBang } from './bang-resolver'
import { defaultOrigin } from './instance'

interface MockArea {
  data: Map<string, unknown>
  get: ReturnType<typeof vi.fn>
  set: ReturnType<typeof vi.fn>
  remove: ReturnType<typeof vi.fn>
}

function createArea(initial: Record<string, unknown> = {}): MockArea {
  const data = new Map<string, unknown>(Object.entries(initial))
  const get = vi.fn(async (keys: string | string[] | null) => {
    const out: Record<string, unknown> = {}
    if (keys === null) {
      for (const [k, v] of data) out[k] = v
      return out
    }
    const list = Array.isArray(keys) ? keys : [keys]
    for (const key of list) {
      if (data.has(key)) out[key] = data.get(key)
    }
    return out
  })
  const set = vi.fn(async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) data.set(key, value)
  })
  const remove = vi.fn(async (keys: string | string[]) => {
    const list = Array.isArray(keys) ? keys : [keys]
    for (const key of list) data.delete(key)
  })
  return { data, get, set, remove }
}

function setupExtension(localInitial: Record<string, unknown> = {}, syncInitial: Record<string, unknown> = {}) {
  const local = createArea(localInitial)
  const sync = createArea(syncInitial)
  vi.stubGlobal('chrome', {
    storage: { local, sync },
  })
  return { local, sync }
}

const bangA: CustomBang = { trigger: 'docs', name: 'Docs', url: 'https://docs.example.org/?q={query}' }
const bangB: CustomBang = { trigger: 'code', name: 'Code', url: 'https://code.example.org/?q={query}' }
const bangC: CustomBang = { trigger: 'wiki', name: 'Wiki', url: 'https://wiki.example.org/?q={query}' }

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

beforeEach(() => {
  vi.resetModules()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('extension storage sparse reads', () => {
  it('reads only the snapshot metadata key from sync when local is already newer', async () => {
    const { sync } = setupExtension(
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangA], theme: 'dark', updatedAt: 500 },
      },
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', theme: 'light', updatedAt: 400, version: 'v1', count: 10 },
      },
    )
    const { readSettings } = await import('./storage')
    const settings = await readSettings()
    expect(settings).toEqual({ origin: defaultOrigin, accountId: 'u1', bangs: [bangA], theme: 'dark', updatedAt: 500 })
    expect(sync.get).toHaveBeenCalledTimes(1)
    expect(sync.get).toHaveBeenCalledWith('snapshot')
  })

  it('reads only bang0..bang{count-1} from sync when sync snapshot is newer', async () => {
    const { sync } = setupExtension(
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [], theme: 'system', updatedAt: 100 },
      },
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', theme: 'dark', updatedAt: 200, version: 'v2', count: 2 },
        bang0: { version: 'v2', bang: bangA },
        bang1: { version: 'v2', bang: bangB },
        bang2: { version: 'v1', bang: bangC },
      },
    )
    const { readSettings } = await import('./storage')
    const settings = await readSettings()
    expect(settings).toEqual({
      origin: defaultOrigin,
      accountId: 'u1',
      bangs: [bangA, bangB],
      theme: 'dark',
      updatedAt: 200,
    })
    expect(sync.get).toHaveBeenCalledTimes(2)
    expect(sync.get).toHaveBeenNthCalledWith(1, 'snapshot')
    expect(sync.get).toHaveBeenNthCalledWith(2, ['bang0', 'bang1'])
  })

  it('skips reading bang keys when sync count is zero or absent', async () => {
    const { sync } = setupExtension(
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangA], theme: 'light', updatedAt: 100 },
      },
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', theme: 'dark', updatedAt: 200, version: 'v2' },
      },
    )
    const { readSettings } = await import('./storage')
    const fallback = await readSettings()
    expect(fallback.bangs).toEqual([bangA])
    expect(sync.get).toHaveBeenCalledTimes(1)
    expect(sync.get).toHaveBeenCalledWith('snapshot')

    sync.get.mockClear()
    sync.data.set('snapshot', { origin: defaultOrigin, accountId: 'u1', theme: 'dark', updatedAt: 300, version: 'v3', count: 0 })
    const zero = await readSettings()
    expect(zero).toEqual({ origin: defaultOrigin, accountId: 'u1', bangs: [], theme: 'dark', updatedAt: 300 })
    expect(sync.get).toHaveBeenCalledTimes(1)
    expect(sync.get).toHaveBeenCalledWith('snapshot')
  })
})

describe('extension storage sparse writes and bootstrap sync', () => {
  it('syncs preferences via a single /api/search/bootstrap request and writes only active bang slots', async () => {
    const { local, sync } = setupExtension()
    const fetchMock = vi.fn(async () => jsonResponse({
      user: { id: 'u1', name: 'Ada', email: 'ada@example.org' },
      preferences: { bangs: [bangA, bangB] },
      appearance: { theme: 'dark', colorTheme: 'pulpo' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const { refreshPreferences } = await import('./storage')
    const status = await refreshPreferences({ origin: defaultOrigin, accountId: null, bangs: [], theme: 'system', updatedAt: 0 })

    expect(status).toBe('synced')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(defaultOrigin + '/api/search/bootstrap')
    expect(sync.set).toHaveBeenCalledTimes(1)
    const writtenSync = sync.set.mock.calls[0]![0] as Record<string, unknown>
    expect(Object.keys(writtenSync).sort()).toEqual(['bang0', 'bang1', 'snapshot'])
    expect(sync.remove).not.toHaveBeenCalled()
    expect((local.data.get('snapshot') as { bangs: CustomBang[]; theme: string }).bangs).toEqual([bangA, bangB])
    expect((local.data.get('snapshot') as { theme: string }).theme).toBe('dark')
  })

  it('removes unused bang slots from storage.sync when bangs shrink', async () => {
    const { sync } = setupExtension(
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangA, bangB, bangC], theme: 'light', updatedAt: 100 },
      },
      {
        snapshot: { origin: defaultOrigin, accountId: 'u1', theme: 'light', updatedAt: 100, version: 'old', count: 3 },
        bang0: { version: 'old', bang: bangA },
        bang1: { version: 'old', bang: bangB },
        bang2: { version: 'old', bang: bangC },
      },
    )
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      user: { id: 'u1' },
      preferences: { bangs: [bangA] },
      appearance: { theme: 'light' },
    })))

    const { refreshPreferences } = await import('./storage')
    const status = await refreshPreferences({
      origin: defaultOrigin,
      accountId: 'u1',
      bangs: [bangA, bangB, bangC],
      theme: 'light',
      updatedAt: 100,
    })

    expect(status).toBe('synced')
    const writtenSync = sync.set.mock.calls[0]![0] as Record<string, unknown>
    expect(Object.keys(writtenSync).sort()).toEqual(['bang0', 'snapshot'])
    expect(sync.remove).toHaveBeenCalledExactlyOnceWith(['bang1', 'bang2'])
    expect(sync.data.has('bang1')).toBe(false)
    expect(sync.data.has('bang2')).toBe(false)
  })

  it('refreshes local updatedAt without writing to storage.sync when preferences are unchanged', async () => {
    const { local, sync } = setupExtension({
      snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangA], theme: 'dark', updatedAt: 100 },
    })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      user: { id: 'u1' },
      preferences: { bangs: [bangA] },
      appearance: { theme: 'dark' },
    })))

    const { refreshPreferences } = await import('./storage')
    const status = await refreshPreferences({
      origin: defaultOrigin,
      accountId: 'u1',
      bangs: [bangA],
      theme: 'dark',
      updatedAt: 100,
    })

    expect(status).toBe('synced')
    expect(sync.set).not.toHaveBeenCalled()
    expect((local.data.get('snapshot') as { updatedAt: number }).updatedAt).toBeGreaterThan(100)
  })

  it('falls back to the legacy 3-request sync path when /api/search/bootstrap returns 404', async () => {
    const { sync } = setupExtension()
    const paths: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: URL | string) => {
      const url = new URL(String(input))
      paths.push(url.pathname + url.search)
      if (url.pathname === '/api/search/bootstrap') return new Response('Not Found', { status: 404 })
      if (url.pathname === '/api/search/auth/session') return jsonResponse({ user: { id: 'u1' } })
      if (url.pathname === '/api/search/preferences') return jsonResponse({ preferences: { bangs: [bangA] } })
      if (url.pathname === '/api/search/appearance') return jsonResponse({ theme: 'light' })
      return new Response('Unexpected', { status: 500 })
    }))

    const { refreshPreferences } = await import('./storage')
    const status = await refreshPreferences({ origin: defaultOrigin, accountId: null, bangs: [], theme: 'system', updatedAt: 0 })

    expect(status).toBe('synced')
    expect(paths).toEqual([
      '/api/search/bootstrap',
      '/api/search/auth/session',
      '/api/search/preferences?accountId=u1',
      '/api/search/appearance',
    ])
    const writtenSync = sync.set.mock.calls[0]![0] as Record<string, unknown>
    expect(Object.keys(writtenSync).sort()).toEqual(['bang0', 'snapshot'])
  })

  it('clears saved account state when /api/search/bootstrap reports signed-out', async () => {
    const { local } = setupExtension({
      snapshot: { origin: defaultOrigin, accountId: 'u1', bangs: [bangA], theme: 'dark', updatedAt: 100 },
    })
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ user: null })))

    const { refreshPreferences } = await import('./storage')
    const status = await refreshPreferences({
      origin: defaultOrigin,
      accountId: 'u1',
      bangs: [bangA],
      theme: 'dark',
      updatedAt: 100,
    })

    expect(status).toBe('signed-out')
    expect(local.data.get('snapshot')).toMatchObject({ accountId: null, bangs: [], theme: 'system' })
  })
})
