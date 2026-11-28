import { createHash } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { AppError } from '../lib/errors.js'
import type { SearchCategory } from '@pulpo/contracts/search'
import type { SearchFreshness } from './engine/types.js'

export interface SearchCacheRedis {
  readonly status: string
  get(key: string): Promise<string | null>
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>
}

interface CachePolicy {
  freshTtlSeconds: number
  staleTtlSeconds: number
}

const mediaPolicy = { freshTtlSeconds: 1800, staleTtlSeconds: 7200 }
export const searchCachePolicies: Record<SearchCategory | 'places', CachePolicy> = {
  web: { freshTtlSeconds: 900, staleTtlSeconds: 3600 },
  news: { freshTtlSeconds: 120, staleTtlSeconds: 600 },
  images: mediaPolicy,
  videos: mediaPolicy,
  podcasts: mediaPolicy,
  academic: mediaPolicy,
  discussions: mediaPolicy,
  places: mediaPolicy,
}

type QueryKey = {
  kind: 'query'
  query: string
  category: SearchCategory
  page: number
  region?: string
  safeSearch: boolean
  date?: string
  dateRange?: { from: string; to: string }
  providers: readonly string[]
  scope?: string
  lens?: { filetype?: 'pdf'; freshness?: SearchFreshness }
  lang?: string
  verbatim?: boolean
  mode?: string
  engine?: string
  includeDomains: readonly string[]
  excludeDomains: readonly string[]
  expandedImages?: boolean
  limit: number
}

type PlacesKey = { kind: 'places'; query: string; location?: string; openNow?: boolean; provider: string }

const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
const domains = (values: readonly string[]) => [...new Set(values.map(normalize))].sort()

export function searchCacheKey(input: QueryKey | PlacesKey): string {
  const preserveExpression = input.kind === 'query' && input.engine === 'orchestrated'
    && (input.verbatim || /"|\b(?:AND|OR|NOT)\b/.test(input.query))
  const query = preserveExpression ? input.query : normalize(input.query)
  const parts: unknown[] = input.kind === 'places'
    ? [input.kind, query, normalize(input.location ?? ''), input.openNow ?? false, input.provider]
    : [input.kind, query, input.category, input.page, input.region?.toUpperCase(), input.safeSearch, input.date,
      input.dateRange?.from, input.dateRange?.to, input.providers, input.scope,
      domains(input.includeDomains), domains(input.excludeDomains), input.expandedImages ?? false, input.limit]
  if (input.kind === 'query' && input.engine) parts.push(input.engine, input.lens, input.lang, input.verbatim, input.mode)
  return 'search:serp:v1:' + createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export async function untilAborted<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let subscription: ReturnType<typeof addAbortListener> | undefined
  const cancelled = new Promise<never>((_, reject) => {
    subscription = addAbortListener(signal, () => reject(signal.reason))
  })
  try {
    return await Promise.race([cancelled, Promise.resolve().then(() => {
      signal.throwIfAborted()
      return run()
    })])
  } finally {
    subscription?.[Symbol.dispose]()
  }
}

interface Payload {
  provider: string
  results: unknown[]
  degraded?: { budget?: true }
  answer?: unknown
  knowledge?: unknown
  podcastShows?: unknown[]
  devCard?: unknown
  discussions?: unknown[]
}

function nonEmpty(data: Payload) {
  return Boolean(data.results.length || data.answer || data.knowledge || data.podcastShows?.length || data.devCard || data.discussions?.length)
}

interface Loaded<T> {
  data: T
  cacheable: boolean
}

interface Flight<T> {
  owner: string
  controller: AbortController
  promise: Promise<T>
  waiters: number
  complete: boolean
  write?: Promise<unknown>
}

export function createSearchCache<T extends Payload>(redis: SearchCacheRedis, { now = Date.now, deadlineMs = 175 } = {}) {
  const flights = new Map<string, Flight<T>>()

  async function read(key: string) {
    if (redis.status !== 'ready') return
    try {
      const raw = await untilAborted(AbortSignal.timeout(deadlineMs), () => redis.get(key))
      if (raw) {
        const entry = JSON.parse(raw) as { fetchedAt: number; data: T } | null
        if (entry && Number.isFinite(entry.fetchedAt) && typeof entry.data?.provider === 'string'
          && Array.isArray(entry.data.results) && !entry.data.degraded && nonEmpty(entry.data)) return entry
      }
    } catch {
      // Redis is optional for serving search requests.
    }
  }

  function start(
    key: string, policy: CachePolicy, owner: string, refresh: boolean,
    load: (signal: AbortSignal, refresh: boolean) => Promise<Loaded<T>>,
  ) {
    const controller = new AbortController()
    const signal = refresh ? AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]) : controller.signal
    const promise = Promise.resolve().then(async () => {
      const { data, cacheable } = await (refresh
        ? untilAborted(signal, () => load(signal, true))
        : load(signal, false))
      if (cacheable && !data.degraded && nonEmpty(data) && !signal.aborted && redis.status === 'ready') {
        flight.write = untilAborted(AbortSignal.timeout(deadlineMs), () => {
          const value = JSON.stringify({ fetchedAt: now(), data })
          return redis.set(key, value, 'EX', policy.staleTtlSeconds)
        }).catch(() => {
          // A failed cache write must not change the search result or its billing.
        })
      }
      if (data.degraded?.budget && flights.get(key) === flight) flights.delete(key)
      flight.complete = true
      return data
    }).catch(error => {
      if (flights.get(key) === flight) flights.delete(key)
      throw error
    })
    const flight: Flight<T> = { owner, controller, promise, waiters: refresh ? 1 : 0, complete: false }
    // Keep the resolved flight joinable while its Redis write is pending.
    void promise.then(() => flight.write, () => undefined).finally(() => {
      if (flights.get(key) === flight) flights.delete(key)
    })
    flights.set(key, flight)
    return flight
  }

  return {
    async get(
      key: string, policy: CachePolicy, userId: string, signal: AbortSignal,
      load: (signal: AbortSignal, refresh: boolean) => Promise<Loaded<T>>,
    ): Promise<{ data: T; cached: boolean }> {
      const entry = await untilAborted(signal, () => read(key))
      const age = entry ? now() - entry.fetchedAt : Infinity
      if (entry && age < policy.staleTtlSeconds * 1000) {
        if (age >= policy.freshTtlSeconds * 1000 && !flights.has(key)) {
          start(key, policy, userId, true, load)
        }
        return { data: entry.data, cached: true }
      }
      for (;;) {
        signal.throwIfAborted()
        const flight = flights.get(key) ?? start(key, policy, userId, false, load)
        flight.waiters += 1
        try {
          const data = await untilAborted(signal, () => flight.promise)
          if (flight.owner !== userId && data.degraded?.budget) continue
          return { data, cached: false }
        } catch (error) {
          // Another account's credit limit or billing hold cannot deny this request.
          if (flight.owner === userId || !(error instanceof AppError) || ![402, 403].includes(error.statusCode)) throw error
        } finally {
          flight.waiters -= 1
          if (flight.waiters === 0 && !flight.complete && flights.get(key) === flight) {
            flights.delete(key)
            flight.controller.abort()
          }
        }
      }
    },
  }
}
