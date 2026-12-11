import { describe, expect, it, vi } from 'vitest'
import type { ProviderInput } from '../types.js'
import { createDiscussionsSearch } from './discussions.js'

const input: ProviderInput = { category: 'discussions', query: 'search query', text: 'search query', page: 2, limit: 10,
  includeDomains: [], excludeDomains: [], verbatim: false, freshness: { from: '2024-01-01' } }

describe('discussion adapters', () => {
  it('maps each index, date filter, and native page number independently', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => {
      const url = new URL(String(value))
      if (url.hostname === 'hn.algolia.com') {
        expect(Object.fromEntries(url.searchParams)).toMatchObject({ query: 'search query', page: '1', numericFilters: 'created_at_i>=1704067200', tags: 'story' })
        return Response.json({ nbPages: 4, hits: [{ objectID: '123', title: 'HN topic', points: 4, num_comments: 2 }] })
      }
      expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: 'search query', page: '2', fromdate: '1704067200', site: 'stackoverflow' })
      return Response.json({ has_more: false, items: [
        { question_id: 700, title: 'Stack topic', excerpt: '<span>Excerpt</span>', question_score: 5, answer_count: 3, creation_date: 1704067200 },
        { question_id: 0, title: 'Invalid' },
      ] })
    })
    const [hn, stack] = await createDiscussionsSearch({ fetch })(input)
    expect(hn).toMatchObject({ provider: 'hackernews', hasMore: true, results: [{
      url: 'https://news.ycombinator.com/item?id=123', discussion: { source: 'hackernews', points: 4, commentCount: 2 },
    }] })
    expect(stack).toMatchObject({ provider: 'stackexchange', hasMore: false, results: [{
      url: 'https://stackoverflow.com/questions/700', snippet: 'Excerpt', publishedAt: '2024-01-01T00:00:00.000Z',
      discussion: { source: 'stackexchange', points: 5, commentCount: 3 },
    }] })
    expect(stack?.results).toHaveLength(1)
  })

  it('retains the available index on a partial outage', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => new URL(String(value)).hostname === 'hn.algolia.com'
      ? new Response(null, { status: 429 }) : Response.json({ items: [] }))
    await expect(createDiscussionsSearch({ fetch })(input)).resolves.toMatchObject([{ provider: 'stackexchange', results: [] }])
  })

  it('returns after the soft grace window when one discussion source stalls', async () => {
    let stackAborted = false
    const fetch = vi.fn<typeof globalThis.fetch>(async (value, init) => {
      if (new URL(String(value)).hostname === 'hn.algolia.com') {
        return Response.json({ nbPages: 1, hits: [{ objectID: '42', title: 'Fast HN thread', points: 10, num_comments: 3 }] })
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          stackAborted = true
          reject(init.signal?.reason)
        }, { once: true })
      })
    })
    const started = performance.now()
    const lists = await createDiscussionsSearch({ fetch, timeoutMs: 1_500, graceMs: 40 })(input)
    const elapsed = performance.now() - started
    expect(lists).toMatchObject([{ provider: 'hackernews', results: [{ url: 'https://news.ycombinator.com/item?id=42' }] }])
    expect(stackAborted).toBe(true)
    expect(elapsed).toBeLessThan(400)
  })
})
