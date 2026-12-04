import { useEffect, useState } from 'react'
import { MAX_QUERY_LENGTH } from './navigation'

const storagePrefix = 'pulpo-search-recents-v1:'
const browserLimit = 20
const accountLimit = 50
const empty: readonly string[] = []

function cleanQuery(value: unknown) {
  if (typeof value !== 'string') return ''
  const query = value.trim()
  return query.length <= MAX_QUERY_LENGTH && !/^!(?:\s+!)*$/.test(query) ? query : ''
}

export function normalizeRecentQueries(values: readonly unknown[], limit = accountLimit): string[] {
  const seen = new Set<string>()
  const queries: string[] = []
  for (const entry of values) {
    const query = cleanQuery(entry)
    const normalized = query.toLowerCase()
    if (!query || seen.has(normalized)) continue
    seen.add(normalized)
    queries.push(query)
    if (queries.length === limit) break
  }
  return queries
}

function readQueries(key: string, fallback = empty): readonly string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? normalizeRecentQueries(value, browserLimit) : empty
  } catch {
    return fallback
  }
}

function writeQueries(key: string, queries: readonly string[]) {
  try {
    if (queries.length) window.localStorage.setItem(key, JSON.stringify(queries))
    else window.localStorage.removeItem(key)
  } catch {
    // Recents can still work in the current tab when storage is blocked.
  }
}

export function matchRecentQueries(queries: readonly string[], value: string) {
  const prefix = value.trim().toLowerCase()
  return queries.filter(query => {
    const normalized = query.toLowerCase()
    return normalized !== prefix && normalized.startsWith(prefix)
  }).slice(0, 6)
}

interface SyncedQueries {
  queries: readonly string[]
  update: (queries: string[]) => void
}

export function useRecentQueries(accountId: string | undefined, enabled: boolean, synced?: SyncedQueries) {
  const key = accountId ? storagePrefix + accountId : null
  const [history, setHistory] = useState<{ key: string; queries: readonly string[] } | null>(null)
  const syncedQueries = synced?.queries
  const recentQueries = !key ? empty : syncedQueries ?? (enabled && history?.key === key ? history.queries : empty)

  useEffect(() => {
    if (!key) return
    if (!enabled) {
      writeQueries(key, empty)
      setHistory(null)
      return
    }
    if (syncedQueries) {
      writeQueries(key, syncedQueries.slice(0, browserLimit))
      setHistory(null)
      return
    }
    const refresh = () => setHistory({ key, queries: readQueries(key) })
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) refresh()
    }
    refresh()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [enabled, key, syncedQueries])

  function rememberQuery(value: string) {
    const query = cleanQuery(value)
    if ((!enabled && !synced) || !key || !query) return
    const previous = synced?.queries ?? readQueries(key, recentQueries)
    const queries = normalizeRecentQueries([query, ...previous], synced ? accountLimit : browserLimit)
    if (enabled) {
      writeQueries(key, queries.slice(0, browserLimit))
      if (!synced) setHistory({ key, queries })
    }
    synced?.update(queries)
  }

  function clearRecentQueries() {
    if (!key) return
    writeQueries(key, empty)
    setHistory({ key, queries: empty })
    synced?.update([])
  }

  return { recentQueries, rememberQuery, clearRecentQueries }
}
