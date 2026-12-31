import { runtimeInstanceUrl } from '@/lib/runtime'
import { HISTORY_PAGE_TURNS, mergeHistory, type ChatHistory } from '@/lib/chat-history'
import { create } from 'zustand'
import { webChatStarted } from '@/lib/chat-started'
import { replaceEqualDeep } from '@tanstack/react-query'
import {
  canContinueAgentOutput,
  initialResponseDurationMs,
  mergeResponseSnapshots,
  seedContinuedAgentOutput,
  truncateChatTitle,
  type ComputerSelection,
  type CreateQueuedMessageInput,
  type EmbeddedResponseSnapshot,
  type FileAccessMode,
  type FilesPermissionDecision,
  type ShareSelection,
  type ResponseEvent,
  type ResponseSnapshot,
  type UpdateChatInput,
  type UpdateQueuedMessageInput,
} from '@pulpo/contracts'
import {
  deviceTimeZone,
  hydrateEmbeddedResponseSnapshot,
  mergeCachedResponseDetails,
  responseLineageDetailsAvailable,
} from '@pulpo/client-core'
import type { Attachment, Chat, Message, QueuedMessage } from '@/lib/types'
import { apiRequest, ApiError, isNetworkError } from '@/lib/api'
import { enqueueMutation } from '@/lib/local-first/outbox'
import {
  evictCachedChatToDisk,
  flushDeferredStreamingPersistence,
  flushQueryPersistence,
  localAccountKey,
  onQueryPersistenceFlushed,
  registerLocalChatLimitReader,
  registerStreamingPersistenceGuard,
} from '@/lib/local-first/database'
import { chatById, markNonSummaryChats, messageById, replaceChatInList, replaceMessageInList } from '@/lib/chat-index'
import { queryClient } from '@/lib/query-client'
import { chatOptionsFor, resolveGeneration, useModelConfig } from '@/stores/modelConfig'
import { useSettings } from '@/stores/settings'
import { getCatalogModel, useCatalog } from '@/stores/catalog'
import { lineageFromLeaf, newestDescendantId } from '@/lib/chat-tree'
import { mergePendingLocalMessages } from '@/lib/merge-pending-local-messages'
import { applyEventToSnapshot } from '@/lib/local-first/response-snapshot'
import { clearLocalChats } from '@/lib/local-first/chat-cache'
import { coalesceResponseEvents } from '@/features/chat/response-sync'
import { withInsertedBranchResponse, withoutBranchResponse } from '@/lib/message-branches'
import { mergeSummaryResponseTracking, reconcileStreamingResponseIds, reindexDetailedChatResponses } from '@/lib/response-tracking'
import { BranchSelectionIntents } from '@/lib/branch-selection-intents'
import { BranchHistoryCache } from '@/lib/branch-history-cache'
import { reorderList } from '@/lib/model-order'
import { useAuth } from './auth'
import { pinnedItemsCeiling, sidebarItemsFloor } from '@/features/sidebar/cache'
import { useFileToasts } from '@/features/files/browser/toasts'
import { filesErrorMessage } from '@/features/files/file-display'
import { adminChatAccessActive, adminChatAccountKey } from '@/features/admin-chat/access'
import { referencePreviewText, scopedFileAccess } from '@pulpo/client-core/files'
import {
  computerResponseStatus,
  computerSendErrorMessage,
  endComputerQueued,
  endComputerSession,
  linkComputerSessionToQueued,
  linkComputerSessionToResponse,
  observeComputerResponses,
  prepareComputerSend,
  relinkComputerResponse,
  withComputerSendError,
} from '@/features/computer/sessions'
import { activeComputerChoice } from '@/features/computer/owner'

function applySortOrders(ids: string[]): Map<string, number> {
  return new Map(ids.map((id, index) => [id, index]))
}

/** Sidebar lists keep their manual order; activity in a chat never moves it. */
export function compareChatOrder(a: Pick<Chat, 'sortOrder' | 'createdAt'>, b: Pick<Chat, 'sortOrder' | 'createdAt'>): number {
  return a.sortOrder - b.sortOrder || b.createdAt - a.createdAt
}

function orderedChatIds(chats: Chat[]): string[] {
  return [...chats].sort(compareChatOrder).map((chat) => chat.id)
}

/**
 * Unpinned, non-temporary chats that are not filed in a folder (nor at the top of My files): the
 * sidebar's unfiled list.
 */
function looseChats(chats: Chat[]): Chat[] {
  return chats.filter((chat) => !chat.pinned && !chat.temporary && !chat.folderId && !chat.inFilesRoot)
}

function chatListMembers(chats: Chat[], folderId: string | null): Chat[] {
  return folderId
    ? chats.filter((chat) => !chat.pinned && chat.folderId === folderId)
    : looseChats(chats)
}

function topSortOrder(chats: Chat[]): number {
  return chats.reduce((min, chat) => Math.min(min, chat.sortOrder), 1) - 1
}

/** The top of a folder's list, above its chats and the Files items the sidebar shows there. */
export function topOrderIn(chats: Chat[], folderId: string | null): number {
  return Math.min(topSortOrder(chatListMembers(chats, folderId)), sidebarItemsFloor(folderId) - 1)
}

type ChatListPosition = { targetId: string; edge: 'before' | 'after' }

function insertChatId(ids: string[], id: string, position: ChatListPosition | undefined): string[] {
  return position && ids.includes(position.targetId)
    ? reorderList([...ids, id], id, position.targetId, position.edge)
    : [...ids, id]
}

/**
 * Resolves once the server has a change to the chat list. A refusal is reported in a toast, and
 * the list refetched to undo it here.
 */
function settled(requests: Promise<unknown>[]): Promise<void> {
  return Promise.all(requests).then(() => undefined, (cause: unknown) => {
    useFileToasts.getState().show({ message: filesErrorMessage(cause), tone: 'error' })
    void queryClient.invalidateQueries({ queryKey: chatsKey() })
  })
}

/** Saves a chat's new list along with the full order of that list. */
function commitChatPlacement(id: string, nextIds: string[], patch: Partial<Pick<Chat, 'pinned' | 'folderId'>>): Promise<void> {
  const orders = applySortOrders(nextIds)
  const sortOrder = orders.get(id) ?? nextIds.length - 1
  useChat.setState((state) => ({
    summaryVersion: state.summaryVersion + 1,
    chats: state.chats.map((chat) => {
      if (chat.id === id) return { ...chat, ...patch, ...'folderId' in patch ? { inFilesRoot: false } : {}, sortOrder }
      const nextOrder = orders.get(chat.id)
      return nextOrder === undefined ? chat : { ...chat, sortOrder: nextOrder }
    }),
  }))
  return settled([
    optimisticRequest('PATCH', `/api/chats/${id}`, { ...patch, sortOrder }),
    ...nextIds.length > 1 ? [optimisticRequest('PUT', '/api/chats/order', { chatIds: nextIds })] : [],
  ])
}

/** Places an unpinned chat in a folder or the unfiled list, at its top unless `position` says otherwise. */
function placeInChatList(
  id: string,
  folderId: string | null,
  position: ChatListPosition | undefined,
  patch: Partial<Pick<Chat, 'pinned'>> = {},
): Promise<void> {
  const { chats } = useChat.getState()
  const destination = chatListMembers(chats, folderId).filter((chat) => chat.id !== id)
  const destIds = orderedChatIds(destination)

  if (!(position && destIds.includes(position.targetId))) {
    const sortOrder = topOrderIn(chats.filter((chat) => chat.id !== id), folderId)
    useChat.setState((state) => ({
      summaryVersion: state.summaryVersion + 1,
      chats: state.chats.map((chat) => chat.id === id ? { ...chat, ...patch, folderId, inFilesRoot: false, sortOrder } : chat),
    }))
    // The server places it above everything in the folder, Files items included.
    return settled([optimisticRequest('PATCH', `/api/chats/${id}`, { ...patch, folderId })])
  }

  return commitChatPlacement(id, insertChatId(destIds, id, position), { ...patch, folderId })
}

function reorderChatList(ids: string[], fromId: string, toId: string, edge: 'before' | 'after') {
  const nextIds = reorderList(ids, fromId, toId, edge)
  if (nextIds.join() === ids.join()) return
  const orders = applySortOrders(nextIds)
  useChat.setState((state) => ({
    summaryVersion: state.summaryVersion + 1,
    chats: state.chats.map((chat) => {
      const sortOrder = orders.get(chat.id)
      return sortOrder === undefined ? chat : { ...chat, sortOrder }
    }),
  }))
  void optimisticRequest('PUT', '/api/chats/order', { chatIds: nextIds })
}

export interface ServerResponse {
  id: string
  parentResponseId: string | null
  userMessageId: string | null
  modelId: string
  displayModelId?: string
  status: ResponseSnapshot['status']
  input: unknown[]
  output: unknown[]
  presetSelections: Record<string, string>
  usage: { inputTokens: number; outputTokens: number } | null
  costMicros?: number | null
  inferenceReferenceCostMicros?: number | null
  subscriptionCoveredMicros?: number | null
  error: { message?: string } | null
  createdAt: string
  completedAt: string | null
  agentMode?: boolean
  /** The "This computer" session this reply uses; absent from servers that predate it. */
  computerSessionId?: string | null
  snapshot: ResponseSnapshot | EmbeddedResponseSnapshot
  branches: {
    user: { ids: string[]; index: number }
    assistant: { ids: string[]; index: number }
  }
  detailAvailable?: boolean
  // Local-only: a rejected reservation leaves no server response to edit.
  rejectedSend?: { startChat?: { temporary: boolean; autoExpire: boolean } }
  // Local-only: a refused regenerate leaves no server response, so trying it again regenerates its source.
  failedRegenerate?: { sourceResponseId: string }
}

export interface ServerAttachment {
  id: string
  originalName: string
  mimeType: string
  sizeBytes: number
}

export interface ServerChat {
  id: string
  title: string
  modelId: string
  pinned: boolean
  folderId: string | null
  inFilesRoot?: boolean
  sortOrder?: number
  temporary?: boolean
  fileScopeIds?: string[]
  fileScopeAccess?: Record<string, FileAccessMode>
  fileChangeMode?: FileAccessMode
  filesBrowseAllowed?: boolean
  expiresAt?: string | null
  createdAt: string
  updatedAt: string
  activeResponseId: string | null
  activeBranchLeafId: string | null
  inFlightResponseIds?: string[]
  attachments?: ServerAttachment[]
  responses?: ServerResponse[]
  queuedMessages?: QueuedMessage[]
  history?: ChatHistory
}

interface BranchActivationResult {
  history?: ChatHistory
  attachments?: ServerAttachment[]
  activeBranchLeafId: string
  responses?: ServerResponse[]
}

interface PendingMessageInput {
  chatId: string | null
  responseId?: string
  content: string
  modelId: string
  attachments: Attachment[]
  temporary: boolean
  autoExpire: boolean
  fileScopeIds?: string[]
  fileScopeAccess?: Record<string, FileAccessMode>
  createdAt?: number
}

interface PendingQueuedMessageInput extends Omit<PendingMessageInput, 'chatId'> {
  chatId: string
  responseId: string
  presetSelections: Record<string, string>
  agentMode: boolean
}

interface StagedSendOptions {
  targetChatId: string
  responseId: string
  presetSelections: Record<string, string>
  agentMode: boolean
  /** Dictation produced some of the message text (analytics only). */
  usedDictation?: boolean
  /** The session the desktop app registered for this message (see `prepareComputerSend`). */
  computer?: ComputerSelection
}

export function mergeServerChatDetails(cached: ServerChat | undefined, incoming: ServerChat): ServerChat {
  if (!cached) return incoming
  if (incoming.history && incoming.responses) {
    const enriched = mergeCachedResponseDetails(cached.responses, incoming.responses) ?? incoming.responses
    return { ...incoming, ...mergeHistory(cached.responses ?? [], enriched, { ...incoming.history,
      leafId: incoming.activeBranchLeafId ?? incoming.activeResponseId ?? incoming.history.leafId,
    }),
      attachments: [...new Map([...(cached.attachments ?? []), ...(incoming.attachments ?? [])].map(row => [row.id, row])).values()],
    }
  }
  return {
    ...incoming,
    responses: mergeCachedResponseDetails(cached.responses, incoming.responses),
  }
}

export interface ResponseGenerationSelection {
  modelId: string
  presetSelections: Record<string, string>
  agentMode: boolean
}

interface ChatState {
  chats: Chat[]
  summaryVersion: number
  activeChatId: string | null
  activeTemporaryChatId: string | null
  adminAccessRequiredChatId: string | null
  unavailableChatId: string | null
  composerModelId: string | null
  streamingIds: string[]
  responseSequences: Record<string, number>
  responseChatIds: Record<string, string>
  replaceSummaries: (chats: ServerChat[], viewedChatId?: string) => void
  setDetailedChat: (chat: ServerChat) => void
  applyResponseEvents: (events: ResponseEvent[]) => boolean
  applyResponseSnapshot: (snapshot: ResponseSnapshot, options?: { invalidate?: boolean }) => void
  newChat: (modelId?: string) => string
  setActive: (id: string | null) => void
  setAdminAccessRequiredChat: (id: string | null) => void
  setComposerModel: (id: string) => void
  persistTemporaryChat: (id: string) => Promise<ServerChat>
  abandonTemporaryChat: (id?: string) => void
  markTemporaryExpired: (id: string) => void
  setChatAutoExpiration: (id: string, enabled: boolean) => void
  /** Moves a chat to the trash (or deletes it, with instant retention); resolves once the server has. */
  deleteChat: (id: string) => Promise<void>
  /** Brings trashed chats back, e.g. to undo deleting them. */
  recoverChats: (ids: readonly string[]) => Promise<void>
  /** Copies a chat, history included, beside the original. Resolves with the copy's id. */
  duplicateChat: (id: string) => Promise<string>
  renameChat: (id: string, title: string) => void
  /** Sets the Files folders the agent may use in a saved chat. */
  setChatFileScope: (id: string, fileScopeIds: string[]) => void
  /** Sets what the agent may change in Files in a saved chat. */
  setChatFileChangeMode: (id: string, mode: FileAccessMode) => void
  /** Takes back the agent's permission to browse all of the user's Files in a saved chat. */
  revokeChatFilesBrowse: (id: string) => void
  /** Answers an Agent reply's request to browse the user's Files. */
  answerFilesPermission: (responseId: string, itemId: string, decision: FilesPermissionDecision) => Promise<void>
  togglePin: (id: string) => void
  /** Resolves once the server has it, so it can be undone. */
  moveToFolder: (id: string, folderId: string | null, position?: ChatListPosition) => Promise<void>
  /** Unpins a chat into a folder or the unfiled list, like `moveToFolder` does for unpinned chats. */
  unpinChat: (id: string, folderId: string | null, position?: ChatListPosition) => Promise<void>
  reorderFolderChats: (folderId: string, fromId: string, toId: string, edge: 'before' | 'after') => void
  reorderLooseChats: (fromId: string, toId: string, edge: 'before' | 'after') => void
  shareChat: (id: string, selection: ShareSelection) => Promise<string>
  /** Unpins a chat and files it in the Archive folder; resolves once the server has it. */
  archiveChat: (id: string, archiveFolderId: string) => Promise<void>
  sendMessage: (chatId: string | null, content: string, modelId: string, attachments?: Attachment[], temporary?: boolean, autoExpire?: boolean, staged?: StagedSendOptions) => string
  stagePendingMessage: (input: PendingMessageInput) => { chatId: string; responseId: string }
  stagePendingQueuedMessage: (input: PendingQueuedMessageInput) => void
  removePendingMessage: (chatId: string, responseId: string) => void
  enqueueMessage: (
    chatId: string,
    input: CreateQueuedMessageInput,
    attachments: Attachment[],
    stagedQueueId?: string,
  ) => Promise<void>
  updateQueuedMessage: (chatId: string, messageId: string, input: UpdateQueuedMessageInput, attachments?: Attachment[]) => Promise<void>
  reorderQueuedMessage: (chatId: string, messageId: string, targetMessageId: string, edge: 'before' | 'after') => Promise<void>
  deleteQueuedMessage: (chatId: string, messageId: string) => Promise<void>
  regenerate: (chatId: string, messageId: string, selection: ResponseGenerationSelection) => void
  continueResponse: (chatId: string, messageId: string) => void
  editUserMessage: (input: {
    chatId: string
    messageId: string
    content: string
    modelId: string
    attachments: Attachment[]
    agentMode: boolean
    computer?: ComputerSelection
    /** Defaults to the model's saved preset choices. */
    presetSelections?: Record<string, string>
  }) => Promise<void>
  editAssistantMessage: (chatId: string, messageId: string, content: string) => void
  deleteMessage: (chatId: string, messageId: string) => void
  activateBranch: (chatId: string, responseId: string) => void
  stopStreaming: (responseId: string) => void
  continueWithoutAgent: (responseId: string) => Promise<void>
  continuePastCostLimit: (responseId: string) => Promise<void>
}

