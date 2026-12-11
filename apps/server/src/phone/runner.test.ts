import type { AgentMessage, AgentTool } from '@earendil-works/pi-agent-core'
import type { ResponseEvent } from '@pulpo/contracts'
import { phoneSelectionSchema } from '@pulpo/contracts'
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import Fastify from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type TestAgentState = { systemPrompt: string; tools: AgentTool[]; messages: AgentMessage[] }

const fake = await vi.hoisted(async () => (await import('../computer/test-redis.js')).createFakeRedis())
const state = vi.hoisted(() => ({
  response: {} as Record<string, unknown>,
  agentSettings: {} as Record<string, unknown>,
  temporary: false,
  historyEnabled: true,
  modelAgentEnabled: true,
  actor: 'owner',
  adminChatAccess: false,
  existingRun: undefined as { id: string; context: Record<string, unknown> } | undefined,
  tools: [] as AgentTool[],
  systemPrompt: '',
  prompt: vi.fn<(message: AgentMessage) => Promise<void>>(),
  event: vi.fn<(event: ResponseEvent) => Promise<void>>(),
  snapshot: vi.fn(),
  constructWorkspace: vi.fn(),
  ensureLease: vi.fn(),
  workspaceTools: vi.fn(() => [{ name: 'bash' }]),
  imageTools: vi.fn(() => [{ name: 'generate_image' }]),
  reserveWorkspace: vi.fn(),
  settleBudget: vi.fn(),
}))

vi.mock('../database/client.js', () => {
  const dialect = new PgDialect()
  return { db: {
    select: (projection?: Record<string, unknown>) => ({
      from: (table: Parameters<typeof getTableName>[0]) => {
        const name = getTableName(table)
        let params: unknown[] = []
        const rows = () => {
          const response = { ...state.response }
          if (name === 'responses' && projection?.model) return [{
            response,
            model: {
              id: 'model', agentEnabled: state.modelAgentEnabled, contextWindow: 128_000, maxOutputTokens: 4096,
              minimumOutputReservationTokens: 1, systemPrompt: '', agentInstructions: '', allowedParameters: [], defaultParameters: {},
            },
            provider: { id: 'openai', encryptedApiKey: 'test', baseUrl: 'https://api.openai.com' },
          }]
          if (name === 'responses' && projection?.response) return params.includes('owner') ? [{ response }] : []
          if (name === 'responses') return [response]
          if (name === 'application_settings') return params.includes('agent') ? [{ value: state.agentSettings }] : []
          if (name === 'request_logs') return [{ id: 'log', createdAt: new Date() }]
          if (name === 'chats') return [{ temporary: state.temporary, fileScopeIds: [], scopeIds: [] }]
          if (name === 'agent_runs' && state.existingRun) return [state.existingRun]
          return []
        }
        const query = {
          innerJoin: () => query,
          leftJoin: () => query,
          where: (condition: SQL) => { params = dialect.sqlToQuery(condition).params; return query },
          orderBy: () => query,
          limit: async () => rows(),
          then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(rows()).then(resolve),
        }
        return query
      },
    }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: vi.fn() }) }),
    update: (table: Parameters<typeof getTableName>[0]) => ({
      set: (value: Record<string, unknown>) => ({ where: async () => {
        if (getTableName(table) === 'responses') Object.assign(state.response, value)
      } }),
    }),
    transaction: async <T>(run: () => Promise<T>) => run(),
  } }
})
vi.mock('@earendil-works/pi-agent-core', () => ({
  Agent: class {
    state: TestAgentState
    constructor({ initialState }: { initialState: TestAgentState }) {
      this.state = initialState
      state.tools = initialState.tools
      state.systemPrompt = initialState.systemPrompt
    }
    subscribe() {}
    abort() {}
    async prompt(message: AgentMessage) {
      this.state.messages.push(message)
      await state.prompt(message)
      this.state.messages.push({
        role: 'assistant', content: [{ type: 'text', text: 'Done' }], stopReason: 'stop',
        api: 'openai-responses', provider: 'openai', model: 'test', timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      })
    }
  },
}))
vi.mock('../auth/service.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../auth/service.js')>(),
  requireUser: () => ({ id: state.actor }),
}))
vi.mock('../redis.js', () => ({ redis: fake.redis, createRedis: fake.createRedis }))
vi.mock('../jobs.js', () => ({ generationQueue: {}, maintenanceQueue: {} }))
vi.mock('../lib/crypto.js', () => ({ decryptSecret: () => 'test' }))
vi.mock('../upstream/pi-model.js', () => ({ piModelForProvider: () => ({ api: 'openai-responses' }) }))
vi.mock('../responses/post-tasks.js', () => ({ runPostResponseTasks: async () => ({ costMicros: 0 }) }))
vi.mock('../responses/image-ocr.js', () => ({ createModelImageInterceptor: vi.fn() }))
vi.mock('../responses/storage.js', () => ({ persistResponseItems: vi.fn() }))
vi.mock('../responses/events.js', () => ({
  publishSnapshot: state.snapshot, isCancellationRequested: async () => false, createResponseEventPublisher: () => state.event,
}))
vi.mock('../accounting/service.js', () => ({
  getActivePricing: async () => ({ id: 'price' }), resizeBudgetReservation: vi.fn(), releaseBudget: vi.fn(),
  extendBudgetReservationFixedCost: state.reserveWorkspace, settleBudget: state.settleBudget,
}))
vi.mock('../admin/usage-events.js', () => ({ publishAdminUsage: vi.fn() }))
vi.mock('../episodic-memory/settings.js', () => ({ readEpisodicMemorySettings: async () => ({ enabled: state.historyEnabled }) }))
vi.mock('../responses/memory-context.js', async (original) => ({
  ...await original<typeof import('../responses/memory-context.js')>(),
  loadGenerationMemory: async () => ({ enabled: !state.temporary, memoryContext: '', recallContext: '' }),
}))
vi.mock('../image-generation/tool.js', () => ({ createImageGenerationTools: state.imageTools }))
vi.mock('../image-generation/service.js', () => ({ selectedImageModel: vi.fn(), recoverSavedImageGenerations: vi.fn() }))
vi.mock('../agent/controller.js', () => ({
  WorkspaceManager: class {
    kind = 'cloud'
    paths = { attachment: vi.fn() }
    ensureLease = state.ensureLease
    constructor() { state.constructWorkspace() }
  },
}))
vi.mock('../agent/tools.js', () => ({ createWorkspaceTools: state.workspaceTools }))
vi.mock('../agent/web-tools.js', () => ({ createWebProviderClients: vi.fn(), createWebTools: () => [{ name: 'web_search' }] }))
vi.mock('./tunnel.js', async (original) => ({
  ...await original<typeof import('./tunnel.js')>(),
  phoneCall: vi.fn(async () => ({ text: 'Deleted the event.' })),
}))

