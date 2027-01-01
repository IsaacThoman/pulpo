import { describe, expect, it } from 'vitest'
import type { ResponseSnapshot } from '@pulpo/contracts'
import type { ServerChat, ServerResponse } from '../../types'
import { createChatProjector, projectChat } from './projection'

function response(input: {
  id: string
  text: string
  output: string
  branchIds: string[]
  branchIndex: number
  modelId?: string
  displayModelId?: string
}): ServerResponse {
  const output = [{ type: 'message', content: [{ type: 'output_text', text: input.output }] }]
  return {
    id: input.id,
    parentResponseId: null,
    previousResponseId: null,
    userMessageId: 'user-1',
    modelId: input.modelId ?? 'model-1',
    displayModelId: input.displayModelId,
    status: 'completed',
    input: [{ role: 'user', content: input.text }],
    output,
    presetSelections: {},
    agentMode: false,
    usage: null,
    error: null,
    createdAt: '2026-08-04T12:00:00.000Z',
    completedAt: '2026-08-04T12:00:01.000Z',
    snapshot: { responseId: input.id, sequence: 1, status: 'completed', output } as ResponseSnapshot,
    branches: {
      user: { ids: [input.id], index: 0 },
      assistant: { ids: input.branchIds, index: input.branchIndex },
    },
  }
}

describe('projectChat response errors', () => {
  const row = response({ id: 'first', text: 'Question', output: 'Partial', branchIds: ['first'], branchIndex: 0 })
  const project = (status: ResponseSnapshot['status'], error: unknown, stored: ServerResponse['error'] = null, output: unknown[] = []) => {
    const snapshot = { ...row.snapshot, status, error, output }
    return projectChat({
      id: 'chat', title: 'Responses', modelId: row.modelId, pinned: false, folderId: null, sortOrder: 0, temporary: false,
      activeResponseId: row.id, activeBranchLeafId: row.id, createdAt: row.createdAt, updatedAt: row.createdAt,
      responses: [{ ...row, status, snapshot, error: stored, output }],
    }, {})[1]!
  }

  it('shows a retryable failure without output even when the error is missing or malformed', () => {
    for (const error of [null, undefined, ' ', {}, { message: '  ' }, { message: { detail: 'Unavailable' } }]) {
      expect(project('failed', error)).toMatchObject({ text: '', status: 'failed', error: 'The response couldn’t be generated.' })
    }
  })

  it('uses a stored message if the snapshot omitted the error and keeps any partial answer', () => {
    expect(project('failed', null, { message: 'Model unavailable' }, row.output)).toMatchObject({
      text: 'Partial', error: 'Model unavailable',
    })
    expect(project('failed', '  Model timed out  ').error).toBe('Model timed out')
    expect(project('failed', { code: 'insufficient_balance' }).error).toMatch(/plan’s usage limit/)
  })

  it('does not show a failure for a stopped response, a retry in progress or a successful answer', () => {
    for (const status of ['cancelled', 'queued', 'in_progress', 'completed'] as const) {
      expect(project(status, { message: 'Generation cancelled' }).error).toBeUndefined()
    }
    expect(project('incomplete', null).error).toBeUndefined()
  })
})