function addStreamingId(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids : [...ids, id]
}

function removeStreamingId(ids: string[], id: string): string[] {
  return ids.filter((item) => item !== id)
}

function replaceStreamingId(ids: string[], from: string, to: string): string[] {
  if (from === to || !ids.includes(from)) return ids
  return addStreamingId(removeStreamingId(ids, from), to)
}

function currentAgentMode(modelId: string): boolean {
  return (useSettings.getState().agentModes[modelId] ?? true)
    && Boolean(getCatalogModel(modelId).agentEnabled)
    && useCatalog.getState().agentAvailable
}

function responseChatIndex(chats: Chat[], previous: Record<string, string> = {}): Record<string, string> {
  const chatIds = new Set(chats.map((chat) => chat.id))
  const index: Record<string, string> = Object.fromEntries(
    Object.entries(previous).filter(([, chatId]) => chatIds.has(chatId)),
  )
  for (const chat of chats) {
    for (const message of chat.messages) {
      if (message.role === 'assistant') index[message.id] = chat.id
    }
  }
  return index
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    if (typeof part === 'string') return part
    const typed = part as { text?: string; content?: string; refusal?: string }
    return typed.text ?? typed.content ?? typed.refusal ?? ''
  }).join('')
}

function outputText(output: unknown[]): string {
  return output.map((item) => {
    const typed = item as { type?: string; content?: unknown }
    return typed.type === 'message' ? textFromContent(typed.content) : ''
  }).filter(Boolean).join('')
}

function reasoningText(output: unknown[]): string | undefined {
  const parts = output.flatMap((item) => {
    const typed = item as { type?: string; summary?: unknown[] }
    return typed.type === 'reasoning' ? typed.summary ?? [] : []
  })
  const text = textFromContent(parts)
  return text || undefined
}

function inputText(input: unknown[]): string {
  for (let index = input.length - 1; index >= 0; index -= 1) {
    const item = input[index] as { role?: string; content?: unknown }
    if (item.role === 'user') return textFromContent(item.content)
  }
  return ''
}

function attachmentIdsFromInput(input: unknown[]): string[] {
  return input.flatMap((item) => {
    const content = (item as { content?: unknown }).content
    if (!Array.isArray(content)) return []
    return content.flatMap((part) => {
      const typed = part as { type?: string; attachment_id?: string }
      return typed.type === 'input_file' && typed.attachment_id ? [typed.attachment_id] : []
    })
  })
}

function attachmentsFromOutput(output: unknown[], metadata: Map<string, ServerAttachment>): Attachment[] {
  return output.flatMap((item): Attachment[] => {
    const value = item as { type?: string; attachment_id?: string; name?: string; mime_type?: string; size_bytes?: number }
    if (value.type !== 'pulpo_attachment' || !value.attachment_id) return []
    const stored = metadata.get(value.attachment_id)
    const mimeType = stored?.mimeType ?? value.mime_type ?? 'application/octet-stream'
    return [{
      id: value.attachment_id,
      name: stored?.originalName ?? value.name ?? 'attachment',
      mimeType,
      type: mimeType.startsWith('image/') ? 'image' : 'file',
      size: stored?.sizeBytes ?? value.size_bytes ?? 0,
    }]
  })
}

function messagesFromResponses(responses: ServerResponse[], attachmentRows: ServerAttachment[]): Message[] {
  const attachments = new Map(attachmentRows.map((attachment) => [attachment.id, attachment]))
  return responses.flatMap((response) => {
    const timestamp = Date.parse(response.createdAt)
    const done = !['queued', 'in_progress'].includes(response.status)
    const messageAttachments = attachmentIdsFromInput(response.input).flatMap((id): Attachment[] => {
      const attachment = attachments.get(id)
      return attachment ? [{
        id: attachment.id,
        name: attachment.originalName,
        mimeType: attachment.mimeType,
        type: attachment.mimeType.startsWith('image/') ? 'image' : 'file',
        size: attachment.sizeBytes,
      }] : []
    })
    return [
      {
        id: `${response.id}:input`, role: 'user' as const, content: inputText(response.input),
        timestamp, done: true, branch: response.branches.user, attachments: messageAttachments,
        agentMode: response.agentMode,
      },
      {
        id: response.id, role: 'assistant' as const, content: outputText(response.output),
        modelId: response.displayModelId ?? response.modelId, timestamp: timestamp + 1, done,
        reasoning: reasoningText(response.output), presetSelections: response.presetSelections,
        tokensIn: response.usage?.inputTokens, tokensOut: response.usage?.outputTokens,
        cost: response.costMicros == null ? undefined : response.costMicros / 1_000_000,
        inferenceReferenceCost: response.inferenceReferenceCostMicros == null
          ? undefined
          : response.inferenceReferenceCostMicros / 1_000_000,
        subscriptionCoveredCost: response.subscriptionCoveredMicros == null
          ? undefined
          : response.subscriptionCoveredMicros / 1_000_000,
        requestReceivedAt: response.snapshot.requestReceivedAt,
        firstReplyTextAt: response.snapshot.firstReplyTextAt,
        initialResponseDurationMs: initialResponseDurationMs(response.snapshot, done ? response.completedAt ?? response.snapshot.updatedAt : undefined),
        latencyMs: response.completedAt
          ? Math.max(0, Date.parse(response.completedAt) - timestamp)
          : undefined,
        status: response.status,
        error: response.error?.message,
        agentMode: response.agentMode,
        canContinue: !response.rejectedSend && canContinueAgentOutput({ status: response.status, output: response.output }),
        outputItems: response.output,
        attachments: attachmentsFromOutput(response.output, attachments),
        branch: response.branches.assistant,
      },
    ]
  })
}

function toChat(
  row: ServerChat,
  current?: Chat,
  responseSequences: Record<string, number> = {},
  streamingIds: readonly string[] = [],
  durableResponseIds: ReadonlySet<string> = new Set(),
): Chat {
  const selectedResponses = row.responses
    ? lineageFromLeaf(row.responses, row.activeBranchLeafId ?? row.activeResponseId ?? row.responses.at(-1)?.id ?? null)
    : undefined
  const selectedById = new Map(selectedResponses?.map((response) => [response.id, response]) ?? [])
  const serverMessages = selectedResponses ? messagesFromResponses(selectedResponses, row.attachments ?? []) : current?.messages ?? []
  const localById = new Map(current?.messages.map((message) => [message.id, message]))
  const messages = mergePendingLocalMessages(
    serverMessages.map((message) => {
      const local = localById.get(message.id)
      const response = selectedById.get(message.id)
      if (local && response && !message.done && (responseSequences[response.id] ?? 0) > response.snapshot.sequence) {
        return { ...message, content: local.content, reasoning: local.reasoning, outputItems: local.outputItems }
      }
      if (!local || message.content || message.done) return message
      return { ...message, content: local.content, reasoning: local.reasoning }
    }),
    selectedResponses ? current?.messages : undefined,
    streamingIds,
    new Set([
      ...durableResponseIds,
      ...(row.responses?.map((response) => response.id) ?? []),
    ]),
  )
  const queuedMessages = [...(row.queuedMessages ?? current?.queuedMessages ?? [])]
  const queuedIds = new Set(queuedMessages.map((message) => message.id))
  for (const message of pendingOptimisticQueuedMessages.values()) {
    if (message.chatId === row.id && !queuedIds.has(message.id)) queuedMessages.push(message)
  }
  queuedMessages.sort((left, right) => left.position - right.position || left.createdAt.localeCompare(right.createdAt))
  return {
    id: row.id,
    title: row.title,
    modelId: row.modelId,
    messages: replaceEqualDeep(current?.messages, messages),
    history: row.history ? { ...row.history, leafId: row.activeBranchLeafId ?? row.activeResponseId ?? row.history.leafId } : row.responses ? undefined : current?.history,
    queuedMessages: replaceEqualDeep(current?.queuedMessages, queuedMessages),
    createdAt: Date.parse(row.createdAt),
    updatedAt: Date.parse(row.updatedAt),
    pinned: row.pinned,
    folderId: row.folderId,
    inFilesRoot: row.inFilesRoot ?? current?.inFilesRoot ?? false,
    sortOrder: row.sortOrder ?? current?.sortOrder ?? 0,
    tags: current?.tags ?? [],
    temporary: row.temporary ?? current?.temporary ?? false,
    fileScopeIds: row.fileScopeIds ?? current?.fileScopeIds ?? [],
    fileScopeAccess: row.fileScopeAccess ?? current?.fileScopeAccess ?? {},
    fileChangeMode: row.fileChangeMode ?? current?.fileChangeMode ?? 'suggest',
    filesBrowseAllowed: row.filesBrowseAllowed ?? current?.filesBrowseAllowed ?? false,
    expiresAt: row.expiresAt === undefined
      ? current?.expiresAt ?? null
      : row.expiresAt === null ? null : Date.parse(row.expiresAt),
    expired: current?.expired ?? false,
    provisional: current?.provisional,
    awaitingSummary: current?.awaitingSummary,
  }
}

function currentUserId(): string | null { return adminChatAccountKey() ?? useAuth.getState().user?.id ?? null }
function chatsKey(): readonly unknown[] { return ['chats', currentUserId()] }
function chatKey(id: string): readonly unknown[] { return ['chat', currentUserId(), id] }

function automaticExpirationDeadline(now = Date.now()): number | null {
  const preference = useSettings.getState().automaticChatExpiration
  if (preference === '24h') return now + 24 * 60 * 60 * 1_000
  if (preference === '7d') return now + 7 * 24 * 60 * 60 * 1_000
  return null
}

const pendingOptimisticResponses = new Map<string, {
  chatId: string
  response: ServerResponse
  attachments: ServerAttachment[]
}>()
const pendingOptimisticQueuedMessages = new Map<string, QueuedMessage>()
const branchSelectionIntents = new BranchSelectionIntents()
const branchHistories = new BranchHistoryCache()
// Query identity scopes these windows to the account/session and releases them on deletion/logout.
queryClient.getQueryCache().subscribe(event => {
  if (event.type !== 'removed') return
  branchHistories.delete(event.query)
  if (event.query.queryKey[0] !== 'chat' || typeof event.query.queryKey[2] !== 'string') return
  const removedChatId = event.query.queryKey[2]
  const data = event.query.state.data as ServerChat | undefined
  const state = useChat.getState()
  const activeStreaming = new Set(state.streamingIds)
  const candidateIds = new Set<string>()
  for (const response of data?.responses ?? []) {
    if (!activeStreaming.has(response.id) && !pendingOptimisticResponses.has(response.id)) {
      candidateIds.add(response.id)
    }
  }
  for (const [responseId, chatId] of Object.entries(state.responseChatIds)) {
    if (chatId === removedChatId && !activeStreaming.has(responseId) && !pendingOptimisticResponses.has(responseId)) {
      candidateIds.add(responseId)
    }
  }
  for (const responseId of candidateIds) {
    const existing = accumulatedResponseSnapshots.get(responseId)
    if (existing && !isInFlightStatus(existing.status)) {
      accumulatedResponseSnapshots.delete(responseId)
    }
    if (responseId in state.responseSequences && Object.isExtensible(state.responseSequences)) {
      delete state.responseSequences[responseId]
    }
  }
})

function mergePendingOptimisticResponses(row: ServerChat): ServerChat {
  if (!row.responses) return row
  let responses = row.responses
  const serverIds = new Set(responses.map((response) => response.id))
  const attachmentRows = [...(row.attachments ?? [])]
  const attachmentIds = new Set(attachmentRows.map((attachment) => attachment.id))
  let changed = false
  for (const [responseId, pending] of pendingOptimisticResponses) {
    if (pending.chatId !== row.id) continue
    if (serverIds.has(responseId)) {
      const serverResponse = responses.find((response) => response.id === responseId)
      if (pending.response.failedRegenerate) {
        // The server never stored a refused regenerate, so this row is a stale local copy, e.g. from a
        // visited page. The pending copy stays the source of truth until another attempt replaces it.
        if (serverResponse && serverResponse !== pending.response && !serverResponse.failedRegenerate) {
          responses = responses.map((response) => response === serverResponse ? { ...pending.response, branches: serverResponse.branches } : response)
          changed = true
        }
      } else {
        const pendingTerminal = !['queued', 'in_progress'].includes(pending.response.status)
        const serverTerminal = serverResponse && !['queued', 'in_progress'].includes(serverResponse.status)
        if (pendingTerminal && serverTerminal) pendingOptimisticResponses.delete(responseId)
      }
      for (const attachment of pending.attachments) {
        if (attachmentIds.has(attachment.id)) continue
        attachmentIds.add(attachment.id)
        attachmentRows.push(attachment)
        changed = true
      }
      continue
    }
    responses = withInsertedBranchResponse(responses, pending.response)
    for (const attachment of pending.attachments) {
      if (attachmentIds.has(attachment.id)) continue
      attachmentIds.add(attachment.id)
      attachmentRows.push(attachment)
    }
    changed = true
  }
  const desiredLeaf = branchSelectionIntents.current(row.id)?.leafId
  const activeLeaf = desiredLeaf && responses.some((response) => response.id === desiredLeaf && response.detailAvailable !== false)
    ? desiredLeaf
    : row.activeBranchLeafId
  if (activeLeaf !== row.activeBranchLeafId || activeLeaf !== row.activeResponseId) changed = true
  if (!changed) return row
  return {
    ...row,
    activeResponseId: activeLeaf,
    activeBranchLeafId: activeLeaf,
    responses,
    attachments: attachmentRows,
  }
}

