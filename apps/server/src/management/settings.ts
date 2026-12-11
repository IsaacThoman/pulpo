import { createHash } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import {
  DEFAULT_USAGE_VISIBILITY,
  INSTANCE_COLOR_THEMES_SETTING_KEY,
  agentSettingsSchema,
  authSettingsSchema,
  instanceOcrSettingsSchema,
  interfaceSettingsSchema,
  loggingSettingsSchema,
  managementAccountSettingsSchema,
  managementSettingsDocumentSchema,
  managementWebToolsSettingsSchema,
  personalizationSettingsSchema,
  webToolsSettingsSchema,
  type ManagementSettingsChange,
  type ManagementSettingsDocument,
  type UsageVisibility,
} from '@pulpo/contracts'
import { SEARCH_ACCOUNT_PREFERENCES_KEY } from '@pulpo/contracts/search'
import { db } from '../database/client.js'
import { applicationSettings, auditEvents, models, userPreferences, users } from '../database/schema.js'
import { queueTrashPurge } from '../jobs.js'
import { encryptSecret } from '../lib/crypto.js'
import { AppError } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { assertSafeProviderUrl } from '../lib/url-security.js'
import { publishStateChange } from '../responses/events.js'
import { invalidateSearchSettings } from '../search/settings.js'
import { invalidateApplicationSetting } from '../settings/cache.js'
import {
  parseAgentSettings,
  parseAuthSettings,
  parseInterfaceSettings,
  parseLoggingSettings,
  parseOcrSettings,
  parsePersonalizationSettings,
  parseWebToolsSettings,
} from '../settings/application-settings.js'
import { preferencesWithModelDefaults } from '../settings/model-preferences.js'
import { lockUserSettings } from '../settings/account-preferences.js'
import { parseInstanceColorThemes } from '../settings/instance-color-themes.js'
import { firstUnavailableModelReference, newAccountModelReferenceIds } from '../settings/new-account-defaults.js'
import { reconcileDetailedPayloadRetention } from '../logging/detailed-payload-retention.js'
import { getConfig } from '../config.js'
import { poolPeerIds } from '../pools/service.js'
import {
  bumpAccountRevisions,
  friendPeerIds,
  publishScopedStateChanges,
  type AccountRevisionChange,
} from '../friends/sync.js'

export type ManagementSettingsMode = 'all' | 'account' | 'instance'

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => [key, canonical(item)]))
}

function revisionOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('base64url')
}

function publicOcr(value: ReturnType<typeof parseOcrSettings>) {
  return {
    enabled: value.enabled,
    cacheEnabled: value.cacheEnabled,
    cacheTtlSeconds: value.cacheTtlSeconds,
    modelId: value.modelId,
    systemPrompt: value.systemPrompt,
  }
}

export async function loadManagementSettings(userId: string, database: typeof db = db): Promise<ManagementSettingsDocument> {
  const [[preferenceRow], [profile], settingRows] = await Promise.all([
    database.select().from(userPreferences).where(eq(userPreferences.userId, userId)).limit(1),
    database.select({
      username: users.username,
      profileColor: users.profileColor,
      usageVisibility: users.usageVisibility,
    }).from(users).where(eq(users.id, userId)).limit(1),
    database.select().from(applicationSettings),
  ])
  const byKey = new Map(settingRows.map((row) => [row.key, row.value]))
  const rawAccount = preferencesWithModelDefaults(preferenceRow?.values as Record<string, unknown> | undefined)
  const account = managementAccountSettingsSchema.parse({
    ...rawAccount,
    username: profile?.username,
    profileColor: profile?.profileColor ?? null,
    usageVisibility: profile?.usageVisibility ?? DEFAULT_USAGE_VISIBILITY,
  })
  const storedWebTools = parseWebToolsSettings(byKey.get('webTools'))
  const instance = {
    colorThemes: parseInstanceColorThemes(byKey.get(INSTANCE_COLOR_THEMES_SETTING_KEY)),
    auth: parseAuthSettings(byKey.get('auth')),
    interface: parseInterfaceSettings(byKey.get('interface')),
    personalization: parsePersonalizationSettings(byKey.get('personalization')),
    ocr: publicOcr(parseOcrSettings(byKey.get('ocr'))),
    agent: parseAgentSettings(byKey.get('agent')),
    webTools: {
      ...webToolsSettingsSchema.parse(storedWebTools),
      ...(storedWebTools.encryptedKagiApiKey ? { apiKey: { configured: true as const } } : {}),
    },
    logging: parseLoggingSettings(byKey.get('logging')),
  }
  const revision = revisionOf({
    account: preferenceRow?.values ?? {},
    profile,
    instance: settingRows.filter(row => row.key !== 'diagnosticCleanup').sort((left, right) => left.key.localeCompare(right.key))
      .map((row) => ({ key: row.key, value: row.value, updatedAt: row.updatedAt.toISOString() })),
  })
  return managementSettingsDocumentSchema.parse({
    apiVersion: 'pulpo.dev/management/v1',
    kind: 'Settings',
    revision,
    account,
    instance,
  })
}

