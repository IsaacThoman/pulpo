import { createServer, type Server as HttpServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { io as connect, type Socket } from 'socket.io-client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  dbSelect: vi.fn(),
}))

vi.mock('../database/client.js', () => ({
  db: {
    select: (...args: unknown[]) => {
      mocks.dbSelect(...args)
      return { from: () => ({ where: () => ({ limit: async () => [] }) }) }
    },
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) }),
  },
}))
vi.mock('../auth/service.js', () => ({
  authenticateSessionToken: async (token: string | undefined) => (
    token ? { id: token.split(':')[0], role: 'user', stateRevision: 1 } : null
  ),
}))
vi.mock('../composer/service.js', () => ({ accessComposer: vi.fn(async () => ({ ok: false })) }))
vi.mock('../responses/service.js', () => ({ toSnapshot: vi.fn() }))

import { createRedis, redis } from '../redis.js'
import { publishResponseEvent, publishStateChange, readResponseEvents } from '../responses/events.js'
import { createSocketServer } from './socket.js'

async function redisAvailable(): Promise<boolean> {
  const probe = createRedis()
  probe.on('error', () => undefined)
  try {
    const result = await Promise.race([
      probe.ping(),
      delay(500).then(() => null),
    ])
    return result === 'PONG'
  } catch {
    return false
  } finally {
    probe.disconnect()
  }
}

const hasRedis = await redisAvailable()

describe.skipIf(!hasRedis)('multi-instance Socket.IO single-owner fanout and ZSET replay', () => {
  const servers: Array<{ http: HttpServer; io: Awaited<ReturnType<typeof createSocketServer>> }> = []
  const clients: Socket[] = []
  const cleanupKeys: string[] = []

  afterEach(async () => {
    for (const client of clients.splice(0)) client.disconnect()
    for (const entry of servers.splice(0)) {
      await new Promise<void>((resolve) => entry.io.close(() => resolve()))
      if (entry.http.listening) await new Promise<void>((resolve) => entry.http.close(() => resolve()))
    }
    if (cleanupKeys.length) {
      await redis.del(...cleanupKeys.splice(0))
    }
    mocks.dbSelect.mockReset()
  })

  async function startInstance() {
    const http = createServer()
    const io = await createSocketServer(http)
    http.listen(0, '127.0.0.1')
    await once(http, 'listening')
    const port = (http.address() as { port: number }).port
    servers.push({ http, io })
    return { http, io, port }
  }

  async function connectClient(port: number, account: string) {
    const socket = connect(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      auth: { sessionToken: `${account}:${'x'.repeat(40)}`, composerSyncEnabled: false },
      reconnection: false,
      timeout: 5000,
    })
    clients.push(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('connect_error', reject)
    })
    return socket
  }

  it('delivers exactly one packet per client across 2 API instances while preserving connectionStateRecovery and isolation', async () => {
    const instanceA = await startInstance()
    const instanceB = await startInstance()
    const owner = `owner-${randomUUID()}`
    const other = `other-${randomUUID()}`
    const chatId = randomUUID()
    const responseId = randomUUID()
    cleanupKeys.push(`pulpo:response:${responseId}:events:z`)

    const clientA = await connectClient(instanceA.port, owner)
    const clientB = await connectClient(instanceB.port, owner)
    const foreignClient = await connectClient(instanceB.port, other)

    const eventsA: unknown[] = []
    const eventsB: unknown[] = []
    const foreignEvents: unknown[] = []
    const revisionsA: unknown[] = []
    const revisionsB: unknown[] = []
    const foreignRevisions: unknown[] = []

    clientA.on('response.event', (ev) => eventsA.push(ev))
    clientB.on('response.event', (ev) => eventsB.push(ev))
    foreignClient.on('response.event', (ev) => foreignEvents.push(ev))
    clientA.on('account.revision', (ev) => revisionsA.push(ev))
    clientB.on('account.revision', (ev) => revisionsB.push(ev))
    foreignClient.on('account.revision', (ev) => foreignRevisions.push(ev))

    // Give both XREADGROUP loops a brief tick to block on the fanout stream.
    await delay(50)

    await publishResponseEvent(
      {
        responseId,
        sequence: 1,
        type: 'response.output_text.delta',
        payload: { delta: 'Hello' },
        emittedAt: new Date().toISOString(),
      },
      { userId: owner, chatId },
    )
    await publishStateChange({ userId: owner, revision: 42 })

    await vi.waitFor(() => {
      expect(eventsA).toHaveLength(1)
      expect(eventsB).toHaveLength(1)
      expect(revisionsA).toHaveLength(1)
      expect(revisionsB).toHaveLength(1)
    }, { timeout: 5000 })

    // Wait briefly to confirm no duplicate packet arrives from the second API instance.
    await delay(150)
    expect(eventsA).toHaveLength(1)
    expect(eventsB).toHaveLength(1)
    expect(revisionsA).toHaveLength(1)
    expect(revisionsB).toHaveLength(1)
    expect(foreignEvents).toHaveLength(0)
    expect(foreignRevisions).toHaveLength(0)

    // Embedded routing metadata must be stripped before reaching clients and must bypass DB ownerFor lookup.
    expect(eventsA[0]).not.toHaveProperty('_userId')
    expect(eventsA[0]).not.toHaveProperty('_chatId')
    expect(mocks.dbSelect).not.toHaveBeenCalled()

    // Verify connectionStateRecovery replays missed events exactly once across 2 instances.
    clientA.io.engine.close()
    await vi.waitFor(() => expect(instanceA.io.of('/').sockets.size).toBe(0), { timeout: 5000 })

    await publishResponseEvent(
      {
        responseId,
        sequence: 2,
        type: 'response.output_text.delta',
        payload: { delta: ' world' },
        emittedAt: new Date().toISOString(),
      },
      { userId: owner, chatId },
    )
    await vi.waitFor(() => expect(eventsB).toHaveLength(2), { timeout: 5000 })

    const reconnected = new Promise<void>((resolve, reject) => {
      clientA.once('connect', resolve)
      clientA.once('connect_error', reject)
    })
    clientA.connect()
    await reconnected
    expect(clientA.recovered).toBe(true)

    await vi.waitFor(() => expect(eventsA).toHaveLength(2), { timeout: 5000 })
    await delay(150)
    expect(eventsA).toHaveLength(2)
    expect(eventsB).toHaveLength(2)
    expect(foreignEvents).toHaveLength(0)

    // Verify O(unseen) sorted-set replay buffer returns only events strictly after afterSequence.
    const unseen = await readResponseEvents(responseId, 1)
    expect(unseen.map((e) => e.sequence)).toEqual([2])
    const caughtUp = await readResponseEvents(responseId, 2)
    expect(caughtUp).toEqual([])
  }, 15_000)
})
