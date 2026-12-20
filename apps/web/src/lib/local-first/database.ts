import Dexie, { type EntityTable } from 'dexie'
import { clearDocCaches } from './doc-cache'
import type { PersistedClient, Persister } from '@tanstack/react-query-persist-client'
import { fitChatToBytes, MAX_PERSISTED_CHAT_DETAIL_BYTES } from './chat-cache-policy'
import { createPersistenceQueue } from './persistence-queue'
import { chatDataPrefix, restoreQueryCache, splitQueryCache, type StoredQueryClient } from './query-cache-records'
import { queryClient } from '../query-client'
import { runtimeAccountKey, runtimeInstanceUrl, isDesktopRuntime } from '../runtime'

const DEFAULT_MAX_LOCAL_CHATS = 50
const RESPONSE_CURSOR_TTL_MS = 24 * 60 * 60 * 1_000

function queryCacheKey(): string {
  return isDesktopRuntime() ? `query-cache-v3:${runtimeInstanceUrl()}` : 'query-cache-v3'
}

export function localAccountKey(userId: string): string {
  return userId.includes('|') ? userId : runtimeAccountKey(userId)
}

interface KeyValueRow {
  key: string
  value: unknown
  updatedAt: number
}

export interface OutboxMutation {
  id: string
  userId: string
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  path: string
  body?: unknown
  idempotencyKey: string
  createdAt: number
  attempts: number
  nextAttemptAt: number
  lastError?: string
}

export interface ResponseCursorRow {
  id: string
  tabId: string
  responseId: string
  sequence: number
  updatedAt: number
}

export interface DraftRow {
  id: string
  userId: string
  chatId: string
  content: string
  attachments?: unknown[]
  updatedAt: number
}

export interface CachedAttachmentRow {
  id: string
  userId: string
  originalName: string
  mimeType: string
  sizeBytes: number
  blob: Blob
  lastAccessed: number
}

class PulpoLocalDatabase extends Dexie {
  kv!: EntityTable<KeyValueRow, 'key'>
  outbox!: EntityTable<OutboxMutation, 'id'>
  responseCursors!: EntityTable<ResponseCursorRow, 'id'>
  drafts!: EntityTable<DraftRow, 'id'>
  attachmentBlobs!: EntityTable<CachedAttachmentRow, 'id'>

  constructor() {
    super('pulpo-local-v1')
    this.version(1).stores({
      kv: '&key, updatedAt',
      outbox: '&id, [userId+nextAttemptAt], createdAt',
      responseCursors: '&id, [tabId+responseId], updatedAt',
      drafts: '&id, [userId+chatId], updatedAt',
    })
    this.version(2).stores({
      kv: '&key, updatedAt',
      outbox: '&id, userId, [userId+nextAttemptAt], createdAt',
      responseCursors: '&id, tabId, [tabId+responseId], updatedAt',
      drafts: '&id, userId, [userId+chatId], updatedAt',
    })
    this.version(3).stores({
      kv: '&key, updatedAt',
      outbox: '&id, userId, [userId+nextAttemptAt], createdAt',
      responseCursors: '&id, tabId, [tabId+responseId], updatedAt',
      drafts: '&id, userId, [userId+chatId], updatedAt',
      attachmentBlobs: '&id, userId, [userId+lastAccessed], lastAccessed',
    })
    // Desktop stores the instance-qualified account key in the userId field.
    // Existing browser rows intentionally keep their user ID as the account key.
    this.version(4).stores({
      kv: '&key, updatedAt',
      outbox: '&id, userId, [userId+nextAttemptAt], createdAt',
      responseCursors: '&id, tabId, [tabId+responseId], updatedAt',
      drafts: '&id, userId, [userId+chatId], updatedAt',
      attachmentBlobs: '&id, userId, [userId+lastAccessed], lastAccessed',
    })
  }
}

export const localDb = new PulpoLocalDatabase()

/**
 * WeakRef-backed tracking of persisted chat records so unchanged objects skip redundant IDB
 * writes without retaining strong references to evicted response bodies in JS memory.
 */
class WeakPersistedDataIndex {
  private readonly entries = new Map<string, WeakRef<object> | { primitive: unknown }>()

