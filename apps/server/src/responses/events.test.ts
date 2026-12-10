import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResponseEvent, ResponseSnapshot } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  saved: null as Date | null,
  returning: vi.fn(),
  set: vi.fn(),
  publish: vi.fn(),
  events: [] as string[],
  snapshots: [] as string[],
  xrange: vi.fn(),
  zrangebyscore: vi.fn(),
  zcard: vi.fn(),
}))
vi.mock('../database/client.js', () => ({ db: { update: () => ({ set: mocks.set }) } }))
vi.mock('../redis.js', () => ({ redis: {
  publish: mocks.publish,
  xrange: mocks.xrange,
  zrangebyscore: mocks.zrangebyscore,
  pipeline: () => {
    const queued: Array<() => unknown> = []
    return {
      zadd: vi.fn(),
      zremrangebyrank: vi.fn(),
      zrangebyscore: (...args: unknown[]) => { queued.push(() => mocks.zrangebyscore(...args)) },
      zcard: (...args: unknown[]) => { queued.push(() => mocks.zcard(...args)) },
      xadd: (_stream: string, ...args: string[]) => {
        const channelIndex = args.indexOf('channel')
        const payloadIndex = args.indexOf('payload')
        const channel = channelIndex >= 0 ? args[channelIndex + 1] : undefined
        const payload = payloadIndex >= 0 ? args[payloadIndex + 1] : undefined
        if (channel === 'pulpo:response-events' && payload !== undefined) mocks.events.push(payload)
        if (channel === 'pulpo:response-snapshots' && payload !== undefined) mocks.snapshots.push(payload)
      },
      expire: vi.fn(),
      publish: mocks.publish,
      exec: async () => queued.map((fn) => [null, fn()]),
    }
  },
} }))
vi.mock('../config.js', () => ({ getConfig: () => ({ RESPONSE_EVENT_RETENTION_SECONDS: 3600 }) }))
const { createResponseEventPublisher, publishSnapshot, readResponseEvents } = await import('./events.js')
const at = (seconds: number) => new Date(Date.UTC(2026, 8, 6, 0, 0, seconds))
const event = (type: string, payload: unknown, seconds: number): ResponseEvent => ({
  responseId: 'response-1', sequence: seconds, type, payload, emittedAt: at(seconds).toISOString(),
})

describe('response event replay', () => {
  const entry = (sequence: number, fields?: string[]) => [`${sequence}-0`, fields ?? [
    'sequence', String(sequence), 'event', JSON.stringify(event('response.output_text.delta', { delta: 'text' }, sequence)),
  ]]

  it('reads O(unseen) events directly from the sorted set when present and skips legacy stream fallback', async () => {
    mocks.zrangebyscore.mockReturnValue([
      JSON.stringify(event('response.output_text.delta', { delta: 'a' }, 3)),
      JSON.stringify(event('response.output_text.delta', { delta: 'b' }, 4)),
    ])
    mocks.zcard.mockReturnValue(4)
    const result = await readResponseEvents('response-1', 2)
    expect(result.map((value) => value.sequence)).toEqual([3, 4])
    expect(mocks.zrangebyscore).toHaveBeenCalledWith('pulpo:response:response-1:events:z', '(2', '+inf', 'LIMIT', 0, 10_000)
    expect(mocks.xrange).not.toHaveBeenCalled()
  })

  it('skips legacy stream fallback when caught up on a sorted set replay buffer', async () => {
    mocks.zrangebyscore.mockReturnValue([])
    mocks.zcard.mockReturnValue(4)
    expect(await readResponseEvents('response-1', 4)).toEqual([])
    expect(mocks.xrange).not.toHaveBeenCalled()
  })

  it('falls back to legacy stream replay when sorted set is absent and skips acknowledged payloads', async () => {
    mocks.zrangebyscore.mockReturnValue([])
    mocks.zcard.mockReturnValue(0)
    mocks.xrange.mockResolvedValue([
      entry(1, ['event', 'invalid old JSON', 'sequence', '1']),
      // The acknowledged sequence itself is also skipped before decoding.
      entry(2, ['sequence', '2', 'event', 'invalid acknowledged JSON']),
      entry(3), entry(4),
    ])
    const result = await readResponseEvents('response-1', 2)
    expect(result.map((value) => value.sequence)).toEqual([3, 4])
    expect(mocks.xrange).toHaveBeenCalledWith('pulpo:response:response-1:events', '-', '+', 'COUNT', 10_000)
  })

  it('falls back to payload sequences for missing, noncanonical and unsafe stored sequences', async () => {
    mocks.zrangebyscore.mockReturnValue([])
    mocks.zcard.mockReturnValue(0)
    const serialized = JSON.stringify(event('test', {}, 3))
    mocks.xrange.mockResolvedValue([
      entry(1, ['event', serialized]),
      ...['', '-1', '1.5', '01', 'NaN', '9007199254740992'].map((value) => entry(1, ['sequence', value, 'event', serialized])),
      entry(2, ['sequence', '4', 'event', JSON.stringify(event('test', {}, 1))]),
    ])
    expect(await readResponseEvents('response-1', 2)).toHaveLength(7)
  })

  it('retains JSON errors for relevant entries and legacy entries without a valid sequence', async () => {
    mocks.zrangebyscore.mockReturnValue([])
    mocks.zcard.mockReturnValue(0)
    mocks.xrange.mockResolvedValue([entry(3, ['sequence', '3', 'event', 'invalid JSON'])])
    await expect(readResponseEvents('response-1', 2)).rejects.toBeInstanceOf(SyntaxError)
    mocks.xrange.mockResolvedValue([entry(1, ['event', 'invalid JSON'])])
    await expect(readResponseEvents('response-1', 2)).rejects.toBeInstanceOf(SyntaxError)
  })

  it('handles empty streams and absent or null event payloads', async () => {
    mocks.zrangebyscore.mockReturnValue([])
    mocks.zcard.mockReturnValue(0)
    mocks.xrange.mockResolvedValue([])
    expect(await readResponseEvents('response-1', 0)).toEqual([])
    mocks.xrange.mockResolvedValue([entry(1, ['sequence', '1']), entry(2, ['event', 'null'])])
    expect(await readResponseEvents('response-1', 0)).toEqual([])
  })
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.events = []
  mocks.snapshots = []
  mocks.saved = null
  mocks.zrangebyscore.mockReturnValue([])
  mocks.zcard.mockReturnValue(0)
  mocks.returning.mockImplementation(() => [{ firstReplyTextAt: mocks.saved ?? at(10) }])
  mocks.set.mockReturnValue({ where: () => ({ returning: mocks.returning }) })
})

