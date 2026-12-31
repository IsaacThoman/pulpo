import { startTranscriptResidency } from '../../../providers/transcriptResidency'
import { resetTranscriptResidency } from '../../../data/transcriptResidency'
import { projectResidentChat, clearChatProjectors } from '../../../features/chat/projectorCache'
import { memo, useLayoutEffect, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { canContinueAgentOutput, idSchema } from '@pulpo/contracts'
import { hydrateEmbeddedResponseSnapshot } from '@pulpo/client-core'
import { useShallow } from 'zustand/react/shallow'
import { cacheNamespace, cachedChatSummaries, completeOutboxEntity, getValue, pruneCachedChatScope } from '../../../data/database'
import { enqueueCacheWrite } from '../../../data/writeBehind'
import { chatQuery, chatsQuery, deletedChatsQuery, foldersQuery, modelsQuery, queryKeys, type ModelCatalog } from '../../../data/queries'
import { ApiError, isNetworkError, mobileApi } from '../../../api/client'
import { queueOfflineMutation } from '../../../data/mutations'
import { type DisplayMessage } from '../../../features/chat/projection'
import { createFolder, deleteFolder, permanentlyDeleteChat, restoreChat, trashChat, updateChat, updateFolder } from '../../../features/chat/api'
import { useRealtimeStore, subscribeToChat, subscribeToResponse } from '../../../providers/realtimeStore'
import { preferencePatchForServer, preferencesFromServer, usePreferencesStore, type Preferences } from '../../../store/preferences'
import { useSessionStore } from '../../../store/session'
import type { ServerChat, ServerFolder } from '../../../types'
import type { ActivityStep, PrototypeAttachment, PrototypeChat, PrototypeMessage } from '../domain'
import { mapModel } from '../modelIdentity'
import { warmModelCatalogIcons } from './AiIconAssets'
import { EMPTY_PROTOTYPE_MESSAGES, selectChatDetailLoaded, selectChatMessages, selectChatQueuedMessages, usePrototypeStore, type PrototypeStore } from '../store/prototypeStore'
import { configureProductionActions } from './productionActions'
import { chatLoadIssue, nextModelCatalogStatus, serverLoadStatus } from './loadStatus'
import { reuseProjectedMessages } from './messageReuse'
import { mergeServerFolders } from './folderMetadata'
import { archiveSidebarItems } from '../../../features/sidebar/api'
import { moveChatPatch, pinChatPatch } from './chatPatches'
import { sidebarStateQuery } from '../../../features/sidebar/queries'
import { flushPendingSettingMutations, persistSettingMutation } from './settingMutations'
import {
  acknowledgeOptimisticChatList,
  clearPendingOptimisticResponses,
  pendingOptimisticChatIds,
  pendingOptimisticResponseIds,
  reconcileOptimisticResponses,
} from './optimisticResponses'
import {
  clearOptimisticBranchSelections,
  reconcileOptimisticBranchSelection,
} from './optimisticBranches'

function mapAttachment(attachment: DisplayMessage['attachments'][number]): PrototypeAttachment {
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    kind: attachment.mimeType.startsWith('image/') ? 'image' : 'file',
    status: 'ready',
  }
}

/** Token counts for the message footer; usage from older imports can lack the counts entirely. */
// oxlint-disable-next-line react/only-export-components -- message footer formatting shared with tests
export function usageMeta(usage: DisplayMessage['usage']): string | undefined {
  const inputTokens: unknown = usage?.inputTokens
  const outputTokens: unknown = usage?.outputTokens
  if (typeof inputTokens !== 'number' || typeof outputTokens !== 'number') return undefined
  return `${inputTokens.toLocaleString()}→${outputTokens.toLocaleString()} tok`
}

const mappedMessages = new WeakMap<DisplayMessage, PrototypeMessage>()
function mapMessage(message: DisplayMessage): PrototypeMessage {
  const existing = mappedMessages.get(message)
  if (existing) return existing
  const activity: ActivityStep[] = [
    ...(message.reasoning ? [{
      id: `${message.id}:reasoning`, kind: 'reasoning' as const, title: 'Reasoned about the request',
      detail: message.reasoning, durationMs: 0, status: message.status === 'completed' ? 'complete' as const : 'active' as const,
    }] : []),
    ...message.activity.map((item) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      detail: item.detail,
      durationMs: item.durationMs ?? 0,
      status: item.status === 'failed' ? 'failed' as const : item.status === 'completed' || item.status === 'complete' ? 'complete' as const : 'active' as const,
    })),
  ]
  const status: PrototypeMessage['status'] = message.status === 'completed' ? 'complete'
    : message.status === 'failed' ? 'failed'
      : message.status === 'cancelled' || message.status === 'incomplete' ? 'stopped'
        : message.status === 'queued' ? 'queued' : 'streaming'
  const mapped: PrototypeMessage = {
    id: message.id,
    role: message.role,
    text: message.text,
    createdAt: Date.parse(message.createdAt),
    requestReceivedAt: message.requestReceivedAt,
    firstReplyTextAt: message.firstReplyTextAt,
    initialResponseDurationMs: message.initialResponseDurationMs,
    latencyMs: message.latencyMs,
    modelId: message.modelId,
    attachments: message.attachments.map(mapAttachment),
    activity,
    status,
    error: message.error,
    outputItems: message.outputItems,
    agentMode: message.agentMode,
    canContinue: canContinueAgentOutput({ status: message.status, output: message.outputItems }),
    presetSelections: message.presetSelections,
    costMicros: message.costMicros,
    meta: usageMeta(message.usage),
    branches: message.branch.variants.length > 1 ? message.branch.variants.map((branch) => ({
      ...branch,
      createdAt: Date.parse(branch.createdAt),
    })) : undefined,
    activeBranch: message.branch.index,
  }
  mappedMessages.set(message, mapped)
  return mapped
}

