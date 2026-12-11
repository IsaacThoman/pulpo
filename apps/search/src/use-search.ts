import { useCallback, useEffect, useRef, useState } from 'react'
import {
  api, SearchApiError, searchFirstPageStorageKey,
  type SearchRequest, type SearchResponse, type SearchStreamPatch,
} from './api'

interface CacheEntry {
  data: SearchResponse
  savedAt: number
  /** How long the search took when it was fetched, in milliseconds. */
  elapsedMs?: number
}

interface Stored extends CacheEntry {
  key: string
  user: string
}

type SearchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: SearchResponse; elapsedMs?: number }
  | { status: 'error'; error: SearchApiError }

const cachedFor = 5 * 60_000
// Matches how long Load more keeps its batches, so a restored search has the first page its batches continue.
const storedFor = 30 * 60_000
const storageKey = searchFirstPageStorageKey
const storedSearches = 5
const maxStoredLength = 200_000

export function applySearchPatch(current: SearchResponse, patch: SearchStreamPatch): SearchResponse {
  let results = patch.results ?? current.results
  if (patch.thumbnails && Object.keys(patch.thumbnails).length > 0) {
    const thumbs = patch.thumbnails
    let changed = false
    const updated = results.map((item, index) => {
      const thumb = (Object.hasOwn(thumbs, item.url) ? thumbs[item.url] : undefined)
        ?? (item.canonicalUrl && Object.hasOwn(thumbs, item.canonicalUrl) ? thumbs[item.canonicalUrl] : undefined)
        ?? (Object.hasOwn(thumbs, String(index)) ? thumbs[String(index)] : undefined)
      if (!thumb || item.thumbnailUrl === thumb) return item
      changed = true
      return { ...item, thumbnailUrl: thumb }
    })
    if (changed) results = updated
  }
  return {
    ...current,
    ...(patch.knowledge !== undefined ? { knowledge: patch.knowledge } : {}),
    ...(patch.devCard !== undefined ? { devCard: patch.devCard } : {}),
    ...(patch.providers !== undefined ? { providers: patch.providers } : {}),
    ...(patch.blended !== undefined ? { blended: patch.blended } : {}),
    ...(patch.hasMore !== undefined ? { hasMore: patch.hasMore } : {}),
    ...(patch.related !== undefined ? { related: patch.related } : {}),
    results,
  }
}

function readFrom(storage: Storage, maxAge: number): Stored[] {
  try {
    const value: unknown = JSON.parse(storage.getItem(storageKey) ?? '[]')
    return Array.isArray(value) ? value.filter((entry): entry is Stored => Boolean(entry) && typeof entry === 'object'
      && typeof entry.key === 'string' && typeof entry.user === 'string' && typeof entry.savedAt === 'number'
      && Date.now() - entry.savedAt < maxAge && Array.isArray(entry.data?.results)) : []
  } catch {
    return []
  }
}

function writeTo(storage: Storage, entries: Stored[]) {
  try {
    storage.setItem(storageKey, JSON.stringify(entries))
    return true
  } catch {
    return false
  }
}

function storeIn(storage: Storage, entry: Stored, maxAge: number) {
  // Only the signed-in account's searches are kept, and a full storage keeps at least the newest one.
  const others = readFrom(storage, maxAge).filter(item => item.key !== entry.key && item.user === entry.user)
  if (!writeTo(storage, [entry, ...others].slice(0, storedSearches))) writeTo(storage, [entry])
}

/** Keeps first pages in sessionStorage (30 min for Back/Reload) and localStorage (5 min across tabs). */
function store(entry: Stored) {
  if (JSON.stringify(entry).length > maxStoredLength) return
  storeIn(window.sessionStorage, entry, storedFor)
  storeIn(window.localStorage, entry, cachedFor)
}

function forgetIn(storage: Storage, key: string, maxAge: number) {
  const entries = readFrom(storage, maxAge)
  if (entries.some(entry => entry.key === key)) writeTo(storage, entries.filter(entry => entry.key !== key))
}

function forget(key: string) {
  forgetIn(window.sessionStorage, key, storedFor)
  forgetIn(window.localStorage, key, cachedFor)
}

/**
 * Runs a search for one account. Results stay in memory and localStorage for a few minutes across tabs;
 * `restore` (reloading or going back) also accepts this tab's saved copy for longer, since the reader
 * is returning to results they already paid for.
 */
