// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResponseSnapshot } from '@pulpo/contracts'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  })
})

import { selectSidebarSummaryVersion } from '@/lib/chat-index'
import { resetSessionMemory } from '@/lib/session-memory'
import { useQuizStore } from '@/stores/quiz'
import { useUploadOutbox } from '@/stores/upload-outbox'
import { getAccumulatedResponseSnapshotCount, resetChatMemory, useChat } from './chat'

function snapshot(id: string, status: ResponseSnapshot['status'], sequence = 1): ResponseSnapshot {
  return {
    responseId: id,
    status,
    sequence,
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `Reply ${id}` }] }],
    usage: null,
    error: null,
    updatedAt: new Date(1_700_000_000_000 + sequence).toISOString(),
  }
}

beforeEach(() => {
  resetChatMemory()
  useQuizStore.setState({ progress: {} })
  useUploadOutbox.setState({ uploads: {}, submissions: [], preservedDrafts: {} })
})

afterEach(() => {
  resetChatMemory()
  vi.restoreAllMocks()
})

describe('chat memory lifecycle and summary decoupling', () => {
  it('bounds completed accumulatedResponseSnapshots while keeping in-flight responses', () => {
    const { applyResponseSnapshot } = useChat.getState()
    applyResponseSnapshot(snapshot('inflight-1', 'in_progress'), { invalidate: false })
    applyResponseSnapshot(snapshot('inflight-2', 'queued'), { invalidate: false })

    for (let i = 0; i < 40; i++) {
      applyResponseSnapshot(snapshot(`done-${i}`, 'completed'), { invalidate: false })
    }

    // 2 in-flight + at most 24 completed snapshots retained.
    expect(getAccumulatedResponseSnapshotCount()).toBe(26)
  })

  it('prunes responseSequences when a chat is deleted', async () => {
    useChat.setState({
      chats: [{
        id: 'chat-del',
        title: 'To Delete',
        modelId: 'model',
        messages: [{ id: 'resp-del', role: 'assistant', content: 'hi', timestamp: 1, done: true }],
        createdAt: 1,
        updatedAt: 1,
        pinned: false,
        folderId: null,
        sortOrder: 0,
        tags: [],
        temporary: false,
        expiresAt: null,
        expired: false,
      }],
      responseSequences: { 'resp-del': 12, 'resp-keep': 5 },
      responseChatIds: { 'resp-del': 'chat-del', 'resp-keep': 'chat-keep' },
    })

    await useChat.getState().deleteChat('chat-del')
    expect(useChat.getState().responseSequences).toEqual({ 'resp-keep': 5 })
    expect(useChat.getState().responseChatIds).toEqual({ 'resp-keep': 'chat-keep' })
  })

  it('keeps live text when an older reconnect checkpoint arrives before the cache flush', () => {
    useChat.setState({
      chats: [{
        id: 'chat', title: 'Chat', modelId: 'model', createdAt: 1, updatedAt: 1,
        pinned: false, folderId: null, sortOrder: 0, tags: [], temporary: false, expiresAt: null, expired: false,
        messages: [{ id: 'resp', role: 'assistant', content: '', timestamp: 1, done: false }],
      }],
      responseChatIds: { resp: 'chat' },
    })
    const { applyResponseSnapshot, applyResponseEvents } = useChat.getState()
    applyResponseSnapshot(snapshot('resp', 'in_progress', 400))
    applyResponseEvents([{
      responseId: 'resp', sequence: 401, type: 'response.output_text.delta',
      payload: { delta: ' is live' }, emittedAt: new Date().toISOString(),
    }])
    applyResponseSnapshot({ ...snapshot('resp', 'in_progress', 400), updatedAt: new Date().toISOString() })
    expect(useChat.getState().responseSequences.resp).toBe(401)
    expect(useChat.getState().chats[0]?.messages[0]?.content).toBe('Reply resp is live')
  })

  it('keeps sidebar summary version stable across streaming token events', () => {
    useChat.setState({
      chats: [{
        id: 'chat-stream',
        title: 'Streaming Chat',
        modelId: 'model',
        messages: [{ id: 'resp-1', role: 'assistant', content: '', timestamp: 1, done: false, outputItems: [] }],
        createdAt: 1,
        updatedAt: 1,
        pinned: false,
        folderId: null,
        sortOrder: 0,
        tags: [],
        temporary: false,
        expiresAt: null,
        expired: false,
      }],
      streamingIds: ['resp-1'],
      responseSequences: { 'resp-1': 0 },
      responseChatIds: { 'resp-1': 'chat-stream' },
    })

    const before = selectSidebarSummaryVersion(useChat.getState())
    useChat.getState().applyResponseEvents([{
      responseId: 'resp-1',
      sequence: 1,
      type: 'response.output_text.delta',
      payload: { delta: 'Hello world' },
      emittedAt: new Date(1).toISOString(),
    }])
    const afterDelta = selectSidebarSummaryVersion(useChat.getState())
    expect(afterDelta).toBe(before)

    useChat.getState().renameChat('chat-stream', 'Renamed Chat')
    const afterRename = selectSidebarSummaryVersion(useChat.getState())
    expect(afterRename).toBeGreaterThan(before)
  })

  it('clears snapshots, quiz progress, and revokes upload object URLs on resetSessionMemory', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    useChat.getState().applyResponseSnapshot(snapshot('resp-active', 'completed'), { invalidate: false })
    useQuizStore.getState().update('quiz-1', { question: 2 })
    useUploadOutbox.setState({
      uploads: {
        'local-1': {
          localId: 'local-1',
          name: 'photo.png',
          size: 100,
          mimeType: 'image/png',
          previewUrl: 'blob:http://localhost/test-preview',
          status: 'ready',
          chatId: 'chat-1',
          temporary: false,
          managed: true,
          attempt: 1,
        },
      },
      submissions: [],
      preservedDrafts: {},
    })

    expect(getAccumulatedResponseSnapshotCount()).toBe(1)
    await resetSessionMemory()

    expect(getAccumulatedResponseSnapshotCount()).toBe(0)
    expect(useChat.getState().chats).toEqual([])
    expect(useQuizStore.getState().progress).toEqual({})
    expect(useUploadOutbox.getState().uploads).toEqual({})
    expect(revoke).toHaveBeenCalledWith('blob:http://localhost/test-preview')
  })

  it('bounds completed accumulatedResponseSnapshots by the 8 MiB UTF-16 byte budget', () => {
    const { applyResponseSnapshot } = useChat.getState()
    const bigText = 'x'.repeat(2_000_000) // ~4 MiB in UTF-16 per snapshot
    for (let i = 0; i < 6; i += 1) {
      applyResponseSnapshot({
        responseId: `big-${i}`,
        status: 'completed',
        sequence: i + 1,
        output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: bigText }] }],
        usage: null,
        error: null,
        updatedAt: new Date(1_700_000_000_000 + i).toISOString(),
      }, { invalidate: false })
    }
    // 8 MiB budget retains at most 2 ~4 MiB completed snapshots (far below the 24-entry count cap).
    expect(getAccumulatedResponseSnapshotCount()).toBeLessThanOrEqual(2)
  })

  it('does not retain completed snapshots in accumulatedResponseSnapshots during setDetailedChat', () => {
    const now = new Date(1_700_000_000_000).toISOString()
    useChat.getState().setDetailedChat({
      id: 'chat-history',
      title: 'Long History',
      modelId: 'model',
      createdAt: now,
      updatedAt: now,
      pinned: false,
      folderId: null,
      sortOrder: 0,
      tags: [],
      temporary: false,
      expiresAt: null,
      expired: false,
      activeResponseId: 'live-turn',
      activeBranchLeafId: 'live-turn',
      responses: [
        {
          id: 'done-turn',
          parentResponseId: null,
          modelId: 'model',
          status: 'completed',
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }],
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'completed' }] }],
          createdAt: now,
          updatedAt: now,
          branches: { user: null, assistant: null },
          snapshot: snapshot('done-turn', 'completed', 5),
        },
        {
          id: 'live-turn',
          parentResponseId: 'done-turn',
          modelId: 'model',
          status: 'in_progress',
          input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'next' }] }],
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'streaming' }] }],
          createdAt: now,
          updatedAt: now,
          branches: { user: null, assistant: null },
          snapshot: snapshot('live-turn', 'in_progress', 6),
        },
      ],
    } as unknown as Parameters<ReturnType<typeof useChat.getState>['setDetailedChat']>[0])

    expect(getAccumulatedResponseSnapshotCount()).toBe(1)
  })
})
