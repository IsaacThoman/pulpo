// From the repository root with contracts and client-core built, run on both revisions.
// Copy just this test onto a baseline checkout that predates it.
// PULPO_BENCH_RECONNECT=1 npm test -w apps/server -- scripts/reconnect.test.ts --reporter=verbose --silent=false
// The measured interval starts after reconnect, with the downlink capped at 512 kbit/s,
// and ends once the sync acknowledgement and final subscription sequence both arrive.
// The transport, handlers, Redis decoding, snapshot conversion and reducers are real.
// All state is synthetic. Only loopback connections are opened.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect, createServer as createProxy, type Server, type Socket } from 'node:net'
import { io } from 'socket.io-client'
import { expect, it, onTestFinished, vi } from 'vitest'
import {
  applyResponseEventToSnapshot, mergeResponseSnapshots, syncResultSchema,
  type ResponseEvent, type ResponseSnapshot,
} from '@pulpo/contracts'
import * as web from '../../web/src/features/chat/response-sync.js'
import * as mobile from '../../mobile/src/providers/realtimeSync.js'
import { createSocketServer } from '../src/realtime/socket.js'
import { toSnapshot, type SnapshotResponseRow } from '../src/responses/service.js'

const mocks = vi.hoisted(() => ({ select: vi.fn(), pipeline: vi.fn() }))
vi.mock('../src/database/client.js', () => ({ db: { select: mocks.select } }))
vi.mock('../src/redis.js', () => ({
  redis: { zrangebyscore() {}, pipeline: mocks.pipeline },
  createRedis: () => ({ subscribe() {}, disconnect() {}, on() {} }),
}))
vi.mock('@socket.io/redis-streams-adapter', () => ({ createAdapter: () => undefined }))
vi.mock('../src/jobs.js', () => ({}))
vi.mock('../src/auth/service.js', () => ({ authenticateSessionToken: async () => ({ id: 'owner', role: 'user' }) }))
vi.mock('../src/composer/service.js', () => ({ accessComposer: vi.fn() }))

const id = '01955224-6536-7798-aee7-d73f129efede'
const cursor = 100
const itemId = 'msg_' + id
const stamp = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 50)
const parts = Array.from({ length: 400 }, (_, i) => ('Row ' + i + ' in the report shows an increase in sales. ').slice(i % 15, i % 15 + 8))
const type = 'response.output_text.delta'
const history = parts.map((delta, i) => JSON.stringify({
  responseId: id, sequence: i + 1, type,
  payload: { type, item_id: itemId, output_index: 0, content_index: 0, delta },
  emittedAt: stamp(i + 1), requestReceivedAt: stamp(-10), firstReplyTextAt: stamp(1),
}))
function row(sequence: number) {
  return {
    id, status: 'in_progress' as const, lastSequence: sequence, updatedAt: stamp(sequence),
    requestReceivedAt: stamp(-10), firstReplyTextAt: stamp(1), usage: null, error: null,
    output: [{ id: itemId, type: 'message', role: 'assistant', status: 'in_progress',
      content: [{ type: 'output_text', text: parts.slice(0, sequence).join(''), annotations: [] }] }],
  }
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as { port: number }).port
}

function storage(checkpoint: SnapshotResponseRow | undefined, replay: string[], onRead?: () => void) {
  vi.clearAllMocks()
  mocks.select.mockImplementation((fields) => ({
    from() { return this },
    innerJoin() { return this },
    where() {
      const rows = fields?.revision ? [{ revision: 1 }]
        : !checkpoint ? [] : fields?.response ? [{ response: checkpoint }] : [checkpoint]
      return Object.assign(rows, { limit: () => rows })
    },
  }))
  mocks.pipeline.mockImplementation(() => {
    let entries: string[]
    return {
      zrangebyscore(_key: string, after: string) { entries = replay.slice(Number(after.slice(1))) },
      zcard() {},
      exec: async () => {
        onRead?.()
        return [[null, entries], [null, replay.length]]
      },
    }
  })
}

