import {
  colorThemeIdSchema, customThemesSchema, DEFAULT_COLOR_THEME_ID, INSTANCE_COLOR_THEME_PREFIX,
  INSTANCE_COLOR_THEMES_SETTING_KEY, type SearchSessionUser,
} from '@pulpo/contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import { applicationSettings, userPreferences } from '../database/schema.js'
import { parseInstanceColorThemes } from '../settings/instance-color-themes.js'
import { savedSearchPreferences } from '../settings/search-preferences.js'

const SEARCH_PREFERENCES_TTL_MS = 30_000
const SEARCH_PREFERENCES_MAX_ENTRIES = 2_000

interface CachedSearchPreferences {
  value: Promise<Record<string, unknown> | undefined>
  expiresAt: number
}

const preferencesCache = new Map<string, CachedSearchPreferences>()
let preferencesCacheEnabledOverride: boolean | null = null

function isPreferencesCacheEnabled(): boolean {
  if (preferencesCacheEnabledOverride !== null) return preferencesCacheEnabledOverride
  return process.env.NODE_ENV !== 'test'
}

/** @internal Test helper to enable or disable the in-memory preference cache. */
export function setSearchPreferencesCacheEnabledForTests(enabled: boolean | null): void {
  preferencesCacheEnabledOverride = enabled
  preferencesCache.clear()
}

export function invalidateSearchPreferences(userId?: string): void {
  if (userId === undefined) {
    preferencesCache.clear()
  } else {
    preferencesCache.delete(userId)
  }
}

async function loadSearchPreferenceValues(userId: string): Promise<Record<string, unknown> | undefined> {
  const [row] = await db.select({ values: userPreferences.values }).from(userPreferences)
    .where(eq(userPreferences.userId, userId)).limit(1)
  return row?.values as Record<string, unknown> | undefined
}

export function readSearchPreferenceValues(userId: string): Promise<Record<string, unknown> | undefined> {
  if (!isPreferencesCacheEnabled()) {
    return loadSearchPreferenceValues(userId)
  }
  const now = Date.now()
  const cached = preferencesCache.get(userId)
  if (cached) {
    if (cached.expiresAt > now) {
      preferencesCache.delete(userId)
      preferencesCache.set(userId, cached)
      return cached.value
    }
    preferencesCache.delete(userId)
  }
  if (preferencesCache.size >= SEARCH_PREFERENCES_MAX_ENTRIES) {
    for (const [key, entry] of preferencesCache) {
      if (entry.expiresAt <= now) preferencesCache.delete(key)
      if (preferencesCache.size < SEARCH_PREFERENCES_MAX_ENTRIES) break
    }
    if (preferencesCache.size >= SEARCH_PREFERENCES_MAX_ENTRIES) {
      const oldestKey = preferencesCache.keys().next().value
      if (oldestKey !== undefined) preferencesCache.delete(oldestKey)
    }
  }
  const value = loadSearchPreferenceValues(userId)
  const entry: CachedSearchPreferences = { value, expiresAt: now + SEARCH_PREFERENCES_TTL_MS }
  preferencesCache.set(userId, entry)
  value.catch(() => {
    if (preferencesCache.get(userId) === entry) preferencesCache.delete(userId)
  })
  return value
}

async function searchAppearance(values: Record<string, unknown> | undefined) {
  const theme = z.enum(['system', 'light', 'dark']).catch('system').parse(values?.theme)
  const colorTheme = colorThemeIdSchema.catch(DEFAULT_COLOR_THEME_ID).parse(values?.colorTheme)
  if (colorTheme.startsWith(INSTANCE_COLOR_THEME_PREFIX)) {
    const [row] = await db.select({ value: applicationSettings.value }).from(applicationSettings)
      .where(eq(applicationSettings.key, INSTANCE_COLOR_THEMES_SETTING_KEY)).limit(1)
    const instanceTheme = parseInstanceColorThemes(row?.value).find(item => INSTANCE_COLOR_THEME_PREFIX + item.id === colorTheme)
    return { theme, colorTheme, instanceTheme }
  }
  const customTheme = customThemesSchema.catch([]).parse(values?.customThemes).find(item => item.id === colorTheme)
  return { theme, colorTheme, customTheme: customTheme && { ...customTheme, css: '' } }
}

function searchSessionUser(user: NonNullable<FastifyRequest['user']>): SearchSessionUser {
  const version = user.avatarUrl && Number(new URL(user.avatarUrl, 'http://pulpo.invalid').searchParams.get('v'))
  const avatarUrl = user.avatarUrl ? `/api/search/avatar/${user.id}?v=${Number.isSafeInteger(version) ? version : 0}` : null
  return { id: user.id, name: user.name, email: user.email, avatarUrl }
}

export function registerSearchBootstrapRoute(
  app: FastifyInstance,
  searchOrigin: () => string,
  readConfig: (userId: string) => Promise<unknown>,
) {
  app.get('/api/search/bootstrap', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    searchOrigin()
    const pulpoUrl = new URL(getConfig().PUBLIC_URL).origin
    const user = request.user
    if (!user || user.role === 'pending') return { user: null, pulpoUrl }

    // Both account projections share one row. Resolve color themes independently of feature config.
    const values = readSearchPreferenceValues(user.id)
    const [config, preferences, appearance] = await Promise.all([
      readConfig(user.id), values.then(savedSearchPreferences), values.then(searchAppearance),
    ])
    return { user: searchSessionUser(user), pulpoUrl, config, preferences, appearance }
  })
}
