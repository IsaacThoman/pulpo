import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ selects: [] as unknown[][], createResponse: vi.fn() }))
vi.mock('../database/client.js', () => ({ db: {
  update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
  select: () => {
    const query = {
      from: () => query, innerJoin: () => query, where: () => query,
      limit: async () => mocks.selects.shift() ?? [],
    }
    return query
  },
} }))
vi.mock('../auth/service.js', () => ({
  requireUser: () => ({ id: 'user' }), billingUserForRequest: () => ({ id: 'user' }),
}))
vi.mock('../responses/service.js', () => ({ createResponse: mocks.createResponse, toSnapshot: (value: unknown) => value }))
vi.mock('../episodic-memory/queue.js', () => ({ scheduleChatIndex: vi.fn() }))

import { registerMessageRoutes } from './routes.js'

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>
const handlers = new Map<string, Handler>()
const app = {
  get: vi.fn(), put: vi.fn(), delete: vi.fn(),
  post: (path: string, handler: Handler) => handlers.set(`POST ${path}`, handler),
  patch: (path: string, handler: Handler) => handlers.set(`PATCH ${path}`, handler),
} as unknown as FastifyInstance
await registerMessageRoutes(app)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.selects = []
  mocks.createResponse.mockResolvedValue({ id: 'continued-response' })
})

const failedAgentResponse = {
  id: 'resp-1',
  chatId: 'chat-1',
  modelId: 'gemini-4-neon',
  input: [{ role: 'user', content: [{ type: 'input_text', text: 'Mac mini M5 Pro 48GB price' }] }],
  output: [
    { id: 'agent:1:0:reasoning', type: 'reasoning', status: 'completed', agent_turn: 1, durationMs: 800, summary: [{ type: 'summary_text', text: 'Searching pricing' }] },
    { id: 'tool-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'Mac mini M5 Pro $2,499' },
  ],
  presetSelections: { reasoning: 'medium' },
  parameters: {},
  executionMode: 'stream',
  agentMode: true,
  status: 'failed',
  computer: null,
  phone: null,
  parentResponseId: 'parent-1',
  userMessageId: 'user-turn-1',
}

const savedAgentRun = {
  id: 'run-1',
  responseId: 'resp-1',
  status: 'failed',
  context: {
    messages: [
      { role: 'user', content: 'Mac mini M5 Pro 48GB price', timestamp: 1 },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'tool-1', name: 'web_search', arguments: { query: 'Mac mini M5 Pro' } }], stopReason: 'toolUse', timestamp: 2 },
      { role: 'toolResult', toolCallId: 'tool-1', toolName: 'web_search', content: [{ type: 'text', text: 'Mac mini M5 Pro $2,499' }], isError: false, timestamp: 3 },
      { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Insufficient balance', timestamp: 4 },
    ],
    displayStart: 0,
    archivedMessages: [],
    promptRecorded: true,
  },
}

describe('POST /api/messages/:id/continue', () => {
  it('continues a failed agent response from its saved checkpoint', async () => {
    mocks.selects = [
      [{ response: failedAgentResponse }],
      [savedAgentRun],
      [{ modelId: 'gemini-4-neon' }],
    ]
    const reply = { code: vi.fn() }
    await handlers.get('POST /api/messages/:id/continue')!({
      params: { id: 'resp-1' },
      headers: {},
      body: { timeZone: 'America/New_York', clientId: '00000000-0000-4000-8000-000000000010' },
    } as unknown as FastifyRequest, reply as unknown as FastifyReply)

    expect(reply.code).toHaveBeenCalledWith(202)
    expect(mocks.createResponse).toHaveBeenCalledWith(expect.objectContaining({
      parentResponseId: 'parent-1',
      userMessageId: 'user-turn-1',
      branchReason: 'continue',
      continuation: expect.objectContaining({
        sourceResponseId: 'resp-1',
        output: failedAgentResponse.output,
        agentRun: expect.objectContaining({
          modelTurns: 1,
          toolCalls: 1,
          context: expect.objectContaining({
            continuedFromResponseId: 'resp-1',
            promptRecorded: true,
          }),
        }),
      }),
      input: expect.objectContaining({
        modelId: 'gemini-4-neon',
        agentMode: true,
        presetSelections: { reasoning: 'medium' },
        timeZone: 'America/New_York',
      }),
    }))
  })

  it('rejects completed responses and non-agent responses', async () => {
    mocks.selects = [[{ response: { ...failedAgentResponse, status: 'completed' } }]]
    await expect(handlers.get('POST /api/messages/:id/continue')!({
      params: { id: 'resp-1' }, headers: {}, body: {},
    } as unknown as FastifyRequest, { code: vi.fn() } as unknown as FastifyReply)).rejects.toMatchObject({ code: 'response_not_continuable' })

    mocks.selects = [[{ response: { ...failedAgentResponse, agentMode: false } }]]
    await expect(handlers.get('POST /api/messages/:id/continue')!({
      params: { id: 'resp-1' }, headers: {}, body: {},
    } as unknown as FastifyRequest, { code: vi.fn() } as unknown as FastifyReply)).rejects.toMatchObject({ code: 'response_not_continuable' })
  })

  it('rejects when there is no saved agent progress to continue', async () => {
    mocks.selects = [
      [{ response: failedAgentResponse }],
      [{ ...savedAgentRun, context: { messages: [{ role: 'user', content: 'hi', timestamp: 1 }], displayStart: 0, archivedMessages: [], promptRecorded: true } }],
    ]
    await expect(handlers.get('POST /api/messages/:id/continue')!({
      params: { id: 'resp-1' }, headers: {}, body: {},
    } as unknown as FastifyRequest, { code: vi.fn() } as unknown as FastifyReply)).rejects.toMatchObject({ code: 'response_not_continuable' })
  })

  it('requires a computer session when continuing a full-access computer response', async () => {
    mocks.selects = [[{ response: { ...failedAgentResponse, computer: { sessionId: 's1', access: 'full' } } }]]
    await expect(handlers.get('POST /api/messages/:id/continue')!({
      params: { id: 'resp-1' }, headers: {}, body: {},
    } as unknown as FastifyRequest, { code: vi.fn() } as unknown as FastifyReply)).rejects.toMatchObject({ code: 'computer_session_required' })
  })
})
