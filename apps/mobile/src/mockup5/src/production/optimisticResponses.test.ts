import { QueryClient } from '@tanstack/react-query'
import type { ResponseSnapshot } from '@pulpo/contracts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerChat } from '../../../types'
import {
  acknowledgeOptimisticChatList,
  applyConfirmedMessageDeletion,
  cacheOptimisticBranch,
  cacheOptimisticTurn,
  clearPendingOptimisticResponses,
  discardOptimisticChat,
  detachRejectedTurn,
  failOptimisticTurn,
  pendingOptimisticChatIds,
  reconcileOptimisticResponses,
  rejectOptimisticTurn,
  releaseOptimisticLeaf,
} from './optimisticResponses'

const { realtime } = vi.hoisted(() => ({
  realtime: {
    snapshots: {} as Record<string, unknown>,
    receiveSnapshot(snapshot: { responseId: string }) { this.snapshots[snapshot.responseId] = snapshot },
    removeSnapshot(responseId: string) { delete this.snapshots[responseId] },
    resetSnapshots() { this.snapshots = {} },
  },
}))

vi.mock('../../../providers/realtimeStore', () => ({
  useRealtimeStore: { getState: () => realtime },
}))

const namespace = 'https://pulpo.test:user-1'
const chatKey = (chatId: string) => ['chat', namespace, chatId] as const

function staleChat(id = 'chat-1'): ServerChat {
  return {
    id,
    title: 'Existing chat',
    modelId: 'model-1',
    pinned: false,
    folderId: null,
    sortOrder: 0,
    temporary: false,
    activeResponseId: null,
    activeBranchLeafId: null,
    createdAt: '2026-08-04T00:00:00.000Z',
    updatedAt: '2026-08-04T00:00:00.000Z',
    responses: [],
    attachments: [],
  }
}

function seed(queryClient: QueryClient, chatId = 'chat-1', responseId = 'response-1'): void {
  cacheOptimisticTurn({
    queryClient,
    namespace,
    chatId,
    responseId,
    parentResponseId: null,
    content: 'Hello',
    title: 'Hello',
    modelId: 'model-1',
    temporary: false,
    presetSelections: {},
    agentMode: false,
    attachments: [{ id: 'attachment-1', name: 'notes.txt', mimeType: 'text/plain', sizeBytes: 12 }],
    createdAt: Date.parse('2026-08-04T00:00:01.000Z'),
  })
}

