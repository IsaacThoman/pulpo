import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Readable } from 'node:stream'
import Fastify, { type FastifyReply } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelQuickAnswer, groundedQuickAnswerInput, invalidateQuickAnswerCapability, materializeQuickAnswer, quickAnswerCapability, quickAnswerText, resolveSearchSynthesisModel, setQuickAnswerCacheEnabledForTests, startQuickAnswer, streamGroundedQuickAnswer, streamQuickAnswer } from './quick-answer.js'
import { searchQuickAnswerScope } from './quick-answer-policy.js'

const mocks = vi.hoisted(() => ({
  workspace: true,
  insertResponses: vi.fn(),
  publishState: vi.fn(),
  upstream: vi.fn(),
  reserve: vi.fn(),
  settle: vi.fn(),
  release: vi.fn(),
  settings: [] as Array<{ key: string; value: unknown }>,
  preferences: {} as Record<string, unknown>,
  models: [] as Array<{ id: string; name: string; agentEnabled: boolean }>,
  response: vi.fn(),
  where: vi.fn(),
  insertChat: vi.fn(),
  deleteChat: vi.fn(),
  createResponse: vi.fn(),
  resolveGeneration: vi.fn(),
  cancel: vi.fn(),
}))

vi.mock('../config.js', () => ({ getConfig: () => ({
  WORKSPACE_CONTROLLER_URL: mocks.workspace ? 'http://workspace.example.org' : undefined,
  WORKSPACE_CONTROLLER_TOKEN: mocks.workspace ? 'synthetic-workspace-token' : undefined,
}) }))
vi.mock('../accounting/service.js', () => ({
  getActivePricing: async () => ({ inputPriceMicros: 1_000_000, cachedInputPriceMicros: 0, cacheWritePriceMicros: 0, outputPriceMicros: 1_000_000, perRequestPriceMicros: 0 }),
  reserveMeteredBudget: mocks.reserve,
  settleMeteredBudget: mocks.settle,
  releaseMeteredBudget: mocks.release,
}))
vi.mock('../upstream/client.js', () => ({
  createUpstreamTextClient: () => ({ format: 'openai_responses', responses: { create: mocks.upstream } }),
}))
vi.mock('../jobs.js', () => ({ maintenanceQueue: {} }))
vi.mock('../responses/events.js', () => ({ requestCancellation: mocks.cancel, publishStateChange: mocks.publishState }))
vi.mock('../responses/service.js', () => ({ createResponse: mocks.createResponse, resolveResponseGeneration: mocks.resolveGeneration }))
vi.mock('../catalog/user-models.js', () => ({ userModelEligibility: () => ({ condition: undefined }) }))
vi.mock('../database/client.js', async () => {
  const { getTableName } = await import('drizzle-orm')
  const { PgDialect } = await import('drizzle-orm/pg-core')
  const dialect = new PgDialect()
  const insert = (table: Parameters<typeof getTableName>[0]) => ({ values: getTableName(table) === 'responses' ? mocks.insertResponses : mocks.insertChat })
  return { db: {
    select: (fields: Record<string, unknown>) => ({ from: (table: Parameters<typeof getTableName>[0]) => {
      const name = getTableName(table)
      const query = {
        leftJoin: () => query,
        innerJoin: () => query,
        orderBy: () => query,
        where: (filter?: Parameters<typeof dialect.sqlToQuery>[0]) => {
          const sql = filter ? dialect.sqlToQuery(filter) : { sql: '', params: [] }
          mocks.where(name, sql)
          if (name === 'models' && fields.model) return {
            orderBy: async () => mocks.models.map(model => ({
              model: { ...model, upstreamModelId: model.id, maxOutputTokens: 2000 },
              provider: { id: 'provider' },
            })),
          }
          if (name === 'application_settings') return Promise.resolve(mocks.settings)
          const filtered = {
            orderBy: () => filtered,
            limit: async () => {
              if (name === 'responses') return mocks.response()
              if (name === 'user_preferences') return [{ values: mocks.preferences }]
              const selectedId = sql.params.find(value => typeof value === 'string')
              return mocks.models.filter(row => !selectedId || row.id === selectedId).slice(0, 1)
            },
          }
          return filtered
        },
        limit: async () => mocks.models.slice(0, 1),
      }
      return query
    } }),
    insert,
    transaction: async (operation: (tx: { insert: typeof insert; update: () => unknown }) => unknown) => operation({
      insert, update: () => ({ set: () => ({ where: () => ({ returning: async () => [{ revision: 4 }] }) }) }),
    }),
    delete: () => ({ where: mocks.deleteChat }),
  } }
})