  has(key: string): boolean {
    const entry = this.entries.get(key)
    if (!entry) return false
    if (entry instanceof WeakRef) {
      if (entry.deref() === undefined) {
        this.entries.delete(key)
        return false
      }
      return true
    }
    return true
  }

  get(key: string): unknown {
    const entry = this.entries.get(key)
    if (!entry) return undefined
    if (entry instanceof WeakRef) {
      const value = entry.deref()
      if (value === undefined) this.entries.delete(key)
      return value
    }
    return entry.primitive
  }

  set(key: string, value: unknown): void {
    if (value !== null && typeof value === 'object') {
      this.entries.set(key, new WeakRef(value))
    } else {
      this.entries.set(key, { primitive: value })
    }
  }

  replaceAll(data: ReadonlyMap<string, unknown>, preservedKeys?: ReadonlySet<string>): void {
    const next = new Map<string, WeakRef<object> | { primitive: unknown }>()
    if (preservedKeys) {
      for (const key of preservedKeys) {
        const existing = this.entries.get(key)
        if (existing) next.set(key, existing)
      }
    }
    for (const [key, value] of data) {
      next.set(key, value !== null && typeof value === 'object' ? new WeakRef(value) : { primitive: value })
    }
    this.entries.clear()
    for (const [key, entry] of next) this.entries.set(key, entry)
  }

  clear(): void {
    this.entries.clear()
  }

  asReadonlyMap(): ReadonlyMap<string, unknown> {
    return this as unknown as ReadonlyMap<string, unknown>
  }
}

interface DeferredChatEntry {
  query: StoredQueryClient['clientState']['queries'][number]
  dataKey: string
  responseKeys?: string[]
  bytes?: number
}

type StoredQueryClientWithBytes = StoredQueryClient & { chatDataBytes?: Record<string, number> }

const writtenChatData = new WeakPersistedDataIndex()
const deferredChats = new Map<string, DeferredChatEntry>()
const persistedChatEntries = new Map<string, DeferredChatEntry>()
const discardedDeferredChats = new Set<string>()
const cleanedLegacyCacheKeys = new Set<string>()
const persistenceFlushedListeners = new Set<() => void>()
let deferredCacheKey: string | null = null
let hydratingFromDisk = 0
let streamingActiveCheck: (() => boolean) | null = null
let localChatLimitReader: (() => number) | null = null
let deferredPersistClient: { key: string; client: PersistedClient } | null = null

/** Registers a predicate that tells persistence when a response is actively streaming so IDB writes wait for idle/completion. */
export function registerStreamingPersistenceGuard(isStreaming: () => boolean): void {
  streamingActiveCheck = isStreaming
}

/** Registers a synchronous reader for the user's configured local chat limit. */
export function registerLocalChatLimitReader(readLimit: () => number): void {
  localChatLimitReader = readLimit
}

/** Registers a listener invoked after a query-cache persistence flush commits to IndexedDB. */
export function onQueryPersistenceFlushed(listener: () => void): () => void {
  persistenceFlushedListeners.add(listener)
  return () => { persistenceFlushedListeners.delete(listener) }
}

/** Flushes any query-cache snapshot that was deferred while a response was streaming. */
export function flushDeferredStreamingPersistence(): void {
  if (!deferredPersistClient) return
  const next = deferredPersistClient
  deferredPersistClient = null
  persistenceQueue.schedule(next)
}

function resetDeferredCacheState(): void {
  deferredChats.clear()
  persistedChatEntries.clear()
  discardedDeferredChats.clear()
  deferredCacheKey = null
}

function deferredChatIdentity(userId: string, chatId: string): string {
  return `${userId}\0${chatId}`
}

function estimateDeferredEntryBytes(entry: DeferredChatEntry): number {
  return 2_048 + (entry.responseKeys?.length ?? 0) * 4_096
}

/** Cancels pending on-demand hydration for permanently deleted chats and returns their persisted KV keys to delete. */
export function discardDeferredChats(userId: string, chatIds: Iterable<string>): string[] {
  const idSet = new Set(chatIds)
  if (idSet.size === 0) return []
  for (const chatId of idSet) discardedDeferredChats.add(deferredChatIdentity(userId, chatId))
  const keysToDelete = new Set<string>()
  for (const map of [deferredChats, persistedChatEntries]) {
    for (const [queryHash, entry] of map) {
      if (
        entry.query.queryKey[0] === 'chat'
        && entry.query.queryKey[1] === userId
        && typeof entry.query.queryKey[2] === 'string'
        && idSet.has(entry.query.queryKey[2])
      ) {
        map.delete(queryHash)
        keysToDelete.add(entry.dataKey)
        if (entry.responseKeys) {
          for (const responseKey of entry.responseKeys) keysToDelete.add(responseKey)
        }
      }
    }
  }
  return [...keysToDelete]
}

