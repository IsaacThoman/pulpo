import {
  mergeCachedResponseDetails,
  newestDescendantId,
  responseLineageDetailsAvailable,
} from '@pulpo/client-core'
import type { QueryClient } from '@tanstack/react-query'
import type { BranchActivationResult, ServerChat } from '../../../types'
import { beginResponseStart, pendingResponseStart } from '../../../features/chat/responseStarts'
import {
  cacheOptimisticBranch,
  type CacheOptimisticBranchInput,
  pendingOptimisticResponseIds,
  reconcileOptimisticResponses,
  rejectOptimisticTurn,
  releaseOptimisticLeaf,
} from './optimisticResponses'

interface BranchSelection {
  namespace: string
  chatId: string
  leafId: string
}

interface BranchMutations {
  tail: Promise<unknown>
  /** Last accepted selection, shared by every tap waiting on this chat. */
  acceptedLeafId: string | null
}

interface ActivateOptimisticBranchInput {
  queryClient: QueryClient
  namespace: string
  chatId: string
  selectedResponseId: string
  request: (responseId: string) => Promise<BranchActivationResult>
  onCacheUpdated?: (chat: ServerChat) => void
}

const selections = new Map<string, BranchSelection>()
const mutations = new Map<string, BranchMutations>()

const detailKey = (namespace: string, chatId: string) => ['chat', namespace, chatId] as const
const selectionKey = (namespace: string, chatId: string) => `${namespace}:${chatId}`

function setActiveLeaf(queryClient: QueryClient, namespace: string, chatId: string, leafId: string | null): void {
  queryClient.setQueryData<ServerChat>(detailKey(namespace, chatId), (chat) => chat ? {
    ...chat,
    activeResponseId: leafId,
    activeBranchLeafId: leafId,
  } : chat)
}

function branchMutations(key: string, cached: ServerChat | undefined): BranchMutations {
  return mutations.get(key) ?? {
    tail: Promise.resolve(),
    acceptedLeafId: cached?.activeBranchLeafId ?? cached?.activeResponseId ?? null,
  }
}

function enqueueBranchMutation<T>(key: string, queue: BranchMutations, operation: () => Promise<T>): Promise<T> {
  const result = queue.tail.catch(() => undefined).then(operation)
  queue.tail = result
  mutations.set(key, queue)
  const cleanup = () => {
    if (mutations.get(key)?.tail === result) mutations.delete(key)
  }
  void result.then(cleanup, cleanup)
  return result
}

/**
 * Creation and activation both change the selected version. Order their HTTP
 * acknowledgements, never the model runs: a 202 leaves its generation running.
 * Register the start before even the optimistic row can be stopped.
 */
export async function createOptimisticBranch(input: CacheOptimisticBranchInput & {
  request: () => Promise<unknown>
}): Promise<void> {
  const { namespace, chatId, responseId, queryClient } = input
  const key = selectionKey(namespace, chatId)
  const queue = branchMutations(key, queryClient.getQueryData(detailKey(namespace, chatId)))
  const sourceStart = pendingResponseStart(input.sourceResponseId)
  const started = beginResponseStart(responseId)
  try {
    selections.delete(key)
    const optimistic = cacheOptimisticBranch(input)
    await enqueueBranchMutation(key, queue, async () => {
      if (sourceStart && !await sourceStart) throw new Error('The original message wasn’t sent.')
      if (optimistic && !pendingOptimisticResponseIds(namespace, chatId).includes(responseId)) {
        throw new Error('This chat is no longer available.')
      }
      await input.request()
      queue.acceptedLeafId = responseId
    })
    started(true)
    void queryClient.invalidateQueries({ queryKey: ['chats', namespace] })
    void queryClient.invalidateQueries({ queryKey: detailKey(namespace, chatId) })
  } catch (error) {
    started(false)
    rejectOptimisticTurn({ queryClient, namespace, responseId, discardChat: false, rollbackResponseId: queue.acceptedLeafId })
    throw error
  }
}

