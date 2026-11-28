import Fastify, { type FastifyRequest } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SEARCH_ACCOUNT_PREFERENCES_KEY } from '@pulpo/contracts/search'
import { registerSearchBootstrapRoute } from './bootstrap.js'

const mocks = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('../config.js', () => ({ getConfig: () => ({ PUBLIC_URL: 'https://pulpo.example.com/some-path' }) }))
vi.mock('../database/client.js', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: mocks.read }) }) }) },
}))

describe('Search bootstrap', () => {
  const apps: ReturnType<typeof Fastify>[] = []
  afterEach(async () => {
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
})
