import { Readable } from 'node:stream'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { SearchRequestOutcome, WebToolProvider } from '@pulpo/contracts'
import {
  builtInSearchLenses, defaultSearchAccountPreferences, searchCategories, searchDateRange, searchModes,
  searchProviders, type SearchCategory, type SearchDegraded, type SearchProvider,
} from '@pulpo/contracts/search'
import { releaseMeteredBudget, reserveMeteredBudget, settleMeteredBudget } from '../accounting/service.js'
import { FIRECRAWL_DEFAULT_API_BASE } from '../agent/firecrawl.js'
import { KAGI_IMAGE_RESULT_LIMIT, KAGI_MAX_SEARCH_PAGE, KAGI_RESULT_LIMIT } from '../agent/kagi.js'
import { basicSearchCategories, searchCategories as legacyCategories, type ProviderSearchInput } from '../agent/search-results.js'
import { availableWebSearchProviders, billedPrice, createWebProviderClients } from '../agent/web-tools.js'
import { requireUser } from '../auth/service.js'
import { getConfig } from '../config.js'
import { decryptSecret } from '../lib/crypto.js'
import { AppError } from '../lib/errors.js'
import { redis } from '../redis.js'
import { savedSearchPreferences } from '../settings/search-preferences.js'
import type { StoredWebToolsSettings } from '../settings/application-settings.js'
import { registerSearchAccountRoute } from './account.js'
import { readSearchPreferenceValues, registerSearchBootstrapRoute } from './bootstrap.js'
import { createSearchCache, providerCacheKey, searchCacheKey, searchCachePolicies, untilAborted, type CachePolicy } from './cache.js'
import { lookupCityTime, registerSearchClockRoute } from './clock.js'
import { registerSearchCollectionsRoutes } from './collections.js'
import { defineWordSchema, lookupDefinition } from './dictionary.js'
import {
  clusterNewsResults, compileLens, createBraveAdapter, createDomainRuleLookup, createExaAdapter, createSearchOrchestrator,
  enrichMissingNewsThumbnails, freshnessBounds, fuseSearchResults, planQuery, rerankSearchResults,
  type EngineResults, type EnrichmentPatch, type OrchestratedSearchResponse, type ProviderInput, type ProviderResultList, type SearchAdapter,
} from './engine/index.js'
import { registerSearchCurrencyRoute } from './currency.js'
import { fetchSearchFavicon } from './favicon.js'
import { placesCapability, placeSearchInput, searchFirecrawlPlaces, searchPlaces, type PlaceSearchResponse } from './places.js'
import { groundedQuickAnswerInput, materializeQuickAnswerInput, quickAnswerInput, quickAnswerParams } from './quick-answer-policy.js'
import { cancelQuickAnswer, materializeQuickAnswer, quickAnswerCapability, startQuickAnswer, streamGroundedQuickAnswer, streamQuickAnswer } from './quick-answer.js'
import { ReusableImagesProviderError, ReusableImagesRateLimitError, reusableImagesInput, searchReusableImages } from './reusable-images.js'
import { createProviderHealth, type ProviderHealth } from './provider-health.js'
import { filterSearchHosts, searchHostFilters, searchScopes } from './scope.js'
import { readSearchSettings } from './settings.js'
import { fetchSearchSuggestions, searchCache, suggestQuerySchema } from './suggest.js'
import { streamPageSummary, summarizePageInput } from './summarize.js'
import { isTimeoutError, recordSearchRequest, SearchTimer } from './timing.js'
import { registerSearchWeatherRoute } from './weather/routes.js'

const providerCapabilities: Record<SearchProvider, { categories: readonly SearchCategory[]; maxPage: number; expandedImages?: true }> = {
  kagi: { categories: legacyCategories, maxPage: KAGI_MAX_SEARCH_PAGE, expandedImages: true },
  firecrawl: { categories: basicSearchCategories, maxPage: 1 },
  brave: { categories: ['web', 'news', 'images', 'videos'], maxPage: 10 },
  exa: { categories: ['web', 'news'], maxPage: 10 },
}
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
const dates = ['day', 'week', 'month', 'year'] as const
const customDateRanges: readonly SearchCategory[] = ['web', 'news']
const dateRangeSchema = z.strictObject({ from: z.string().length(10), to: z.string().length(10) })
  .refine(range => Boolean(searchDateRange(range.from, range.to)), 'Choose valid dates with the start on or before the end.')
const searchInputSchema = z.object({
  query: z.string().trim().min(1).max(500),
  providers: z.array(z.enum(searchProviders)).min(1).max(searchProviders.length)
    .refine((providers) => new Set(providers).size === providers.length, 'Choose different primary and fallback providers')
    .optional(),
  limit: z.number().int().min(1).max(KAGI_RESULT_LIMIT).optional(),
  expandedImages: z.literal(true).optional(),
  page: z.number().int().min(1).max(KAGI_MAX_SEARCH_PAGE).default(1),
  category: z.enum(searchCategories).default('web'),
  scope: z.enum(searchScopes).optional(),
  mode: z.enum(searchModes).optional(),
  lens: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  lang: z.string().regex(/^[a-z]{2}$/i).toLowerCase().optional(),
  verbatim: z.boolean().optional(),
  region: z.string().regex(/^[a-z]{2}$/i, 'Choose a two-letter country code').toUpperCase()
    .refine(code => /^[A-Z]{2}$/.test(code) && code !== 'ZZ' && regionNames.of(code) !== undefined, 'Choose a recognized country code').optional(),
  safeSearch: z.boolean().optional(),
  date: z.enum(dates).optional(),
  dateRange: dateRangeSchema.optional(),
}).strict().refine(input => !input.scope || input.category === 'web', {
  path: ['scope'], message: 'Search focus applies to web results',
}).refine(input => !input.date || !input.dateRange, {
  path: ['dateRange'], message: 'Choose a preset or a custom date range.',
}).refine(input => !input.dateRange || customDateRanges.includes(input.category), {
  path: ['dateRange'], message: 'Custom dates are available for Web and News.',
}).refine(input => !input.expandedImages || input.category === 'images', {
  path: ['expandedImages'], message: 'An expanded gallery requires an image search.',
})

function hasResults(result: EngineResults & { devCard?: unknown }) {
  return Boolean(result.results.length || result.answer || result.knowledge || result.podcastShows?.length || result.discussions?.length || result.devCard)
}

const isFilter = (value: unknown): value is string => typeof value === 'string'

/** Which options shaped a search, recorded in place of the query text. */
function queryFilters(input: z.infer<typeof searchInputSchema>, sites: boolean): string[] {
  return [
    input.scope && 'scope', input.lens && 'lens', input.lang && 'language', input.mode && 'mode', input.verbatim && 'verbatim', sites && 'sites', input.region && 'region', input.date && 'date', input.dateRange && 'date_range',
    input.safeSearch === false && 'safe_search_off', input.providers && 'providers', input.expandedImages && 'expanded_images',
  ].filter(isFilter)
}

/**
 * How long one provider call may take. With a fallback left, give up near the
 * provider's usual slow tail (prod p90: Kagi 2.1 s, Firecrawl 5.7 s) so the next
 * one still has time; the last provider gets longer, since nothing else can answer.
 * Publisher metadata scrapes each article, so it gets more in both cases.
 */
function providerDeadlineMs(provider: SearchProvider, last: boolean, publisherMetadata: boolean): number {
  if (publisherMetadata) return last ? 15_000 : 10_000
  return last ? 12_000 : { kagi: 4_500, firecrawl: 7_000, brave: 3_500, exa: 4_500 }[provider]
}

function availableSearchProviders(settings: StoredWebToolsSettings): SearchProvider[] {
  if (!settings.searchEnabled) return []
  const { SEARCH_BRAVE_API_KEY, SEARCH_EXA_API_KEY } = getConfig()
  return [
    ...availableWebSearchProviders(settings),
    ...(SEARCH_BRAVE_API_KEY ? ['brave' as const] : []),
    ...(SEARCH_EXA_API_KEY ? ['exa' as const] : []),
  ]
}

function defaultNewsOrder(providers: SearchProvider[]): SearchProvider[] {
  const preferred: SearchProvider = providers.includes('brave') ? 'brave' : 'firecrawl'
  return providers.includes(preferred) ? [preferred, ...providers.filter(provider => provider !== preferred)] : providers
}