/**
 * Select a cached branch synchronously, then reconcile the server mutation in
 * the background. Mutations are serialized per chat so rapid taps reach the
 * server in the same order as the user's visible selections.
 */
export async function activateOptimisticBranch(input: ActivateOptimisticBranchInput): Promise<void> {
  const key = selectionKey(input.namespace, input.chatId)
  const cached = input.queryClient.getQueryData<ServerChat>(detailKey(input.namespace, input.chatId))
  const queue = branchMutations(key, cached)
  const selectedStart = pendingResponseStart(input.selectedResponseId)
  const responses = cached?.responses
  const selectedExists = Boolean(responses?.some((response) => response.id === input.selectedResponseId))
  const leafId = selectedExists && responses
    ? newestDescendantId(responses, input.selectedResponseId)
    : input.selectedResponseId
  const selectedDetailAvailable = responses
    ? responseLineageDetailsAvailable(responses, leafId)
    : false
  releaseOptimisticLeaf(input.namespace, input.chatId)
  const selection = { namespace: input.namespace, chatId: input.chatId, leafId }
  selections.set(key, selection)
  if (selectedDetailAvailable) setActiveLeaf(input.queryClient, input.namespace, input.chatId, leafId)

  const rollback = () => {
    if (selections.get(key) !== selection) return false
    selections.delete(key)
    setActiveLeaf(input.queryClient, input.namespace, input.chatId, queue.acceptedLeafId)
    return true
  }
  try {
    const activate = () => input.request(input.selectedResponseId)
    const result = await enqueueBranchMutation(key, queue, () => selectedStart
      ? selectedStart.then((accepted) => accepted ? activate() : null)
      : activate())
    // The failed creation already explains the rejection. Activating its
    // provisional id would cover that explanation with a second 404 dialog.
    if (!result) { rollback(); return }
    queue.acceptedLeafId = result.activeBranchLeafId
    input.queryClient.setQueryData<ServerChat>(detailKey(input.namespace, input.chatId), (chat) => chat ? reconcileOptimisticResponses(input.namespace, {
      ...chat,
      responses: mergeCachedResponseDetails(chat.responses, result.responses),
    }) : chat)
    if (selections.get(key) !== selection) {
      const updatedCache = input.queryClient.getQueryData<ServerChat>(detailKey(input.namespace, input.chatId))
      if (updatedCache) input.onCacheUpdated?.(updatedCache)
      return
    }
    selections.delete(key)
    const currentResult = input.queryClient.getQueryData<ServerChat>(detailKey(input.namespace, input.chatId))
    if (!currentResult?.responses
      || !responseLineageDetailsAvailable(currentResult.responses, result.activeBranchLeafId)) {
      await input.queryClient.invalidateQueries({ queryKey: detailKey(input.namespace, input.chatId) })
      return
    }
    setActiveLeaf(input.queryClient, input.namespace, input.chatId, result.activeBranchLeafId)
    const updatedCache = input.queryClient.getQueryData<ServerChat>(detailKey(input.namespace, input.chatId))
    if (updatedCache) input.onCacheUpdated?.(updatedCache)
  } catch (error) {
    if (rollback()) throw error
  }
}

/** Keep a pending local selection visible if an older transcript refetch lands. */
export function reconcileOptimisticBranchSelection(namespace: string, chat: ServerChat): ServerChat {
  const selection = selections.get(selectionKey(namespace, chat.id))
  if (!selection || !chat.responses
    || !responseLineageDetailsAvailable(chat.responses, selection.leafId)) return chat
  if (chat.activeResponseId === selection.leafId && chat.activeBranchLeafId === selection.leafId) return chat
  return {
    ...chat,
    activeResponseId: selection.leafId,
    activeBranchLeafId: selection.leafId,
  }
}

export function clearOptimisticBranchSelections(namespace?: string): void {
  for (const [key, selection] of selections) {
    if (!namespace || selection.namespace === namespace) selections.delete(key)
  }
}
