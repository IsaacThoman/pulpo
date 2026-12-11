import type { QueryClient } from '@tanstack/react-query'
import { cachedChatBytes } from '../data/database'
import { knownCachedChatBytes } from '../data/cachedChatBytes'
import { flushCacheWrites } from '../data/writeBehind'
import { TranscriptResidency, registerTranscriptResidency, transcriptWriteProtected } from '../data/transcriptResidency'
import { releaseChatProjector } from '../features/chat/projectorCache'
import { pendingOptimisticResponseIds } from '../mockup5/src/production/optimisticResponses'
import { usePrototypeStore } from '../mockup5/src/store/prototypeStore'
import { useRealtimeStore } from './realtimeStore'
import type { ServerChat } from '../types'

const MAX_ESTIMATE_DEPTH = 6

function estimateUnknownBytes(value: unknown, depth: number): number {
  if (value === null || value === undefined) return 4
  const kind = typeof value
  if (kind === 'string') return (value as string).length + 2
  if (kind === 'number' || kind === 'boolean') return 8
  if (depth >= MAX_ESTIMATE_DEPTH) return 32
  if (Array.isArray(value)) {
    let total = 2
    for (let index = 0; index < value.length; index += 1) {
      total += estimateUnknownBytes(value[index], depth + 1)
    }
    return total
  }
  if (kind === 'object') {
    let total = 2
    const record = value as Record<string, unknown>
    for (const key in record) {
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        total += key.length + 4 + estimateUnknownBytes(record[key], depth + 1)
      }
    }
    return total
  }
  return 8
}

/**
 * Fast O(responses) byte estimator for TranscriptResidency budgets.
 * Uses persisted SQLite `payload_bytes` when hydrated from disk, avoiding synchronous
 * multi-megabyte `JSON.stringify(chat)` allocations on chat open/refresh.
 */
export function estimateChatBytes(chat: ServerChat): number {
  const stored = knownCachedChatBytes(chat)
  if (stored !== undefined) return stored
  let bytes = 256 + (chat.id?.length ?? 0) + (chat.title?.length ?? 0) + (chat.modelId?.length ?? 0)
  const responses = chat.responses
  if (responses) {
    for (let index = 0; index < responses.length; index += 1) {
      const response = responses[index]!
      bytes += 160 + (response.id?.length ?? 0)
      if (response.modelId) bytes += response.modelId.length
      if (response.input !== undefined) bytes += estimateUnknownBytes(response.input, 0)
      if (response.output !== undefined) bytes += estimateUnknownBytes(response.output, 0)
      if (response.error !== undefined && response.error !== null) bytes += estimateUnknownBytes(response.error, 0)
    }
  }
  if (chat.attachments) {
    for (let index = 0; index < chat.attachments.length; index += 1) {
      const attachment = chat.attachments[index]!
      bytes += 96 + (attachment.id?.length ?? 0) + (attachment.originalName?.length ?? 0) + (attachment.mimeType?.length ?? 0)
    }
  }
  if (chat.queuedMessages) {
    for (let index = 0; index < chat.queuedMessages.length; index += 1) {
      const queued = chat.queuedMessages[index]!
      bytes += 128 + (queued.id?.length ?? 0) + (queued.content?.length ?? 0)
    }
  }
  return bytes * 2
}