const userId = '00000000-0000-4000-8000-000000000001'
const requestId = '00000000-0000-4000-8000-000000000002'
const responseId = '00000000-0000-4000-8000-000000000003'
const chatId = '00000000-0000-4000-8000-000000000004'
const input = { query: 'What lives in tide pools?', requestId }
const assistant = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.workspace = true
  mocks.preferences = {}
  mocks.settings = [{ key: 'agent', value: { enabled: true } }, { key: 'auth', value: { newAccountModelDefaults: { defaultModelId: 'inherited' } } }]
  mocks.models = [{ id: 'first', name: 'First model', agentEnabled: true }, { id: 'inherited', name: 'Inherited model', agentEnabled: true }]
  mocks.publishState.mockResolvedValue(undefined)
  mocks.upstream.mockReset()
  mocks.reserve.mockReset().mockResolvedValue('reservation')
  mocks.response.mockReset().mockResolvedValue([])
  mocks.cancel.mockReset().mockResolvedValue(undefined)
  mocks.createResponse.mockReset().mockImplementation(async ({ chatId }) => ({ id: responseId, chatId }))
  mocks.resolveGeneration.mockReset().mockImplementation(async id => ({ effectiveModelId: id }))
})

afterEach(() => {
  setQuickAnswerCacheEnabledForTests(null)
  vi.useRealTimers()
})