/**
 * A server chat as the app's chat. `previous` is the app's current copy: a chat payload without a
 * Files scope (an optimistic detail, an offline start) keeps the scope it had, as on the web.
 */
function mapChat(chat: ServerChat, messages: PrototypeMessage[] = [], detailLoaded = false, previous?: PrototypeChat): PrototypeChat {
  return {
    id: chat.id,
    title: chat.title,
    modelId: chat.modelId,
    createdAt: Date.parse(chat.createdAt),
    updatedAt: Date.parse(chat.updatedAt),
    pinned: chat.pinned,
    folderId: chat.folderId,
    inFilesRoot: chat.inFilesRoot ?? false,
    // Chats cached before sort orders were synced fall back to creation order.
    sortOrder: chat.sortOrder ?? 0,
    temporary: chat.temporary,
    expiresAt: chat.expiresAt ? Date.parse(chat.expiresAt) : null,
    expired: false,
    detailLoaded: detailLoaded || chat.responses !== undefined,
    messages,
    queuedMessages: chat.queuedMessages,
    deletedAt: chat.deletedAt ? Date.parse(chat.deletedAt) : null,
    purgeAt: chat.purgeAt ? Date.parse(chat.purgeAt) : null,
    fileScopeIds: chat.fileScopeIds ?? previous?.fileScopeIds ?? [],
    fileScopeAccess: chat.fileScopeAccess ?? previous?.fileScopeAccess ?? {},
    fileChangeMode: chat.fileChangeMode ?? previous?.fileChangeMode,
    filesBrowseAllowed: chat.filesBrowseAllowed ?? previous?.filesBrowseAllowed ?? false,
  }
}

// The duplicate endpoint returns a summary. Only the copy's detail has its remapped message IDs.
// oxlint-disable-next-line react/only-export-components -- also called by the sidebar
export function insertDuplicatedChat(namespace: string, copy: ServerChat): void {
  const state = usePrototypeStore.getState()
  if (state.productionNamespace !== namespace || state.chats.some((chat) => chat.id === copy.id)) return
  state.upsertChat(mapChat(copy))
}

// oxlint-disable-next-line react/only-export-components -- shared with reconciliation tests and benchmark
export function applyProductionChatList(
  state: PrototypeStore,
  namespace: string,
  chats?: ServerChat[],
  deleted?: ServerChat[],
  folders?: ServerFolder[],
): Pick<PrototypeStore, 'chats' | 'folders'> {
  if (state.productionNamespace !== namespace) return state
  const oldChats = new Map(state.chats.map((chat) => [chat.id, chat]))
  // Selectors historically use the first match, while Files metadata uses the last.
  const firstChats = oldChats.size === state.chats.length
    ? oldChats
    : new Map(state.chats.map((chat) => [chat.id, chat] as const).reverse())
  const serverChats = [...(chats ?? []), ...(deleted ?? [])]
  const serverChatIds = new Set(serverChats.map((chat) => chat.id))
  acknowledgeOptimisticChatList(namespace, serverChatIds)
  const pendingChatIds = pendingOptimisticChatIds(namespace)
  const pendingLocalChats = state.chats.filter((chat) => pendingChatIds.has(chat.id) && !serverChatIds.has(chat.id))
  return {
    chats: [
      ...pendingLocalChats,
      ...serverChats.map((chat) => mapChat(
        { ...chat, queuedMessages: chat.queuedMessages ?? selectChatQueuedMessages(state, chat.id, firstChats) },
        EMPTY_PROTOTYPE_MESSAGES,
        selectChatDetailLoaded(state, chat.id, firstChats),
        oldChats.get(chat.id),
      )),
    ],
    folders: folders ? mergeServerFolders(folders, state.folders) : state.folders,
  }
}

function sameStringArray(left?: readonly string[], right?: readonly string[]): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function sameRecord(
  left?: Partial<Record<string, string>>,
  right?: Partial<Record<string, string>>,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length) return false
  for (const key of leftKeys) {
    if (left[key] !== right[key]) return false
  }
  return true
}

function sameSummaryMetadata(previous: PrototypeChat, incoming: PrototypeChat): boolean {
  return previous.title === incoming.title
    && previous.modelId === incoming.modelId
    && previous.createdAt === incoming.createdAt
    && previous.updatedAt === incoming.updatedAt
    && previous.pinned === incoming.pinned
    && previous.folderId === incoming.folderId
    && Boolean(previous.inFilesRoot) === Boolean(incoming.inFilesRoot)
    && previous.sortOrder === incoming.sortOrder
    && previous.temporary === incoming.temporary
    && (previous.expiresAt ?? null) === (incoming.expiresAt ?? null)
    && Boolean(previous.expired) === Boolean(incoming.expired)
    && previous.deletedAt === incoming.deletedAt
    && previous.purgeAt === incoming.purgeAt
    && previous.fileChangeMode === incoming.fileChangeMode
    && Boolean(previous.filesBrowseAllowed) === Boolean(incoming.filesBrowseAllowed)
    && sameStringArray(previous.fileScopeIds, incoming.fileScopeIds)
    && sameRecord(previous.fileScopeAccess, incoming.fileScopeAccess)
}