/**
 * Older clients strip account fields they don't know, so a document without
 * usageVisibility keeps the stored level instead of resetting who can see usage.
 */
export function withStoredUsageVisibility<T extends { usageVisibility?: UsageVisibility }>(
  account: T,
  current: { account: { usageVisibility?: UsageVisibility } },
): T & { usageVisibility: UsageVisibility } {
  return { ...account, usageVisibility: account.usageVisibility ?? current.account.usageVisibility ?? DEFAULT_USAGE_VISIBILITY }
}

function changesBetween(before: unknown, after: unknown, path = ''): ManagementSettingsChange[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  if (
    before && after && typeof before === 'object' && typeof after === 'object'
    && !Array.isArray(before) && !Array.isArray(after)
  ) {
    const left = before as Record<string, unknown>
    const right = after as Record<string, unknown>
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort()
    return keys.flatMap((key) => changesBetween(left[key], right[key], path ? `${path}.${key}` : key))
  }
  return [{ path, before, after }]
}

async function validateModelReferences(document: ManagementSettingsDocument, mode: ManagementSettingsMode): Promise<void> {
  const referenced = [
    ...(mode === 'instance' ? [] : [document.account.defaultModelId, ...(document.account.favoriteModelIds ?? [])]),
    ...(mode === 'account' ? [] : [
      ...newAccountModelReferenceIds(document.instance.auth),
      document.instance.interface.localTask,
      document.instance.ocr.modelId,
    ]),
  ]
    .filter((id): id is string => Boolean(id && id !== 'current'))
  if (!referenced.length) return
  const rows = await db.select({ id: models.id }).from(models)
    .where(and(eq(models.enabled, true), eq(models.visible, true)))
  const missing = firstUnavailableModelReference(referenced, rows.map((row) => row.id))
  if (missing) throw new AppError(400, 'model_unavailable', `Configured model ${missing} is unavailable`)
}

export async function planManagementSettings(
  userId: string,
  input: unknown,
  secrets: { webToolsApiKey?: string | null } = {},
  mode: ManagementSettingsMode = 'all',
) {
  const current = await loadManagementSettings(userId)
  const parsed = managementSettingsDocumentSchema.parse(input)
  const document = {
    ...parsed,
    account: withStoredUsageVisibility(parsed.account, current),
    instance: { ...parsed.instance, colorThemes: parsed.instance.colorThemes ?? current.instance.colorThemes },
  }
  await validateModelReferences(document, mode)
  const changes = changesBetween(
    { account: current.account, instance: current.instance },
    { account: document.account, instance: document.instance },
  ).filter((change) => (
    !change.path.endsWith('.apiKey')
    && (mode === 'all' || change.path.startsWith(`${mode}.`))
  ))
  if (mode !== 'account' && secrets.webToolsApiKey !== undefined) {
    changes.push({ path: 'instance.webTools.apiKey', before: { configured: 'redacted' }, after: { configured: secrets.webToolsApiKey !== null } })
  }
  // Preserve the caller's base revision. A file exported before a concurrent
  // change can still be diffed, but apply will reject it as stale.
  return { revision: document.revision, changes, document }
}

