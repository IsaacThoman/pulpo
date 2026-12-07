import { randomUUID } from 'node:crypto'
import type { Redis } from 'ioredis'
import {
  PHONE_REQUEST_TIMEOUT_MS, phoneRequestSchema,
  type PhoneErrorCode, type PhoneRequest, type PhoneResponse, type PhoneToolName, type PhoneToolSuccessResult,
} from '@pulpo/contracts'
import { createRedis } from '../redis.js'
import { PHONE_RESPONSES_CHANNEL } from '../redis-keys.js'
import { phoneHostConnected, phoneResponseMessageSchema, publishPhoneRequest } from './host.js'

/**
 * The server's side of "This phone". The worker never dials a user's phone: each request is
 * published to Redis, the API process that holds the mobile app's socket emits it there
 * (`phone.request`), and the answer (`phone.response`) comes back the same way.
 */

/** The mobile app that owns the session is not connected, or it stopped answering. */
export class PhoneUnavailableError extends Error {
  constructor(message = 'The user\'s phone is not connected to Pulpo right now') { super(message) }
}

/** The mobile app answered that it could not, or may not, do what was asked. `message` is for the agent. */
export class PhoneRequestError extends Error {
  constructor(readonly code: PhoneErrorCode, message: string) { super(message) }
}

/** Whose phone, and which of its sessions: the realtime room is keyed by both, so an answer can only come from that user's app. */
export interface PhoneSessionRef {
  userId: string
  sessionId: string
}

export interface PhoneCallOptions {
  /** How long to wait for the answer; defaults to PHONE_REQUEST_TIMEOUT_MS. */
  timeoutMs?: number
  confirmationId?: string
  signal?: AbortSignal
}

/** A reply can start before the mobile app has announced its new session; give it this long to show up. */
export const PHONE_CONNECT_WAIT_MS = 10_000
const PHONE_CONNECT_POLL_MS = 500
/**
 * While an answer is awaited, how often the session's presence is checked. An app that went away
 * (its socket closed) fails the call after two misses in a row, instead of after the whole timeout;
 * a socket that reconnects in between is seen again and the call goes on waiting.
 */
export const PHONE_PRESENCE_CHECK_MS = 5_000

/** Whether a mobile app has announced this session within PHONE_HOST_TTL_MS. */
export async function phoneConnected(session: PhoneSessionRef): Promise<boolean> {
  return phoneHostConnected(session.userId, session.sessionId)
}

type PendingCall = { session: PhoneSessionRef; settle: (response: PhoneResponse) => void }
const pendingCalls = new Map<string, PendingCall>()
let responseSubscriber: Promise<Redis> | undefined

function receiveAnswer(message: string): void {
  let value: unknown
  try { value = JSON.parse(message) } catch { return }
  const parsed = phoneResponseMessageSchema.safeParse(value)
  if (!parsed.success) return
  const { userId, response } = parsed.data
  const call = pendingCalls.get(response.id)
  // The API only forwards answers from the session's room, but check the pairing here too.
  if (!call || call.session.userId !== userId || call.session.sessionId !== response.sessionId) return
  call.settle(response)
}

/** One subscriber connection per process, shared by every call. */
function subscribeToAnswers(): Promise<Redis> {
  responseSubscriber ??= (async () => {
    const connection = createRedis()
    connection.on('message', (channel: string, message: string) => {
      if (channel === PHONE_RESPONSES_CHANNEL) receiveAnswer(message)
    })
    try {
      await connection.subscribe(PHONE_RESPONSES_CHANNEL)
    } catch (error) {
      connection.disconnect()
      throw error
    }
    return connection
  })().catch((error: unknown) => {
    responseSubscriber = undefined
    throw error
  })
  return responseSubscriber
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new Error('The request was cancelled')
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortReason(signal)); return }
    const onAbort = () => { clearTimeout(timer); reject(abortReason(signal!)) }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function waitForPhone(session: PhoneSessionRef, signal?: AbortSignal, waitMs = PHONE_CONNECT_WAIT_MS): Promise<void> {
  const deadline = Date.now() + waitMs
  while (!await phoneConnected(session)) {
    if (signal?.aborted) throw abortReason(signal)
    if (Date.now() >= deadline) throw new PhoneUnavailableError()
    await pause(Math.min(PHONE_CONNECT_POLL_MS, Math.max(0, deadline - Date.now())), signal)
  }
}

/**
 * Sends one request to the mobile app that owns the session and returns its validated result.
 * Throws PhoneUnavailableError when no app serves the session or none answers in time, and
 * PhoneRequestError when the app refuses or fails.
 */
export async function phoneCall(
  session: PhoneSessionRef,
  tool: PhoneToolName,
  args: Record<string, unknown>,
  options: PhoneCallOptions = {},
): Promise<PhoneToolSuccessResult> {
  const { signal, timeoutMs = PHONE_REQUEST_TIMEOUT_MS, confirmationId } = options
  const checked = phoneRequestSchema.safeParse({ id: randomUUID(), sessionId: session.sessionId, tool, args, timeoutMs, confirmationId })
  if (!checked.success) {
    throw new PhoneRequestError('invalid_request', `Invalid ${tool} request: ${checked.error.issues[0]?.message ?? 'bad parameters'}`)
  }
  if (signal?.aborted) throw abortReason(signal)
  await waitForPhone(session, signal)
  await subscribeToAnswers()
  if (signal?.aborted) throw abortReason(signal)
  const request: PhoneRequest = checked.data
  const response = await new Promise<PhoneResponse>((resolve, reject) => {
    let settled = false
    let misses = 0
    const finish = () => {
      settled = true
      clearTimeout(timer)
      clearInterval(presence)
      pendingCalls.delete(request.id)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => { finish(); reject(abortReason(signal!)) }
    const timer = setTimeout(() => {
      finish()
      reject(new PhoneUnavailableError('The user\'s phone did not answer in time'))
    }, timeoutMs)
    const presence = setInterval(() => {
      void phoneConnected(session).then((connected) => {
        if (settled) return
        misses = connected ? 0 : misses + 1
        if (misses < 2) return
        finish()
        reject(new PhoneUnavailableError())
      // A Redis hiccup says nothing about the phone.
      }).catch(() => undefined)
    }, PHONE_PRESENCE_CHECK_MS)
    pendingCalls.set(request.id, { session, settle: (answer) => { finish(); resolve(answer) } })
    signal?.addEventListener('abort', onAbort, { once: true })
    publishPhoneRequest(session.userId, request).catch((error: unknown) => { finish(); reject(error) })
  })
  if (!response.ok) throw new PhoneRequestError(response.code, response.message)
  return response.result
}

/** For tests: calls still waiting for an answer. */
export function pendingPhoneCallCount(): number {
  return pendingCalls.size
}