function cacheOptimisticTurn(input: {
  chatId: string
  responseId: string
  content: string
  modelId: string
  displayModelId: string
  title: string
  temporary: boolean
  expiresAt: string | null
  attachments: Attachment[]
  presetSelections: Record<string, string>
  createdAt: number
  parentResponseId: string | null
}): number {
  const createdAt = new Date(input.createdAt).toISOString()
  const existing = queryClient.getQueryData<ServerChat>(chatKey(input.chatId))
  const response: ServerResponse = {
    id: input.responseId,
    parentResponseId: input.parentResponseId,
    userMessageId: crypto.randomUUID(),
    modelId: input.modelId,
    displayModelId: input.displayModelId,
    status: 'queued',
    input: [{ role: 'user', content: [
      { type: 'input_text', text: input.content },
      ...input.attachments.map((attachment) => ({ type: 'input_file', attachment_id: attachment.id })),
    ] }],
    output: [],
    presetSelections: input.presetSelections,
    usage: null,
    error: null,
    createdAt,
    completedAt: null,
    snapshot: {
      responseId: input.responseId,
      status: 'queued',
      sequence: 0,
      output: [],
      usage: null,
      error: null,
      updatedAt: createdAt,
    },
    branches: { user: { ids: [input.responseId], index: 0 }, assistant: { ids: [input.responseId], index: 0 } },
  }
  const attachmentRows = input.attachments.map((attachment) => ({
    id: attachment.id,
    originalName: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.size,
  }))
  pendingOptimisticResponses.set(response.id, { chatId: input.chatId, response, attachments: attachmentRows })
  const selectionIntent = branchSelectionIntents.select(input.chatId, response.id)
  const detail: ServerChat = existing
    ? {
        ...existing,
        updatedAt: createdAt,
        activeResponseId: input.responseId,
        activeBranchLeafId: input.responseId,
        history: existing.history ? { ...existing.history, leafId: input.responseId } : undefined,
        temporary: existing.temporary ?? input.temporary,
        expiresAt: (existing.temporary ?? input.temporary)
          ? new Date(input.createdAt + 48 * 60 * 60 * 1_000).toISOString()
          : existing.expiresAt ?? input.expiresAt,
        attachments: [
          ...(existing.attachments ?? []).filter((attachment) => !input.attachments.some((item) => item.id === attachment.id)),
          ...attachmentRows,
        ],
        responses: withInsertedBranchResponse(existing.responses ?? [], response),
      }
    : {
        id: input.chatId,
        title: input.title,
        // The chat and composer keep the selected catalog model. Only the
        // response uses the execution model chosen by a redirect preset.
        modelId: input.displayModelId,
        pinned: false,
        folderId: null,
        sortOrder: input.temporary ? 0 : topOrderIn(useChat.getState().chats, null),
        temporary: input.temporary,
        expiresAt: input.temporary ? new Date(input.createdAt + 48 * 60 * 60 * 1_000).toISOString() : input.expiresAt,
        createdAt,
        updatedAt: createdAt,
        activeResponseId: input.responseId,
        activeBranchLeafId: input.responseId,
        attachments: attachmentRows,
        responses: [response],
      }
  queryClient.setQueryData(chatKey(input.chatId), detail)
  if (!input.temporary) {
    queryClient.setQueryData<ServerChat[]>(chatsKey(), (rows = []) => {
      const summary = { ...detail, responses: undefined }
      return [summary, ...rows.filter((row) => row.id !== input.chatId)]
    })
  }
  return selectionIntent.version
}

function replaceInputUserContent(input: unknown[], content: string, attachments: Attachment[]): unknown[] {
  const lastUserIndex = input.reduce(
    (last, entry, index) => (entry as { role?: string }).role === 'user' ? index : last,
    -1,
  )
  let replaced = false
  return input.map((item, index) => {
    const typed = item as { role?: string; content?: unknown }
    if (typed.role !== 'user' || index !== lastUserIndex) return item
    replaced = true
    const untouched = Array.isArray(typed.content)
      ? typed.content.filter((part) => !['input_text', 'input_file'].includes((part as { type?: string }).type ?? ''))
      : []
    return { ...typed, content: [
      { type: 'input_text', text: content },
      ...attachments.map((attachment) => ({ type: 'input_file', attachment_id: attachment.id })),
      ...untouched,
    ] }
  }).concat(replaced ? [] : [{ role: 'user', content: [
    { type: 'input_text', text: content },
    ...attachments.map((attachment) => ({ type: 'input_file', attachment_id: attachment.id })),
  ] }])
}

function cacheOptimisticBranch(input: {
  chatId: string
  sourceResponseId: string
  responseId: string
  modelId: string
  displayModelId: string
  presetSelections: Record<string, string>
  editedInput?: string
  editedAttachments?: Attachment[]
  agentMode?: boolean
  initialOutput?: unknown[]
}): { chat: ServerChat; selectionVersion: number } | undefined {
  const existing = queryClient.getQueryData<ServerChat>(chatKey(input.chatId))
  const source = existing?.responses?.find((response) => response.id === input.sourceResponseId)
  if (!existing?.responses || !source) return undefined
  const owner = queryClient.getQueryCache().find({ queryKey: chatKey(input.chatId), exact: true })
  if (owner) branchHistories.remember(owner, existing)
  const createdAt = new Date().toISOString()
  const initialOutput = input.initialOutput ?? []
  const response: ServerResponse = {
    ...source,
    id: input.responseId,
    modelId: input.modelId,
    displayModelId: input.displayModelId,
    status: 'queued',
    input: input.editedInput === undefined
      ? source.input
      : replaceInputUserContent(source.input, input.editedInput, input.editedAttachments ?? []),
    output: initialOutput,
    presetSelections: input.presetSelections,
    usage: null,
    error: null,
    createdAt,
    completedAt: null,
    snapshot: {
      responseId: input.responseId,
      status: 'queued',
      sequence: 0,
      output: initialOutput,
      usage: null,
      error: null,
      updatedAt: createdAt,
    },
    branches: { user: { ids: [input.responseId], index: 0 }, assistant: { ids: [input.responseId], index: 0 } },
    userMessageId: input.editedInput === undefined ? source.userMessageId : crypto.randomUUID(),
    agentMode: input.agentMode ?? source.agentMode,
    failedRegenerate: undefined,
  }
  const attachmentRows = (input.editedAttachments ?? []).map((attachment) => ({
    id: attachment.id,
    originalName: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.size,
  }))
  pendingOptimisticResponses.set(response.id, { chatId: input.chatId, response, attachments: attachmentRows })
  const selectionIntent = branchSelectionIntents.select(input.chatId, response.id)
  const updated: ServerChat = {
    ...existing,
    updatedAt: createdAt,
    activeResponseId: response.id,
    activeBranchLeafId: response.id,
    responses: withInsertedBranchResponse(existing.responses, response),
    attachments: [
      ...(existing.attachments ?? []).filter((attachment) => !attachmentRows.some((item) => item.id === attachment.id)),
      ...attachmentRows,
    ],
  }
  queryClient.setQueryData(chatKey(input.chatId), updated)
  return { chat: updated, selectionVersion: selectionIntent.version }
}

const MAX_COMPLETED_RESPONSE_SNAPSHOTS = 24
const MAX_COMPLETED_RESPONSE_SNAPSHOT_BYTES = 8 * 1024 * 1024
const MAX_RETAINED_CHAT_MESSAGES = 6
const MAX_IN_MEMORY_CHAT_QUERIES = 8

const pendingResponseEvents = new Map<string, {
  chatId: string
  events: ResponseEvent[]
  timer: number
}>()
const accumulatedResponseSnapshots = new Map<string, ResponseSnapshot>()
const snapshotByteEstimates = new WeakMap<ResponseSnapshot, number>()
const visitedChatOrder: string[] = []

function isInFlightStatus(status: ResponseSnapshot['status']): boolean {
  return status === 'queued' || status === 'in_progress'
}

function estimateUtf16Bytes(value: unknown): number {
  if (typeof value === 'string') return value.length * 2
  if (value === null || value === undefined || typeof value !== 'object') return 8
  if (Array.isArray(value)) {
    let total = value.length * 8
    for (let i = 0; i < value.length; i += 1) total += estimateUtf16Bytes(value[i])
    return total
  }
  let total = 32
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    total += key.length * 2 + estimateUtf16Bytes(entry)
  }
  return total
}

function responseSnapshotBytes(snapshot: ResponseSnapshot): number {
  const cached = snapshotByteEstimates.get(snapshot)
  if (cached !== undefined) return cached
  const bytes = estimateUtf16Bytes(snapshot)
  snapshotByteEstimates.set(snapshot, bytes)
  return bytes
}

function recordVisitedChat(chatId: string | null | undefined): void {
  if (!chatId) return
  const index = visitedChatOrder.indexOf(chatId)
  if (index >= 0) visitedChatOrder.splice(index, 1)
  visitedChatOrder.push(chatId)
  if (visitedChatOrder.length > MAX_IN_MEMORY_CHAT_QUERIES * 4) {
    visitedChatOrder.splice(0, visitedChatOrder.length - MAX_IN_MEMORY_CHAT_QUERIES * 2)
  }
}

function pruneInactiveChatMessages(
  chats: Chat[],
  activeChatId: string | null,
  activeTemporaryChatId: string | null,
  streamingIds: readonly string[],
  responseChatIds: Record<string, string>,
): Chat[] {
  const keepIds = new Set<string>(visitedChatOrder.slice(-MAX_RETAINED_CHAT_MESSAGES))
  if (activeChatId) keepIds.add(activeChatId)
  if (activeTemporaryChatId) keepIds.add(activeTemporaryChatId)
  for (const responseId of streamingIds) {
    const chatId = responseChatIds[responseId]
    if (chatId) keepIds.add(chatId)
  }
  let changed = false
  for (const chat of chats) {
    if (chat.messages.length > 0 && !chat.temporary && !chat.provisional && !keepIds.has(chat.id)) {
      changed = true
      break
    }
  }
  if (!changed) return chats
  return chats.map((chat) => (
    chat.messages.length > 0 && !chat.temporary && !chat.provisional && !keepIds.has(chat.id)
      ? { ...chat, messages: [] }
      : chat
  ))
}

function evictInactiveChatQueries(): void {
  const state = useChat.getState()
  const keepIds = new Set<string>(visitedChatOrder.slice(-MAX_IN_MEMORY_CHAT_QUERIES))
  if (state.activeChatId) keepIds.add(state.activeChatId)
  if (state.activeTemporaryChatId) keepIds.add(state.activeTemporaryChatId)
  for (const responseId of state.streamingIds) {
    const chatId = state.responseChatIds[responseId]
    if (chatId) keepIds.add(chatId)
  }
  for (const pending of pendingOptimisticResponses.values()) {
    keepIds.add(pending.chatId)
  }
  for (const chat of state.chats) {
    if (chat.temporary || chat.provisional) keepIds.add(chat.id)
  }
  const chatQueries = queryClient.getQueryCache().findAll({ queryKey: ['chat'] })
  for (const query of chatQueries) {
    const queryKey = query.queryKey
    if (queryKey[0] !== 'chat' || typeof queryKey[2] !== 'string') continue
    if (keepIds.has(queryKey[2])) continue
    if (query.getObserversCount() > 0 || query.state.fetchStatus === 'fetching') continue
    evictCachedChatToDisk?.(query.queryHash, queryKey, query.state.dataUpdatedAt)
  }
}

function trimCompletedResponseSnapshots(): void {
  let completedCount = 0
  let completedBytes = 0
  for (const snapshot of accumulatedResponseSnapshots.values()) {
    if (isInFlightStatus(snapshot.status)) continue
    completedCount++
    completedBytes += responseSnapshotBytes(snapshot)
  }
  if (completedCount <= MAX_COMPLETED_RESPONSE_SNAPSHOTS && completedBytes <= MAX_COMPLETED_RESPONSE_SNAPSHOT_BYTES) return
  for (const [responseId, snapshot] of accumulatedResponseSnapshots) {
    if (completedCount <= MAX_COMPLETED_RESPONSE_SNAPSHOTS && completedBytes <= MAX_COMPLETED_RESPONSE_SNAPSHOT_BYTES) break
    if (isInFlightStatus(snapshot.status)) continue
    accumulatedResponseSnapshots.delete(responseId)
    completedCount--
    completedBytes -= responseSnapshotBytes(snapshot)
  }
}

function rememberResponseSnapshot(snapshot: ResponseSnapshot): ResponseSnapshot {
  const current = accumulatedResponseSnapshots.get(snapshot.responseId)
  const merged = current ? mergeResponseSnapshots(current, snapshot) : snapshot
  // Refresh LRU insertion order.
  accumulatedResponseSnapshots.delete(snapshot.responseId)
  accumulatedResponseSnapshots.set(snapshot.responseId, merged)
  trimCompletedResponseSnapshots()
  return merged
}

/** Exposed for memory-lifecycle regression tests. */
export function getAccumulatedResponseSnapshotCount(): number {
  return accumulatedResponseSnapshots.size
}

/** Releases all module-level chat caches, pending timers, and store state on logout / session reset. */
export function resetChatMemory(): void {
  for (const pending of pendingResponseEvents.values()) {
    clearTimeout(pending.timer)
  }
  pendingResponseEvents.clear()
  accumulatedResponseSnapshots.clear()
  pendingOptimisticResponses.clear()
  pendingOptimisticQueuedMessages.clear()
  userStoppedResponseIds.clear()
  branchSelectionIntents.clearAll()
  branchHistories.clear()
  visitedChatOrder.length = 0
  useChat.setState({
    chats: [],
    summaryVersion: 0,
    activeChatId: null,
    activeTemporaryChatId: null,
    adminAccessRequiredChatId: null,
    unavailableChatId: null,
    streamingIds: [],
    responseSequences: {},
    responseChatIds: {},
  })
}

function hydratedResponseSnapshot(response: ServerResponse): ResponseSnapshot {
  return hydrateEmbeddedResponseSnapshot(response.snapshot, response.output)
}

function flushResponseEvents(responseId: string): void {
  const pending = pendingResponseEvents.get(responseId)
  if (!pending) return
  pendingResponseEvents.delete(responseId)
  queryClient.setQueryData<ServerChat>(chatKey(pending.chatId), (chat) => {
    if (!chat?.responses) return chat
    return {
      ...chat,
      responses: chat.responses.map((response) => {
        if (response.id !== responseId) return response
        const base = accumulatedResponseSnapshots.get(responseId) ?? hydratedResponseSnapshot(response)
        const snapshot = rememberResponseSnapshot(coalesceResponseEvents(pending.events).reduce(applyEventToSnapshot, base))
        return {
          ...response,
          status: snapshot.status,
          output: snapshot.output,
          usage: snapshot.usage,
          error: snapshot.error as ServerResponse['error'],
          snapshot,
        }
      }),
    }
  })
}

