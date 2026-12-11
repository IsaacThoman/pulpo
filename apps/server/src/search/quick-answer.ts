import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { and, asc, eq, isNull, ne, sql, type SQL } from 'drizzle-orm'
import type { FastifyReply } from 'fastify'
import type { z } from 'zod'
import { calculateCostMicros, calculateReservationMicros, estimateInputTokens } from '../accounting/pricing.js'
import { getActivePricing, releaseMeteredBudget, reserveMeteredBudget, settleMeteredBudget } from '../accounting/service.js'
import { DAILY_SPEND_LIMIT_CODE } from '../billing/usage-tiers.js'
import { userModelEligibility } from '../catalog/user-models.js'
import { accessibleChatCondition, temporaryChatExpiresAt } from '../chats/temporary.js'
import { CODEX_PROVIDER_ID } from '../codex/constants.js'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import { applicationSettings, chats, labs, modelPricingVersions, models, providerConnections, responses, userPreferences, users } from '../database/schema.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { publishStateChange, requestCancellation } from '../responses/events.js'
import { modelCallUsage, providerReportedCostMicros } from '../responses/model-calls.js'
import { responseSearchVectorSql } from '../responses/search-vector.js'
import { createResponse, resolveResponseGeneration } from '../responses/service.js'
import { parseAgentSettings, parseAuthSettings } from '../settings/application-settings.js'
import { preferencesWithModelDefaults } from '../settings/model-preferences.js'
import { withNewAccountModelDefaults } from '../settings/new-account-defaults.js'
import { createUpstreamTextClient } from '../upstream/client.js'
import { groundedQuickAnswerInput, groundedQuickAnswerInstructions, materializeQuickAnswerInput, searchQuickAnswerScope, type quickAnswerInput } from './quick-answer-policy.js'

export { groundedQuickAnswerInput, materializeQuickAnswerInput } from './quick-answer-policy.js'

const pollIntervalMs = 750
const heartbeatMs = 12_000
const streamLifetimeMs = 3 * 60_000
const maximumAnswerLength = 24_000
const CAPABILITY_CACHE_TTL_MS = 60_000
const SYNTHESIS_MODELS_CACHE_TTL_MS = 30_000
const QUICK_ANSWER_CACHE_MAX_ENTRIES = 2_000
const inFlight = new Map<string, { fingerprint: string; result: Promise<QuickAnswerStart> }>()

type QuickAnswerInput = z.infer<typeof quickAnswerInput>
type QuickAnswerStart = { responseId: string; chatId: string; modelName: string }
type QuickAnswerCapabilityResult =
  | { modelName: string; fastModelName: string; mode: 'grounded' }
  | { modelName: string; mode: 'agent' }
  | undefined

interface TimedCacheEntry<T> {
  value: Promise<T>
  expiresAt: number
}

const capabilityCache = new Map<string, TimedCacheEntry<QuickAnswerCapabilityResult>>()
const synthesisModelsCache = new Map<string, TimedCacheEntry<SynthesisModelsResult>>()
let quickAnswerCacheEnabledOverride: boolean | null = null

function isQuickAnswerCacheEnabled(): boolean {
  if (quickAnswerCacheEnabledOverride !== null) return quickAnswerCacheEnabledOverride
  return process.env.NODE_ENV !== 'test'
}

/** @internal Test helper to enable or disable the quick-answer capability and synthesis-model caches. */
export function setQuickAnswerCacheEnabledForTests(enabled: boolean | null): void {
  quickAnswerCacheEnabledOverride = enabled
  capabilityCache.clear()
  synthesisModelsCache.clear()
}

export function invalidateQuickAnswerCapability(userId?: string): void {
  if (userId === undefined) {
    capabilityCache.clear()
    synthesisModelsCache.clear()
    return
  }
  capabilityCache.delete(userId)
  synthesisModelsCache.delete(userId)
}

