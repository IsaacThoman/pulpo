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
  previousLeafId: string | null
  version: number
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
const selectionVersions = new Map<string, number>()
const mutationTails = new Map<string, Promise<unknown>>()

const detailKey = (namespace: string, chatId: string) => ['chat', namespace, chatId] as const
const selectionKey = (namespace: string, chatId: string) => `${namespace}:${chatId}`

function setActiveLeaf(queryClient: QueryClient, namespace: string, chatId: string, leafId: string | null): void {
  queryClient.setQueryData<ServerChat>(detailKey(namespace, chatId), (chat) => chat ? {
    ...chat,
    activeResponseId: leafId,
    activeBranchLeafId: leafId,
  } : chat)
}

function enqueueBranchMutation<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = mutationTails.get(key) ?? Promise.resolve()
  const result = previous.catch(() => undefined).then(operation)
  mutationTails.set(key, result)
  const cleanup = () => {
    if (mutationTails.get(key) === result) mutationTails.delete(key)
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
  const sourceStart = pendingResponseStart(input.sourceResponseId)
  const started = beginResponseStart(responseId)
  try {
    selections.delete(key)
    const optimistic = cacheOptimisticBranch(input)
    await enqueueBranchMutation(key, async () => {
      if (sourceStart && !await sourceStart) throw new Error('The original message wasn’t sent.')
      if (optimistic && !pendingOptimisticResponseIds(namespace, chatId).includes(responseId)) {
        throw new Error('This chat is no longer available.')
      }
      await input.request()
    })
    started(true)
    void queryClient.invalidateQueries({ queryKey: ['chats', namespace] })
    void queryClient.invalidateQueries({ queryKey: detailKey(namespace, chatId) })
  } catch (error) {
    started(false)
    rejectOptimisticTurn({ queryClient, namespace, responseId, discardChat: false })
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
  const currentSelection = selections.get(key)
  const previousLeafId = currentSelection?.leafId
    ?? cached?.activeBranchLeafId
    ?? cached?.activeResponseId
    ?? null
  const responses = cached?.responses
  const selectedExists = Boolean(responses?.some((response) => response.id === input.selectedResponseId))
  const leafId = selectedExists && responses
    ? newestDescendantId(responses, input.selectedResponseId)
    : input.selectedResponseId
  const selectedDetailAvailable = responses
    ? responseLineageDetailsAvailable(responses, leafId)
    : false
  const version = (selectionVersions.get(key) ?? 0) + 1
  selectionVersions.set(key, version)
  releaseOptimisticLeaf(input.namespace, input.chatId)
  selections.set(key, {
    namespace: input.namespace,
    chatId: input.chatId,
    leafId,
    previousLeafId,
    version,
  })
  if (selectedDetailAvailable) setActiveLeaf(input.queryClient, input.namespace, input.chatId, leafId)

  try {
    const result = await enqueueBranchMutation(key, () => input.request(input.selectedResponseId))
    input.queryClient.setQueryData<ServerChat>(detailKey(input.namespace, input.chatId), (chat) => chat ? reconcileOptimisticResponses(input.namespace, {
      ...chat,
      responses: mergeCachedResponseDetails(chat.responses, result.responses),
    }) : chat)
    const current = selections.get(key)
    if (current?.version !== version) {
      // A newer visible choice is waiting behind this request. Record the
      // server leaf it should return to if that newer request fails.
      if (current) selections.set(key, { ...current, previousLeafId: result.activeBranchLeafId })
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
    const current = selections.get(key)
    if (current?.version !== version) {
      // The failed older selection never became authoritative, so preserve its
      // own fallback as the newer selection's rollback target.
      if (current) selections.set(key, { ...current, previousLeafId })
      return
    }
    selections.delete(key)
    setActiveLeaf(input.queryClient, input.namespace, input.chatId, current.previousLeafId)
    throw error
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
  if (!namespace) selectionVersions.clear()
}