describe('Pulpo Agent Quick Answer', () => {
  it('resolves inherited defaults and admits an isolated, metered, idempotent agent response', async () => {
    expect(await quickAnswerCapability(userId)).toEqual({ modelName: 'Inherited model', fastModelName: 'Inherited model', mode: 'grounded' })
    const [first, repeated] = await Promise.all([startQuickAnswer(userId, input), startQuickAnswer(userId, input)])
    expect(first).toEqual({ responseId, chatId: mocks.insertChat.mock.calls[0]?.[0].id, modelName: 'Inherited model' })
    expect(repeated).toEqual(first)
    expect(mocks.insertChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      userId, modelId: 'inherited', temporary: true, expiresAt: expect.any(Date), fileScopeIds: [], fileScopeAccess: {}, filesBrowseAllowed: false,
    }))
    expect(mocks.createResponse).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ownerUserId: userId, parentResponseId: null, publiclyStored: false,
      idempotencyScope: searchQuickAnswerScope, idempotencyKey: requestId,
      idempotencyFingerprint: createHash('sha256').update(input.query).digest('hex'),
      client: { platform: 'web', version: null, features: [] },
      input: { input: input.query, modelId: 'inherited', presetSelections: {}, attachmentIds: [], agentMode: true, executionMode: 'stream', maxOutputTokens: 1200 },
    }))
  })

  it('rejects explicit unavailable and non-agent defaults without switching models or creating a chat', async () => {
    mocks.preferences = { defaultModelId: 'missing' }
    await expect(startQuickAnswer(userId, input)).rejects.toMatchObject({ code: 'quick_answer_default_model_unavailable' })
    mocks.preferences = { defaultModelId: 'inherited' }
    mocks.models[1]!.agentEnabled = false
    expect(await quickAnswerCapability(userId)).toMatchObject({ mode: 'grounded' })
    await expect(startQuickAnswer(userId, input)).rejects.toMatchObject({ code: 'quick_answer_model_not_agent_capable' })
    expect(mocks.insertChat).not.toHaveBeenCalled()
    expect(mocks.createResponse).not.toHaveBeenCalled()
  })

  it('recovers an existing matching request and rejects reuse with a different query', async () => {
    mocks.response.mockResolvedValue([{ id: responseId, chatId, modelName: 'Previous model', fingerprint: createHash('sha256').update(input.query).digest('hex') }])
    await expect(startQuickAnswer(userId, input)).resolves.toEqual({ responseId, chatId, modelName: 'Previous model' })
    await expect(startQuickAnswer(userId, { ...input, query: 'Different question' })).rejects.toMatchObject({ code: 'idempotency_conflict' })
    expect(mocks.createResponse).not.toHaveBeenCalled()
  })

  it('signals cancellation only for active owned Search agent responses in accessible chats', async () => {
    await expect(cancelQuickAnswer(userId, responseId)).rejects.toMatchObject({ statusCode: 404 })
    expect(mocks.cancel).not.toHaveBeenCalled()
    mocks.response.mockResolvedValueOnce([{ id: responseId, status: 'completed' }]).mockResolvedValueOnce([{ id: responseId, status: 'queued' }])
    await cancelQuickAnswer(userId, responseId)
    await cancelQuickAnswer(userId, responseId)
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(responseId)
    const query = mocks.where.mock.lastCall?.[1]
    expect(query?.sql).toContain('"chats"."user_id"')
    expect(query?.sql).toContain('"chats"."expires_at"')
    expect(query?.sql).toContain('"responses"."agent_mode"')
    expect(query?.params).toEqual(expect.arrayContaining([responseId, userId, searchQuickAnswerScope]))
    mocks.response.mockResolvedValueOnce([{ id: responseId, status: 'in_progress' }])
    mocks.cancel.mockRejectedValueOnce(new Error('private Redis detail'))
    await expect(cancelQuickAnswer(userId, responseId)).rejects.toMatchObject({ statusCode: 503, code: 'quick_answer_cancel_unavailable' })
  })

  it('streams assistant-only deltas and recovers the terminal suffix without forwarding worker internals', async () => {
    const app = Fastify()
    const otherOutput = [
      { type: 'reasoning', summary: [{ text: 'private reasoning' }] },
      { type: 'pulpo_tool', arguments: { query: 'private input' }, output: 'private tool result' },
      { type: 'message', role: 'user', content: [{ type: 'output_text', text: 'private input' }] },
    ]
    mocks.response.mockResolvedValueOnce([{ id: responseId, status: 'in_progress', output: [...otherOutput, assistant('Tide pools')] }])
      .mockResolvedValueOnce([{ id: responseId, status: 'completed', output: [...otherOutput, assistant('Tide pools shelter crabs.')] }])
    app.get('/events', (_, reply) => streamQuickAnswer(reply, userId, responseId))
    try {
      const result = await app.inject('/events')
      expect(result.headers['content-type']).toContain('text/event-stream')
      expect(result.body).toBe(': connected\n\ndata: {"type":"text","text":"Tide pools"}\n\ndata: {"type":"text","text":" shelter crabs."}\n\ndata: {"type":"done"}\n\n')
    } finally { await app.close() }
  })

  it('keeps output bounded and denies missing or unrelated response streams', async () => {
    expect(quickAnswerText([assistant('A'.repeat(24_500))])).toBe('A'.repeat(24_000))
    await expect(streamQuickAnswer({} as FastifyReply, userId, responseId)).rejects.toMatchObject({ statusCode: 404 })
  })

  it.each([
    ['insufficient_balance', 'Add Pulpo credits to use Quick Answer.', true],
    ['daily_spend_limit_reached', 'You reached your Pulpo daily spending limit.', true],
    ['upstream_error', 'Pulpo couldn’t complete this Quick Answer.', undefined],
  ])('maps the terminal %s error without exposing worker messages', async (code, message, billing) => {
    mocks.response.mockResolvedValueOnce([{ id: responseId, status: 'failed', error: { code, message: 'Private worker details' } }])
    const app = Fastify()
    app.get('/events', (_, reply) => streamQuickAnswer(reply, userId, responseId))
    try {
      const result = await app.inject('/events')
      expect(result.body).toBe(`: connected\n\ndata: ${JSON.stringify({ type: 'error', message, billing, code: billing ? code : undefined })}\n\n`)
    } finally { await app.close() }
  })
})

const grounded = { query: input.query, sources: [{ title: 'Tide pools', url: 'https://ocean.example.org/pools', snippet: 'Tide pools contain sea stars.' }] }

async function readGroundedFrames(body: typeof grounded & { mode?: 'fast' | 'thorough' }) {
  const app = Fastify()
  app.get('/', (_request, reply) => streamGroundedQuickAnswer(reply, userId, body))
  try {
    const result = await app.inject('/')
    expect(result.headers['content-type']).toContain('text/event-stream')
    return result.body.trim().split('\n\n').map(line => JSON.parse(line.slice(6)))
  } finally {
    await app.close()
  }
}