const slow = process.env.PULPO_BENCH_RECONNECT === '1'
it('catches up both replies after a dropped transport with a checkpoint 15 events behind', async () => {
  storage(row(385), history)
  const http = createServer()
  const server = await createSocketServer(http)
  const target = await listen(http)
  let bytes = 0
  let measuring = false
  let transport: Socket
  const proxy = createProxy((front) => {
    transport = front
    const back = connect(target, '127.0.0.1')
    front.pipe(back)
    front.on('close', () => back.destroy())
    back.on('close', () => front.destroy())
    front.on('error', () => back.destroy())
    back.on('error', () => front.destroy())
    let due = 0
    back.on('data', (chunk: Buffer) => {
      if (measuring) bytes += chunk.length
      if (!measuring || !slow) return front.write(chunk)
      due = Math.max(due, performance.now()) + chunk.length * 1000 / 64_000
      setTimeout(() => { if (!front.destroyed) front.write(chunk) }, Math.ceil(due - performance.now()))
    })
  })
  const port = await listen(proxy)
  const client = io('http://127.0.0.1:' + port, { transports: ['websocket'], reconnection: false, auth: { composerSyncEnabled: false } })
  try {
    await once(client, 'connect')
    const dropped = once(client, 'disconnect')
    transport!.destroy()
    await dropped
    client.connect()
    await once(client, 'connect')
    expect(client.recovered).toBe(false)

    const events: ResponseEvent[] = []
    const snapshots: ResponseSnapshot[] = []
    const subscribed = new Promise<void>((resolve) => {
      client.on('response.event', (event) => {
        events.push(event)
        if (event.sequence === history.length) resolve()
      })
      client.on('response.snapshot', (snapshot) => {
        snapshots.push(snapshot)
        if (snapshot.sequence === history.length) resolve()
      })
    })
    measuring = true
    const start = performance.now()
    const sync = client.timeout(10_000).emitWithAck('client.sync', {
      tabId: 'synthetic', accountRevision: 1, responseCursors: { [id]: cursor },
    })
    client.emit('response.subscribe', { responseId: id, afterSequence: cursor })
    const [reply] = await Promise.all([sync, subscribed])
    const elapsed = performance.now() - start
    measuring = false
    const result = syncResultSchema.parse(reply)
    expect(server.of('/').adapter.rooms.get('response:' + id)?.has(client.id!)).toBe(true)
    for (const response of [result, { events, snapshots }]) {
      for (const consumer of [web, mobile]) {
        let state = toSnapshot(row(cursor))
        let pending = response.events
        const flush = () => {
          const batch = consumer.takeContiguousResponseEvents(pending, state.sequence)
          pending = batch.pending
          state = consumer.coalesceResponseEvents(batch.ready).reduce(applyResponseEventToSnapshot, state)
        }
        if (consumer === web) flush()
        for (const snapshot of response.snapshots) state = mergeResponseSnapshots(state, snapshot)
        flush()
        assert.equal(pending.length, 0)
        assert.deepEqual(state, toSnapshot(row(history.length)))
      }
      if (!slow) {
        expect(response.snapshots).toHaveLength(1)
        expect(response.events).toHaveLength(0)
      }
    }
    if (slow) console.log({ bytes, ms: Math.round(elapsed), syncEvents: result.events.length, subscriptionEvents: events.length })
  } finally {
    client.disconnect()
    proxy.close()
    await server.close()
  }
}, 15_000)

async function session() {
  const http = createServer()
  const server = await createSocketServer(http)
  const port = await listen(http)
  const client = io('http://127.0.0.1:' + port, { transports: ['websocket'], auth: { composerSyncEnabled: false } })
  onTestFinished(async () => {
    client.disconnect()
    await server.close()
  })
  await once(client, 'connect')
  return { server, client }
}

const request = { tabId: 'test', accountRevision: 1, responseCursors: { [id]: cursor } }
const replace = (index: number, patch: Partial<ResponseEvent>) => history.map((value, i) =>
  i === index ? JSON.stringify({ ...JSON.parse(value), ...patch }) : value)
const large = row(385)
large.output[0]!.content[0]!.text = '🦑'.repeat(12_000) + large.output[0]!.content[0]!.text