describe('server reply timing publication', () => {
  it('the shared publisher persists once and carries timing on subsequent tokens', async () => {
    const publish = createResponseEventPublisher({ id: 'response-1', requestReceivedAt: at(0) })
    await publish(event('response.reasoning_summary_text.delta', { delta: 'Thinking' }, 3))
    await publish(event('pulpo.agent.tool.started', { tool: 'shell' }, 6))
    expect(mocks.set).not.toHaveBeenCalled()
    await publish(event('response.output_text.delta', { delta: 'Hello' }, 10))
    await publish(event('response.output_text.delta', { delta: ' world' }, 15))
    expect(mocks.set).toHaveBeenCalledTimes(1)
    expect(JSON.parse(mocks.events.at(-1)!)).toMatchObject({ requestReceivedAt: at(0).toISOString(), firstReplyTextAt: at(10).toISOString() })
  })

  it('preserves timestamps after worker recovery or provider fallback', async () => {
    const publish = createResponseEventPublisher({ id: 'response-1', requestReceivedAt: at(0), firstReplyTextAt: at(10) })
    await publish(event('response.output_text.delta', { delta: 'More' }, 25))
    expect(mocks.set).not.toHaveBeenCalled()
    expect(JSON.parse(mocks.events[0]!)).toMatchObject({ firstReplyTextAt: at(10).toISOString() })
  })

  it('records final-output-only events before publishing', async () => {
    const publish = createResponseEventPublisher({ id: 'response-1', requestReceivedAt: at(0) })
    await publish(event('response.completed', { response: { output: [{ type: 'message', content: 'Hello' }] } }, 10))
    expect(mocks.set).toHaveBeenCalledTimes(1)
    expect(JSON.parse(mocks.events[0]!)).toMatchObject({ firstReplyTextAt: at(10).toISOString() })
  })

  it('records snapshot-only reply text and leaves legacy snapshots untouched', async () => {
    const snapshot: ResponseSnapshot = {
      responseId: 'response-1', sequence: 1, status: 'completed', output: [{ type: 'message', content: 'Hello' }],
      usage: null, error: null, requestReceivedAt: at(0).toISOString(), updatedAt: at(15).toISOString(),
    }
    await publishSnapshot(snapshot)
    expect(JSON.parse(mocks.snapshots[0]!)).toMatchObject({ firstReplyTextAt: at(10).toISOString() })
    await publishSnapshot({ ...snapshot, requestReceivedAt: null })
    expect(mocks.set).toHaveBeenCalledTimes(1)
  })
})
