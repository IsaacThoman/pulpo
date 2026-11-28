import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { webToolProviderSchema, type SearchRequestOutcome, type WebToolProvider } from '@pulpo/contracts'
import { defaultSearchAccountPreferences, searchDateRange, type SearchDegraded } from '@pulpo/contracts/search'
import { releaseMeteredBudget, reserveMeteredBudget, settleMeteredBudget } from '../accounting/service.js'
import { FIRECRAWL_DEFAULT_API_BASE } from '../agent/firecrawl.js'
import { KAGI_IMAGE_RESULT_LIMIT, KAGI_MAX_SEARCH_PAGE, KAGI_RESULT_LIMIT } from '../agent/kagi.js'
import { basicSearchCategories, searchCategories, type ProviderSearchInput, type SearchCategory, type SearchResults } from '../agent/search-results.js'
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
import { createSearchCache, searchCacheKey, searchCachePolicies, untilAborted } from './cache.js'
import { registerSearchCurrencyRoute } from './currency.js'
import { fetchSearchFavicon } from './favicon.js'
import { placesCapability, placeSearchInput, searchFirecrawlPlaces, searchPlaces, type PlaceSearchResponse } from './places.js'
import { quickAnswerInput, quickAnswerParams } from './quick-answer-policy.js'
import { cancelQuickAnswer, quickAnswerCapability, startQuickAnswer, streamQuickAnswer } from './quick-answer.js'
import { ReusableImagesProviderError, ReusableImagesRateLimitError, reusableImagesInput, searchReusableImages } from './reusable-images.js'
import { createProviderHealth, type ProviderHealth } from './provider-health.js'
import { filterSearchHosts, searchHostFilters, searchScopes } from './scope.js'
import { readSearchSettings } from './settings.js'
import { isTimeoutError, recordSearchRequest, SearchTimer } from './timing.js'
import { registerSearchWeatherRoute } from './weather/routes.js'

const providerCapabilities: Record<WebToolProvider, { categories: readonly SearchCategory[]; maxPage: number; expandedImages?: true }> = {
  kagi: { categories: searchCategories, maxPage: KAGI_MAX_SEARCH_PAGE, expandedImages: true },
  firecrawl: { categories: basicSearchCategories, maxPage: 1 },
}
const dates = ['day', 'week', 'month', 'year'] as const
const customDateRanges: readonly SearchCategory[] = ['web', 'news']
const dateRangeSchema = z.strictObject({ from: z.string().length(10), to: z.string().length(10) })
  .refine(range => Boolean(searchDateRange(range.from, range.to)), 'Choose valid dates with the start on or before the end.')
