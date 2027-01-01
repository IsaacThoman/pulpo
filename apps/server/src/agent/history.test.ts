import { describe, expect, it } from 'vitest'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { agentRunDisplayState, INTERRUPTED_TOOL_RESULT_TEXT, prepareContinuedAgentRun, resolveAgentParentMessages, resumableAgentMessages, resumedRunContinues, withoutMemoryToolMessages, type AgentHistoryResponse } from './history.js'

const now = new Date('2026-08-08T12:00:00.000Z')

function response(input: Partial<AgentHistoryResponse> & Pick<AgentHistoryResponse, 'id'>): AgentHistoryResponse {
  return {
    status: 'completed',
    modelId: 'model',
    input: [{ role: 'user', content: [{ type: 'input_text', text: input.id }] }],
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `answer ${input.id}` }] }],
    createdAt: now,
    completedAt: now,
    ...input,
  }
}

function text(messages: AgentMessage[]): string {
  return JSON.stringify(messages)
}

describe('Agent parent history', () => {
  it('restores display bookkeeping saved with a run', () => {
    const archived = [{ role: 'assistant', content: [{ type: 'text', text: 'before compaction' }] }]
    expect(agentRunDisplayState({ messages: [], displayStart: 2, archivedMessages: archived, promptRecorded: true }))
      .toEqual({ displayStart: 2, archivedMessages: archived, promptRecorded: true })
    // Runs saved by older code fall back to the caller's defaults.
    expect(agentRunDisplayState({ messages: [] })).toEqual({ archivedMessages: [], promptRecorded: false })
    expect(agentRunDisplayState({ displayStart: -1, archivedMessages: 'bad', promptRecorded: 'yes' })).toEqual({ archivedMessages: [], promptRecorded: false })
    expect(agentRunDisplayState(null)).toEqual({ archivedMessages: [], promptRecorded: false })
  })

  it('continues a resumed run whose prompt is recorded, even right after compaction', () => {
    // Crash during the first request after a mid-run or recovery compaction: [retained prompt, summary] with displayStart 2.
    const compacted = agentRunDisplayState({ messages: [{}, {}], displayStart: 2, archivedMessages: [], promptRecorded: true })
    expect(resumedRunContinues(compacted, 2, compacted.displayStart!)).toBe(true)
    // Crash before the prompt was recorded, for example right after pre-response compaction.
    const notStarted = agentRunDisplayState({ messages: [{}, {}], displayStart: 2, archivedMessages: [], promptRecorded: false })
    expect(resumedRunContinues(notStarted, 2, notStarted.displayStart!)).toBe(false)
    // Runs saved by older code compare lengths.
    const legacy = agentRunDisplayState({ messages: [{}, {}, {}], displayStart: 2 })
    expect(resumedRunContinues(legacy, 3, legacy.displayStart!)).toBe(true)
    expect(resumedRunContinues(legacy, 2, legacy.displayStart!)).toBe(false)
  })

  it('uses the immediate parent Agent context unchanged', () => {
    const persisted = [{ role: 'user', content: 'existing', timestamp: 1 }] as AgentMessage[]
    expect(resolveAgentParentMessages(
      [response({ id: 'parent' })],
      new Map([['parent', { messages: persisted }]]),
    )).toEqual(persisted)
  })

  it('replays an edited assistant branch after the newest persisted context', () => {
    const persisted = [
      { role: 'user', content: 'image prompt', timestamp: 1 },
      { role: 'assistant', content: [{ type: 'text', text: 'image answer' }] },
    ] as AgentMessage[]
    const edited = response({
      id: 'edited',
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'original user turn' }] }],
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'discard me' }] },
        { type: 'pulpo_tool', tool: 'bash', output: 'discard me too' },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'edited answer' }] },
      ],
    })

    const resolved = resolveAgentParentMessages(
      [response({ id: 'prior' }), edited],
      new Map([['prior', { messages: persisted }]]),
    )

    expect(text(resolved)).toContain('image prompt')
    expect(text(resolved)).toContain('original user turn')
    expect(text(resolved)).toContain('edited answer')
    expect(text(resolved)).not.toContain('discard me')
  })

  it('replays an edited first response and reconstructs its attachment manifest', () => {
    const edited = response({
      id: 'edited',
      input: [{ role: 'user', content: [
        { type: 'input_text', text: 'inspect this' },
        { type: 'input_file', attachment_id: 'attachment-1' },
      ] }],
    })
    const resolved = resolveAgentParentMessages([edited], new Map(), new Map([['attachment-1', {
      id: 'attachment-1', originalName: 'chart.png', mimeType: 'image/png', sizeBytes: 123,
    }]]))

    expect(text(resolved)).toContain('inspect this')
    expect(text(resolved)).toContain('chart.png')
    expect(text(resolved)).toContain('/workspace/attachment-1-chart.png')
    expect(text(resolved)).toContain('answer edited')
  })

  it('replays consecutive responses without Agent runs', () => {
    const resolved = resolveAgentParentMessages(
      [response({ id: 'one' }), response({ id: 'two' })],
      new Map(),
    )
    expect(text(resolved)).toContain('one')
    expect(text(resolved)).toContain('answer one')
    expect(text(resolved)).toContain('two')
    expect(text(resolved)).toContain('answer two')
  })

  it('keeps resolved history when a replayed response has malformed output', () => {
    const persisted = [{ role: 'user', content: 'keep me', timestamp: 1 }] as AgentMessage[]
    const resolved = resolveAgentParentMessages(
      [response({ id: 'prior' }), response({ id: 'broken', output: [{ type: 'message', content: null }] })],
      new Map([['prior', { messages: persisted }]]),
    )
    expect(text(resolved)).toContain('keep me')
    expect(text(resolved)).toContain('broken')
  })

  it('ignores an empty malformed context instead of erasing an earlier checkpoint', () => {
    const persisted = [{ role: 'user', content: 'keep checkpoint', timestamp: 1 }] as AgentMessage[]
    const resolved = resolveAgentParentMessages(
      [response({ id: 'prior' }), response({ id: 'empty' })],
      new Map([['prior', { messages: persisted }], ['empty', {}]]),
    )
    expect(text(resolved)).toContain('keep checkpoint')
    expect(text(resolved)).toContain('answer empty')
  })
})


