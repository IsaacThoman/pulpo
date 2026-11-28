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

export async function readSearchPreferenceValues(userId: string) {
  const [row] = await db.select({ values: userPreferences.values }).from(userPreferences)
    .where(eq(userPreferences.userId, userId)).limit(1)
  return row?.values as Record<string, unknown> | undefined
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
