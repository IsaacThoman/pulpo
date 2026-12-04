import { normalizeResult, resultText, resultUrl } from '../../../agent/search-results.js'
import { matchesDomain } from '../planner.js'
import { requestSignal, type AdapterOptions, type DiscussionResult, type EngineKnowledge, type ProviderInput, type SearchAdapter } from '../types.js'

interface BraveRow {
  url?: string; title?: string; description?: string; age?: string; page_age?: string; page_fetched?: string
  thumbnail?: { src?: string; original?: string; width?: number; height?: number }
  properties?: { url?: string; width?: number; height?: number }
  video?: { duration?: string; creator?: string; publisher?: string; views?: number }
  data?: { forum_name?: string; num_answers?: number; score?: number }
}
interface BravePayload {
  results?: BraveRow[]
  web?: { results?: BraveRow[] }
  discussions?: { results?: BraveRow[] }
  query?: { altered?: string; more_results_available?: boolean }
  faq?: { results?: Array<{ question?: string }> }
  related?: { results?: Array<string | { query?: string; title?: string }> }
  infobox?: { results?: BraveInfobox | BraveInfobox[] }
}

type BraveInfobox = BraveRow & { long_desc?: string; attributes?: Array<[string, string]> }

const categories = ['web', 'news', 'images', 'videos'] as const
const relative = { day: 'pd', week: 'pw', month: 'pm', year: 'py' }

function scopedQuery(input: ProviderInput): string {
  const sites = input.includeDomains.map(domain => 'site:' + domain)
  const include = sites.length > 1 ? '(' + sites.join(' OR ') + ')' : sites[0]
  const base = input.query.trim() ? '(' + input.query + ')' : ''
  const fits = (query: string) => query.length <= 600 && query.trim().split(/\s+/).length <= 75
  let query = base
  // Leave oversized scopes to the engine's local filter instead of sending an incomplete allowlist.
  if (include) {
    const candidate = [base, include].filter(Boolean).join(' ')
    if (fits(candidate)) query = candidate
  }
  for (const domain of input.excludeDomains) {
    const candidate = [query, '-site:' + domain].filter(Boolean).join(' ')
    if (fits(candidate)) query = candidate
  }
  return query === base ? input.query : query
}

function knowledge(value: BravePayload['infobox']): EngineKnowledge | undefined {
  const results = value?.results
  const row = Array.isArray(results) ? results[0] : results
  if (!row) return
  const url = resultUrl(row.url)
  const title = resultText(row.title, 200)
  if (!url || !title) return
  const facts = (row.attributes ?? []).flatMap(pair => {
    if (!Array.isArray(pair)) return []
    const label = resultText(pair[0], 100)
    const value = resultText(pair[1], 300)
    return label && value ? [{ label, value }] : []
  })
  return { url, title, summary: resultText(row.long_desc ?? row.description, 650), facts, thumbnailUrl: resultUrl(row.thumbnail?.src, true) }
}

function rowResult(row: BraveRow, query: string, anchor: number) {
  const relativeAge = /^(\d+)\s+(minute|hour|day|week)s?\s+ago$/i.exec(row.age ?? '')
  const units = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 }
  const elapsed = relativeAge ? Number(relativeAge[1]) * units[relativeAge[2]!.toLowerCase() as keyof typeof units] : NaN
  const relativeDate = Number.isFinite(new Date(anchor - elapsed).getTime()) ? new Date(anchor - elapsed).toISOString() : undefined
  const result = normalizeResult({
    url: row.url, title: row.title, snippet: row.description, publishedAt: row.page_age ?? relativeDate ?? row.age,
    thumbnailUrl: row.thumbnail?.src, imageUrl: row.properties?.url ?? row.thumbnail?.original,
    imageWidth: row.properties?.width ?? row.thumbnail?.width, imageHeight: row.properties?.height ?? row.thumbnail?.height,
    duration: row.video?.duration, creatorName: row.video?.creator ?? row.video?.publisher, viewCount: row.video?.views,
  }, query)
  const thumbnailUrl = resultUrl(row.thumbnail?.src, true)
  return result && thumbnailUrl ? { ...result, thumbnailUrl } : result
}

