import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerChat, ServerResponse } from '../../../types'
import {
  activateOptimisticBranch,
  clearOptimisticBranchSelections,
  createOptimisticBranch,
  reconcileOptimisticBranchSelection,
} from './optimisticBranches'
import { beginResponseStart, pendingResponseStart } from '../../../features/chat/responseStarts'
import { acknowledgeOptimisticChatList, cacheOptimisticBranch, clearPendingOptimisticResponses, reconcileOptimisticResponses } from './optimisticResponses'

const namespace = 'https://pulpo.test:user-1'
const chatId = 'chat-1'
const key = ['chat', namespace, chatId] as const

function response(id: string, parentResponseId: string | null): ServerResponse {
  const createdAt = `2026-08-04T00:00:0${id === 'a' ? 1 : id === 'b' ? 2 : 3}.000Z`
  return {
    id,
    parentResponseId,
    previousResponseId: parentResponseId,
    userMessageId: `${id}:input`,
    modelId: 'model-1',
    status: 'completed',
    input: [],
    output: [],
    presetSelections: {},
    agentMode: false,
    usage: null,
    error: null,
    createdAt,
    completedAt: createdAt,
    snapshot: {
      responseId: id,
      status: 'completed',
      sequence: 1,
      output: [],
      usage: null,
      error: null,
      updatedAt: createdAt,
    },
    branches: {
      user: { ids: [id], index: 0 },
      assistant: { ids: [id], index: 0 },
    },
  }
}