/**
 * Parks an already-persisted inactive chat query back into `deferredChats` and removes it from
 * in-memory React Query RAM without triggering a disk rewrite. Returns true if evicted.
 */
export function evictCachedChatToDisk(queryHash: string, queryKey: readonly unknown[], dataUpdatedAt: number): boolean {
  const key = queryCacheKey()
  if (deferredCacheKey !== key) return false
  const persisted = persistedChatEntries.get(queryHash)
  if (!persisted || persisted.query.state.dataUpdatedAt < dataUpdatedAt) return false
  deferredChats.set(queryHash, persisted)
  hydratingFromDisk += 1
  try {
    queryClient.removeQueries({ queryKey, exact: true })
  } finally {
    hydratingFromDisk -= 1
  }
  return true
}

function activeRouteChatId(): string | undefined {
  if (typeof window === 'undefined') return undefined
  return /^\/c\/([^/]+)/.exec(window.location.pathname)?.[1]
}

async function hydrateDeferredEntry(queryHash: string, entry: DeferredChatEntry): Promise<void> {
  const expectedCacheKey = deferredCacheKey
  const chatIdentity = entry.query.queryKey[0] === 'chat'
    && typeof entry.query.queryKey[1] === 'string'
    && typeof entry.query.queryKey[2] === 'string'
    ? deferredChatIdentity(entry.query.queryKey[1], entry.query.queryKey[2])
    : null
  deferredChats.delete(queryHash)
  if (chatIdentity && discardedDeferredChats.has(chatIdentity)) return
  // Don't overwrite fresher data that already arrived from the network.
  if (queryClient.getQueryData(entry.query.queryKey) !== undefined) return
  const keys = [entry.dataKey, ...(entry.responseKeys ?? [])]
  const records = await localDb.kv.bulkGet(keys)
  // Abort if the cache was reset or the chat was permanently deleted while reading from IDB.
  if (deferredCacheKey !== expectedCacheKey) return
  if (chatIdentity && discardedDeferredChats.has(chatIdentity)) return
  const recordMap = new Map(records.flatMap((record) => record ? [[record.key, record.value] as const] : []))
  if (!recordMap.has(entry.dataKey)) return
  if (entry.responseKeys?.some((responseKey) => !recordMap.has(responseKey))) return
  const body = entry.responseKeys
    ? { ...(recordMap.get(entry.dataKey) as object), responses: entry.responseKeys.map((responseKey) => recordMap.get(responseKey)) }
    : recordMap.get(entry.dataKey)
  for (const [recordKey, value] of recordMap) writtenChatData.set(recordKey, value)
  if (queryClient.getQueryData(entry.query.queryKey) === undefined) {
    hydratingFromDisk += 1
    try {
      queryClient.setQueryData(entry.query.queryKey, body, { updatedAt: entry.query.state.dataUpdatedAt })
    } finally {
      hydratingFromDisk -= 1
    }
  }
}

/** Immediately hydrates a single chat from IndexedDB on demand when opened or prefetched. */
export async function hydrateCachedChat(userId: string | undefined, chatId: string | undefined): Promise<void> {
  if (!userId || !chatId || deferredChats.size === 0) return
  for (const [queryHash, entry] of deferredChats) {
    if (entry.query.queryKey[0] === 'chat' && entry.query.queryKey[1] === userId && entry.query.queryKey[2] === chatId) {
      await hydrateDeferredEntry(queryHash, entry)
      return
    }
  }
}

/** Removes stale streaming cursor records left behind by closed tabs. */
export async function pruneStaleResponseCursors(maxAgeMs = RESPONSE_CURSOR_TTL_MS): Promise<void> {
  const cutoff = Date.now() - maxAgeMs
  await localDb.responseCursors.where('updatedAt').below(cutoff).delete().catch(() => undefined)
}