export function useSearch(
  userId: string | undefined, search: SearchRequest | null, restore = false, preload?: SearchRequest,
) {
  const cache = useRef(new Map<string, CacheEntry>())
  const restoring = useRef(restore)
  restoring.current = restore
  const [retry, setRetry] = useState(0)
  const [response, setResponse] = useState<{ key: string; value: SearchState }>()
  const normalized = search && userId ? JSON.stringify([userId, JSON.stringify(search)]) : ''
  const serialized = preload ? JSON.stringify(preload) : search ? JSON.stringify(search) : ''
  const key = preload ? `preload:${serialized}` : normalized

  const latest = useRef({ userId, normalized })
  latest.current = { userId, normalized }
  const preloaded = useRef<{ key: string; entry: CacheEntry }>(undefined)
  const prevUserId = useRef(userId)
  useEffect(() => {
    if (prevUserId.current && !userId) {
      cache.current.clear()
      preloaded.current = undefined
    }
    prevUserId.current = userId
  }, [userId])

  const storePreload = useCallback(() => {
    const { userId, normalized } = latest.current
    if (!userId || !normalized || !preloaded.current) return
    const entry = preloaded.current.entry
    cache.current.set(normalized, entry)
    store({ ...entry, key: normalized, user: userId })
    preloaded.current = undefined
  }, [])
  useEffect(() => {
    if (preloaded.current?.key === key) storePreload()
  }, [key, normalized, storePreload])

  useEffect(() => {
    if (!key) return
    const activeUser = latest.current.userId
    const accountKey = latest.current.normalized || key
    const returning = restoring.current
    const fromMemory = cache.current.get(accountKey)
    const existing = (fromMemory && Date.now() - fromMemory.savedAt < (returning ? storedFor : cachedFor) ? fromMemory : undefined)
      ?? (returning && activeUser ? readFrom(window.sessionStorage, storedFor).find(entry => entry.key === accountKey && entry.user === activeUser) : undefined)
      ?? (activeUser ? readFrom(window.localStorage, cachedFor).find(entry => entry.key === accountKey && entry.user === activeUser) : undefined)
    if (existing) {
      setResponse({ key, value: { status: 'success', data: existing.data, elapsedMs: existing.elapsedMs } })
      return
    }
    const controller = new AbortController()
    const input = JSON.parse(serialized) as SearchRequest
    const started = performance.now()
    let currentEntry: CacheEntry | undefined
    const pendingPatches: SearchStreamPatch[] = []

    const persistEntry = (entry: CacheEntry) => {
      if (entry.data.degraded) return
      if (key.startsWith('preload:')) {
        if (latest.current.userId && latest.current.normalized) {
          cache.current.set(latest.current.normalized, entry)
          store({ ...entry, key: latest.current.normalized, user: latest.current.userId })
          if (preloaded.current?.key === key) preloaded.current = undefined
        } else {
          preloaded.current = { key, entry }
        }
      } else if (latest.current.userId) {
        cache.current.set(key, entry)
        store({ ...entry, key, user: latest.current.userId })
      }
    }

    const onUpdate = (patch: SearchStreamPatch) => {
      if (controller.signal.aborted) return
      if (!currentEntry) {
        pendingPatches.push(patch)
        return
      }
      const nextData = applySearchPatch(currentEntry.data, patch)
      currentEntry = { ...currentEntry, data: nextData }
      persistEntry(currentEntry)
      setResponse(previous => (previous?.key === key
        ? { key, value: { status: 'success', data: nextData, elapsedMs: currentEntry?.elapsedMs } }
        : previous))
    }

    let request: Promise<SearchResponse>
    if ('reusable' in input) {
      const { reusable: _reusable, ...fields } = input
      request = api.reusableImages(fields, controller.signal)
    } else {
      request = api.search(input, controller.signal, { onUpdate })
    }
    request.then(initialData => {
      if (controller.signal.aborted) return
      const data = pendingPatches.reduce(applySearchPatch, initialData)
      pendingPatches.length = 0
      const entry: CacheEntry = { data, savedAt: Date.now(), elapsedMs: performance.now() - started }
      currentEntry = entry
      cache.current.delete(accountKey)
      // A search an engine couldn't fully answer isn't kept, so returning to it asks again.
      if (!data.degraded) {
        if (cache.current.size >= 20) {
          const oldest = cache.current.keys().next().value
          if (oldest) cache.current.delete(oldest)
        }
        persistEntry(entry)
      }
      setResponse({ key, value: { status: 'success', data, elapsedMs: entry.elapsedMs } })
    }).catch(error => {
      if (controller.signal.aborted) return
      setResponse({ key, value: { status: 'error', error: error instanceof SearchApiError ? error
        : new SearchApiError('Pulpo Search returned an unexpected response.', 0) } })
    })
    return () => controller.abort()
  }, [key, retry, serialized, storePreload])

  const state: SearchState = key
    ? response?.key === key ? response.value : { status: 'loading' }
    : { status: 'idle' }

  return {
    state,
    refresh: () => {
      cache.current.delete(key)
      if (normalized) cache.current.delete(normalized)
      preloaded.current = undefined
      forget(normalized || key)
      setResponse(undefined)
      setRetry(value => value + 1)
    },
  }
}
