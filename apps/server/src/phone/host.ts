import { z } from 'zod'
import { PHONE_HOST_TTL_MS, phoneRequestSchema, phoneResponseSchema, type PhoneRequest, type PhoneResponse } from '@pulpo/contracts'
import { redis } from '../redis.js'
import { PHONE_REQUESTS_CHANNEL, PHONE_RESPONSES_CHANNEL, phoneHostKey } from '../redis-keys.js'

/**
 * The API side of "This phone": which sockets host which sessions, and the Redis messages that
 * carry requests to them and answers back to the worker.
 */

/** Keyed by the authenticated user, so only that user's own mobile app hears a request or may answer it. */
export const phoneRoom = (userId: string, sessionId: string) => `phone:${userId}:${sessionId}`

export const phoneRequestMessageSchema = z.object({ userId: z.string().min(1), request: phoneRequestSchema })
export const phoneResponseMessageSchema = z.object({ userId: z.string().min(1), response: phoneResponseSchema })

export function publishPhoneRequest(userId: string, request: PhoneRequest): Promise<number> {
  return redis.publish(PHONE_REQUESTS_CHANNEL, JSON.stringify({ userId, request }))
}

export function publishPhoneResponse(userId: string, response: PhoneResponse): Promise<number> {
  return redis.publish(PHONE_RESPONSES_CHANNEL, JSON.stringify({ userId, response }))
}

/** Records that this socket serves `sessionIds` (and no longer serves `removed`) for another TTL. */
export async function refreshPhoneHost(userId: string, socketId: string, sessionIds: string[], removed: string[], now = Date.now()): Promise<void> {
  if (!sessionIds.length && !removed.length) return
  const pipeline = redis.pipeline()
  for (const sessionId of sessionIds) {
    const key = phoneHostKey(userId, sessionId)
    pipeline.zadd(key, now + PHONE_HOST_TTL_MS, socketId)
    pipeline.zremrangebyscore(key, '-inf', now)
    pipeline.pexpire(key, PHONE_HOST_TTL_MS)
  }
  for (const sessionId of removed) pipeline.zrem(phoneHostKey(userId, sessionId), socketId)
  await pipeline.exec()
}

/** Forgets only this socket's claim: another socket (or API instance) may host the same session. */
export async function releasePhoneHost(userId: string, socketId: string, sessionIds: string[]): Promise<void> {
  if (!sessionIds.length) return
  const pipeline = redis.pipeline()
  for (const sessionId of sessionIds) pipeline.zrem(phoneHostKey(userId, sessionId), socketId)
  await pipeline.exec()
}

export async function phoneHostConnected(userId: string, sessionId: string, now = Date.now()): Promise<boolean> {
  return await redis.zcount(phoneHostKey(userId, sessionId), `(${now}`, '+inf') > 0
}