function persistResponseEvent(chatId: string, event: ResponseEvent): void {
  const optimistic = pendingOptimisticResponses.get(event.responseId)
  if (optimistic) {
    const snapshot = applyEventToSnapshot(hydratedResponseSnapshot(optimistic.response), event)
    pendingOptimisticResponses.set(event.responseId, {
      ...optimistic,
      response: {
        ...optimistic.response,
        status: snapshot.status,
        output: snapshot.output,
        snapshot,
      },
    })
  }
  const pending = pendingResponseEvents.get(event.responseId)
  if (pending) {
    pending.events.push(event)
    return
  }
  const timer = window.setTimeout(() => flushResponseEvents(event.responseId), 1_000)
  pendingResponseEvents.set(event.responseId, { chatId, events: [event], timer })
}

function persistResponseSnapshot(chatId: string, snapshot: ResponseSnapshot): void {
  const pending = pendingResponseEvents.get(snapshot.responseId)
  if (pending) {
    window.clearTimeout(pending.timer)
    flushResponseEvents(snapshot.responseId)
  }
  const optimistic = pendingOptimisticResponses.get(snapshot.responseId)
  if (optimistic) {
    const merged = mergeResponseSnapshots(hydratedResponseSnapshot(optimistic.response), snapshot)
    const done = !['queued', 'in_progress'].includes(merged.status)
    pendingOptimisticResponses.set(snapshot.responseId, {
      ...optimistic,
      response: {
        ...optimistic.response,
        status: merged.status,
        output: merged.output,
        usage: merged.usage,
        error: merged.error as ServerResponse['error'],
        completedAt: done ? (optimistic.response.completedAt ?? merged.updatedAt) : optimistic.response.completedAt,
        snapshot: merged,
      },
    })
  }
  queryClient.setQueryData<ServerChat>(chatKey(chatId), (chat) => {
    if (!chat?.responses) return chat
    return {
      ...chat,
      responses: chat.responses.map((response) => {
        if (response.id !== snapshot.responseId) return response
        const merged = rememberResponseSnapshot(mergeResponseSnapshots(hydratedResponseSnapshot(response), snapshot))
        const done = !['queued', 'in_progress'].includes(merged.status)
        return {
          ...response,
          status: merged.status,
          output: merged.output,
          usage: merged.usage,
          error: merged.error as ServerResponse['error'],
          completedAt: done ? (response.completedAt ?? merged.updatedAt) : response.completedAt,
          snapshot: merged,
        }
      }),
    }
  })
}

async function optimisticRequest(
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown,
  options: { queueOffline?: boolean } = {},
): Promise<unknown> {
  const userId = currentUserId()
  if (!userId) return
  const idempotencyKey = crypto.randomUUID()
  try {
    return await apiRequest(path, { method, body, idempotencyKey })
  } catch (error) {
    if (!adminChatAccessActive() && isNetworkError(error) && options.queueOffline !== false) {
      await enqueueMutation({ userId, method, path, body, idempotencyKey })
      return
    }
    throw error
  }
}

const chatMutationTails = new Map<string, Promise<unknown>>()
const responseDispatches = new Map<string, Promise<void>>()

export function waitForResponseDispatch(responseId: string): Promise<void> {
  return responseDispatches.get(responseId) ?? Promise.resolve()
}

const userStoppedResponseIds = new Set<string>()

/** Whether the user stopped this response, so its cancellation is not reported as a failure. */
export function wasStoppedByUser(responseId: string): boolean {
  return userStoppedResponseIds.has(responseId)
}

function enqueueChatMutation<T>(chatId: string, operation: () => Promise<T>): Promise<T> {
  const previous = chatMutationTails.get(chatId) ?? Promise.resolve()
  const result = previous.catch(() => undefined).then(operation)
  chatMutationTails.set(chatId, result)
  void result.finally(() => {
    if (chatMutationTails.get(chatId) === result) chatMutationTails.delete(chatId)
  }).catch(() => undefined)
  return result
}

/**
 * Saves a change to a chat's Files scope in order with the chat's other requests, so it lands
 * after the request that creates the chat. A chat that is still provisional needs no request:
 * the one that creates it sends the scope as it is then. If the server refuses the change, the
 * chat shows what it had before (unless it changed again since) and is read back.
 */
function saveChatFileScope(
  id: string,
  patch: Pick<UpdateChatInput, 'fileScopeIds' | 'fileScopeAccess' | 'fileChangeMode' | 'filesBrowseAllowed'>,
  { current, revert }: { current: (chat: Chat) => boolean; revert: Partial<Pick<Chat, 'fileScopeIds' | 'fileScopeAccess' | 'fileChangeMode' | 'filesBrowseAllowed'>> },
): void {
  void enqueueChatMutation(id, async () => {
    if (chatById(useChat.getState().chats, id)?.provisional) return
    await optimisticRequest('PATCH', `/api/chats/${id}`, patch)
  }).catch(() => {
    useChat.setState((state) => {
      const target = chatById(state.chats, id)
      if (!target || !current(target)) return state
      return {
        chats: replaceChatInList(state.chats, id, { ...target, ...revert }, { nonSummary: true }),
      }
    })
    void queryClient.invalidateQueries({ queryKey: chatsKey() })
    void queryClient.invalidateQueries({ queryKey: chatKey(id) })
  })
}

function failOptimisticResponse(
  chatId: string,
  responseId: string,
  fallbackResponseId: string,
  selectionVersion: number,
  message: string,
): ServerChat | undefined {
  const current = queryClient.getQueryData<ServerChat>(chatKey(chatId))
  const optimistic = current?.responses?.find((response) => response.id === responseId)
  if (!current?.responses || !optimistic) return current
  const failedAt = new Date().toISOString()
  const failedResponse: ServerResponse = {
    ...optimistic,
    status: 'failed',
    error: { message },
    completedAt: failedAt,
    snapshot: { ...hydratedResponseSnapshot(optimistic), status: 'failed', error: { message }, updatedAt: failedAt },
  }
  let restoreFallback = branchSelectionIntents.isCurrent(chatId, selectionVersion)
    && current.activeBranchLeafId === responseId
  let page: Pick<ServerChat, 'responses' | 'attachments' | 'history'> = {
    responses: current.responses.map((response) => response.id === responseId ? failedResponse : response),
  }
  // A paged chat holds only the selected lineage, so selecting the attempt dropped the fallback from
  // the page. Bring back the fallback's page, or keep the failure in view if that page is gone.
  if (restoreFallback && current.history && !current.responses.some((response) => response.id === fallbackResponseId)) {
    const owner = queryClient.getQueryCache().find({ queryKey: chatKey(chatId), exact: true })
    const window = owner ? branchHistories.find(owner, fallbackResponseId) : undefined
    if (window?.responses) {
      page = {
        responses: withInsertedBranchResponse(window.responses.filter((response) => response.id !== responseId), failedResponse),
        history: window.history,
        attachments: [...new Map([...(window.attachments ?? []), ...(current.attachments ?? [])].map((row) => [row.id, row])).values()],
      }
    } else {
      restoreFallback = false
    }
  }
  const updated: ServerChat = {
    ...current,
    ...page,
    activeResponseId: restoreFallback ? fallbackResponseId : current.activeResponseId,
    activeBranchLeafId: restoreFallback ? fallbackResponseId : current.activeBranchLeafId,
  }
  pendingOptimisticResponses.set(responseId, {
    chatId,
    response: failedResponse,
    attachments: pendingOptimisticResponses.get(responseId)?.attachments ?? [],
  })
  if (restoreFallback) branchSelectionIntents.select(chatId, fallbackResponseId)
  queryClient.setQueryData(chatKey(chatId), updated)
  return updated
}

/** Changes a response that only exists on this device, in the cached chat and in what survives a refetch. */
function patchLocalResponse(
  chatId: string,
  responseId: string,
  patch: (response: ServerResponse) => ServerResponse,
): ServerChat | undefined {
  const pending = pendingOptimisticResponses.get(responseId)
  if (pending) pendingOptimisticResponses.set(responseId, { ...pending, response: patch(pending.response) })
  return queryClient.setQueryData<ServerChat>(chatKey(chatId), (chat) => chat?.responses && ({
    ...chat,
    responses: chat.responses.map((response) => response.id === responseId ? patch(response) : response),
  }))
}

/** Removes a response that only exists on this device, once another attempt replaces it. */
function dropLocalResponse(chatId: string, responseId: string): ServerChat | undefined {
  pendingOptimisticResponses.delete(responseId)
  useChat.setState((state) => ({ streamingIds: removeStreamingId(state.streamingIds, responseId) }))
  const owner = queryClient.getQueryCache().find({ queryKey: chatKey(chatId), exact: true })
  if (owner) branchHistories.withoutResponse(owner, responseId, (responses) => withoutBranchResponse(responses, responseId))
  return queryClient.setQueryData<ServerChat>(chatKey(chatId), (chat) => chat?.responses && ({
    ...chat,
    responses: withoutBranchResponse(chat.responses, responseId),
  }))
}