function clampLocalChatLimit(value: unknown): number {
  const configured = Number(value)
  return Number.isFinite(configured) ? Math.min(500, Math.max(0, Math.floor(configured))) : DEFAULT_MAX_LOCAL_CHATS
}

async function readMaxLocalChats(): Promise<number> {
  if (localChatLimitReader) return clampLocalChatLimit(localChatLimitReader())
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      const { useSettings } = await import('@/stores/settings')
      localChatLimitReader = () => useSettings.getState().localChatLimit
      return clampLocalChatLimit(localChatLimitReader())
    } catch {
      return DEFAULT_MAX_LOCAL_CHATS
    }
  }
  return DEFAULT_MAX_LOCAL_CHATS
}

function trimCombinedChatQueries(
  client: PersistedClient,
  key: string,
  maxLocalChats: number,
): {
  trimmedClient: PersistedClient
  keptDeferred: Map<string, DeferredChatEntry>
  evictedDeferredHashes: string[]
  retainedBytes: Record<string, number>
} {
  const queries = client.clientState.queries
  const liveChatHashes = new Set<string>()

  type Candidate =
    | { kind: 'live'; queryHash: string; updatedAt: number; query: PersistedClient['clientState']['queries'][number] }
    | { kind: 'deferred'; queryHash: string; updatedAt: number; entry: DeferredChatEntry }

  const candidates: Candidate[] = []
  for (const query of queries) {
    if (query.queryKey[0] === 'chat' && typeof query.queryKey[2] === 'string') {
      liveChatHashes.add(query.queryHash)
      candidates.push({ kind: 'live', queryHash: query.queryHash, updatedAt: query.state.dataUpdatedAt, query })
    }
  }
  const deferredCandidates: string[] = []
  if (deferredCacheKey === key && deferredChats.size > 0) {
    for (const [hash, entry] of deferredChats) {
      if (liveChatHashes.has(hash)) continue
      const chatIdentity = entry.query.queryKey[0] === 'chat'
        && typeof entry.query.queryKey[1] === 'string'
        && typeof entry.query.queryKey[2] === 'string'
        ? deferredChatIdentity(entry.query.queryKey[1], entry.query.queryKey[2])
        : null
      if (chatIdentity && discardedDeferredChats.has(chatIdentity)) continue
      deferredCandidates.push(hash)
      candidates.push({ kind: 'deferred', queryHash: hash, updatedAt: entry.query.state.dataUpdatedAt, entry })
    }
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt)

  let remaining = MAX_PERSISTED_CHAT_DETAIL_BYTES
  let count = 0
  const retainedLive = new Map<string, unknown>()
  const keptDeferred = new Map<string, DeferredChatEntry>()
  const retainedBytes: Record<string, number> = {}

  for (const candidate of candidates) {
    if (count >= maxLocalChats) break
    if (candidate.kind === 'live') {
      const fitted = fitChatToBytes(candidate.query.state.data, remaining)
      if (!fitted) continue
      retainedLive.set(candidate.queryHash, fitted.data)
      retainedBytes[candidate.queryHash] = fitted.bytes
      remaining -= fitted.bytes
      count += 1
    } else {
      const estimatedBytes = candidate.entry.bytes ?? estimateDeferredEntryBytes(candidate.entry)
      if (estimatedBytes > remaining) continue
      keptDeferred.set(candidate.queryHash, candidate.entry.bytes === estimatedBytes ? candidate.entry : { ...candidate.entry, bytes: estimatedBytes })
      retainedBytes[candidate.queryHash] = estimatedBytes
      remaining -= estimatedBytes
      count += 1
    }
  }

  const evictedDeferredHashes = deferredCandidates.filter((hash) => !keptDeferred.has(hash))
  const trimmedClient: PersistedClient = {
    ...client,
    clientState: {
      ...client.clientState,
      queries: queries.flatMap((query) => {
        if (query.queryKey[0] === 'admin') return []
        if (query.queryKey[0] !== 'chat' || typeof query.queryKey[2] !== 'string') return [query]
        return retainedLive.has(query.queryHash)
          ? [{ ...query, state: { ...query.state, data: retainedLive.get(query.queryHash) } }]
          : []
      }),
    },
  }
  return { trimmedClient, keptDeferred, evictedDeferredHashes, retainedBytes }
}

