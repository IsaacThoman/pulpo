import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { Agent, fetch as undiciFetch } from 'undici'
import { resultText, resultUrl } from '../../agent/search-results.js'
import { canonicalHost, canonicalUrl, titleTokens, tokenSimilarity } from './canonical.js'
import { cached, requestSignal, untilAborted, type EngineResult, type SearchCache } from './types.js'

const fortyEightHours = 48 * 3_600_000
const stopWords = new Set(['the', 'and', 'are', 'for', 'from', 'has', 'have', 'its', 'of', 'on', 'that', 'their', 'this', 'to', 'was', 'will', 'with'])

/** Keep the highest-ranked lead and attach at most one story from each covering outlet. */
export function clusterNewsResults<T extends EngineResult>(results: readonly T[]): T[] {
  const clusters: Array<{ lead: T; tokens: Set<string>; date: number; outlets: Set<string> }> = []
  for (const result of results) {
    const host = canonicalHost(URL.parse(result.url)?.hostname ?? '')
    const date = Date.parse(result.publishedAt ?? '')
    const tokens = new Set([...titleTokens(result.title)].filter(token => !stopWords.has(token) && token.length > 1))
    const match = host && Number.isFinite(date) && tokens.size >= 2 ? clusters.find(cluster =>
      cluster.tokens.size >= 2 && Math.abs(date - cluster.date) <= fortyEightHours
      && tokenSimilarity(cluster.tokens, tokens) >= 0.42) : undefined
    if (!match) {
      clusters.push({ lead: { ...result }, tokens, date, outlets: new Set([host, ...(result.relatedCoverage ?? []).map(row => row.source)]) })
    } else if (!match.outlets.has(host)) {
      match.outlets.add(host)
      match.lead.relatedCoverage = [...(match.lead.relatedCoverage ?? []), {
        title: result.title, url: result.url, source: host, publishedAt: result.publishedAt, thumbnailUrl: result.thumbnailUrl,
      }]
    } else {
      // Leave distinct articles from the same outlet in the main list.
      clusters.push({ lead: { ...result }, tokens, date, outlets: new Set([host]) })
    }
  }
  return clusters.map(cluster => cluster.lead)
}

const blockedV4 = new BlockList()
for (const [ip, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) blockedV4.addSubnet(ip, prefix)
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const blockedV6 = new BlockList()
for (const [ip, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  blockedV6.addSubnet(ip, prefix, 'ipv6')
}

function publicAddress(address: string): boolean {
  const family = isIP(address)
  return family === 4 ? !blockedV4.check(address)
    : family === 6 && globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6')
}

function publicHttps(value: string): URL | undefined {
  const url = URL.parse(value)
  if (url?.protocol === 'https:' && !url.port && !url.username && !url.password && url.hostname.includes('.')
    && !/^\[|(?:^|\.)(?:localhost|local|localdomain|invalid|internal|lan|test|onion|home\.arpa)\.?$/i.test(url.hostname)
    && !isIP(url.hostname)) return url
}

function metaImage(html: string, url: URL): string | undefined {
  let twitter: string | undefined
  // Ignore apparent meta markup inside scripts, templates, or comments.
  const markup = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
  for (const [tag] of markup.matchAll(/<meta\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = new Map(Array.from(tag.matchAll(/([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/gi),
      match => [match[1]!.toLowerCase(), match[2] ?? match[3] ?? match[4] ?? '']))
    const property = (attrs.get('property') ?? attrs.get('name'))?.toLowerCase()
    if (!property || !['og:image', 'og:image:secure_url', 'twitter:image', 'twitter:image:src'].includes(property)) continue
    const resolved = URL.parse(resultText(attrs.get('content'), 2_048), url)
    if (!attrs.get('content') || !resolved || !publicHttps(resolved.href)) continue
    const image = resultUrl(resolved.href, true)
    if (image && property.startsWith('og:')) return image
    twitter ??= image
  }
  return twitter
}

export interface NewsEnrichmentOptions {
  fetch?: typeof fetch
  cache?: SearchCache
  signal?: AbortSignal
  /** At most this many missing thumbnails among the first stories. Hard-capped at four. */
  maxFetch?: number
  /** Maximum total budget in milliseconds for fetching missing thumbnails. */
  timeoutMs?: number
}

async function findThumbnail(url: URL, signal: AbortSignal, fetcher: typeof fetch | typeof undiciFetch) {
  const addresses = await untilAborted(lookup(url.hostname, { all: true }), signal)
  if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) return undefined
  const pinned = addresses[0]!
  const dispatcher = new Agent({ connect: {
    lookup(_hostname, options, callback) {
      if (options.all) callback(null, [pinned])
      else callback(null, pinned.address, pinned.family)
    },
  } })
  try {
    // Pass the verified address to the connection itself. Redirects would require their own validation.
    const init = { signal, redirect: 'manual' as const, dispatcher, headers: { Accept: 'text/html' } }
    const response = await untilAborted<Awaited<ReturnType<typeof fetcher>>>(fetcher(url, init), signal)
    const reader = response.body?.getReader()
    if (!reader) return undefined
    try {
      if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) return undefined
      const decoder = new TextDecoder()
      let budget = 128 * 1024
      let html = ''
      while (budget > 0) {
        const { done, value } = await untilAborted(reader.read(), signal)
        if (done) break
        html += decoder.decode(value.subarray(0, budget), { stream: true })
        budget -= value.byteLength
        if (/<\/head\s*>|<body\b/i.test(html)) break
      }
      return metaImage((html + decoder.decode()).split(/<\/head\s*>|<body\b/i, 1)[0]!, url) ?? null
    } finally {
      void reader.cancel().catch(() => {})
    }
  } finally {
    void dispatcher.destroy().catch(() => {})
  }
}

/** Fetch and cache head metadata for at most four leading stories with missing thumbnails. */
export async function enrichMissingNewsThumbnails<T extends EngineResult>(results: readonly T[], options: NewsEnrichmentOptions = {}): Promise<T[]> {
  const fetcher = options.fetch ?? undiciFetch
  const cap = Math.max(0, Math.min(4, Math.floor(options.maxFetch ?? 4)))
  const deadline = requestSignal(options.signal, options.timeoutMs ?? 450)
  const jobs = new Map<number, Promise<T>>()
  for (const [index, result] of results.slice(0, 12).entries()) {
    if (jobs.size >= cap || deadline.aborted) break
    if (result.thumbnailUrl || result.imageUrl) continue
    const url = publicHttps(result.url)
    if (!url) continue
    const key = 'search:og:v1:' + canonicalUrl(result.url)
    const work = cached(options.cache, key, 21_600, () => {
      deadline.throwIfAborted()
      return findThumbnail(url, deadline, fetcher)
    }, { negativeTtl: 1_800 })
    jobs.set(index, untilAborted(work, deadline).then(thumbnailUrl =>
      thumbnailUrl && publicHttps(thumbnailUrl) ? { ...result, thumbnailUrl } : result, () => result))
  }
  return Promise.all(results.map((result, index) => jobs.get(index) ?? result))
}