export async function applyManagementSettings(
  userId: string,
  actorUserId: string,
  input: unknown,
  expectedRevision: string,
  secrets: { webToolsApiKey?: string | null } = {},
  mode: ManagementSettingsMode = 'all',
): Promise<ManagementSettingsDocument> {
  const document = managementSettingsDocumentSchema.parse(input)
  if (document.revision !== expectedRevision) {
    throw new AppError(400, 'revision_mismatch', 'The settings document and planned revision do not match')
  }
  const current = await loadManagementSettings(userId)
  if (current.revision !== expectedRevision) {
    throw new AppError(409, 'settings_conflict', 'Settings changed after this plan was created')
  }
  await validateModelReferences(document, mode)
  const account = withStoredUsageVisibility(managementAccountSettingsSchema.parse(document.account), current)
  const auth = authSettingsSchema.parse(document.instance.auth)
  const iface = interfaceSettingsSchema.parse(document.instance.interface)
  const personalization = personalizationSettingsSchema.parse(document.instance.personalization)
  const ocr = instanceOcrSettingsSchema.parse(document.instance.ocr)
  if (ocr.enabled && !ocr.modelId) throw new AppError(400, 'ocr_model_required', 'Select an OCR model before enabling OCR')
  const agent = agentSettingsSchema.parse(document.instance.agent)
  const webTools = managementWebToolsSettingsSchema.parse(document.instance.webTools)
  const logging = loggingSettingsSchema.parse(document.instance.logging)
  const { apiKey: _apiKey, ...publicWebTools } = webTools
  if (mode !== 'account' && webTools.firecrawl.baseUrl !== current.instance.webTools.firecrawl.baseUrl) {
    await assertSafeProviderUrl(webTools.firecrawl.baseUrl)
  }
  const previousTrashRetention = current.account.trashRetention
  const changedPaths = (await planManagementSettings(userId, { ...document, account }, secrets, mode)).changes.map((change) => change.path)
  if (!changedPaths.length) return current
  const loggingChanged = changedPaths.some((path) => path === 'instance.logging' || path.startsWith('instance.logging.'))
  const usageVisibilityChanged = changedPaths.includes('account.usageVisibility')
  const publicProfileChanged = usageVisibilityChanged || changedPaths.some((path) => (
    path === 'account.username' || path === 'account.profileColor'
  ))
  let publishedRevision: number | undefined
  let friendChanges: AccountRevisionChange[] = []
  let poolChanges: AccountRevisionChange[] = []
  await db.transaction(async (tx) => {
    // Preserve global -> per-user lock ordering so full-document applies serialize with
    // instance settings writes and per-user account/profile PATCHes without deadlocks.
    if (mode !== 'account') await tx.execute(sql`select pg_advisory_xact_lock(1886747744)`)
    if (mode !== 'instance') await lockUserSettings(tx, userId)
    const lockedCurrent = await loadManagementSettings(userId, tx as unknown as typeof db)
    if (lockedCurrent.revision !== expectedRevision) {
      throw new AppError(409, 'settings_conflict', 'Settings changed after this plan was created')
    }
    if (mode !== 'instance') {
      await tx.insert(userPreferences).values({ userId, values: account })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            values: sql`${JSON.stringify(account)}::jsonb || jsonb_strip_nulls(jsonb_build_object(
              ${SEARCH_ACCOUNT_PREFERENCES_KEY}::text, ${userPreferences.values}->${SEARCH_ACCOUNT_PREFERENCES_KEY}::text
            ))`,
            updatedAt: new Date(),
          },
        })
      const peers = publicProfileChanged ? await friendPeerIds(tx, userId) : []
      const poolPeers = usageVisibilityChanged ? await poolPeerIds(tx, userId) : []
      // Lock all affected user rows in deterministic ID order before any UPDATE so concurrent
      // friend/pool profile updates cannot deadlock on A->B / B->A row-lock cycles.
      const affectedUserIds = [...new Set([userId, ...peers, ...poolPeers])].sort()
      if (affectedUserIds.length > 1) {
        await tx.execute(sql`select id from users where id in (${sql.join(affectedUserIds.map((id) => sql`${id}`), sql`, `)}) order by id for update`)
      }
      const [revision] = await tx.update(users).set({
        username: account.username,
        profileColor: account.profileColor,
        usageVisibility: account.usageVisibility,
        stateRevision: sql`${users.stateRevision} + 1`,
        updatedAt: new Date(),
      }).where(eq(users.id, userId)).returning({ revision: users.stateRevision })
      publishedRevision = revision?.revision
      if (publicProfileChanged) friendChanges = await bumpAccountRevisions(tx, peers)
      if (usageVisibilityChanged) poolChanges = await bumpAccountRevisions(tx, poolPeers)
    }
    if (mode !== 'account') {
      const [existingWebTools] = await tx.select().from(applicationSettings).where(eq(applicationSettings.key, 'webTools')).limit(1)
      const storedWebTools = parseWebToolsSettings(existingWebTools?.value)
      const encryptedKagiApiKey = secrets.webToolsApiKey === undefined
        ? storedWebTools.encryptedKagiApiKey
        : secrets.webToolsApiKey === null ? null : encryptSecret(secrets.webToolsApiKey, getConfig().ENCRYPTION_KEY)
      const groups: Record<string, unknown> = {
        ...(changedPaths.includes('instance.colorThemes') && { [INSTANCE_COLOR_THEMES_SETTING_KEY]: document.instance.colorThemes }),
        auth,
        interface: iface,
        personalization,
        ocr,
        agent,
        webTools: {
          ...publicWebTools,
          encryptedKagiApiKey,
          encryptedFirecrawlApiKey: storedWebTools.encryptedFirecrawlApiKey,
        },
        logging,
      }
      for (const [key, value] of Object.entries(groups)) {
        await tx.insert(applicationSettings).values({ key, value, updatedBy: actorUserId })
          .onConflictDoUpdate({ target: applicationSettings.key, set: { value, updatedBy: actorUserId, updatedAt: new Date() } })
      }
      if (loggingChanged) await reconcileDetailedPayloadRetention((query) => tx.execute(query), logging)
      await tx.delete(applicationSettings).where(eq(applicationSettings.key, 'publicUrl'))
    }
    await tx.insert(auditEvents).values({
      id: newId(), actorUserId, action: 'management.settings.apply', targetType: 'application',
      metadata: { changedPaths },
    })
  })
  if (mode !== 'account') {
    invalidateSearchSettings()
    invalidateApplicationSetting()
  }
  if (publishedRevision !== undefined) await publishStateChange({ userId, revision: publishedRevision })
  await publishScopedStateChanges(friendChanges, ['friends'])
  await publishScopedStateChanges(poolChanges, ['pool'])
  if (mode !== 'instance' && previousTrashRetention !== account.trashRetention) {
    await queueTrashPurge(userId, 'management-settings')
  }
  return loadManagementSettings(userId)
}