function providerPrice(provider: SearchProvider, settings: StoredWebToolsSettings) {
  // Brave bills per upstream page. Exa Auto includes the first 10 hits in its base price.
  if (provider === 'brave') return 5_000
  if (provider === 'exa') return 7_000
  return billedPrice(provider, 'search', settings)
}

function firecrawlNewsPrice(settings: StoredWebToolsSettings) {
  if (settings.firecrawl.baseUrl.replace(/\/+$/, '') === FIRECRAWL_DEFAULT_API_BASE && settings.encryptedFirecrawlApiKey) {
    return getConfig().SEARCH_FIRECRAWL_NEWS_PRICE_MICROS
  }
}

async function configuredPlaces(settings?: StoredWebToolsSettings) {
  const { SEARCH_FIRECRAWL_PLACES_PRICE_MICROS: priceMicros, SEARCH_BRAVE_PLACES_API_KEY: braveApiKey } = getConfig()
  if (priceMicros !== undefined) {
    const webTools = settings ?? await readSearchSettings()
    if (webTools.firecrawl.baseUrl.replace(/\/+$/, '') === FIRECRAWL_DEFAULT_API_BASE && webTools.encryptedFirecrawlApiKey) {
      return { provider: 'firecrawl' as const, priceMicros, encryptedApiKey: webTools.encryptedFirecrawlApiKey }
    }
    return
  }
  if (braveApiKey) return { ...placesCapability, apiKey: braveApiKey }
}

function searchOrigin() {
  const origin = getConfig().SEARCH_PUBLIC_URL
  if (!origin) throw new AppError(404, 'search_disabled', 'Pulpo Search is unavailable')
  return origin
}

function searchUser(request: FastifyRequest, reply: FastifyReply) {
  reply.header('cache-control', 'no-store')
  searchOrigin()
  return requireUser(request)
}

async function readSearchConfig(userId: string) {
  const [settings, quickAnswer] = await Promise.all([readSearchSettings(), quickAnswerCapability(userId)])
  const defaultOrder = availableSearchProviders(settings)
  const places = await configuredPlaces(settings)
  const newsPriceMicros = defaultOrder.includes('firecrawl') ? firecrawlNewsPrice(settings) : undefined
  return {
    defaultOrder,
    newsDefaultOrder: defaultNewsOrder(defaultOrder),
    currency: true,
    suggest: true,
    clock: true,
    dictionary: true,
    summarize: true,
    collections: true,
    academic: true,
    discussions: true,
    blended: defaultOrder.filter(id => providerCapabilities[id].categories.includes('web')).length > 1,
    brave: defaultOrder.includes('brave'),
    exa: defaultOrder.includes('exa'),
    weather: true,
    ...(places ? { places: { provider: places.provider, priceMicros: places.priceMicros } } : {}),
    ...(quickAnswer ? { quickAnswer } : {}),
    ...(getConfig().SEARCH_OPENVERSE_ENABLED ? { reusableImages: true } : {}),
    providers: defaultOrder.map((id) => ({
      id, ...providerCapabilities[id], dates, customDateRanges, region: true, priceMicros: providerPrice(id, settings),
      ...(id === 'firecrawl' && newsPriceMicros ? { newsPriceMicros } : {}),
    })),
  }
}

type SerpResponse = EngineResults & Pick<Partial<OrchestratedSearchResponse>, 'devCard'> & {
  provider: string
  providers?: string[]
  blended?: boolean
  degraded?: SearchDegraded
}
type RequestOutcome = { outcome: SearchRequestOutcome; provider?: string; resultCount?: number }
type QueryInput = z.infer<typeof searchInputSchema>
const isDirectVertical = (category: SearchCategory) => category === 'academic' || category === 'discussions'

function selectProviders(
  input: QueryInput, available: SearchProvider[], preferences: ReturnType<typeof savedSearchPreferences>,
) {
  const requested = input.providers?.filter(provider => available.includes(provider))
  if (requested?.length) return requested
  if (isDirectVertical(input.category)) return []
  const choice = input.category === 'web' ? undefined : preferences?.categoryProviders[input.category]
  const { defaultProvider, fallbackProvider } = choice ?? preferences ?? defaultSearchAccountPreferences
  const order = input.category === 'news' && !choice && !defaultProvider && !fallbackProvider ? defaultNewsOrder(available) : available
  const primary = available.find(provider => provider === defaultProvider) ?? order[0]
  if (!primary) return []
  if (fallbackProvider === 'none') return [primary]
  const fallback = available.find(provider => provider === fallbackProvider && provider !== primary)
  const others = order.filter(provider => provider !== primary && provider !== fallback)
  return [primary, ...(fallback ? [fallback] : []), ...others]
}

function disconnectSignal(reply: FastifyReply) {
  const controller = new AbortController()
  const onClose = () => { if (!reply.raw.writableFinished) controller.abort() }
  reply.raw.on('close', onClose)
  if (reply.raw.destroyed) onClose()
  return { signal: controller.signal, dispose: () => reply.raw.off('close', onClose) }
}

async function releaseSearchBudget(request: FastifyRequest, timer: SearchTimer, provider: string, reservationId: string) {
  await timer.time('releaseMs', () => releaseMeteredBudget(reservationId)).catch(() => {
    request.log.warn({ provider, reservationId }, 'Search reservation cleanup failed')
  })
}

function settleSearchBudgetAsync(
  request: FastifyRequest,
  payload: {
    reservationId: string
    costMicros: number
    type: 'web_search'
    metadata: { provider: string; category: SearchCategory | 'places'; resultCount: number }
  },
) {
  // Initiate settlement synchronously so billing starts immediately, without blocking the response.
  void settleMeteredBudget(payload).catch(firstError => {
    request.log.warn({ err: firstError, provider: payload.metadata.provider, reservationId: payload.reservationId }, 'Search billing settlement failed; retrying once')
    return new Promise<void>(resolve => setTimeout(resolve, 250))
      .then(() => settleMeteredBudget(payload))
      .catch(retryError => {
        request.log.error({ err: retryError, provider: payload.metadata.provider, reservationId: payload.reservationId }, 'Search billing settlement failed after retry')
      })
  })
}

type ProviderCache = ReturnType<typeof createSearchCache<ProviderResultList>>

async function readProviderCache(
  cache: ProviderCache,
  key: string,
  policy: CachePolicy,
  signal: AbortSignal,
): Promise<ProviderResultList | undefined> {
  const mem = cache.peek(key, policy.freshTtlSeconds * 1000)
  if (mem) return mem
  if (redis.status !== 'ready') return undefined
  try {
    const raw = await untilAborted(AbortSignal.any([signal, AbortSignal.timeout(40)]), () => redis.get(key))
    if (!raw) return undefined
    const entry = JSON.parse(raw) as { fetchedAt: number; data: ProviderResultList } | null
    if (entry && Number.isFinite(entry.fetchedAt) && Date.now() - entry.fetchedAt < policy.freshTtlSeconds * 1000
      && typeof entry.data?.provider === 'string' && Array.isArray(entry.data.results) && hasResults(entry.data)) {
      return entry.data
    }
  } catch {
    // Redis is optional.
  }
  return undefined
}

type SerpAttempt =
  | { status: 'results'; data: ProviderResultList; costMicros: number; reservationId?: string }
  | { status: 'empty'; data: ProviderResultList }
  | { status: 'failed'; provider: SearchProvider }
  | { status: 'budget'; error: AppError }

const exaResultLimit = 25
const hedgeMs: Record<SearchProvider, number> = { brave: 300, kagi: 350, exa: 350, firecrawl: 450 }

function upstreamCategory(category: SearchCategory) {
  return category === 'academic' || category === 'discussions' ? 'web' : category
}