it.skipIf(slow).each<[string, SnapshotResponseRow, string[]]>([
  ['short gap', row(125), history.slice(0, 130)],
  ['gap before checkpoint', row(385), history.filter((_, i) => i !== 155)],
  ['duplicate after checkpoint', row(385), replace(395, { sequence: 395 })],
  ['tool', row(385), replace(180, { type: 'pulpo.agent.tool.delta' })],
  ['terminal event', row(385), replace(399, { type: 'response.completed' })],
  ['unprojected response', row(385), replace(205, { payload: { ...JSON.parse(history[205]!).payload, response: { output: [] } } })],
  ['different target', row(385), replace(220, { payload: { item_id: 'other', content_index: 0, delta: 'x' } })],
  ['absent output', { ...row(385), output: [] }, history],
  ['incomplete text', { ...row(385), output: row(383).output }, history],
  ['timing not persisted', { ...row(385), firstReplyTextAt: null }, history],
  ['stale checkpoint', row(105), history],
  ['checkpoint behind cursor', row(97), history],
  ['checkpoint beyond Redis', row(401), history],
  ['expensive snapshot', large, history],
  ['terminal row', { ...row(400), status: 'completed' }, history],
])('preserves ordinary event replay for %s', async (_, checkpoint, replay) => {
  storage(checkpoint, replay)
  const { client } = await session()
  const expected = replay.slice(cursor).map((value) => JSON.parse(value))
  const events: ResponseEvent[] = []
  const snapshots: ResponseSnapshot[] = []
  client.on('response.event', (event) => events.push(event))
  client.on('response.snapshot', (snapshot) => snapshots.push(snapshot))
  client.emit('response.subscribe', { responseId: id, afterSequence: cursor })
  const sync = await client.emitWithAck('client.sync', request)
  expect(sync.snapshots).toEqual([])
  expect(sync.events).toEqual(expected)
  const terminal = checkpoint.status === 'completed'
  await vi.waitFor(() => expect(terminal ? snapshots.length : events.length).toBe(terminal ? 1 : expected.length))
  expect(events).toEqual(expected)
  expect(snapshots).toEqual(terminal ? [toSnapshot(checkpoint)] : [])
  if (expected.length < 64) expect(mocks.select).toHaveBeenCalledTimes(3)
})

it.skipIf(slow)('reads only authorized replay and joins before a racing live delta', async () => {
  storage(undefined, history)
  const { server, client } = await session()
  client.emit('response.subscribe', { responseId: id, afterSequence: cursor })
  const sync = await client.emitWithAck('client.sync', request)
  expect(sync).toMatchObject({ snapshots: [], events: [] })
  expect(mocks.pipeline).not.toHaveBeenCalled()
  expect(server.of('/').adapter.rooms.has('response:' + id)).toBe(false)

  const live = { ...JSON.parse(history.at(-1)!), sequence: 401, emittedAt: stamp(401).toISOString() }
  storage(row(385), history, () => server.to('response:' + id).emit('response.event', live))
  const pending: ResponseEvent[] = []
  client.on('response.event', (event) => pending.push(event))
  const done = once(client, 'response.snapshot')
  client.emit('response.subscribe', { responseId: id, afterSequence: cursor })
  const [snapshot] = await done
  expect(pending).toEqual([live])
  for (const consumer of [web, mobile]) {
    const queued = consumer.takeContiguousResponseEvents(pending, cursor)
    const { ready } = consumer.takeContiguousResponseEvents(queued.pending, snapshot.sequence)
    const final = ready.reduce(applyResponseEventToSnapshot, snapshot)
    expect(final).toEqual(applyResponseEventToSnapshot(toSnapshot(row(400)), live))
  }
})

it.skipIf(slow)('keeps mandatory snapshots for missing or over-limit replay history', async () => {
  const { client } = await session()
  for (const count of [0, 2_001]) {
    const replay = Array.from({ length: cursor + count }, (_, i) =>
      JSON.stringify({ ...JSON.parse(history[0]!), sequence: i + 1 }))
    const checkpoint = row(Math.max(400, replay.length))
    storage(checkpoint, replay)
    const subscribed = once(client, 'response.snapshot')
    client.emit('response.subscribe', { responseId: id, afterSequence: cursor })
    const sync = await client.emitWithAck('client.sync', request)
    expect(sync.events).toEqual([])
    expect(sync.snapshots).toEqual([toSnapshot(checkpoint)])
    expect((await subscribed)[0]).toEqual(sync.snapshots[0])
  }
})