const searchInputSchema = z.object({
  query: z.string().trim().min(1).max(500),
  providers: z.array(webToolProviderSchema).min(1).max(2)
    .refine((providers) => new Set(providers).size === providers.length, 'Choose different primary and fallback providers')
    .optional(),
  limit: z.number().int().min(1).max(KAGI_RESULT_LIMIT).optional(),
  expandedImages: z.literal(true).optional(),
  page: z.number().int().min(1).max(KAGI_MAX_SEARCH_PAGE).default(1),
  category: z.enum(searchCategories).default('web'),
  scope: z.enum(searchScopes).optional(),
  region: z.string().regex(/^[a-z]{2}$/i, 'Choose a two-letter country code').toUpperCase().optional(),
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

function hasResults(result: SearchResults) {
  return Boolean(result.results.length || result.answer || result.knowledge || result.podcastShows?.length)
}

const isFilter = (value: unknown): value is string => typeof value === 'string'

/** Which options shaped a search, recorded in place of the query text. */
function queryFilters(input: z.infer<typeof searchInputSchema>, sites: boolean): string[] {
  return [
    input.scope && 'scope', sites && 'sites', input.region && 'region', input.date && 'date', input.dateRange && 'date_range',
    input.safeSearch === false && 'safe_search_off', input.providers && 'providers', input.expandedImages && 'expanded_images',
  ].filter(isFilter)
}

/**
 * How long one provider call may take. With a fallback left, give up near the
 * provider's usual slow tail (prod p90: Kagi 2.1 s, Firecrawl 5.7 s) so the next
 * one still has time; the last provider gets longer, since nothing else can answer.
 * Publisher metadata scrapes each article, so it gets more in both cases.
 */
function providerDeadlineMs(provider: WebToolProvider, last: boolean, publisherMetadata: boolean): number {
  if (publisherMetadata) return last ? 15_000 : 10_000
  return last ? 12_000 : { kagi: 4_500, firecrawl: 7_000 }[provider]
}

function defaultNewsOrder(providers: WebToolProvider[]): WebToolProvider[] {
  // Firecrawl supplies article descriptions and thumbnails with its news results.
  return providers.includes('firecrawl') ? ['firecrawl', ...providers.filter(provider => provider !== 'firecrawl')] : providers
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
  const defaultOrder = availableWebSearchProviders(settings)
  const places = await configuredPlaces(settings)
  const newsPriceMicros = defaultOrder.includes('firecrawl') ? firecrawlNewsPrice(settings) : undefined
  return {
    defaultOrder,
    newsDefaultOrder: defaultNewsOrder(defaultOrder),
    currency: true,
    weather: true,
    ...(places ? { places: { provider: places.provider, priceMicros: places.priceMicros } } : {}),
    ...(quickAnswer ? { quickAnswer } : {}),
    ...(getConfig().SEARCH_OPENVERSE_ENABLED ? { reusableImages: true } : {}),
    providers: defaultOrder.map((id) => ({
      id, ...providerCapabilities[id], dates, customDateRanges, region: true, priceMicros: billedPrice(id, 'search', settings),
      ...(id === 'firecrawl' && newsPriceMicros ? { newsPriceMicros } : {}),
    })),
  }
}

type SerpResponse = SearchResults & { provider: WebToolProvider; degraded?: SearchDegraded }
type RequestOutcome = { outcome: SearchRequestOutcome; provider?: string; resultCount?: number }

function selectProviders(
  input: z.infer<typeof searchInputSchema>, available: WebToolProvider[],
  preferences: ReturnType<typeof savedSearchPreferences>,
) {
  const requested = input.providers?.filter(provider => available.includes(provider))
  if (requested?.length) return requested
  const choice = input.category === 'web' ? undefined : preferences?.categoryProviders[input.category]
  const { defaultProvider, fallbackProvider } = choice ?? preferences ?? defaultSearchAccountPreferences
  const automaticNews = input.category === 'news' && !choice && !defaultProvider && !fallbackProvider
  const order = automaticNews ? defaultNewsOrder(available) : available
  const primary = available.find(provider => provider === defaultProvider) ?? order[0]
  if (!primary) return []
  if (fallbackProvider === 'none') return [primary]
  const fallback = available.find(provider => provider === fallbackProvider && provider !== primary)
    ?? order.find(provider => provider !== primary)
  return fallback ? [primary, fallback] : [primary]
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

type SerpAttempt =
  | { status: 'results'; data: SerpResponse; costMicros: number; reservationId?: string }
  | { status: 'empty'; data: SerpResponse }
  | { status: 'failed'; provider: WebToolProvider }
  | { status: 'budget'; error: AppError }

const hedgeMs: Record<WebToolProvider, number> = { kagi: 850, firecrawl: 1500 }

async function executeSerp({
  request, timer, settings, input, providers, providerInput, filters, providerHealth, userId, signal, refresh,
}: {
  request: FastifyRequest
  timer: SearchTimer
  settings: StoredWebToolsSettings
  input: z.infer<typeof searchInputSchema>
  providers: WebToolProvider[]
  providerInput: ProviderSearchInput
  filters: ReturnType<typeof searchHostFilters>
  providerHealth: ProviderHealth
  userId: string
  signal: AbortSignal
  refresh: boolean
}) {
  const clients = createWebProviderClients(settings, getConfig().ENCRYPTION_KEY)
  const newsPriceMicros = input.category === 'news' ? firecrawlNewsPrice(settings) : undefined
  const skipped: WebToolProvider[] = []
  const candidates = providers.filter((provider, index) => {
    if (index === providers.length - 1 || !providerHealth.unhealthy(provider, input.category)) return true
    timer.attempt(provider)('skipped_unhealthy')
    skipped.push(provider)
    return false
  })
  const [primary, secondary] = candidates as [WebToolProvider, WebToolProvider?]
  const attempts: Array<{ controller: AbortController; result: Promise<SerpAttempt> }> = []

  function start(provider: WebToolProvider, last: boolean) {
    const controller = new AbortController()
    const attemptSignal = AbortSignal.any([signal, controller.signal])
    const result = (async (): Promise<SerpAttempt> => {
      attemptSignal.throwIfAborted()
      const publisherPrice = provider === 'firecrawl' ? newsPriceMicros : undefined
      const costMicros = publisherPrice ?? billedPrice(provider, 'search', settings)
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
        let result: SearchResults
        try {
          const limit = provider === 'kagi' && input.expandedImages ? KAGI_IMAGE_RESULT_LIMIT : providerInput.limit
          const upstream: ProviderSearchInput = { ...providerInput, limit, timeoutMs, ...(publisherPrice ? { includePublisherMetadata: true } : {}) }
          result = filterSearchHosts(await untilAborted(providerSignal, () => clients[provider]!.searchResults(upstream, providerSignal)), filters)
          providerSignal.throwIfAborted()
        } catch (error) {
          if (attemptSignal.aborted) {
            finish('cancelled')
            throw attemptSignal.reason
          }
          // Firecrawl can time out internally just before our deadline.
          const timedOut = isTimeoutError(error, providerSignal) || (provider === 'firecrawl' && performance.now() - startedAt >= timeoutMs - 1_000)
          finish(timedOut ? 'timeout' : 'error')
          providerHealth.failed(provider, input.category)
          request.log.warn({ provider, timedOut }, 'Search provider failed')
          return { status: 'failed', provider }
        }
        providerHealth.succeeded(provider, input.category)
        const data = { provider, ...result }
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

  let settled: string | undefined
  let hedgeTimer: NodeJS.Timeout | undefined
  let winner: SerpAttempt | undefined
  const completed: SerpAttempt[] = []
  const nextResult = (result: SerpAttempt) => {
    completed.push(result)
    if (result.status === 'results') winner = result
  }

  try {
    const first = start(primary, !secondary)
    if (secondary && !providerHealth.unhealthy(secondary, input.category)) {
      const hedge = new Promise<'hedge'>(resolve => { hedgeTimer = setTimeout(resolve, hedgeMs[primary], 'hedge') })
      const firstOrHedge = await untilAborted(signal, () => Promise.race([first.result, hedge]))
      clearTimeout(hedgeTimer)
      if (firstOrHedge === 'hedge') {
        timer.hedged = true
        const second = start(secondary, true)
        const earliest = await untilAborted(signal, () => Promise.race([
          first.result.then(result => ({ result, remaining: second })),
          second.result.then(result => ({ result, remaining: first })),
        ]))
        nextResult(earliest.result)
        if (!winner) nextResult(await untilAborted(signal, () => earliest.remaining.result))
        // The primary's hold can temporarily prevent a speculative reservation.
        if (!winner) {
          const speculative = await second.result
          if (speculative.status === 'budget') {
            completed.splice(completed.indexOf(speculative), 1)
            nextResult(await untilAborted(signal, () => start(secondary, true).result))
          }
        }
      } else {
        nextResult(firstOrHedge)
        if (!winner) nextResult(await untilAborted(signal, () => start(secondary, true).result))
      }
    } else {
      nextResult(await untilAborted(signal, () => first.result))
      if (!winner && secondary) nextResult(await untilAborted(signal, () => start(secondary, true).result))
    }

    signal.throwIfAborted()
    const failed = [...skipped, ...completed.flatMap(result => result.status === 'failed' ? [result.provider] : [])]
    const budget = completed.find(result => result.status === 'budget')
    if (winner?.status === 'results') {
      for (const attempt of attempts) attempt.controller.abort()
      if (winner.reservationId) {
        const { reservationId, costMicros, data } = winner
        await timer.time('settleMs', () => settleMeteredBudget({
          reservationId, costMicros, type: 'web_search',
          metadata: { provider: data.provider, category: input.category, resultCount: data.results.length },
        }))
        settled = reservationId
      }
      return { data: winner.data, cacheable: !failed.length && !budget }
    }
    const empty = completed.find(result => result.status === 'empty' && result.data.provider === primary)
      ?? completed.find(result => result.status === 'empty')
    if (empty?.status === 'empty') {
      const degraded: SearchDegraded = { ...(failed.length ? { failed } : {}), ...(budget ? { budget: true as const } : {}) }
      return { data: failed.length || budget ? { ...empty.data, degraded } : empty.data, cacheable: false }
    }
    if (budget) throw budget.error
    throw new AppError(502, 'search_failed', 'Search is temporarily unavailable. Try again.', 'server_error')
  } finally {
    clearTimeout(hedgeTimer)
    for (const attempt of attempts) attempt.controller.abort()
    await Promise.all(attempts.map(async ({ result }) => {
      const completed = await result.catch(() => undefined)
      if (completed?.status === 'results' && completed.reservationId && completed.reservationId !== settled) {
        await releaseSearchBudget(request, timer, completed.data.provider, completed.reservationId)
      }
    }))
  }
}

export function registerSearchRoutes(app: FastifyInstance) {
  let openverseRetryAt = 0
  const providerHealth = createProviderHealth(Date.now, redis)
  const serpCache = createSearchCache<SerpResponse>(redis)
  const placesCache = createSearchCache<PlaceSearchResponse>(redis)
  registerSearchBootstrapRoute(app, searchOrigin, readSearchConfig)
  registerSearchAccountRoute(app, searchUser)
  registerSearchCurrencyRoute(app, searchUser)
  registerSearchWeatherRoute(app, searchUser)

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
    const searchUrl = new URL('/search', searchOrigin()).href
    return reply.type('application/opensearchdescription+xml; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(`<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Pulpo Search</ShortName>
  <Description>Search the web with Pulpo.</Description>
  <InputEncoding>UTF-8</InputEncoding>
  <Url type="text/html" template="${searchUrl}?q={searchTerms}"/>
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
            const held = reservationId
            await flightTimer.time('settleMs', () => settleMeteredBudget({
              reservationId: held, costMicros, type: 'web_search',
              metadata: { provider, category: 'places', resultCount: result.results.length },
            }))
            settled = true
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
      const [settings, preferences] = await timer.time('settingsMs', () => Promise.all([
        readSearchSettings(), input.providers ? null : readSearchPreferenceValues(user.id).then(savedSearchPreferences),
      ]))
      const selected = selectProviders(input, availableWebSearchProviders(settings), preferences)
      if (!selected.length) {
        outcome.outcome = 'unavailable'
        throw new AppError(503, 'search_provider_unavailable', 'No selected search provider is available', 'server_error')
      }
      const providers = selected.filter(provider => {
        const capabilities = providerCapabilities[provider]
        return capabilities.categories.includes(input.category) && input.page <= capabilities.maxPage
      })
      if (!providers.length) {
        outcome.outcome = 'unsupported'
        throw new AppError(400, 'search_not_supported', 'No selected provider supports this search type or page')
      }
      if (filters.matchesNothing) {
        outcome.outcome = 'filtered'
        return { provider: providers[0], results: [] }
      }

      const region = input.region ?? (preferences?.defaultRegion || undefined)?.toUpperCase()
      const safeSearch = input.safeSearch ?? preferences?.safeSearch ?? true
      const limit = input.limit ?? preferences?.limit ?? KAGI_RESULT_LIMIT
      const providerInput: ProviderSearchInput = {
        query: filters.query, limit, page: input.page, category: input.category, region, timeRelative: input.date, safeSearch,
        ...(input.dateRange ? { dateRange: input.dateRange } : {}),
        ...(filters.includeDomains.length ? { includeDomains: filters.includeDomains } : {}),
        ...(filters.excludeDomains.length ? { excludeDomains: filters.excludeDomains } : {}),
      }
      const key = searchCacheKey({
        ...input, kind: 'query', query: filters.query, region, safeSearch, limit, providers,
        expandedImages: input.expandedImages && providers.includes('kagi'),
        includeDomains: filters.includeDomains, excludeDomains: filters.excludeDomains,
      })
      const cacheStarted = performance.now()
      const { data, cached } = await serpCache.get(key, searchCachePolicies[input.category], user.id, signal, (flightSignal, refresh) => executeSerp({
        request, timer: refresh ? new SearchTimer() : timer, settings, input, providers, providerInput,
        filters, providerHealth, userId: user.id, signal: flightSignal, refresh,
      }))
      Object.assign(outcome, { outcome: hasResults(data) ? 'success' : 'empty', provider: data.provider, resultCount: data.results.length })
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
        userId: user.id, kind: 'query', category: input.category, page: input.page, ...outcome, durationMs, timer,
        queryLength: input.query.length, filters: queryFilters(input, filters.explicit),
      })
    }
  })
}