// oxlint-disable-next-line react/only-export-components -- shared detail projection for realtime navigation
export function mergeProductionChatDetail(current: PrototypeChat[], detail: ServerChat, projected: PrototypeMessage[]): PrototypeChat[] {
  const previous = current.find((chat) => chat.id === detail.id)
  const incoming = mapChat(detail, reuseProjectedMessages(previous?.messages ?? [], projected), true, previous)
  // A remotely started chat can load before its account summary refresh arrives.
  return previous ? current.map((chat) => chat.id === detail.id ? incoming : chat) : [incoming, ...current]
}

/**
 * Applies a detail/streaming update into the store. When the chat summary already exists and its
 * summary metadata has not changed, ONLY the per-chat transcript slices update — `state.chats`
 * keeps its exact array reference so summary subscribers (AppContent, HistoryPanel, RecallStepContent)
 * do not re-render during 10 Hz streaming.
 */
// oxlint-disable-next-line react/only-export-components -- exported for regression testing
export function applyProductionChatTranscript(
  state: Pick<PrototypeStore, 'chats' | 'messagesByChatId' | 'detailLoadedByChatId' | 'queuedMessagesByChatId'>,
  detail: ServerChat,
  projected: PrototypeMessage[],
): Partial<PrototypeStore> | null {
  const chatId = detail.id
  const previous = state.chats.find((chat) => chat.id === chatId)
  const previousMessages = state.messagesByChatId[chatId] ?? previous?.messages ?? EMPTY_PROTOTYPE_MESSAGES
  const nextMessages = reuseProjectedMessages(previousMessages, projected)
  const messagesChanged = nextMessages !== previousMessages || !(chatId in state.messagesByChatId)
  const detailAlreadyLoaded = state.detailLoadedByChatId[chatId] === true
  const previousQueued = chatId in state.queuedMessagesByChatId ? state.queuedMessagesByChatId[chatId] : previous?.queuedMessages
  const nextQueued = detail.queuedMessages
  const queuedChanged = previousQueued !== nextQueued || !(chatId in state.queuedMessagesByChatId)
  const incomingSummary = mapChat(detail, EMPTY_PROTOTYPE_MESSAGES, true, previous)
  const summaryNeedsUpdate = !previous || !sameSummaryMetadata(previous, incomingSummary)

  if (!summaryNeedsUpdate && !messagesChanged && detailAlreadyLoaded && !queuedChanged) return null

  const patch: Partial<PrototypeStore> = {}
  if (summaryNeedsUpdate) {
    patch.chats = previous
      ? state.chats.map((chat) => chat.id === chatId ? incomingSummary : chat)
      : [incomingSummary, ...state.chats]
  }
  if (messagesChanged) {
    patch.messagesByChatId = { ...state.messagesByChatId, [chatId]: nextMessages }
  }
  if (!detailAlreadyLoaded) {
    patch.detailLoadedByChatId = { ...state.detailLoadedByChatId, [chatId]: true }
  }
  if (queuedChanged) {
    patch.queuedMessagesByChatId = { ...state.queuedMessagesByChatId, [chatId]: nextQueued }
  }
  return patch
}

let scopeHydrationToken = 0
function clearProductionScopeState(): void {
  resetTranscriptResidency()
  clearChatProjectors()
  clearPendingOptimisticResponses()
  clearOptimisticBranchSelections()
  usePrototypeStore.setState({
    productionNamespace: null,
    productionScopeReady: false,
    modelPickerScopeReady: false,
    modelCatalogReady: false,
    modelCatalogStatus: 'loading',
    chatListStatus: 'loading',
    chatLoadIssue: null,
    chats: [],
    messagesByChatId: {},
    detailLoadedByChatId: {},
    queuedMessagesByChatId: {},
    folders: [],
    models: [],
    defaultModelId: '',
    agentAvailable: false,
    phoneToolsAccess: false,
    workspaceScreen: false,
  })
}

// oxlint-disable-next-line react/only-export-components -- production scope lifecycle API
export function clearProductionScope(): void {
  scopeHydrationToken += 1
  clearProductionScopeState()
}