describe('optimistic response reconciliation', () => {
  beforeEach(() => {
    clearPendingOptimisticResponses()
    realtime.resetSnapshots()
  })

  it('seeds the transcript and realtime base before the server acknowledges the turn', () => {
    const queryClient = new QueryClient()
    seed(queryClient)

    const cached = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))
    expect(cached?.responses?.map((response) => response.id)).toEqual(['response-1'])
    expect(cached?.activeBranchLeafId).toBe('response-1')
    expect((realtime.snapshots['response-1'] as { status?: string } | undefined)?.status).toBe('queued')
  })

  it('forgets pending response state when a temporary chat is abandoned', () => {
    const queryClient = new QueryClient()
    seed(queryClient, 'temporary-chat', 'temporary-response')

    discardOptimisticChat(namespace, 'temporary-chat')

    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set())
    expect(realtime.snapshots['temporary-response']).toBeUndefined()
  })

  it('keeps the optimistic turn when a stale empty transcript arrives', () => {
    const queryClient = new QueryClient()
    seed(queryClient)

    const reconciled = reconcileOptimisticResponses(namespace, staleChat(), realtime.snapshots as never)
    expect(reconciled.responses?.map((response) => response.id)).toEqual(['response-1'])
    expect(reconciled.activeBranchLeafId).toBe('response-1')
    expect(reconciled.attachments?.map((attachment) => attachment.id)).toEqual(['attachment-1'])
  })

  it('projects the newest live output even while transcript persistence lags', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const snapshots = {
      'response-1': {
        responseId: 'response-1',
        status: 'in_progress' as const,
        sequence: 1,
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Immediate' }] }],
        usage: null,
        error: null,
        updatedAt: '2026-08-04T00:00:02.000Z',
      },
    }

    const reconciled = reconcileOptimisticResponses(namespace, staleChat(), snapshots)
    expect(reconciled.responses?.[0]?.status).toBe('in_progress')
    expect(reconciled.responses?.[0]?.output).toEqual(snapshots['response-1'].output)
  })

  it('keeps the accepted turn selected while server branch and attachment metadata lag', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const optimistic = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.responses?.[0]
    expect(optimistic).toBeDefined()
    const partiallyPersisted: ServerChat = {
      ...staleChat(),
      responses: [optimistic!],
      attachments: [],
      activeResponseId: null,
      activeBranchLeafId: null,
    }

    const reconciled = reconcileOptimisticResponses(namespace, partiallyPersisted, realtime.snapshots as never)
    expect(reconciled.activeResponseId).toBe('response-1')
    expect(reconciled.activeBranchLeafId).toBe('response-1')
    expect(reconciled.attachments?.map((attachment) => attachment.id)).toEqual(['attachment-1'])
  })

  it('keeps completed queued descendants visible while the local parent awaits reconciliation', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const parent = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))!.responses![0]!
    const second = { ...parent, id: 'queued-2', parentResponseId: parent.id, status: 'completed' as const }
    const third = { ...second, id: 'queued-3', parentResponseId: second.id }
    const incoming = { ...staleChat(), responses: [parent, second, third], activeResponseId: third.id, activeBranchLeafId: third.id }

    const reconciled = reconcileOptimisticResponses(namespace, incoming, realtime.snapshots as never)
    expect(reconciled.activeBranchLeafId).toBe(third.id)
    expect(reconciled.activeResponseId).toBe(third.id)
    expect(reconciled.attachments?.map((attachment) => attachment.id)).toEqual(['attachment-1'])
  })

  it('does not replace an accepted local turn with a stale unrelated server branch', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const parent = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))!.responses![0]!
    const unrelated = { ...parent, id: 'older-branch', parentResponseId: null }
    const incoming = { ...staleChat(), responses: [parent, unrelated], activeResponseId: unrelated.id, activeBranchLeafId: unrelated.id }

    expect(reconcileOptimisticResponses(namespace, incoming, realtime.snapshots as never).activeBranchLeafId).toBe(parent.id)
  })

  it('marks a newly-created chat as protected from stale chat-list replacement', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['chats', namespace], [staleChat('older-chat')])
    seed(queryClient, 'new-chat')
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set(['new-chat']))
    expect(queryClient.getQueryData<ServerChat[]>(['chats', namespace])?.map((chat) => chat.id)).toEqual(['older-chat'])
  })

  it('releases new-chat protection only after terminal detail and chat-list persistence', () => {
    const queryClient = new QueryClient()
    seed(queryClient, 'new-chat')
    const optimistic = queryClient.getQueryData<ServerChat>(chatKey('new-chat'))?.responses?.[0]
    expect(optimistic).toBeDefined()
    const completedSnapshot = {
      responseId: 'response-1',
      status: 'completed' as const,
      sequence: 2,
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done' }] }],
      usage: null,
      error: null,
      updatedAt: '2026-08-04T00:00:03.000Z',
    }
    const authoritative: ServerChat = {
      ...staleChat('new-chat'),
      activeResponseId: 'response-1',
      activeBranchLeafId: 'response-1',
      responses: [{
        ...optimistic!,
        status: 'completed',
        output: completedSnapshot.output,
        completedAt: completedSnapshot.updatedAt,
        snapshot: completedSnapshot,
      }],
    }

    reconcileOptimisticResponses(namespace, authoritative, { 'response-1': completedSnapshot })
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set(['new-chat']))

    acknowledgeOptimisticChatList(namespace, new Set(['new-chat']))
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set())
  })

  it('rolls back an unaccepted optimistic turn', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)

    rejectOptimisticTurn({ queryClient, namespace, responseId: 'response-1', discardChat: false })

    const cached = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))
    expect(cached?.responses).toEqual([])
    expect(realtime.snapshots['response-1']).toBeUndefined()
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set())
  })

  it('restores a refused turn and its uploaded files when its replacement fails', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const error = { code: 'insufficient_balance', message: 'Usage limit reached' }
    failOptimisticTurn({ queryClient, namespace, responseId: 'response-1', error })

    const restore = detachRejectedTurn({ queryClient, namespace, responseId: 'response-1' })
    expect(realtime.snapshots['response-1']).toBeUndefined()
    seed(queryClient, 'chat-1', 'replacement')
    expect(queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.responses?.map((item) => item.id)).toEqual(['replacement'])
    rejectOptimisticTurn({ queryClient, namespace, responseId: 'replacement', discardChat: false })
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    restore?.()

    expect(queryClient.getQueryData(chatKey('chat-1'))).toMatchObject({
      activeBranchLeafId: 'response-1', responses: [{ id: 'response-1', status: 'failed', error }],
      attachments: [{ id: 'attachment-1' }],
    })
    expect(realtime.snapshots['response-1']).toMatchObject({ error, status: 'failed' })
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set(['chat-1']))
  })

  it('never detaches another account’s turn or a live response', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    expect(detachRejectedTurn({ queryClient, namespace, responseId: 'response-1' })).toBeUndefined()
    failOptimisticTurn({ queryClient, namespace, responseId: 'response-1', error: { message: 'Limit' } })
    expect(detachRejectedTurn({ queryClient, namespace: 'other', responseId: 'response-1' })).toBeUndefined()
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set(['chat-1']))
  })

  it('keeps a turn refused for a usage limit as a failed response that chat reads can’t drop', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)

    failOptimisticTurn({ queryClient, namespace, responseId: 'response-1', error: { code: 'insufficient_balance', message: 'Usage limit reached' } })

    const cached = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))
    expect(cached?.responses?.[0]).toMatchObject({ id: 'response-1', status: 'failed', error: { code: 'insufficient_balance', message: 'Usage limit reached' } })
    expect(realtime.snapshots['response-1']).toMatchObject({ status: 'failed', error: { code: 'insufficient_balance' } })
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set(['chat-1']))
    // A server read without the turn still shows it, failed.
    const reconciled = reconcileOptimisticResponses(namespace, staleChat(), {})
    expect(reconciled.responses?.map((response) => [response.id, response.status])).toEqual([['response-1', 'failed']])

    rejectOptimisticTurn({ queryClient, namespace, responseId: 'response-1', discardChat: false })
    expect(pendingOptimisticChatIds(namespace)).toEqual(new Set())
  })

  it('shows a regenerated branch immediately and rolls back to its source', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)

    const branch = cacheOptimisticBranch({
      queryClient,
      namespace,
      chatId: 'chat-1',
      sourceResponseId: 'response-1',
      responseId: 'response-2',
      modelId: 'model-1',
      presetSelections: {},
      createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })

    expect(branch?.branches.assistant.ids).toEqual(['response-2'])
    const optimistic = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))
    expect(optimistic?.activeBranchLeafId).toBe('response-2')
    expect(optimistic?.responses?.find((response) => response.id === 'response-2')?.branches.assistant.ids)
      .toEqual(['response-1', 'response-2'])

    rejectOptimisticTurn({ queryClient, namespace, responseId: 'response-2', discardChat: false })
    expect(queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.activeBranchLeafId).toBe('response-1')
  })

  it('creates visible user and assistant edit branches with caller-owned IDs', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)

    cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId: 'response-2',
      modelId: 'model-1', presetSelections: {}, editedInput: 'Edited prompt',
      editedAttachments: [{ id: 'attachment-2', name: 'replacement.pdf', mimeType: 'application/pdf', sizeBytes: 24 }],
      agentMode: true,
      createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })
    const userEdit = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.responses?.find((response) => response.id === 'response-2')
    expect(userEdit?.branches.user.ids).toEqual(['response-1', 'response-2'])
    expect(JSON.stringify(userEdit?.input)).toContain('Edited prompt')
    expect(JSON.stringify(userEdit?.input)).toContain('attachment-2')
    expect(userEdit?.agentMode).toBe(true)
    expect(queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.attachments?.map((attachment) => attachment.id))
      .toContain('attachment-2')

    cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-2', responseId: 'response-3',
      modelId: 'model-1', presetSelections: {}, editedOutput: 'Edited answer', createdAt: Date.parse('2026-08-04T00:00:03.000Z'),
    })
    const assistantEdit = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.responses?.find((response) => response.id === 'response-3')
    expect(assistantEdit?.status).toBe('completed')
    expect(JSON.stringify(assistantEdit?.output)).toContain('Edited answer')
    expect(assistantEdit?.branches.assistant.ids).toEqual(['response-2', 'response-3'])
  })

  it.each(['queued', 'in_progress'] as const)('keeps an edited branch parallel with a %s response', (status) => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)
    const initial = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))!
    const original = initial.responses![0]!
    const originalSnapshot: ResponseSnapshot = {
      ...original.snapshot,
      status,
      sequence: status === 'in_progress' ? 1 : 0,
      output: original.output,
    }

    cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId: 'response-2',
      modelId: 'model-1', presetSelections: {}, editedInput: 'Edited while generating',
      createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })

    const optimistic = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))!
    const edited = optimistic.responses?.find((response) => response.id === 'response-2')
    expect(optimistic.activeBranchLeafId).toBe('response-2')
    expect(edited?.parentResponseId).toBe(original.parentResponseId)
    expect(edited?.userMessageId).not.toBe(original.userMessageId)

    const editedSnapshot: ResponseSnapshot = {
      ...edited!.snapshot,
      status: 'in_progress' as const,
      sequence: 1,
      output: edited!.output,
    }
    const reconciled = reconcileOptimisticResponses(namespace, {
      ...staleChat(),
      activeResponseId: 'response-1',
      activeBranchLeafId: 'response-1',
      responses: [{ ...original, status, snapshot: originalSnapshot }],
    }, {
      'response-1': originalSnapshot,
      'response-2': editedSnapshot,
    })
    expect(reconciled.responses?.find((response) => response.id === 'response-1')?.status).toBe(status)
    expect(reconciled.responses?.find((response) => response.id === 'response-2')?.status).toBe('in_progress')
    expect(reconciled.activeBranchLeafId).toBe('response-2')
  })

  it.each([
    ['regeneration', {}],
    ['prompt edit', { editedInput: 'Another question' }],
    ['assistant edit', { editedOutput: 'My own answer' }],
  ] as const)('keeps the finished %s selected while the original streams', (_, edit) => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const branch = cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId: 'response-2',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.parse('2026-08-04T00:00:02.000Z'), ...edit,
    })!
    const cached = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))!
    const original = cached.responses![0]!
    const completed: ResponseSnapshot = { ...branch.snapshot, output: branch.output, status: 'completed', sequence: 2 }
    const server: ServerChat = {
      ...cached,
      responses: [original, { ...branch, status: 'completed', snapshot: completed }],
    }
    acknowledgeOptimisticChatList(namespace, new Set([server.id]))
    reconcileOptimisticResponses(namespace, server, { [branch.id]: completed })
    const streaming: ResponseSnapshot = {
      ...original.snapshot, status: 'in_progress', sequence: 3, output: [{ type: 'message' }],
    }
    const reconciled = reconcileOptimisticResponses(namespace, server, {
      [branch.id]: completed, [original.id]: streaming,
    })
    expect(reconciled.activeBranchLeafId).toBe(branch.id)
    expect(reconciled.activeResponseId).toBe(branch.id)
    expect(reconciled.responses?.map((item) => item.id)).toEqual([original.id, branch.id])
  })

  it('keeps a newer choice when an older branch is refused, then rolls back past that refusal', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    for (const responseId of ['second', 'third']) {
      cacheOptimisticBranch({
        queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId,
        modelId: 'model-1', presetSelections: {}, createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
      })
    }
    const active = () => queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.activeBranchLeafId
    rejectOptimisticTurn({ queryClient, namespace, responseId: 'second', discardChat: false })
    expect(active()).toBe('third')
    rejectOptimisticTurn({ queryClient, namespace, responseId: 'third', discardChat: false })
    expect(active()).toBe('response-1')
  })

  it('preserves an explicit version selection when a pending branch fails', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    const add = (responseId: string) => cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId,
      modelId: 'model-1', presetSelections: {}, createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })
    add('second')
    add('third')
    releaseOptimisticLeaf(namespace, 'chat-1')
    queryClient.setQueryData<ServerChat>(chatKey('chat-1'), (chat) => ({
      ...chat!, activeBranchLeafId: 'response-1', activeResponseId: 'response-1',
    }))
    rejectOptimisticTurn({ queryClient, namespace, responseId: 'third', discardChat: false })
    expect(queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.activeBranchLeafId).toBe('response-1')
  })

  it('uses the source model for manual edits and never copies its charges onto new versions', () => {
    const queryClient = new QueryClient()
    seed(queryClient)
    queryClient.setQueryData<ServerChat>(chatKey('chat-1'), (chat) => ({
      ...chat!,
      responses: chat!.responses!.map((response) => ({
        ...response, presetSelections: { reasoning: 'high' }, costMicros: 500, inferenceReferenceCostMicros: 750,
      })),
    }))
    const common = {
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1',
      modelId: 'model-2', presetSelections: { reasoning: 'low' }, createdAt: Date.now(),
    }
    expect(cacheOptimisticBranch({ ...common, responseId: 'manual', editedOutput: 'Corrected' })).toMatchObject({
      modelId: 'model-1', presetSelections: { reasoning: 'high' }, costMicros: null, inferenceReferenceCostMicros: null,
    })
    expect(cacheOptimisticBranch({ ...common, responseId: 'regenerated' })).toMatchObject({
      modelId: 'model-2', presetSelections: { reasoning: 'low' }, costMicros: null, inferenceReferenceCostMicros: null,
    })
  })

  it('restores the exact active descendant when an earlier-message edit is rejected', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)
    cacheOptimisticTurn({
      queryClient,
      namespace,
      chatId: 'chat-1',
      responseId: 'response-follow-up',
      parentResponseId: 'response-1',
      content: 'Follow up',
      title: 'Follow up',
      modelId: 'model-1',
      temporary: false,
      presetSelections: {},
      agentMode: false,
      attachments: [],
      createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })
    clearPendingOptimisticResponses()

    cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId: 'response-edit',
      modelId: 'model-1', presetSelections: {}, editedInput: 'Edited root',
      createdAt: Date.parse('2026-08-04T00:00:03.000Z'),
    })
    expect(queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.activeBranchLeafId).toBe('response-edit')

    rejectOptimisticTurn({ queryClient, namespace, responseId: 'response-edit', discardChat: false })

    expect(queryClient.getQueryData<ServerChat>(chatKey('chat-1'))?.activeBranchLeafId).toBe('response-follow-up')
  })

  it('applies a confirmed user-message cascade without waiting for a refetch', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)
    cacheOptimisticBranch({
      queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId: 'response-2',
      modelId: 'model-1', presetSelections: {}, createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })

    applyConfirmedMessageDeletion({ queryClient, namespace, chatId: 'chat-1', messageId: 'response-1:input' })

    const cached = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))
    expect(cached?.responses).toEqual([])
    expect(cached?.activeBranchLeafId).toBeNull()
  })

  it('shows the neighbouring version after deleting the active response version', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)
    for (const [responseId, second] of [['response-2', 2], ['response-3', 3]] as const) {
      cacheOptimisticBranch({
        queryClient, namespace, chatId: 'chat-1', sourceResponseId: 'response-1', responseId,
        modelId: 'model-1', presetSelections: {}, createdAt: Date.parse(`2026-08-04T00:00:0${second}.000Z`),
      })
    }
    queryClient.setQueryData<ServerChat>(chatKey('chat-1'), (chat) => chat && { ...chat, activeResponseId: 'response-2', activeBranchLeafId: 'response-2' })

    applyConfirmedMessageDeletion({ queryClient, namespace, chatId: 'chat-1', messageId: 'response-2' })

    const cached = queryClient.getQueryData<ServerChat>(chatKey('chat-1'))
    expect(cached?.responses?.map((response) => response.id)).toEqual(['response-1', 'response-3'])
    expect(cached?.activeBranchLeafId).toBe('response-1')
    expect(cached?.responses?.[0]?.branches.assistant.ids).toEqual(['response-1', 'response-3'])
  })

  it('preserves seeded agent output when caching a continued optimistic branch', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(chatKey('chat-1'), staleChat())
    seed(queryClient)
    const seededOutput = [{ id: 'tool-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'results' }]
    const continued = cacheOptimisticBranch({
      queryClient,
      namespace,
      chatId: 'chat-1',
      sourceResponseId: 'response-1',
      responseId: 'response-continue',
      modelId: 'model-1',
      presetSelections: {},
      initialOutput: seededOutput,
      agentMode: true,
      createdAt: Date.parse('2026-08-04T00:00:02.000Z'),
    })

    expect(continued?.status).toBe('queued')
    expect(continued?.output).toEqual(seededOutput)
    expect(continued && 'output' in continued.snapshot ? continued.snapshot.output : undefined).toEqual(seededOutput)
  })
})
