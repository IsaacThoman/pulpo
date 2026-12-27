import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }))
import type { MobileModel, MobileQueuedMessage, ServerChat, ServerFolder } from '../../../types'

const mocks = vi.hoisted(() => ({
  cachedChatSummaries: vi.fn(),
  getValue: vi.fn(),
  preferences: {
    synchronizedOwnerNamespace: null as string | null,
    favoriteModelIds: [] as string[],
    defaultModelId: null as string | null,
    resetSynchronizedPreferences: vi.fn(async () => undefined),
  },
}))

vi.mock('../../../data/database', () => ({
  cacheNamespace: (instanceUrl: string, userId: string) => `${instanceUrl}|${userId}`,
  cachedChatSummaries: mocks.cachedChatSummaries,
  completeOutboxEntity: vi.fn(async () => undefined),
  getValue: mocks.getValue,
  pruneCachedChatScope: vi.fn(async () => undefined),
}))
vi.mock('../../../data/writeBehind', () => ({ enqueueCacheWrite: vi.fn() }))
vi.mock('../../../data/queries', () => ({
  chatQuery: vi.fn(() => ({})),
  chatsQuery: vi.fn(() => ({})),
  deletedChatsQuery: vi.fn(() => ({})),
  foldersQuery: vi.fn(() => ({})),
  modelsQuery: vi.fn(() => ({})),
  queryKeys: { chat: (namespace: string, id: string) => ['chat', namespace, id], settings: (namespace: string) => ['settings', namespace] },
}))
vi.mock('../../../api/client', () => ({ isNetworkError: () => false, mobileApi: {} }))
vi.mock('../../../data/mutations', () => ({ queueOfflineMutation: vi.fn() }))
vi.mock('../../../features/chat/projection', () => ({ createChatProjector: () => vi.fn(() => []) }))
vi.mock('../../../features/chat/api', () => ({
  createFolder: vi.fn(), deleteFolder: vi.fn(), permanentlyDeleteChat: vi.fn(), restoreChat: vi.fn(),
  trashChat: vi.fn(), updateChat: vi.fn(), updateFolder: vi.fn(),
}))
vi.mock('../../../providers/realtimeStore', () => {
  const store = Object.assign(vi.fn(), { getState: () => ({ snapshots: {}, receiveSnapshots: vi.fn() }) })
  return { subscribeToChat: vi.fn(), subscribeToResponse: vi.fn(), useRealtimeStore: store }
})
vi.mock('../../../store/preferences', () => {
  const store = Object.assign(vi.fn(), { getState: () => mocks.preferences })
  return { preferencePatchForServer: vi.fn(), preferencesFromServer: vi.fn(), usePreferencesStore: store }
})
vi.mock('../../../store/session', () => ({ useSessionStore: vi.fn() }))
vi.mock('./AiIconAssets', () => ({ warmModelCatalogIcons: vi.fn(async () => undefined) }))
vi.mock('./optimisticResponses', () => ({
  acknowledgeOptimisticChatList: vi.fn(), clearPendingOptimisticResponses: vi.fn(),
  pendingOptimisticChatIds: vi.fn(() => new Set()), pendingOptimisticResponseIds: vi.fn(() => []),
  reconcileOptimisticResponses: vi.fn((_namespace, chat) => chat),
}))
vi.mock('./optimisticBranches', () => ({
  clearOptimisticBranchSelections: vi.fn(), reconcileOptimisticBranchSelection: vi.fn((_namespace, chat) => chat),
}))