export const useChat = create<ChatState>()((set, get) => ({
  chats: [],
  summaryVersion: 0,
  activeChatId: null,
  activeTemporaryChatId: null,
  adminAccessRequiredChatId: null,
  unavailableChatId: null,
  composerModelId: null,
  streamingIds: [],
  responseSequences: {},
  responseChatIds: {},

  replaceSummaries: (rows, viewedChatId) => set((state) => {
    // Keep the first chat per ID, matching the linear lookup this index replaces.
    const currentById = new Map<string, Chat>()
    for (const chat of state.chats) if (!currentById.has(chat.id)) currentById.set(chat.id, chat)
    const serverChats = rows.map((row) => ({
      ...toChat(row, currentById.get(row.id), state.responseSequences, state.streamingIds),
      awaitingSummary: false,
    }))
    const serverIds = new Set(serverChats.map((chat) => chat.id))
    const localOnly = state.chats.filter((chat) => (
      (chat.provisional || chat.awaitingSummary || (chat.temporary && (chat.id === viewedChatId || chat.id === state.activeTemporaryChatId)))
      && !serverIds.has(chat.id)
    ))
    const chats = [...localOnly, ...serverChats]
    const tracking = mergeSummaryResponseTracking(
      rows,
      state.streamingIds,
      responseChatIndex(chats, state.responseChatIds),
    )
    return { chats, summaryVersion: state.summaryVersion + 1, ...tracking }
  }),
  setDetailedChat: (incoming) => {
    recordVisitedChat(incoming.id)
    if (incoming.responses) observeComputerResponses(incoming.responses)
    const key = chatKey(incoming.id)
    const cached = queryClient.getQueryData<ServerChat>(key)
    let detailed = mergeServerChatDetails(cached, incoming)
    const desiredLeaf = branchSelectionIntents.current(incoming.id)?.leafId
    if (detailed.history && desiredLeaf && detailed.activeBranchLeafId !== desiredLeaf) {
      const owner = queryClient.getQueryCache().find({ queryKey: key, exact: true })
      const selected = cached?.activeBranchLeafId === desiredLeaf ? cached : owner && branchHistories.find(owner, desiredLeaf)
      // A refetch can finish while activation is queued. Preserve a locally selected page
      // even when the server still returns the old branch, whose page omits that leaf entirely.
      if (selected?.history && selected.activeBranchLeafId === desiredLeaf) {
        detailed = mergeServerChatDetails(detailed, { ...detailed,
          activeResponseId: desiredLeaf, activeBranchLeafId: desiredLeaf,
          responses: selected.responses, history: selected.history, attachments: selected.attachments,
        })
      }
    }
    const row = mergePendingOptimisticResponses(detailed)
    if (row !== incoming) queryClient.setQueryData(chatKey(row.id), row)
    let hadStreaming = false
    let nextStreamingLength = 0
    set((state) => {
      hadStreaming = state.streamingIds.length > 0
      let responseSequences = state.responseSequences
      for (const response of row.responses ?? []) {
        if (isInFlightStatus(response.status)) {
          rememberResponseSnapshot(hydratedResponseSnapshot(response))
        }
        const seq = response.snapshot.sequence
        if ((responseSequences[response.id] ?? 0) < seq) {
          if (responseSequences === state.responseSequences) {
            responseSequences = { ...state.responseSequences }
          }
          responseSequences[response.id] = seq
        }
      }
      const durableResponseIds = new Set(
        Object.entries(state.responseChatIds)
          .filter(([, chatId]) => chatId === row.id)
          .map(([responseId]) => responseId),
      )
      const current = chatById(state.chats, row.id)
      const fromDetail = toChat(row, current, responseSequences, state.streamingIds, durableResponseIds)
      // Detail rows are often served from a cache that predates reorders, pins, or folder moves, so
      // the summary list and local mutations stay authoritative for where a known chat sits in the sidebar.
      const chat = current
        ? { ...fromDetail, pinned: current.pinned, folderId: current.folderId, inFilesRoot: current.inFilesRoot, sortOrder: current.sortOrder }
        : fromDetail
      const summaryChanged = !current
        || current.title !== chat.title
        || current.pinned !== chat.pinned
        || current.folderId !== chat.folderId
        || current.modelId !== chat.modelId
        || current.sortOrder !== chat.sortOrder
        || current.temporary !== chat.temporary
        || current.expiresAt !== chat.expiresAt
        || current.expired !== chat.expired
        || current.updatedAt !== chat.updatedAt
      const rawChats = current
        ? replaceChatInList(state.chats, row.id, chat, { nonSummary: !summaryChanged })
        : [chat, ...state.chats]
      const streamingIds = reconcileStreamingResponseIds(rawChats, state.streamingIds, row)
      const responseChatIds = reindexDetailedChatResponses(state.responseChatIds, chat, row)
      nextStreamingLength = streamingIds.length
      const prunedChats = pruneInactiveChatMessages(rawChats, state.activeChatId, state.activeTemporaryChatId, streamingIds, responseChatIds)
      const chats = summaryChanged ? prunedChats : markNonSummaryChats(prunedChats)
      return {
        chats,
        summaryVersion: summaryChanged ? state.summaryVersion + 1 : state.summaryVersion,
        streamingIds,
        responseSequences,
        responseChatIds,
      }
    })
    evictInactiveChatQueries()
    if (hadStreaming && nextStreamingLength === 0) flushDeferredStreamingPersistence()
  },

  applyResponseEvents: (events) => {
    const responseId = events[0]?.responseId
    if (!responseId) return false
    const currentSequence = get().responseSequences[responseId] ?? 0
    const freshEvents = events.filter((event) => event.responseId === responseId && event.sequence > currentSequence)
    if (freshEvents.length === 0) return false
    const affectedChatId = get().responseChatIds[responseId]
    const affectedChat = chatById(get().chats, affectedChatId)
    if (!affectedChat) return false
    let nextSequence = currentSequence
    for (const event of freshEvents) nextSequence = Math.max(nextSequence, event.sequence)
    set((state) => {
      const targetChat = chatById(state.chats, affectedChat.id)
      if (!targetChat) return state
      const targetMessage = messageById(targetChat.messages, responseId)
      let nextResponseSequences = state.responseSequences
      if (Object.isExtensible(state.responseSequences)) {
        state.responseSequences[responseId] = nextSequence
      } else {
        nextResponseSequences = { ...state.responseSequences, [responseId]: nextSequence }
      }
      if (!targetMessage) {
        return nextResponseSequences === state.responseSequences ? state : { responseSequences: nextResponseSequences }
      }
      const base: ResponseSnapshot = {
        responseId,
        status: targetMessage.done ? 'completed' : 'in_progress',
        requestReceivedAt: targetMessage.requestReceivedAt,
        firstReplyTextAt: targetMessage.firstReplyTextAt,
        sequence: currentSequence,
        output: targetMessage.outputItems ?? [],
        usage: null,
        error: null,
        updatedAt: new Date(targetMessage.timestamp).toISOString(),
      }
      const projected = freshEvents.reduce(applyEventToSnapshot, base)
      const nextMessage: Message = {
        ...targetMessage,
        requestReceivedAt: projected.requestReceivedAt,
        firstReplyTextAt: projected.firstReplyTextAt,
        initialResponseDurationMs: initialResponseDurationMs(projected),
        content: outputText(projected.output),
        reasoning: reasoningText(projected.output),
        outputItems: projected.output,
      }
      const nextMessages = replaceMessageInList(targetChat.messages, responseId, nextMessage)
      const nextChats = replaceChatInList(
        state.chats,
        affectedChat.id,
        { ...targetChat, messages: nextMessages },
        { nonSummary: true },
      )
      return nextResponseSequences === state.responseSequences
        ? { chats: nextChats }
        : { responseSequences: nextResponseSequences, chats: nextChats }
    })
    for (const event of freshEvents) persistResponseEvent(affectedChat.id, event)
    return true
  },

  applyResponseSnapshot: (snapshot, options) => {
    // Live events advance the view before the deferred cache write. A slower
    // reconnect replay must not rewind that view or discard its live suffix.
    if (snapshot.status === 'in_progress' && snapshot.sequence < (get().responseSequences[snapshot.responseId] ?? 0)) return
    const currentSnapshot = accumulatedResponseSnapshots.get(snapshot.responseId)
    const acceptedSnapshot = currentSnapshot ? mergeResponseSnapshots(currentSnapshot, snapshot) : snapshot
    if (currentSnapshot && acceptedSnapshot === currentSnapshot) return
    rememberResponseSnapshot(acceptedSnapshot)
    snapshot = acceptedSnapshot
    const affectedChatId = get().responseChatIds[snapshot.responseId]
    const terminal = !['queued', 'in_progress'].includes(snapshot.status)
    computerResponseStatus(snapshot.responseId, snapshot.status)
    if (affectedChatId) persistResponseSnapshot(affectedChatId, snapshot)
    set((state) => {
      const inFlight = ['queued', 'in_progress'].includes(snapshot.status)
      let nextResponseSequences = state.responseSequences
      if (Object.isExtensible(state.responseSequences)) {
        state.responseSequences[snapshot.responseId] = snapshot.sequence
      } else {
        nextResponseSequences = { ...state.responseSequences, [snapshot.responseId]: snapshot.sequence }
      }
      const streamingIds = inFlight
        ? addStreamingId(state.streamingIds, snapshot.responseId)
        : removeStreamingId(state.streamingIds, snapshot.responseId)
      const targetChat = affectedChatId ? chatById(state.chats, affectedChatId) : undefined
      const targetMessage = targetChat ? messageById(targetChat.messages, snapshot.responseId) : undefined
      const nextChats = targetChat && targetMessage
        ? replaceChatInList(
            state.chats,
            targetChat.id,
            {
              ...targetChat,
              messages: replaceMessageInList(targetChat.messages, snapshot.responseId, {
                ...targetMessage,
                requestReceivedAt: snapshot.requestReceivedAt,
                firstReplyTextAt: snapshot.firstReplyTextAt,
                initialResponseDurationMs: initialResponseDurationMs(snapshot, !inFlight ? snapshot.updatedAt : undefined),
                content: snapshot.output.length ? outputText(snapshot.output) : targetMessage.content,
                reasoning: snapshot.output.length ? reasoningText(snapshot.output) : targetMessage.reasoning,
                done: !inFlight,
                tokensIn: snapshot.usage?.inputTokens,
                tokensOut: snapshot.usage?.outputTokens,
                latencyMs: !inFlight
                  ? Math.max(0, Date.parse(snapshot.updatedAt) - targetMessage.timestamp)
                  : targetMessage.latencyMs,
                status: snapshot.status,
                error: (snapshot.error as { message?: string } | null)?.message,
                canContinue: canContinueAgentOutput({ status: snapshot.status, output: snapshot.output }),
                outputItems: snapshot.output,
                attachments: attachmentsFromOutput(snapshot.output, new Map()),
              }),
            },
            { nonSummary: true },
          )
        : state.chats
      return nextResponseSequences === state.responseSequences
        ? { streamingIds, chats: nextChats }
        : { responseSequences: nextResponseSequences, streamingIds, chats: nextChats }
    })
    if (terminal && affectedChatId) {
      const detail = queryClient.getQueryData<ServerChat>(chatKey(affectedChatId))
      if (detail) get().setDetailedChat(detail)
    }
    if (terminal && options?.invalidate !== false) {
      void queryClient.invalidateQueries({ queryKey: chatsKey() })
      if (affectedChatId) void queryClient.invalidateQueries({ queryKey: chatKey(affectedChatId) })
    }
    if (terminal) {
      flushDeferredStreamingPersistence()
      void flushQueryPersistence()
    }
  },

  newChat: (modelId) => {
    get().abandonTemporaryChat()
    set({ activeChatId: null })
    return modelId ?? useCatalog.getState().models[0]?.id ?? ''
  },
  setActive: (activeChatId) => {
    recordVisitedChat(activeChatId)
    set((state) => {
      const pruned = pruneInactiveChatMessages(state.chats, activeChatId, state.activeTemporaryChatId, state.streamingIds, state.responseChatIds)
      return pruned === state.chats
        ? { activeChatId }
        : { activeChatId, chats: markNonSummaryChats(pruned) }
    })
    evictInactiveChatQueries()
  },
  setAdminAccessRequiredChat: (adminAccessRequiredChatId) => set({ adminAccessRequiredChatId }),
  setComposerModel: (composerModelId) => set({ composerModelId }),

  persistTemporaryChat: async (id) => {
    try {
      const persisted = await enqueueChatMutation(id, () => apiRequest<ServerChat>(`/api/chats/${id}/persist`, {
        method: 'POST',
      }))
      const normalized: ServerChat = { ...persisted, temporary: false, expiresAt: null }
      set((state) => ({
        summaryVersion: state.summaryVersion + 1,
        activeTemporaryChatId: state.activeTemporaryChatId === id ? null : state.activeTemporaryChatId,
        chats: state.chats.map((chat) => chat.id === id ? {
          ...chat,
          temporary: false,
          expiresAt: null,
          expired: false,
          sortOrder: persisted.sortOrder ?? chat.sortOrder,
        } : chat),
      }))
      queryClient.setQueryData<ServerChat>(chatKey(id), (chat) => chat ? {
        ...chat,
        ...normalized,
        responses: chat.responses,
        attachments: chat.attachments,
      } : normalized)
      await queryClient.invalidateQueries({ queryKey: chatsKey() })
      return normalized
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'temporary_chat_expired' || error.status === 404)) {
        get().markTemporaryExpired(id)
      }
      throw error
    }
  },

  abandonTemporaryChat: (requestedId) => {
    const id = requestedId ?? get().activeTemporaryChatId
    if (!id) return
    const chat = chatById(get().chats, id)
    if (!chat?.temporary) {
      set((state) => ({
        activeTemporaryChatId: state.activeTemporaryChatId === id ? null : state.activeTemporaryChatId,
      }))
      return
    }
    const responseIds = new Set(chat.messages.filter((message) => message.role === 'assistant').map((message) => message.id))
    for (const [responseId, chatId] of Object.entries(get().responseChatIds)) {
      if (chatId === id) responseIds.add(responseId)
    }
    for (const responseId of responseIds) {
      pendingOptimisticResponses.delete(responseId)
      accumulatedResponseSnapshots.delete(responseId)
      const pending = pendingResponseEvents.get(responseId)
      if (pending) {
        clearTimeout(pending.timer)
        pendingResponseEvents.delete(responseId)
      }
    }
    set((state) => {
      const responseSequences = { ...state.responseSequences }
      for (const responseId of responseIds) delete responseSequences[responseId]
      return {
        summaryVersion: state.summaryVersion + 1,
        activeTemporaryChatId: state.activeTemporaryChatId === id ? null : state.activeTemporaryChatId,
        activeChatId: state.activeChatId === id ? null : state.activeChatId,
        chats: state.chats.filter((item) => item.id !== id),
        streamingIds: state.streamingIds.filter((responseId) => !responseIds.has(responseId)),
        responseSequences,
        responseChatIds: Object.fromEntries(Object.entries(state.responseChatIds).filter(([, chatId]) => chatId !== id)),
      }
    })
    queryClient.setQueryData<ServerChat[]>(chatsKey(), (rows) => rows?.filter((row) => row.id !== id))
    const userId = currentUserId()
    if (userId) void clearLocalChats(userId, [id]).catch(() => undefined)
    else queryClient.removeQueries({ queryKey: chatKey(id), exact: true })
  },

  markTemporaryExpired: (id) => set((state) => ({
    streamingIds: state.streamingIds.filter((responseId) => state.responseChatIds[responseId] !== id),
    chats: state.chats.map((chat) => chat.id === id && chat.temporary ? { ...chat, expired: true } : chat),
  })),

  setChatAutoExpiration: (id, enabled) => {
    const chat = chatById(get().chats, id)
    if (!chat || chat.temporary) return
    const previous = chat.expiresAt
    const expiresAt = enabled ? automaticExpirationDeadline() : null
    if (enabled && expiresAt === null) return
    const expiresAtIso = expiresAt === null ? null : new Date(expiresAt).toISOString()
    set((state) => ({
      summaryVersion: state.summaryVersion + 1,
      chats: state.chats.map((item) => item.id === id ? { ...item, expiresAt } : item),
    }))
    queryClient.setQueryData<ServerChat[]>(chatsKey(), (rows) => rows?.map((row) => (
      row.id === id ? { ...row, expiresAt: expiresAtIso } : row
    )))
    queryClient.setQueryData<ServerChat>(chatKey(id), (row) => row ? { ...row, expiresAt: expiresAtIso } : row)
    void enqueueChatMutation(id, () => optimisticRequest('PATCH', `/api/chats/${id}`, { autoExpire: enabled }))
      .then(() => Promise.all([
        queryClient.invalidateQueries({ queryKey: chatsKey() }),
        queryClient.invalidateQueries({ queryKey: chatKey(id) }),
      ]))
      .catch(() => {
        const previousIso = previous === null ? null : new Date(previous).toISOString()
        set((state) => ({
          summaryVersion: state.summaryVersion + 1,
          chats: state.chats.map((item) => item.id === id ? { ...item, expiresAt: previous } : item),
        }))
        queryClient.setQueryData<ServerChat[]>(chatsKey(), (rows) => rows?.map((row) => (
          row.id === id ? { ...row, expiresAt: previousIso } : row
        )))
        queryClient.setQueryData<ServerChat>(chatKey(id), (row) => row ? { ...row, expiresAt: previousIso } : row)
      })
  },

  deleteChat: (id) => {
    const userId = currentUserId()
    let streamingCleared = false
    set((state) => {
      const removed = chatById(state.chats, id)
      const removedIds = new Set(
        removed?.messages.filter((message) => message.role === 'assistant').map((message) => message.id) ?? [],
      )
      for (const [responseId, chatId] of Object.entries(state.responseChatIds)) {
        if (chatId === id) removedIds.add(responseId)
      }
      const responseSequences = { ...state.responseSequences }
      for (const responseId of removedIds) {
        delete responseSequences[responseId]
        accumulatedResponseSnapshots.delete(responseId)
        const pending = pendingResponseEvents.get(responseId)
        if (pending) {
          clearTimeout(pending.timer)
          pendingResponseEvents.delete(responseId)
        }
      }
      const nextStreamingIds = state.streamingIds.filter((responseId) => !removedIds.has(responseId))
      streamingCleared = state.streamingIds.length > 0 && nextStreamingIds.length === 0
      return {
        summaryVersion: state.summaryVersion + 1,
        activeChatId: state.activeChatId === id ? null : state.activeChatId,
        unavailableChatId: state.unavailableChatId === id ? null : state.unavailableChatId,
        chats: state.chats.filter((chat) => chat.id !== id),
        streamingIds: nextStreamingIds,
        responseSequences,
        responseChatIds: Object.fromEntries(Object.entries(state.responseChatIds).filter(([, chatId]) => chatId !== id)),
      }
    })
    if (streamingCleared) flushDeferredStreamingPersistence()
    queryClient.setQueryData(chatsKey(), (rows: ServerChat[] | undefined) => rows?.filter((row) => row.id !== id))
    if (userId && useSettings.getState().trashRetention === 'instant') {
      void clearLocalChats(userId, [id]).catch(() => undefined)
    }
    return settled([optimisticRequest('DELETE', `/api/chats/${id}`)])
  },
  recoverChats: async (ids) => {
    try {
      await Promise.all(ids.map((id) => apiRequest(`/api/chats/${id}/recover`, { method: 'POST' })))
    } finally {
      // The chat list puts recovered chats back where they were.
      await queryClient.invalidateQueries({ queryKey: chatsKey() })
    }
  },
  duplicateChat: async (id) => {
    const copy = await apiRequest<ServerChat>(`/api/chats/${id}/duplicate`, { method: 'POST' })
    queryClient.setQueryData(chatsKey(), (rows: ServerChat[] | undefined) => rows && [...rows.filter((row) => row.id !== copy.id), copy])
    set((state) => ({ summaryVersion: state.summaryVersion + 1, chats: [...state.chats.filter((chat) => chat.id !== copy.id), toChat(copy)] }))
    return copy.id
  },
  renameChat: (id, rawTitle) => {
    const title = truncateChatTitle(rawTitle)
    if (!title) return
    set((state) => ({ summaryVersion: state.summaryVersion + 1, chats: state.chats.map((chat) => chat.id === id ? { ...chat, title } : chat) }))
    void optimisticRequest('PATCH', `/api/chats/${id}`, { title })
  },
  setChatFileScope: (id, fileScopeIds) => {
    const chat = chatById(get().chats, id)
    if (!chat) return
    // The server drops the modes of removed items too.
    const fileScopeAccess = scopedFileAccess(fileScopeIds, chat.fileScopeAccess ?? {})
    set((state) => {
      const target = chatById(state.chats, id)
      return target
        ? { chats: replaceChatInList(state.chats, id, { ...target, fileScopeIds, fileScopeAccess }, { nonSummary: true }) }
        : state
    })
    saveChatFileScope(id, { fileScopeIds }, {
      current: (item) => item.fileScopeIds === fileScopeIds,
      revert: { fileScopeIds: chat.fileScopeIds, fileScopeAccess: chat.fileScopeAccess },
    })
  },
  setChatFileChangeMode: (id, fileChangeMode) => {
    const chat = chatById(get().chats, id)
    if (!chat) return
    // The chat's mode replaces any an older client set per item.
    const fileScopeAccess = {}
    set((state) => {
      const target = chatById(state.chats, id)
      return target
        ? { chats: replaceChatInList(state.chats, id, { ...target, fileChangeMode, fileScopeAccess }, { nonSummary: true }) }
        : state
    })
    saveChatFileScope(id, { fileChangeMode }, {
      current: (item) => item.fileChangeMode === fileChangeMode && item.fileScopeAccess === fileScopeAccess,
      revert: { fileChangeMode: chat.fileChangeMode, fileScopeAccess: chat.fileScopeAccess },
    })
  },
  revokeChatFilesBrowse: (id) => {
    const chat = chatById(get().chats, id)
    if (!chat?.filesBrowseAllowed) return
    set((state) => {
      const target = chatById(state.chats, id)
      return target
        ? { chats: replaceChatInList(state.chats, id, { ...target, filesBrowseAllowed: false }, { nonSummary: true }) }
        : state
    })
    saveChatFileScope(id, { filesBrowseAllowed: false }, {
      current: (item) => item.filesBrowseAllowed === false,
      revert: { filesBrowseAllowed: true },
    })
  },
  answerFilesPermission: async (responseId, itemId, decision) => {
    await optimisticRequest('POST', `/api/responses/${responseId}/files-permission`, { itemId, decision })
  },
  togglePin: (id) => {
    const chat = chatById(get().chats, id)
    if (!chat) return
    const nextPinned = !chat.pinned
    const others = get().chats.filter((item) => item.id !== id)
    // Pinned Files items share the pinned list, so a chat pinned now goes after them too.
    const maxPinnedOrder = others
      .filter((item) => item.pinned)
      .reduce((max, item) => Math.max(max, item.sortOrder), pinnedItemsCeiling())
    // Unpinned chats return to the top of their folder or the unfiled list.
    const sortOrder = nextPinned ? maxPinnedOrder + 1 : topOrderIn(others, chat.folderId)
    set((state) => ({
      summaryVersion: state.summaryVersion + 1,
      chats: state.chats.map((item) => item.id === id ? { ...item, pinned: nextPinned, sortOrder } : item),
    }))
    // Refiled in its folder, the server places it above that folder's Files items too.
    void optimisticRequest('PATCH', `/api/chats/${id}`, nextPinned ? { pinned: true, sortOrder } : { pinned: false, folderId: chat.folderId })
  },
  moveToFolder: (id, folderId, position) => {
    if (chatById(get().chats, id)?.pinned) {
      // Pinned chats keep their pinned position; the folder applies once they are unpinned.
      set((state) => ({ summaryVersion: state.summaryVersion + 1, chats: state.chats.map((chat) => chat.id === id ? { ...chat, folderId, inFilesRoot: false } : chat) }))
      return settled([optimisticRequest('PATCH', `/api/chats/${id}`, { folderId })])
    }
    return placeInChatList(id, folderId, position)
  },
  unpinChat: (id, folderId, position) => {
    if (!chatById(get().chats, id)?.pinned) return Promise.resolve()
    return placeInChatList(id, folderId, position, { pinned: false })
  },
  reorderFolderChats: (folderId, fromId, toId, edge) => {
    reorderChatList(orderedChatIds(chatListMembers(get().chats, folderId)), fromId, toId, edge)
  },
  reorderLooseChats: (fromId, toId, edge) => {
    reorderChatList(orderedChatIds(looseChats(get().chats)), fromId, toId, edge)
  },
  shareChat: async (id, selection) => {
    const share = await apiRequest<{ token: string }>('/api/chat-shares/create', {
      method: 'POST',
      body: { chatId: id, ...selection },
      idempotencyKey: crypto.randomUUID(),
    })
    return `${runtimeInstanceUrl()}/share/${share.token}`
  },
  archiveChat: (id, archiveFolderId) => {
    set((state) => ({
      summaryVersion: state.summaryVersion + 1,
      chats: state.chats.map((chat) => chat.id === id ? { ...chat, pinned: false, folderId: archiveFolderId, inFilesRoot: false } : chat),
    }))
    return settled([optimisticRequest('POST', '/api/sidebar/archive', { chatIds: [id] })])
  },

  stagePendingMessage: (input) => {
    const id = input.chatId ?? crypto.randomUUID()
    const responseId = input.responseId ?? crypto.randomUUID()
    const timestamp = input.createdAt ?? Date.now()
    const newChatExpiresAt = !input.chatId && !input.temporary && input.autoExpire
      ? automaticExpirationDeadline(timestamp)
      : null
    const userMessage: Message = {
      id: `${responseId}:input`,
      role: 'user',
      content: input.content,
      timestamp,
      done: true,
      attachments: input.attachments.length ? input.attachments : undefined,
      deliveryStatus: 'uploading',
      pendingSubmissionId: responseId,
    }
    set((state) => {
      const existing = chatById(state.chats, id)
      const titleSource = referencePreviewText(input.content) || (input.attachments[0]?.name ?? 'Message')
      const title = titleSource.length > 42 ? `${titleSource.slice(0, 42)}…` : titleSource
      const updated: Chat = existing
        ? {
            ...existing,
            updatedAt: timestamp,
            messages: existing.messages.some((message) => message.id === userMessage.id)
              ? existing.messages.map((message) => message.id === userMessage.id ? userMessage : message)
              : [...existing.messages, userMessage],
          }
        : {
            id,
            title,
            modelId: input.modelId,
            messages: [userMessage],
            createdAt: timestamp,
            updatedAt: timestamp,
            pinned: false,
            folderId: null,
            sortOrder: 0,
            tags: [],
            temporary: input.temporary,
            fileScopeIds: input.fileScopeIds ?? [],
            fileScopeAccess: scopedFileAccess(input.fileScopeIds ?? [], input.fileScopeAccess ?? {}),
            // The mode chosen in the new-chat composer; the request that creates the chat sends it.
            fileChangeMode: useSettings.getState().agentFileChangeMode,
            expiresAt: input.temporary ? timestamp + 48 * 60 * 60 * 1_000 : newChatExpiresAt,
            expired: false,
            provisional: true,
            awaitingSummary: !input.temporary,
          }
      return {
        summaryVersion: state.summaryVersion + 1,
        chats: existing ? state.chats.map((chat) => chat.id === id ? updated : chat) : [updated, ...state.chats],
        activeChatId: id,
        activeTemporaryChatId: input.temporary || existing?.temporary ? id : state.activeTemporaryChatId,
      }
    })
    return { chatId: id, responseId }
  },

  stagePendingQueuedMessage: (input) => {
    const timestamp = input.createdAt ?? Date.now()
    const now = new Date(timestamp).toISOString()
    const currentQueue = chatById(get().chats, input.chatId)?.queuedMessages ?? []
    const queuedMessage: QueuedMessage = {
      id: input.responseId,
      chatId: input.chatId,
      content: input.content,
      modelId: input.modelId,
      presetSelections: input.presetSelections,
      agentMode: input.agentMode,
      position: Math.max(-1, ...currentQueue.map((message) => message.position)) + 1,
      status: 'pending',
      error: null,
      attachments: input.attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.size,
        localUploadId: attachment.localUploadId,
      })),
      createdAt: now,
      updatedAt: now,
      pendingSubmissionId: input.responseId,
    }
    pendingOptimisticQueuedMessages.set(queuedMessage.id, queuedMessage)
    set((state) => {
      const target = chatById(state.chats, input.chatId)
      if (!target) return state
      const queuedMessages = (target.queuedMessages ?? []).some((message) => message.id === queuedMessage.id)
        ? (target.queuedMessages ?? []).map((message) => message.id === queuedMessage.id ? queuedMessage : message)
        : [...(target.queuedMessages ?? []), queuedMessage]
      return {
        chats: replaceChatInList(
          state.chats,
          input.chatId,
          { ...target, updatedAt: timestamp, queuedMessages },
          { nonSummary: true },
        ),
      }
    })
  },

  removePendingMessage: (chatId, responseId) => {
    pendingOptimisticQueuedMessages.delete(responseId)
    set((state) => {
      const target = chatById(state.chats, chatId)
      if (!target) return state
      return {
        chats: replaceChatInList(
          state.chats,
          chatId,
          {
            ...target,
            messages: target.messages.filter((message) => message.id !== `${responseId}:input`),
            queuedMessages: (target.queuedMessages ?? []).filter((message) => (
              message.id !== responseId && message.pendingSubmissionId !== responseId
            )),
          },
          { nonSummary: true },
        ),
      }
    })
  },

  sendMessage: (chatId, content, modelId, attachments = [], temporary = false, autoExpire = false, staged) => {
    const userId = currentUserId()
    if (!userId) return chatId ?? ''
    const id = staged?.targetChatId ?? chatId ?? crypto.randomUUID()
    if (!chatId) webChatStarted.ignoreLocal(localAccountKey(userId), id)
    const responseId = staged?.responseId ?? crypto.randomUUID()
    const timestamp = Date.now()
    const newChatExpiresAt = !chatId && !temporary && autoExpire ? automaticExpirationDeadline(timestamp) : null
    const cachedChat = queryClient.getQueryData<ServerChat>(chatKey(id))
    const currentChat = chatById(get().chats, id)
    if (currentChat?.temporary && currentChat.expired) return id
    const parentResponseId = cachedChat?.activeBranchLeafId ?? cachedChat?.activeResponseId ?? null
    const generation = resolveGeneration(
      chatOptionsFor(getCatalogModel(modelId), useModelConfig.getState().overrides),
      staged?.presetSelections ?? useSettings.getState().generation[modelId],
      modelId,
    )
    const agentMode = staged?.agentMode ?? currentAgentMode(modelId)
    // Only an Agent reply can use the computer.
    const computer = agentMode ? staged?.computer : undefined
    if (staged?.computer && !computer) endComputerSession(staged.computer.sessionId)
    if (computer) linkComputerSessionToResponse(computer.sessionId, responseId)
    const userMessage: Message = {
      id: `${responseId}:input`,
      role: 'user',
      content,
      timestamp,
      done: true,
      attachments: attachments.length ? attachments : undefined,
    }
    const assistantMessage: Message = {
      id: responseId, role: 'assistant', content: '', modelId,
      timestamp: timestamp + 1, done: false, presetSelections: generation.selections,
      agentMode,
    }
    set((state) => {
      const existing = chatById(state.chats, id)
      const titleSource = referencePreviewText(content) || (attachments[0]?.name ?? 'Image')
      const title = titleSource.length > 42 ? `${titleSource.slice(0, 42)}…` : titleSource
      const updated: Chat = existing
        ? {
          ...existing,
          history: existing.history ? { ...existing.history, leafId: responseId } : undefined,
          updatedAt: timestamp,
          expiresAt: existing.temporary ? timestamp + 48 * 60 * 60 * 1_000 : existing.expiresAt,
          messages: staged && existing.messages.some((message) => message.id === userMessage.id)
            ? existing.messages.flatMap((message) => message.id === userMessage.id ? [userMessage, assistantMessage] : [message])
            : [...existing.messages, userMessage, assistantMessage],
        }
        : {
          id,
          title,
          modelId,
          messages: [userMessage, assistantMessage],
          createdAt: timestamp,
          updatedAt: timestamp,
          pinned: false,
          folderId: null,
          sortOrder: 0,
          tags: [],
          temporary,
          fileScopeIds: [],
          fileChangeMode: useSettings.getState().agentFileChangeMode,
          expiresAt: temporary ? timestamp + 48 * 60 * 60 * 1_000 : newChatExpiresAt,
          expired: false,
          // Request completion enables follow-up responses. List visibility has
          // a separate acknowledgement: an older summaries request can finish
          // after /api/chats/start and still omit this chat.
          provisional: true,
          awaitingSummary: !temporary,
        }
      return {
        summaryVersion: state.summaryVersion + 1,
        chats: existing ? state.chats.map((chat) => chat.id === id ? updated : chat) : [updated, ...state.chats],
        activeChatId: id,
        activeTemporaryChatId: temporary || existing?.temporary ? id : state.activeTemporaryChatId,
        streamingIds: addStreamingId(state.streamingIds, responseId),
        responseChatIds: { ...state.responseChatIds, [responseId]: id },
      }
    })
    const selectionVersion = cacheOptimisticTurn({
      chatId: id,
      responseId,
      content,
      modelId: generation.effectiveModelId || modelId,
      displayModelId: modelId,
      title: truncateChatTitle(referencePreviewText(content) || attachments[0]?.name || '') || 'Image',
      temporary,
      expiresAt: newChatExpiresAt === null ? null : new Date(newChatExpiresAt).toISOString(),
      attachments,
      presetSelections: generation.selections,
      createdAt: timestamp,
      parentResponseId,
    })

    const dispatch = (async () => {
      const responseBody = {
        timeZone: deviceTimeZone(),
        clientId: responseId,
        parentResponseId,
        input: content,
        modelId,
        presetSelections: generation.selections,
        attachmentIds: attachments.map((attachment) => attachment.id),
        agentMode,
        ...(computer ? { computer } : {}),
        ...(staged?.usedDictation ? { usedDictation: true } : {}),
      }
      const path = chatId ? `/api/chats/${id}/responses` : '/api/chats/start'
      const body = chatId ? responseBody : {
        chat: {
          clientId: id,
          modelId,
          title: truncateChatTitle(referencePreviewText(content) || attachments[0]?.name || '') || 'Image',
          temporary,
          autoExpire,
          // Staging put the scope on the provisional chat.
          fileScopeIds: currentChat?.fileScopeIds ?? [],
          fileScopeAccess: currentChat?.fileScopeAccess ?? {},
          // Sent here, not left to the account setting: that syncs on its own and may still be behind.
          fileChangeMode: currentChat?.fileChangeMode ?? useSettings.getState().agentFileChangeMode,
        },
        response: responseBody,
      }
      const result = await enqueueChatMutation(id, () => optimisticRequest('POST', path, body, {
        queueOffline: !(temporary || currentChat?.temporary),
      })) as { response?: ResponseSnapshot } | undefined
      set((state) => {
        const target = chatById(state.chats, id)
        if (!target || target.provisional === false) return state
        return {
          chats: replaceChatInList(state.chats, id, { ...target, provisional: false }, { nonSummary: true }),
        }
      })
      const serverId = result?.response?.responseId
      if (serverId && serverId !== responseId) {
        relinkComputerResponse(responseId, serverId)
        const clientUserId = `${responseId}:input`
        const serverUserId = `${serverId}:input`
        set((state) => {
          const responseSequences = { ...state.responseSequences }
          if (responseSequences[responseId] != null) {
            responseSequences[serverId] = Math.max(responseSequences[serverId] ?? 0, responseSequences[responseId] ?? 0)
            delete responseSequences[responseId]
          }
          const target = chatById(state.chats, id)
          return {
            streamingIds: replaceStreamingId(state.streamingIds, responseId, serverId),
            responseSequences,
            responseChatIds: Object.fromEntries(Object.entries(state.responseChatIds).map(([entryId, chatId]) => [
              entryId === responseId ? serverId : entryId,
              chatId,
            ])),
            chats: target
              ? replaceChatInList(
                  state.chats,
                  id,
                  {
                    ...target,
                    messages: target.messages.map((message) => {
                      if (message.id === responseId) return { ...message, id: serverId }
                      if (message.id === clientUserId) return { ...message, id: serverUserId }
                      return message
                    }),
                  },
                  { nonSummary: true },
                )
              : state.chats,
          }
        })
        queryClient.setQueryData<ServerChat>(chatKey(id), (chat) => {
          if (!chat?.responses) return chat
          return {
            ...chat,
            activeResponseId: chat.activeResponseId === responseId ? serverId : chat.activeResponseId,
            activeBranchLeafId: chat.activeBranchLeafId === responseId ? serverId : chat.activeBranchLeafId,
            responses: chat.responses.map((response) => response.id !== responseId ? response : {
              ...response,
              id: serverId,
              snapshot: { ...response.snapshot, responseId: serverId },
            }),
          }
        })
      }
      if (result !== undefined) branchSelectionIntents.clear(id, selectionVersion)
      await queryClient.invalidateQueries({ queryKey: chatsKey() })
      await queryClient.invalidateQueries({ queryKey: chatKey(id) })
    })()
    const trackedDispatch = dispatch.then(() => undefined)
    responseDispatches.set(responseId, trackedDispatch)
    void trackedDispatch.catch(() => undefined).finally(() => {
      if (responseDispatches.get(responseId) === trackedDispatch) responseDispatches.delete(responseId)
    })
    void dispatch.catch((error: unknown) => {
      endComputerSession(computer?.sessionId)
      const expired = error instanceof ApiError
        && (error.code === 'temporary_chat_expired' || (error.status === 404 && get().chats.some((chat) => chat.id === id && chat.temporary)))
      const errorMessage = expired
        ? 'This temporary chat has expired and cannot be recovered.'
        : computerSendErrorMessage(error) ?? (error instanceof Error ? error.message : 'Unable to generate a response')
      const failedAt = new Date().toISOString()
      set((state) => {
        const target = chatById(state.chats, id)
        const targetMessage = target ? messageById(target.messages, responseId) : undefined
        return {
          streamingIds: removeStreamingId(state.streamingIds, responseId),
          chats: target && targetMessage
            ? replaceChatInList(
                state.chats,
                id,
                {
                  ...target,
                  messages: replaceMessageInList(target.messages, responseId, {
                    ...targetMessage,
                    done: true,
                    error: errorMessage,
                  }),
                },
                { nonSummary: true },
              )
            : state.chats,
        }
      })
      if (get().streamingIds.length === 0) flushDeferredStreamingPersistence()
      queryClient.setQueryData<ServerChat>(chatKey(id), (chat) => {
        if (!chat?.responses) return chat
        return {
          ...chat,
          responses: chat.responses.map((response) => response.id !== responseId ? response : {
            ...response,
            status: 'failed',
            rejectedSend: error instanceof ApiError && error.code === 'insufficient_balance'
              ? { startChat: !chatId ? { temporary, autoExpire } : undefined }
              : undefined,
            error: { message: errorMessage },
            completedAt: failedAt,
            snapshot: {
              ...response.snapshot,
              status: 'failed',
              error: { message: errorMessage },
              updatedAt: failedAt,
            },
          }),
        }
      })
      const failedResponse = queryClient.getQueryData<ServerChat>(chatKey(id))?.responses?.find((response) => response.id === responseId)
      const pending = pendingOptimisticResponses.get(responseId)
      if (failedResponse && pending) pendingOptimisticResponses.set(responseId, { ...pending, response: failedResponse })
      if (expired) get().markTemporaryExpired(id)
    })
    return id
  },

  enqueueMessage: async (chatId, input, messageAttachments, stagedQueueId) => {
    input = { ...input, timeZone: deviceTimeZone() }
    // Only an Agent reply can use the computer.
    if (input.computer && !input.agentMode) {
      endComputerSession(input.computer.sessionId)
      input = { ...input, computer: undefined }
    }
    const now = new Date().toISOString()
    const currentQueue = chatById(get().chats, chatId)?.queuedMessages ?? []
    const staged = stagedQueueId
      ? currentQueue.find((message) => message.id === stagedQueueId || message.pendingSubmissionId === stagedQueueId)
      : undefined
    const optimistic: QueuedMessage = {
      id: staged?.id ?? crypto.randomUUID(),
      chatId,
      content: input.input,
      modelId: input.modelId,
      presetSelections: input.presetSelections,
      agentMode: input.agentMode,
      position: staged?.position ?? Math.max(-1, ...currentQueue.map((message) => message.position)) + 1,
      status: 'pending',
      error: null,
      attachments: messageAttachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.size,
      })),
      createdAt: staged?.createdAt ?? now,
      updatedAt: now,
    }
    pendingOptimisticQueuedMessages.set(optimistic.id, optimistic)
    set((state) => {
      const target = chatById(state.chats, chatId)
      if (!target) return state
      const queuedMessages = (target.queuedMessages ?? []).some((message) => message.id === optimistic.id)
        ? (target.queuedMessages ?? []).map((message) => message.id === optimistic.id ? optimistic : message)
        : [...(target.queuedMessages ?? []), optimistic]
      return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages }, { nonSummary: true }) }
    })
    try {
      const result = await apiRequest<{ queuedMessage: QueuedMessage | null }>(`/api/chats/${chatId}/queued-messages`, {
        method: 'POST', body: input,
      })
      // Without a queued message the server started the reply at once; observing the chat links it.
      if (input.computer && result.queuedMessage) linkComputerSessionToQueued(input.computer.sessionId, result.queuedMessage.id)
      pendingOptimisticQueuedMessages.delete(optimistic.id)
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        const queuedMessages = (target.queuedMessages ?? []).flatMap((message) => {
          if (message.id !== optimistic.id) return [message]
          return result.queuedMessage ? [result.queuedMessage] : []
        })
        return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages }, { nonSummary: true }) }
      })
      await queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
      await queryClient.invalidateQueries({ queryKey: chatsKey() })
    } catch (error) {
      endComputerSession(input.computer?.sessionId)
      pendingOptimisticQueuedMessages.delete(optimistic.id)
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        return {
          chats: replaceChatInList(
            state.chats,
            chatId,
            { ...target, queuedMessages: (target.queuedMessages ?? []).filter((message) => message.id !== optimistic.id) },
            { nonSummary: true },
          ),
        }
      })
      throw withComputerSendError(error)
    }
  },

  updateQueuedMessage: async (chatId, messageId, input, messageAttachments = []) => {
    if (input.action === 'save_edit') input = { ...input, timeZone: deviceTimeZone() }
    const previous = chatById(get().chats, chatId)?.queuedMessages ?? []
    const updatedAt = new Date().toISOString()
    set((state) => {
      const target = chatById(state.chats, chatId)
      if (!target) return state
      const queuedMessages = (target.queuedMessages ?? []).map((message) => {
        if (message.id !== messageId) return message
        if (input.action === 'begin_edit') return { ...message, status: 'editing' as const, error: null, updatedAt }
        if (input.action === 'cancel_edit') return { ...message, status: 'pending' as const, error: null, updatedAt }
        return {
          ...message,
          content: input.input,
          modelId: input.modelId,
          presetSelections: input.presetSelections,
          agentMode: input.agentMode,
          attachments: messageAttachments.map((attachment) => ({
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.size,
          })),
          status: 'pending' as const,
          error: null,
          updatedAt,
        }
      })
      return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages }, { nonSummary: true }) }
    })
    try {
      const result = await apiRequest<{ queuedMessage: QueuedMessage | null }>(`/api/chats/${chatId}/queued-messages/${messageId}`, {
        method: 'PATCH', body: input,
      })
      if (input.action === 'save_edit') {
        // The edit replaces the message's session (or drops it).
        endComputerQueued(messageId, input.computer?.sessionId)
        if (input.computer) linkComputerSessionToQueued(input.computer.sessionId, result.queuedMessage?.id ?? messageId)
      }
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        const queuedMessages = (target.queuedMessages ?? []).flatMap((message) => {
          if (message.id !== messageId) return [message]
          return result.queuedMessage ? [result.queuedMessage] : []
        })
        return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages }, { nonSummary: true }) }
      })
      await queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    } catch (error) {
      if (input.action === 'save_edit') endComputerSession(input.computer?.sessionId)
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages: previous }, { nonSummary: true }) }
      })
      throw withComputerSendError(error)
    }
  },

  reorderQueuedMessage: async (chatId, messageId, targetMessageId, edge) => {
    const previous = chatById(get().chats, chatId)?.queuedMessages ?? []
    const currentIds = previous.map((message) => message.id)
    const reorderedIds = reorderList(currentIds, messageId, targetMessageId, edge)
    if (reorderedIds === currentIds) return
    const byId = new Map(previous.map((message) => [message.id, message]))
    const optimistic = reorderedIds.flatMap((id, position) => {
      const message = byId.get(id)
      return message ? [{ ...message, position }] : []
    })
    set((state) => {
      const target = chatById(state.chats, chatId)
      if (!target) return state
      return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages: optimistic }, { nonSummary: true }) }
    })
    try {
      const result = await apiRequest<{ queuedMessages: QueuedMessage[] }>(
        `/api/chats/${chatId}/queued-messages/${messageId}/reorder`,
        { method: 'PATCH', body: { targetMessageId, edge } },
      )
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages: result.queuedMessages }, { nonSummary: true }) }
      })
      await queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    } catch (error) {
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages: previous }, { nonSummary: true }) }
      })
      throw error
    }
  },

  deleteQueuedMessage: async (chatId, messageId) => {
    const previous = chatById(get().chats, chatId)?.queuedMessages ?? []
    set((state) => {
      const target = chatById(state.chats, chatId)
      if (!target) return state
      return {
        chats: replaceChatInList(
          state.chats,
          chatId,
          { ...target, queuedMessages: (target.queuedMessages ?? []).filter((message) => message.id !== messageId) },
          { nonSummary: true },
        ),
      }
    })
    try {
      await apiRequest(`/api/chats/${chatId}/queued-messages/${messageId}`, { method: 'DELETE' })
      endComputerQueued(messageId)
      await queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    } catch (error) {
      set((state) => {
        const target = chatById(state.chats, chatId)
        if (!target) return state
        return { chats: replaceChatInList(state.chats, chatId, { ...target, queuedMessages: previous }, { nonSummary: true }) }
      })
      throw error
    }
  },

  regenerate: (chatId, messageId, selection) => {
    const { modelId } = selection
    const generation = resolveGeneration(
      chatOptionsFor(getCatalogModel(modelId), useModelConfig.getState().overrides),
      selection.presetSelections,
      modelId,
    )
    const agentMode = selection.agentMode
      && Boolean(getCatalogModel(modelId).agentEnabled)
      && useCatalog.getState().agentAvailable
    // A regenerated Agent reply uses the chat's computer like a new message would, with its own session.
    const computerChoiceForReply = agentMode ? activeComputerChoice(chatId) : null
    const cached = queryClient.getQueryData<ServerChat>(chatKey(chatId))
    const source = cached?.responses?.find((response) => response.id === messageId)
    // A turn refused for a usage limit never reached the server, so there is no reply to regenerate: send it again.
    if (source?.rejectedSend) {
      const userMessage = messagesFromResponses([source], cached?.attachments ?? [])[0]!
      void (async () => {
        const prepared = computerChoiceForReply ? await prepareComputerSend(computerChoiceForReply) : undefined
        if (prepared && !prepared.ok) throw new Error(prepared.message)
        await get().editUserMessage({
          chatId,
          messageId,
          content: userMessage.content,
          modelId,
          attachments: userMessage.attachments ?? [],
          agentMode,
          presetSelections: selection.presetSelections,
          ...(prepared?.selection ? { computer: prepared.selection } : {}),
        })
      })().catch((error: unknown) => {
        // The refused turn stays, so it shows why this attempt failed rather than the earlier refusal.
        const message = error instanceof Error ? error.message : 'Unable to send the message'
        const failed = patchLocalResponse(chatId, messageId, (response) => ({
          ...response,
          error: { message },
          snapshot: { ...response.snapshot, error: { message } },
        }))
        if (failed) get().setDetailedChat(failed)
      })
      return
    }
    // A refused regenerate left only a local branch, so trying it again regenerates the reply it came from.
    const replacedId = source?.failedRegenerate ? messageId : undefined
    const targetId = source?.failedRegenerate?.sourceResponseId ?? messageId
    const responseId = crypto.randomUUID()
    const optimistic = cacheOptimisticBranch({
      chatId,
      sourceResponseId: messageId,
      responseId,
      modelId: generation.effectiveModelId || modelId,
      displayModelId: modelId,
      presetSelections: generation.selections,
      agentMode,
    })
    const selectionVersion = optimistic?.selectionVersion
      ?? branchSelectionIntents.select(chatId, responseId).version
    if (optimistic) get().setDetailedChat(optimistic.chat)
    let dispatched = false
    void enqueueChatMutation(chatId, async () => {
      const prepared = computerChoiceForReply ? await prepareComputerSend(computerChoiceForReply) : undefined
      if (prepared && !prepared.ok) throw new Error(prepared.message)
      const computer = prepared?.selection
      if (computer) linkComputerSessionToResponse(computer.sessionId, responseId)
      try {
        dispatched = true
        return await optimisticRequest('POST', `/api/messages/${targetId}/regenerate`, {
          timeZone: deviceTimeZone(),
          clientId: responseId,
          modelId,
          presetSelections: generation.selections,
          agentMode,
          ...(computer ? { computer } : {}),
        }, { queueOffline: !computer && !get().chats.some((chat) => chat.id === chatId && chat.temporary) })
      } catch (error) {
        endComputerSession(computer?.sessionId)
        throw withComputerSendError(error)
      }
    }).then((result) => {
      if (result === undefined) return
      if (replacedId) {
        const detail = dropLocalResponse(chatId, replacedId)
        if (detail) get().setDetailedChat(detail)
      }
      branchSelectionIntents.clear(chatId, selectionVersion)
      void queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    }).catch((error: unknown) => {
      const expired = error instanceof ApiError
        && (error.code === 'temporary_chat_expired' || (error.status === 404 && get().chats.some((chat) => chat.id === chatId && chat.temporary)))
      const message = expired
        ? 'This temporary chat has expired and cannot be recovered.'
        : error instanceof Error ? error.message : 'Unable to regenerate the response'
      // Retrying a refused regenerate keeps the new attempt in its place, so its error stays in view.
      let failed = failOptimisticResponse(chatId, responseId, replacedId ? responseId : messageId, selectionVersion, message)
      // The server stored nothing if the request never left (e.g. computer setup failed) or got a 4xx;
      // after a network or server error the reply may still exist.
      const refused = !dispatched || (error instanceof ApiError && error.status >= 400 && error.status < 500)
      if (refused && failed?.responses?.some((response) => response.id === responseId)) {
        failed = patchLocalResponse(chatId, responseId, (response) => ({ ...response, failedRegenerate: { sourceResponseId: targetId } }))
        if (replacedId) failed = dropLocalResponse(chatId, replacedId)
      }
      if (failed) get().setDetailedChat(failed)
      if (expired) get().markTemporaryExpired(chatId)
    })
  },
  continueResponse: (chatId, messageId) => {
    const cached = queryClient.getQueryData<ServerChat>(chatKey(chatId))
    const source = cached?.responses?.find((response) => response.id === messageId)
    if (!source || source.rejectedSend || source.failedRegenerate) return
    const agentMode = Boolean(source.agentMode)
    const computerChoiceForReply = agentMode ? activeComputerChoice(chatId) : null
    const responseId = crypto.randomUUID()
    const initialOutput = seedContinuedAgentOutput(source.output)
    const optimistic = cacheOptimisticBranch({
      chatId,
      sourceResponseId: messageId,
      responseId,
      modelId: source.modelId,
      displayModelId: source.displayModelId ?? source.modelId,
      presetSelections: source.presetSelections,
      agentMode,
      initialOutput,
    })
    const selectionVersion = optimistic?.selectionVersion
      ?? branchSelectionIntents.select(chatId, responseId).version
    if (optimistic) get().setDetailedChat(optimistic.chat)
    let dispatched = false
    void enqueueChatMutation(chatId, async () => {
      const prepared = computerChoiceForReply ? await prepareComputerSend(computerChoiceForReply) : undefined
      if (prepared && !prepared.ok) throw new Error(prepared.message)
      const computer = prepared?.selection
      if (computer) linkComputerSessionToResponse(computer.sessionId, responseId)
      try {
        dispatched = true
        return await optimisticRequest('POST', `/api/messages/${messageId}/continue`, {
          timeZone: deviceTimeZone(),
          clientId: responseId,
          ...(computer ? { computer } : {}),
        }, { queueOffline: !computer && !get().chats.some((chat) => chat.id === chatId && chat.temporary) })
      } catch (error) {
        endComputerSession(computer?.sessionId)
        throw withComputerSendError(error)
      }
    }).then((result) => {
      if (result === undefined) return
      branchSelectionIntents.clear(chatId, selectionVersion)
      void queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    }).catch((error: unknown) => {
      const expired = error instanceof ApiError
        && (error.code === 'temporary_chat_expired' || (error.status === 404 && get().chats.some((chat) => chat.id === chatId && chat.temporary)))
      const message = expired
        ? 'This temporary chat has expired and cannot be recovered.'
        : error instanceof Error ? error.message : 'Unable to continue the response'
      const refused = !dispatched || (error instanceof ApiError && error.status >= 400 && error.status < 500)
      if (refused) {
        const rolledBack = failOptimisticResponse(chatId, responseId, messageId, selectionVersion, message)
        let detail = rolledBack ? dropLocalResponse(chatId, responseId) : undefined
        detail = patchLocalResponse(chatId, messageId, (response) => ({
          ...response,
          error: { message },
          snapshot: { ...response.snapshot, error: { message } },
        })) ?? detail
        if (detail) get().setDetailedChat(detail)
      } else {
        const failed = failOptimisticResponse(chatId, responseId, messageId, selectionVersion, message)
        if (failed) get().setDetailedChat(failed)
      }
      if (expired) get().markTemporaryExpired(chatId)
    })
  },
  editUserMessage: async ({ chatId, messageId, content, modelId, attachments: editedAttachments, agentMode, computer: requestedComputer, presetSelections }) => {
    const computer = agentMode ? requestedComputer : undefined
    if (requestedComputer && !computer) endComputerSession(requestedComputer.sessionId)
    const generation = resolveGeneration(
      chatOptionsFor(getCatalogModel(modelId), useModelConfig.getState().overrides),
      presetSelections ?? useSettings.getState().generation[modelId],
      modelId,
    )
    const sourceResponseId = messageId.endsWith(':input') ? messageId.slice(0, -6) : messageId
    const cached = queryClient.getQueryData<ServerChat>(chatKey(chatId))
    const source = cached?.responses?.find((response) => response.id === sourceResponseId)
    const rejectedSend = source?.rejectedSend
    const previousActiveLeafId = cached?.activeBranchLeafId ?? cached?.activeResponseId ?? sourceResponseId
    const responseId = crypto.randomUUID()
    if (computer) linkComputerSessionToResponse(computer.sessionId, responseId)
    const optimistic = cacheOptimisticBranch({
      chatId,
      sourceResponseId,
      responseId,
      modelId: generation.effectiveModelId || modelId,
      displayModelId: modelId,
      presetSelections: generation.selections,
      editedInput: content,
      editedAttachments,
      agentMode,
    })
    const selectionVersion = optimistic?.selectionVersion
      ?? branchSelectionIntents.select(chatId, responseId).version
    if (optimistic) get().setDetailedChat(optimistic.chat)
    try {
      const selection = {
        timeZone: deviceTimeZone(),
        clientId: responseId,
        modelId,
        presetSelections: generation.selections,
        attachmentIds: editedAttachments.map((attachment) => attachment.id),
        agentMode,
        ...(computer ? { computer } : {}),
      }
      const responseBody = { ...selection, input: content, parentResponseId: source?.parentResponseId ?? null }
      const startChat = rejectedSend?.startChat
      const userId = currentUserId()
      if (startChat && userId) webChatStarted.ignoreLocal(localAccountKey(userId), chatId)
      const path = rejectedSend
        ? startChat ? '/api/chats/start' : `/api/chats/${chatId}/responses`
        : `/api/messages/${messageId}`
      const body = rejectedSend
        ? startChat ? {
          chat: {
            ...startChat, clientId: chatId, modelId, title: truncateChatTitle(referencePreviewText(content) || editedAttachments[0]?.name || '') || 'Image',
            fileChangeMode: chatById(get().chats, chatId)?.fileChangeMode ?? useSettings.getState().agentFileChangeMode,
          },
          response: responseBody,
        } : responseBody
        : { ...selection, content }
      const result = await enqueueChatMutation(chatId, () => optimisticRequest(rejectedSend ? 'POST' : 'PATCH', path, body, {
        queueOffline: !rejectedSend && !get().chats.some((chat) => chat.id === chatId && chat.temporary),
      }))
      if (result === undefined) return
      if (rejectedSend) {
        pendingOptimisticResponses.delete(sourceResponseId)
        const pending = pendingOptimisticResponses.get(responseId)
        if (pending) pendingOptimisticResponses.set(responseId, { ...pending, response: { ...pending.response, rejectedSend: undefined } })
        queryClient.setQueryData<ServerChat>(chatKey(chatId), (chat) => chat && ({
          ...chat,
          responses: withoutBranchResponse(chat.responses ?? [], sourceResponseId)
            .map((response) => response.id === responseId ? { ...response, rejectedSend: undefined } : response),
        }))
        const detail = queryClient.getQueryData<ServerChat>(chatKey(chatId))
        if (detail) get().setDetailedChat(detail)
        set((state) => {
          const target = chatById(state.chats, chatId)
          if (!target || target.provisional === false) return state
          return { chats: replaceChatInList(state.chats, chatId, { ...target, provisional: false }, { nonSummary: true }) }
        })
        void queryClient.invalidateQueries({ queryKey: chatsKey() })
      }
      branchSelectionIntents.clear(chatId, selectionVersion)
      void queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    } catch (error: unknown) {
      endComputerSession(computer?.sessionId)
      const expired = error instanceof ApiError
        && (error.code === 'temporary_chat_expired' || (error.status === 404 && get().chats.some((chat) => chat.id === chatId && chat.temporary)))
      const message = expired
        ? 'This temporary chat has expired and cannot be recovered.'
        : computerSendErrorMessage(error) ?? (error instanceof Error ? error.message : 'Unable to save and resend the message')
      let failed = failOptimisticResponse(chatId, responseId, previousActiveLeafId, selectionVersion, message)
      if (failed && rejectedSend) {
        pendingOptimisticResponses.delete(responseId)
        failed = { ...failed, responses: withoutBranchResponse(failed.responses ?? [], responseId) }
        queryClient.setQueryData(chatKey(chatId), failed)
        // Once the attempt is gone nothing can finish it, so it must stop counting as generating.
        set((state) => ({ streamingIds: removeStreamingId(state.streamingIds, responseId) }))
      }
      if (failed) get().setDetailedChat(failed)
      if (expired) get().markTemporaryExpired(chatId)
      throw withComputerSendError(error)
    }
  },
  editAssistantMessage: (chatId, messageId, content) => {
    const owner = queryClient.getQueryCache().find({ queryKey: chatKey(chatId), exact: true })
    const cached = queryClient.getQueryData<ServerChat>(chatKey(chatId))
    if (owner && cached) branchHistories.remember(owner, cached)
    void enqueueChatMutation(chatId, () => optimisticRequest('PATCH', `/api/messages/${messageId}`, { content }, {
      queueOffline: !get().chats.some((chat) => chat.id === chatId && chat.temporary),
    }))
      .then(() => queryClient.invalidateQueries({ queryKey: chatKey(chatId) }))
  },
  deleteMessage: (chatId, messageId) => {
    const owner = queryClient.getQueryCache().find({ queryKey: chatKey(chatId), exact: true })
    if (owner) branchHistories.delete(owner)
    void enqueueChatMutation(chatId, () => optimisticRequest('DELETE', `/api/messages/${messageId}`, undefined, {
      queueOffline: !get().chats.some((chat) => chat.id === chatId && chat.temporary),
    })).then(async () => {
      await queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
      await queryClient.invalidateQueries({ queryKey: chatsKey() })
    })
  },
  activateBranch: (chatId, responseId) => {
    const key = chatKey(chatId)
    const owner = queryClient.getQueryCache().find({ queryKey: key, exact: true })
    let cached = queryClient.getQueryData<ServerChat>(key)
    // A refused regenerate sits beside its saved sibling on the current page, never on a page of its own.
    // After a reload only the saved chat still marks it; before that, visited pages may hold stale copies.
    const cachedCopy = cached?.responses?.find((response) => response.id === responseId)
    const localOnly = Boolean(cachedCopy && (cachedCopy.failedRegenerate || pendingOptimisticResponses.get(responseId)?.response.failedRegenerate))
    if (owner && cached?.history) {
      branchHistories.remember(owner, cached)
      const window = localOnly ? undefined : branchHistories.find(owner, responseId)
      if (window) cached = mergeServerChatDetails(cached, { ...cached, ...window })
    }
    const intendedLeafId = cached?.responses?.some((response) => response.id === responseId)
      ? newestDescendantId(cached.responses, responseId)
      : responseId
    const selectionIntent = branchSelectionIntents.select(chatId, intendedLeafId)
    const intendedLeafAvailable = cached?.responses
      ? responseLineageDetailsAvailable(cached.responses, intendedLeafId)
      : false
    if (cached && intendedLeafAvailable) {
      const updated = { ...cached, activeResponseId: intendedLeafId, activeBranchLeafId: intendedLeafId }
      queryClient.setQueryData(chatKey(chatId), updated)
      get().setDetailedChat(updated)
      // The server never stored a refused regenerate; the selection intent keeps it shown across refetches.
      if (localOnly) return
    }
    void enqueueChatMutation(chatId, () => optimisticRequest('POST', `/api/messages/${responseId}/activate${cached?.history ? `?historyLimit=${HISTORY_PAGE_TURNS}` : ''}`, undefined, {
      queueOffline: !get().chats.some((chat) => chat.id === chatId && chat.temporary),
    })).then((rawResult) => {
      const result = rawResult as BranchActivationResult | undefined
      const activeBranchLeafId = result?.activeBranchLeafId
      if (!activeBranchLeafId) return
      // An activation from a removed query/account must not populate a new session.
      if (queryClient.getQueryCache().find({ queryKey: key, exact: true }) !== owner) return
      const current = queryClient.getQueryData<ServerChat>(key)
      if (!current) return
      const enriched = result.history && result.responses ? mergeServerChatDetails(current, {
        ...current, ...result, activeBranchLeafId,
      }) : {
        ...current,
        responses: mergeCachedResponseDetails(current.responses, result.responses),
      }
      if (owner) branchHistories.remember(owner, enriched)
      if (!branchSelectionIntents.isCurrent(chatId, selectionIntent.version)) return
      queryClient.setQueryData(key, enriched)
      branchSelectionIntents.clear(chatId, selectionIntent.version)
      if (!enriched.responses
        || (!result.history && !responseLineageDetailsAvailable(enriched.responses, activeBranchLeafId))) {
        void queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
        return
      }
      const updated = { ...enriched, activeResponseId: activeBranchLeafId, activeBranchLeafId }
      queryClient.setQueryData(chatKey(chatId), updated)
      get().setDetailedChat(updated)
    }).catch(() => {
      branchSelectionIntents.clear(chatId, selectionIntent.version)
      void queryClient.invalidateQueries({ queryKey: chatKey(chatId) })
    })
  },
  stopStreaming: (responseId) => {
    if (!responseId) return
    userStoppedResponseIds.add(responseId)
    let streamingCleared = false
    set((state) => {
      const affectedChatId = state.responseChatIds[responseId]
      const nextStreamingIds = removeStreamingId(state.streamingIds, responseId)
      streamingCleared = state.streamingIds.length > 0 && nextStreamingIds.length === 0
      const targetChat = affectedChatId ? chatById(state.chats, affectedChatId) : undefined
      const targetMessage = targetChat ? messageById(targetChat.messages, responseId) : undefined
      return {
        streamingIds: nextStreamingIds,
        chats: targetChat && targetMessage
          ? replaceChatInList(
              state.chats,
              targetChat.id,
              {
                ...targetChat,
                messages: replaceMessageInList(targetChat.messages, responseId, {
                  ...targetMessage,
                  done: true,
                }),
              },
              { nonSummary: true },
            )
          : state.chats,
      }
    })
    if (streamingCleared) flushDeferredStreamingPersistence()
    void optimisticRequest('POST', `/api/responses/${responseId}/cancel`)
  },
  continueWithoutAgent: async (responseId) => {
    if (!responseId) return
    await optimisticRequest('POST', `/api/responses/${responseId}/continue-without-agent`)
  },
  continuePastCostLimit: async (responseId) => {
    if (!responseId) return
    await optimisticRequest('POST', `/api/responses/${responseId}/continue-past-cost-limit`)
  },
}))

registerStreamingPersistenceGuard?.(() => useChat.getState().streamingIds.length > 0)
registerLocalChatLimitReader?.(() => useSettings.getState().localChatLimit)
onQueryPersistenceFlushed?.(evictInactiveChatQueries)
