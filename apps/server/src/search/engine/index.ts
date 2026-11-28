import { canonicalHost } from './canonical.js'
import { fuseSearchResults, type FusedResults, type FusionOptions } from './fusion.js'
import { compileLens, freshnessBounds, type LensSelection } from './lenses.js'
import { clusterNewsResults, enrichMissingNewsThumbnails, type NewsEnrichmentOptions } from './news-cluster.js'
import { matchesDomain, matchesQueryFilters, normalizeDomain, planQuery, type ParsedQuery, type QueryPlan } from './planner.js'
import { createAcademicSearch } from './providers/academic.js'
import { createDevCardResolver, type DevPackageCard } from './providers/dev-cards.js'
import { createDiscussionsSearch } from './providers/discussions.js'
import { createWikimediaResolver } from './providers/wikimedia.js'
import { rerankSearchResults, type DomainRules } from './rerank.js'
import { requestSignal, untilAborted, type EngineCategory, type EngineResult, type EngineResults, type ProviderInput, type ProviderResultList, type SearchAdapter, type SearchCache } from './types.js'

export * from './types.js'
export * from './planner.js'
export * from './canonical.js'
export * from './fusion.js'
export * from './rerank.js'
export * from './lenses.js'
export * from './news-cluster.js'
export * from './providers/brave.js'
export * from './providers/exa.js'
export * from './providers/wikimedia.js'
export * from './providers/dev-cards.js'
export * from './providers/academic.js'
export * from './providers/discussions.js'

export interface OrchestratedSearchRequest {
  query: string | ParsedQuery
  category?: EngineCategory
  lens?: LensSelection
  domainRules?: DomainRules
  mode?: 'single' | 'hedged' | 'blended'
  /** Adapter IDs in primary/fallback order. Omit to use configured order. */
  providers?: readonly string[]
  limit?: number
  /** One-based provider page. */
  page?: number
  region?: string
  lang?: string
  safeSearch?: boolean
  verbatim?: boolean
  signal?: AbortSignal
  freshness?: ProviderInput['freshness']
}

export interface OrchestratedSearchResponse extends FusedResults {
  plan: QueryPlan
  devCard?: DevPackageCard
  /** Adapters whose results were included, even if a filter eliminated every hit. */
  providers: string[]
  /** Adapters that errored or timed out. Losing a hedge does not count as a failure. */
  failedProviders: string[]
}

export interface SearchOrchestratorOptions {
  providers: readonly SearchAdapter[]
  cache?: SearchCache
  timeoutMs?: number
  hedgeDelayMs?: number
  fusion?: Omit<FusionOptions, 'category'>
  executeProviders?: (
    providers: SearchAdapter[], input: ProviderInput, signal: AbortSignal, filter: (result: EngineResults) => EngineResults,
  ) => Promise<ProviderResultList[]>
  /** Return the fused pool for a caller that ranks and slices it after caching. */
  deferRanking?: boolean
  clock?: () => number
  enrichers?: {
    academic?: ReturnType<typeof createAcademicSearch> | false
    discussions?: ReturnType<typeof createDiscussionsSearch> | false
    devCard?: ReturnType<typeof createDevCardResolver> | false
    knowledge?: ReturnType<typeof createWikimediaResolver> | false
    news?: Omit<NewsEnrichmentOptions, 'cache' | 'signal'> | false
  } | false
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(finish, ms)
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
  })
}

function hasPayload(list: ProviderResultList | undefined): list is ProviderResultList {
  return Boolean(list && (list.results.length || list.answer || list.knowledge || list.discussions?.length || list.podcastShows?.length))
}

async function dispatch(
  providers: SearchAdapter[], mode: NonNullable<OrchestratedSearchRequest['mode']>, hedgeDelay: number, signal: AbortSignal,
  search: (adapter: SearchAdapter, signal: AbortSignal) => Promise<ProviderResultList | undefined>,
): Promise<ProviderResultList[]> {
  if (!providers.length) return []
  if (mode !== 'hedged' || providers.length === 1) {
    const selected = mode === 'single' ? providers.slice(0, 1) : providers
    return (await Promise.all(selected.map(adapter => search(adapter, signal)))).filter(list => list !== undefined)
  }
  const [primary, fallback] = providers
  const controller = new AbortController()
  const raceSignal = AbortSignal.any([controller.signal, signal])
  const first = search(primary!, raceSignal)
  const second = Promise.race([first.then(hasPayload), delay(hedgeDelay, raceSignal).then(() => false)]).then(primaryWon =>
    primaryWon || raceSignal.aborted ? undefined : search(fallback!, raceSignal))
  try {
    const winner = await Promise.any([first, second].map(async task => {
      const list = await task
      if (hasPayload(list)) return list
      throw new Error('Empty search provider result')
    })).catch(() => undefined)
    if (winner) return [winner]
    return (await Promise.all([first, second])).filter(list => list !== undefined)
  } finally {
    controller.abort()
  }
}

