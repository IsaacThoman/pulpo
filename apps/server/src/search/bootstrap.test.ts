import Fastify, { type FastifyRequest } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SEARCH_ACCOUNT_PREFERENCES_KEY } from '@pulpo/contracts/search'
import {
  invalidateSearchPreferences,
  readSearchPreferenceValues,
  registerSearchBootstrapRoute,
  setSearchPreferencesCacheEnabledForTests,
} from './bootstrap.js'

const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('../config.js', () => ({ getConfig: () => ({ PUBLIC_URL: 'https://pulpo.example.com/some-path' }) }))
vi.mock('../database/client.js', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: mocks.read }) }) }) },
}))

describe('Search bootstrap', () => {
  const apps: ReturnType<typeof Fastify>[] = []
  afterEach(async () => {
    setSearchPreferencesCacheEnabledForTests(null)
    vi.useRealTimers()
    await Promise.all(apps.splice(0).map(app => app.close()))
    mocks.read.mockReset()
  })

  function bootstrap(user: FastifyRequest['user'], readConfig: (id: string) => Promise<unknown>) {
    const app = Fastify()
    apps.push(app)
    app.addHook('onRequest', async request => { request.user = user })
    registerSearchBootstrapRoute(app, () => 'https://search.example.com', readConfig)
    return app.inject('/api/search/bootstrap').then(response => response)
  }

  it('does no config or preferences work for signed-out requests', async () => {
    const readConfig = vi.fn()
    const response = await bootstrap(null, readConfig)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json()).toEqual({ user: null, pulpoUrl: 'https://pulpo.example.com' })
    expect(mocks.read).not.toHaveBeenCalled()
    expect(readConfig).not.toHaveBeenCalled()
  })

  it('starts config and account reads together and returns the existing account projections', async () => {
    let config!: (value: unknown) => void
    let preferences!: (value: unknown) => void
    const readConfig = vi.fn(() => new Promise(resolve => { config = resolve }))
    mocks.read.mockImplementation(() => new Promise(resolve => { preferences = resolve }))
    const user = { id: 'user-1', name: 'Casey', email: 'casey@example.com', avatarUrl: '/api/avatar?v=17', role: 'user' } as FastifyRequest['user']
    const request = bootstrap(user, readConfig)
    await vi.waitFor(() => {
      expect(readConfig).toHaveBeenCalledWith('user-1')
      expect(mocks.read).toHaveBeenCalledOnce()
    })
    config({ defaultOrder: ['kagi', 'brave'], suggest: true, blended: true })
    preferences([{ values: { theme: 'dark', [SEARCH_ACCOUNT_PREFERENCES_KEY]: { limit: 20, domains: { 'example.com': 'hide' }, recentQueries: ['private'] } } }])
    expect((await request).json()).toMatchObject({
      user: { id: 'user-1', name: 'Casey', email: 'casey@example.com', avatarUrl: '/api/search/avatar/user-1?v=17' },
      config: { defaultOrder: ['kagi', 'brave'], suggest: true, blended: true },
      preferences: { limit: 20, domains: { 'example.com': 'block' }, lenses: [], recentQueries: [] }, appearance: { theme: 'dark', colorTheme: 'pulpo' },
      pulpoUrl: 'https://pulpo.example.com',
    })
  })

  it('caches search preferences per user within TTL, coalesces concurrent reads, and supports invalidation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    setSearchPreferencesCacheEnabledForTests(true)

    let resolveFirst!: (value: unknown) => void
    mocks.read.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))

    const [p1, p2] = [readSearchPreferenceValues('user-1'), readSearchPreferenceValues('user-1')]
    expect(mocks.read).toHaveBeenCalledTimes(1)
    resolveFirst([{ values: { theme: 'dark' } }])
    await expect(Promise.all([p1, p2])).resolves.toEqual([{ theme: 'dark' }, { theme: 'dark' }])

    // Subsequent read within 30s TTL hits cache
    expect(await readSearchPreferenceValues('user-1')).toEqual({ theme: 'dark' })
    expect(mocks.read).toHaveBeenCalledTimes(1)

    // Different user has independent cache entry
    mocks.read.mockResolvedValueOnce([{ values: { theme: 'light' } }])
    expect(await readSearchPreferenceValues('user-2')).toEqual({ theme: 'light' })
    expect(mocks.read).toHaveBeenCalledTimes(2)

    // Per-user invalidation only clears target user
    invalidateSearchPreferences('user-1')
    mocks.read.mockResolvedValueOnce([{ values: { theme: 'system' } }])
    expect(await readSearchPreferenceValues('user-1')).toEqual({ theme: 'system' })
    expect(await readSearchPreferenceValues('user-2')).toEqual({ theme: 'light' })
    expect(mocks.read).toHaveBeenCalledTimes(3)

    // Advancing past 30s TTL forces a fresh read
    vi.advanceTimersByTime(30_001)
    mocks.read.mockResolvedValueOnce([{ values: { theme: 'dark' } }])
    expect(await readSearchPreferenceValues('user-1')).toEqual({ theme: 'dark' })
    expect(mocks.read).toHaveBeenCalledTimes(4)

    // Global invalidation clears all users
    invalidateSearchPreferences()
    mocks.read.mockResolvedValueOnce([{ values: { theme: 'light' } }])
    expect(await readSearchPreferenceValues('user-1')).toEqual({ theme: 'light' })
    expect(mocks.read).toHaveBeenCalledTimes(5)

    // Rejected read is not cached
    invalidateSearchPreferences()
    mocks.read.mockRejectedValueOnce(new Error('db transient error'))
    await expect(readSearchPreferenceValues('user-1')).rejects.toThrow('db transient error')
    mocks.read.mockResolvedValueOnce([{ values: { theme: 'recovered' } }])
    expect(await readSearchPreferenceValues('user-1')).toEqual({ theme: 'recovered' })
    expect(mocks.read).toHaveBeenCalledTimes(7)
  })
})