export function startTranscriptResidency(client: QueryClient, namespace: string) {
  let disposed = false
  const revisions = new Map<string, number>()
  const documents = new WeakMap<object, number>()
  const evictedResponses = new Set<string>()
  let cleanupTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleSnapshotCleanup = () => {
    cleanupTimer ??= setTimeout(() => {
      cleanupTimer = undefined
      if (disposed || client.isFetching({ queryKey: ['chat', namespace] })) return
      const snapshots = useRealtimeStore.getState().snapshots
      useRealtimeStore.getState().removeSnapshots([...evictedResponses].filter((id) => {
        const snapshot = snapshots[id]
        return snapshot && snapshot.status !== 'queued' && snapshot.status !== 'in_progress'
      }))
    }, 0)
  }
  const key = (id: string) => ['chat', namespace, id]
  const manager = new TranscriptResidency({
    protected: (id, responseIds) => {
      const query = client.getQueryCache().find({ queryKey: key(id), exact: true })
      if (query?.isActive() || query?.state.fetchStatus === 'fetching' || transcriptWriteProtected(namespace, id)
        || pendingOptimisticResponseIds(namespace, id).length) return true
      const snapshots = useRealtimeStore.getState().snapshots
      const detail = query?.state.data as ServerChat | undefined
      const statuses = new Map(detail?.responses?.map((response) => [response.id, response.status]))
      return [...responseIds].some((id) => {
        const status = snapshots[id]?.status ?? statuses.get(id)
        return status === 'queued' || status === 'in_progress'
      }) || Boolean(detail?.queuedMessages?.some((item) => item.pendingSubmissionId && !item.localFailure))
    },
    settle: () => flushCacheWrites(namespace),
    evict: (id, responseIds) => {
      if (disposed || usePrototypeStore.getState().productionNamespace !== namespace) return
      client.removeQueries({ queryKey: key(id), exact: true })
      releaseChatProjector(id)
      usePrototypeStore.setState((state) => {
        const nextMessages = { ...state.messagesByChatId }
        delete nextMessages[id]
        const nextDetailLoaded = { ...state.detailLoadedByChatId, [id]: false }
        const needsSummaryUpdate = state.chats.some((chat) => chat.id === id && (chat.detailLoaded !== false || chat.messages.length > 0))
        return {
          messagesByChatId: nextMessages,
          detailLoadedByChatId: nextDetailLoaded,
          ...(needsSummaryUpdate ? {
            chats: state.chats.map((chat) => chat.id === id
              ? { ...chat, messages: [], detailLoaded: false } : chat),
          } : {}),
        }
      })
      useRealtimeStore.getState().removeSnapshots([...responseIds].filter((responseId) => {
        const snapshot = useRealtimeStore.getState().snapshots[responseId]
        return snapshot && snapshot.status !== 'queued' && snapshot.status !== 'in_progress'
      }))
      revisions.delete(id)
      for (const responseId of responseIds) evictedResponses.add(responseId)
    },
  })
  const unregister = registerTranscriptResidency(namespace, manager)
  const register = (chat: ServerChat) => {
    if (!chat.responses) return
    const responseIds = chat.responses.map((response) => response.id)
    for (const id of responseIds) evictedResponses.delete(id)
    // Prefer persisted SQLite byte size when hydrated from disk, falling back to
    // a fast O(responses) estimator instead of synchronous full-chat JSON.stringify.
    let bytes = documents.get(chat.responses)
    if (bytes === undefined) { bytes = estimateChatBytes(chat); documents.set(chat.responses, bytes) }
    manager.register(chat.id, bytes, responseIds)
    const revision = (revisions.get(chat.id) ?? 0) + 1
    revisions.set(chat.id, revision)
    void flushCacheWrites(namespace).then(() => cachedChatBytes(namespace, chat.id)).then((storedBytes) => {
      if (disposed || revisions.get(chat.id) !== revision || storedBytes === undefined) return
      manager.updateBytes(chat.id, storedBytes)
    }).catch(() => undefined)
  }
  const unsubscribeQueries = client.getQueryCache().subscribe((event) => {
    const query = event.query
    if (query.queryKey[0] !== 'chat' || query.queryKey[1] !== namespace) return
    scheduleSnapshotCleanup()
    if (event.type === 'removed') manager.expire(String(query.queryKey[2]))
    else if (event.type === 'updated' && event.action.type === 'success') register(query.state.data as ServerChat)
    else manager.schedule()
  })
  const unsubscribeSnapshots = useRealtimeStore.subscribe((state, previous) => {
    // Sweeping every token would duplicate rendering work. Completion releases protection.
    if (state.snapshots === previous.snapshots) return
    for (const [id, snapshot] of Object.entries(state.snapshots)) {
      if (snapshot.status !== previous.snapshots[id]?.status && snapshot.status !== 'queued' && snapshot.status !== 'in_progress') {
        manager.schedule(); scheduleSnapshotCleanup(); break
      }
    }
  })
  for (const query of client.getQueryCache().findAll({ queryKey: ['chat', namespace] })) {
    if (query.state.data) register(query.state.data as ServerChat)
  }
  return {
    activate: (id: string | null) => manager.activate(id),
    dispose: () => {
      disposed = true; unsubscribeQueries(); unsubscribeSnapshots(); unregister()
      if (cleanupTimer) clearTimeout(cleanupTimer)
      evictedResponses.clear()
      void client.cancelQueries({ queryKey: ['chat', namespace] })
      client.removeQueries({ queryKey: ['chat', namespace] })
    },
  }
}
