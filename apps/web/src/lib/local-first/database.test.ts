// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersistedClient } from '@tanstack/react-query-persist-client'
import { queryClient } from '../query-client'
import {
  evictCachedChatToDisk,
  flushQueryPersistence,
  hydrateCachedChat,
  indexedDbPersister,
  localDb,
  registerLocalChatLimitReader,
} from './database'

function persistedChatQuery(userId: string, chatId: string, updatedAt: number, title = `Chat ${chatId}`): PersistedClient['clientState']['queries'][number] {
  const queryKey = ['chat', userId, chatId]
  return {
    queryKey,
    queryHash: JSON.stringify(queryKey),
    state: {
      data: {
        id: chatId,
        title,
        modelId: 'model',
        createdAt: new Date(updatedAt).toISOString(),
        updatedAt: new Date(updatedAt).toISOString(),
        responses: [
          {
            id: `resp-${chatId}`,
            parentResponseId: null,
            status: 'completed',
            input: 'hello',
            output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer-${chatId}` }] }],
          },
        ],
      },
      dataUpdateCount: 1,
      dataUpdatedAt: updatedAt,
      error: null,
      errorUpdateCount: 0,
      errorUpdatedAt: 0,
      fetchFailureCount: 0,
      fetchFailureReason: null,
      fetchMeta: null,
      isInvalidated: false,
      status: 'success',
      fetchStatus: 'idle',
    },
  }
}

function makeClient(queries: PersistedClient['clientState']['queries']): PersistedClient {
  return {
    timestamp: Date.now(),
    buster: 'test',
    clientState: { mutations: [], queries },
  }
}

beforeEach(async () => {
  window.history.replaceState(null, '', '/')
  queryClient.clear()
  registerLocalChatLimitReader(() => 50)
  await localDb.open()
  await localDb.kv.clear()
})

afterEach(async () => {
  await indexedDbPersister.removeClient()
  queryClient.clear()
  await localDb.kv.clear()
  vi.restoreAllMocks()
})

describe('local-first query persistence', () => {
  it('keeps non-active chats deferred on restoreClient without eagerly hydrating or rewriting IDB', async () => {
    const client = makeClient([
      persistedChatQuery('u1', 'c1', 1000),
      persistedChatQuery('u1', 'c2', 2000),
      persistedChatQuery('u1', 'c3', 3000),
    ])
    indexedDbPersister.persistClient(client)
    await flushQueryPersistence()

    // Restore on `/` (no active chat route): none of the 3 chats should be restored eagerly into RAM.
    const restored = await indexedDbPersister.restoreClient()
    expect(restored?.clientState.queries).toEqual([])
    expect(queryClient.getQueryData(['chat', 'u1', 'c2'])).toBeUndefined()

    // Subscribe like PersistQueryClientProvider does: disk hydration must NOT trigger persistClient writes.
    const persistSpy = vi.spyOn(localDb.kv, 'bulkPut')
    const unsubscribe = queryClient.getQueryCache().subscribe(() => {
      indexedDbPersister.persistClient(makeClient([]))
    })

    await hydrateCachedChat('u1', 'c2')
    await flushQueryPersistence()
    unsubscribe()

    expect(queryClient.getQueryData<{ id: string }>(['chat', 'u1', 'c2'])?.id).toBe('c2')
    expect(queryClient.getQueryData(['chat', 'u1', 'c1'])).toBeUndefined()
    expect(persistSpy).not.toHaveBeenCalled()
  })

  it('evicts persisted inactive chats back to deferred storage and re-hydrates them on demand', async () => {
    const q1 = persistedChatQuery('u1', 'c1', 1000)
    const q2 = persistedChatQuery('u1', 'c2', 2000)
    indexedDbPersister.persistClient(makeClient([q1, q2]))
    await flushQueryPersistence()

    await indexedDbPersister.restoreClient()
    await hydrateCachedChat('u1', 'c1')
    expect(queryClient.getQueryData(['chat', 'u1', 'c1'])).toBeDefined()

    const evicted = evictCachedChatToDisk(q1.queryHash, q1.queryKey, q1.state.dataUpdatedAt)
    expect(evicted).toBe(true)
    expect(queryClient.getQueryData(['chat', 'u1', 'c1'])).toBeUndefined()

    // Reopening the evicted chat hydrates it immediately from IndexedDB.
    await hydrateCachedChat('u1', 'c1')
    expect(queryClient.getQueryData<{ id: string }>(['chat', 'u1', 'c1'])?.id).toBe('c1')
  })

  it('enforces maxLocalChats across combined live and deferred chats', async () => {
    registerLocalChatLimitReader(() => 2)
    indexedDbPersister.persistClient(makeClient([
      persistedChatQuery('u1', 'c1', 1000),
      persistedChatQuery('u1', 'c2', 2000),
    ]))
    await flushQueryPersistence()

    // Restore puts c1 and c2 into deferredChats.
    await indexedDbPersister.restoreClient()

    // Persist a newer live chat c3: combined set (c1, c2, c3) must prune oldest (c1) under limit 2.
    indexedDbPersister.persistClient(makeClient([
      persistedChatQuery('u1', 'c3', 3000),
    ]))
    await flushQueryPersistence()

    await hydrateCachedChat('u1', 'c1')
    expect(queryClient.getQueryData(['chat', 'u1', 'c1'])).toBeUndefined()

    await hydrateCachedChat('u1', 'c2')
    expect(queryClient.getQueryData<{ id: string }>(['chat', 'u1', 'c2'])?.id).toBe('c2')
  })
})
