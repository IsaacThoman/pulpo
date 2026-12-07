import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PHONE_HOST_TTL_MS, PHONE_REQUEST_TIMEOUT_MS, type PhoneRequest } from '@pulpo/contracts'

const fake = await vi.hoisted(async () => (await import('../computer/test-redis.js')).createFakeRedis())
vi.mock('../redis.js', () => ({ redis: fake.redis, createRedis: fake.createRedis }))

import { PHONE_REQUESTS_CHANNEL, PHONE_RESPONSES_CHANNEL } from '../redis-keys.js'
import { phoneRoom, publishPhoneResponse, refreshPhoneHost, releasePhoneHost } from './host.js'
import { PHONE_CONNECT_WAIT_MS, PHONE_PRESENCE_CHECK_MS, PhoneRequestError, PhoneUnavailableError, pendingPhoneCallCount, phoneCall, phoneConnected } from './tunnel.js'

const session = { userId: 'user-1', sessionId: '00000000-0000-4000-8000-000000000001' }
const result = { text: 'Battery: 78%', data: { battery: 78 } }
const host = () => refreshPhoneHost(session.userId, 'socket-1', [session.sessionId], [])
function outbound(): { userId: string; request: PhoneRequest }[] {
  return fake.published.filter(({ channel }) => channel === PHONE_REQUESTS_CHANNEL).map(({ message }) => JSON.parse(message))
}
const reply = (request: PhoneRequest, overrides: { userId?: string; id?: string; sessionId?: string } = {}) =>
  publishPhoneResponse(overrides.userId ?? session.userId, { id: request.id, sessionId: request.sessionId, ok: true, result, ...overrides })

beforeEach(() => {
  vi.useFakeTimers()
  fake.published.length = 0
})
afterEach(async () => {
  vi.useRealTimers()
  await releasePhoneHost(session.userId, 'socket-1', [session.sessionId])
  await releasePhoneHost(session.userId, 'socket-2', [session.sessionId])
  expect(pendingPhoneCallCount()).toBe(0)
})

describe('phone presence', () => {
  it('isolates users, keeps multiple claims, and expires stale sockets', async () => {
    expect(phoneRoom(session.userId, session.sessionId)).not.toBe(phoneRoom('user-2', session.sessionId))
    await host()
    await refreshPhoneHost(session.userId, 'socket-2', [session.sessionId], [])
    expect(await phoneConnected({ ...session, userId: 'user-2' })).toBe(false)
    await releasePhoneHost(session.userId, 'socket-1', [session.sessionId])
    expect(await phoneConnected(session)).toBe(true)
    await refreshPhoneHost(session.userId, 'socket-2', [], [session.sessionId])
    expect(await phoneConnected(session)).toBe(false)
    await host()
    await vi.advanceTimersByTimeAsync(PHONE_HOST_TTL_MS)
    expect(await phoneConnected(session)).toBe(false)
  })
})

describe('phoneCall', () => {
  it('sends a validated request with its confirmation and accepts only the matching answer', async () => {
    await host()
    const call = phoneCall(session, 'calendar_delete_event', { eventId: '42' }, { confirmationId: 'confirm' })
    await vi.advanceTimersByTimeAsync(0)
    const { userId, request } = outbound()[0]!
    expect(userId).toBe(session.userId)
    expect(request).toMatchObject({
      sessionId: session.sessionId, tool: 'calendar_delete_event', args: { eventId: '42' },
      timeoutMs: PHONE_REQUEST_TIMEOUT_MS, confirmationId: 'confirm',
    })
    await reply(request, { id: randomUUID() })
    await reply(request, { userId: 'user-2' })
    await reply(request, { sessionId: randomUUID() })
    await fake.redis.publish(PHONE_RESPONSES_CHANNEL, 'invalid JSON')
    await fake.redis.publish(PHONE_RESPONSES_CHANNEL, JSON.stringify({
      userId, response: { id: request.id, sessionId: request.sessionId, ok: true, result: { text: 123 } },
    }))
    expect(pendingPhoneCallCount()).toBe(1)
    await reply(request)
    await expect(call).resolves.toEqual(result)
  })

  it('returns a structured device refusal', async () => {
    await host()
    const call = phoneCall(session, 'location_get', {})
    const rejected = expect(call).rejects.toMatchObject({ code: 'device_locked', message: 'Unlock your phone' })
    await vi.advanceTimersByTimeAsync(0)
    const { id, sessionId } = outbound()[0]!.request
    await publishPhoneResponse(session.userId, { id, sessionId, ok: false, code: 'device_locked', message: 'Unlock your phone' })
    await rejected
    await expect(call).rejects.toBeInstanceOf(PhoneRequestError)
  })

  it('rejects invalid envelopes and stops on cancellation', async () => {
    await expect(phoneCall(session, 'device_status', {}, { timeoutMs: 0 })).rejects.toMatchObject({ code: 'invalid_request' })
    const connecting = new AbortController()
    const duringConnect = expect(phoneCall(session, 'device_status', {}, { signal: connecting.signal })).rejects.toBe('cancelled')
    connecting.abort('cancelled')
    await duringConnect
    expect(outbound()).toHaveLength(0)

    await host()
    const waiting = new AbortController()
    const duringRequest = expect(phoneCall(session, 'device_status', {}, { signal: waiting.signal })).rejects.toBe('cancelled')
    await vi.advanceTimersByTimeAsync(0)
    expect(outbound()).toHaveLength(1)
    waiting.abort('cancelled')
    await duringRequest
  })

  it('waits for a late host and times out when the phone does not respond', async () => {
    const call = phoneCall(session, 'device_status', {}, { timeoutMs: 100 })
    const rejected = expect(call).rejects.toThrow('did not answer in time')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(outbound()).toHaveLength(0)
    await host()
    await vi.advanceTimersByTimeAsync(600)
    expect(outbound()[0]?.request.timeoutMs).toBe(100)
    await rejected
  })

  it('fails if there is no host or two consecutive presence checks miss', async () => {
    const noHost = expect(phoneCall(session, 'device_status', {})).rejects.toBeInstanceOf(PhoneUnavailableError)
    await vi.advanceTimersByTimeAsync(PHONE_CONNECT_WAIT_MS)
    await noHost
    expect(outbound()).toHaveLength(0)

    await host()
    const disconnected = expect(phoneCall(session, 'device_status', {})).rejects.toBeInstanceOf(PhoneUnavailableError)
    await vi.advanceTimersByTimeAsync(0)
    await releasePhoneHost(session.userId, 'socket-1', [session.sessionId])
    await vi.advanceTimersByTimeAsync(PHONE_PRESENCE_CHECK_MS)
    expect(pendingPhoneCallCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(PHONE_PRESENCE_CHECK_MS)
    await disconnected
  })
})