/** Clear the previous production scope, then hydrate only namespaced SQLite data. */
// oxlint-disable-next-line react/only-export-components -- production scope lifecycle API
export async function hydrateProductionScope(namespace: string): Promise<void> {
  const token = ++scopeHydrationToken
  clearProductionScopeState()
  usePrototypeStore.setState({ productionNamespace: namespace })

  const preferenceHydration = (async () => {
    const store = usePreferencesStore.getState()
    if (store.synchronizedOwnerNamespace !== namespace) {
      await store.resetSynchronizedPreferences(namespace)
    }
    return usePreferencesStore.getState()
  })().catch(() => usePreferencesStore.getState())
  const pickerHydration = Promise.all([
    getValue<ModelCatalog>(namespace, 'model-catalog').catch(() => null),
    preferenceHydration,
  ]).then(([catalog, preferences]) => {
    if (token !== scopeHydrationToken) return
    usePrototypeStore.setState((state) => {
      if (state.productionNamespace !== namespace) return state
      return {
        modelPickerScopeReady: true,
        modelCatalogReady: catalog !== null,
        modelCatalogStatus: catalog !== null ? 'ready' : state.modelCatalogStatus,
        models: (catalog?.data ?? []).map((model) => mapModel(model, preferences.favoriteModelIds)),
        defaultModelId: preferences.defaultModelId ?? catalog?.data[0]?.id ?? '',
        agentAvailable: catalog?.agentAvailable ?? false,
        phoneToolsAccess: catalog?.phoneToolsAccess ?? false,
        workspaceScreen: catalog?.workspaceScreen ?? false,
        preferences: {
          ...state.preferences,
          imageGeneration: preferences.imageGeneration,
          speech: preferences.speech,
          theme: preferences.theme,
          textSize: preferences.textSize,
          streamResponses: preferences.streamResponses,
          showPromptSuggestions: preferences.showPromptSuggestions,
          showModelWarnings: preferences.showModelWarnings,
          modelWarningDismissals: preferences.modelWarningDismissals,
          showReasoning: preferences.showReasoning,
          showResponseCost: preferences.showResponseCost,
          agentCostLimitEnabled: preferences.agentCostLimitEnabled,
          agentCostLimitMicros: preferences.agentCostLimitMicros,
          agentFilesAskBeforeBrowsing: preferences.agentFilesAskBeforeBrowsing,
          agentFileChangeMode: preferences.agentFileChangeMode,
          quizzesEnabled: preferences.quizzesEnabled,
          memoryEnabled: preferences.memoryEnabled,
          customInstructions: preferences.customInstructions,
          instructionPresetSelections: preferences.instructionPresetSelections,
          haptics: preferences.haptics,
          sendWithEnter: preferences.sendWithEnter,
          attachmentCacheMb: preferences.attachmentCacheMb,
          localChatLimit: preferences.localChatLimit,
          trashRetention: preferences.trashRetention,
          automaticChatExpiration: preferences.automaticChatExpiration,
          newChatAutoExpire: preferences.newChatAutoExpire,
          chatSortMode: preferences.chatSortMode,
        },
      }
    })
    if (catalog) void warmModelCatalogIcons(catalog.data)
  })

  const chatHydration = Promise.all([
    cachedChatSummaries(namespace).catch(() => []),
    getValue<ServerFolder[]>(namespace, 'folders').catch(() => null),
  ]).then(([localChats, localFolders]) => {
    if (token !== scopeHydrationToken) return
    usePrototypeStore.setState((state) => state.productionNamespace === namespace ? {
      productionScopeReady: true,
      chats: localChats.filter((chat) => !chat.temporary).map((chat) => mapChat(chat)),
      folders: (localFolders ?? []).map((folder) => ({ id: folder.id, name: folder.name, expanded: true })),
    } : state)
  })

  await Promise.all([pickerHydration, chatHydration])
}

/** Fetch one uncached transcript for a context-menu preview without selecting the chat. */
// oxlint-disable-next-line react/only-export-components -- production preview hydration API
export async function hydrateProductionChatPreview(
  queryClient: QueryClient,
  namespace: string,
  chatId: string,
  localChatLimit: number,
): Promise<void> {
  const current = usePrototypeStore.getState()
  if (current.productionNamespace !== namespace) return
  if (selectChatDetailLoaded(current, chatId)) return

  const token = scopeHydrationToken
  const publish = () => {
    if (token !== scopeHydrationToken || usePrototypeStore.getState().productionNamespace !== namespace) return
    const detail = queryClient.getQueryData<ServerChat>(queryKeys.chat(namespace, chatId))
    if (!detail?.responses) return
    useRealtimeStore.getState().receiveSnapshots(detail.responses.filter((response) => response.detailAvailable !== false)
      .map((response) => hydrateEmbeddedResponseSnapshot(response.snapshot, response.output)))
    const projected = projectResidentChat(detail, useRealtimeStore.getState().snapshots).map(mapMessage)
    usePrototypeStore.setState((state) => {
      const previous = state.chats.find((chat) => chat.id === chatId)
      const previousMessages = selectChatMessages(state, chatId)
      const nextMessages = reuseProjectedMessages(previousMessages, projected)
      const updated = mapChat(detail, EMPTY_PROTOTYPE_MESSAGES, true, previous)
      return {
        chats: state.chats.map((chat) => chat.id === chatId ? updated : chat),
        messagesByChatId: { ...state.messagesByChatId, [chatId]: nextMessages },
        detailLoadedByChatId: { ...state.detailLoadedByChatId, [chatId]: true },
        queuedMessagesByChatId: { ...state.queuedMessagesByChatId, [chatId]: detail.queuedMessages },
      }
    })
  }
  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.query.queryKey[0] === 'chat'
      && event.query.queryKey[1] === namespace && event.query.queryKey[2] === chatId) publish()
  })
  try {
    await queryClient.fetchQuery(chatQuery(namespace, chatId, localChatLimit))
    publish()
  } finally { unsubscribe() }

}