function providerAdapters(settings: StoredWebToolsSettings, providers: SearchProvider[]): SearchAdapter[] {
  const { SEARCH_BRAVE_API_KEY, SEARCH_EXA_API_KEY, ENCRYPTION_KEY } = getConfig()
  const clients = createWebProviderClients(settings, ENCRYPTION_KEY)
  return providers.map(id => {
    const adapter: SearchAdapter = id === 'brave' ? createBraveAdapter({ apiKey: SEARCH_BRAVE_API_KEY! })
      : id === 'exa' ? createExaAdapter({ apiKey: SEARCH_EXA_API_KEY!, maxResults: exaResultLimit })
      : {
          id,
          async search(upstream: ProviderInput, signal?: AbortSignal) {
            const category = upstreamCategory(upstream.category)
            const publisherPrice = id === 'firecrawl' && category === 'news' && firecrawlNewsPrice(settings)
            const freshness = upstream.freshness
            const dateRange = freshness && typeof freshness !== 'string' ? freshnessBounds(freshness) : undefined
            const input: ProviderSearchInput = {
              query: searchHostFilters(upstream.query, undefined).query, category, limit: upstream.limit, page: upstream.page,
              region: upstream.region, safeSearch: upstream.safeSearch, timeoutMs: upstream.timeoutMs,
              includeDomains: upstream.includeDomains, excludeDomains: upstream.excludeDomains,
              timeRelative: typeof freshness === 'string' ? freshness : undefined,
              dateRange: dateRange ? { from: dateRange.from ?? '0001-01-01', to: dateRange.to ?? new Date().toISOString().slice(0, 10) } : undefined,
              ...(publisherPrice ? { includePublisherMetadata: true } : {}),
            }
            return clients[id as WebToolProvider]!.searchResults(input, signal)
          },
        }
    return {
      ...adapter,
      async search(input, signal) {
        const category = upstreamCategory(input.category)
        const data = await adapter.search({ ...input, category }, signal)
        if (input.category !== 'discussions' || !data.discussions?.length) return data
        return { ...data, results: [...data.discussions, ...data.results] }
      },
    }
  })
}

function searchCost(provider: SearchProvider, input: ProviderInput, settings: StoredWebToolsSettings) {
  const price = providerPrice(provider, settings)
  if (provider === 'firecrawl' && input.category === 'news') return firecrawlNewsPrice(settings) ?? price
  if (provider === 'brave') {
    const size = input.category === 'web' ? 20 : input.category === 'images' ? 200 : 50
    const perPage = Math.min(input.limit, size)
    const start = (input.page - 1) * input.limit
    const page = Math.floor(start / perPage)
    return price * (input.category === 'images' ? Number(start < size)
      : Math.max(0, Math.min(Math.ceil((start % perPage + input.limit) / perPage), 10 - page)))
  }
  if (provider === 'exa') {
    const count = Math.min(input.page * input.limit, exaResultLimit)
    return (input.page - 1) * input.limit >= count ? 0 : price + Math.max(0, count - 10) * 1_000
  }
  return price
}

async function executeProviders({
  request, timer, settings, input, adapters, providerHealth, providerCache, userId, signal, refresh, mode, filter, expandedImages, onPartial, blendedGraceMs,
}: {
  request: FastifyRequest
  timer: SearchTimer
  settings: StoredWebToolsSettings
  input: ProviderInput
  adapters: SearchAdapter[]
  providerHealth: ProviderHealth
  providerCache?: ProviderCache
  userId: string
  signal: AbortSignal
  refresh: boolean
  mode: 'auto' | 'single' | 'blended'
  filter: (result: EngineResults) => EngineResults
  expandedImages?: true
  onPartial?: (lists: ProviderResultList[]) => void
  blendedGraceMs?: number
}) {
  const skipped: SearchProvider[] = []
  const candidates = adapters.filter((adapter, index) => {
    if (index === adapters.length - 1 || !providerHealth.unhealthy(adapter.id, input.category)) return true
    timer.attempt(adapter.id)('skipped_unhealthy')
    skipped.push(adapter.id as SearchProvider)
    return false
  })
  const attempts: Array<{ controller: AbortController; result: Promise<SerpAttempt> }> = []
  const cachePolicy = searchCachePolicies[input.category]

  function start(adapter: SearchAdapter, last: boolean) {
    const provider = adapter.id as SearchProvider
    const controller = new AbortController()
    const attemptSignal = AbortSignal.any([signal, controller.signal])
    const result = (async (): Promise<SerpAttempt> => {
      attemptSignal.throwIfAborted()
      const publisherPrice = provider === 'firecrawl' && input.category === 'news' && firecrawlNewsPrice(settings)
      const limit = provider === 'kagi' && expandedImages ? KAGI_IMAGE_RESULT_LIMIT : input.limit
      const provKey = providerCache ? providerCacheKey({
        provider,
        query: input.query,
        category: input.category,
        page: input.page,
        limit,
        region: input.region,
        lang: input.lang,
        safeSearch: input.safeSearch ?? true,
        includeDomains: input.includeDomains ?? [],
        excludeDomains: input.excludeDomains ?? [],
        verbatim: input.verbatim,
        expandedImages: Boolean(expandedImages && provider === 'kagi'),
        freshness: input.freshness,
      }) : undefined

      if (providerCache && provKey && !refresh) {
        const cachedRaw = await readProviderCache(providerCache, provKey, cachePolicy, attemptSignal)
        if (cachedRaw) {
          attemptSignal.throwIfAborted()
          const finish = timer.attempt(provider)
          const data: ProviderResultList = { ...filter(cachedRaw), provider, index: adapter.index, weight: adapter.weight }
          if (!hasResults(data)) {
            finish('empty', 0)
            return { status: 'empty', data }
          }
          finish('success', data.results.length)
          return { status: 'results', data, costMicros: 0 }
        }
      }

      const costMicros = searchCost(provider, { ...input, limit }, settings)
      let reservationId: string | undefined
      let keepReservation = false
      try {
        if (!refresh && costMicros > 0) {
          try {
            reservationId = await timer.time('reserveMs', () => reserveMeteredBudget({ userId, costMicros }))
          } catch (error) {
            attemptSignal.throwIfAborted()
            if (!(error instanceof AppError) || error.statusCode !== 402) throw error
            timer.attempt(provider)('skipped_budget')
            return { status: 'budget', error }
          }
        }
        attemptSignal.throwIfAborted()
        const timeoutMs = providerDeadlineMs(provider, last, Boolean(publisherPrice))
        const providerSignal = AbortSignal.any([attemptSignal, AbortSignal.timeout(timeoutMs)])
        const finish = timer.attempt(provider)
        const startedAt = performance.now()
        let rawResult: EngineResults
        try {
          rawResult = await untilAborted(providerSignal, () => adapter.search({ ...input, limit, timeoutMs }, providerSignal))
          providerSignal.throwIfAborted()
        } catch (error) {
          if (attemptSignal.aborted) {
            finish('cancelled')
            throw attemptSignal.reason
          }
          const timedOut = isTimeoutError(error, providerSignal) || (provider === 'firecrawl' && performance.now() - startedAt >= timeoutMs - 1_000)
          finish(timedOut ? 'timeout' : 'error')
          providerHealth.failed(provider, input.category)
          request.log.warn({ provider, timedOut }, 'Search provider failed')
          return { status: 'failed', provider }
        }
        const durationMs = performance.now() - startedAt
        providerHealth.succeeded(provider, input.category, durationMs)
        const rawList: ProviderResultList = { ...rawResult, provider, index: adapter.index, weight: adapter.weight }
        if (providerCache && provKey && hasResults(rawList)) {
          providerCache.put(provKey, cachePolicy, rawList)
        }
        const data: ProviderResultList = { ...filter(rawResult), provider, index: adapter.index, weight: adapter.weight }
        if (!hasResults(data)) {
          finish('empty', 0)
          return { status: 'empty', data }
        }
        finish('success', data.results.length)
        keepReservation = true
        return { status: 'results', data, costMicros, reservationId }
      } finally {
        if (reservationId && !keepReservation) await releaseSearchBudget(request, timer, provider, reservationId)
      }
    })()
    const attempt = { controller, result }
    attempts.push(attempt)
    return attempt
  }

  const settled = new Set<string>()
  let hedgeTimer: NodeJS.Timeout | undefined
  const completed: SerpAttempt[] = []
  let blendedPartial = false
  const won = () => completed.some(result => result.status === 'results')
  try {
    const [primary, secondary, ...rest] = candidates
    if (mode === 'blended') {
      const running = candidates.map(adapter => start(adapter, candidates.length === 1))
      if (running.length <= 1) {
        if (running[0]) completed.push(await running[0].result)
      } else {
        const graceMs = blendedGraceMs ?? (onPartial ? 1_200 : 450)
        const byIndex = new Map<number, SerpAttempt>()
        let graceTimer: NodeJS.Timeout | undefined
        let finishGrace!: () => void
        const graceDone = new Promise<void>(resolve => { finishGrace = resolve })
        let remaining = running.length
        let partialEmitted = false
        const wrapped = running.map((attempt, index) =>
          attempt.result.then(res => {
            byIndex.set(index, res)
            remaining -= 1
            if (res.status === 'results' && !partialEmitted) {
              partialEmitted = true
              if (onPartial && remaining > 0) {
                try {
                  onPartial([res.data])
                } catch {
                  // Stream callback errors must not break provider execution.
                }
              }
              if (remaining > 0) {
                graceTimer = setTimeout(finishGrace, graceMs)
              }
            }
            if (remaining === 0) finishGrace()
          }).catch(() => {
            remaining -= 1
            if (remaining === 0) finishGrace()
          }),
        )
        try {
          await untilAborted(signal, () => Promise.race([Promise.all(wrapped), graceDone]))
        } finally {
          clearTimeout(graceTimer)
        }
        for (let i = 0; i < running.length; i += 1) {
          const res = byIndex.get(i)
          if (res) completed.push(res)
          else blendedPartial = true
        }
      }
    } else if (primary) {
      const first = start(primary, !secondary)
      if (secondary && !providerHealth.unhealthy(secondary.id, input.category)) {
        const primaryId = primary.id as SearchProvider
        const delayMs = providerHealth.adaptiveHedgeMs(primaryId, input.category, hedgeMs[primaryId], secondary.id)
        const hedge = new Promise<'hedge'>(resolve => { hedgeTimer = setTimeout(resolve, delayMs, 'hedge') })
        const firstOrHedge = await untilAborted(signal, () => Promise.race([first.result, hedge]))
        clearTimeout(hedgeTimer)
        if (firstOrHedge === 'hedge') {
          timer.hedged = true
          const second = start(secondary, !rest.length)
          const earliest = await untilAborted(signal, () => Promise.race([
            first.result.then(result => ({ result, remaining: second })),
            second.result.then(result => ({ result, remaining: first })),
          ]))
          completed.push(earliest.result)
          if (!won()) completed.push(await untilAborted(signal, () => earliest.remaining.result))
          // Retry after the primary has released the hold that could have blocked the hedge.
          if (!won()) {
            const speculative = await second.result
            if (speculative.status === 'budget') {
              completed.splice(completed.indexOf(speculative), 1, await start(secondary, !rest.length).result)
            }
          }
        } else {
          completed.push(firstOrHedge)
          if (!won()) completed.push(await start(secondary, !rest.length).result)
        }
      } else {
        completed.push(await first.result)
        if (!won() && secondary) completed.push(await start(secondary, !rest.length).result)
      }
      for (const [index, adapter] of rest.entries()) {
        if (won()) break
        completed.push(await start(adapter, index === rest.length - 1).result)
      }
    }

    signal.throwIfAborted()
    for (const attempt of attempts) attempt.controller.abort()
    const failed = [...skipped, ...completed.flatMap(result => result.status === 'failed' ? [result.provider] : [])]
    const budget = completed.find(result => result.status === 'budget')?.error
    const winners = completed.filter(result => result.status === 'results')
    for (const { reservationId, costMicros, data } of winners) {
      if (!reservationId) continue
      settled.add(reservationId)
      settleSearchBudgetAsync(request, {
        reservationId, costMicros, type: 'web_search',
        metadata: { provider: data.provider, category: input.category, resultCount: data.results.length },
      })
    }
    const empty = completed.flatMap(result => result.status === 'empty' ? [result.data] : [])
    return {
      lists: winners.map(result => result.data),
      empty: empty.find(result => result.provider === candidates[0]?.id) ?? empty[0],
      failed,
      budget,
      blendedPartial,
    }
  } finally {
    clearTimeout(hedgeTimer)
    for (const attempt of attempts) attempt.controller.abort()
    void Promise.all(attempts.map(async ({ result }) => {
      const finished = await result.catch(() => undefined)
      if (finished?.status === 'results' && finished.reservationId && !settled.has(finished.reservationId)) {
        await releaseSearchBudget(request, timer, finished.data.provider, finished.reservationId)
      }
    }))
  }
}

