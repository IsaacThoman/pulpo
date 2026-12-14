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
import { requestSignal, untilAborted, type EngineCategory, type EngineKnowledge, type EngineResult, type EngineResults, type ProviderInput, type ProviderResultList, type SearchAdapter, type SearchCache } from './types.js'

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

export interface EnrichmentPatch {
  knowledge?: EngineKnowledge
  devCard?: DevPackageCard
}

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
  /** Max milliseconds to wait for panel/devCard after primary search completes. */
  enricherWaitMs?: number
  /** Invoked if a slow panel or devCard resolves after the primary response returns. */
  onEnrichment?: (patch: EnrichmentPatch) => void
}

export interface OrchestratedSearchResponse extends FusedResults {
  plan: QueryPlan
  devCard?: DevPackageCard
  /** Adapters whose results were included, even if a filter eliminated every hit. */
  providers: string[]
  /** Adapters that errored or timed out. Losing a hedge does not count as a failure. */
  failedProviders: string[]
  /** Resolves with late-arriving knowledge/devCard enrichments that finished after the primary response. */
  pendingEnrichment?: Promise<EnrichmentPatch | undefined>
}

export interface SearchOrchestratorOptions {
  providers: readonly SearchAdapter[]
  cache?: SearchCache
  timeoutMs?: number
  hedgeDelayMs?: number
  /** Max milliseconds to wait for panel/devCard after primary search completes. */
  enricherWaitMs?: number
  /** Invoked when a slow panel or devCard resolves after the primary response returns. */
  onEnrichment?: (patch: EnrichmentPatch) => void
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

const NON_ENTITY_PREFIX = /^(?:how(?:\s+to)?|why|when|where|can|could|should|would|do|does|did|is|are|was|were|best|top|compare|vs\.?|versus|fix|error|install|download|buy|cheap|free|review|tutorial|guide|examples?|list\s+of|convert|calculate)\b/i
const NON_ENTITY_TERM = /\b(?:vs\.?|versus|error|tutorial|guide)\b/i
const NON_ENTITY_CHARS = /[?\d/:=<>@#%^*()[\]{}\\;+]/

function isLikelyEntityQuery(query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return false
  if (NON_ENTITY_CHARS.test(trimmed)) return false
  if (NON_ENTITY_PREFIX.test(trimmed) || NON_ENTITY_TERM.test(trimmed)) return false
  const words = trimmed.split(/\s+/)
  if (words.length > 3 && !words.every(word => /^\p{Lu}/u.test(word))) return false
  return true
}

interface TrackedTask<T> {
  promise: Promise<T | undefined>
  settled: boolean
  value: T | undefined
}

function track<T>(promise: Promise<T | undefined> | undefined): TrackedTask<T> | undefined {
  if (!promise) return undefined
  const state: TrackedTask<T> = {
    settled: false,
    value: undefined,
    promise: promise.then(
      value => { state.settled = true; state.value = value; return value },
      () => { state.settled = true; return undefined },
    ),
  }
  return state
}

/** Create the route-facing engine. Direct enrichers can be overridden or disabled independently. */
export function createSearchOrchestrator(options: SearchOrchestratorOptions) {
  const enrich = options.enrichers === false ? undefined : options.enrichers ?? {}
  const knowledge = enrich && (enrich.knowledge ?? createWikimediaResolver({ cache: options.cache }))
  const devCard = enrich && (enrich.devCard ?? createDevCardResolver({ cache: options.cache }))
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
    const entity = category === 'web' && page === 1 && plan.signals.entity
      && (plan.intent === 'entity' || (plan.intent === 'general' && isLikelyEntityQuery(plan.signals.entity)))
      ? plan.signals.entity : undefined
    const panel = knowledge && entity && request.lens !== 'pdfs' && !input.includeDomains.length && !plan.verbatim
      ? run('wikimedia', () => knowledge(entity, signal)) : undefined
    const target = plan.signals.package
    const card = devCard && category === 'web' && page === 1 && target && !plan.verbatim
      ? run('dev-card', () => devCard(target, signal)) : undefined
    const panelTask = track(panel)
    const cardTask = track(card)
    const [primary, papers, threads] = await Promise.all([main, directAcademic, directDiscussions])
    if (request.signal?.aborted) return empty

    const waitMs = request.enricherWaitMs ?? options.enricherWaitMs ?? (plan.intent === 'entity' || plan.signals.package ? 150 : 30)
    if (waitMs > 0) {
      const pending: Array<Promise<unknown>> = []
      if (panelTask && !panelTask.settled) pending.push(panelTask.promise)
      if (cardTask && !cardTask.settled) pending.push(cardTask.promise)
      if (pending.length) {
        const waitController = new AbortController()
        try {
          await Promise.race([
            Promise.all(pending),
            delay(waitMs, AbortSignal.any([signal, waitController.signal])),
          ])
        } finally {
          waitController.abort()
        }
      }
    }
    if (request.signal?.aborted) return empty

    const lists = [...primary, ...(papers ? [{ ...filter(papers), provider: 'academic' }] : []), ...(threads ?? []).map(list => ({ ...list, ...filter(list) }))]
    const fused = fuseSearchResults(lists, { ...options.fusion, category })
    const ranked = options.deferRanking ? fused.results : rerankSearchResults(fused.results, { plan, rules: domainRules, smallWebBoost: lens.smallWebBoost, boostDomains: lens.boostDomains })
    const clustered = category === 'news' && !options.deferRanking ? clusterNewsResults(ranked) : ranked
    let results = options.deferRanking ? clustered : clustered.slice(0, limit)
    if (category === 'news' && enrich && enrich.news !== false && !signal.aborted) {
      results = await enrichMissingNewsThumbnails(results, { ...enrich.news, cache: options.cache, signal })
    }
    const resolveKnowledge = (candidate: EngineKnowledge | undefined): EngineKnowledge | undefined => {
      if (!candidate) return undefined
      const richerPanel = !fused.knowledge ||
        Number(Boolean(candidate.thumbnailUrl)) + Number(Boolean(candidate.officialUrl)) + candidate.facts.length >
        Number(Boolean(fused.knowledge.thumbnailUrl)) + Number(Boolean(fused.knowledge.officialUrl)) + fused.knowledge.facts.length
      return richerPanel && allowed(candidate.url) && eligible({ ...candidate, snippet: candidate.summary })
        ? candidate : undefined
    }
    const resolveDevCard = (candidate: DevPackageCard | undefined): DevPackageCard | undefined =>
      candidate && (!candidate.repoUrl || allowed(candidate.repoUrl)) ? candidate : undefined

    const immediateKnowledge = panelTask?.settled ? resolveKnowledge(panelTask.value) : undefined
    const knowledgePanel = immediateKnowledge ?? fused.knowledge
    const resolvedCard = cardTask?.settled ? resolveDevCard(cardTask.value) : undefined

    const latePanel = panelTask && !panelTask.settled ? panelTask : undefined
    const lateCard = cardTask && !cardTask.settled ? cardTask : undefined
    const notifyEnrichment = request.onEnrichment ?? options.onEnrichment
    let pendingEnrichment: Promise<EnrichmentPatch | undefined> | undefined
    if (latePanel || lateCard) {
      pendingEnrichment = Promise.all([
        latePanel?.promise,
        lateCard?.promise,
      ]).then(([lateKnowledgeRaw, lateCardRaw]) => {
        if (request.signal?.aborted) return undefined
        const lateKnowledge = resolveKnowledge(lateKnowledgeRaw)
        const lateDevCard = resolveDevCard(lateCardRaw)
        if (!lateKnowledge && !lateDevCard) return undefined
        const patch: EnrichmentPatch = {
          ...(lateKnowledge ? { knowledge: lateKnowledge } : {}),
          ...(lateDevCard ? { devCard: lateDevCard } : {}),
        }
        try {
          notifyEnrichment?.(patch)
        } catch {
          // Caller callback errors must not cause unhandled rejections.
        }
        return patch
      })
    }

    const response: OrchestratedSearchResponse = {
      ...fused, plan, results, hasMore: Boolean(fused.hasMore || (!options.deferRanking && clustered.length > limit)),
      alteredQuery: plan.verbatim ? undefined : fused.alteredQuery, spellCorrection: plan.verbatim ? undefined : fused.spellCorrection,
      knowledge: knowledgePanel, devCard: resolvedCard,
      providers: lists.map(list => list.provider), failedProviders: [...failed].sort(),
    }
    if (pendingEnrichment) {
      Object.defineProperty(response, 'pendingEnrichment', {
        value: pendingEnrichment,
        enumerable: false,
        configurable: true,
      })
    }
    return response
  }
}