it('removes memory calls and results from resumed checkpoints while preserving other history', () => {
  const messages = [
    { role: 'user', content: 'Search my chats', timestamp: 1 },
    { role: 'assistant', content: [
      { type: 'toolCall', id: 'memory', name: 'search_chats', arguments: { query: 'private project' } },
      { type: 'toolCall', id: 'workspace', name: 'bash', arguments: { command: 'pwd' } },
    ] },
    { role: 'toolResult', toolCallId: 'memory', toolName: 'search_chats', content: [{ type: 'text', text: 'Captain Violet secret' }] },
    { role: 'toolResult', toolCallId: 'workspace', toolName: 'bash', content: [{ type: 'text', text: '/workspace' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'read', name: 'read_chat', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'read', toolName: 'read_chat', content: [{ type: 'text', text: 'secret transcript' }] },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'write', name: 'update_memory', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'write', toolName: 'update_memory', content: [{ type: 'text', text: 'saved secret' }] },
  ] as AgentMessage[]
  const filtered = withoutMemoryToolMessages(messages)
  expect(filtered).toHaveLength(3)
  expect(JSON.stringify(filtered)).not.toMatch(/Captain Violet|secret|search_chats|read_chat|update_memory/)
  expect(JSON.stringify(filtered)).toContain('/workspace')
  expect(JSON.stringify(messages)).toContain('Captain Violet')

  const profileOnly = withoutMemoryToolMessages(messages, { preserveProfile: true })
  expect(profileOnly).toEqual([...filtered, ...messages.slice(-2)])
  expect(JSON.stringify(profileOnly)).not.toMatch(/Captain Violet|search_chats|read_chat/)
})

describe('resumableAgentMessages', () => {
  const user = { role: 'user', content: 'go', timestamp: 1 } as AgentMessage
  const assistant = (content: unknown[], stopReason = 'toolUse') => ({ role: 'assistant', content, stopReason, timestamp: 2 }) as unknown as AgentMessage

  it('continues a run whose last message is a user prompt or tool result', () => {
    const toolResult = { role: 'toolResult', toolCallId: 'a', toolName: 'bash', content: [], isError: false, timestamp: 3 } as AgentMessage
    for (const messages of [[user], [user, assistant([{ type: 'toolCall', id: 'a', name: 'bash', arguments: {} }]), toolResult]]) {
      expect(resumableAgentMessages(messages)).toEqual({ messages, interruptedToolCalls: [], continues: true })
    }
  })

  it('answers tool calls a crash left without results so the run can continue', () => {
    const calls = assistant([
      { type: 'text', text: 'Rebuilding now.' },
      { type: 'toolCall', id: 'a', name: 'bash', arguments: { command: 'ls' } },
      { type: 'toolCall', id: 'b', name: 'read', arguments: {} },
    ])
    const resumed = resumableAgentMessages([user, calls], 9)
    expect(resumed.continues).toBe(true)
    expect(resumed.interruptedToolCalls).toEqual([{ id: 'a', name: 'bash' }, { id: 'b', name: 'read' }])
    expect(resumed.messages.slice(0, 2)).toEqual([user, calls])
    expect(resumed.messages.slice(2)).toEqual(['a', 'b'].map((id, index) => ({
      role: 'toolResult', toolCallId: id, toolName: index ? 'read' : 'bash',
      content: [{ type: 'text', text: INTERRUPTED_TOOL_RESULT_TEXT }], isError: true, timestamp: 9,
    })))
  })

  it('recovers billed web calls after a restart with zero or partial receipts', () => {
    const calls = assistant([
      { type: 'toolCall', id: 'slow', name: 'web_search', arguments: {} },
      { type: 'toolCall', id: 'fast', name: 'web_fetch', arguments: {} },
    ])
    const items = new Map([['fast', { tool: 'web_fetch', status: 'completed', output: 'terms' }]])
    const first = resumableAgentMessages([user, calls], 9, items)
    expect(first.interruptedToolCalls).toEqual([{ id: 'slow', name: 'web_search' }])
    expect(first.messages[3]).toMatchObject({ toolCallId: 'fast', isError: false, content: [{ text: 'terms' }] })
    const resumed = resumableAgentMessages(first.messages.slice(0, 3), 9, items)
    expect(resumed.interruptedToolCalls).toEqual([])
    expect(resumed.messages).toEqual(first.messages)
  })

  it('leaves finished and failed model turns to completion and retry handling', () => {
    for (const last of [
      assistant([{ type: 'text', text: 'done' }], 'stop'),
      assistant([{ type: 'text', text: 'cut off' }], 'length'),
      assistant([{ type: 'toolCall', id: 'a', name: 'bash', arguments: {} }], 'error'),
      assistant([], 'aborted'),
    ]) {
      expect(resumableAgentMessages([user, last])).toEqual({ messages: [user, last], interruptedToolCalls: [], continues: false })
    }
  })
})

describe('prepareContinuedAgentRun', () => {
  const user = { role: 'user', content: 'Mac mini M5 Pro 48GB price', timestamp: 1 } as AgentMessage
  const assistant = (content: unknown[], stopReason = 'toolUse', extra: Record<string, unknown> = {}) => ({
    role: 'assistant', content, stopReason, timestamp: 2, ...extra,
  }) as unknown as AgentMessage
  const toolResult = (id: string, name: string, text: string, isError = false) => ({
    role: 'toolResult', toolCallId: id, toolName: name, content: [{ type: 'text', text }], isError, timestamp: 3,
  }) as AgentMessage

  it('strips a trailing balance-error turn and preserves completed agent work', () => {
    const turn1 = assistant([
      { type: 'thinking', thinking: 'Investigating Mac Mini Pricing' },
      { type: 'toolCall', id: 'search-1', name: 'web_search', arguments: { query: 'Mac mini M5 Pro' } },
    ])
    const turn2Error = assistant([], 'error', { errorMessage: 'Insufficient balance for input and the minimum output allowance' })
    const output = [
      { id: 'agent:1:0:reasoning', type: 'reasoning', status: 'completed', agent_turn: 1, durationMs: 900, summary: [{ type: 'summary_text', text: 'Investigating Mac Mini Pricing' }] },
      { id: 'search-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'Mac mini M5 Pro $2,499' },
    ]
    const prepared = prepareContinuedAgentRun({
      sourceResponseId: 'resp-1',
      context: {
        messages: [user, turn1, toolResult('search-1', 'web_search', 'Mac mini M5 Pro $2,499'), turn2Error],
        displayStart: 0,
        archivedMessages: [],
        promptRecorded: true,
      },
      output,
      now: 10,
    })

    expect(prepared).not.toBeNull()
    expect(prepared!.modelTurns).toBe(1)
    expect(prepared!.toolCalls).toBe(1)
    expect(prepared!.context.continuedFromResponseId).toBe('resp-1')
    expect(prepared!.context.initialModelTurns).toBe(1)
    expect(prepared!.context.initialToolCalls).toBe(1)
    expect(prepared!.context.messages).toHaveLength(3)
    expect(prepared!.output).toEqual(output)
  })

  it('annotates trailing tool results that failed from insufficient balance so the agent knows it can retry them', () => {
    const turn1 = assistant([{ type: 'toolCall', id: 'fetch-1', name: 'web_fetch', arguments: { url: 'https://apple.com' } }])
    const turn2Error = assistant([], 'error', { errorMessage: 'Insufficient balance' })
    const prepared = prepareContinuedAgentRun({
      sourceResponseId: 'resp-1',
      context: {
        messages: [user, turn1, toolResult('fetch-1', 'web_fetch', 'Insufficient balance for the requested web tool', true), turn2Error],
        displayStart: 0,
        archivedMessages: [],
        promptRecorded: true,
      },
      output: [{ id: 'fetch-1', type: 'pulpo_tool', tool: 'web_fetch', status: 'failed', isError: true, output: 'Insufficient balance' }],
    })

    expect(prepared).not.toBeNull()
    const lastResult = prepared!.context.messages.at(-1) as { content: Array<{ text?: string }> }
    expect(lastResult.content.map((part) => part.text).join('\n')).toContain('usage/credits have since been updated')
  })

  it('marks interrupted in-flight tools as failed in both context and seeded output', () => {
    const turn1 = assistant([{ type: 'toolCall', id: 'bash-1', name: 'bash', arguments: { command: 'sleep 10' } }])
    const prepared = prepareContinuedAgentRun({
      sourceResponseId: 'resp-1',
      context: {
        messages: [user, turn1],
        displayStart: 0,
        archivedMessages: [],
        promptRecorded: true,
      },
      output: [{ id: 'bash-1', type: 'pulpo_tool', tool: 'bash', status: 'running', output: '' }],
      now: 42,
    })

    expect(prepared).not.toBeNull()
    expect(prepared!.context.messages).toHaveLength(3)
    expect(prepared!.output).toEqual([
      { id: 'bash-1', type: 'pulpo_tool', tool: 'bash', status: 'failed', isError: true, output: INTERRUPTED_TOOL_RESULT_TEXT },
    ])
  })

  it('returns null when no agent turn completed before the failure', () => {
    const failedTurn1 = assistant([], 'error', { errorMessage: 'Insufficient balance' })
    expect(prepareContinuedAgentRun({
      sourceResponseId: 'resp-1',
      context: { messages: [user, failedTurn1], displayStart: 0, archivedMessages: [], promptRecorded: true },
      output: [],
    })).toBeNull()
  })

  it('returns null when the run already ended with a completed assistant reply', () => {
    const finished = assistant([{ type: 'text', text: 'All done.' }], 'stop')
    expect(prepareContinuedAgentRun({
      sourceResponseId: 'resp-1',
      context: { messages: [user, finished], displayStart: 0, archivedMessages: [], promptRecorded: true },
      output: [],
    })).toBeNull()
  })
})
