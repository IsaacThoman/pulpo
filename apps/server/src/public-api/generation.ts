import { assertPublicIdentifier } from './identifiers.js'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyReply } from 'fastify'
import { db } from '../database/client.js'
import { chats, models, responses } from '../database/schema.js'
import { newId } from '../lib/ids.js'
import { AppError, notFound } from '../lib/errors.js'
import { createResponse } from '../responses/service.js'
import { assertModelsAccessibleToUser } from '../catalog/model-access.js'
import { readResponseEvents, responseLiveEventsChannel, responseLiveSnapshotsChannel } from '../responses/events.js'
import { subscribeResponseChannels, type LivePubSubSubscription } from '../responses/live-pubsub.js'
import { accessibleChatCondition, temporaryChatExpiresAt } from '../chats/temporary.js'
import { createStreamCloser } from './stream-cleanup.js'
import {
  serializeProtocolResponse,
  streamProjector,
  type PublicGenerationRequest,
} from './codecs.js'
import { publicIdempotencyScope, publicRequestFingerprint } from './idempotency.js'
import { namespacePublicRequestIdentifiers } from './request-identifiers.js'

type ApiKeyIdentity = { id: string; userId: string }

async function findIdempotentResponse(input: {
  key: ApiKeyIdentity
  protocol: PublicGenerationRequest['protocol']
  idempotencyKey?: string
  fingerprint: string
}) {
  if (!input.idempotencyKey) return undefined
  const [result] = await db.select({ response: responses })
    .from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .where(and(
      eq(responses.userId, input.key.userId),
      eq(responses.idempotencyScope, publicIdempotencyScope(input.key.id, input.protocol)),
      eq(responses.idempotencyKey, input.idempotencyKey),
      isNull(chats.deletedAt),
      accessibleChatCondition(),
    ))
    .limit(1)
  const existing = result?.response
  if (existing?.idempotencyFingerprint && existing.idempotencyFingerprint !== input.fingerprint) {
    throw new AppError(409, 'idempotency_conflict', 'The idempotency key was already used with a different request', 'invalid_request_error')
  }
  return existing
}

// Non-streaming callers hold the request open for the whole generation. SDKs
// retry 5xx responses, so giving up early would start duplicate billed
// generations; wait as long as the longest supported generation instead.
const NON_STREAMING_WAIT_TIMEOUT_MS = 3_600_000
const NON_STREAMING_FALLBACK_POLL_MS = 10_000
const TERMINAL_RESPONSE_STATUSES = new Set(['completed', 'failed', 'cancelled', 'incomplete'])

export async function waitForTerminalResponse(responseId: string) {
  const channel = responseLiveSnapshotsChannel(responseId)
  let notifiedTerminal = false
  let wake: (() => void) | undefined
  let subscription: LivePubSubSubscription | undefined
  try {
    subscription = await subscribeResponseChannels([channel], (_ch, message) => {
      try {
        const parsed = JSON.parse(message) as { responseId?: unknown; status?: unknown }
        if (parsed.responseId === responseId && typeof parsed.status === 'string' && TERMINAL_RESPONSE_STATUSES.has(parsed.status)) {
          notifiedTerminal = true
          wake?.()
        }
      } catch {
        // Ignore malformed payloads; the periodic status-only check remains authoritative.
      }
    })
  } catch {
    // Fall back to status-only polling if Redis Pub/Sub is temporarily unavailable.
  }

  const deadline = Date.now() + NON_STREAMING_WAIT_TIMEOUT_MS
  let checkFullRow = false
  try {
    for (;;) {
      if (checkFullRow) {
        checkFullRow = false
        const [fullRow] = await db.select().from(responses).where(eq(responses.id, responseId)).limit(1)
        if (!fullRow) throw notFound('Response')
        if (!['queued', 'in_progress'].includes(fullRow.status)) return fullRow
      } else {
        const [statusRow] = await db.select({ status: responses.status }).from(responses).where(eq(responses.id, responseId)).limit(1)
        if (!statusRow) throw notFound('Response')
        if (!['queued', 'in_progress'].includes(statusRow.status)) {
          const [fullRow] = await db.select().from(responses).where(eq(responses.id, responseId)).limit(1)
          if (!fullRow) throw notFound('Response')
          return fullRow
        }
      }
      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) throw new Error('Response did not reach a terminal state')
      if (!notifiedTerminal) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            wake = undefined
            resolve()
          }, Math.min(NON_STREAMING_FALLBACK_POLL_MS, remainingMs))
          timer.unref?.()
          wake = () => {
            clearTimeout(timer)
            wake = undefined
            resolve()
          }
        })
      }
      if (notifiedTerminal) {
        notifiedTerminal = false
        checkFullRow = true
      }
    }
  } finally {
    wake = undefined
    await subscription?.unsubscribe().catch(() => undefined)
  }
}