function chat(): ServerChat {
  return {
    id: chatId,
    title: 'Branches',
    modelId: 'model-1',
    pinned: false,
    folderId: null,
    sortOrder: 0,
    temporary: false,
    activeResponseId: 'c',
    activeBranchLeafId: 'c',
    createdAt: '2026-08-04T00:00:00.000Z',
    updatedAt: '2026-08-04T00:00:03.000Z',
    responses: [response('a', null), response('b', null), response('c', 'b')],
    attachments: [],
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('optimistic branch activation', () => {
  beforeEach(() => {
    clearOptimisticBranchSelections()
    clearPendingOptimisticResponses()
  })

  it('keeps a regeneration ahead of an earlier activation that lands late', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<{ activeBranchLeafId: string; responses: ServerResponse[] }>()
    const selection = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'a', request: () => first.promise })
    const request = vi.fn(async () => undefined)
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'a', responseId: 'new',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request,
    })
    const visible = () => reconcileOptimisticBranchSelection(namespace, queryClient.getQueryData<ServerChat>(key)!)
    expect(visible().activeBranchLeafId).toBe('new')
    expect(request).not.toHaveBeenCalled()
    first.resolve({ activeBranchLeafId: 'a', responses: chat().responses! })
    await Promise.all([selection, creation])
    expect(request).toHaveBeenCalledOnce()
    expect(visible().responses?.map((response) => response.id)).toContain('new')
    expect(visible().activeBranchLeafId).toBe('new')
  })

  it('selects the original immediately while a new branch is still being accepted', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<void>()
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'c', responseId: 'new',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request: () => first.promise,
    })
    const request = vi.fn(async () => ({ activeBranchLeafId: 'c' }))
    const selection = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'c', request })
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
    expect(request).not.toHaveBeenCalled()
    first.resolve()
    await Promise.all([selection, creation])
    expect(request).toHaveBeenCalledOnce()
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })

  it('does not mistake a local manual edit for a persisted answer while its PATCH is pending', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<void>()
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'c', responseId: 'new', editedOutput: 'Corrected',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request: () => first.promise,
    })
    const started = pendingResponseStart('new')
    acknowledgeOptimisticChatList(namespace, new Set([chatId]))
    reconcileOptimisticResponses(namespace, queryClient.getQueryData<ServerChat>(key)!, {})
    expect(reconcileOptimisticResponses(namespace, chat(), {}).activeBranchLeafId).toBe('new')
    first.reject(new Error('Edit refused'))
    await expect(creation).rejects.toThrow('Edit refused')
    await expect(started).resolves.toBe(false)
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
    expect(pendingResponseStart('new')).toBeUndefined()
  })

  it('leaves the last accepted version selected when a user switches back to a rejected regeneration', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<void>()
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'c', responseId: 'new',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request: () => first.promise,
    })
    const request = vi.fn(async (id: string) => ({ activeBranchLeafId: id }))
    const away = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'a', request })
    const back = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'new', request })
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('new')
    first.reject(new Error('Regeneration refused'))
    await expect(creation).rejects.toThrow('Regeneration refused')
    await Promise.all([away, back])
    expect(request.mock.calls).toEqual([['a']])
    const visible = reconcileOptimisticBranchSelection(namespace, queryClient.getQueryData<ServerChat>(key)!)
    expect(visible.activeBranchLeafId).toBe('a')
    expect(visible.responses?.map(item => item.id)).not.toContain('new')
  })

  it('keeps the last accepted selection through three failed taps', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const request = async () => { throw new Error('offline') }
    const taps = ['a', 'b', 'a'].map(selectedResponseId =>
      activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId, request }))
    await expect(Promise.all(taps)).rejects.toThrow('offline')
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })

  it('activates a provisional version once the server accepts it', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<void>()
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'c', responseId: 'new',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request: () => first.promise,
    })
    const request = vi.fn(async (id: string) => ({ activeBranchLeafId: id }))
    const away = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'a', request })
    const back = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'new', request })
    expect(request).not.toHaveBeenCalled()
    first.resolve()
    await Promise.all([creation, away, back])
    expect(request.mock.calls).toEqual([['a'], ['new']])
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('new')
  })

  it('rolls a refused creation back past an earlier failed activation', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const activation = activateOptimisticBranch({
      queryClient, namespace, chatId, selectedResponseId: 'a', request: async () => { throw new Error('offline') },
    })
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'a', responseId: 'new',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request: async () => { throw new Error('refused') },
    })
    await expect(Promise.all([activation, creation])).rejects.toThrow('refused')
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })

  it('waits for a delayed first send to exist and never edits a rejected source', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const accepted = beginResponseStart('c')
    const request = vi.fn(async () => undefined)
    const creation = createOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'c', responseId: 'new', editedInput: 'Revised',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.now(), request,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(request).not.toHaveBeenCalled()
    accepted(false)
    await expect(creation).rejects.toThrow('original message')
    expect(request).not.toHaveBeenCalled()
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })

  it('selects the newest descendant immediately without waiting for the server', async () => {
    const queryClient = new QueryClient()
    const initial = { ...chat(), activeResponseId: 'a', activeBranchLeafId: 'a' }
    queryClient.setQueryData(key, initial)
    const request = deferred<{ activeBranchLeafId: string }>()

    const activation = activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'b',
      request: () => request.promise,
    })

    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
    request.resolve({ activeBranchLeafId: 'c' })
    await activation
  })

  it('keeps a pending selection visible over a stale transcript refetch', async () => {
    const queryClient = new QueryClient()
    const current = chat()
    queryClient.setQueryData(key, current)
    const request = deferred<{ activeBranchLeafId: string }>()
    const activation = activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'a',
      request: () => request.promise,
    })

    const reconciled = reconcileOptimisticBranchSelection(namespace, current)
    expect(reconciled.activeBranchLeafId).toBe('a')
    request.resolve({ activeBranchLeafId: 'a' })
    await activation
  })

  it('lets the user leave a regeneration that is still streaming', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    cacheOptimisticBranch({
      queryClient, namespace, chatId, sourceResponseId: 'c', responseId: 'regenerated',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.parse('2026-08-04T00:00:04.000Z'),
    })
    // Mirrors ProductionBridge: the pending-turn overlay runs before the branch-selection overlay.
    const visibleLeaf = () => reconcileOptimisticBranchSelection(
      namespace,
      reconcileOptimisticResponses(namespace, queryClient.getQueryData<ServerChat>(key)!, {}),
    ).activeBranchLeafId
    expect(visibleLeaf()).toBe('regenerated')

    const request = deferred<{ activeBranchLeafId: string }>()
    const activation = activateOptimisticBranch({
      queryClient, namespace, chatId, selectedResponseId: 'c', request: () => request.promise,
    })
    expect(visibleLeaf()).toBe('c')

    request.resolve({ activeBranchLeafId: 'c' })
    await activation
    expect(visibleLeaf()).toBe('c')
  })

  it('reconciles the authoritative leaf returned by the server', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())

    await activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'a',
      request: async () => ({ activeBranchLeafId: 'a' }),
    })

    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('a')
  })

  it('hydrates an uncached branch from the activation response without a follow-up fetch', async () => {
    const queryClient = new QueryClient()
    const initial = { ...chat(), activeResponseId: 'a', activeBranchLeafId: 'a' }
    initial.responses = initial.responses?.map((item) => ({
      ...item,
      detailAvailable: item.id === 'a',
    }))
    queryClient.setQueryData(key, initial)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const onCacheUpdated = vi.fn()

    await activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'b',
      request: async () => ({
        activeBranchLeafId: 'c',
        responses: chat().responses?.map((item) => ({
          ...item,
          detailAvailable: item.id !== 'a',
        })),
      }),
      onCacheUpdated,
    })

    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
    expect(invalidate).not.toHaveBeenCalled()
    expect(onCacheUpdated).toHaveBeenCalledWith(expect.objectContaining({ activeBranchLeafId: 'c' }))
  })

  it('falls back to refetching an uncached branch from an older server response', async () => {
    const queryClient = new QueryClient()
    const initial = { ...chat(), activeResponseId: 'a', activeBranchLeafId: 'a' }
    initial.responses = initial.responses?.map((item) => ({
      ...item,
      detailAvailable: item.id === 'a',
    }))
    queryClient.setQueryData(key, initial)
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'b',
      request: async () => ({ activeBranchLeafId: 'c' }),
    })

    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('a')
    expect(invalidate).toHaveBeenCalledOnce()
  })

  it('does not switch when an ancestor in the selected lineage is still a stub', async () => {
    const queryClient = new QueryClient()
    const initial = { ...chat(), activeResponseId: 'a', activeBranchLeafId: 'a' }
    initial.responses = initial.responses?.map((item) => ({
      ...item,
      detailAvailable: item.id !== 'b',
    }))
    queryClient.setQueryData(key, initial)
    const request = deferred<{ activeBranchLeafId: string }>()

    const activation = activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'b',
      request: () => request.promise,
    })

    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('a')
    request.resolve({ activeBranchLeafId: 'c' })
    await activation
  })

  it('rolls back the latest selection when activation fails', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())

    await expect(activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: 'a',
      request: async () => { throw new Error('offline') },
    })).rejects.toThrow('offline')

    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })

  it('serializes rapid selections and ignores an older completion', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<{ activeBranchLeafId: string }>()
    const second = deferred<{ activeBranchLeafId: string }>()
    const calls: string[] = []
    const request = (id: string) => {
      calls.push(id)
      return id === 'a' ? first.promise : second.promise
    }

    const selectA = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'a', request })
    const selectB = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'b', request })
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
    expect(calls).toEqual([])

    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toEqual(['a'])
    first.resolve({ activeBranchLeafId: 'a' })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toEqual(['a', 'b'])
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')

    second.resolve({ activeBranchLeafId: 'c' })
    await Promise.all([selectA, selectB])
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })

  it('caches an older activation payload without overriding the newest visible selection', async () => {
    const queryClient = new QueryClient()
    const initial = { ...chat(), activeResponseId: 'a', activeBranchLeafId: 'a' }
    initial.responses = initial.responses?.map((item) => ({
      ...item,
      detailAvailable: item.id === 'a',
    }))
    queryClient.setQueryData(key, initial)
    const first = deferred<{ activeBranchLeafId: string; responses?: ServerResponse[] }>()
    const second = deferred<{ activeBranchLeafId: string; responses?: ServerResponse[] }>()
    const request = (id: string) => id === 'b' ? first.promise : second.promise

    const selectB = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'b', request })
    const selectA = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'a', request })
    await Promise.resolve()
    await Promise.resolve()
    first.resolve({
      activeBranchLeafId: 'c',
      responses: chat().responses?.map((item) => ({ ...item, detailAvailable: item.id !== 'a' })),
    })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    const cached = queryClient.getQueryData<ServerChat>(key)
    expect(cached?.activeBranchLeafId).toBe('a')
    expect(cached?.responses?.find((item) => item.id === 'c')?.detailAvailable).toBe(true)

    second.resolve({ activeBranchLeafId: 'a' })
    await Promise.all([selectA, selectB])
  })

  it('rolls back to the last authoritative leaf when queued selections both fail', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(key, chat())
    const first = deferred<{ activeBranchLeafId: string }>()
    const second = deferred<{ activeBranchLeafId: string }>()
    const request = (id: string) => id === 'a' ? first.promise : second.promise

    const selectA = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'a', request })
    const selectB = activateOptimisticBranch({ queryClient, namespace, chatId, selectedResponseId: 'b', request })
    first.reject(new Error('first failed'))
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    second.reject(new Error('second failed'))

    await expect(Promise.all([selectA, selectB])).rejects.toThrow('second failed')
    expect(queryClient.getQueryData<ServerChat>(key)?.activeBranchLeafId).toBe('c')
  })
})
