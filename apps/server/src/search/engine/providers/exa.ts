import { normalizeResult } from '../../../agent/search-results.js'
import { freshnessBounds } from '../lenses.js'
import { requestSignal, type AdapterOptions, type SearchAdapter } from '../types.js'

interface ExaResult {
  url?: string; title?: string; publishedDate?: string; highlights?: string[]; text?: string; image?: string; author?: string
}

/** Create an Exa adapter. Page windows are obtained by increasing the requested prefix. */
export function createExaAdapter(options: AdapterOptions & { apiKey: string; type?: 'auto' | 'neural'; maxResults?: number; clock?: () => number }): SearchAdapter {
  const maximum = options.maxResults ?? 100
  return {
    id: 'exa', supportsVerbatim: false, categories: ['web', 'news'],
    async search(input, signal) {
      const fetcher = options.fetch ?? globalThis.fetch
      const start = (input.page - 1) * input.limit
      const count = Math.min(start + input.limit, maximum)
      if (start >= count) return { results: [], hasMore: false }
      const date = input.freshness && freshnessBounds(input.freshness, (options.clock ?? Date.now)())
      const response = await fetcher('https://api.exa.ai/search', {
        method: 'POST', redirect: 'error', signal: requestSignal(signal, options.timeoutMs ?? 3_000),
        headers: { 'x-api-key': options.apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          query: input.verbatim ? input.query : input.text || input.query,
          type: options.type ?? 'auto', numResults: count,
          category: input.category === 'news' ? 'news' : undefined,
          userLocation: input.region?.toUpperCase(), moderation: input.safeSearch,
          includeDomains: input.includeDomains.length && input.includeDomains.length <= 1200 ? input.includeDomains : undefined,
          excludeDomains: input.excludeDomains.length ? input.excludeDomains.slice(0, 1200) : undefined,
          startPublishedDate: date?.from && date.from + 'T00:00:00.000Z',
          endPublishedDate: date?.to && date.to + 'T23:59:59.999Z',
          contents: { highlights: { numSentences: 3 } },
        }),
      })
      if (!response.ok) throw new Error('Exa search returned HTTP ' + response.status)
      const { results: raw = [] } = await response.json() as { results?: ExaResult[] }
      const results = raw.slice(start, count).map(row => normalizeResult({
        url: row.url, title: row.title, snippet: row.highlights?.join(' ') || row.text,
        publishedAt: row.publishedDate, thumbnailUrl: row.image, creatorName: row.author,
      }, input.text)).filter(row => row !== null)
      return { results, hasMore: count < maximum && raw.length >= count }
    },
  }
}
