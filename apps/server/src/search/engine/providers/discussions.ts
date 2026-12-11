import { normalizeResult } from '../../../agent/search-results.js'
import { freshnessBounds } from '../lenses.js'
import { requestSignal, settledWithGrace, type AdapterOptions, type DiscussionResult, type ProviderInput, type ProviderResultList } from '../types.js'

interface HackerNews {
  objectID?: string; title?: string; story_text?: string; created_at?: string; points?: number; num_comments?: number; url?: string
}
interface StackExcerpt {
  title?: string; excerpt?: string; body?: string; question_id?: number
  creation_date?: number; answer_count?: number; question_score?: number; score?: number
}

/** Query Hacker News and Stack Overflow concurrently, preserving their independent ranks for fusion. */
export function createDiscussionsSearch(options: AdapterOptions & { graceMs?: number } = {}) {
  const fetcher = options.fetch ?? globalThis.fetch
  const graceMs = options.graceMs ?? 350
  return async (input: ProviderInput, signal?: AbortSignal): Promise<ProviderResultList[]> => {
    if (!input.text.trim()) return []
    const deadline = requestSignal(signal, options.timeoutMs ?? 1_500)
    const dates = input.freshness ? freshnessBounds(input.freshness) : undefined
    const from = dates?.from ? Date.parse(dates.from) / 1_000 : undefined
    const to = dates?.to ? Date.parse(dates.to + 'T23:59:59Z') / 1_000 : undefined
    async function json<T>(url: URL, sourceSignal: AbortSignal): Promise<T> {
      const response = await fetcher(url, { signal: sourceSignal, headers: { Accept: 'application/json' } })
      if (!response.ok) throw new Error('Discussion provider returned HTTP ' + response.status)
      return response.json() as Promise<T>
    }
    async function hn(sourceSignal: AbortSignal): Promise<ProviderResultList> {
      const url = new URL('https://hn.algolia.com/api/v1/search')
      url.search = new URLSearchParams({ query: input.text, tags: 'story', hitsPerPage: String(input.limit), page: String(input.page - 1) }).toString()
      const filters = [from !== undefined ? 'created_at_i>=' + from : '', to !== undefined ? 'created_at_i<=' + to : ''].filter(Boolean)
      if (filters.length) url.searchParams.set('numericFilters', filters.join(','))
      const data = await json<{ hits?: HackerNews[]; nbPages?: number }>(url, sourceSignal)
      const results = (data.hits ?? []).flatMap((row): DiscussionResult[] => {
        if (!row.objectID || !/^\d+$/.test(row.objectID)) return []
        const result = normalizeResult({
          url: 'https://news.ycombinator.com/item?id=' + row.objectID, title: row.title,
          snippet: row.story_text || row.url, publishedAt: row.created_at,
        }, input.text)
        return result ? [{ ...result, discussion: { community: 'Hacker News', points: row.points, commentCount: row.num_comments, source: 'hackernews' } }] : []
      })
      return { provider: 'hackernews', results, hasMore: input.page < (data.nbPages ?? input.page) }
    }
    async function stack(sourceSignal: AbortSignal): Promise<ProviderResultList> {
      const url = new URL('https://api.stackexchange.com/2.3/search/excerpts')
      url.search = new URLSearchParams({
        site: 'stackoverflow', q: input.text, sort: 'relevance', order: 'desc',
        pagesize: String(Math.min(input.limit, 100)), page: String(input.page),
      }).toString()
      if (from !== undefined) url.searchParams.set('fromdate', String(from))
      if (to !== undefined) url.searchParams.set('todate', String(to))
      const data = await json<{ items?: StackExcerpt[]; has_more?: boolean }>(url, sourceSignal)
      const results = (data.items ?? []).flatMap((row): DiscussionResult[] => {
        if (!Number.isSafeInteger(row.question_id) || row.question_id! <= 0) return []
        const date = new Date((row.creation_date ?? NaN) * 1_000)
        const result = normalizeResult({
          url: 'https://stackoverflow.com/questions/' + row.question_id, title: row.title,
          snippet: row.excerpt ?? row.body, publishedAt: Number.isFinite(date.getTime()) ? date.toISOString() : undefined,
        }, input.text)
        return result ? [{ ...result, discussion: { community: 'Stack Overflow', points: row.question_score ?? row.score, commentCount: row.answer_count, source: 'stackexchange' } }] : []
      })
      return { provider: 'stackexchange', results, hasMore: data.has_more }
    }
    const settled = await settledWithGrace([hn, stack], deadline, graceMs, list => list.results.length > 0)
    const lists = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (!lists.length) throw new AggregateError(settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []), 'Discussion indexes unavailable')
    return lists
  }
}