export function registerSearchRoutes(app: FastifyInstance) {
  let openverseRetryAt = 0
  const providerHealth = createProviderHealth(Date.now, redis)
  const serpCache = createSearchCache<SerpResponse>(redis)
  const providerCache = createSearchCache<ProviderResultList>(redis)
  const placesCache = createSearchCache<PlaceSearchResponse>(redis)
  interface StreamFlightResult {
    response: SerpResponse
    cacheable: boolean
    cachePolicy: CachePolicy
    pendingEnrichment?: Promise<EnrichmentPatch | undefined>
    pendingNewsThumbs?: Promise<EngineResults['results']>
  }
  interface StreamFlight {
    owner: string
    controller: AbortController
    waiters: number
    complete: boolean
    partialLists?: ProviderResultList[]
    partialListeners: Set<(lists: ProviderResultList[]) => void>
    promise: Promise<StreamFlightResult>
  }
  const streamFlights = new Map<string, StreamFlight>()
  const swrRefreshFlights = new Set<string>()
  registerSearchBootstrapRoute(app, searchOrigin, readSearchConfig)
  registerSearchAccountRoute(app, searchUser)
  registerSearchCurrencyRoute(app, searchUser)
  registerSearchWeatherRoute(app, searchUser)
  registerSearchClockRoute(app, searchUser)
  registerSearchCollectionsRoutes(app, searchUser)

  const rateLimit = (max: number) => ({ rateLimit: {
    max, timeWindow: '1 minute', hook: 'preHandler' as const,
    keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
  } })
  app.get('/api/search/time', { config: rateLimit(30) }, (request, reply) => {
    searchUser(request, reply)
    const { location } = z.strictObject({ location: z.string() }).parse(request.query)
    return lookupCityTime(location)
  })
  app.get('/api/search/suggest', { config: rateLimit(120) }, async (request, reply) => {
    searchUser(request, reply)
    const input = suggestQuerySchema.parse(request.query)
    if (input.format === 'opensearch') reply.type('application/x-suggestions+json; charset=utf-8')
    return fetchSearchSuggestions(input, { braveApiKey: getConfig().SEARCH_BRAVE_API_KEY ?? '' })
  })
  app.get('/api/search/define', { config: rateLimit(30) }, async (request, reply) => {
    searchUser(request, reply)
    return lookupDefinition(defineWordSchema.parse(request.query).word)
  })
  app.post('/api/search/quick-answer/stream', { bodyLimit: 64 * 1024, config: rateLimit(12) }, (request, reply) => {
    const user = searchUser(request, reply)
    return streamGroundedQuickAnswer(reply, user.id, groundedQuickAnswerInput.parse(request.body))
  })
  app.post('/api/search/quick-answer/materialize', { bodyLimit: 64 * 1024, config: rateLimit(12) }, (request, reply) => {
    const user = searchUser(request, reply)
    return materializeQuickAnswer(user.id, materializeQuickAnswerInput.parse(request.body))
  })
  app.post('/api/search/summarize', { bodyLimit: 4096, config: rateLimit(12) }, (request, reply) => {
    const user = searchUser(request, reply)
    return streamPageSummary(reply, user.id, summarizePageInput.parse(request.body))
  })


  app.get<{ Params: { host: string } }>('/api/search/favicon/:host', {
    config: { rateLimit: { max: 160, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    searchUser(request, reply)
    const icon = await fetchSearchFavicon(request.params.host)
    reply.header('cache-control', icon ? 'private, max-age=86400' : 'private, max-age=300')
    if (!icon) return reply.code(404).send()
    return reply.type(icon.type).send(icon.data)
  })

  app.get('/api/search/opensearch.xml', (_request, reply) => {
    const origin = searchOrigin()
    const searchUrl = new URL('/search', origin).href
    return reply.type('application/opensearchdescription+xml; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(`<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Pulpo Search</ShortName>
  <Description>Search the web with Pulpo.</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Url type="text/html" template="${searchUrl}?q={searchTerms}"/>
  <Url type="application/x-suggestions+json" template="${origin}/api/search/suggest?format=opensearch&amp;q={searchTerms}"/>
</OpenSearchDescription>`)
  })

  app.get('/api/search/config', async (request, reply) => readSearchConfig(searchUser(request, reply).id))

  app.post('/api/search/reusable-images', {
    bodyLimit: 2048,
    config: { rateLimit: {
      max: 16, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
    } },
  }, async (request, reply) => {
    searchUser(request, reply)
    const { SEARCH_OPENVERSE_ENABLED, SEARCH_OPENVERSE_CLIENT_ID: clientId, SEARCH_OPENVERSE_CLIENT_SECRET: clientSecret } = getConfig()
    if (!SEARCH_OPENVERSE_ENABLED) {
      throw new AppError(404, 'reusable_images_disabled', 'Reusable images are unavailable')
    }
    const input = reusableImagesInput.parse(request.body)
    const retryAfter = Math.ceil((openverseRetryAt - Date.now()) / 1000)
    if (retryAfter > 0) {
      reply.header('retry-after', String(retryAfter))
      throw new AppError(429, 'reusable_images_rate_limit', 'Openverse reached its search limit. Try again later.', 'rate_limit_error')
    }
    const controller = new AbortController()
    const onClose = () => { if (!reply.raw.writableFinished) controller.abort() }
    reply.raw.on('close', onClose)
    if (reply.raw.destroyed) controller.abort()
    try {
      return await searchReusableImages(input, controller.signal, clientId && clientSecret ? { clientId, clientSecret } : undefined)
    } catch (error) {
      if (controller.signal.aborted) throw new AppError(408, 'search_cancelled', 'Search was cancelled')
      if (error instanceof ReusableImagesRateLimitError) {
        const seconds = Math.min(error.retryAfterSeconds ?? 60, 86_400)
        openverseRetryAt = Math.max(openverseRetryAt, Date.now() + seconds * 1000)
        reply.header('retry-after', String(seconds))
        throw new AppError(429, 'reusable_images_rate_limit', 'Openverse reached its search limit. Try again later.', 'rate_limit_error')
      }
      if (error instanceof ReusableImagesProviderError) {
        request.log.warn({ category: error.category, upstreamStatus: error.status }, 'Openverse lookup failed')
        if (error.category === 'timeout' || error.status === 504) {
          throw new AppError(504, 'reusable_images_timeout', 'Openverse took too long to respond. Try again or switch to All images.', 'server_error')
        }
      }
      throw new AppError(502, 'reusable_images_unavailable', 'Openverse is temporarily unavailable. Try again.', 'server_error')
    } finally {
      reply.raw.off('close', onClose)
    }
  })

  app.post('/api/search/quick-answer', {
    bodyLimit: 4096,
    config: { rateLimit: {
      max: 6, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
    } },
  }, async (request, reply) => {
    const user = searchUser(request, reply)
    const input = quickAnswerInput.parse(request.body)
    const result = await startQuickAnswer(user.id, input, request.requestReceivedAt)
    return reply.code(202).send(result)
  })

  app.get('/api/search/quick-answer/:responseId/events', {
    config: { rateLimit: {
      max: 12, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
    } },
  }, async (request, reply) => {
    const user = searchUser(request, reply)
    const { responseId } = quickAnswerParams.parse(request.params)
    return streamQuickAnswer(reply, user.id, responseId)
  })

  app.post('/api/search/quick-answer/:responseId/cancel', {
    config: { rateLimit: {
      max: 12, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
    } },
  }, async (request, reply) => {
    const user = searchUser(request, reply)
    const { responseId } = quickAnswerParams.parse(request.params)
    await cancelQuickAnswer(user.id, responseId)
    return reply.code(204).send()
  })

  app.post('/api/search/places', {
    bodyLimit: 4096,
    config: { rateLimit: {
      max: 12, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
    } },
  }, async (request, reply) => {
    const timer = new SearchTimer(request.requestReceivedAt)
    const user = searchUser(request, reply)
    const places = await timer.time('settingsMs', () => configuredPlaces())
    if (!places) throw new AppError(404, 'places_disabled', 'Place search is unavailable')
    const input = placeSearchInput.parse(request.body)
    const { provider, priceMicros: costMicros } = places
    const { signal, dispose } = disconnectSignal(reply)
    const outcome: RequestOutcome = { outcome: 'error' }
    try {
      const key = searchCacheKey({ kind: 'places', ...input, provider })
      const cacheStarted = performance.now()
      const { data, cached } = await placesCache.get(key, searchCachePolicies.places, user.id, signal, async (flightSignal, refresh) => {
        const flightTimer = refresh ? new SearchTimer() : timer
        let reservationId: string | undefined
        let settled = false
        try {
          if (!refresh) {
            try {
              reservationId = await flightTimer.time('reserveMs', () => reserveMeteredBudget({ userId: user.id, costMicros }))
            } catch (error) {
              if (error instanceof AppError && error.statusCode === 402) flightTimer.attempt(provider)('skipped_budget')
              throw error
            }
          }
          const finish = flightTimer.attempt(provider)
          let result
          try {
            result = await untilAborted(flightSignal, () => places.provider === 'firecrawl'
              ? searchFirecrawlPlaces(input, decryptSecret(places.encryptedApiKey, getConfig().ENCRYPTION_KEY), flightSignal)
              : searchPlaces(input, places.apiKey, flightSignal))
            flightSignal.throwIfAborted()
            finish(result.results.length ? 'success' : 'empty', result.results.length)
          } catch (error) {
            if (flightSignal.aborted) {
              finish('cancelled')
              throw flightSignal.reason
            }
            finish(isTimeoutError(error) ? 'timeout' : 'error')
            request.log.warn({ provider }, 'Place search provider failed')
            throw new AppError(502, 'places_unavailable', 'Place search is temporarily unavailable. Try again.', 'server_error')
          }
          if (result.results.length && reservationId) {
            settled = true
            settleSearchBudgetAsync(request, {
              reservationId, costMicros, type: 'web_search',
              metadata: { provider, category: 'places', resultCount: result.results.length },
            })
          }
          return { data: result, cacheable: Boolean(result.results.length) }
        } finally {
          if (reservationId && !settled) await releaseSearchBudget(request, flightTimer, provider, reservationId)
        }
      })
      Object.assign(outcome, { outcome: data.results.length ? 'success' : 'empty', provider, resultCount: data.results.length })
      if (cached) timer.cacheHit(performance.now() - cacheStarted)
      return cached ? { ...data, cached: true } : data
    } catch (error) {
      if (signal.aborted) {
        outcome.outcome = 'cancelled'
        throw new AppError(408, 'search_cancelled', 'Search was cancelled')
      }
      if (error instanceof AppError && error.statusCode === 402) outcome.outcome = 'budget'
      throw error
    } finally {
      dispose()
      const durationMs = timer.elapsed()
      reply.header('server-timing', timer.serverTiming(durationMs))
      recordSearchRequest(request.log, {
        userId: user.id, kind: 'places', category: 'places', ...outcome, durationMs, timer,
        queryLength: input.query.length, filters: [input.location && 'location', input.openNow && 'open_now'].filter(isFilter),
      })
    }
  })

  function createEventQueue() {
    const items: string[] = []
    let notify: (() => void) | undefined
    let closed = false
    return {
      push(event: unknown) {
        if (closed) return
        items.push(`data: ${JSON.stringify(event)}\n\n`)
        notify?.()
        notify = undefined
      },
      pushRaw(chunk: string) {
        if (closed) return
        items.push(chunk)
        notify?.()
        notify = undefined
      },
      close() {
        closed = true
        notify?.()
        notify = undefined
      },
      async *[Symbol.asyncIterator]() {
        while (true) {
          while (items.length) yield items.shift()!
          if (closed) return
          await new Promise<void>(resolve => { notify = resolve })
        }
      },
    }
  }

  async function prepareSearchQuery(request: FastifyRequest, timer: SearchTimer, userId: string, input: QueryInput, filters: ReturnType<typeof searchHostFilters>, outcome: RequestOutcome) {
    const [settings, preferences] = await timer.time('settingsMs', () => Promise.all([
      readSearchSettings(), readSearchPreferenceValues(userId).then(savedSearchPreferences),
    ]))
    const variant = request.headers['x-search-eval-variant']
    const baseline = variant === 'baseline' && !isDirectVertical(input.category)
    const mode = baseline ? 'auto' : variant === 'blended' ? 'blended' : input.mode ?? preferences?.defaultMode ?? 'auto'
    const available = baseline ? availableWebSearchProviders(settings) : availableSearchProviders(settings)
    const selected = selectProviders(input, available, preferences)
    const vertical = isDirectVertical(input.category)
    if (!selected.length && !vertical) {
      outcome.outcome = 'unavailable'
      throw new AppError(503, 'search_provider_unavailable', 'No selected search provider is available', 'server_error')
    }
    const supported = selected.filter(provider => {
      const capabilities = providerCapabilities[provider]
      return capabilities.categories.includes(upstreamCategory(input.category)) && input.page <= capabilities.maxPage
        && (!input.verbatim || provider !== 'exa')
    })
    const providers = mode === 'single' ? supported.slice(0, 1) : supported
    if (!providers.length && !vertical) {
      outcome.outcome = 'unsupported'
      throw new AppError(400, 'search_not_supported', 'No selected provider supports this search type or page')
    }

    const lensId = input.lens ?? input.scope ?? 'all'
    const lens = builtInSearchLenses.find(id => id === lensId) ?? preferences?.lenses.find(lens => lens.id === lensId)
    if (!lens) throw new AppError(400, 'unknown_search_lens', 'The requested search lens does not exist.')
    const plan = planQuery(input.query, { verbatim: input.verbatim })
    const now = Date.now()
    const freshness = input.date ?? input.dateRange
    const compiled = compileLens(plan, lens, now, freshness)
    const fallbackProvider = providers[0] ?? input.category
    const matchesNothing = baseline ? filters.matchesNothing : compiled.matchesNothing

    const region = (input.region ?? compiled.region ?? preferences?.defaultRegion ?? '').toUpperCase() || undefined
    const lang = input.lang ?? (preferences?.defaultLanguage || undefined)
    const safeSearch = input.safeSearch ?? preferences?.safeSearch ?? true
    const limit = input.limit ?? preferences?.limit ?? KAGI_RESULT_LIMIT
    // Smaller Web pages share a larger upstream window, capped at 20 for Brave/Firecrawl/Exa so Brave makes a single call.
    const poolLimit = !baseline && input.category === 'web' && (limit === 10 || limit === 20)
      ? (providers.includes('brave') || providers.includes('firecrawl') || providers.includes('exa') ? 20 : KAGI_RESULT_LIMIT)
      : limit
    const pagesPerWindow = Math.max(1, Math.floor(poolLimit / limit))
    const page = Math.ceil(input.page / pagesPerWindow)
    const offset = ((input.page - 1) % pagesPerWindow) * limit
    const key = searchCacheKey({
      ...input, kind: 'query', query: baseline ? filters.query : compiled.query, region, safeSearch, page, limit: poolLimit, providers,
      expandedImages: input.expandedImages && providers.includes('kagi'),
      engine: baseline ? 'baseline' : 'orchestrated', mode, lang,
      scope: baseline ? input.scope : undefined,
      lens: baseline ? undefined : { filetype: compiled.filetype, freshness: compiled.freshness },
      includeDomains: baseline ? filters.includeDomains : compiled.includeDomains,
      excludeDomains: baseline ? filters.excludeDomains : compiled.excludeDomains,
    })
    const domainRule = createDomainRuleLookup(preferences?.domains ?? {})
    const allowed = (value: string) => {
      const host = URL.parse(value)?.hostname
      return Boolean(host && domainRule(host) !== 'block')
    }
    const project = (data: SerpResponse, cached: boolean) => {
      const ranked = baseline ? data.results.filter(result => allowed(result.url))
        : rerankSearchResults(data.results as OrchestratedSearchResponse['results'], {
          plan, domainRule, smallWebBoost: compiled.smallWebBoost, boostDomains: compiled.boostDomains,
        })
      const pool = !baseline && input.category === 'news' ? clusterNewsResults(ranked) : ranked
      const resultLimit = input.expandedImages && (data.provider === 'kagi' || data.providers?.includes('kagi'))
        ? KAGI_IMAGE_RESULT_LIMIT : limit
      return {
        ...data,
        results: pool.slice(offset, offset + resultLimit),
        ...(!baseline ? { cached, hasMore: pool.length > offset + resultLimit || Boolean(data.hasMore) } : cached ? { cached: true } : {}),
        answer: data.answer?.url && !allowed(data.answer.url) ? undefined : data.answer,
        knowledge: data.knowledge && !allowed(data.knowledge.url) ? undefined : data.knowledge,
        devCard: data.devCard?.repoUrl && !allowed(data.devCard.repoUrl) ? undefined : data.devCard,
        podcastShows: data.podcastShows?.filter(item => allowed(item.url)),
        discussions: data.discussions?.filter(item => allowed(item.url)),
      }
    }
    return {
      settings, baseline, mode, vertical, providers, lens, plan, now, freshness, compiled, fallbackProvider,
      matchesNothing, region, lang, safeSearch, limit, poolLimit, page, offset, key, allowed, project,
    }
  }

  app.post('/api/search/query', { bodyLimit: 4096, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const timer = new SearchTimer(request.requestReceivedAt)
    const user = searchUser(request, reply)
    const input = searchInputSchema.parse(request.body)
    const filters = searchHostFilters(input.query, input.scope)
    if (filters.includeDomains.length > 20 || filters.excludeDomains.length > 20) {
      throw new AppError(400, 'too_many_search_domains', 'Use up to 20 included and 20 excluded sites.')
    }
    const outcome: RequestOutcome = { outcome: 'error' }
    const { signal, dispose } = disconnectSignal(reply)
    try {
      const prepared = await prepareSearchQuery(request, timer, user.id, input, filters, outcome)
      const {
        settings, baseline, mode, vertical, providers, lens, plan, now, freshness, fallbackProvider,
        matchesNothing, region, lang, safeSearch, poolLimit, page, key, project,
      } = prepared
      if (matchesNothing) {
        outcome.outcome = 'filtered'
        return baseline ? { provider: fallbackProvider, results: [] }
          : { provider: fallbackProvider, providers: [], blended: false, cached: false, results: [] }
      }

      const policy = searchCachePolicies[input.category]
      const cacheStarted = performance.now()
      const { data, cached } = await serpCache.get(key, policy, user.id, signal, async (flightSignal, refresh) => {
        const adapters = providerAdapters(settings, providers)
        const flightTimer = refresh ? new SearchTimer() : timer
        const execute = (adapters: SearchAdapter[], upstream: ProviderInput, signal: AbortSignal, filter: (result: EngineResults) => EngineResults) =>
          executeProviders({
            request, timer: flightTimer, settings, input: upstream, adapters, providerHealth,
            providerCache: baseline ? undefined : providerCache,
            userId: user.id, signal, refresh, mode, filter, expandedImages: input.expandedImages,
          })
        let execution: Awaited<ReturnType<typeof executeProviders>> | undefined
        let response: SerpResponse
        let pendingEnrichment: Promise<EnrichmentPatch | undefined> | undefined
        if (baseline) {
          execution = await execute(adapters, {
            query: filters.query, text: filters.query, category: input.category, limit: poolLimit, page, region, safeSearch,
            includeDomains: filters.includeDomains, excludeDomains: filters.excludeDomains, freshness, verbatim: false,
          }, flightSignal, result => filterSearchHosts(result, filters))
          response = execution.lists[0] ?? execution.empty ?? { provider: fallbackProvider, results: [] }
        } else {
          const search = createSearchOrchestrator({
            providers: adapters, cache: searchCache, timeoutMs: 45_000, deferRanking: true,
            clock: () => now, enrichers: { news: false },
            async executeProviders(adapters, input, signal, filter) {
              execution = await execute(adapters, input, signal, result => {
                const scoped = filter(result)
                return filters.explicit ? { ...scoped, related: undefined } : scoped
              })
              return execution.lists
            },
          })
          const { plan: _plan, failedProviders: _failedProviders, pendingEnrichment: pending, ...result } = await search({
            query: plan, lens, category: input.category, limit: poolLimit, page, region, lang, safeSearch, freshness, signal: flightSignal,
          })
          pendingEnrichment = pending
          const results = input.category === 'news' && result.providers.includes('brave')
            ? await enrichMissingNewsThumbnails(result.results, { cache: searchCache, signal: flightSignal, timeoutMs: 250 })
            : result.results
          response = {
            ...result, results,
            provider: result.providers[0] ?? execution?.empty?.provider ?? fallbackProvider,
            blended: result.providers.length > 1,
          }
        }
        if (!hasResults(response)) {
          if (execution?.budget && !execution.empty) throw execution.budget
          if (execution?.failed.length && !execution.empty && !vertical) {
            throw new AppError(502, 'search_failed', 'Search is temporarily unavailable. Try again.', 'server_error')
          }
        }
        const degraded: SearchDegraded = {
          ...(execution?.failed.length ? { failed: execution.failed } : {}),
          ...(execution?.budget ? { budget: true } : {}),
        }
        const partial = Boolean(degraded.failed || degraded.budget)
        if (degraded.budget || (partial && !hasResults(response))) response = { ...response, degraded }
        const cacheable = !partial && hasResults(response)
        if (cacheable && pendingEnrichment) {
          const baseResponse = response
          void pendingEnrichment.then(patch => {
            if (!patch) return
            serpCache.put(key, policy, {
              ...baseResponse,
              ...(patch.knowledge ? { knowledge: patch.knowledge } : {}),
              ...(patch.devCard ? { devCard: patch.devCard } : {}),
            })
          }).catch(() => {})
        }
        return { data: response, cacheable }
      })
      const result = project(data, cached)
      Object.assign(outcome, { outcome: hasResults(result) ? 'success' : 'empty', provider: result.provider, resultCount: result.results.length })
      if (cached) timer.cacheHit(performance.now() - cacheStarted)
      return result
    } catch (error) {
      if (signal.aborted) {
        outcome.outcome = 'cancelled'
        throw new AppError(408, 'search_cancelled', 'Search was cancelled')
      }
      if (error instanceof AppError && error.statusCode === 402) outcome.outcome = 'budget'
      throw error
    } finally {
      dispose()
      const durationMs = timer.elapsed()
      reply.header('server-timing', timer.serverTiming(durationMs))
      recordSearchRequest(request.log, {
        userId: user.id, kind: 'query', category: input.category, page: input.page, ...outcome, durationMs, timer,
        queryLength: input.query.length, filters: queryFilters(input, filters.explicit),
      })
    }
  })

  app.post('/api/search/query/stream', { bodyLimit: 4096, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const timer = new SearchTimer(request.requestReceivedAt)
    const user = searchUser(request, reply)
    const input = searchInputSchema.parse(request.body)
    const filters = searchHostFilters(input.query, input.scope)
    if (filters.includeDomains.length > 20 || filters.excludeDomains.length > 20) {
      throw new AppError(400, 'too_many_search_domains', 'Use up to 20 included and 20 excluded sites.')
    }
    const outcome: RequestOutcome = { outcome: 'error' }
    const { signal, dispose } = disconnectSignal(reply)
    let prepared: Awaited<ReturnType<typeof prepareSearchQuery>>
    try {
      prepared = await prepareSearchQuery(request, timer, user.id, input, filters, outcome)
    } catch (error) {
      dispose()
      const durationMs = timer.elapsed()
      reply.header('server-timing', timer.serverTiming(durationMs))
      recordSearchRequest(request.log, {
        userId: user.id, kind: 'query', category: input.category, page: input.page, ...outcome, durationMs, timer,
        queryLength: input.query.length, filters: queryFilters(input, filters.explicit),
      })
      throw error
    }

    const {
      settings, baseline, mode, vertical, providers, lens, plan, now, freshness, fallbackProvider,
      matchesNothing, region, lang, safeSearch, poolLimit, page, key, allowed, project,
    } = prepared
    const policy = searchCachePolicies[input.category]
    const queue = createEventQueue()
    const onAbort = () => queue.close()
    signal.addEventListener('abort', onAbort, { once: true })

    function runStreamExecution(
      execSignal: AbortSignal,
      execTimer: SearchTimer,
      refresh: boolean,
      onPartial?: (lists: ProviderResultList[]) => void,
    ): Promise<StreamFlightResult> {
      return (async () => {
        const adapters = providerAdapters(settings, providers)
        let execution: Awaited<ReturnType<typeof executeProviders>> | undefined
        let response: SerpResponse
        let pendingEnrichment: Promise<EnrichmentPatch | undefined> | undefined

        const execute = (
          adapters: SearchAdapter[], upstream: ProviderInput, providerSignal: AbortSignal,
          filter: (result: EngineResults) => EngineResults,
        ) => executeProviders({
          request, timer: execTimer, settings, input: upstream, adapters, providerHealth,
          providerCache: baseline ? undefined : providerCache,
          userId: user.id, signal: providerSignal, refresh, mode, filter, expandedImages: input.expandedImages,
          onPartial,
        })

        if (baseline) {
          execution = await execute(adapters, {
            query: filters.query, text: filters.query, category: input.category, limit: poolLimit, page, region, safeSearch,
            includeDomains: filters.includeDomains, excludeDomains: filters.excludeDomains, freshness, verbatim: false,
          }, execSignal, result => filterSearchHosts(result, filters))
          response = execution.lists[0] ?? execution.empty ?? { provider: fallbackProvider, results: [] }
        } else {
          const search = createSearchOrchestrator({
            providers: adapters, cache: searchCache, timeoutMs: 45_000, deferRanking: true,
            enricherWaitMs: 0, clock: () => now, enrichers: { news: false },
            async executeProviders(adapters, upstream, orchestratorSignal, filter) {
              execution = await execute(adapters, upstream, orchestratorSignal, result => {
                const scoped = filter(result)
                return filters.explicit ? { ...scoped, related: undefined } : scoped
              })
              return execution.lists
            },
          })
          const { plan: _plan, failedProviders: _failedProviders, pendingEnrichment: pending, ...result } = await search({
            query: plan, lens, category: input.category, limit: poolLimit, page, region, lang, safeSearch, freshness, signal: execSignal,
          })
          pendingEnrichment = pending
          response = {
            ...result,
            provider: result.providers[0] ?? execution?.empty?.provider ?? fallbackProvider,
            blended: result.providers.length > 1,
          }
        }

        execSignal.throwIfAborted()

        if (!hasResults(response)) {
          if (execution?.budget && !execution.empty) throw execution.budget
          if (execution?.failed.length && !execution.empty && !vertical) {
            throw new AppError(502, 'search_failed', 'Search is temporarily unavailable. Try again.', 'server_error')
          }
        }

        const degraded: SearchDegraded = {
          ...(execution?.failed.length ? { failed: execution.failed } : {}),
          ...(execution?.budget ? { budget: true } : {}),
        }
        const partial = Boolean(degraded.failed || degraded.budget)
        if (degraded.budget || (partial && !hasResults(response))) response = { ...response, degraded }
        const cacheable = !partial && hasResults(response)
        const cachePolicy = execution?.blendedPartial
          ? { freshTtlSeconds: Math.min(policy.freshTtlSeconds, 120), staleTtlSeconds: Math.min(policy.staleTtlSeconds, 300) }
          : policy
        if (cacheable) serpCache.put(key, cachePolicy, response)

        const hasPendingNewsThumbs = !baseline && input.category === 'news'
          && Boolean(response.providers?.includes('brave'))
          && response.results.some(item => !item.thumbnailUrl && !item.imageUrl)
        const pendingNewsThumbs = hasPendingNewsThumbs
          ? enrichMissingNewsThumbnails(response.results, { cache: searchCache, signal: AbortSignal.timeout(1_200), timeoutMs: 1_200 })
          : undefined

        if (cacheable && (pendingEnrichment || pendingNewsThumbs)) {
          let enrichedResponse = response
          if (pendingEnrichment) {
            void pendingEnrichment.then(patch => {
              if (!patch) return
              enrichedResponse = {
                ...enrichedResponse,
                ...(patch.knowledge ? { knowledge: patch.knowledge } : {}),
                ...(patch.devCard ? { devCard: patch.devCard } : {}),
              }
              serpCache.put(key, cachePolicy, enrichedResponse)
            }).catch(() => {})
          }
          if (pendingNewsThumbs) {
            void pendingNewsThumbs.then(enrichedResults => {
              const changed = enrichedResults.some((after, i) => {
                const before = response.results[i]
                return Boolean(before && !before.thumbnailUrl && !before.imageUrl && after.thumbnailUrl)
              })
              if (!changed) return
              enrichedResponse = { ...enrichedResponse, results: enrichedResults }
              serpCache.put(key, cachePolicy, enrichedResponse)
            }).catch(() => {})
          }
        }

        return { response, cacheable, cachePolicy, pendingEnrichment, pendingNewsThumbs }
      })()
    }

    function startSwrBackgroundRefresh() {
      if (swrRefreshFlights.has(key) || streamFlights.has(key)) return
      swrRefreshFlights.add(key)
      const refreshSignal = AbortSignal.timeout(20_000)
      void runStreamExecution(refreshSignal, new SearchTimer(), true)
        .catch(() => undefined)
        .finally(() => { swrRefreshFlights.delete(key) })
    }

    function startCoalescedStreamFlight(): StreamFlight {
      const controller = new AbortController()
      const partialListeners = new Set<(lists: ProviderResultList[]) => void>()
      const flight: StreamFlight = {
        owner: user.id,
        controller,
        waiters: 0,
        complete: false,
        partialListeners,
        promise: undefined as unknown as Promise<StreamFlightResult>,
      }
      const onFlightPartial = !baseline && mode === 'blended'
        ? (lists: ProviderResultList[]) => {
          flight.partialLists = lists
          for (const listener of [...partialListeners]) {
            try { listener(lists) } catch { /* listener errors must not affect peer subscribers */ }
          }
        }
        : undefined
      flight.promise = runStreamExecution(controller.signal, timer, false, onFlightPartial).then(result => {
        if (result.response.degraded?.budget && streamFlights.get(key) === flight) streamFlights.delete(key)
        flight.complete = true
        return result
      }).catch(error => {
        if (streamFlights.get(key) === flight) streamFlights.delete(key)
        throw error
      }).finally(() => {
        if (streamFlights.get(key) === flight) streamFlights.delete(key)
      })
      streamFlights.set(key, flight)
      return flight
    }

    void (async () => {
      try {
        if (matchesNothing) {
          outcome.outcome = 'filtered'
          timer.firstResult()
          const empty = baseline
            ? { provider: fallbackProvider, results: [] }
            : { provider: fallbackProvider, providers: [], blended: false, cached: false, results: [] }
          queue.pushRaw(`data: ${JSON.stringify({ type: 'results', data: empty, final: true })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`)
          return
        }

        const cacheStarted = performance.now()
        const hit = await serpCache.readHit(key, policy, signal)
        if (hit) {
          if (hit.stale) startSwrBackgroundRefresh()
          timer.cacheHit(performance.now() - cacheStarted)
          timer.firstResult()
          const result = project(hit.data, true)
          Object.assign(outcome, { outcome: hasResults(result) ? 'success' : 'empty', provider: result.provider, resultCount: result.results.length })
          queue.pushRaw(`data: ${JSON.stringify({ type: 'results', data: result, final: true })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`)
          return
        }

        let emittedInitial = false
        let emittedProviderCount = 0

        const handlePartial = (partialLists: ProviderResultList[]) => {
          if (signal.aborted || emittedInitial || !partialLists.length) return
          const fused = fuseSearchResults(partialLists, { category: input.category })
          const partialResponse: SerpResponse = {
            ...fused,
            provider: partialLists[0]!.provider,
            providers: partialLists.map(list => list.provider),
            blended: partialLists.length > 1,
          }
          const projected = project(partialResponse, false)
          if (!hasResults(projected)) return
          emittedInitial = true
          emittedProviderCount = projected.providers?.length ?? 0
          timer.firstResult()
          queue.push({ type: 'results', data: projected, final: false })
        }

        let flightResult!: StreamFlightResult
        for (;;) {
          signal.throwIfAborted()
          const flight = streamFlights.get(key) ?? startCoalescedStreamFlight()
          flight.waiters += 1
          const onPartial = !baseline && mode === 'blended' ? handlePartial : undefined
          if (onPartial) {
            flight.partialListeners.add(onPartial)
            if (flight.partialLists && !flight.complete) onPartial(flight.partialLists)
          }
          try {
            const candidate = await untilAborted(signal, () => flight.promise)
            // Another user's partial budget exhaustion must not degrade this request.
            if (flight.owner !== user.id && candidate.response.degraded?.budget) continue
            flightResult = candidate
            break
          } catch (error) {
            // Another account's credit limit (402) or billing hold (403) cannot deny this request.
            if (flight.owner === user.id || !(error instanceof AppError) || ![402, 403].includes(error.statusCode)) throw error
          } finally {
            if (onPartial) flight.partialListeners.delete(onPartial)
            flight.waiters -= 1
            if (flight.waiters === 0 && !flight.complete && streamFlights.get(key) === flight) {
              streamFlights.delete(key)
              flight.controller.abort()
            }
          }
        }

        if (signal.aborted) {
          outcome.outcome = 'cancelled'
          return
        }

        const { response, pendingEnrichment, pendingNewsThumbs } = flightResult
        const projected = project(response, false)
        Object.assign(outcome, { outcome: hasResults(projected) ? 'success' : 'empty', provider: projected.provider, resultCount: projected.results.length })

        const hasPendingAsync = Boolean((pendingEnrichment || pendingNewsThumbs) && !signal.aborted)

        if (!emittedInitial) {
          timer.firstResult()
          queue.push({ type: 'results', data: projected, final: !hasPendingAsync })
        } else if ((projected.providers?.length ?? 0) > emittedProviderCount || projected.knowledge || projected.devCard) {
          queue.push({
            type: 'patch',
            patch: {
              results: projected.results,
              providers: projected.providers,
              blended: projected.blended,
              hasMore: projected.hasMore,
              ...(projected.related ? { related: projected.related } : {}),
              ...(projected.knowledge ? { knowledge: projected.knowledge } : {}),
              ...(projected.devCard ? { devCard: projected.devCard } : {}),
            },
          })
        }

        if (hasPendingAsync) {
          const asyncTasks: Array<Promise<void>> = []

          if (pendingEnrichment) {
            const enrichDeadline = AbortSignal.any([signal, AbortSignal.timeout(2_500)])
            asyncTasks.push(
              untilAborted(enrichDeadline, () => pendingEnrichment).then(patch => {
                if (!patch || signal.aborted) return
                const allowedKnowledge = patch.knowledge && allowed(patch.knowledge.url) ? patch.knowledge : undefined
                const allowedDevCard = patch.devCard && (!patch.devCard.repoUrl || allowed(patch.devCard.repoUrl)) ? patch.devCard : undefined
                if (allowedKnowledge || allowedDevCard) {
                  queue.push({
                    type: 'patch',
                    patch: {
                      ...(allowedKnowledge ? { knowledge: allowedKnowledge } : {}),
                      ...(allowedDevCard ? { devCard: allowedDevCard } : {}),
                    },
                  })
                }
              }).catch(() => {}),
            )
          }

          if (pendingNewsThumbs) {
            const thumbDeadline = AbortSignal.any([signal, AbortSignal.timeout(1_200)])
            asyncTasks.push(
              untilAborted(thumbDeadline, () => pendingNewsThumbs).then(enrichedResults => {
                if (signal.aborted) return
                const thumbnails: Record<string, string> = {}
                for (let i = 0; i < enrichedResults.length; i += 1) {
                  const before = response.results[i]
                  const after = enrichedResults[i]
                  if (before && after && !before.thumbnailUrl && !before.imageUrl && after.thumbnailUrl) {
                    thumbnails[after.url] = after.thumbnailUrl
                  }
                }
                if (Object.keys(thumbnails).length) {
                  queue.push({ type: 'patch', patch: { thumbnails } })
                }
              }).catch(() => {}),
            )
          }

          await Promise.all(asyncTasks)
        }

        if (!signal.aborted) queue.push({ type: 'done' })
      } catch (error) {
        if (signal.aborted) {
          outcome.outcome = 'cancelled'
          return
        }
        if (error instanceof AppError) {
          if (error.statusCode === 402) outcome.outcome = 'budget'
          queue.push({ type: 'error', status: error.statusCode, code: error.code, message: error.message })
        } else {
          queue.push({ type: 'error', status: 500, code: 'search_failed', message: 'Search is temporarily unavailable. Try again.' })
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
        queue.close()
        dispose()
        recordSearchRequest(request.log, {
          userId: user.id, kind: 'query', category: input.category, page: input.page, ...outcome,
          durationMs: timer.elapsed(), timer,
          queryLength: input.query.length, filters: queryFilters(input, filters.explicit),
        })
      }
    })()

    const stream = Readable.from(queue, { objectMode: false })
    return reply
      .header('content-type', 'text/event-stream; charset=utf-8')
      .header('cache-control', 'no-store, no-transform')
      .header('x-accel-buffering', 'no')
      .send(stream)
  })
}
