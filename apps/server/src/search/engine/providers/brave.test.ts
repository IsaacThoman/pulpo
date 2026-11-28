import { describe, expect, it, vi } from 'vitest'
import type { ProviderInput } from '../types.js'
import { createBraveAdapter } from './brave.js'

const input: ProviderInput = { query: 'example', text: 'example', category: 'web', limit: 10, page: 2,
  includeDomains: ['example.com', 'another.com'], excludeDomains: ['blocked.com'], verbatim: false,
  freshness: { from: '2025-01-01' }, region: 'gb', lang: 'en', safeSearch: true }

describe('Brave adapter', () => {
  it('builds search constraints and captures web metadata', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      web: { results: [{ url: 'https://example.com/', title: '<b>Example</b>', description: 'An example.' }] },
      query: { altered: 'examples', more_results_available: true },
      related: { results: [{ query: 'more examples' }] },
      discussions: { results: [{ url: 'https://reddit.com/r/example', title: 'Discussion', data: { forum_name: 'example', num_answers: 3 } }] },
      infobox: { results: [{ title: 'Example', url: 'https://example.com/', long_desc: 'More details', attributes: [['Fact', 'Value']] }] },
    }))
    const adapter = createBraveAdapter({ apiKey: 'key', fetch, clock: () => Date.parse('2025-06-01') })
    const result = await adapter.search(input)
    const [value, init] = fetch.mock.calls[0]!
    expect(new URL(String(value)).pathname).toBe('/res/v1/web/search')
    expect(Object.fromEntries(new URL(String(value)).searchParams)).toMatchObject({
      q: '(example) (site:example.com OR site:another.com) -site:blocked.com', count: '10', offset: '1',
      spellcheck: 'true', country: 'GB', search_lang: 'en', safesearch: 'strict', freshness: '2025-01-01to2025-06-01',
    })
    expect(init?.headers).toMatchObject({ 'X-Subscription-Token': 'key' })
    expect(result).toMatchObject({
      results: [{ title: 'Example', snippet: 'An example.' }], related: ['more examples'], alteredQuery: 'examples',
      spellCorrection: 'examples', hasMore: true,
      discussions: [{ discussion: { community: 'example', source: 'reddit', commentCount: 3 } }],
      knowledge: { title: 'Example', summary: 'More details', facts: [{ label: 'Fact', value: 'Value' }] },
    })
  })

  it.each(['news', 'images', 'videos'] as const)('normalizes %s and preserves verbatim input', async category => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({
      query: { altered: 'changed' },
      results: [{
        url: 'https://example.com/', title: 'Result', age: '2 hours ago', thumbnail: { src: 'https://example.com/t.jpg' },
        properties: { url: 'https://example.com/original.jpg', width: 500, height: 300 },
        video: { duration: '2:40', views: 42, publisher: 'Creator' },
      }],
    }))
    const adapter = createBraveAdapter({ apiKey: 'key', fetch, clock: () => Date.parse('2025-06-01T12:00:00Z') })
    const result = await adapter.search({ ...input, query: '"exAct" -irrelevant', verbatim: true, page: 1, category, includeDomains: [], excludeDomains: [], freshness: 'week' })
    const url = new URL(String(fetch.mock.calls[0]?.[0]))
    expect(url.pathname).toBe('/res/v1/' + category + '/search')
    expect(url.searchParams.get('q')).toBe('"exAct" -irrelevant')
    expect(url.searchParams.get('spellcheck')).toBe('false')
    expect(url.searchParams.has('offset')).toBe(category !== 'images')
    expect(url.searchParams.get('freshness')).toBe(category === 'images' ? null : 'pw')
    expect(result.alteredQuery).toBeUndefined()
    expect(result.results[0]).toMatchObject({
      imageUrl: 'https://example.com/original.jpg', thumbnailUrl: 'https://example.com/t.jpg', imageDimensions: { width: 500, height: 300 },
      duration: '2:40', creatorName: 'Creator', viewCount: 42, publishedAt: '2025-06-01T10:00:00.000Z',
    })
  })

  it('fits provider limits even when the local blocklist is large', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ web: { results: [] } }))
    const adapter = createBraveAdapter({ apiKey: 'key', fetch })
    await adapter.search({ ...input, excludeDomains: Array.from({ length: 1000 }, (_, i) => 'block' + i + '.com') })
    const query = new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('q')!
    expect(query).toContain('(site:example.com OR site:another.com) -site:block0.com')
    expect(query.length).toBeLessThanOrEqual(600)
    expect(query).not.toContain('block999.com')
  })

  it('combines upstream pages for a 40-result web request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async value => {
      const offset = Number(new URL(String(value)).searchParams.get('offset'))
      return Response.json({
        web: { results: Array.from({ length: 20 }, (_, i) => ({ url: 'https://example.com/' + (offset * 20 + i), title: 'Result ' + (offset * 20 + i) })) },
      })
    })
    const adapter = createBraveAdapter({ apiKey: 'key', fetch })
    const page = await adapter.search({ ...input, page: 2, limit: 40 })
    expect(fetch.mock.calls.map(([value]) => new URL(String(value)).searchParams.get('offset'))).toEqual(['2', '3'])
    expect(page.results.map(row => row.title)).toEqual(Array.from({ length: 40 }, (_, i) => 'Result ' + (i + 40)))
  })
})
