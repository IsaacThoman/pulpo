import { describe, expect, it, vi } from 'vitest'
import type { ProviderInput } from '../types.js'
import { createExaAdapter } from './exa.js'

const input: ProviderInput = { query: 'search term', text: 'search term', category: 'web', page: 2, limit: 2, verbatim: false,
  includeDomains: ['docs.example.com'], excludeDomains: ['spam.com'], freshness: { from: '2025-01-01', to: '2025-02-01' } }

describe('Exa adapter', () => {
  it('sends bounded dates, filters, highlights, and slices normalized results', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ results: Array.from({ length: 4 }, (_, i) => ({
      url: 'https://docs.example.com/' + i, title: '<b>Example ' + i + '</b>',
      highlights: ['First highlight.', 'Second highlight.'], publishedDate: '2025-01-05',
    })) }))
    const adapter = createExaAdapter({ apiKey: 'key', fetch, type: 'neural' })
    const output = await adapter.search(input)
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.exa.ai/search')
    const init = fetch.mock.calls[0]?.[1]
    expect(init?.headers).toMatchObject({ 'x-api-key': 'key' })
    expect(JSON.parse(String(init?.body))).toMatchObject({
      query: 'search term', type: 'neural', numResults: 4, includeDomains: ['docs.example.com'], excludeDomains: ['spam.com'],
      startPublishedDate: '2025-01-01T00:00:00.000Z', endPublishedDate: '2025-02-01T23:59:59.999Z',
      contents: { highlights: { numSentences: 3 } },
    })
    expect(output.results.map(result => result.title)).toEqual(['Example 2', 'Example 3'])
    expect(output.results[0]?.snippet).toBe('First highlight. Second highlight.')
    expect(output.hasMore).toBe(true)
  })

  it('rejects non-successful responses and skips pages beyond the provider cap', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 429 }))
    const adapter = createExaAdapter({ apiKey: 'key', fetch })
    await expect(adapter.search(input)).rejects.toThrow('HTTP 429')
    await expect(adapter.search({ ...input, page: 51 })).resolves.toEqual({ results: [], hasMore: false })
    expect(fetch).toHaveBeenCalledOnce()
  })
})
