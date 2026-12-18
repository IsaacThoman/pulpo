import type { SearchSuggestion } from './api'

const suggestCacheMax = 100
const suggestCacheTtlMs = 2 * 60_000
const suggestCache = new Map<string, { rows: SearchSuggestion[]; savedAt: number }>()

export const normalizeSuggestion = (text: string) => text.trim().normalize('NFKC').replace(/\s+/g, ' ').toLowerCase()

export function suggestCacheKey(region: string | undefined, query: string) {
  return (region ?? '') + ':' + normalizeSuggestion(query)
}

export function peekSuggestCache(key: string): SearchSuggestion[] | undefined {
  const entry = suggestCache.get(key)
  if (!entry || Date.now() - entry.savedAt >= suggestCacheTtlMs) return
  return entry.rows
}

export function readSuggestCache(key: string): SearchSuggestion[] | undefined {
  const entry = suggestCache.get(key)
  if (!entry) return
  if (Date.now() - entry.savedAt >= suggestCacheTtlMs) {
    suggestCache.delete(key)
    return
  }
  suggestCache.delete(key)
  suggestCache.set(key, entry)
  return entry.rows
}

export function writeSuggestCache(key: string, rows: SearchSuggestion[]) {
  suggestCache.delete(key)
  if (suggestCache.size >= suggestCacheMax) {
    const oldest = suggestCache.keys().next().value
    if (oldest !== undefined) suggestCache.delete(oldest)
  }
  suggestCache.set(key, { rows, savedAt: Date.now() })
}

export function clearSuggestCache() {
  suggestCache.clear()
}
