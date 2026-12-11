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
}

const writtenChatData = new WeakPersistedDataIndex()
const deferredChats = new Map<string, DeferredChatEntry>()
const discardedDeferredChats = new Set<string>()
let deferredCacheKey: string | null = null
let deferredHydrationTimer: ReturnType<typeof setTimeout> | null = null
let streamingActiveCheck: (() => boolean) | null = null
let deferredPersistClient: { key: string; client: PersistedClient } | null = null

/** Registers a predicate that tells persistence when a response is actively streaming so IDB writes wait for idle/completion. */
export function registerStreamingPersistenceGuard(isStreaming: () => boolean): void {
  streamingActiveCheck = isStreaming
}

/** Flushes any query-cache snapshot that was deferred while a response was streaming. */
export function flushDeferredStreamingPersistence(): void {
  if (!deferredPersistClient) return
  const next = deferredPersistClient
  deferredPersistClient = null
  persistenceQueue.schedule(next)
}

function cancelDeferredHydration(): void {
  if (deferredHydrationTimer !== null) {
    clearTimeout(deferredHydrationTimer)
    deferredHydrationTimer = null
  }
  deferredChats.clear()
  discardedDeferredChats.clear()
  deferredCacheKey = null
}

function deferredChatIdentity(userId: string, chatId: string): string {
  return `${userId}\0${chatId}`
}

/** Cancels pending background hydration for permanently deleted chats and returns their persisted KV keys to delete. */
export function discardDeferredChats(userId: string, chatIds: Iterable<string>): string[] {
  const idSet = new Set(chatIds)
  if (idSet.size === 0) return []
  for (const chatId of idSet) discardedDeferredChats.add(deferredChatIdentity(userId, chatId))
  const keysToDelete: string[] = []
  for (const [queryHash, entry] of deferredChats) {
    if (
      entry.query.queryKey[0] === 'chat'
      && entry.query.queryKey[1] === userId
      && typeof entry.query.queryKey[2] === 'string'
      && idSet.has(entry.query.queryKey[2])
    ) {
      deferredChats.delete(queryHash)
      keysToDelete.push(entry.dataKey)
      if (entry.responseKeys) keysToDelete.push(...entry.responseKeys)
    }
  }
  return keysToDelete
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
    queryClient.setQueryData(entry.query.queryKey, body, { updatedAt: entry.query.state.dataUpdatedAt })
  }
}

/** Immediately hydrates a single chat from IndexedDB if background hydration has not reached it yet. */
export async function hydrateCachedChat(userId: string | undefined, chatId: string | undefined): Promise<void> {
  if (!userId || !chatId || deferredChats.size === 0) return
  for (const [queryHash, entry] of deferredChats) {
    if (entry.query.queryKey[0] === 'chat' && entry.query.queryKey[1] === userId && entry.query.queryKey[2] === chatId) {
      await hydrateDeferredEntry(queryHash, entry)
      return
    }
  }
}

function scheduleDeferredHydration(expectedKey: string): void {
  if (deferredChats.size === 0 || deferredHydrationTimer !== null) return
  deferredHydrationTimer = setTimeout(() => {
    deferredHydrationTimer = null
    if (deferredCacheKey !== expectedKey || deferredChats.size === 0) return
    const batch = [...deferredChats.entries()].slice(0, 4)
    void Promise.all(batch.map(([hash, entry]) => hydrateDeferredEntry(hash, entry)))
      .catch(() => undefined)
      .finally(() => {
        if (deferredCacheKey === expectedKey && deferredChats.size > 0) {
          scheduleDeferredHydration(expectedKey)
        }
      })
  }, 150)
}

/** Removes stale streaming cursor records left behind by closed tabs. */
export async function pruneStaleResponseCursors(maxAgeMs = RESPONSE_CURSOR_TTL_MS): Promise<void> {
  const cutoff = Date.now() - maxAgeMs
  await localDb.responseCursors.where('updatedAt').below(cutoff).delete().catch(() => undefined)
}

function trimChatQueries(client: PersistedClient): PersistedClient {
  let maxLocalChats = DEFAULT_MAX_LOCAL_CHATS
  try {
    const persisted = JSON.parse(localStorage.getItem('pulpo-settings') ?? '{}') as { state?: { localChatLimit?: number } }
    const configured = Number(persisted.state?.localChatLimit)
    if (Number.isFinite(configured)) maxLocalChats = Math.min(500, Math.max(0, Math.floor(configured)))
  } catch { /* retain the safe default */ }
  const queries = client.clientState.queries
  let remaining = MAX_PERSISTED_CHAT_DETAIL_BYTES
  let count = 0
  const retained = new Map<string, unknown>()
  for (const query of queries.filter(query => query.queryKey[0] === 'chat').sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)) {
    if (count >= maxLocalChats) break
    const fitted = fitChatToBytes(query.state.data, remaining)
    if (!fitted) continue
    retained.set(query.queryHash, fitted.data)
    remaining -= fitted.bytes
    count++
  }
  return {
    ...client,
    clientState: { ...client.clientState, queries: queries.flatMap(query => {
      if (query.queryKey[0] === 'admin') return []
      if (query.queryKey[0] !== 'chat' || typeof query.queryKey[2] !== 'string') return [query]
      return retained.has(query.queryHash) ? [{ ...query, state: { ...query.state, data: retained.get(query.queryHash) } }] : []
    }) },
  }
}