/** Create a Brave adapter with native verticals, spellcheck controls, and search operators. */
export function createBraveAdapter(options: AdapterOptions & { apiKey: string; clock?: () => number }): SearchAdapter {
  const fetcher = options.fetch ?? globalThis.fetch
  const clock = options.clock ?? Date.now
  return {
    id: 'brave', categories,
    async search(input, signal) {
      if (!categories.some(category => input.category === category)) return { results: [] }
      const url = new URL('https://api.search.brave.com/res/v1/' + input.category + '/search')
      const images = input.category === 'images'
      const maximum = input.category === 'web' ? 20 : images ? 200 : 50
      const perPage = Math.min(input.limit, maximum)
      // Web counts top out at 20. Read adjacent upstream pages when the requested
      // window is larger, retaining Brave's result order across both calls.
      const start = (input.page - 1) * input.limit
      const upstreamPage = Math.floor(start / perPage)
      const skip = start % perPage
      const count = images ? Math.min(input.page * input.limit, maximum) : perPage
      url.search = new URLSearchParams({ q: scopedQuery(input), count: String(count), spellcheck: String(!input.verbatim), text_decorations: 'false' }).toString()
      if (input.region) url.searchParams.set('country', input.region.toUpperCase())
      if (input.lang) url.searchParams.set('search_lang', input.lang)
      if (input.safeSearch !== undefined) url.searchParams.set('safesearch', input.safeSearch ? 'strict' : 'off')
      const date = input.freshness
      if (date && !images) {
        const today = new Date(clock()).toISOString().slice(0, 10)
        url.searchParams.set('freshness', typeof date === 'string' ? relative[date] : (date.from ?? '0001-01-01') + 'to' + (date.to ?? today))
      }
      const deadline = requestSignal(signal, options.timeoutMs ?? 3_000)
      async function load(offset: number): Promise<BravePayload> {
        const pageUrl = new URL(url)
        if (!images) pageUrl.searchParams.set('offset', String(offset))
        const response = await fetcher(pageUrl, { signal: deadline, redirect: 'error', headers: { 'X-Subscription-Token': options.apiKey, Accept: 'application/json' } })
        if (!response.ok) throw new Error('Brave search returned HTTP ' + response.status)
        return response.json() as Promise<BravePayload>
      }
      const pageCount = images ? 1 : Math.max(0, Math.min(Math.ceil((skip + input.limit) / count), 10 - upstreamPage))
      if (!pageCount || (images && start >= maximum)) return { results: [], hasMore: false }
      const pages = await Promise.all(Array.from({ length: pageCount }, (_, i) => load(upstreamPage + i)))
      const first = pages[0]!
      const last = pages.at(-1)!
      const rows = pages.flatMap(page => page.web?.results ?? page.results ?? [])
      const anchor = clock()
      const results = rows.slice(images ? start : skip, (images ? start : skip) + input.limit)
        .map(row => rowResult(row, input.text, anchor)).filter(row => row !== null).filter(row => !images || row.imageUrl)
      const related = pages.flatMap(page => page.related?.results ?? page.faq?.results?.flatMap(row => row.question ?? []) ?? [])
        .map(item => resultText(typeof item === 'string' ? item : item.query ?? item.title, 200)).filter(Boolean)
      const discussions = pages.flatMap(page => page.discussions?.results ?? []).flatMap((row): DiscussionResult[] => {
        const result = rowResult(row, input.text, anchor)
        if (!result) return []
        const host = new URL(result.url).hostname
        return [{ ...result, discussion: {
          community: resultText(row.data?.forum_name, 120) || host, points: row.data?.score, commentCount: row.data?.num_answers,
          source: matchesDomain(host, 'reddit.com') ? 'reddit' : 'brave',
        } }]
      })
      const altered = input.verbatim ? undefined : resultText(first.query?.altered, 500) || undefined
      return {
        results, related, discussions, knowledge: knowledge(first.infobox), alteredQuery: altered, spellCorrection: altered,
        hasMore: images ? start + input.limit < maximum && rows.length >= count
          : upstreamPage + pageCount < 10 && (last.query?.more_results_available ?? (last.web?.results ?? last.results ?? []).length >= count),
      }
    },
  }
}