function readBoundedCache<T>(
  cache: Map<string, TimedCacheEntry<T>>,
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
): Promise<T> {
  if (!isQuickAnswerCacheEnabled()) return loader()
  const now = Date.now()
  const cached = cache.get(key)
  if (cached) {
    if (cached.expiresAt > now) {
      cache.delete(key)
      cache.set(key, cached)
      return cached.value
    }
    cache.delete(key)
  }
  if (cache.size >= QUICK_ANSWER_CACHE_MAX_ENTRIES) {
    for (const [existingKey, existing] of cache) {
      if (existing.expiresAt <= now) cache.delete(existingKey)
      if (cache.size < QUICK_ANSWER_CACHE_MAX_ENTRIES) break
    }
    if (cache.size >= QUICK_ANSWER_CACHE_MAX_ENTRIES) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
  }
  const value = loader()
  const entry: TimedCacheEntry<T> = { value, expiresAt: now + ttlMs }
  cache.set(key, entry)
  value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key)
  })
  return value
}

async function readQuickAnswerPreferences(userId: string) {
  const [[preferences], settings] = await Promise.all([
    db.select({ values: userPreferences.values }).from(userPreferences).where(eq(userPreferences.userId, userId)).limit(1),
    db.select({ key: applicationSettings.key, value: applicationSettings.value }).from(applicationSettings)
      .where(sql`${applicationSettings.key} in ('agent', 'auth')`),
  ])
  const byKey = new Map(settings.map(row => [row.key, row.value]))
  const defaults = withNewAccountModelDefaults(
    preferencesWithModelDefaults(preferences?.values as Record<string, unknown> | undefined), parseAuthSettings(byKey.get('auth')),
  )
  return { ...defaults, agentEnabled: parseAgentSettings(byKey.get('agent')).enabled }
}

async function resolveQuickAnswerModel(userId: string) {
  const config = getConfig()
  const unavailable = () => new AppError(409, 'quick_answer_agent_unavailable', 'Enable Pulpo Agent to use Quick Answer.')
  if (!config.WORKSPACE_CONTROLLER_URL || !config.WORKSPACE_CONTROLLER_TOKEN) throw unavailable()
  const { values, followedModelDefaults, agentEnabled } = await readQuickAnswerPreferences(userId)
  if (!agentEnabled) throw unavailable()
  const requestedModel = typeof values.defaultModelId === 'string' ? values.defaultModelId : undefined
  const { condition } = await userModelEligibility(userId)
  const lookup = (id?: string) => db.select({ id: models.id, name: models.name, agentEnabled: models.agentEnabled }).from(models)
    .leftJoin(labs, eq(models.labId, labs.id)).innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id))
    .where(and(condition, id ? eq(models.id, id) : undefined))
    .orderBy(sql`${labs.sortOrder} asc nulls last`, asc(models.sortOrder), asc(models.createdAt)).limit(1)
  let model = requestedModel ? (await lookup(requestedModel))[0] : undefined
  if (!model && (!requestedModel || followedModelDefaults.defaultModelId)) model = (await lookup())[0]
  if (!model) throw new AppError(409, 'quick_answer_default_model_unavailable', 'Choose an available default model in Pulpo to use Quick Answer.')
  const notAgentCapable = () => new AppError(409, 'quick_answer_model_not_agent_capable', 'Your default model doesn’t support Pulpo Agent. Choose an agent-enabled default model in Pulpo.')
  if (!model.agentEnabled) throw notAgentCapable()
  const resolved = await resolveResponseGeneration(model.id, {})
  const effective = resolved.effectiveModelId === model.id ? model : (await lookup(resolved.effectiveModelId))[0]
  if (!effective?.agentEnabled) throw notAgentCapable()
  return { id: model.id, name: effective.name }
}

async function loadQuickAnswerCapability(userId: string): Promise<QuickAnswerCapabilityResult> {
  try {
    const { defaultModel, fastModel } = await resolveSynthesisModels(userId)
    return { modelName: defaultModel.model.name, fastModelName: fastModel.model.name, mode: 'grounded' as const }
  } catch (error) {
    if (!(error instanceof AppError)) throw error
  }
  try {
    const model = await resolveQuickAnswerModel(userId)
    return { modelName: model.name, mode: 'agent' as const }
  } catch (error) {
    if (error instanceof AppError) return
    throw error
  }
}

