import type { SearchCategory, SearchDate, SearchKnowledge, SearchResult, SearchResults } from '../../agent/search-results.js'
import type { SearchDateRange } from '@pulpo/contracts/search'

/** Search surfaces understood by the engine, including direct verticals. */
export type EngineCategory = SearchCategory | 'academic' | 'discussions'

/** Date bounds are inclusive and either side may be omitted. */
export type DateBounds = Partial<SearchDateRange>
export type SearchFreshness = SearchDate | DateBounds

/** A JSON-compatible cache; an ioredis client satisfies this interface directly. */
export interface SearchCache {
  get(key: string): Promise<string | null>
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>
}

/** Shared dependencies for HTTP adapters, including an injectable transport for tests. */
export interface AdapterOptions {
  fetch?: typeof fetch
  timeoutMs?: number
}

/** Combine a request deadline with caller cancellation. */
export function requestSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/** Read through an optional cache without making search availability depend on Redis. */
export async function cached<T>(cache: SearchCache | undefined, key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  if (cache) {
    try {
      const raw = await cache.get(key)
      if (raw !== null) return JSON.parse(raw) as T
    } catch {
      // Cache outages and old entries are treated as misses.
    }
  }
  const value = await load()
  if (cache && value !== undefined) await cache.set(key, JSON.stringify(value), 'EX', ttl).catch(() => {})
  return value
}

/** Knowledge panel additions available from direct entity adapters. */
export interface EngineKnowledge extends SearchKnowledge {
  description?: string
  subtitle?: string
  thumbnailUrl?: string
  officialUrl?: string
  relatedEntities?: Array<{ title: string; url: string }>
}

export interface AcademicPaperResult extends SearchResult {
  academic: {
    authors: string[]
    venue?: string
    year?: number
    citationCount?: number
    pdfUrl?: string
    doi?: string
    abstract?: string
    source: 'openalex' | 'arxiv' | 'pubmed'
    bibtex: string
  }
}

export interface DiscussionResult extends SearchResult {
  discussion: {
    community: string
    points?: number
    commentCount?: number
    source: 'hackernews' | 'stackexchange' | 'reddit' | 'brave'
  }
}

export interface NewsCoverage {
  title: string
  url: string
  source: string
  publishedAt?: string
  thumbnailUrl?: string
}

export interface EngineResult extends SearchResult {
  academic?: AcademicPaperResult['academic']
  discussion?: DiscussionResult['discussion']
  relatedCoverage?: NewsCoverage[]
}

export interface EngineResults extends Omit<SearchResults, 'results' | 'knowledge'> {
  results: EngineResult[]
  knowledge?: EngineKnowledge
  alteredQuery?: string
  spellCorrection?: string
  discussions?: DiscussionResult[]
}

/** A ranked list from one index. Adapters sharing an index should use the same index ID. */
export interface ProviderResultList extends EngineResults {
  provider: string
  index?: string
  weight?: number
}

export interface ProviderInput {
  /** Original provider expression, with its quoting and operator spelling preserved. */
  query: string
  /** Positive query text suitable for semantic search and direct verticals. */
  text: string
  category: EngineCategory
  limit: number
  /** One-based page number. */
  page: number
  region?: string
  lang?: string
  safeSearch?: boolean
  includeDomains: string[]
  excludeDomains: string[]
  freshness?: SearchFreshness
  verbatim: boolean
  timeoutMs?: number
}

export interface SearchAdapter {
  id: string
  index?: string
  weight?: number
  categories?: readonly EngineCategory[]
  /** Set false if the index cannot disable query rewriting. */
  supportsVerbatim?: boolean
  search(input: ProviderInput, signal?: AbortSignal): Promise<EngineResults>
}

/** Bound waiting on adapters or cache operations even when they cannot honor an AbortSignal. */
export function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    operation.then(
      value => { signal.removeEventListener('abort', cancel); resolve(value) },
      error => { signal.removeEventListener('abort', cancel); reject(error) },
    )
  })
}