const reportPersistenceError = (error: unknown) => console.warn('Unable to persist the local query cache', error)
const persistenceQueue = createPersistenceQueue<{ key: string; client: PersistedClient }>(async ({ key, client }) => {
  const plan = splitQueryCache(trimChatQueries(client), key, writtenChatData.asReadonlyMap())
  const preservedKeys = new Set<string>()
  // Preserve still-deferred chats in the envelope and on disk until background hydration finishes.
  if (deferredCacheKey === key && deferredChats.size > 0) {
    const existingHashes = new Set(plan.envelope.clientState.queries.map((query) => query.queryHash))
    const extraQueries = []
    const extraDataKeys: Record<string, string> = {}
    const extraResponseKeys: Record<string, string[]> = {}
    for (const [hash, entry] of deferredChats) {
      if (existingHashes.has(hash)) continue
      extraQueries.push(entry.query)
      extraDataKeys[hash] = entry.dataKey
      preservedKeys.add(entry.dataKey)
      if (entry.responseKeys) {
        extraResponseKeys[hash] = entry.responseKeys
        for (const responseKey of entry.responseKeys) preservedKeys.add(responseKey)
      }
    }
    if (extraQueries.length > 0) {
      plan.envelope.clientState.queries = [...plan.envelope.clientState.queries, ...extraQueries]
      plan.envelope.chatDataKeys = { ...(plan.envelope.chatDataKeys ?? {}), ...extraDataKeys }
      plan.envelope.chatResponseKeys = { ...(plan.envelope.chatResponseKeys ?? {}), ...extraResponseKeys }
    }
  }
  const updatedAt = Date.now()
  await localDb.transaction('rw', localDb.kv, async () => {
    const oldKeys = await localDb.kv.where('key').startsWith(chatDataPrefix(key)).primaryKeys()
    const removed = oldKeys.filter((oldKey) => !plan.data.has(oldKey) && !preservedKeys.has(oldKey))
    if (removed.length) await localDb.kv.bulkDelete(removed)
    await localDb.kv.bulkPut([
      ...[...plan.changed].map(([recordKey, value]) => ({ key: recordKey, value, updatedAt })),
      { key, value: plan.envelope, updatedAt },
    ])
    for (const version of ['v1', 'v2']) {
      const legacy = key.replace('query-cache-v3', `query-cache-${version}`)
      await localDb.kv.delete(legacy)
      await localDb.kv.where('key').startsWith(chatDataPrefix(legacy)).delete()
    }
  })
  // Only remember identities after the atomic write succeeds (via WeakRefs so evicted bodies GC).
  writtenChatData.replaceAll(plan.data, preservedKeys)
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
    cancelDeferredHydration()
    void pruneStaleResponseCursors()
    const key = queryCacheKey()
    const row = await localDb.kv.get(key) ?? await localDb.kv.get(key.replace('query-cache-v3', 'query-cache-v2')) ?? await localDb.kv.get(key.replace('query-cache-v3', 'query-cache-v1'))
    if (!row) return undefined
    const client = row.value as StoredQueryClient
    if (!client.chatDataKeys) return restoreQueryCache(client, new Map())

    // Only block initial restoration on the lightweight envelope + the active route's chat so
    // React Query network fetches start immediately instead of waiting on a 25 MB bulkGet.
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
      if (routeChatId && query.queryKey[0] === 'chat' && query.queryKey[2] === routeChatId) {
        immediateQueries.push(query)
        immediateDataKeys[query.queryHash] = dataKey
        immediateKeys.push(dataKey)
        if (responseKeys) {
          immediateResponseKeys[query.queryHash] = responseKeys
          immediateKeys.push(...responseKeys)
        }
      } else {
        deferredChats.set(query.queryHash, { query, dataKey, responseKeys })
      }
    }

    const records = immediateKeys.length > 0 ? await localDb.kv.bulkGet(immediateKeys) : []
    const immediateMap = new Map(records.flatMap((record) => record ? [[record.key, record.value] as const] : []))
    writtenChatData.replaceAll(immediateMap)

    if (deferredChats.size > 0) {
      deferredCacheKey = key
      scheduleDeferredHydration(key)
    }

    return restoreQueryCache({
      ...client,
      clientState: { ...client.clientState, queries: immediateQueries },
      chatDataKeys: immediateDataKeys,
      chatResponseKeys: immediateResponseKeys,
    }, immediateMap)
  },
  removeClient: async () => {
    const key = queryCacheKey()
    cancelDeferredHydration()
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