export function quickAnswerCapability(userId: string): Promise<QuickAnswerCapabilityResult> {
  return readBoundedCache(capabilityCache, userId, CAPABILITY_CACHE_TTL_MS, () => loadQuickAnswerCapability(userId))
}

async function readQuickAnswer(userId: string, identity: SQL) {
  const [row] = await db.select({
    id: responses.id, chatId: chats.id, modelName: models.name, output: responses.output, status: responses.status,
    fingerprint: responses.idempotencyFingerprint, error: responses.error,
  }).from(responses).innerJoin(chats, eq(chats.id, responses.chatId)).innerJoin(models, eq(models.id, responses.modelId))
    .where(and(
      identity, eq(responses.userId, userId), eq(chats.userId, userId),
      eq(responses.agentMode, true), eq(responses.idempotencyScope, searchQuickAnswerScope),
      isNull(chats.deletedAt), isNull(chats.purgeStartedAt), isNull(responses.deletedAt), accessibleChatCondition(),
    )).limit(1)
  return row
}

function requestConflict() {
  return new AppError(409, 'idempotency_conflict', 'This Quick Answer request ID was already used for another question.')
}

async function admitQuickAnswer(userId: string, input: QuickAnswerInput, fingerprint: string, requestReceivedAt?: Date | null): Promise<QuickAnswerStart> {
  const recover = async () => {
    const existing = await readQuickAnswer(userId, eq(responses.idempotencyKey, input.requestId))
    if (!existing) return
    if (existing.fingerprint !== fingerprint) throw requestConflict()
    return { responseId: existing.id, chatId: existing.chatId, modelName: existing.modelName }
  }
  const existing = await recover()
  if (existing) return existing
  const model = await resolveQuickAnswerModel(userId)
  const chatId = newId()
  await db.insert(chats).values({
    id: chatId, userId, modelId: model.id, title: 'Quick Answer', temporary: true, expiresAt: temporaryChatExpiresAt(),
    fileScopeIds: [], fileScopeAccess: {}, filesBrowseAllowed: false, fileChangeMode: 'read',
  })
  try {
    const created = await createResponse({
      requestReceivedAt, ownerUserId: userId, chatId, parentResponseId: null, publiclyStored: false,
      idempotencyScope: searchQuickAnswerScope, idempotencyKey: input.requestId, idempotencyFingerprint: fingerprint,
      client: { platform: 'web', version: null, features: [] },
      input: { input: input.query, modelId: model.id, presetSelections: {}, attachmentIds: [], agentMode: true, executionMode: 'stream', maxOutputTokens: 1200 },
    })
    if (created.chatId === chatId) return { responseId: created.id, chatId, modelName: model.name }
  } catch (error) {
    await db.delete(chats).where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
    const raced = await recover()
    if (raced) return raced
    throw error
  }
  await db.delete(chats).where(and(eq(chats.id, chatId), eq(chats.userId, userId)))
  const raced = await recover()
  if (raced) return raced
  throw new AppError(409, 'quick_answer_admission_conflict', 'Quick Answer couldn’t be started. Try again.')
}

export async function startQuickAnswer(userId: string, input: QuickAnswerInput, requestReceivedAt?: Date | null): Promise<QuickAnswerStart> {
  const fingerprint = createHash('sha256').update(input.query).digest('hex')
  const key = `${userId}:${input.requestId}`
  const pending = inFlight.get(key)
  if (pending) {
    if (pending.fingerprint !== fingerprint) throw requestConflict()
    return pending.result
  }
  const result = admitQuickAnswer(userId, input, fingerprint, requestReceivedAt).finally(() => inFlight.delete(key))
  inFlight.set(key, { fingerprint, result })
  return result
}

function activeAnswer(status: string) {
  return status === 'queued' || status === 'in_progress'
}

