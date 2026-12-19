import { eq, inArray } from 'drizzle-orm'
import { db } from '../database/client.js'
import { applicationSettings } from '../database/schema.js'
import * as redisModule from '../redis.js'

/** Short TTL keeps cross-process reads fresh even if a Pub/Sub invalidation is missed. */
export const APPLICATION_SETTINGS_CACHE_TTL_MS = 5_000
export const APPLICATION_SETTINGS_INVALIDATION_CHANNEL = 'pulpo:application-settings-invalidation'

type CacheEntry = {
  value: unknown
  expiresAt: number
}

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<unknown>>()
let forceEnableInTests = false

function cacheEnabled(): boolean {
  return forceEnableInTests || process.env.NODE_ENV !== 'test'
}

/** Clear local cached entries (called on local writes and when Redis Pub/Sub invalidation arrives). */
export function clearLocalApplicationSettingCache(keys?: string | readonly string[]): void {
  if (!keys) {
    cache.clear()
    inflight.clear()
    return
  }
  const list = typeof keys === 'string' ? [keys] : keys
  for (const key of list) {
    cache.delete(key)
    inflight.delete(key)
  }
}

/** Invalidate local cache immediately and broadcast to other API/worker processes via Redis Pub/Sub. */
export function invalidateApplicationSetting(keys?: string | readonly string[]): void {
  clearLocalApplicationSettingCache(keys)
  const client = (redisModule as { redis?: { publish?: (channel: string, message: string) => Promise<unknown> } }).redis
  if (typeof client?.publish === 'function') {
    const payload = JSON.stringify(keys === undefined ? { all: true } : { keys: typeof keys === 'string' ? [keys] : [...keys] })
    void client.publish(APPLICATION_SETTINGS_INVALIDATION_CHANNEL, payload).catch(() => undefined)
  }
}

/** Handle a Redis Pub/Sub invalidation message received from another process. */
export function handleApplicationSettingInvalidationMessage(message: string): void {
  try {
    const parsed = JSON.parse(message) as { all?: boolean; keys?: unknown }
    if (parsed.all) {
      clearLocalApplicationSettingCache()
    } else if (Array.isArray(parsed.keys)) {
      const keys = parsed.keys.filter((key): key is string => typeof key === 'string')
      if (keys.length) clearLocalApplicationSettingCache(keys)
    }
  } catch {
    clearLocalApplicationSettingCache()
  }
}

/** Test hook to clear cache state (and optionally force-enable caching in unit tests). */
export function resetApplicationSettingsCache(options?: { enableInTests?: boolean }): void {
  clearLocalApplicationSettingCache()
  forceEnableInTests = options?.enableInTests === true
}

/**
 * Read one `application_settings` key with a 5s TTL in-memory cache and in-flight coalescing.
 * Never use inside write transactions that require strict read-after-write consistency; read from `tx` instead.
 */
export async function getApplicationSetting(key: string, now = Date.now()): Promise<unknown> {
  if (!cacheEnabled()) {
    const [row] = await db.select({ value: applicationSettings.value })
      .from(applicationSettings).where(eq(applicationSettings.key, key)).limit(1)
    return row?.value
  }
  const existing = cache.get(key)
  if (existing && existing.expiresAt > now) return existing.value
  const pending = inflight.get(key)
  if (pending) return pending
  const load = db.select({ value: applicationSettings.value })
    .from(applicationSettings)
    .where(eq(applicationSettings.key, key))
    .limit(1)
    .then((rows) => {
      const value = rows[0]?.value
      if (inflight.get(key) === load) {
        inflight.delete(key)
        cache.set(key, { value, expiresAt: Date.now() + APPLICATION_SETTINGS_CACHE_TTL_MS })
      }
      return value
    }, (error: unknown) => {
      if (inflight.get(key) === load) inflight.delete(key)
      throw error
    })
  inflight.set(key, load)
  return load
}

/** Read multiple `application_settings` keys, hitting the DB in one batched query only for cache misses. */
export async function getApplicationSettings(keys: readonly string[], now = Date.now()): Promise<Map<string, unknown>> {
  const result = new Map<string, unknown>()
  if (!keys.length) return result
  const uniqueKeys = [...new Set(keys)]
  if (!cacheEnabled()) {
    const rows = await db.select({ key: applicationSettings.key, value: applicationSettings.value })
      .from(applicationSettings).where(inArray(applicationSettings.key, uniqueKeys))
    for (const row of rows) result.set(row.key, row.value)
    return result
  }
  const missing: string[] = []
  for (const key of uniqueKeys) {
    const existing = cache.get(key)
    if (existing && existing.expiresAt > now) result.set(key, existing.value)
    else missing.push(key)
  }
  if (!missing.length) return result
  const rows = await db.select({ key: applicationSettings.key, value: applicationSettings.value })
    .from(applicationSettings).where(inArray(applicationSettings.key, missing))
  const found = new Map(rows.map((row) => [row.key, row.value]))
  const expiresAt = Date.now() + APPLICATION_SETTINGS_CACHE_TTL_MS
  for (const key of missing) {
    const value = found.get(key)
    cache.set(key, { value, expiresAt })
    if (value !== undefined) result.set(key, value)
  }
  return result
}