describe('projectChat branch variants', () => {
  it('carries the settled response cost with any API-equivalent reference', () => {
    const settled = { ...response({ id: 'response-cost', text: 'Hi', output: 'Hello', branchIds: ['response-cost'], branchIndex: 0 }), costMicros: 4_200, inferenceReferenceCostMicros: 800 }
    const pending = { ...response({ id: 'response-pending', text: 'Again', output: 'Hello again', branchIds: ['response-pending'], branchIndex: 0 }), parentResponseId: 'response-cost', costMicros: null }
    const chat = {
      id: 'chat-cost', title: 'Cost', modelId: 'model-1', pinned: false, folderId: null,
      sortOrder: 0, temporary: false, activeResponseId: pending.id, activeBranchLeafId: pending.id,
      createdAt: '2026-08-27T00:00:00.000Z', updatedAt: '2026-08-27T00:00:01.000Z', responses: [settled, pending],
    } satisfies ServerChat

    const assistants = projectChat(chat, {}).filter((message) => message.role === 'assistant')
    expect(assistants.map((message) => message.costMicros)).toEqual([5_000, undefined])
  })

  it('projects persisted recalled-chat activity and raw source metadata', () => {
    const serverResponse = response({
      id: 'response-recall', text: 'What did we decide?', output: 'We chose a parallel rebuild.',
      branchIds: ['response-recall'], branchIndex: 0,
    })
    const recall = {
      id: 'response-recall:recall', type: 'pulpo_recall', status: 'completed',
      sources: [{
        chat_id: '00000000-0000-4000-8000-000000000001',
        response_id: '00000000-0000-4000-8000-000000000002',
        title: 'Earlier architecture chat', updated_at: '2026-08-27T00:00:00.000Z',
        excerpt: 'Use a parallel index generation during model changes.',
      }],
    }
    serverResponse.output = [recall, ...serverResponse.output]
    serverResponse.snapshot = { ...serverResponse.snapshot, output: serverResponse.output }
    const chat = {
      id: 'chat-1', title: 'Recall', modelId: 'model-1', pinned: false, folderId: null,
      sortOrder: 0, temporary: false, activeResponseId: serverResponse.id, activeBranchLeafId: serverResponse.id,
      createdAt: '2026-08-27T00:00:00.000Z', updatedAt: '2026-08-27T00:00:01.000Z', responses: [serverResponse],
    } satisfies ServerChat

    const assistant = projectChat(chat, {}).find((message) => message.role === 'assistant')
    expect(assistant?.activity).toMatchObject([{
      kind: 'recall', title: 'Recalled from 1 chat', detail: expect.stringContaining('Earlier architecture chat'),
    }])
    expect(assistant?.outputItems[0]).toEqual(recall)
  })

  it('retains each regenerated assistant branch body', () => {
    const branchIds = ['response-a', 'response-b']
    const responses = [
      response({ id: branchIds[0]!, text: 'Prompt', output: 'First generation', branchIds, branchIndex: 0 }),
      response({ id: branchIds[1]!, text: 'Prompt', output: 'Second generation', branchIds, branchIndex: 1 }),
    ]
    const chat = {
      id: 'chat-1',
      title: 'Branches',
      modelId: 'model-1',
      pinned: false,
      folderId: null,
      sortOrder: 0,
      temporary: false,
      activeResponseId: branchIds[1],
      activeBranchLeafId: branchIds[1],
      createdAt: '2026-08-04T12:00:00.000Z',
      updatedAt: '2026-08-04T12:00:01.000Z',
      responses,
    } satisfies ServerChat

    const projected = projectChat(chat, {})
    const assistant = projected.find((message) => message.role === 'assistant')

    expect(assistant?.text).toBe('Second generation')
    expect(assistant?.latencyMs).toBe(1_000)
    expect(assistant?.branch.index).toBe(1)
    expect(assistant?.branch.variants.map((branch) => branch.text)).toEqual([
      'First generation',
      'Second generation',
    ])
  })

  it('projects a newer live snapshot into its matching branch only', () => {
    const branchIds = ['response-a', 'response-b']
    const responses = [
      response({ id: branchIds[0]!, text: 'Prompt', output: 'First generation', branchIds, branchIndex: 0 }),
      response({ id: branchIds[1]!, text: 'Prompt', output: 'Old second generation', branchIds, branchIndex: 1 }),
    ]
    const liveOutput = [{ type: 'message', content: [{ type: 'output_text', text: 'Streaming second generation' }] }]
    const live = {
      'response-b': {
        responseId: 'response-b',
        sequence: 2,
        status: 'in_progress',
        output: liveOutput,
      } as ResponseSnapshot,
    }
    const chat = {
      id: 'chat-1', title: 'Branches', modelId: 'model-1', pinned: false, folderId: null,
      sortOrder: 0, temporary: false, activeResponseId: 'response-b', activeBranchLeafId: 'response-b',
      createdAt: '2026-08-04T12:00:00.000Z', updatedAt: '2026-08-04T12:00:01.000Z', responses,
    } satisfies ServerChat

    const assistant = projectChat(chat, live).find((message) => message.role === 'assistant')

    expect(assistant?.text).toBe('Streaming second generation')
    expect(assistant?.branch.variants.map((branch) => branch.text)).toEqual([
      'First generation',
      'Streaming second generation',
    ])
  })

  it('shows the live body when a peer selects a different version and this phone receives a stub', () => {
    const row = response({ id: 'local', text: 'Prompt', output: 'Partial', branchIds: ['local', 'remote'], branchIndex: 0 })
    const snapshot = {
      responseId: row.id, sequence: 9, status: 'in_progress' as const,
      updatedAt: row.createdAt, usage: null, error: null,
    }
    const chat = {
      id: 'chat', activeBranchLeafId: row.id,
      responses: [{ ...row, snapshot, status: snapshot.status, detailAvailable: false }],
    } as ServerChat
    const output = [{ type: 'message', content: [{ type: 'output_text', text: 'Partial and more' }] }]
    const [prompt, reply] = projectChat(chat, { [row.id]: { ...snapshot, output } })
    expect(prompt?.text).toBe('Prompt')
    expect(reply?.text).toBe('Partial and more')
    expect(reply?.branch.variants[0]?.text).toBe('Partial and more')
    expect(projectChat(chat, {})[1]?.text).toBe('Partial')
    expect(projectChat(chat, { [row.id]: { ...snapshot, output: [] } })[1]?.text).toBe('Partial')
  })

  it('does not let an equal-version empty cached snapshot hide a fetched branch body', () => {
    const branchIds = ['response-a', 'response-b']
    const responses = [
      response({ id: branchIds[0]!, text: 'Prompt', output: 'First generation', branchIds, branchIndex: 0 }),
      response({ id: branchIds[1]!, text: 'Prompt', output: 'Fetched second generation', branchIds, branchIndex: 1 }),
    ]
    const fetched = responses[1]!
    fetched.detailAvailable = true
    fetched.snapshot = {
      responseId: fetched.id,
      sequence: 1,
      status: 'completed',
      output: fetched.output,
      usage: null,
      error: null,
      updatedAt: fetched.createdAt,
    }
    const live = {
      [fetched.id]: {
        ...fetched.snapshot,
        output: [],
      } as ResponseSnapshot,
    }
    const chat = {
      id: 'chat-1', title: 'Branches', modelId: 'model-1', pinned: false, folderId: null,
      sortOrder: 0, temporary: false, activeResponseId: fetched.id, activeBranchLeafId: fetched.id,
      createdAt: '2026-08-04T12:00:00.000Z', updatedAt: '2026-08-04T12:00:01.000Z', responses,
    } satisfies ServerChat

    const assistant = projectChat(chat, live).find((message) => message.role === 'assistant')

    expect(assistant?.text).toBe('Fetched second generation')
    expect(assistant?.branch.index).toBe(1)
    expect(assistant?.branch.variants[1]?.text).toBe('Fetched second generation')
  })

  it('preserves the producing model for every regeneration branch', () => {
    const branchIds = ['response-a', 'response-b']
    const responses = [
      response({ id: branchIds[0]!, text: 'Prompt', output: 'First', branchIds, branchIndex: 0, displayModelId: 'actual-a' }),
      response({ id: branchIds[1]!, text: 'Prompt', output: 'Second', branchIds, branchIndex: 1, displayModelId: 'actual-b' }),
    ]
    const chat = {
      id: 'chat-1', title: 'Branches', modelId: 'composer-model', pinned: false, folderId: null,
      sortOrder: 0, temporary: false, activeResponseId: 'response-b', activeBranchLeafId: 'response-b',
      createdAt: '2026-08-04T12:00:00.000Z', updatedAt: '2026-08-04T12:00:01.000Z', responses,
    } satisfies ServerChat

    const assistant = projectChat(chat, {}).find((message) => message.role === 'assistant')

    expect(assistant?.modelId).toBe('actual-b')
    expect(assistant?.branch.variants.map((branch) => branch.modelId)).toEqual(['actual-a', 'actual-b'])
  })
})

