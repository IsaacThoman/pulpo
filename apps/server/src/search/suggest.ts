import { createHash } from 'node:crypto'
import { z } from 'zod'

export const suggestQuerySchema = z.strictObject({
  q: z.string().trim().min(1).max(200),
  format: z.enum(['pulpo', 'opensearch']).optional(),
  region: z.string().trim().regex(/^[a-z]{2}(?:-[a-z]{2})?$/i).transform(value => value.toLowerCase()).optional(),
})

export interface SearchCache {
  get(key: string): Promise<string | null>
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<unknown>
}

export const searchCache: SearchCache = {
  async get(key) {
    const { redis } = await import('../redis.js')
    return redis.status === 'ready' ? redis.get(key) : null
  },
  async set(key, value, mode, ttl) {
    const { redis } = await import('../redis.js')
    if (redis.status === 'ready') await redis.set(key, value, mode, ttl)
  },
}

export async function beforeDeadline<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  let abort!: () => void
  try {
    const deadline = new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    return await Promise.race([deadline, Promise.resolve().then(operation)])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export async function readSearchCache(cache: SearchCache, key: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(60)
  try {
    const value = await beforeDeadline(() => cache.get(key), signal ? AbortSignal.any([timeout, signal]) : timeout)
    return value ? JSON.parse(value) as unknown : undefined
  } catch {
    return undefined
  }
}

export function writeSearchCache(cache: SearchCache, key: string, value: unknown, ttl: number) {
  return beforeDeadline(() => cache.set(key, JSON.stringify(value), 'EX', ttl),
    AbortSignal.timeout(60)).catch(() => undefined)
}

const suggestionSchema = z.object({
  text: z.string().trim().min(1).max(250),
  kind: z.enum(['query', 'entity']).optional(),
  description: z.string().trim().min(1).max(300).optional(),
})
const suggestionsSchema = z.array(suggestionSchema).max(8)
type Suggestion = z.infer<typeof suggestionSchema>
type SuggestionInput = z.input<typeof suggestQuerySchema>
interface SuggestOptions {
  fetch?: typeof fetch
  cache?: SearchCache
  braveApiKey?: string
}

const SUGGEST_L1_MAX = 2_000
const SUGGEST_TTL_MS = 600_000
const SUGGEST_PEER_GRACE_MS = 80
const l1Cache = new Map<string, { expiresAt: number; suggestions: Suggestion[] }>()
const inFlight = new Map<string, Promise<Suggestion[]>>()
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase()

export function clearSuggestCache() {
  l1Cache.clear()
}

function readL1(key: string): Suggestion[] | undefined {
  const entry = l1Cache.get(key)
  if (!entry) return undefined
  if (entry.expiresAt <= Date.now()) {
    l1Cache.delete(key)
    return undefined
  }
  l1Cache.delete(key)
  l1Cache.set(key, entry)
  return entry.suggestions
}

function writeL1(key: string, suggestions: Suggestion[]) {
  if (!suggestions.length) return
  l1Cache.delete(key)
  l1Cache.set(key, { expiresAt: Date.now() + SUGGEST_TTL_MS, suggestions })
  while (l1Cache.size > SUGGEST_L1_MAX) {
    const oldest = l1Cache.keys().next().value
    if (oldest === undefined) break
    l1Cache.delete(oldest)
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {}
}

async function getJson(fetcher: typeof fetch, endpoint: string, params: Record<string, string>, signal: AbortSignal, key?: string) {
  const url = new URL(endpoint)
  url.search = new URLSearchParams(params).toString()
  return beforeDeadline(async () => {
    const response = await fetcher(url, {
      signal, credentials: 'omit', redirect: 'error',
      headers: { accept: 'application/json', ...(key ? { 'x-subscription-token': key } : {}) },
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return
    }
    return await response.json() as unknown
  }, signal).catch(() => undefined)
}

function mergeSuggestions(...lists: Array<Array<unknown>>) {
  const unique = new Map<string, Suggestion>()
  for (const list of lists) {
    for (const item of list) {
      const parsed = suggestionSchema.safeParse(item)
      if (parsed.success) {
        const key = normalize(parsed.data.text)
        if (!unique.has(key)) unique.set(key, parsed.data)
      }
      if (unique.size === 8) return [...unique.values()]
    }
  }
  return [...unique.values()]
}

function parseBraveSuggestions(raw: unknown) {
  const braveResults = record(raw).results
  return Array.isArray(braveResults)
    ? mergeSuggestions(braveResults.map(item => ({ text: record(item).query, kind: 'query' })))
    : []
}

function parseDuckSuggestions(raw: unknown) {
  const duckResults = Array.isArray(raw) && Array.isArray(raw[1]) ? raw[1] : raw
  return Array.isArray(duckResults)
    ? mergeSuggestions(duckResults.map(item => ({ text: typeof item === 'string' ? item : record(item).phrase, kind: 'query' })))
    : []
}

async function loadSuggestions(query: string, region: string | undefined, key: string, options: SuggestOptions) {
  const deadline = AbortSignal.timeout(800)
  const cache = options.cache ?? searchCache
  const cached = suggestionsSchema.safeParse(await readSearchCache(cache, key, deadline))
  if (cached.success) {
    writeL1(key, cached.data)
    return cached.data
  }
  const fetcher = options.fetch ?? globalThis.fetch
  const braveKey = options.braveApiKey ?? process.env.SEARCH_BRAVE_API_KEY ?? process.env.SEARCH_BRAVE_PLACES_API_KEY
  const [languageOrCountry, localeCountry] = region?.split('-') ?? []
  const country = localeCountry ?? languageOrCountry
  const duckRegion = country && `${country}-${localeCountry ? languageOrCountry : 'en'}`
  let braveItems: Suggestion[] = []
  let duckItems: Suggestion[] = []
  if (braveKey) {
    const primaryController = new AbortController()
    const primary = AbortSignal.any([deadline, AbortSignal.timeout(480), primaryController.signal])
    let graceTimer: NodeJS.Timeout | undefined
    const armGrace = () => {
      if (graceTimer) return
      graceTimer = setTimeout(() => primaryController.abort(), SUGGEST_PEER_GRACE_MS)
    }
    try {
      ;[braveItems, duckItems] = await Promise.all([
        getJson(fetcher, 'https://api.search.brave.com/res/v1/suggest/search', {
          q: query, count: '8', ...(country ? { country } : {}),
        }, primary, braveKey).then(raw => {
          const items = parseBraveSuggestions(raw)
          if (items.length) armGrace()
          return items
        }),
        getJson(fetcher, 'https://duckduckgo.com/ac/', {
          q: query, type: 'list', ...(duckRegion ? { kl: duckRegion } : {}),
        }, primary).then(raw => {
          const items = parseDuckSuggestions(raw)
          if (items.length) armGrace()
          return items
        }),
      ])
    } finally {
      clearTimeout(graceTimer)
    }
  } else {
    const primary = AbortSignal.any([deadline, AbortSignal.timeout(480)])
    duckItems = parseDuckSuggestions(await getJson(fetcher, 'https://duckduckgo.com/ac/', {
      q: query, type: 'list', ...(duckRegion ? { kl: duckRegion } : {}),
    }, primary))
  }
  let result = mergeSuggestions(braveItems, duckItems)
  if (!result.length && !deadline.aborted) {
    const wiki = await getJson(fetcher, 'https://en.wikipedia.org/w/api.php', {
      action: 'opensearch', search: query, limit: '8', format: 'json',
    }, deadline)
    if (Array.isArray(wiki) && Array.isArray(wiki[1])) {
      result = mergeSuggestions(wiki[1].map((text, index) => ({
        text, kind: 'entity', description: Array.isArray(wiki[2]) && wiki[2][index] || undefined,
      })))
    }
  }
  if (result.length) {
    writeL1(key, result)
    void writeSearchCache(cache, key, result, 600)
  }
  return result
}

export async function fetchSearchSuggestions(input: SuggestionInput, options: SuggestOptions = {}) {
  const { q: query, format, region } = suggestQuerySchema.parse(input)
  const hash = createHash('sha256').update(JSON.stringify([normalize(query), region ?? ''])).digest('hex')
  const key = 'search:suggest:v1:' + hash
  const cached = readL1(key)
  let suggestions: Suggestion[]
  if (cached) {
    suggestions = cached
  } else {
    let pending = inFlight.get(key)
    if (!pending) {
      pending = loadSuggestions(query, region, key, options).finally(() => inFlight.delete(key))
      inFlight.set(key, pending)
    }
    suggestions = await pending
  }
  return format === 'opensearch'
    ? [query, suggestions.map(({ text }) => text)] as [string, string[]]
    : { query, suggestions }
}