const reportPersistenceError = (error: unknown) => console.warn('Unable to persist the local query cache', error)
const persistenceQueue = createPersistenceQueue<{ key: string; client: PersistedClient }>(async ({ key, client }) => {
  const maxLocalChats = await readMaxLocalChats()
  const { trimmedClient, keptDeferred, evictedDeferredHashes, retainedBytes } = trimCombinedChatQueries(client, key, maxLocalChats)
  const plan = splitQueryCache(trimmedClient, key, writtenChatData.asReadonlyMap())
  const preservedKeys = new Set<string>()
  if (keptDeferred.size > 0) {
    const extraQueries = []
    const extraDataKeys: Record<string, string> = {}
    const extraResponseKeys: Record<string, string[]> = {}
    for (const [hash, entry] of keptDeferred) {
      extraQueries.push(entry.query)
      extraDataKeys[hash] = entry.dataKey
      preservedKeys.add(entry.dataKey)
      if (entry.responseKeys) {
        extraResponseKeys[hash] = entry.responseKeys
        for (const responseKey of entry.responseKeys) preservedKeys.add(responseKey)
      }
    }
    plan.envelope.clientState.queries = [...plan.envelope.clientState.queries, ...extraQueries]
    plan.envelope.chatDataKeys = { ...(plan.envelope.chatDataKeys ?? {}), ...extraDataKeys }
    plan.envelope.chatResponseKeys = { ...(plan.envelope.chatResponseKeys ?? {}), ...extraResponseKeys }
  }
  const envelopeToStore: StoredQueryClientWithBytes = {
    ...plan.envelope,
    chatDataBytes: retainedBytes,
  }
  const shouldCleanLegacy = !cleanedLegacyCacheKeys.has(key)
  const updatedAt = Date.now()
  await localDb.transaction('rw', localDb.kv, async () => {
    const oldKeys = await localDb.kv.where('key').startsWith(chatDataPrefix(key)).primaryKeys()
    const removed = oldKeys.filter((oldKey) => !plan.data.has(oldKey) && !preservedKeys.has(oldKey))
    if (removed.length) await localDb.kv.bulkDelete(removed)
    await localDb.kv.bulkPut([
      ...[...plan.changed].map(([recordKey, value]) => ({ key: recordKey, value, updatedAt })),
      { key, value: envelopeToStore, updatedAt },
    ])
    if (shouldCleanLegacy) {
      for (const version of ['v1', 'v2']) {
        const legacy = key.replace('query-cache-v3', `query-cache-${version}`)
        await localDb.kv.delete(legacy)
        await localDb.kv.where('key').startsWith(chatDataPrefix(legacy)).delete()
      }
    }
  })
  if (shouldCleanLegacy) cleanedLegacyCacheKeys.add(key)
  // Drop deferred entries that were evicted by count/byte caps during this flush.
  for (const hash of evictedDeferredHashes) deferredChats.delete(hash)
  // Refresh the lightweight persisted index so inactive chat queries can be parked back to disk safely.
  deferredCacheKey = key
  persistedChatEntries.clear()
  for (const query of envelopeToStore.clientState.queries) {
    const dataKey = envelopeToStore.chatDataKeys?.[query.queryHash]
    if (!dataKey) continue
    persistedChatEntries.set(query.queryHash, {
      query,
      dataKey,
      responseKeys: envelopeToStore.chatResponseKeys?.[query.queryHash],
      bytes: retainedBytes[query.queryHash],
    })
  }
  // Only remember identities after the atomic write succeeds (via WeakRefs so evicted bodies GC).
  writtenChatData.replaceAll(plan.data, preservedKeys)
  for (const listener of persistenceFlushedListeners) {
    try { listener() } catch { /* listeners are best-effort */ }
  }
}, reportPersistenceError)

export function flushQueryPersistence(): Promise<void> {
  if (deferredPersistClient) {
    const next = deferredPersistClient
    deferredPersistClient = null
    persistenceQueue.schedule(next)
  }
  return persistenceQueue.flush().catch(reportPersistenceError)
}

