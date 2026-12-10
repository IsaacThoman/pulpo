import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: unknown }>,
  selectCount: 0,
  publish: vi.fn(async () => 1),
}))

vi.mock('../database/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => {
          mocks.selectCount += 1
          const result = [...mocks.rows]
          return {
            limit: async () => result,
            then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
          }
        },
      }),
    }),
  },
}))
vi.mock('../redis.js', () => ({ redis: { publish: mocks.publish } }))

import {
  APPLICATION_SETTINGS_CACHE_TTL_MS,
  APPLICATION_SETTINGS_INVALIDATION_CHANNEL,
  getApplicationSetting,
  getApplicationSettings,
  handleApplicationSettingInvalidationMessage,
  invalidateApplicationSetting,
  resetApplicationSettingsCache,
} from './cache.js'

describe('application_settings short-TTL cache', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.selectCount = 0
    mocks.rows = [{ key: 'auth', value: { signupEnabled: true } }]
    resetApplicationSettingsCache({ enableInTests: true })
  })

  afterEach(() => {
    resetApplicationSettingsCache({ enableInTests: false })
  })

  it('caches single-key reads within TTL and expires after TTL', async () => {
    const t0 = Date.now()
    expect(await getApplicationSetting('auth', t0)).toEqual({ signupEnabled: true })
    expect(await getApplicationSetting('auth', t0 + APPLICATION_SETTINGS_CACHE_TTL_MS - 1)).toEqual({ signupEnabled: true })
    expect(mocks.selectCount).toBe(1)

    mocks.rows = [{ key: 'auth', value: { signupEnabled: false } }]
    expect(await getApplicationSetting('auth', t0 + APPLICATION_SETTINGS_CACHE_TTL_MS + 100)).toEqual({ signupEnabled: false })
    expect(mocks.selectCount).toBe(2)
  })

  it('invalidates locally and publishes Redis Pub/Sub invalidation on writes', async () => {
    await getApplicationSetting('auth')
    expect(mocks.selectCount).toBe(1)

    invalidateApplicationSetting('auth')
    expect(mocks.publish).toHaveBeenCalledWith(
      APPLICATION_SETTINGS_INVALIDATION_CHANNEL,
      JSON.stringify({ keys: ['auth'] }),
    )

    mocks.rows = [{ key: 'auth', value: { signupEnabled: false } }]
    expect(await getApplicationSetting('auth')).toEqual({ signupEnabled: false })
    expect(mocks.selectCount).toBe(2)
  })

  it('clears local entries when receiving a remote Pub/Sub invalidation message', async () => {
    await getApplicationSetting('auth')
    expect(mocks.selectCount).toBe(1)

    handleApplicationSettingInvalidationMessage(JSON.stringify({ keys: ['auth'] }))
    await getApplicationSetting('auth')
    expect(mocks.selectCount).toBe(2)
  })

  it('batches multi-key cache misses in one query', async () => {
    mocks.rows = [
      { key: 'auth', value: { a: 1 } },
      { key: 'agent', value: { b: 2 } },
    ]
    const first = await getApplicationSettings(['auth', 'agent'])
    expect(first.get('auth')).toEqual({ a: 1 })
    expect(first.get('agent')).toEqual({ b: 2 })
    expect(mocks.selectCount).toBe(1)

    const second = await getApplicationSettings(['auth', 'agent'])
    expect(second.get('agent')).toEqual({ b: 2 })
    expect(mocks.selectCount).toBe(1)
  })
})