describe('initial wait projection', () => {
  it('keeps identical timing in live, completed, and reloaded mobile messages', () => {
    const row = response({ id: 'response-timed', text: 'Question', output: 'Answer', branchIds: ['response-timed'], branchIndex: 0 })
    const requestReceivedAt = '2026-08-04T11:59:50.000Z'
    const firstReplyTextAt = '2026-08-04T12:00:00.000Z'
    row.snapshot = { ...row.snapshot, requestReceivedAt, firstReplyTextAt, updatedAt: '2026-08-04T12:00:05.000Z' }
    const chat = { id: 'chat-timed', responses: [row] } as ServerChat
    const completed = projectChat(chat, {})[1]!
    const live = projectChat(chat, { [row.id]: { ...row.snapshot, output: row.output, sequence: 2, status: 'in_progress' } })[1]!
    const reloaded = projectChat(JSON.parse(JSON.stringify(chat)), {})[1]!
    for (const message of [live, completed, reloaded]) {
      expect(message.initialResponseDurationMs).toBe(10_000)
      expect(message.requestReceivedAt).toBe(requestReceivedAt)
      expect(message.firstReplyTextAt).toBe(firstReplyTextAt)
    }
  })
})


describe('scoped incremental projection', () => {
  function fixture() {
    const a = response({ id: 'a', text: 'First', output: 'Answer one', branchIds: ['a'], branchIndex: 0 })
    const b = { ...response({ id: 'b', text: 'Second', output: 'Answer two', branchIds: ['b'], branchIndex: 0 }), parentResponseId: 'a' }
    return { id: 'chat', responses: [a, b], activeBranchLeafId: 'b', attachments: [] } as unknown as ServerChat
  }
  it('reuses historical messages and the whole result for unchanged inputs', () => {
    const chat = fixture()
    const project = createChatProjector()
    const before = project(chat, {})
    expect(project(chat, {})).toBe(before)
    const last = chat.responses![1]!
    const live = { ...last.snapshot, output: [{ type: 'message', content: [{ text: 'Streaming' }] }], sequence: 10, status: 'in_progress' as const }
    const after = project(chat, { b: live })
    expect(after[0]).toBe(before[0])
    expect(after[1]).toBe(before[1])
    expect(after[2]).toBe(before[2])
    expect(after[3]?.text).toBe('Streaming')
    expect(project(chat, { b: live })).toBe(after)
  })
  it('invalidates branch previews when another variant changes, and respects deletion and selection', () => {
    const chat = fixture()
    chat.responses![0]!.branches.assistant.ids = ['a', 'b']
    const project = createChatProjector()
    const before = project(chat, {})
    const b = chat.responses![1]!
    const live = { ...b.snapshot, output: [{ type: 'message', content: [{ text: 'New variant' }] }], sequence: 10, status: 'completed' as const }
    const after = project(chat, { b: live })
    expect(after[1]).not.toBe(before[1])
    expect(after[1]?.branch.variants[1]?.text).toBe('New variant')
    expect(project({ ...chat, activeBranchLeafId: 'a' }, { b: live })).toHaveLength(2)
    const deleted = project({ ...chat, responses: [chat.responses![0]!], activeBranchLeafId: 'a' }, {})
    expect(deleted[1]?.branch.variants.map((entry) => entry.id)).toEqual(['a'])
  })
  it('invalidates only messages referencing changed attachments', () => {
    const chat = fixture()
    chat.responses![0]!.input = [{ role: 'user', content: [{ type: 'input_file', attachment_id: 'file' }] }]
    chat.attachments = [{ id: 'file', originalName: 'old', mimeType: 'text/plain', sizeBytes: 1 }]
    const project = createChatProjector()
    const before = project(chat, {})
    const after = project({ ...chat, attachments: [{ ...chat.attachments[0]!, originalName: 'renamed' }] }, {})
    expect(after[0]?.attachments[0]?.name).toBe('renamed')
    expect(after[1]).toBe(before[1])
    expect(after[2]).toBe(before[2])
  })
})