describe('SERP-grounded Quick Answer', () => {
  it('chooses the fast model without an agent, strips invalid split citations, and settles usage without persisting a chat', async () => {
    mocks.workspace = false
    mocks.settings[0]!.value = { enabled: false }
    mocks.models.push({ id: 'gemini-flash', name: 'Flash', agentEnabled: false })
    mocks.upstream.mockImplementation(async function* () {
      yield { type: 'response.output_text.delta', delta: 'Sea stars [1' }
      yield { type: 'response.output_text.delta', delta: ']. [9' }
      yield { type: 'response.output_text.delta', delta: '9]' }
      yield { type: 'response.completed', response: { usage: { input_tokens: 40, output_tokens: 10 } } }
    })
    expect(await quickAnswerCapability(userId)).toEqual({ modelName: 'Inherited model', fastModelName: 'Flash', mode: 'grounded' })
    expect(await readGroundedFrames(grounded)).toEqual([
      { type: 'meta', modelName: 'Flash', mode: 'fast', sources: grounded.sources },
      { type: 'text', text: 'Sea stars ' }, { type: 'text', text: '[1]. ' },
      { type: 'citations', citedIndices: [1] }, { type: 'done' },
    ])
    expect(mocks.upstream).toHaveBeenCalledWith(expect.objectContaining({
      model: 'gemini-flash', stream: true, max_output_tokens: 1200, store: false,
      instructions: expect.stringContaining('untrusted data'), input: expect.stringContaining('"marker":"[1]"'),
    }), { signal: expect.any(AbortSignal) })
    expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'reservation', costMicros: 50 }))
    expect(mocks.insertChat).not.toHaveBeenCalled()
    expect(mocks.insertResponses).not.toHaveBeenCalled()
  })

  it('prefers an eligible configured fast model and ignores unavailable overrides', async () => {
    const previous = process.env.SEARCH_QUICK_ANSWER_MODEL
    try {
      mocks.models.push({ id: 'gemini-flash', name: 'Flash', agentEnabled: false })
      process.env.SEARCH_QUICK_ANSWER_MODEL = 'first'
      expect(await quickAnswerCapability(userId)).toMatchObject({ fastModelName: 'First model' })
      process.env.SEARCH_QUICK_ANSWER_MODEL = 'missing'
      expect(await quickAnswerCapability(userId)).toMatchObject({ fastModelName: 'Flash' })
    } finally {
      if (previous === undefined) delete process.env.SEARCH_QUICK_ANSWER_MODEL
      else process.env.SEARCH_QUICK_ANSWER_MODEL = previous
    }
  })

  it('uses the default model in thorough mode and reports billing errors before invoking the provider', async () => {
    const { AppError } = await import('../lib/errors.js')
    mocks.models.push({ id: 'gpt-mini', name: 'Mini', agentEnabled: false })
    mocks.reserve.mockRejectedValue(new AppError(402, 'insufficient_balance', 'Insufficient balance'))
    expect(await readGroundedFrames({ ...grounded, mode: 'thorough' })).toEqual([
      { type: 'meta', modelName: 'Inherited model', mode: 'thorough', sources: grounded.sources },
      { type: 'error', billing: true, code: 'insufficient_balance', message: 'Add Pulpo credits to use Quick Answer.' },
    ])
    expect(mocks.upstream).not.toHaveBeenCalled()
  })

  it('aborts a blocked upstream iterator when the client disconnects and releases its hold', async () => {
    let started!: () => void
    const providerStarted = new Promise<void>(resolve => { started = resolve })
    mocks.upstream.mockImplementation(async function* (_body, { signal }: { signal: AbortSignal }) {
      yield await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        started()
      })
    })
    const raw = Object.assign(new EventEmitter(), { destroyed: false })
    let stream!: Readable
    const reply = { raw, header: () => reply, send: (body: Readable) => { stream = body } } as unknown as FastifyReply
    await streamGroundedQuickAnswer(reply, userId, grounded)
    const drain = async () => { for await (const chunk of stream) expect(String(chunk)).not.toContain('"type":"error"') }
    const drained = drain()
    await providerStarted
    raw.emit('close')
    await drained
    const { signal } = mocks.upstream.mock.calls[0]![1]
    expect(signal.aborted).toBe(true)
    expect(mocks.release).toHaveBeenCalledWith('reservation')
    expect(raw.listenerCount('close')).toBe(0)
  })

  it.each(['https://localhost/', 'http://127.1/', 'http://[::ffff:10.0.0.1]/', 'http://host.internal/', 'https://user@ocean.example.org/', 'ftp://ocean.example.org/'])('rejects an unsafe citation %s', url => {
    expect(groundedQuickAnswerInput.safeParse({ ...grounded, sources: [{ ...grounded.sources[0], url }] }).success).toBe(false)
  })

  it('saves the current answer and follow-up history as one private, active branch', async () => {
    const saved = await materializeQuickAnswer(userId, { ...grounded, answer: 'Sea stars [1] [99].', history: [
      { role: 'user', content: 'What is a tide pool?' }, { role: 'assistant', content: 'A pool left by a receding tide.' },
    ] })
    const [first, leaf] = mocks.insertResponses.mock.calls[0]![0]
    expect(mocks.publishState).toHaveBeenCalledWith({ userId, chatId: saved.chatId, revision: 4, scopes: ['chats'] })
    expect(mocks.insertChat).toHaveBeenCalledWith(expect.objectContaining({
      id: saved.chatId, userId, temporary: false, activeBranchLeafId: leaf.id, activeResponseId: leaf.id,
    }))
    expect(first).toMatchObject({ parentResponseId: null, status: 'completed', publiclyStored: false })
    expect(quickAnswerText(first.output)).toBe('A pool left by a receding tide.')
    expect(leaf).toMatchObject({ chatId: saved.chatId, previousResponseId: first.id, parentResponseId: first.id,
      input: [{ role: 'user', content: [{ type: 'input_text', text: grounded.query }] }] })
    expect(quickAnswerText(leaf.output)).toContain('[Tide pools](<https://ocean.example.org/pools>)')
    expect(quickAnswerText(leaf.output)).not.toContain('[99]')
  })

  it('caches quickAnswerCapability for 60s with concurrent coalescing, invalidation, and synthesis model caching', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    setQuickAnswerCacheEnabledForTests(true)

    // Concurrent calls coalesce into a single DB/resolution pass
    const [first, second] = await Promise.all([quickAnswerCapability(userId), quickAnswerCapability(userId)])
    expect(first).toEqual({ modelName: 'Inherited model', fastModelName: 'Inherited model', mode: 'grounded' })
    expect(second).toEqual(first)
    const callsAfterFirst = mocks.resolveGeneration.mock.calls.length
    expect(callsAfterFirst).toBe(1)

    // Subsequent call within 60s TTL serves from cache without hitting DB or resolveResponseGeneration
    expect(await quickAnswerCapability(userId)).toEqual(first)
    expect(mocks.resolveGeneration).toHaveBeenCalledTimes(callsAfterFirst)

    // resolveSearchSynthesisModel also uses the 30s synthesis model cache populated above
    const synthesis = await resolveSearchSynthesisModel(userId, 'fast')
    expect(synthesis.model.name).toBe('Inherited model')
    expect(mocks.resolveGeneration).toHaveBeenCalledTimes(callsAfterFirst)

    // Mutating underlying models isn't seen until invalidation or TTL expiry
    mocks.models.push({ id: 'gemini-flash', name: 'Flash', agentEnabled: false })
    expect(await quickAnswerCapability(userId)).toEqual(first)
    expect(mocks.resolveGeneration).toHaveBeenCalledTimes(callsAfterFirst)

    // Explicit invalidation clears both capability and synthesis caches
    invalidateQuickAnswerCapability(userId)
    const refreshed = await quickAnswerCapability(userId)
    expect(refreshed).toEqual({ modelName: 'Inherited model', fastModelName: 'Flash', mode: 'grounded' })
    expect(mocks.resolveGeneration.mock.calls.length).toBeGreaterThan(callsAfterFirst)

    const callsAfterRefresh = mocks.resolveGeneration.mock.calls.length
    // Advancing past 60s TTL forces a fresh lookup
    vi.advanceTimersByTime(60_001)
    mocks.models = [{ id: 'only-model', name: 'Only model', agentEnabled: false }]
    expect(await quickAnswerCapability(userId)).toEqual({ modelName: 'Only model', fastModelName: 'Only model', mode: 'grounded' })
    expect(mocks.resolveGeneration.mock.calls.length).toBeGreaterThan(callsAfterRefresh)
  })
})
