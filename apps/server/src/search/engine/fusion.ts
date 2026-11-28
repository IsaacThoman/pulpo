import { canonicalUrl, groupDuplicateResults, titleTokens } from './canonical.js'
import type { EngineCategory, EngineResult, EngineResults, ProviderResultList } from './types.js'

export interface RankedResult extends EngineResult {
  canonicalUrl: string
  sources: string[]
  score: number
}

export interface FusedResults extends Omit<EngineResults, 'results'> {
  results: RankedResult[]
}

export interface FusionOptions {
  k?: number
  /** Fractional score uplift for each additional independent index agreeing on an exact URL. */
  corroborationBonus?: number
  category?: EngineCategory
}

function titleQuality(result: EngineResult): number {
  const tokens = titleTokens(result.title)
  const url = URL.parse(result.url)
  if (result.title === url?.hostname || result.title === result.url) return 0
  return tokens.size * 10 + Math.min(result.title.length, 150) / 150
}

function snippetQuality(snippet: string): number {
  return snippet.trim().length - (/^(?:subscribe|sign in|access denied|enable javascript)\b/i.test(snippet) ? 250 : 0)
}

function mergeRows(rows: EngineResult[]): EngineResult {
  const first = rows[0]!
  const title = rows.reduce((best, next) => titleQuality(next) > titleQuality(best) ? next : best).title
  const snippet = rows.reduce((best, next) => snippetQuality(next.snippet) > snippetQuality(best) ? next.snippet : best, first.snippet)
  const image = rows.find(row => row.imageUrl && row.imageDimensions) ?? rows.find(row => row.imageUrl)
  const firstWith = <K extends keyof EngineResult>(key: K) => rows.find(row => row[key] !== undefined)?.[key]
  return {
    ...first, title, snippet, imageUrl: image?.imageUrl, imageDimensions: image?.imageDimensions,
    thumbnailUrl: firstWith('thumbnailUrl'), publishedAt: firstWith('publishedAt'),
    creatorName: firstWith('creatorName'), viewCount: firstWith('viewCount'), duration: firstWith('duration'),
    academic: firstWith('academic'), discussion: firstWith('discussion'), relatedCoverage: firstWith('relatedCoverage'),
  }
}

/** Combine ranked provider lists with one contribution per independent index per result. */
export function fuseSearchResults(lists: readonly ProviderResultList[], options: FusionOptions = {}): FusedResults {
  const k = options.k !== undefined && Number.isFinite(options.k) && options.k >= 0 ? options.k : 60
  const bonus = options.corroborationBonus !== undefined && Number.isFinite(options.corroborationBonus)
    ? Math.max(0, options.corroborationBonus) : 0.12
  const images = options.category === 'images'
  const rows = lists.flatMap(list => list.results.map((result, i) => ({
    result, provider: list.provider, index: list.index ?? list.provider,
    contribution: (Number.isFinite(list.weight) && list.weight! >= 0 ? list.weight! : 1) / (k + i + 1),
  })))
  const results = groupDuplicateResults(rows, images).map(({ entries, canonical }): RankedResult => {
    const indexes = new Map<string, number>()
    const exact = new Map<string, Set<string>>()
    for (const row of entries) {
      indexes.set(row.index, Math.max(indexes.get(row.index) ?? 0, row.contribution))
      const url = canonicalUrl(images ? row.result.imageUrl ?? row.result.url : row.result.url)!
      const corroborators = exact.get(url) ?? new Set<string>()
      corroborators.add(row.index)
      exact.set(url, corroborators)
    }
    const corroboration = Math.max(...[...exact.values()].map(providers => providers.size)) - 1
    const score = [...indexes.values()].reduce((total, contribution) => total + contribution, 0) * (1 + bonus * corroboration)
    // Use the strongest hit's original URL. A dedup key need not be a working destination.
    const sorted = entries.toSorted((a, b) => b.contribution - a.contribution)
    return { ...mergeRows(sorted.map(row => row.result)), canonicalUrl: canonical, sources: [...new Set(entries.map(row => row.provider))], score }
  }).sort((a, b) => b.score - a.score)

  const related = new Map<string, string>()
  for (const value of lists.flatMap(list => list.related ?? [])) {
    const cleaned = value.trim().replace(/\s+/g, ' ')
    const key = cleaned.normalize('NFKC').toLowerCase()
    if (key && !related.has(key)) related.set(key, cleaned)
  }
  const firstWith = <K extends keyof ProviderResultList>(key: K) => lists.find(list => list[key] !== undefined)?.[key]
  const podcastShows = lists.flatMap(list => list.podcastShows ?? [])
  const discussions = lists.flatMap(list => list.discussions ?? [])
  return {
    results, hasMore: lists.some(list => list.hasMore),
    related: related.size ? [...related.values()] : undefined,
    answer: firstWith('answer'), knowledge: firstWith('knowledge'), alteredQuery: firstWith('alteredQuery'),
    spellCorrection: firstWith('spellCorrection'),
    podcastShows: podcastShows.length ? groupDuplicateResults(podcastShows.map(result => ({ result }))).map(group => group.entries[0]!.result) : undefined,
    discussions: discussions.length ? groupDuplicateResults(discussions.map(result => ({ result }))).map(group => group.entries[0]!.result) : undefined,
  }
}
