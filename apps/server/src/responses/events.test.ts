import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResponseEvent, ResponseSnapshot } from '@pulpo/contracts'

const mocks = vi.hoisted(() => ({
  saved: null as Date | null,
  returning: vi.fn(),
  set: vi.fn(),
  publish: vi.fn(),
  zadd: vi.fn(),
  zremrangebyrank: vi.fn(),
  expire: vi.fn(),
  events: [] as string[],
  snapshots: [] as string[],
  pipelines: [] as Array<{ commands: string[]; execCount: number }>,
  execHook: null as null | ((commands: string[]) => Promise<void> | void),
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
    const commands: string[] = []
    const record = { commands, execCount: 0 }
    mocks.pipelines.push(record)
    return {
      zadd: (...args: unknown[]) => { commands.push('zadd'); mocks.zadd(...args) },
      zremrangebyrank: (...args: unknown[]) => { commands.push('zremrangebyrank'); mocks.zremrangebyrank(...args) },
      zrangebyscore: (...args: unknown[]) => { commands.push('zrangebyscore'); queued.push(() => mocks.zrangebyscore(...args)) },
      zcard: (...args: unknown[]) => { commands.push('zcard'); queued.push(() => mocks.zcard(...args)) },
      xadd: (_stream: string, ...args: string[]) => {
        commands.push('xadd')
        const channelIndex = args.indexOf('channel')
        const payloadIndex = args.indexOf('payload')
        const channel = channelIndex >= 0 ? args[channelIndex + 1] : undefined
        const payload = payloadIndex >= 0 ? args[payloadIndex + 1] : undefined
        if (channel === 'pulpo:response-events' && payload !== undefined) mocks.events.push(payload)
        if (channel === 'pulpo:response-snapshots' && payload !== undefined) mocks.snapshots.push(payload)
      },
      expire: (...args: unknown[]) => { commands.push('expire'); mocks.expire(...args) },
      publish: (...args: unknown[]) => { commands.push('publish'); mocks.publish(...args) },
      exec: async () => {
        record.execCount += 1
        if (mocks.execHook) await mocks.execHook(commands)
        return queued.map((fn) => [null, fn()])
      },
    }
  },
} }))
vi.mock('../config.js', () => ({ getConfig: () => ({ RESPONSE_EVENT_RETENTION_SECONDS: 3600 }) }))
const { createResponseEventPublisher, publishResponseEvent, publishSnapshot, readResponseEvents } = await import('./events.js')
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
  mocks.pipelines = []
  mocks.execHook = null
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