export async function cancelQuickAnswer(userId: string, responseId: string) {
  const response = await readQuickAnswer(userId, eq(responses.id, responseId))
  if (!response) throw notFound('Quick Answer')
  if (!activeAnswer(response.status)) return
  const accepted = await Promise.race([
    requestCancellation(responseId).then(() => true),
    delay(2_000, false, { ref: false }),
  ]).catch(() => false)
  if (!accepted) throw new AppError(503, 'quick_answer_cancel_unavailable', 'Couldn’t stop Quick Answer. Try again.', 'server_error')
}

export function quickAnswerText(output: unknown): string {
  if (!Array.isArray(output)) return ''
  const text: string[] = []
  let length = 0
  for (const item of output) {
    if (item?.type !== 'message' || item.role !== 'assistant' || !Array.isArray(item.content)) continue
    const part = (item.content as Array<{ type?: string; text?: unknown } | null>)
      .flatMap(value => value?.type === 'output_text' && typeof value.text === 'string' ? [value.text] : []).join('')
    if (part) {
      const snippet = part.slice(0, maximumAnswerLength - length).replace(/[\uD800-\uDBFF]$/, '')
      text.push(snippet)
      length += snippet.length + 2
      if (length >= maximumAnswerLength) break
    }
  }
  return text.join('\n\n')
}

type QuickAnswerFrame = { type: 'text'; text: string } | { type: 'done' }
  | { type: 'error'; message: string; retryable?: true; billing?: true; code?: string }

function terminalError(status: string, error: unknown): QuickAnswerFrame {
  if (status === 'cancelled') return { type: 'error', message: 'Quick Answer was stopped.' }
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'insufficient_balance') return { type: 'error', message: 'Add Pulpo credits to use Quick Answer.', billing: true, code }
  if (code === DAILY_SPEND_LIMIT_CODE) return { type: 'error', message: 'You reached your Pulpo daily spending limit.', billing: true, code }
  return { type: 'error', message: 'Pulpo couldn’t complete this Quick Answer.' }
}

function frame(payload: QuickAnswerFrame) {
  return `data: ${JSON.stringify(payload)}\n\n`
}

export async function streamQuickAnswer(reply: FastifyReply, userId: string, responseId: string) {
  const load = () => readQuickAnswer(userId, eq(responses.id, responseId))
  const first = await load()
  if (!first) throw notFound('Quick Answer')
  const disconnect = new AbortController()
  const close = () => disconnect.abort()
  reply.raw.once('close', close)
  if (reply.raw.destroyed) close()
  const timeLimit = AbortSignal.timeout(streamLifetimeMs)
  const signal = AbortSignal.any([disconnect.signal, timeLimit])

  async function* events() {
    let row: Awaited<ReturnType<typeof load>> = first
    let sent = ''
    let lastPing = Date.now()
    try {
      yield ': connected\n\n'
      while (!signal.aborted) {
        if (!row) {
          yield frame({ type: 'error', message: 'This Quick Answer is no longer available.' })
          return
        }
        const text = quickAnswerText(row.output)
        if (text.startsWith(sent) && text.length > sent.length) {
          for (let offset = sent.length; offset < text.length;) {
            const chunk = text.slice(offset, offset + 4_096).replace(/[\uD800-\uDBFF]$/, '')
            yield frame({ type: 'text', text: chunk })
            offset += chunk.length
          }
          sent = text
          lastPing = Date.now()
        }
        if (!activeAnswer(row.status)) {
          if ((row.status === 'completed' || row.status === 'incomplete') && sent.trim() && text.startsWith(sent)) yield frame({ type: 'done' })
          else yield frame(terminalError(row.status, row.error))
          return
        }
        if (Date.now() - lastPing >= heartbeatMs) {
          yield ': keep-alive\n\n'
          lastPing = Date.now()
        }
        await delay(pollIntervalMs, undefined, { signal })
        row = await load()
      }
    } catch {
      if (!signal.aborted) yield frame({ type: 'error', message: 'Quick Answer temporarily lost its connection.', retryable: true })
    } finally {
      reply.raw.off('close', close)
    }
    if (timeLimit.aborted && !disconnect.signal.aborted) {
      yield frame({ type: 'error', message: 'Quick Answer is still running. Reconnect to check its status.', retryable: true })
    }
  }
  return reply.header('content-type', 'text/event-stream; charset=utf-8')
    .header('cache-control', 'no-store, no-transform').header('x-accel-buffering', 'no')
    .send(Readable.from(events(), { objectMode: false }))
}