import { pendingOptimisticChatIds } from './optimisticResponses'
import { acknowledgedPreferencePatch, applyProductionChatList, applyProductionChatTranscript, hydrateProductionChatPreview, hydrateProductionScope, insertDuplicatedChat, mergeProductionChatDetail, usageMeta } from './ProductionBridge'
import { preferencesFromServer } from '../../../store/preferences'
import { mergeServerFolders } from './folderMetadata'
import { createInitialState } from '../initialState'
import { usePrototypeStore } from '../store/prototypeStore'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function chat(id: string, title: string): ServerChat {
  return {
    id, title, modelId: 'model-1', pinned: false, folderId: null, sortOrder: 0, temporary: false,
    activeResponseId: null, activeBranchLeafId: null,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

function model(id: string): MobileModel {
  return {
    id, name: `Model ${id}`, description: 'Cached model', executionMode: 'stream',
    maxOutputTokens: 8_000, agentEnabled: true, tags: [], logo: 'openai',
    iconLight: null, iconDark: null, provider: { id: 'provider-1', name: 'Provider' },
    lab: { id: 'lab-1', name: 'Lab', logo: 'openai' }, presets: [],
  }
}

beforeEach(() => {
  mocks.cachedChatSummaries.mockReset().mockResolvedValue([])
  mocks.getValue.mockReset().mockResolvedValue(null)
  mocks.preferences.synchronizedOwnerNamespace = null
  mocks.preferences.favoriteModelIds = []
  mocks.preferences.defaultModelId = null
  mocks.preferences.resetSynchronizedPreferences.mockClear()
  usePrototypeStore.setState({
    ...createInitialState(),
    productionNamespace: null, productionScopeReady: false, modelPickerScopeReady: false,
    modelCatalogReady: false, agentAvailable: false, workspaceScreen: false,
    modelCatalogStatus: 'loading', chatListStatus: 'loading', chatLoadIssue: null,
  })
})

it('loads a remotely started transcript before its summary without duplicating it or losing other chats', () => {
  const detail = { ...chat('remote', 'Remote chat'), responses: [] }
  const loaded = mergeProductionChatDetail([], detail, [])
  expect(loaded).toMatchObject([{ id: 'remote', modelId: 'model-1', detailLoaded: true }])
  expect(mergeProductionChatDetail(loaded, detail, [])).toHaveLength(1)
  const staleSummary = mergeProductionChatDetail([], chat('older', 'Older chat'), [])
  const restored = mergeProductionChatDetail(staleSummary, detail, [])
  expect(restored.map((row) => row.id)).toEqual(['remote', 'older'])
  expect(restored[0]?.detailLoaded).toBe(true)
})

describe('chat list reconciliation', () => {
  const namespace = 'instance|user-a'
  const queue: MobileQueuedMessage[] = [{
    id: 'queued', chatId: 'a', content: 'Offline', modelId: 'model-1', presetSelections: {},
    agentMode: false, position: 0, status: 'pending', error: null, attachments: [],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }]

  async function hydrate(...summaries: ServerChat[]) {
    mocks.cachedChatSummaries.mockResolvedValue(summaries)
    await hydrateProductionScope(namespace)
    return usePrototypeStore.getState()
  }

  it('opens a duplicate without source message IDs and ignores a late reply after switching accounts', async () => {
    await hydrate(chat('original', 'Chat'))
    const copy = chat('copy', 'Chat copy')
    insertDuplicatedChat(namespace, copy)
    const state = usePrototypeStore.getState()
    expect(state.chats.find((item) => item.id === copy.id)).toMatchObject({ messages: [], detailLoaded: false })
    expect(state.messagesByChatId.copy).toEqual([])
    expect(state.detailLoadedByChatId.copy).toBe(false)
    insertDuplicatedChat('instance|other', chat('other-copy', 'Other copy'))
    expect(usePrototypeStore.getState().chats.some((item) => item.id === 'other-copy')).toBe(false)
  })

  it('avoids scanning cached chats for both known and newly listed IDs', async () => {
    const a = chat('a', 'A')
    const state = await hydrate(a)
    const chats = [...state.chats]
    const find = vi.spyOn(chats, 'find')
    applyProductionChatList({ ...state, chats }, namespace, [a, chat('new', 'New')])
    expect(find).not.toHaveBeenCalled()
  })

  it('keeps pending local chats until listed and carries cached state through reordering and deletion', async () => {
    const a = chat('a', 'A')
    const b = chat('b', 'B')
    const local = chat('local', 'Offline')
    const state = await hydrate({ ...a, queuedMessages: queue, responses: [] }, local, b, chat('gone', 'Gone'))
    vi.mocked(pendingOptimisticChatIds).mockReturnValueOnce(new Set(['local']))
    const first = applyProductionChatList(state, namespace, [b, chat('new', 'New')], [{ ...a, deletedAt: a.updatedAt }])
    expect(first.chats.map((row) => row.id)).toEqual(['local', 'b', 'new', 'a'])
    expect(first.chats[0]).toBe(state.chats[1])
    expect(first.chats[2].detailLoaded).toBe(false)
    expect(first.chats[3]).toMatchObject({ queuedMessages: queue, detailLoaded: true, deletedAt: Date.parse(a.updatedAt) })

    vi.mocked(pendingOptimisticChatIds).mockReturnValueOnce(new Set(['local']))
    const next = applyProductionChatList({ ...state, ...first }, namespace, [a, { ...local, title: 'Synced' }])
    expect(next.chats.map((row) => row.title)).toEqual(['A', 'Synced'])
    expect(next.chats[0].queuedMessages).toBe(queue)
  })

  it('honors explicit queue clears, local overrides and server queues in precedence order', async () => {
    const a = chat('a', 'A')
    const state = await hydrate({ ...a, queuedMessages: queue, responses: [] })
    const cleared = { ...state, queuedMessagesByChatId: { a: undefined }, detailLoadedByChatId: { a: false } }
    const result = applyProductionChatList(cleared, namespace, [a])
    expect(result.chats[0].queuedMessages).toBeUndefined()
    expect(result.chats[0].detailLoaded).toBe(false)

    const local = { ...state, ...result, queuedMessagesByChatId: { a: queue }, detailLoadedByChatId: { a: true } }
    expect(applyProductionChatList(local, namespace, [a]).chats[0]).toMatchObject({ queuedMessages: queue, detailLoaded: true })
    expect(applyProductionChatList(local, namespace, [{ ...a, queuedMessages: [] }]).chats[0].queuedMessages).toEqual([])
    expect(applyProductionChatList(cleared, namespace, [{ ...a, responses: [] }]).chats[0].detailLoaded).toBe(true)
  })

  it('reads legacy detail and queue from the first duplicate and Files scope from the last', async () => {
    const a = chat('a', 'A')
    const state = await hydrate({ ...a, queuedMessages: queue }, { ...a, fileScopeIds: ['last'] })
    const first = { ...state.chats[0], detailLoaded: undefined }
    const result = applyProductionChatList({ ...state, chats: [first, state.chats[1]] }, namespace, [a])
    expect(result.chats[0]).toMatchObject({ queuedMessages: queue, detailLoaded: true, fileScopeIds: ['last'] })
  })

  it('ignores stale namespaces and handles an empty refresh', async () => {
    const state = await hydrate(chat('a', 'A'))
    expect(applyProductionChatList(state, 'other', [])).toBe(state)
    expect(applyProductionChatList(state, namespace, []).chats).toEqual([])
  })
})

describe('production scope hydration', () => {
  it('preserves local folder expansion when server metadata refreshes', () => {
    const folder: ServerFolder = {
      id: 'folder-1', name: 'Renamed', pinned: true, sortOrder: 2,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
    }

    expect(mergeServerFolders([folder], [{ id: folder.id, name: 'Old name', expanded: false }])).toEqual([
      { id: folder.id, name: 'Renamed', expanded: false },
    ])
  })

  it('publishes the cached picker before unrelated chat hydration completes', async () => {
    const pendingChats = deferred<ServerChat[]>()
    const cachedFolder: ServerFolder = {
      id: 'folder-1', name: 'Work', pinned: false, sortOrder: 0,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    }
    mocks.cachedChatSummaries.mockReturnValue(pendingChats.promise)
    mocks.getValue.mockImplementation(async (_namespace: string, key: string) => {
      if (key === 'folders') return [cachedFolder]
      if (key === 'model-catalog') return { agentAvailable: true, workspaceScreen: true, data: [model('cached')] }
      return null
    })

    const hydration = hydrateProductionScope('instance|user-a')

    expect(usePrototypeStore.getState()).toMatchObject({
      productionNamespace: 'instance|user-a', productionScopeReady: false,
      chats: [], folders: [], models: [],
    })

    await vi.waitFor(() => expect(usePrototypeStore.getState()).toMatchObject({
      productionNamespace: 'instance|user-a', productionScopeReady: false,
      modelPickerScopeReady: true, modelCatalogReady: true, modelCatalogStatus: 'ready',
    }))
    expect(usePrototypeStore.getState().models.map((item) => item.id)).toEqual(['cached'])

    pendingChats.resolve([chat('chat-a', 'Cached chat')])
    await hydration
    expect(usePrototypeStore.getState()).toMatchObject({
      productionNamespace: 'instance|user-a', productionScopeReady: true,
      modelPickerScopeReady: true, modelCatalogReady: true, agentAvailable: true, workspaceScreen: true,
    })
    expect(usePrototypeStore.getState().chats.map((item) => item.title)).toEqual(['Cached chat'])
    expect(usePrototypeStore.getState().folders.map((item) => item.name)).toEqual(['Work'])
  })

  it('ignores a stale account hydration after a newer namespace takes ownership', async () => {
    const firstChats = deferred<ServerChat[]>()
    const firstCatalog = deferred<{ agentAvailable: boolean; data: MobileModel[] }>()
    mocks.cachedChatSummaries
      .mockReturnValueOnce(firstChats.promise)
      .mockResolvedValueOnce([chat('chat-b', 'Current account')])
    mocks.getValue.mockImplementation(async (namespace: string, key: string) => {
      if (key !== 'model-catalog') return null
      if (namespace === 'instance|user-a') return firstCatalog.promise
      return { agentAvailable: true, data: [model('model-b')] }
    })

    const firstHydration = hydrateProductionScope('instance|user-a')
    await hydrateProductionScope('instance|user-b')
    firstChats.resolve([chat('chat-a', 'Wrong account')])
    firstCatalog.resolve({ agentAvailable: true, data: [model('model-a')] })
    await firstHydration

    expect(usePrototypeStore.getState().productionNamespace).toBe('instance|user-b')
    expect(usePrototypeStore.getState().chats.map((item) => item.title)).toEqual(['Current account'])
    expect(usePrototypeStore.getState().models.map((item) => item.id)).toEqual(['model-b'])
  })

  it('starts each account without the previous one\'s load failures', async () => {
    usePrototypeStore.setState({
      productionNamespace: 'instance|user-a', modelCatalogStatus: 'error', chatListStatus: 'error',
      chatLoadIssue: { chatId: 'chat-a', kind: 'error' },
    })

    await hydrateProductionScope('instance|user-b')

    expect(usePrototypeStore.getState()).toMatchObject({
      productionNamespace: 'instance|user-b', modelCatalogStatus: 'loading', chatListStatus: 'loading', chatLoadIssue: null,
    })
  })

  it('marks an empty scope ready after local database failures so networking can continue', async () => {
    mocks.cachedChatSummaries.mockRejectedValue(new Error('database unavailable'))
    mocks.getValue.mockRejectedValue(new Error('database unavailable'))

    await hydrateProductionScope('instance|user-a')

    expect(usePrototypeStore.getState()).toMatchObject({
      productionNamespace: 'instance|user-a', productionScopeReady: true,
      modelPickerScopeReady: true, modelCatalogReady: false, modelCatalogStatus: 'loading', chats: [], folders: [], models: [],
    })
  })

  it('does not restore temporary chats from a legacy local cache', async () => {
    mocks.cachedChatSummaries.mockResolvedValue([
      chat('saved', 'Saved chat'),
      { ...chat('temporary', 'Temporary chat'), temporary: true },
    ])

    await hydrateProductionScope('instance|user-a')

    expect(usePrototypeStore.getState().chats.map((item) => item.id)).toEqual(['saved'])
  })
})

describe('chat preview hydration', () => {
  it('fetches an uncached transcript without selecting the chat', async () => {
    const summary = chat('chat-a', 'Preview me')
    usePrototypeStore.setState({
      productionNamespace: 'instance|user-a',
      chats: [{
        id: summary.id, title: summary.title, modelId: summary.modelId,
        createdAt: Date.parse(summary.createdAt), updatedAt: Date.parse(summary.updatedAt),
        pinned: false, folderId: null, sortOrder: 0, temporary: false, detailLoaded: false,
        messages: [], deletedAt: null, purgeAt: null,
      }],
    })
    const fetchQuery = vi.fn().mockResolvedValue({ ...summary, responses: [], attachments: [] })

    await hydrateProductionChatPreview({ fetchQuery, getQueryData: () => ({ ...summary, responses: [], attachments: [] }), getQueryCache: () => ({ subscribe: () => () => {} }) } as never, 'instance|user-a', 'chat-a', 25)

    expect(fetchQuery).toHaveBeenCalledOnce()
    expect(usePrototypeStore.getState().chats[0]).toMatchObject({ id: 'chat-a', detailLoaded: true })
  })

  it('does not refetch a transcript that is already cached', async () => {
    const summary = chat('chat-a', 'Preview me')
    usePrototypeStore.setState({
      productionNamespace: 'instance|user-a',
      chats: [{
        id: summary.id, title: summary.title, modelId: summary.modelId,
        createdAt: Date.parse(summary.createdAt), updatedAt: Date.parse(summary.updatedAt),
        pinned: false, folderId: null, sortOrder: 0, temporary: false, detailLoaded: true,
        messages: [], deletedAt: null, purgeAt: null,
      }],
    })
    const fetchQuery = vi.fn()

    await hydrateProductionChatPreview({ fetchQuery, getQueryData: () => ({ ...summary, responses: [], attachments: [] }), getQueryCache: () => ({ subscribe: () => () => {} }) } as never, 'instance|user-a', 'chat-a', 25)

    expect(fetchQuery).not.toHaveBeenCalled()
  })
})

it('keeps state.chats referentially identical during 10 Hz streaming transcript updates', () => {
  const summary = chat('stream-1', 'Streaming chat')
  const existingSummary = {
    id: summary.id,
    title: summary.title,
    modelId: summary.modelId,
    createdAt: Date.parse(summary.createdAt),
    updatedAt: Date.parse(summary.updatedAt),
    pinned: false,
    folderId: null,
    inFilesRoot: false,
    sortOrder: 0,
    temporary: false,
    expiresAt: null,
    expired: false,
    detailLoaded: true,
    messages: [],
    queuedMessages: undefined,
    deletedAt: null,
    purgeAt: null,
    fileScopeIds: [],
    fileScopeAccess: {},
    fileChangeMode: undefined,
    filesBrowseAllowed: false,
  }
  const initialState = {
    chats: [existingSummary],
    messagesByChatId: {
      'stream-1': [{ id: 'm1', role: 'assistant' as const, text: 'Hel', createdAt: 1, status: 'streaming' as const }],
    },
    detailLoadedByChatId: { 'stream-1': true },
    queuedMessagesByChatId: { 'stream-1': undefined },
  }
  const detail = { ...summary, responses: [] }
  const nextPatch = applyProductionChatTranscript(initialState, detail, [
    { id: 'm1', role: 'assistant', text: 'Hello world', createdAt: 1, status: 'streaming' },
  ])
  expect(nextPatch).not.toBeNull()
  expect(nextPatch?.chats).toBeUndefined()
  expect(nextPatch?.messagesByChatId?.['stream-1']?.[0]?.text).toBe('Hello world')
})

describe('message usage footer', () => {
  it('shows token counts only when both counts are present', () => {
    expect(usageMeta({ inputTokens: 1200, outputTokens: 34 })).toBe(`${(1200).toLocaleString()}→34 tok`)
    expect(usageMeta(null)).toBeUndefined()
    expect(usageMeta({ input_tokens: 10, output_tokens: 4 } as never)).toBeUndefined()
  })
})

describe('acknowledgedPreferencePatch', () => {
  it('picks only the saved key from a PATCH snapshot so out-of-order saves cannot revert unrelated keys', () => {
    const preferencesFromServerMock = vi.mocked(preferencesFromServer)
    preferencesFromServerMock.mockReturnValueOnce({ theme: 'dark', showReasoning: false, favoriteModelIds: ['m1'] })
    expect(acknowledgedPreferencePatch({ theme: 'dark', showReasoning: false }, 'theme')).toEqual({ theme: 'dark' })

    preferencesFromServerMock.mockReturnValueOnce({ theme: 'dark' })
    expect(acknowledgedPreferencePatch({ theme: 'dark' }, 'customInstructions')).toBeNull()
  })
})
