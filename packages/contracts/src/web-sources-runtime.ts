import { isIsoDateTimeString } from './iso-date.js'

export interface WebSource {
  kind: 'snippet' | 'page'
  url: string
  title: string
  excerpt: string
  date?: string | undefined
  retrievedAt: string
}

const HTTP_URL_PREFIX = /^https?:\/\//i
const EMPTY_WEB_SOURCES: ReadonlyMap<string, WebSource> = Object.freeze(new Map<string, WebSource>())
const MAX_TOOL_SOURCES = 20

/** Preserve query strings (often SKU selectors). A page fragment points into the same source. */
export function citationKey(value: string): string {
  try {
    const url = new URL(value)
    url.hash = ''
    return url.href
  } catch { return '' }
}

/** Ignore tool arguments, failures and untrusted model-generated metadata. Prefer a page over a snippet. */
export function responseWebSources(output: readonly unknown[] | undefined): ReadonlyMap<string, WebSource> {
  if (!output?.length) return EMPTY_WEB_SOURCES
  let byUrl: Map<string, WebSource> | undefined
  for (let i = 0; i < output.length; i += 1) {
    const tool = output[i] as Record<string, unknown> | null
    if (
      !tool
      || typeof tool !== 'object'
      || tool.type !== 'pulpo_tool'
      || tool.status !== 'completed'
      || tool.isError
      || !Array.isArray(tool.sources)
      || (tool.tool !== 'web_search' && tool.tool !== 'web_fetch')
    ) continue

    const expectedKind: WebSource['kind'] = tool.tool === 'web_fetch' ? 'page' : 'snippet'
    const limit = Math.min(tool.sources.length, MAX_TOOL_SOURCES)
    for (let j = 0; j < limit; j += 1) {
      const raw = tool.sources[j] as Record<string, unknown> | null
      if (!raw || typeof raw !== 'object') continue
      if (raw.kind !== expectedKind) continue
      const rawUrl = raw.url
      if (typeof rawUrl !== 'string' || rawUrl.length > 4096 || !HTTP_URL_PREFIX.test(rawUrl)) continue
      const title = raw.title
      if (typeof title !== 'string' || title.length === 0 || title.length > 300) continue
      const excerpt = raw.excerpt
      if (typeof excerpt !== 'string' || excerpt.length > 600) continue
      const date = raw.date
      if (date !== undefined && (typeof date !== 'string' || date.length > 80)) continue
      const retrievedAt = raw.retrievedAt
      if (!isIsoDateTimeString(retrievedAt)) continue

      let parsedUrl: URL
      try {
        parsedUrl = new URL(rawUrl)
      } catch {
        continue
      }
      if (!parsedUrl.hostname || parsedUrl.username || parsedUrl.password) continue
      parsedUrl.hash = ''
      const key = parsedUrl.href
      if (!key) continue

      byUrl ??= new Map<string, WebSource>()
      if (!byUrl.has(key) || expectedKind === 'page') {
        const source: WebSource = date !== undefined
          ? { kind: expectedKind, url: rawUrl, title, excerpt, date, retrievedAt }
          : { kind: expectedKind, url: rawUrl, title, excerpt, retrievedAt }
        byUrl.set(key, source)
      }
    }
  }
  return byUrl ?? EMPTY_WEB_SOURCES
}