type GroundedInput = z.infer<typeof groundedQuickAnswerInput>
type MaterializeInput = z.infer<typeof materializeQuickAnswerInput>
type Source = GroundedInput['sources'][number]

async function loadSynthesisModels(userId: string) {
  const [{ values }, { condition }] = await Promise.all([readQuickAnswerPreferences(userId), userModelEligibility(userId)])
  const catalog = await db.select({ model: models, provider: providerConnections }).from(models)
    .leftJoin(labs, eq(models.labId, labs.id)).innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id))
    .where(and(condition, eq(providerConnections.enabled, true), ne(models.providerConnectionId, CODEX_PROVIDER_ID), sql`exists (
      select 1 from ${modelPricingVersions} where ${modelPricingVersions.modelId} = ${models.id}
      and ${modelPricingVersions.effectiveFrom} <= now()
      and (${modelPricingVersions.effectiveTo} is null or ${modelPricingVersions.effectiveTo} >= now())
    )`))
    .orderBy(sql`${labs.sortOrder} asc nulls last`, asc(models.sortOrder), asc(models.createdAt))
  const byId = new Map(catalog.map(row => [row.model.id, row]))
  const preferred = typeof values.defaultModelId === 'string' ? byId.get(values.defaultModelId) : undefined
  const override = process.env.SEARCH_QUICK_ANSWER_MODEL?.trim()
  const configured = override ? catalog.find(({ model }) => [model.id, model.upstreamModelId].includes(override)) : undefined
  const fast = catalog.filter(({ model }) => /(?:^|[\s/_-])(?:flash|haiku|mini|nano)(?:$|[\s/_-])/i.test(model.upstreamModelId + ' ' + model.name))
  const resolve = async (candidates: typeof catalog) => {
    for (const { model } of new Set(candidates)) {
      try {
        const { effectiveModelId } = await resolveResponseGeneration(model.id, {})
        const effective = byId.get(effectiveModelId)
        if (effective) return { ...effective, requestedId: model.id }
      } catch (error) {
        if (!(error instanceof AppError)) throw error
      }
    }
    throw new AppError(409, 'quick_answer_model_unavailable', 'No synthesis model is available for Quick Answer.')
  }
  const defaultModel = await resolve(preferred ? [preferred, ...catalog] : catalog)
  const fastCandidates = [...(configured ? [configured] : []), ...fast, byId.get(defaultModel.requestedId)!]
  const fastModel = fastCandidates[0]!.model.id === defaultModel.requestedId ? defaultModel : await resolve(fastCandidates)
  return { defaultModel, fastModel }
}

type SynthesisModelsResult = Awaited<ReturnType<typeof loadSynthesisModels>>

function resolveSynthesisModels(userId: string): Promise<SynthesisModelsResult> {
  return readBoundedCache(synthesisModelsCache, userId, SYNTHESIS_MODELS_CACHE_TTL_MS, () => loadSynthesisModels(userId))
}

type SynthesisModel = SynthesisModelsResult['defaultModel']
type SearchFrame = QuickAnswerFrame
  | { type: 'meta'; modelName: string; mode: 'fast' | 'thorough'; sources: Source[] }
  | { type: 'citations'; citedIndices: number[] }

