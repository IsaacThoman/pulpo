import { isSearchFaviconHost } from '@pulpo/contracts/search'

export interface SearchFavicon {
  type: string
  data: Buffer
}

const maxBytes = 64 * 1024
const timeoutMs = 1500
const defaultHedgeDelayMs = 350
const hitTtl = 24 * 60 * 60 * 1000
const missTtl = 60 * 60 * 1000
// Timeouts and network errors are likely transient, so they retry sooner than a real 404.
const errorTtl = 5 * 60 * 1000
const maxEntries = 4000
const maxCacheBytes = 16 * 1024 * 1024
const imageTypes = new Set(['image/x-icon', 'image/vnd.microsoft.icon', 'image/png', 'image/jpeg', 'image/webp', 'image/gif'])

// Both sources are fetched server side, so neither sees the searcher's IP. gstatic returns a small
// 32px PNG (a 16px icon at 2x) and 404s unknown domains; DuckDuckGo covers what it misses.
const sources = [
  (host: string) => 'https://t1.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://' + host + '&size=32',
  (host: string) => 'https://icons.duckduckgo.com/ip3/' + host + '.ico',
]

type Result = SearchFavicon | 'miss' | 'error'

// Looks up the global lazily so tests that stub fetch after import still reach the stub.
export function createSearchFaviconFetcher(
  fetcher: typeof fetch = (input, init) => fetch(input, init),
  now = Date.now,
  { hedgeDelayMs = defaultHedgeDelayMs } = {},
) {
  const cache = new Map<string, { icon: SearchFavicon | null, expires: number }>()
  const pending = new Map<string, Promise<SearchFavicon | null>>()
  let cacheBytes = 0

  const remove = (host: string) => {
    const entry = cache.get(host)
    if (!entry) return
    cache.delete(host)
    cacheBytes -= entry.icon?.data.byteLength ?? 0
  }

  const store = (host: string, icon: SearchFavicon | null, ttl: number) => {
    remove(host)
    cache.set(host, { icon, expires: now() + ttl })
    cacheBytes += icon?.data.byteLength ?? 0
    for (const oldest of cache.keys()) {
      if (cache.size <= maxEntries && cacheBytes <= maxCacheBytes) break
      remove(oldest)
    }
  }

  async function load(url: string, controller: AbortController): Promise<Result> {
    try {
      const response = await fetcher(url, {
        redirect: 'error',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
        headers: { accept: 'image/*' },
      })
      const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (!response.ok || !type || !imageTypes.has(type) || Number(response.headers.get('content-length')) > maxBytes || !response.body) {
        await response.body?.cancel()
        return 'miss'
      }
      const reader = response.body.getReader()
      const parts: Uint8Array[] = []
      let size = 0
      while (true) {
        if (controller.signal.aborted) {
          await reader.cancel()
          return 'error'
        }
        const next = await reader.read()
        if (next.done) break
        size += next.value.byteLength
        if (size > maxBytes) {
          await reader.cancel()
          return 'miss'
        }
        parts.push(next.value)
      }
      return size ? { type, data: Buffer.concat(parts, size) } : 'miss'
    } catch {
      return 'error'
    }
  }

  async function resolve(host: string): Promise<SearchFavicon | null> {
    const primaryController = new AbortController()
    const hedgeController = new AbortController()
    const primary = load(sources[0]!(host), primaryController)

    let timer: ReturnType<typeof setTimeout> | undefined
    const hedged = await new Promise<{ kind: 'primary'; result: Result } | { kind: 'hedge' }>(resolveRace => {
      timer = setTimeout(() => resolveRace({ kind: 'hedge' }), hedgeDelayMs)
      void primary.then(result => {
        clearTimeout(timer)
        resolveRace({ kind: 'primary', result })
      })
    })
    clearTimeout(timer)

    if (hedged.kind === 'primary') {
      if (typeof hedged.result === 'object') {
        store(host, hedged.result, hitTtl)
        return hedged.result
      }
      const fallback = await load(sources[1]!(host), hedgeController)
      if (typeof fallback === 'object') {
        store(host, fallback, hitTtl)
        return fallback
      }
      const failed = hedged.result === 'error' || fallback === 'error'
      store(host, null, failed ? errorTtl : missTtl)
      return null
    }

    // Primary did not settle within hedgeDelayMs: race DuckDuckGo in parallel and abort the loser.
    const hedge = load(sources[1]!(host), hedgeController)
    return await new Promise<SearchFavicon | null>(done => {
      let settled = false
      let failed = false
      let remaining = 2

      const onResult = (result: Result, other: AbortController) => {
        if (settled) return
        if (typeof result === 'object') {
          settled = true
          other.abort()
          store(host, result, hitTtl)
          done(result)
          return
        }
        failed ||= result === 'error'
        remaining -= 1
        if (remaining === 0) {
          settled = true
          store(host, null, failed ? errorTtl : missTtl)
          done(null)
        }
      }

      void primary.then(result => onResult(result, hedgeController))
      void hedge.then(result => onResult(result, primaryController))
    })
  }

  return function fetchSearchFavicon(host: string): Promise<SearchFavicon | null> {
    if (!isSearchFaviconHost(host)) return Promise.resolve(null)
    const cached = cache.get(host)
    if (cached && cached.expires > now()) {
      // Re-insert so Map order tracks recency for LRU eviction.
      cache.delete(host)
      cache.set(host, cached)
      return Promise.resolve(cached.icon)
    }
    const inflight = pending.get(host)
    if (inflight) return inflight
    const promise = resolve(host).finally(() => pending.delete(host))
    pending.set(host, promise)
    return promise
  }
}

export const fetchSearchFavicon = createSearchFaviconFetcher()