function refetchInProductionScope(queryClient: QueryClient, keys: (namespace: string) => readonly (readonly unknown[])[]): Promise<void> {
  const namespace = usePrototypeStore.getState().productionNamespace
  if (!namespace) return Promise.resolve()
  return Promise.all(keys(namespace).map((queryKey) => queryClient.refetchQueries({ queryKey, exact: true }))).then(() => undefined)
}

/** Asks the server for the model catalog again after it failed to load. */
// oxlint-disable-next-line react/only-export-components -- retry API for load states
export function refetchModelCatalog(queryClient: QueryClient): Promise<void> {
  return refetchInProductionScope(queryClient, (namespace) => [queryKeys.models(namespace)])
}

/** Asks the server for the chat list and the trash again. */
// oxlint-disable-next-line react/only-export-components -- retry API for load states
export function refetchChatList(queryClient: QueryClient): Promise<void> {
  return refetchInProductionScope(queryClient, (namespace) => [queryKeys.chats(namespace), queryKeys.deletedChats(namespace)])
}

/** Asks the server for a chat's transcript again after it failed to load. */
// oxlint-disable-next-line react/only-export-components -- retry API for load states
export function refetchChatDetail(queryClient: QueryClient, chatId: string): Promise<void> {
  return refetchInProductionScope(queryClient, (namespace) => [queryKeys.chat(namespace, chatId)])
}

async function offlineCapableMutation<T>(input: {
  namespace: string
  entityKey: string
  method: 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  request: () => Promise<T>
}): Promise<T | undefined> {
  try {
    if (input.entityKey.startsWith('setting:')) {
      // A newer whole-value setting mutation supersedes any older queued value.
      await completeOutboxEntity(input.namespace, input.entityKey)
    }
    return await input.request()
  } catch (error) {
    if (!isNetworkError(error)) throw error
    await queueOfflineMutation(input)
    return undefined
  }
}

type SettingsMutationResult = Awaited<ReturnType<typeof mobileApi.updateSettings>> | undefined

/** Extract only the acknowledged preference from a PATCH response so out-of-order saves cannot revert other keys. */
// oxlint-disable-next-line react/only-export-components -- tested directly
export function acknowledgedPreferencePatch<K extends keyof Preferences>(
  values: Record<string, unknown>,
  key: K,
): Partial<Preferences> | null {
  const parsed = preferencesFromServer(values)
  return key in parsed ? { [key]: parsed[key] } : null
}

function persistLatestSetting(
  namespace: string,
  serverKey: string,
  body: Record<string, unknown>,
): Promise<SettingsMutationResult> {
  const entityKey = `setting:${serverKey}`
  return persistSettingMutation(namespace, serverKey, body, (latestBody) => offlineCapableMutation({
    namespace,
    entityKey,
    method: 'PATCH',
    path: '/api/settings',
    body: latestBody,
    request: () => mobileApi.updateSettings(latestBody),
  }))
}

