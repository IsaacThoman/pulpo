import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { createLivePubSub } from './live-pubsub.js'

function fakeConnection() {
  const emitter = new EventEmitter()
  const subscribe = vi.fn(async (_channel: string) => 1)
  const unsubscribe = vi.fn(async (_channel: string) => 0)
  const disconnect = vi.fn()
  return Object.assign(emitter, { subscribe, unsubscribe, disconnect })
}

describe('live-pubsub multiplexer', () => {
  it('shares one Redis connection and reference-counts SUBSCRIBE / UNSUBSCRIBE across concurrent subscribers', async () => {
    const conn = fakeConnection()
    const createConnection = vi.fn(() => conn)
    const pubsub = createLivePubSub(createConnection)

    const a = vi.fn()
    const b = vi.fn()
    const [subA, subB] = await Promise.all([
      pubsub.subscribe(['ch:events', 'ch:snapshots'], a),
      pubsub.subscribe(['ch:events'], b),
    ])

    expect(createConnection).toHaveBeenCalledTimes(1)
    expect(conn.subscribe).toHaveBeenCalledTimes(2)
    expect(conn.subscribe).toHaveBeenCalledWith('ch:events')
    expect(conn.subscribe).toHaveBeenCalledWith('ch:snapshots')
    expect(pubsub.activeChannelCount()).toBe(2)

    conn.emit('message', 'ch:events', 'msg-1')
    conn.emit('message', 'ch:snapshots', 'snap-1')
    expect(a).toHaveBeenCalledWith('ch:events', 'msg-1')
    expect(a).toHaveBeenCalledWith('ch:snapshots', 'snap-1')
    expect(b).toHaveBeenCalledWith('ch:events', 'msg-1')
    expect(b).toHaveBeenCalledTimes(1)

    // Unsubscribing A drops ch:snapshots (1 -> 0) but keeps ch:events (2 -> 1).
    await subA.unsubscribe()
    // Idempotent second unsubscribe is a no-op.
    await subA.unsubscribe()
    expect(conn.unsubscribe).toHaveBeenCalledTimes(1)
    expect(conn.unsubscribe).toHaveBeenCalledWith('ch:snapshots')
    expect(pubsub.activeChannelCount()).toBe(1)

    conn.emit('message', 'ch:events', 'msg-2')
    expect(a).toHaveBeenCalledTimes(2)
    expect(b).toHaveBeenCalledWith('ch:events', 'msg-2')

    // Unsubscribing B drops ch:events (1 -> 0).
    await subB.unsubscribe()
    expect(conn.unsubscribe).toHaveBeenCalledTimes(2)
    expect(conn.unsubscribe).toHaveBeenCalledWith('ch:events')
    expect(pubsub.activeChannelCount()).toBe(0)

    await pubsub.close()
    expect(conn.disconnect).toHaveBeenCalledTimes(1)
  })

  it('cleans up partial subscriptions when SUBSCRIBE fails', async () => {
    const conn = fakeConnection()
    conn.subscribe.mockImplementationOnce(async () => 1).mockRejectedValueOnce(new Error('redis down'))
    const pubsub = createLivePubSub(() => conn)

    await expect(pubsub.subscribe(['ch:ok', 'ch:fail'], vi.fn())).rejects.toThrow('redis down')
    expect(conn.unsubscribe).toHaveBeenCalledWith('ch:ok')
    expect(pubsub.activeChannelCount()).toBe(0)
  })

  it('does not lose subscriptions when a new listener joins while UNSUBSCRIBE is pending', async () => {
    const conn = fakeConnection()
    let releaseUnsubscribe: (() => void) | undefined
    conn.unsubscribe.mockImplementationOnce(() => new Promise<number>((resolve) => {
      releaseUnsubscribe = () => resolve(0)
    }))
    const pubsub = createLivePubSub(() => conn)

    const first = await pubsub.subscribe(['ch:race'], vi.fn())
    const unsubPromise = first.unsubscribe()
    await vi.waitFor(() => expect(releaseUnsubscribe).toBeDefined())

    const listener = vi.fn()
    const secondPromise = pubsub.subscribe(['ch:race'], listener)
    releaseUnsubscribe!()
    await unsubPromise
    const second = await secondPromise

    conn.emit('message', 'ch:race', 'after-rejoin')
    expect(listener).toHaveBeenCalledWith('ch:race', 'after-rejoin')
    expect(conn.subscribe).toHaveBeenCalledTimes(2)
    await second.unsubscribe()
  })
})
