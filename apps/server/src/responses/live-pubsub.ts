import { createRedis } from '../redis.js'

export type LivePubSubListener = (channel: string, message: string) => void

export interface LivePubSubSubscription {
  unsubscribe(): Promise<void>
}

export interface PubSubConnection {
  on(event: 'message', listener: (channel: string, message: string) => void): unknown
  subscribe(...channels: string[]): Promise<unknown>
  unsubscribe?(...channels: string[]): Promise<unknown>
  disconnect(): void
}

export interface LivePubSubMultiplexer {
  subscribe(channels: readonly string[], listener: LivePubSubListener): Promise<LivePubSubSubscription>
  close(): Promise<void>
  activeChannelCount(): number
}

/**
 * Per-process reference-counted Redis Pub/Sub multiplexer.
 * Shares a single ioredis subscriber connection across all concurrent public API streams
 * and non-streaming waiters, issuing SUBSCRIBE on 0 -> 1 and UNSUBSCRIBE on 1 -> 0.
 */
export function createLivePubSub(
  createConnection: () => PubSubConnection = createRedis,
): LivePubSubMultiplexer {
  let connection: PubSubConnection | null = null
  const listeners = new Map<string, Set<LivePubSubListener>>()
  const subscribed = new Set<string>()
  const channelOps = new Map<string, Promise<void>>()

  const ensureConnection = (): PubSubConnection => {
    if (connection) return connection
    const conn = createConnection()
    conn.on('message', (channel: string, message: string) => {
      const set = listeners.get(channel)
      if (!set || set.size === 0) return
      for (const listener of [...set]) {
        try {
          listener(channel, message)
        } catch (error) {
          console.error('[live-pubsub] listener failed', error)
        }
      }
    })
    connection = conn
    return conn
  }

  const syncChannel = (channel: string): Promise<void> => {
    const previous = channelOps.get(channel) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(async () => {
      const wantSubscribed = (listeners.get(channel)?.size ?? 0) > 0
      if (wantSubscribed && !subscribed.has(channel)) {
        const conn = ensureConnection()
        await conn.subscribe(channel)
        subscribed.add(channel)
      } else if (!wantSubscribed && subscribed.has(channel)) {
        const conn = connection
        subscribed.delete(channel)
        if (conn && typeof conn.unsubscribe === 'function') {
          await conn.unsubscribe(channel).catch(() => undefined)
        }
      }
    })
    const settled = next.then(() => undefined, () => undefined).finally(() => {
      if (channelOps.get(channel) === settled) channelOps.delete(channel)
    })
    channelOps.set(channel, settled)
    return next
  }

  const detach = async (uniqueChannels: readonly string[], listener: LivePubSubListener): Promise<void> => {
    const channelsToSync: string[] = []
    for (const channel of uniqueChannels) {
      const set = listeners.get(channel)
      if (!set) continue
      set.delete(listener)
      if (set.size === 0) {
        listeners.delete(channel)
        channelsToSync.push(channel)
      }
    }
    if (channelsToSync.length) {
      await Promise.all(channelsToSync.map((channel) => syncChannel(channel)))
    }
  }

  const subscribe = async (
    channels: readonly string[],
    listener: LivePubSubListener,
  ): Promise<LivePubSubSubscription> => {
    const uniqueChannels = [...new Set(channels)]
    for (const channel of uniqueChannels) {
      let set = listeners.get(channel)
      if (!set) {
        set = new Set()
        listeners.set(channel, set)
      }
      set.add(listener)
    }

    try {
      await Promise.all(uniqueChannels.map((channel) => syncChannel(channel)))
    } catch (error) {
      await detach(uniqueChannels, listener).catch(() => undefined)
      throw error
    }

    let unsubscribed = false
    return {
      unsubscribe: async () => {
        if (unsubscribed) return
        unsubscribed = true
        await detach(uniqueChannels, listener)
      },
    }
  }

  const close = async (): Promise<void> => {
    const conn = connection
    connection = null
    listeners.clear()
    subscribed.clear()
    channelOps.clear()
    if (conn) conn.disconnect()
  }

  return {
    subscribe,
    close,
    activeChannelCount: () => listeners.size,
  }
}

const defaultLivePubSub = createLivePubSub()

export function subscribeResponseChannels(
  channels: readonly string[],
  listener: LivePubSubListener,
): Promise<LivePubSubSubscription> {
  return defaultLivePubSub.subscribe(channels, listener)
}

export function closeLivePubSub(): Promise<void> {
  return defaultLivePubSub.close()
}