export const ProductionBridge = memo(function ProductionBridge({ activeChatId }: { activeChatId: string | null }) {
  const status = useSessionStore((state) => state.status)
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const userId = useSessionStore((state) => state.user?.id)
  // Keep composer-only changes (notably per-model preset selections) from
  // rebuilding the model catalogue and every native model control.
  const preferences = usePreferencesStore(useShallow((state) => ({
    imageGeneration: state.imageGeneration,
    speech: state.speech,
    theme: state.theme,
    textSize: state.textSize,
    streamResponses: state.streamResponses,
    showPromptSuggestions: state.showPromptSuggestions,
    showModelWarnings: state.showModelWarnings,
    modelWarningDismissals: state.modelWarningDismissals,
    showReasoning: state.showReasoning,
    showResponseCost: state.showResponseCost,
    agentCostLimitEnabled: state.agentCostLimitEnabled,
    agentCostLimitMicros: state.agentCostLimitMicros,
    agentFilesAskBeforeBrowsing: state.agentFilesAskBeforeBrowsing,
    agentFileChangeMode: state.agentFileChangeMode,
    quizzesEnabled: state.quizzesEnabled,
    memoryEnabled: state.memoryEnabled,
    customInstructions: state.customInstructions,
    instructionPresetSelections: state.instructionPresetSelections,
    haptics: state.haptics,
    sendWithEnter: state.sendWithEnter,
    attachmentCacheMb: state.attachmentCacheMb,
    localChatLimit: state.localChatLimit,
    trashRetention: state.trashRetention,
    automaticChatExpiration: state.automaticChatExpiration,
    newChatAutoExpire: state.newChatAutoExpire,
    chatSortMode: state.chatSortMode,
    favoriteModelIds: state.favoriteModelIds,
    providerOrder: state.providerOrder,
    defaultModelId: state.defaultModelId,
  })))
  const namespace = useMemo(() => userId ? cacheNamespace(instanceUrl, userId) : 'anonymous', [instanceUrl, userId])
  const productionNamespace = usePrototypeStore((state) => state.productionNamespace)
  const productionScopeReady = usePrototypeStore((state) => state.productionScopeReady)
  const modelPickerScopeReady = usePrototypeStore((state) => state.modelPickerScopeReady)
  const scopeOwned = status === 'authenticated'
    && Boolean(userId)
    && productionNamespace === namespace
  const enabled = scopeOwned
    && productionScopeReady
  const pickerEnabled = scopeOwned && modelPickerScopeReady
  const queryClient = useQueryClient()
  const residency = useRef<ReturnType<typeof startTranscriptResidency> | null>(null)
  useLayoutEffect(() => {
    if (!scopeOwned) return
    const owner = startTranscriptResidency(queryClient, namespace)
    residency.current = owner
    return () => { owner.dispose(); if (residency.current === owner) residency.current = null }
  }, [namespace, queryClient, scopeOwned])
  useLayoutEffect(() => { residency.current?.activate(activeChatId) }, [activeChatId, namespace, queryClient, scopeOwned])
  const activeChatIsServerAddressable = Boolean(activeChatId && idSchema.safeParse(activeChatId).success)
  const serverHydrated = useRef(false)
  const chats = useQuery({ ...chatsQuery(namespace, preferences.localChatLimit), enabled })
  const deleted = useQuery({ ...deletedChatsQuery(namespace, preferences.localChatLimit), enabled })
  // Chat folders are Files folders the sidebar lists; only servers without the sidebar need /api/folders.
  const sidebar = useQuery({ ...sidebarStateQuery(namespace), enabled })
  const folders = useQuery({ ...foldersQuery(namespace), enabled: enabled && sidebar.data === null })
  const models = useQuery({ ...modelsQuery(namespace), enabled: pickerEnabled })
  const settings = useQuery({ queryKey: queryKeys.settings(namespace), queryFn: mobileApi.settings, enabled: pickerEnabled })
  const detail = useQuery({
    ...chatQuery(namespace, activeChatId ?? '', preferences.localChatLimit),
    enabled: enabled && activeChatIsServerAddressable,
  })
  const detailResponseIds = useMemo(() => {
    const ids = new Set((detail.data?.responses ?? []).map((response) => response.id))
    if (activeChatId) {
      for (const responseId of pendingOptimisticResponseIds(namespace, activeChatId)) ids.add(responseId)
    }
    return [...ids]
  }, [activeChatId, detail.data?.responses, namespace])
  const snapshots = useRealtimeStore(useShallow((state) => Object.fromEntries(
    detailResponseIds.flatMap((responseId) => state.snapshots[responseId]
      ? [[responseId, state.snapshots[responseId]]]
      : []),
  )))
  const reconciledDetail = useMemo(
    () => detail.data
      ? reconcileOptimisticBranchSelection(
        namespace,
        reconcileOptimisticResponses(namespace, detail.data, snapshots),
      )
      : undefined,
    [detail.data, namespace, snapshots],
  )
  const activeResponseSubscriptionIds = useMemo(() => (reconciledDetail?.responses ?? [])
    .filter((response) => response.status === 'queued' || response.status === 'in_progress')
    .map((response) => response.id)
    .sort()
    .join('\n'), [reconciledDetail?.responses])

  useEffect(() => { serverHydrated.current = false }, [namespace])

  useEffect(() => {
    if (!userId || usePreferencesStore.getState().synchronizedOwnerNamespace === namespace) return
    void usePreferencesStore.getState().resetSynchronizedPreferences(namespace)
  }, [namespace, userId])

  useEffect(() => {
    configureProductionActions({
      renameChat: (id, title) => offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'PATCH', path: `/api/chats/${id}`, body: { title }, request: () => updateChat(id, { title }) }),
      // Queued scope changes replay in order; the server merges access per item.
      setChatFileScope: (id, fileScopeIds) => offlineCapableMutation({ namespace, entityKey: `chat:${id}:file-scope`, method: 'PATCH', path: `/api/chats/${id}`, body: { fileScopeIds }, request: () => updateChat(id, { fileScopeIds }) }),
      setChatFileChangeMode: (id, fileChangeMode) => offlineCapableMutation({ namespace, entityKey: `chat:${id}:file-change-mode`, method: 'PATCH', path: `/api/chats/${id}`, body: { fileChangeMode }, request: () => updateChat(id, { fileChangeMode }) }),
      revokeChatFilesBrowse: (id) => offlineCapableMutation({ namespace, entityKey: `chat:${id}:files-browse`, method: 'PATCH', path: `/api/chats/${id}`, body: { filesBrowseAllowed: false }, request: () => updateChat(id, { filesBrowseAllowed: false }) }),
      // Unpinned, a chat goes back to its folder and the server places it there, above that folder's
      // Files items too (as on the web).
      togglePin: (id, pinned, sortOrder, folderId: string | null | undefined, sendSortOrder = false) => {
        const patch = pinChatPatch(pinned, sortOrder, folderId, sendSortOrder)
        return offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'PATCH', path: `/api/chats/${id}`, body: patch, request: () => updateChat(id, patch) })
      },
      moveChat: (id, folderId, sortOrder?: number) => {
        const patch = moveChatPatch(folderId, sortOrder)
        return offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'PATCH', path: `/api/chats/${id}`, body: patch, request: () => updateChat(id, patch) })
      },
      archiveChat: (id) => offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'POST', path: '/api/sidebar/archive', body: { chatIds: [id], fileIds: [] }, request: () => archiveSidebarItems({ chatIds: [id], fileIds: [] }) }),
      setChatAutoExpiration: (id, enabled) => offlineCapableMutation({ namespace, entityKey: `chat:${id}:expiration`, method: 'PATCH', path: `/api/chats/${id}`, body: { autoExpire: enabled }, request: () => updateChat(id, { autoExpire: enabled }) }),
      trashChat: (id) => offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'DELETE', path: `/api/chats/${id}`, request: () => trashChat(id) }),
      trashAllChats: () => offlineCapableMutation({ namespace, entityKey: 'chats:all', method: 'DELETE', path: '/api/chats', request: () => mobileApi.trashAllChats() }),
      restoreChat: (id) => offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'POST', path: `/api/chats/${id}/recover`, request: () => restoreChat(id) }),
      permanentlyDeleteChat: (id) => offlineCapableMutation({ namespace, entityKey: `chat:${id}`, method: 'DELETE', path: `/api/chats/${id}/permanent`, request: () => permanentlyDeleteChat(id) }),
      emptyTrash: () => offlineCapableMutation({ namespace, entityKey: 'trash:all', method: 'DELETE', path: '/api/chats/deleted', request: () => mobileApi.emptyTrash() }),
      createFolder: (name, clientId) => offlineCapableMutation({ namespace, entityKey: `folder:${clientId}`, method: 'POST', path: '/api/folders', body: { name, clientId }, request: () => createFolder(name, clientId) }),
      renameFolder: (id, name) => offlineCapableMutation({ namespace, entityKey: `folder:${id}`, method: 'PATCH', path: `/api/folders/${id}`, body: { name }, request: () => updateFolder(id, { name }) }),
      deleteFolder: (id) => offlineCapableMutation({ namespace, entityKey: `folder:${id}`, method: 'DELETE', path: `/api/folders/${id}`, request: () => deleteFolder(id) }),
      setPreference: async (key, value) => {
        const persisted = usePreferencesStore.getState().setPreference(key, value)
        const body = preferencePatchForServer(key, value)
        if (!body) return persisted
        const serverKey = Object.keys(body)[0] ?? String(key)
        const saved = await persistLatestSetting(namespace, serverKey, body)
        await persisted
        if (saved) {
          await usePreferencesStore.getState().markSynchronizedPreferenceSynced(key, value)
          const patch = acknowledgedPreferencePatch(saved.values, key)
          if (patch) await usePreferencesStore.getState().applyServerPreferences(patch)
        }
      },
      toggleFavoriteModel: async (modelId: string, favorite: boolean) => {
        const current = usePreferencesStore.getState().favoriteModelIds
        const next = favorite
          ? [...current.filter((id) => id !== modelId), modelId]
          : current.filter((id) => id !== modelId)
        const persisted = usePreferencesStore.getState().setPreference('favoriteModelIds', next)
        const saved = await persistLatestSetting(namespace, 'favoriteModelIds', { favoriteModelIds: next })
        await persisted
        if (saved) {
          await usePreferencesStore.getState().markSynchronizedPreferenceSynced('favoriteModelIds', next)
          const patch = acknowledgedPreferencePatch(saved.values, 'favoriteModelIds')
          if (patch) await usePreferencesStore.getState().applyServerPreferences(patch)
        }
      },
    })
    return () => { flushPendingSettingMutations() }
  }, [namespace])

  useEffect(() => {
    if (!settings.data) return
    if (usePrototypeStore.getState().productionNamespace !== namespace) return
    const patch = preferencesFromServer(settings.data.values)
    void usePreferencesStore.getState().applyServerPreferences(patch)
  }, [namespace, settings.data])

  useEffect(() => {
    if (models.data) void warmModelCatalogIcons(models.data.data)
  }, [models.data])

  useEffect(() => {
    if (!enabled || !activeChatId || !activeChatIsServerAddressable) return
    const unsubscribeChat = subscribeToChat(activeChatId)
    const unsubscribers = activeResponseSubscriptionIds
      ? activeResponseSubscriptionIds.split('\n').map((responseId) => subscribeToResponse(
        responseId,
        useRealtimeStore.getState().snapshots[responseId]?.sequence ?? 0,
      ))
      : []
    return () => { unsubscribeChat(); unsubscribers.forEach((unsubscribe) => unsubscribe()) }
  }, [activeChatId, activeChatIsServerAddressable, activeResponseSubscriptionIds, enabled])

  useEffect(() => {
    usePrototypeStore.setState((state) => {
      if (state.productionNamespace !== namespace) return state
      return {
        preferences: {
          ...state.preferences,
          imageGeneration: preferences.imageGeneration,
          speech: preferences.speech,
          theme: preferences.theme,
          textSize: preferences.textSize,
          streamResponses: preferences.streamResponses,
          showPromptSuggestions: preferences.showPromptSuggestions,
          showModelWarnings: preferences.showModelWarnings,
          modelWarningDismissals: preferences.modelWarningDismissals,
          showReasoning: preferences.showReasoning,
          showResponseCost: preferences.showResponseCost,
          agentCostLimitEnabled: preferences.agentCostLimitEnabled,
          agentCostLimitMicros: preferences.agentCostLimitMicros,
          agentFilesAskBeforeBrowsing: preferences.agentFilesAskBeforeBrowsing,
          agentFileChangeMode: preferences.agentFileChangeMode,
          quizzesEnabled: preferences.quizzesEnabled,
          memoryEnabled: preferences.memoryEnabled,
          customInstructions: preferences.customInstructions,
          instructionPresetSelections: preferences.instructionPresetSelections,
          haptics: preferences.haptics,
          sendWithEnter: preferences.sendWithEnter,
          attachmentCacheMb: preferences.attachmentCacheMb,
          localChatLimit: preferences.localChatLimit,
          trashRetention: preferences.trashRetention,
          automaticChatExpiration: preferences.automaticChatExpiration,
          newChatAutoExpire: preferences.newChatAutoExpire,
          chatSortMode: preferences.chatSortMode,
        },
        defaultModelId: preferences.defaultModelId ?? models.data?.data[0]?.id ?? state.defaultModelId,
        models: models.data ? models.data.data.map((model) => mapModel(model, preferences.favoriteModelIds)) : state.models,
        modelCatalogReady: Boolean(models.data) || models.isError || state.modelCatalogReady,
        agentAvailable: models.data?.agentAvailable ?? state.agentAvailable,
        phoneToolsAccess: models.data ? models.data.phoneToolsAccess === true : state.phoneToolsAccess,
        workspaceScreen: models.data ? models.data.workspaceScreen === true : state.workspaceScreen,
      }
    })
  }, [models.data, models.isError, namespace, preferences])

  const modelsLoadStatus = serverLoadStatus({ hasData: Boolean(models.data), isError: models.isError, fetchStatus: models.fetchStatus })
  useEffect(() => {
    usePrototypeStore.setState((state) => {
      if (state.productionNamespace !== namespace) return state
      const modelCatalogStatus = nextModelCatalogStatus(state.modelCatalogStatus, modelsLoadStatus)
      return modelCatalogStatus === state.modelCatalogStatus ? state : { modelCatalogStatus }
    })
  }, [modelsLoadStatus, namespace])

  const chatListStatus = serverLoadStatus({ hasData: Boolean(chats.data), isError: chats.isError, fetchStatus: chats.fetchStatus })
  useEffect(() => {
    usePrototypeStore.setState((state) => state.productionNamespace !== namespace || state.chatListStatus === chatListStatus
      ? state
      : { chatListStatus })
  }, [chatListStatus, namespace])

  useEffect(() => {
    if (!chats.data && !deleted.data && !folders.data) return
    serverHydrated.current = true
    usePrototypeStore.setState((state) => applyProductionChatList(state, namespace, chats.data, deleted.data, folders.data))
  }, [chats.data, deleted.data, folders.data, namespace])

  useEffect(() => {
    if (!chats.data || !deleted.data) return
    enqueueCacheWrite(namespace, () => pruneCachedChatScope(
      namespace, [...chats.data, ...deleted.data], 'all', preferences.localChatLimit,
    ))
  }, [chats.data, deleted.data, namespace, preferences.localChatLimit])

  useEffect(() => {
    if (!detail.data || usePrototypeStore.getState().productionNamespace !== namespace) return
    useRealtimeStore.getState().receiveSnapshots((detail.data.responses ?? []).filter((response) => response.detailAvailable !== false)
      .map((response) => hydrateEmbeddedResponseSnapshot(response.snapshot, response.output)))
  }, [detail.data, namespace])

  useEffect(() => {
    if (!activeChatId || !(detail.error instanceof ApiError)) return
    if (detail.error.code !== 'temporary_chat_expired' && detail.error.status !== 404) return
    // A chat whose first send was refused for a usage limit exists only here until it is sent again.
    if (detail.error.status === 404 && pendingOptimisticChatIds(namespace).has(activeChatId)) return
    usePrototypeStore.setState((state) => ({
      chats: state.chats.map((chat) => chat.id === activeChatId && chat.temporary
        ? { ...chat, expired: true }
        : chat),
    }))
  }, [activeChatId, detail.error, namespace])

  // A chat whose first send was refused exists only on this device, so the server not having it is expected.
  const detailIssue = activeChatId && enabled && activeChatIsServerAddressable
    ? chatLoadIssue(activeChatId, serverLoadStatus({ hasData: Boolean(detail.data), isError: detail.isError, fetchStatus: detail.fetchStatus }))
    : null
  const detailIssueKind = detailIssue && !pendingOptimisticChatIds(namespace).has(detailIssue.chatId) ? detailIssue.kind : null
  useEffect(() => {
    if (!activeChatId) return undefined
    usePrototypeStore.setState((state) => {
      if (state.productionNamespace !== namespace) return state
      const current = state.chatLoadIssue?.chatId === activeChatId ? state.chatLoadIssue.kind : null
      if (current === detailIssueKind) return state
      return { chatLoadIssue: detailIssueKind ? { chatId: activeChatId, kind: detailIssueKind } : null }
    })
    return () => usePrototypeStore.setState((state) => state.chatLoadIssue?.chatId === activeChatId ? { chatLoadIssue: null } : state)
  }, [activeChatId, detailIssueKind, namespace])

  useEffect(() => {
    if (!reconciledDetail || usePrototypeStore.getState().productionNamespace !== namespace) return
    const projected = projectResidentChat(reconciledDetail, snapshots).map(mapMessage)
    usePrototypeStore.setState((state) => {
      if (state.productionNamespace !== namespace) return state
      const patch = applyProductionChatTranscript(state, reconciledDetail, projected)
      return patch ?? state
    })
  }, [namespace, reconciledDetail, snapshots])

  return null
})
