import { beforeEach, describe, expect, it, vi } from 'vitest'
import { clearSuggestCache, fetchSearchSuggestions, suggestQuerySchema } from './suggest.js'

const cache = () => ({ get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue('OK') })

beforeEach(() => {
  clearSuggestCache()
})

describe('search suggestions', () => {
  it('combines Brave and DuckDuckGo, coalesces normalized queries, and formats each request independently', async () => {
    const redis = cache()
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async input => {
      const url = new URL(String(input))
      if (url.hostname.includes('brave')) return Response.json({ results: [{ query: 'Ocean tides' }, { query: 'Ocean currents' }] })
      return Response.json(['Ocean', ['ocean tides', 'ocean weather']])
    })
    const options = { cache: redis, fetch: fetcher, braveApiKey: 'fake-brave-key' }
    const [pulpo, opensearch] = await Promise.all([
      fetchSearchSuggestions({ q: 'Ocean', region: 'en-US' }, options),
      fetchSearchSuggestions({ q: ' OCEAN ', region: 'en-us', format: 'opensearch' }, options),
    ])
    expect(pulpo).toEqual({ query: 'Ocean', suggestions: [
      { text: 'Ocean tides', kind: 'query' }, { text: 'Ocean currents', kind: 'query' }, { text: 'ocean weather', kind: 'query' },
    ] })
    expect(opensearch).toEqual(['OCEAN', ['Ocean tides', 'Ocean currents', 'ocean weather']])
    expect(fetcher).toHaveBeenCalledTimes(2)
    const [brave, duck] = fetcher.mock.calls
    expect(String(brave![0])).toContain('country=us')
    expect(brave![1]).toMatchObject({ credentials: 'omit', redirect: 'error', headers: { accept: 'application/json', 'x-subscription-token': 'fake-brave-key' } })
    expect(duck![1]!.headers).toEqual({ accept: 'application/json' })
    expect(redis.set).toHaveBeenCalledWith(expect.stringMatching(/^search:suggest:v1:[a-f0-9]{64}$/), expect.any(String), 'EX', 600)
  })

  it('falls back to Wikipedia entities, drops invalid suggestions, and caps results at eight', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(['Plants', [...Array.from({ length: 10 }, (_, i) => 'Plant ' + i)], ['A plant']]))
    const result = await fetchSearchSuggestions({ q: 'Plants' }, { cache: cache(), fetch: fetcher, braveApiKey: '' })
    expect(result).toMatchObject({ suggestions: [
      { text: 'Plant 0', kind: 'entity', description: 'A plant' },
      ...Array.from({ length: 7 }, (_, i) => ({ text: 'Plant ' + (i + 1), kind: 'entity' })),
    ] })
    expect(String(fetcher.mock.calls[1]![0])).toContain('en.wikipedia.org')
  })

  it('serves a cached result without contacting upstreams', async () => {
    const redis = cache()
    redis.get.mockResolvedValue(JSON.stringify([{ text: 'ocean tides' }]))
    const fetcher = vi.fn<typeof fetch>()
    expect(await fetchSearchSuggestions({ q: 'ocean', format: 'opensearch' }, { cache: redis, fetch: fetcher })).toEqual(['ocean', ['ocean tides']])
    expect(fetcher).not.toHaveBeenCalled()
    expect(suggestQuerySchema.safeParse({ q: '  ', region: 'anything' }).success).toBe(false)
  })

  it('aborts an unresponsive primary and uses the fallback within the deadline', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(Response.json(['time', ['Time']]))
    await expect(fetchSearchSuggestions({ q: 'time' }, { cache: cache(), fetch: fetcher, braveApiKey: '' }))
      .resolves.toMatchObject({ suggestions: [{ text: 'Time', kind: 'entity' }] })
    expect(fetcher.mock.calls[0]![1]!.signal?.aborted).toBe(true)
  })

  it('returns fast-first suggestions after the 80ms peer grace window without waiting for a slow peer', async () => {
    let duckSignal: AbortSignal | undefined
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      const url = new URL(String(input))
      if (url.hostname.includes('brave')) {
        return Response.json({ results: [{ query: 'fast brave hit' }] })
      }
      duckSignal = init?.signal ?? undefined
      return new Promise(() => {})
    })
    const started = performance.now()
    const result = await fetchSearchSuggestions(
      { q: 'fast-first' },
      { cache: cache(), fetch: fetcher, braveApiKey: 'fake-brave-key' },
    )
    const elapsed = performance.now() - started
    expect(result).toEqual({ query: 'fast-first', suggestions: [{ text: 'fast brave hit', kind: 'query' }] })
    expect(elapsed).toBeLessThan(350)
    expect(duckSignal?.aborted).toBe(true)
  })

  it('serves repeated queries from the in-memory L1 LRU cache without touching Redis or upstreams', async () => {
    const redis = cache()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(['coffee', ['coffee shops', 'coffee beans']]))
    const options = { cache: redis, fetch: fetcher, braveApiKey: '' }
    const first = await fetchSearchSuggestions({ q: 'coffee' }, options)
    expect(first).toEqual({
      query: 'coffee',
      suggestions: [{ text: 'coffee shops', kind: 'query' }, { text: 'coffee beans', kind: 'query' }],
    })
    expect(redis.get).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)

    const second = await fetchSearchSuggestions({ q: ' COFFEE ', format: 'opensearch' }, options)
    expect(second).toEqual(['COFFEE', ['coffee shops', 'coffee beans']])
    expect(redis.get).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})

it('returns an empty result when both stages hang and aborts the fallback request', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}))
  await expect(fetchSearchSuggestions({ q: 'unanswered' }, { cache: cache(), fetch: fetcher, braveApiKey: '' }))
    .resolves.toEqual({ query: 'unanswered', suggestions: [] })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(fetcher.mock.calls[1]![1]!.signal?.aborted).toBe(true)
})
