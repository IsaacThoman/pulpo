import { describe, expect, it, vi } from 'vitest'
import { AppError } from '../lib/errors.js'
import { createSearchCache, searchCacheKey, searchCachePolicies, untilAborted } from './cache.js'

const key = searchCacheKey({ kind: 'places', query: 'coffee', location: 'Boston', provider: 'brave' })
const data = { provider: 'brave', results: ['coffee shop'] }
const policy = searchCachePolicies.places
const loadSuccess = async () => ({ data, cacheable: true })

function cacheRedis() {
  const entries = new Map<string, string>()
  return {
    status: 'ready',
    get: vi.fn(async (key: string) => entries.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, _mode: 'EX', _ttl: number) => { entries.set(key, value) }),
  }
}

describe('Search cache', () => {
  it('canonicalizes anonymous keys while preserving provider order and result filters', () => {
    expect(searchCacheKey({ kind: 'places', query: '  CoffEE ', location: 'BOSTON', openNow: false, provider: 'brave' })).toBe(key)
    expect(searchCacheKey({ kind: 'places', query: 'coffee', location: 'Boston', openNow: true, provider: 'brave' })).not.toBe(key)
    const base = {
      kind: 'query' as const, query: ' Seal   Rescue ', category: 'web' as const, page: 1, limit: 20, safeSearch: true,
      providers: ['kagi', 'firecrawl'], includeDomains: ['org.example', 'net.example'], excludeDomains: [],
    }
    expect(searchCacheKey({ ...base, query: 'seal rescue', includeDomains: [...base.includeDomains].reverse() })).toBe(searchCacheKey(base))
    for (const change of [
      { providers: ['firecrawl', 'kagi'] }, { page: 2 }, { region: 'CA' }, { safeSearch: false }, { limit: 10 },
      { date: 'week' }, { dateRange: { from: '2024-01-01', to: '2025-01-01' } },
      { category: 'images' as const, expandedImages: true }, { scope: 'academic' }, { excludeDomains: ['net.example'] },
    ]) expect(searchCacheKey({ ...base, ...change })).not.toBe(searchCacheKey(base))
  })

  it('returns fresh and stale data and coalesces stale refreshes', async () => {
    let now = 0
    const redis = cacheRedis()
    const cache = createSearchCache<typeof data>(redis, { now: () => now })
    const signal = new AbortController().signal
    const load = vi.fn(loadSuccess)
    expect(await cache.get(key, policy, 'first', signal, load)).toEqual({ data, cached: false })
    expect(redis.set).toHaveBeenCalledWith(key, expect.any(String), 'EX', policy.staleTtlSeconds)
    expect(await cache.get(key, policy, 'second', signal, load)).toEqual({ data, cached: true })
    expect(load).toHaveBeenCalledTimes(1)

    now = policy.freshTtlSeconds * 1000
    let finish!: (result: { data: typeof data; cacheable: boolean }) => void
    load.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const stale = await Promise.all([
      cache.get(key, policy, 'first', signal, load), cache.get(key, policy, 'second', signal, load),
    ])
    expect(stale).toEqual([{ data, cached: true }, { data, cached: true }])
    expect(load).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenLastCalledWith(expect.any(AbortSignal), true)
    const updated = { ...data, results: ['new coffee shop'] }
    finish({ data: updated, cacheable: true })
    await vi.waitFor(() => expect(redis.set).toHaveBeenCalledTimes(2))
    expect(await cache.get(key, policy, 'first', signal, load)).toEqual({ data: updated, cached: true })
  })

  it('keeps a shared miss alive until the final waiter aborts', async () => {
    const redis = cacheRedis()
    redis.status = 'connecting'
    const cache = createSearchCache<typeof data>(redis)
    const first = new AbortController()
    const second = new AbortController()
    const loader = vi.fn((signal: AbortSignal) => untilAborted(signal, () => new Promise<never>(() => {})))
    const one = cache.get(key, policy, 'first', first.signal, loader).catch((error: unknown) => error)
    const two = cache.get(key, policy, 'second', second.signal, loader).catch((error: unknown) => error)
    await vi.waitFor(() => expect(loader).toHaveBeenCalledOnce())
    const flightSignal = loader.mock.calls[0]![0]
    first.abort()
    expect(await one).toBe(first.signal.reason)
    expect(flightSignal.aborted).toBe(false)
    second.abort()
    expect(await two).toBe(second.signal.reason)
    expect(flightSignal.aborted).toBe(true)
    expect(redis.get).not.toHaveBeenCalled()
    expect(await cache.get(key, policy, 'third', new AbortController().signal, loadSuccess)).toEqual({ data, cached: false })
  })

  it('does not share a denied reservation with another account', async () => {
    const cache = createSearchCache(cacheRedis())
    const signal = new AbortController().signal
    const error = new AppError(402, 'insufficient_balance', 'Insufficient balance')
    let reject!: (error: unknown) => void
    const first = cache.get(key, policy, 'first', signal, () => new Promise((_resolve, fail) => { reject = fail }))
      .catch((error: unknown) => error)
    const second = cache.get(key, policy, 'second', signal, loadSuccess)
    await vi.waitFor(() => expect(reject).toBeTypeOf('function'))
    reject(error)
    expect(await first).toBe(error)
    expect(await second).toEqual({ data, cached: false })
  })

  it('continues after a slow cache read and never caches an empty response', async () => {
    const redis = cacheRedis()
    redis.get.mockImplementation(() => new Promise(() => {}))
    const cache = createSearchCache(redis, { deadlineMs: 10 })
    const empty = { ...data, results: [] }
    expect(await cache.get(key, policy, 'user', new AbortController().signal, async () => ({
      data: empty, cacheable: true,
    }))).toEqual({ data: empty, cached: false })
    expect(redis.set).not.toHaveBeenCalled()
  })
})
