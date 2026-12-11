import { describe, expect, it, vi } from 'vitest'
import { AppError } from '../lib/errors.js'
import { createSearchCache, providerCacheKey, searchCacheKey, searchCachePolicies, untilAborted } from './cache.js'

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
    expect(cache.peek(key)).toBeUndefined()
  })

  it('canonicalizes providerCacheKey across modes and isolates provider-level parameters', () => {
    const base = {
      provider: 'kagi',
      query: '  Rust   Async ',
      category: 'web' as const,
      page: 1,
      limit: 20,
      region: 'us',
      lang: 'EN',
      safeSearch: true,
      includeDomains: ['docs.rs', 'rust-lang.org'],
      excludeDomains: ['spam.example'],
    }
    const baseKey = providerCacheKey(base)
    expect(baseKey).toMatch(/^search:prov:v1:[0-9a-f]{64}$/)
    expect(providerCacheKey({
      ...base,
      query: 'rust async',
      region: 'US',
      lang: 'en',
      includeDomains: ['RUST-LANG.ORG', 'docs.rs', 'docs.rs'],
      excludeDomains: ['SPAM.EXAMPLE'],
    })).toBe(baseKey)

    expect(providerCacheKey({ ...base, query: '"Rust Async"' }))
      .not.toBe(providerCacheKey({ ...base, query: '"rust async"' }))
    expect(providerCacheKey({ ...base, query: 'Rust Async', verbatim: true }))
      .not.toBe(providerCacheKey({ ...base, query: 'rust async', verbatim: true }))

    for (const change of [
      { provider: 'brave' },
      { category: 'news' as const },
      { page: 2 },
      { limit: 10 },
      { region: 'CA' },
      { lang: 'fr' },
      { safeSearch: false },
      { date: 'week' },
      { dateRange: { from: '2025-01-01', to: '2025-06-01' } },
      { includeDomains: ['docs.rs'] },
      { excludeDomains: [] },
      { verbatim: true },
      { expandedImages: true },
      { freshness: 'day' as const },
    ]) {
      expect(providerCacheKey({ ...base, ...change })).not.toBe(baseKey)
    }
  })

  it('serves L1 hits synchronously without hitting Redis and works even when Redis is offline', async () => {
    const redis = cacheRedis()
    redis.status = 'connecting'
    const cache = createSearchCache<typeof data>(redis)
    const signal = new AbortController().signal
    const load = vi.fn(loadSuccess)

    expect(await cache.get(key, policy, 'u1', signal, load)).toEqual({ data, cached: false })
    expect(cache.peek(key)).toEqual(data)
    expect(await cache.get(key, policy, 'u2', signal, load)).toEqual({ data, cached: true })
    expect(load).toHaveBeenCalledTimes(1)
    expect(redis.get).not.toHaveBeenCalled()
    expect(redis.set).not.toHaveBeenCalled()
  })

  it('populates L1 from L2 Redis hits and avoids repeat Redis reads', async () => {
    let now = 1_000
    const redis = cacheRedis()
    await redis.set(key, JSON.stringify({ fetchedAt: now, data }), 'EX', policy.staleTtlSeconds)
    redis.get.mockClear()

    const cache = createSearchCache<typeof data>(redis, { now: () => now })
    const signal = new AbortController().signal
    const load = vi.fn(loadSuccess)

    expect(cache.peek(key)).toBeUndefined()
    expect(await cache.get(key, policy, 'u1', signal, load)).toEqual({ data, cached: true })
    expect(redis.get).toHaveBeenCalledTimes(1)
    expect(cache.peek(key)).toEqual(data)

    // Second read hits L1 without calling Redis again.
    expect(await cache.get(key, policy, 'u2', signal, load)).toEqual({ data, cached: true })
    expect(redis.get).toHaveBeenCalledTimes(1)
    expect(load).not.toHaveBeenCalled()
  })

  it('evicts least recently used L1 entries and supports disabling L1 with maxMemoryEntries=0', async () => {
    const redis = cacheRedis()
    const cache = createSearchCache<typeof data>(redis, { maxMemoryEntries: 2 })
    const k1 = searchCacheKey({ kind: 'places', query: 'a', provider: 'brave' })
    const k2 = searchCacheKey({ kind: 'places', query: 'b', provider: 'brave' })
    const k3 = searchCacheKey({ kind: 'places', query: 'c', provider: 'brave' })
    const d1 = { provider: 'brave', results: ['a'] }
    const d2 = { provider: 'brave', results: ['b'] }
    const d3 = { provider: 'brave', results: ['c'] }

    cache.put(k1, policy, d1)
    cache.put(k2, policy, d2)
    // Touch k1 so k2 becomes LRU.
    expect(cache.peek(k1)).toEqual(d1)
    cache.put(k3, policy, d3)

    expect(cache.peek(k1)).toEqual(d1)
    expect(cache.peek(k2)).toBeUndefined()
    expect(cache.peek(k3)).toEqual(d3)

    // With maxMemoryEntries = 0, L1 is disabled.
    const noL1 = createSearchCache<typeof data>(redis, { maxMemoryEntries: 0 })
    noL1.put(k1, policy, d1)
    expect(noL1.peek(k1)).toBeUndefined()
  })

  it('supports put, peek with maxAgeMs/expiry, and clear', async () => {
    let now = 0
    const redis = cacheRedis()
    const cache = createSearchCache<typeof data & { degraded?: { budget?: true } }>(redis, { now: () => now })
    const enriched = { provider: 'brave', results: ['coffee shop', 'enriched'] }

    // Ignores empty and degraded payloads.
    cache.put(key, policy, { provider: 'brave', results: [] })
    cache.put(key, policy, { provider: 'brave', results: ['x'], degraded: { budget: true } })
    expect(cache.peek(key)).toBeUndefined()
    expect(redis.set).not.toHaveBeenCalled()

    cache.put(key, policy, enriched)
    expect(cache.peek(key)).toEqual(enriched)
    await vi.waitFor(() => expect(redis.set).toHaveBeenCalledWith(key, expect.any(String), 'EX', policy.staleTtlSeconds))

    now = 5_000
    expect(cache.peek(key, 10_000)).toEqual(enriched)
    expect(cache.peek(key, 5_000)).toBeUndefined()

    // Still present until staleTtlSeconds.
    expect(cache.peek(key)).toEqual(enriched)
    now = policy.staleTtlSeconds * 1000
    expect(cache.peek(key)).toBeUndefined()

    cache.put(key, policy, enriched)
    expect(cache.peek(key)).toEqual(enriched)
    cache.clear()
    expect(cache.peek(key)).toBeUndefined()
  })
})
