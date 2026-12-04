import { resolveBang, type CustomBang } from './bang-resolver'

export const defaultOrigin = 'https://search.pulpo.baby'
const loopbacks = new Set(['localhost', '127.0.0.1', '[::1]'])

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

export function parseOrigin(value: string): URL | null {
  const url = parseUrl(value.trim())
  if (!url || url.username || url.password || url.pathname !== '/' || url.href !== url.origin + '/') return null
  if (url.protocol === 'https:' || (url.protocol === 'http:' && loopbacks.has(url.hostname))) return url
  return null
}

export function hostPattern(origin: URL): string {
  return origin.protocol + '//' + origin.hostname + '/*'
}

export function searchUrl(origin: string, query: string): URL {
  const url = new URL('/search', origin)
  url.searchParams.set('q', query)
  return url
}

export function destinationUrl(origin: string, query: string, bangs: readonly CustomBang[]): string {
  return resolveBang(query, bangs)?.url ?? searchUrl(origin, query).href
}

export function bangNavigationRule(origin: string, redirectPage: string) {
  const escaped = origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return {
    id: 1,
    action: { type: 'redirect' as const, redirect: { regexSubstitution: redirectPage + '#\\1' } },
    condition: {
      // An unrecognized bang returns to /search with q after the bypass parameter.
      regexFilter: `^(${escaped}/search\\?q=[^&#]*(!|%21)[^#]*)$`,
      isUrlFilterCaseSensitive: true,
      resourceTypes: ['main_frame'] as const,
      requestMethods: ['get'] as const,
    },
  }
}

export function redirectedSearch(fragment: string, origin: string): URL | null {
  const url = parseUrl(fragment.slice(1))
  if (url?.origin === origin && !url.username && !url.password && url.pathname === '/search'
    && url.search.startsWith('?q=')) return url
  return null
}

export function bypassBangRule(url: URL): string {
  url.search = '?pulpo-extension=1&' + url.search.slice(1)
  return url.href
}
