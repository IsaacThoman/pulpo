import { eq, sql } from 'drizzle-orm'
import { eventHasAssistantReplyText, hasAssistantReplyText, type ChatStartedEvent, type ResponseEvent, type ResponseSnapshot, type StateInvalidationScope } from '@pulpo/contracts'
import { db } from '../database/client.js'
import { responses } from '../database/schema.js'
import { redis } from '../redis.js'
import { getConfig } from '../config.js'

const legacyEventKey = (responseId: string) => `pulpo:response:${responseId}:events`
const eventZSetKey = (responseId: string) => `pulpo:response:${responseId}:events:z`
const MAX_REPLAY_EVENTS = 10_000

/** Capped Redis Stream consumed by one API instance per entry via consumer group to avoid N² Socket.IO fanout. */
export const REALTIME_FANOUT_STREAM = 'pulpo:realtime:fanout'
export const REALTIME_FANOUT_GROUP = 'pulpo-api-fanout'
const REALTIME_FANOUT_MAXLEN = '50000'

export type RealtimeFanoutChannel =
  | 'pulpo:response-events'
  | 'pulpo:response-snapshots'
  | 'pulpo:state-changes'
  | 'pulpo:composer-changes'
  | 'pulpo:admin-usage'

/** Per-response Pub/Sub channels for direct SSE streaming (public API) without waking Socket.IO instances. */
export const responseLiveEventsChannel = (responseId: string) => `pulpo:response:${responseId}:events:live`
export const responseLiveSnapshotsChannel = (responseId: string) => `pulpo:response:${responseId}:snapshots:live`

export async function publishRealtimeFanout(channel: RealtimeFanoutChannel, payload: string): Promise<void> {
  await redis.xadd(
    REALTIME_FANOUT_STREAM,
    'MAXLEN',
    '~',
    REALTIME_FANOUT_MAXLEN,
    '*',
    'channel',
    channel,
    'payload',
    payload,
  )
}

export interface ResponseEventRouting {
  userId: string
  chatId: string
}

export interface ResponseEventPublisher {
  (event: ResponseEvent): Promise<void>
  firstReplyTextAt(): string | undefined
}

function withRoutingEnvelope(serializedJson: string, routing: ResponseEventRouting | undefined): string {
  if (!routing) return serializedJson
  return `${serializedJson.slice(0, -1)},"_userId":${JSON.stringify(routing.userId)},"_chatId":${JSON.stringify(routing.chatId)}}`
}

/** Persist once per generation; COALESCE also protects against worker recovery races. */
async function recordFirstReplyTextAt(responseId: string, emittedAt: string): Promise<string> {
  const [row] = await db.update(responses).set({
    firstReplyTextAt: sql`coalesce(${responses.firstReplyTextAt}, ${emittedAt}::timestamptz)`,
  }).where(eq(responses.id, responseId)).returning({ firstReplyTextAt: responses.firstReplyTextAt })
  return row?.firstReplyTextAt?.toISOString() ?? emittedAt
}

export function createResponseEventPublisher(response: {
  id: string
  userId?: string
  chatId?: string
  requestReceivedAt?: Date | null
  firstReplyTextAt?: Date | null
}): ResponseEventPublisher {
  const requestReceivedAt = response.requestReceivedAt?.toISOString()
  let firstReplyTextAt = response.firstReplyTextAt?.toISOString()
  const routing: ResponseEventRouting | undefined = response.userId && response.chatId
    ? { userId: response.userId, chatId: response.chatId }
    : undefined
  const publish = async (event: ResponseEvent): Promise<void> => {
    if (requestReceivedAt && !firstReplyTextAt && eventHasAssistantReplyText(event.type, event.payload)) {
      // Optimistically stamp in memory and publish immediately; SQL COALESCE reconciles recovery races.
      firstReplyTextAt = event.emittedAt
      void recordFirstReplyTextAt(response.id, event.emittedAt).then((persisted) => {
        firstReplyTextAt = persisted
      }).catch((error) => {
        console.warn('[responses] failed to persist firstReplyTextAt', error)
      })
    }
    await publishResponseEvent({ ...event, requestReceivedAt, firstReplyTextAt }, routing)
  }
  publish.firstReplyTextAt = () => firstReplyTextAt
  return publish
}

export async function publishResponseEvent(event: ResponseEvent, routing?: ResponseEventRouting): Promise<void> {
  const serializedEvent = JSON.stringify(event)
  const retentionSeconds = getConfig().RESPONSE_EVENT_RETENTION_SECONDS
  const zKey = eventZSetKey(event.responseId)
  const pipeline = redis.pipeline()
  pipeline.zadd(zKey, event.sequence, serializedEvent)
  // Keep at most the latest 10,000 events so replay memory stays bounded.
  pipeline.zremrangebyrank(zKey, 0, -(MAX_REPLAY_EVENTS + 1))
  pipeline.expire(zKey, retentionSeconds)
  pipeline.xadd(
    REALTIME_FANOUT_STREAM,
    'MAXLEN',
    '~',
    REALTIME_FANOUT_MAXLEN,
    '*',
    'channel',
    'pulpo:response-events',
    'payload',
    withRoutingEnvelope(serializedEvent, routing),
  )
  pipeline.publish(responseLiveEventsChannel(event.responseId), serializedEvent)
  await pipeline.exec()
}