const STREAM_KEEP_ALIVE_MS = 15_000

async function streamGeneration(
  reply: FastifyReply,
  row: typeof responses.$inferSelect,
  request: PublicGenerationRequest,
): Promise<void> {
  const projector = streamProjector(request.protocol, row, request.streamIncludeUsage)
  reply.hijack()
  if (reply.raw.destroyed || reply.raw.writableEnded) return
  reply.raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
  })
  const eventsChannel = responseLiveEventsChannel(row.id)
  const snapshotsChannel = responseLiveSnapshotsChannel(row.id)

  let closed = false
  let subscription: LivePubSubSubscription | undefined
  let keepAlive: ReturnType<typeof setInterval> | undefined
  const closeStream = createStreamCloser(
    {
      unsubscribe: () => {
        const sub = subscription
        subscription = undefined
        return sub?.unsubscribe()
      },
    },
    reply.raw,
  )
  const close = () => {
    if (closed) return
    closed = true
    if (keepAlive) {
      clearInterval(keepAlive)
      keepAlive = undefined
    }
    closeStream()
  }
  // Attach close handler before awaiting subscribe so early disconnects never leak timers or channels.
  reply.raw.once('close', close)
  if (reply.raw.destroyed || reply.raw.writableEnded) {
    close()
    return
  }

  let lastSequence = 0
  let replaying = true
  let finalizing = false
  const buffered: Array<{ channel: string; parsed: Record<string, unknown> }> = []

  const write = (payload: unknown) => {
    if (!closed && !reply.raw.writableEnded) reply.raw.write(projector.encode ? projector.encode(payload) : `data: ${JSON.stringify(payload)}\n\n`)
  }
  const finish = async () => {
    if (finalizing || closed) return
    finalizing = true
    try {
      const [current] = await db.select().from(responses).where(eq(responses.id, row.id)).limit(1)
      if (current && !closed) for (const payload of projector.finish(current)) write(payload)
      if (projector.sendsDoneSentinel !== false && !closed && !reply.raw.writableEnded) reply.raw.write('data: [DONE]\n\n')
    } finally {
      close()
    }
  }
  const handle = async (channel: string, parsed: Record<string, unknown>) => {
    if (closed) return
    if (channel === eventsChannel) {
      if (parsed.responseId !== row.id || typeof parsed.sequence !== 'number' || parsed.sequence <= lastSequence) return
      lastSequence = parsed.sequence
      for (const payload of projector.project(parsed as never)) write(payload)
      return
    }
    if (parsed.responseId === row.id && typeof parsed.status === 'string' && TERMINAL_RESPONSE_STATUSES.has(parsed.status)) {
      await finish()
    }
  }

  try {
    const sub = await subscribeResponseChannels([eventsChannel, snapshotsChannel], (channel, message) => {
      if (closed) return
      const parsed = JSON.parse(message) as Record<string, unknown>
      if (replaying) buffered.push({ channel, parsed })
      else void handle(channel, parsed).catch(() => close())
    })
    if (closed || reply.raw.destroyed || reply.raw.writableEnded) {
      await sub.unsubscribe().catch(() => undefined)
      close()
      return
    }
    subscription = sub
    // Keep idle streams alive through proxies while a model reasons silently.
    keepAlive = setInterval(() => {
      if (!closed && !reply.raw.writableEnded) reply.raw.write(projector.keepAlive?.() ?? ': keep-alive\n\n')
    }, STREAM_KEEP_ALIVE_MS)
    keepAlive.unref()

    const replay = await readResponseEvents(row.id, 0)
    if (closed) return
    for (const event of replay) {
      if (event.sequence <= lastSequence) continue
      lastSequence = event.sequence
      for (const payload of projector.project(event)) write(payload)
    }
    while (buffered.length && !closed) {
      const batch = buffered.splice(0).sort((left, right) => Number(left.parsed.sequence ?? Number.MAX_SAFE_INTEGER) - Number(right.parsed.sequence ?? Number.MAX_SAFE_INTEGER))
      for (const message of batch) await handle(message.channel, message.parsed)
    }
    replaying = false
    if (closed) return
    const [current] = await db.select().from(responses).where(eq(responses.id, row.id)).limit(1)
    if (current && !['queued', 'in_progress'].includes(current.status)) await finish()
  } catch (error) {
    close()
    throw error
  }
}