const boundedInt = (value: number | undefined, fallback: number, max: number) =>
  Number.isFinite(value) ? Math.max(1, Math.min(max, Math.floor(value!))) : fallback

/** Create the route-facing engine. Direct enrichers can be overridden or disabled independently. */
export function createSearchOrchestrator(options: SearchOrchestratorOptions) {
  const enrich = options.enrichers === false ? undefined : options.enrichers ?? {}
  const knowledge = enrich && (enrich.knowledge ?? createWikimediaResolver({ cache: options.cache }))
  const devCard = enrich && (enrich.devCard ?? createDevCardResolver())
  const academic = enrich && (enrich.academic ?? createAcademicSearch())
  const discussions = enrich && (enrich.discussions ?? createDiscussionsSearch())
  const adapters = new Map(options.providers.map(adapter => [adapter.id, adapter]))

  return async (request: OrchestratedSearchRequest): Promise<OrchestratedSearchResponse> => {
    const query = typeof request.query === 'string' || request.verbatim === undefined
      ? request.query : { ...request.query, verbatim: request.verbatim }
    const plan = planQuery(query, { verbatim: request.verbatim })
    const now = (options.clock ?? Date.now)()
    const lens = compileLens(plan, request.lens, now, request.freshness)
    const category = request.category ?? 'web'
    const limit = boundedInt(request.limit, 20, 200)
    const page = boundedInt(request.page, 1, 1_000)
    const domainRules = request.domainRules ?? {}
    const empty = { plan, results: [], providers: [], failedProviders: [], hasMore: false }
    if (lens.matchesNothing || !lens.query.trim() || request.signal?.aborted) return empty

    const blocked = Object.entries(domainRules).flatMap(([domain, rule]) => {
      const host = normalizeDomain(domain)
      return host && (rule === 'block' || rule === 'hide') ? [host] : []
    })
    const input: ProviderInput = {
      query: lens.query, text: lens.text, category, limit, page, region: request.region || lens.region,
      lang: request.lang, safeSearch: request.safeSearch, includeDomains: lens.includeDomains,
      excludeDomains: [...new Set([...lens.excludeDomains, ...blocked])], freshness: lens.freshness, verbatim: plan.verbatim,
    }
    const signal = requestSignal(request.signal, options.timeoutMs ?? 3_500)
    const failed = new Set<string>()
    async function run<T>(id: string, call: () => Promise<T>, scope = signal): Promise<T | undefined> {
      if (scope.aborted) return
      try {
        return await untilAborted(call(), scope)
      } catch {
        if (!request.signal?.aborted && (!scope.aborted || signal.aborted)) failed.add(id)
      }
    }

    const filterDates = lens.freshness && freshnessBounds(lens.freshness, now)
    function eligible(result: EngineResult): boolean {
      const url = URL.parse(result.url)
      if (!url) return false
      const host = url.hostname.replace(/\.$/, '')
      if ((lens.includeDomains.length && !lens.includeDomains.some(domain => matchesDomain(host, domain)))
        || lens.excludeDomains.some(domain => matchesDomain(host, domain))) return false
      if (lens.filetype && !matchesQueryFilters({ kind: 'filter', field: 'filetype', value: lens.filetype, quoted: false }, result)) return false
      const published = result.publishedAt && Date.parse(result.publishedAt)
      if (filterDates && typeof published === 'number' && Number.isFinite(published)) {
        const day = new Date(published).toISOString().slice(0, 10)
        if ((filterDates.from && day < filterDates.from) || (filterDates.to && day > filterDates.to)) return false
      }
      return matchesQueryFilters(plan.ast, result)
    }
    const allowed = (url: string) => {
      const host = URL.parse(url)?.hostname
      return Boolean(host && !blocked.some(domain => matchesDomain(host.replace(/\.$/, ''), domain) || matchesDomain(canonicalHost(host), domain)))
    }
    function filter(payload: EngineResults): EngineResults {
      const keep = (result: EngineResult) => eligible(result) && allowed(result.url)
      const scoped = Boolean(lens.includeDomains.length || lens.excludeDomains.length || lens.filetype)
      return {
        ...payload, results: payload.results.filter(keep),
        discussions: payload.discussions?.filter(keep), podcastShows: payload.podcastShows?.filter(keep),
        answer: payload.answer?.url ? keep({ ...payload.answer, url: payload.answer.url }) ? payload.answer : undefined
          : scoped ? undefined : payload.answer,
        knowledge: payload.knowledge && allowed(payload.knowledge.url) && (!scoped || eligible({
          ...payload.knowledge, snippet: payload.knowledge.summary,
        })) ? payload.knowledge : undefined,
      }
    }
    const selected = [...new Set(request.providers ?? adapters.keys())].flatMap(id => {
      const adapter = adapters.get(id)
      return adapter && (!plan.verbatim || adapter.supportsVerbatim !== false)
        && (!adapter.categories || adapter.categories.includes(category)) ? [adapter] : []
    })
    const main = options.executeProviders ? options.executeProviders(selected, input, signal, filter) : dispatch(selected, request.mode ?? 'blended', options.hedgeDelayMs ?? 160, signal, (adapter, signal) =>
      run(adapter.id, async () => {
        const first = filter(await adapter.search(input, signal))
        return { ...first, provider: adapter.id, index: adapter.index, weight: adapter.weight }
      }, signal))
    const directAcademic = academic && !plan.verbatim && category === 'academic' ? run('academic', () => academic(input, signal)) : undefined
    const directDiscussions = discussions && !plan.verbatim && category === 'discussions' ? run('discussions', () => discussions(input, signal)) : undefined
    const entity = category === 'web' && page === 1 && ['entity', 'general'].includes(plan.intent) && plan.signals.entity
    const panel = knowledge && entity && request.lens !== 'pdfs' && !input.includeDomains.length && !plan.verbatim
      ? run('wikimedia', () => knowledge(entity, signal)) : undefined
    const target = plan.signals.package
    const card = devCard && category === 'web' && page === 1 && target && !plan.verbatim
      ? run('dev-card', () => devCard(target, signal)) : undefined
    const [primary, papers, threads, entityPanel, packageCard] = await Promise.all([main, directAcademic, directDiscussions, panel, card])
    if (request.signal?.aborted) return empty

    const lists = [...primary, ...(papers ? [{ ...filter(papers), provider: 'academic' }] : []), ...(threads ?? []).map(list => ({ ...list, ...filter(list) }))]
    const fused = fuseSearchResults(lists, { ...options.fusion, category })
    const ranked = options.deferRanking ? fused.results : rerankSearchResults(fused.results, { plan, rules: domainRules, smallWebBoost: lens.smallWebBoost, boostDomains: lens.boostDomains })
    const clustered = category === 'news' && !options.deferRanking ? clusterNewsResults(ranked) : ranked
    let results = options.deferRanking ? clustered : clustered.slice(0, limit)
    if (category === 'news' && enrich && enrich.news !== false && !signal.aborted) {
      results = await enrichMissingNewsThumbnails(results, { ...enrich.news, cache: options.cache, signal })
    }
    const richerPanel = entityPanel && (!fused.knowledge ||
      Number(Boolean(entityPanel.thumbnailUrl)) + Number(Boolean(entityPanel.officialUrl)) + entityPanel.facts.length >
      Number(Boolean(fused.knowledge.thumbnailUrl)) + Number(Boolean(fused.knowledge.officialUrl)) + fused.knowledge.facts.length)
    const knowledgePanel = richerPanel && entityPanel && allowed(entityPanel.url)
      && eligible({ ...entityPanel, snippet: entityPanel.summary }) ? entityPanel : fused.knowledge
    return {
      ...fused, plan, results, hasMore: Boolean(fused.hasMore || (!options.deferRanking && clustered.length > limit)),
      alteredQuery: plan.verbatim ? undefined : fused.alteredQuery, spellCorrection: plan.verbatim ? undefined : fused.spellCorrection,
      knowledge: knowledgePanel, devCard: packageCard && (!packageCard.repoUrl || allowed(packageCard.repoUrl)) ? packageCard : undefined,
      providers: lists.map(list => list.provider), failedProviders: [...failed].sort(),
    }
  }
}