async function readLegacyStreamResponseEvents(responseId: string, afterSequence: number): Promise<ResponseEvent[]> {
  if (typeof redis.xrange !== 'function') return []
  const entries = await redis.xrange(legacyEventKey(responseId), '-', '+', 'COUNT', MAX_REPLAY_EVENTS)
  const events: ResponseEvent[] = []
  for (const [, fields] of entries) {
    let storedSequence: string | undefined
    let serialized: string | undefined
    for (let index = 0; index < fields.length; index += 2) {
      if (fields[index] === 'sequence') storedSequence = fields[index + 1]
      if (fields[index] === 'event') serialized = fields[index + 1]
    }
    // Streams use timestamp IDs, so XRANGE still reads retained history. Avoid
    // decoding acknowledged payloads; legacy entries without a valid sequence
    // field continue through the original payload-based filter.
    if (storedSequence !== undefined && /^(0|[1-9]\d*)$/.test(storedSequence)) {
      const sequence = Number(storedSequence)
      if (Number.isSafeInteger(sequence) && sequence <= afterSequence) continue
    }
    const event = JSON.parse(serialized ?? 'null') as ResponseEvent | null
    if (event !== null && event.sequence > afterSequence) events.push(event)
  }
  return events
}

export async function readResponseEvents(responseId: string, afterSequence: number): Promise<ResponseEvent[]> {
  if (typeof redis.zrangebyscore === 'function') {
    const zKey = eventZSetKey(responseId)
    const pipeline = typeof redis.pipeline === 'function' ? redis.pipeline() : null
    if (pipeline && typeof pipeline.zrangebyscore === 'function' && typeof pipeline.zcard === 'function') {
      pipeline.zrangebyscore(zKey, `(${afterSequence}`, '+inf', 'LIMIT', 0, MAX_REPLAY_EVENTS)
      pipeline.zcard(zKey)
      const results = await pipeline.exec()
      const zEntries = (results?.[0]?.[1] as string[] | undefined) ?? []
      const zTotal = Number(results?.[1]?.[1] ?? 0)
      if (zTotal > 0) {
        const events: ResponseEvent[] = []
        for (const serialized of zEntries) {
          const event = JSON.parse(serialized) as ResponseEvent | null
          if (event !== null && event.sequence > afterSequence) events.push(event)
        }
        return events
      }
    } else {
      const zEntries = await redis.zrangebyscore(zKey, `(${afterSequence}`, '+inf', 'LIMIT', 0, MAX_REPLAY_EVENTS)
      if (zEntries.length > 0) {
        const events: ResponseEvent[] = []
        for (const serialized of zEntries) {
          const event = JSON.parse(serialized) as ResponseEvent | null
          if (event !== null && event.sequence > afterSequence) events.push(event)
        }
        return events
      }
    }
  }
  return readLegacyStreamResponseEvents(responseId, afterSequence)
}

export async function publishSnapshot(snapshot: ResponseSnapshot, routing?: ResponseEventRouting): Promise<void> {
  if (snapshot.requestReceivedAt && !snapshot.firstReplyTextAt && hasAssistantReplyText(snapshot.output)) {
    snapshot = { ...snapshot, firstReplyTextAt: await recordFirstReplyTextAt(snapshot.responseId, new Date().toISOString()) }
  }
  const serialized = JSON.stringify(snapshot)
  const pipeline = redis.pipeline()
  pipeline.xadd(
    REALTIME_FANOUT_STREAM,
    'MAXLEN',
    '~',
    REALTIME_FANOUT_MAXLEN,
    '*',
    'channel',
    'pulpo:response-snapshots',
    'payload',
    withRoutingEnvelope(serialized, routing),
  )
  pipeline.publish(responseLiveSnapshotsChannel(snapshot.responseId), serialized)
  await pipeline.exec()
}

export async function publishStateChange(input: {
  userId: string
  revision: number
  chatId?: string
  scopes?: StateInvalidationScope[]
}): Promise<void> {
  await publishRealtimeFanout('pulpo:state-changes', JSON.stringify(input))
}

export async function publishChatStarted(userId: string, event: ChatStartedEvent): Promise<void> {
  await redis.publish('pulpo:chat-started', JSON.stringify({ userId, ...event }))
}

export async function publishSessionRevocation(userId: string): Promise<void> {
  await redis.publish('pulpo:session-revocations', JSON.stringify({ userId }))
}

export async function requestCancellation(responseId: string): Promise<void> {
  await redis.set(`pulpo:response:${responseId}:cancel`, '1', 'EX', 3_600)
}

export async function isCancellationRequested(responseId: string): Promise<boolean> {
  return (await redis.exists(`pulpo:response:${responseId}:cancel`)) === 1
}