export const indexedDbPersister: Persister = {
  persistClient: (client) => {
    // Suppress redundant disk writes triggered while hydrating or parking already-persisted chats.
    if (hydratingFromDisk > 0) return
    const item = { key: queryCacheKey(), client }
    // Avoid 1 Hz full cache serialization stalls while tokens are actively streaming; flush on stream end or pagehide.
    if (streamingActiveCheck?.()) {
      deferredPersistClient = item
      return
    }
    deferredPersistClient = null
    persistenceQueue.schedule(item)
  },
  restoreClient: async () => {
    resetDeferredCacheState()
    void pruneStaleResponseCursors()
    const key = queryCacheKey()
    const row = await localDb.kv.get(key) ?? await localDb.kv.get(key.replace('query-cache-v3', 'query-cache-v2')) ?? await localDb.kv.get(key.replace('query-cache-v3', 'query-cache-v1'))
    if (!row) return undefined
    const stored = row.value as StoredQueryClientWithBytes
    const { chatDataBytes, ...client } = stored
    if (!client.chatDataKeys) return restoreQueryCache(client, new Map())

    // Only hydrate the lightweight envelope + the active route's chat at startup; other cached
    // chats stay on disk in `deferredChats` and hydrate strictly on demand via `hydrateCachedChat`.
    const routeChatId = activeRouteChatId()
    const immediateKeys: string[] = []
    const immediateQueries: StoredQueryClient['clientState']['queries'] = []
    const immediateDataKeys: Record<string, string> = {}
    const immediateResponseKeys: Record<string, string[]> = {}

    for (const query of client.clientState.queries) {
      const dataKey = client.chatDataKeys[query.queryHash]
      if (!dataKey) {
        immediateQueries.push(query)
        continue
      }
      const responseKeys = client.chatResponseKeys?.[query.queryHash]
      const entry: DeferredChatEntry = {
        query,
        dataKey,
        responseKeys,
        bytes: chatDataBytes?.[query.queryHash],
      }
      persistedChatEntries.set(query.queryHash, entry)
      if (routeChatId && query.queryKey[0] === 'chat' && query.queryKey[2] === routeChatId) {
        immediateQueries.push(query)
        immediateDataKeys[query.queryHash] = dataKey
        immediateKeys.push(dataKey)
        if (responseKeys) {
          immediateResponseKeys[query.queryHash] = responseKeys
          immediateKeys.push(...responseKeys)
        }
      } else {
        deferredChats.set(query.queryHash, entry)
      }
    }

    const records = immediateKeys.length > 0 ? await localDb.kv.bulkGet(immediateKeys) : []
    const immediateMap = new Map(records.flatMap((record) => record ? [[record.key, record.value] as const] : []))
    writtenChatData.replaceAll(immediateMap)
    deferredCacheKey = key

    return restoreQueryCache({
      ...client,
      clientState: { ...client.clientState, queries: immediateQueries },
      chatDataKeys: immediateDataKeys,
      chatResponseKeys: immediateResponseKeys,
    }, immediateMap)
  },
  removeClient: async () => {
    const key = queryCacheKey()
    resetDeferredCacheState()
    cleanedLegacyCacheKeys.delete(key)
    deferredPersistClient = null
    await persistenceQueue.cancel()
    await localDb.transaction('rw', localDb.kv, async () => {
      for (const version of ['v1', 'v2', 'v3']) {
        const versionKey = key.replace('query-cache-v3', `query-cache-${version}`)
        await localDb.kv.delete(versionKey)
        await localDb.kv.where('key').startsWith(chatDataPrefix(versionKey)).delete()
      }
    })
    writtenChatData.clear()
  },
}

export async function clearLocalUserData(userId: string): Promise<void> {
  const accountKey = localAccountKey(userId)
  await localDb.transaction('rw', localDb.outbox, localDb.drafts, localDb.attachmentBlobs, localDb.kv, async () => {
    await localDb.kv.where('key').startsWith(`composer-sync:${accountKey}:`).delete()
    await localDb.kv.delete(`shelf:${accountKey}`)
    await localDb.outbox.where('userId').equals(accountKey).delete()
    await localDb.drafts.where('userId').equals(accountKey).delete()
    await localDb.attachmentBlobs.where('userId').equals(accountKey).delete()
  })
  await indexedDbPersister.removeClient()
  await clearDocCaches(accountKey)
}

export const localChatLimit = DEFAULT_MAX_LOCAL_CHATS
