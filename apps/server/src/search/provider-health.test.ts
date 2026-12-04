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