export function sendSearchEvents(
  reply: FastifyReply,
  callerSignal: AbortSignal | undefined,
  generate: (signal: AbortSignal) => AsyncIterable<SearchFrame>,
) {
  const disconnect = new AbortController()
  const close = () => disconnect.abort()
  reply.raw.once('close', close)
  if (reply.raw.destroyed) close()
  const signal = AbortSignal.any([disconnect.signal, AbortSignal.timeout(streamLifetimeMs), ...(callerSignal ? [callerSignal] : [])])
  async function* events() {
    try {
      for await (const event of generate(signal)) {
        if (signal.aborted) break
        yield `data: ${JSON.stringify(event)}\n\n`
      }
      if (signal.aborted && !disconnect.signal.aborted && !callerSignal?.aborted) {
        yield `data: ${JSON.stringify({ type: 'error', message: 'The answer timed out.', retryable: true })}\n\n`
      }
    } catch (error) {
      if (disconnect.signal.aborted || callerSignal?.aborted) return
      const payload = error instanceof AppError
        ? { ...terminalError('failed', error), ...(error.code === 'insufficient_balance' || error.code === DAILY_SPEND_LIMIT_CODE
            ? {} : { message: error.message, code: error.code, retryable: error.statusCode >= 500, ...(error.code === 'billing_hold' ? { billing: true } : {}) }) }
        : { type: 'error', message: 'Pulpo couldn’t complete this answer. Try again.', retryable: true }
      yield `data: ${JSON.stringify(payload)}\n\n`
    } finally {
      reply.raw.off('close', close)
    }
  }
  const stream = Readable.from(events(), { objectMode: false })
  stream.once('close', () => reply.raw.off('close', close))
  return reply.header('content-type', 'text/event-stream; charset=utf-8')
    .header('cache-control', 'no-store, no-transform').header('x-accel-buffering', 'no').send(stream)
}

export async function resolveSearchSynthesisModel(userId: string, mode: 'fast' | 'thorough') {
  const { defaultModel, fastModel } = await resolveSynthesisModels(userId)
  return mode === 'fast' ? fastModel : defaultModel
}

export async function* streamSearchSynthesis(
  userId: string,
  selected: SynthesisModel,
  instructions: string,
  input: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const { model, provider } = selected
  const pricing = await getActivePricing(model.id)
  signal.throwIfAborted()
  const maxOutputTokens = Math.min(1200, model.maxOutputTokens)
  const context = { instructions, input }
  const costCeiling = calculateReservationMicros(context, maxOutputTokens, pricing)
  const reservationId = costCeiling > 0 ? await reserveMeteredBudget({ userId, costMicros: costCeiling }) : undefined
  let received = ''
  let upstreamUsage: unknown
  let complete = false
  try {
    signal.throwIfAborted()
    const client = createUpstreamTextClient(provider, { maxRetries: 0 })
    const events = await client.responses.create({
      model: model.upstreamModelId, instructions, input, stream: true, max_output_tokens: maxOutputTokens,
      ...(client.format === 'openai_responses' ? { store: false } : {}),
    }, { signal })
    for await (const event of events) {
      if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') {
        const chunk = event.delta.slice(0, maximumAnswerLength - received.length)
        received += chunk
        if (chunk) yield chunk
      }
      if (['response.completed', 'response.incomplete', 'response.failed'].includes(event.type)) {
        upstreamUsage = (event.response as { usage?: unknown } | undefined)?.usage
        complete = event.type === 'response.completed'
      }
      if (event.type === 'error') throw new Error('Synthesis provider returned an error')
    }
  } finally {
    if (reservationId) {
      const usage = modelCallUsage(upstreamUsage ?? {
        input_tokens: estimateInputTokens(context),
        output_tokens: Math.min(maxOutputTokens, estimateInputTokens(received)),
      })
      const providerCost = model.useProviderCost ? providerReportedCostMicros(upstreamUsage) : undefined
      const actual = providerCost ?? calculateCostMicros(usage, pricing)
      const costMicros = Math.min(costCeiling, actual)
      if (costMicros > 0 && (upstreamUsage || received || complete)) {
        await settleMeteredBudget({ reservationId, costMicros, type: 'search_synthesis', metadata: { modelId: model.id } })
      } else {
        await releaseMeteredBudget(reservationId)
      }
    }
  }
  if (!complete || !received.trim()) throw new AppError(502, 'synthesis_failed', 'The model didn’t return an answer.', 'server_error')
}