import { processAgentGeneration } from '../agent/runner.js'
import { phoneConfirmationRequest } from './confirmation.js'
import { registerPhoneRoutes } from './routes.js'
import { phoneCall } from './tunnel.js'

const phone = phoneSelectionSchema.parse({
  sessionId: '00000000-0000-4000-8000-000000000001', platform: 'android', capabilities: ['calendar'], voiceReply: true,
})

beforeEach(() => {
  vi.clearAllMocks()
  fake.strings.clear()
  state.prompt.mockReset()
  state.event.mockReset()
  state.agentSettings = { enabled: false, phoneToolsAccess: true, billWorkspaces: true, workspacePricePerMinuteMicros: 1000 }
  state.temporary = false
  state.historyEnabled = true
  state.modelAgentEnabled = true
  state.actor = 'owner'
  state.adminChatAccess = false
  state.existingRun = undefined
  state.response = {
    id: 'response', chatId: 'chat', userId: 'owner', modelId: 'model', origin: 'web', clientFeatures: ['phone-tools'],
    agentMode: false, phone, status: 'queued', input: [{ role: 'user', content: 'Delete standup' }],
    output: [], lastSequence: 0, updatedAt: new Date(), parameters: {},
    usage: { inputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 },
  }
})

describe('phone tool runs', () => {
  it('runs without a workspace and carries an owner-approved confirmation through to terminal output', async () => {
    const app = Fastify()
    app.addHook('onRequest', async (request) => {
      request.adminChatAccess = state.adminChatAccess ? { actorUser: { id: 'admin' } } as typeof request.adminChatAccess : null
    })
    app.setErrorHandler((error, _request, reply) => reply.code((error as { statusCode?: number }).statusCode ?? 500).send(error))
    await registerPhoneRoutes(app)
    const answer = (itemId: string) => app.inject({
      method: 'POST', url: '/api/responses/response/phone-confirmations', payload: { itemId, decision: 'allow' },
    })
    const abort = new AbortController()
    state.prompt.mockImplementationOnce(async (message) => {
      expect(message).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'Delete standup' }] })
      const deletion = state.tools.find(({ name }) => name === 'calendar_delete_event')!
      await deletion.execute('tool-id', { eventId: '5', title: 'Standup' }, abort.signal)
    })

    const run = processAgentGeneration('response', false)
    const guard = run.catch(() => undefined)
    try {
      await vi.waitFor(() => expect(state.response.output).toEqual([
        expect.objectContaining({ type: 'pulpo_phone_confirmation', status: 'awaiting_decision' }),
      ]))
      const { id } = (state.response.output as Array<{ id: string }>)[0]!
      state.actor = 'other-user'
      expect((await answer(id)).statusCode).toBe(404)
      state.actor = 'owner'
      state.adminChatAccess = true
      expect((await answer(id)).statusCode).toBe(403)
      state.adminChatAccess = false
      expect((await answer('wrong-item')).statusCode).toBe(409)
      expect(phoneCall).not.toHaveBeenCalled()
      expect((await answer(id)).statusCode).toBe(200)
      await run
      expect(phoneCall).toHaveBeenCalledWith(
        { userId: 'owner', sessionId: phone.sessionId }, 'calendar_delete_event', { eventId: '5', title: 'Standup' },
        expect.objectContaining({ confirmationId: id }),
      )
      expect(state.response).toMatchObject({
        status: 'completed', output: expect.arrayContaining([expect.objectContaining({ id, status: 'allowed' })]),
      })
      expect((await answer(id)).statusCode).toBe(409)
      expect(state.tools.map(({ name }) => name)).toEqual(expect.arrayContaining(['web_search', 'update_memory', 'calendar_delete_event']))
      expect(state.systemPrompt).toContain('read aloud')
      expect(state.systemPrompt).not.toContain('/workspace')
      expect(state.constructWorkspace).not.toHaveBeenCalled()
      expect(state.ensureLease).not.toHaveBeenCalled()
      expect(state.workspaceTools).not.toHaveBeenCalled()
      expect(state.imageTools).not.toHaveBeenCalled()
      expect(state.reserveWorkspace).not.toHaveBeenCalled()
      expect(state.settleBudget).toHaveBeenCalledWith(expect.objectContaining({ workspace: undefined, additionalCostMicros: 0 }))
    } finally {
      abort.abort()
      await guard
      await app.close()
    }
  })

  it('composes the phone tools with a regular Agent workspace', async () => {
    state.response.agentMode = true
    state.agentSettings.enabled = true
    await processAgentGeneration('response', false)
    expect(state.constructWorkspace).toHaveBeenCalledOnce()
    expect(state.tools.map(({ name }) => name)).toEqual(expect.arrayContaining(['bash', 'generate_image', 'calendar_delete_event']))
    expect(state.systemPrompt).toContain('/workspace')
    expect(state.systemPrompt).toContain('results come directly from that phone')
    expect(state.systemPrompt).toContain('first interpret any attachment')
    expect(state.systemPrompt).toContain('search_chats')
    expect(state.systemPrompt).toContain('read_chat')
  })

  it.each(['temporary', 'disabled'])('omits lookup tools and persisted history guidance for %s chats', async (policy) => {
    state.temporary = policy === 'temporary'
    state.historyEnabled = policy !== 'disabled'
    state.existingRun = { id: 'run', context: { messages: [], systemPrompt: 'Old secret from read_chat' } }
    await processAgentGeneration('response', false)
    expect(state.systemPrompt).not.toMatch(/search_chats|read_chat|Old secret/)
    expect(state.tools.map(tool => tool.name)).not.toContain('search_chats')
    expect(state.tools.map(tool => tool.name)).not.toContain('read_chat')
  })

  it('expires a pending confirmation from an interrupted run', async () => {
    const pending = phoneConfirmationRequest({
      responseId: 'response', ordinal: 1, tool: 'calendar_delete_event', title: 'Delete standup', summary: 'Allow deletion?',
    })
    state.existingRun = { id: 'run', context: { messages: [] } }
    state.response.output = [pending]
    await processAgentGeneration('response', false)
    expect(state.event).toHaveBeenCalledWith(expect.objectContaining({
      type: 'pulpo.agent.phone_confirmation', payload: expect.objectContaining({ id: pending.id, status: 'expired' }),
    }))
    expect(state.response.output).toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.id, status: 'expired' })]))
    expect(phoneCall).not.toHaveBeenCalled()
  })

  it.each(['phoneToolsAccess', 'model.agentEnabled'])('checks %s again before a queued reply can run', async (setting) => {
    if (setting === 'phoneToolsAccess') state.agentSettings.phoneToolsAccess = false
    else state.modelAgentEnabled = false
    await expect(processAgentGeneration('response', false)).rejects.toThrow('Phone tools are no longer available')
    expect(state.constructWorkspace).not.toHaveBeenCalled()
    expect(state.prompt).not.toHaveBeenCalled()
  })
})