describe('adaptive pipelining and Redis command elimination', () => {
  it('dispatches the first event immediately and coalesces events arriving while a pipeline is in-flight in order', async () => {
    const gates: Array<() => void> = []
    mocks.execHook = () => new Promise<void>((resolve) => { gates.push(resolve) })

    const publish = createResponseEventPublisher({ id: 'response-1', origin: 'web', userId: 'u1', chatId: 'c1' })
    await publish(event('response.output_text.delta', { delta: '1' }, 1))
    // First event dispatched immediately into its own pipeline (0ms added latency).
    expect(mocks.pipelines).toHaveLength(1)
    expect(mocks.pipelines[0]!.commands).toEqual(['zadd', 'xadd', 'expire'])

    // Events 2, 3, 4 arrive while pipeline #1 is still in-flight.
    await publish(event('response.output_text.delta', { delta: '2' }, 2))
    await publish(event('response.output_text.delta', { delta: '3' }, 3))
    await publish(event('response.output_text.delta', { delta: '4' }, 4))
    expect(mocks.pipelines).toHaveLength(1)

    let flushed = false
    const flushPromise = publish.flush({ terminal: true }).then(() => { flushed = true })
    await Promise.resolve()
    expect(flushed).toBe(false)

    // Completing pipeline #1 immediately dispatches events 2..4 in ONE combined pipeline (including terminal expire).
    gates.shift()!()
    await vi.waitFor(() => expect(mocks.pipelines).toHaveLength(2))
    expect(mocks.pipelines[1]!.commands).toEqual(['zadd', 'xadd', 'zadd', 'xadd', 'zadd', 'xadd', 'expire'])
    expect(flushed).toBe(false)

    gates.shift()!()
    await flushPromise
    expect(flushed).toBe(true)
    expect(mocks.events.map((raw) => (JSON.parse(raw) as ResponseEvent).sequence)).toEqual([1, 2, 3, 4])
    // Non-API origin skips live Pub/Sub completely.
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it('publishes to live Pub/Sub channel for API origin and default publishResponseEvent callers', async () => {
    const apiPublish = createResponseEventPublisher({ id: 'response-1', origin: 'api' })
    await apiPublish(event('response.output_text.delta', { delta: 'a' }, 1))
    await apiPublish.flush()
    expect(mocks.publish).toHaveBeenCalledTimes(1)

    mocks.publish.mockClear()
    await publishResponseEvent(event('response.output_text.delta', { delta: 'b' }, 2))
    expect(mocks.publish).toHaveBeenCalledTimes(1)

    mocks.publish.mockClear()
    await publishResponseEvent(event('response.output_text.delta', { delta: 'c' }, 3), undefined, { publishLive: false })
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it('throttles EXPIRE and ZREMRANGEBYRANK and runs them on flush when needed', async () => {
    const publish = createResponseEventPublisher({ id: 'response-1', origin: 'web' })
    for (const sequence of [1, 2, 3, 255, 256, 257]) {
      await publish(event('response.output_text.delta', { delta: String(sequence) }, sequence))
      await publish.flush()
    }
    // EXPIRE only on sequence 1 and sequence 256; never ZREMRANGEBYRANK below 10,000.
    expect(mocks.expire).toHaveBeenCalledTimes(2)
    expect(mocks.zremrangebyrank).not.toHaveBeenCalled()

    // Terminal flush after sequence 257 refreshes EXPIRE once.
    await publish.flush({ terminal: true })
    expect(mocks.expire).toHaveBeenCalledTimes(3)

    // Above MAX_REPLAY_EVENTS (10_000): trim at multiples of 128 and on flush.
    await publish(event('response.output_text.delta', { delta: 'hi' }, 10_005))
    expect(mocks.zremrangebyrank).not.toHaveBeenCalled()
    await publish.flush()
    expect(mocks.zremrangebyrank).toHaveBeenCalledTimes(1)
    // Subsequent flush with no new >10_000 events does not trim again.
    await publish.flush()
    expect(mocks.zremrangebyrank).toHaveBeenCalledTimes(1)

    // Multiple of 128 above 10_000 trims inline without waiting for flush.
    await publish(event('response.output_text.delta', { delta: 'trim' }, 10_112))
    await publish.flush()
    expect(mocks.zremrangebyrank).toHaveBeenCalledTimes(2)
  })

  it('applies backpressure when the pending queue reaches 64 events', async () => {
    const gates: Array<() => void> = []
    mocks.execHook = () => new Promise<void>((resolve) => { gates.push(resolve) })

    const publish = createResponseEventPublisher({ id: 'response-1', origin: 'web' })
    // Event 1 goes in-flight; events 2..65 fill the 64-event pending queue without blocking.
    for (let seq = 1; seq <= 65; seq += 1) {
      await publish(event('response.output_text.delta', { delta: String(seq) }, seq))
    }
    expect(mocks.pipelines).toHaveLength(1)

    // Event 66 blocks on backpressure until the in-flight drain finishes.
    let accepted66 = false
    const p66 = publish(event('response.output_text.delta', { delta: '66' }, 66)).then(() => { accepted66 = true })
    await Promise.resolve()
    expect(accepted66).toBe(false)

    // Release batch 1 (seq 1) and batch 2 (seq 2..65).
    gates.shift()!()
    await vi.waitFor(() => expect(gates).toHaveLength(1))
    gates.shift()!()
    await p66
    expect(accepted66).toBe(true)

    await vi.waitFor(() => expect(gates).toHaveLength(1))
    gates.shift()!()
    await publish.flush()
    expect(mocks.events).toHaveLength(66)
  })
})