export async function executePublicGeneration(input: {
  reply: FastifyReply
  key: ApiKeyIdentity
  request: PublicGenerationRequest
  idempotencyKey?: string
}) {
  if (input.idempotencyKey) assertPublicIdentifier(input.idempotencyKey, 'idempotency-key')
  const fingerprint = publicRequestFingerprint(input.request.fingerprintValue)
  const parameters = namespacePublicRequestIdentifiers(input.request.parameters, input.key.id)
  const existing = await findIdempotentResponse({
    key: input.key,
    protocol: input.request.protocol,
    idempotencyKey: input.idempotencyKey,
    fingerprint,
  })
  let created = existing
  if (!created) {
    // The temporary chat references the model, so reject unknown ids before inserting it.
    const [model] = await db.select({ id: models.id }).from(models).where(eq(models.id, input.request.model)).limit(1)
    if (!model) throw new AppError(input.request.protocol === 'anthropic_messages' ? 404 : 400, 'model_not_found', 'The selected model is unavailable', 'invalid_request_error', 'model')
    await assertModelsAccessibleToUser([model.id], input.key.userId)
    const chatId = newId()
    await db.insert(chats).values({
      id: chatId,
      userId: input.key.userId,
      modelId: input.request.model,
      title: 'API request',
      temporary: true,
      expiresAt: temporaryChatExpiresAt(),
    })
    try {
      created = await createResponse({
        requestReceivedAt: input.reply.request.requestReceivedAt,
        ownerUserId: input.key.userId,
        chatId,
        apiKeyId: input.key.id,
        idempotencyKey: input.idempotencyKey,
        idempotencyScope: publicIdempotencyScope(input.key.id, input.request.protocol),
        idempotencyFingerprint: fingerprint,
        metadata: input.request.metadata,
        publiclyStored: input.request.publiclyStored,
        input: {
          input: input.request.displayInput,
          modelId: input.request.model,
          executionMode: input.request.background ? 'background' : 'stream',
          maxOutputTokens: input.request.maxOutputTokens,
          presetSelections: {},
          attachmentIds: [],
          agentMode: false,
        },
        rawInput: input.request.rawInput,
        parameters,
      })
      if (created.chatId !== chatId) await db.delete(chats).where(eq(chats.id, chatId))
    } catch (error) {
      await db.delete(chats).where(eq(chats.id, chatId))
      const raced = await findIdempotentResponse({
        key: input.key,
        protocol: input.request.protocol,
        idempotencyKey: input.idempotencyKey,
        fingerprint,
      })
      if (!raced) throw error
      created = raced
    }
  }
  if (input.request.stream) return streamGeneration(input.reply, created, input.request)
  if (input.request.background) {
    input.reply.code(202)
    return serializeProtocolResponse(input.request.protocol, created)
  }
  return serializeProtocolResponse(input.request.protocol, await waitForTerminalResponse(created.id))
}
