import { describe, expect, it } from 'vitest'
import { createProviderHealth } from './provider-health.js'

describe('Search provider health', () => {
  it('skips a provider for a minute after three failures in a row and clears on success', () => {
    let now = 0
    const health = createProviderHealth(() => now)
    health.failed('kagi')
    health.failed('kagi')
    health.succeeded('kagi')
    health.failed('kagi')
    health.failed('kagi')
    expect(health.unhealthy('kagi')).toBe(false)
    health.failed('kagi')
    expect(health.unhealthy('kagi')).toBe(true)
    expect(health.unhealthy('firecrawl')).toBe(false)
    now = 60_001
    expect(health.unhealthy('kagi')).toBe(false)
    // The trial call after the minute fails: skip again right away.
    health.failed('kagi')
    expect(health.unhealthy('kagi')).toBe(true)
    health.succeeded('kagi')
    expect(health.unhealthy('kagi')).toBe(false)
  })
})

describe('Category-specific provider health', () => {
  it('propagates failures and recovery to another replica without waiting on Redis reads', async () => {
    let now = 0
    const entries = new Map<string, string>()
    const redis = {
      status: 'ready',
      get: async (key: string) => entries.get(key) ?? null,
      del: async (key: string) => entries.delete(key),
      eval: async (_script: string, _count: number, key: string, limit: number, until: number) => {
        const failures = (JSON.parse(entries.get(key) ?? '{}').failures ?? 0) + 1
        const value = JSON.stringify({ failures, skipUntil: failures >= limit ? until : 0 })
        entries.set(key, value)
        return value
      },
    }
    const source = createProviderHealth(() => now, redis)
    const replica = createProviderHealth(() => now, redis)
    for (let i = 0; i < 3; i += 1) source.failed('kagi', 'news')
    expect(source.unhealthy('kagi', 'news')).toBe(true)
    expect(source.unhealthy('kagi', 'web')).toBe(false)
    expect(replica.unhealthy('kagi', 'news')).toBe(false)
    await Promise.resolve()
    expect(replica.unhealthy('kagi', 'news')).toBe(true)
    source.succeeded('kagi', 'news')
    expect(source.unhealthy('kagi', 'news')).toBe(false)
    now += 2_001
    expect(replica.unhealthy('kagi', 'news')).toBe(true)
    await Promise.resolve()
    expect(replica.unhealthy('kagi', 'news')).toBe(false)
  })
})

describe('Adaptive latency tracking and hedging', () => {
  it('estimates median latency once at least 2 valid samples exist and ignores invalid durations', () => {
    const health = createProviderHealth()
    expect(health.estimatedLatencyMs('kagi', 'web')).toBeUndefined()

    health.succeeded('kagi', 'web')
    health.succeeded('kagi', 'web', -10)
    health.succeeded('kagi', 'web', Number.NaN)
    health.succeeded('kagi', 'web', Number.POSITIVE_INFINITY)
    expect(health.estimatedLatencyMs('kagi', 'web')).toBeUndefined()

    health.succeeded('kagi', 'web', 200)
    expect(health.estimatedLatencyMs('kagi', 'web')).toBeUndefined()

    health.succeeded('kagi', 'web', 400)
    expect(health.estimatedLatencyMs('kagi', 'web')).toBe(300)
    expect(health.estimatedLatencyMs('kagi', 'news')).toBeUndefined()

    health.succeeded('kagi', 'web', 260)
    expect(health.estimatedLatencyMs('kagi', 'web')).toBe(260)
  })

  it('computes adaptiveHedgeMs from p75 * 1.1 clamped to [150, defaultMs] once 3 samples exist', () => {
    const health = createProviderHealth()
    // Fewer than 3 samples -> fallback to defaultMs.
    expect(health.adaptiveHedgeMs('kagi', 'web', 1000)).toBe(1000)
    health.succeeded('kagi', 'web', 200)
    health.succeeded('kagi', 'web', 300)
    expect(health.adaptiveHedgeMs('kagi', 'web', 1000)).toBe(1000)

    // 3 samples: sorted [200, 300, 400] -> p75 = 400 -> round(400 * 1.1) = 440.
    health.succeeded('kagi', 'web', 400)
    expect(health.adaptiveHedgeMs('kagi', 'web', 1000)).toBe(440)

    // Category isolation: 'news' still uses defaultMs.
    expect(health.adaptiveHedgeMs('kagi', 'news', 1000)).toBe(1000)

    // Fast provider clamped to minimum 150ms.
    health.succeeded('brave', 'web', 40)
    health.succeeded('brave', 'web', 50)
    health.succeeded('brave', 'web', 60)
    expect(health.adaptiveHedgeMs('brave', 'web', 1000)).toBe(150)

    // Slow provider clamped to defaultMs (never longer than defaultMs).
    health.succeeded('slow', 'web', 1500)
    health.succeeded('slow', 'web', 2000)
    health.succeeded('slow', 'web', 2500)
    expect(health.adaptiveHedgeMs('slow', 'web', 900)).toBe(900)
  })

  it('evicts stale latency samples via a rolling window of 24 samples', () => {
    const health = createProviderHealth()
    for (let i = 0; i < 6; i += 1) health.succeeded('kagi', 'web', 2000)
    expect(health.adaptiveHedgeMs('kagi', 'web', 1500)).toBe(1500)

    // Push 24 fast samples so all old 2000ms samples rotate out of the ring buffer.
    for (let i = 0; i < 24; i += 1) health.succeeded('kagi', 'web', 200)
    expect(health.estimatedLatencyMs('kagi', 'web')).toBe(200)
    expect(health.adaptiveHedgeMs('kagi', 'web', 1500)).toBe(220)
  })
})