function citationFilter(sourceCount: number) {
  let pending = ''
  const cited = new Set<number>()
  return {
    cited,
    push(delta: string, done = false) {
      let text = pending + delta
      pending = ''
      const split = done ? -1 : text.lastIndexOf('[')
      if (split !== -1 && /^\[\d*$/.test(text.slice(split))) {
        pending = text.slice(split)
        text = text.slice(0, split)
      }
      return text.replace(/\[(\d+)\]/g, (marker, digits: string) => {
        const index = Number(digits)
        if (index < 1 || index > sourceCount || String(index) !== digits) return ''
        cited.add(index)
        return marker
      })
    },
  }
}

export async function streamGroundedQuickAnswer(reply: FastifyReply, userId: string, rawInput: GroundedInput, signal?: AbortSignal) {
  const { mode = 'fast', query, history, sources } = groundedQuickAnswerInput.parse(rawInput)
  return sendSearchEvents(reply, signal, async function* (signal) {
    const selected = await resolveSearchSynthesisModel(userId, mode)
    const input = JSON.stringify({ query, history, sources: sources.map((source, i) => ({ marker: `[${i + 1}]`, ...source })) })
    yield { type: 'meta', modelName: selected.model.name, mode, sources }
    const citations = citationFilter(sources.length)
    for await (const delta of streamSearchSynthesis(userId, selected, groundedQuickAnswerInstructions, input, signal)) {
      const text = citations.push(delta)
      if (text) yield { type: 'text', text }
    }
    const tail = citations.push('', true)
    if (tail) yield { type: 'text', text: tail }
    yield { type: 'citations', citedIndices: [...citations.cited].sort((a, b) => a - b) }
    yield { type: 'done' }
  })
}

export async function materializeQuickAnswer(userId: string, rawInput: MaterializeInput) {
  const { query, answer, sources, history = [] } = materializeQuickAnswerInput.parse(rawInput)
  const { requestedId: modelId, model } = await resolveSearchSynthesisModel(userId, 'thorough')
  const chatId = newId()
  const now = Date.now()
  const citations = citationFilter(sources.length)
  const sourceList = sources.map(({ url, title }, index) => {
    const label = title.replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ')
    const href = new URL(url).href.replace(/[<>]/g, char => encodeURIComponent(char))
    return `${index + 1}. [${label}](<${href}>)`
  })
  const finalAnswer = `${citations.push(answer, true)}\n\n### Sources\n\n${sourceList.join('\n')}`
  const turns: Array<{ question?: string; answers: string[] }> = []
  for (const item of history) {
    if (item.role === 'user' || !turns.length) turns.push({ answers: [], ...(item.role === 'user' ? { question: item.content } : {}) })
    if (item.role === 'assistant') turns.at(-1)!.answers.push(item.content)
  }
  turns.push({ question: query, answers: [finalAnswer] })
  const rows = turns.map(({ question, answers }, index): typeof responses.$inferInsert => {
    const createdAt = new Date(now - turns.length + index + 1)
    return {
      id: newId(), chatId, userId, modelId: model.id, actualModelId: model.id,
      userMessageId: newId(), status: 'completed', publiclyStored: false,
      input: question ? [{ role: 'user', content: [{ type: 'input_text', text: question }] }] : [],
      output: answers.length ? [{ id: newId(), type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: answers.join('\n\n'), annotations: [] }] }] : [],
      createdAt, completedAt: createdAt, updatedAt: createdAt,
    }
  })
  const leaf = rows.at(-1)!.id
  const [state] = await db.transaction(async tx => {
    await tx.insert(chats).values({
      id: chatId, userId, modelId, title: query.slice(0, 200).replace(/[\uD800-\uDBFF]$/, ''),
      temporary: false, fileChangeMode: 'read', activeResponseId: leaf, activeBranchLeafId: leaf,
    })
    await tx.insert(responses).values(rows.map((row, index) => ({
      ...row,
      parentResponseId: rows[index - 1]?.id ?? null,
      previousResponseId: rows[index - 1]?.id ?? null,
      searchVector: responseSearchVectorSql(row.input, row.output),
    })))
    return tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
      .where(eq(users.id, userId)).returning({ revision: users.stateRevision })
  })
  if (state) void publishStateChange({ userId, chatId, revision: state.revision, scopes: ['chats'] }).catch(() => {})
  return { chatId }
}
