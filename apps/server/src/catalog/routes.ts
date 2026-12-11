import { and, asc, desc, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { chatPresetsSchema, createModelSchema, createProviderSchema, DATA_RETENTION_TAG_NONE, DATA_RETENTION_TAGS_SETTING_KEY, modelAllowedUserIdsSchema, modelDataRetentionTagIdSchema, modelHiddenPlatformsSchema, parseDataRetentionTags, resolveDataRetentionTag, secretRevealInputSchema, updateProviderSchema, type ChatPreset } from '@pulpo/contracts'
import { db } from '../database/client.js'
import {
  auditEvents,
  catalogIcons,
  labs,
  modelPricingVersions,
  modelPresetChoices,
  modelPresets,
  models,
  modelUserGrants,
  users,
  providerConnections,
  speechModels,
  imageModels,
  providerHealthChecks,
  providerUpstreamModels,
} from '../database/schema.js'
import { getConfig } from '../config.js'
import { decryptSecret, encryptSecret } from '../lib/crypto.js'
import { newId } from '../lib/ids.js'
import { requireAdmin, requireUser } from '../auth/service.js'
import { requireSecretRevealAuth } from '../auth/sensitive-action.js'
import { assertSafeProviderUrl } from '../lib/url-security.js'
import { providerApiFormat } from '../upstream/client.js'
import { fetchProviderModelIds, providerModelsRequest, ProviderModelsError } from '../upstream/models-endpoint.js'
import { AppError, notFound } from '../lib/errors.js'
import { INTERNAL_LAB_ID, INTERNAL_PROVIDER_ID, UNKNOWN_MODEL_ID } from './defaults.js'
import { deleteCatalogModel } from './model-deletion.js'
import { modelWarningLinkError } from '@pulpo/client-core'
import { parseAgentSettings } from '../settings/application-settings.js'
import { getApplicationSetting } from '../settings/cache.js'
import { catalogIconUrls, requireCatalogIcon } from './icon-service.js'
import { userModelEligibility } from './user-models.js'
import { isModelHiddenOnPlatform, modelPlatformForClient } from './model-platforms.js'
import { inaccessibleModelIds } from './model-access.js'
import { clientAttributionForRequest } from '../analytics/capture.js'
import { CODEX_LAB_ID, CODEX_PROVIDER_ID, isCodexModelId, isManagedLabId, isManagedProviderId } from '../codex/constants.js'
import {
  COMPACTION_MIN_THRESHOLD_TOKENS,
  maximumCompactionThreshold,
} from '../compaction/policy.js'

type PresetInput = ChatPreset[]
const RESERVED_PARAMETERS = new Set(['model', 'input', 'stream', 'store', 'metadata'])
const codexModelSettingsPatchSchema = z.object({
  minimumOutputReservationTokens: createModelSchema.shape.minimumOutputReservationTokens.removeDefault().optional(),
  compactionThresholdTokens: z.number().int().min(COMPACTION_MIN_THRESHOLD_TOKENS).optional(),
  compactionRetainedUserTokens: createModelSchema.shape.compactionRetainedUserTokens.removeDefault().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, { message: 'At least one model setting is required' })

function codexModelSettings(model: typeof models.$inferSelect) {
  const maximumCompactionThresholdTokens = maximumCompactionThreshold(model.contextWindow)
  return {
    id: model.id,
    name: model.name,
    upstreamModelId: model.upstreamModelId,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    minimumOutputReservationTokens: model.minimumOutputReservationTokens,
    // Values saved under the older, higher maximum would block every save; autoCompactLimit caps them the same way.
    compactionThresholdTokens: Math.min(model.compactionThresholdTokens, maximumCompactionThresholdTokens),
    compactionRetainedUserTokens: model.compactionRetainedUserTokens,
    maximumCompactionThresholdTokens,
  }
}

function validateDefaultParameters(value: Record<string, unknown>, allowedParameters: string[]): void {
  for (const key of Object.keys(value)) {
    if (RESERVED_PARAMETERS.has(key)) throw new AppError(400, 'reserved_parameter', `${key} is reserved and cannot be configured`)
    if (!allowedParameters.includes(key)) throw new AppError(400, 'parameter_not_allowed', `Default parameter ${key} is not allowed for this model`)
  }
}

async function validateFallback(modelId: string, fallbackModelId: string | null): Promise<void> {
  if (!fallbackModelId) return
  if (fallbackModelId === modelId) throw new AppError(409, 'fallback_cycle', 'A model cannot fall back to itself')
  const all = await db.select({
    id: models.id, enabled: models.enabled, fallbackModelId: models.fallbackModelId, providerConnectionId: models.providerConnectionId,
  }).from(models)
  const byId = new Map(all.map((model) => [model.id, model]))
  const target = byId.get(fallbackModelId)
  if (!target?.enabled) throw new AppError(409, 'fallback_unavailable', 'Fallback models must exist and be enabled')
  if (isManagedProviderId(target.providerConnectionId)) throw new AppError(409, 'managed_catalog', 'Managed models cannot be fallback targets')
  const seen = new Set([modelId])
  let cursor: string | null = fallbackModelId
  for (let depth = 0; cursor; depth += 1) {
    if (depth >= 8) throw new AppError(409, 'fallback_chain_too_deep', 'Fallback chains may contain at most eight models')
    if (seen.has(cursor)) throw new AppError(409, 'fallback_cycle', 'Fallback models cannot contain a cycle')
    seen.add(cursor)
    cursor = byId.get(cursor)?.fallbackModelId ?? null
  }
}

async function validateWarningLinks(modelId: string, warningMessage: string | undefined): Promise<void> {
  if (!warningMessage?.includes('model:')) return
  const catalog = await db.select({ id: models.id, enabled: models.enabled }).from(models)
  const error = modelWarningLinkError(modelId, warningMessage, catalog)
  if (error) throw new AppError(409, 'invalid_warning_link', error)
}

async function readDataRetentionTags() {
  return parseDataRetentionTags(await getApplicationSetting(DATA_RETENTION_TAGS_SETTING_KEY))
}

async function loadPresetsByModelIds(modelIds: readonly string[]) {
  const presetsByModel = new Map<string, Array<typeof modelPresets.$inferSelect>>()
  const choicesByPreset = new Map<string, Array<typeof modelPresetChoices.$inferSelect>>()
  if (!modelIds.length) return { presetsByModel, choicesByPreset }
  const presetRows = await db.select().from(modelPresets)
    .where(inArray(modelPresets.modelId, [...modelIds]))
    .orderBy(modelPresets.sortOrder)
  for (const preset of presetRows) {
    const list = presetsByModel.get(preset.modelId)
    if (list) list.push(preset)
    else presetsByModel.set(preset.modelId, [preset])
  }
  if (presetRows.length) {
    const choiceRows = await db.select().from(modelPresetChoices)
      .where(inArray(modelPresetChoices.presetId, presetRows.map((preset) => preset.id)))
      .orderBy(modelPresetChoices.sortOrder)
    for (const choice of choiceRows) {
      const list = choicesByPreset.get(choice.presetId)
      if (list) list.push(choice)
      else choicesByPreset.set(choice.presetId, [choice])
    }
  }
  return { presetsByModel, choicesByPreset }
}

async function validateDataRetentionTagId(tagId: string | null | undefined): Promise<void> {
  if (!tagId || tagId === DATA_RETENTION_TAG_NONE) return
  if (!(await readDataRetentionTags()).some((tag) => tag.id === tagId)) {
    throw new AppError(400, 'unknown_data_retention_tag', 'Choose an existing data retention tag')
  }
}

async function nextModelSortOrder(labId: string): Promise<number> {
  const [row] = await db.select({
    nextSortOrder: sql<number>`coalesce(max(${models.sortOrder}), -1)::int + 1`,
  }).from(models).where(eq(models.labId, labId))
  return row?.nextSortOrder ?? 0
}

async function validatePresets(modelId: string, presets: PresetInput, allowedParameters: string[]): Promise<void> {
  const reserved = allowedParameters.find((key) => RESERVED_PARAMETERS.has(key))
  if (reserved) throw new AppError(400, 'reserved_parameter', `${reserved} is reserved and cannot be configured`)
  for (const preset of presets) {
    if (preset.defaultChoiceId && !preset.choices.some((choice) => choice.id === preset.defaultChoiceId)) {
      throw new AppError(400, 'invalid_preset_default', `Preset ${preset.id} has an invalid default choice`)
    }
    for (const choice of preset.choices) {
      if (choice.action.type === 'params') {
        const invalid = Object.keys(choice.action.params).find((key) => !allowedParameters.includes(key))
        if (invalid) throw new AppError(400, 'parameter_not_allowed', `Preset parameter ${invalid} is not allowed for this model`)
      }
    }
  }
  const existingPresets = await db.select().from(modelPresets)
  const existingChoices = await db.select().from(modelPresetChoices)
  const ownerByPreset = new Map(existingPresets.map((preset) => [preset.id, preset.modelId]))
  const graph = new Map<string, Set<string>>()
  for (const choice of existingChoices) {
    const owner = ownerByPreset.get(choice.presetId)
    const action = choice.action as { modelId?: string }
    if (owner && owner !== modelId && choice.actionType === 'redirect' && action.modelId) {
      const edges = graph.get(owner) ?? new Set<string>(); edges.add(action.modelId); graph.set(owner, edges)
    }
  }
  for (const preset of presets) for (const choice of preset.choices) if (choice.action.type === 'redirect') {
    if (choice.action.modelId === UNKNOWN_MODEL_ID) {
      throw new AppError(400, 'redirect_model_missing', `Redirect model ${choice.action.modelId} does not exist`)
    }
    const [target] = await db.select({ id: models.id, providerConnectionId: models.providerConnectionId }).from(models).where(eq(models.id, choice.action.modelId)).limit(1)
    if (!target && choice.action.modelId !== modelId) throw new AppError(400, 'redirect_model_missing', `Redirect model ${choice.action.modelId} does not exist`)
    if (target && isManagedProviderId(target.providerConnectionId)) throw new AppError(409, 'managed_catalog', 'Managed models cannot be redirect targets')
    const edges = graph.get(modelId) ?? new Set<string>(); edges.add(choice.action.modelId); graph.set(modelId, edges)
  }
  const visiting = new Set<string>(); const visited = new Set<string>()
  const visit = (node: string): boolean => {
    if (visiting.has(node)) return true
    if (visited.has(node)) return false
    visiting.add(node)
    for (const next of graph.get(node) ?? []) if (visit(next)) return true
    visiting.delete(node); visited.add(node); return false
  }
  if ([...graph.keys()].some(visit)) throw new AppError(409, 'preset_redirect_cycle', 'Preset redirects cannot contain a cycle')
}

async function replacePresets(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], modelId: string, presets: PresetInput): Promise<void> {
  await tx.delete(modelPresets).where(eq(modelPresets.modelId, modelId))
  for (const [presetIndex, preset] of presets.entries()) {
    const presetId = newId()
    await tx.insert(modelPresets).values({ id: presetId, modelId, publicId: preset.id, name: preset.name, icon: preset.icon, sortOrder: presetIndex })
    let defaultChoiceUuid: string | null = null
    for (const [choiceIndex, choice] of preset.choices.entries()) {
      const choiceId = newId()
      if (choice.id === preset.defaultChoiceId) defaultChoiceUuid = choiceId
      const { type, ...action } = choice.action
      await tx.insert(modelPresetChoices).values({
        id: choiceId, presetId, publicId: choice.id, displayName: choice.displayName, icon: choice.icon,
        actionType: type, action, sortOrder: choiceIndex,
      })
    }
    if (defaultChoiceUuid) await tx.update(modelPresets).set({ defaultChoiceId: defaultChoiceUuid }).where(eq(modelPresets.id, presetId))
  }
}

async function modelGrantUserIds(modelId?: string): Promise<Map<string, string[]>> {
  const rows = await db.select({ modelId: modelUserGrants.modelId, userId: modelUserGrants.userId }).from(modelUserGrants)
    .where(modelId ? eq(modelUserGrants.modelId, modelId) : undefined)
    .orderBy(asc(modelUserGrants.createdAt))
  const grants = new Map<string, string[]>()
  for (const row of rows) grants.set(row.modelId, [...grants.get(row.modelId) ?? [], row.userId])
  return grants
}

async function validateGrantUsers(userIds: string[]): Promise<void> {
  if (!userIds.length) return
  const found = await db.select({ id: users.id }).from(users).where(inArray(users.id, userIds))
  if (found.length !== userIds.length) throw new AppError(400, 'invalid_model_grant', 'One or more selected users no longer exist')
}

/** Replaces the users granted a model, keeping existing grants so their history is preserved. */
async function replaceModelGrants(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], modelId: string, userIds: string[], adminId: string): Promise<void> {
  await tx.delete(modelUserGrants).where(and(
    eq(modelUserGrants.modelId, modelId),
    userIds.length ? notInArray(modelUserGrants.userId, userIds) : undefined,
  ))
  if (userIds.length) {
    await tx.insert(modelUserGrants).values(userIds.map((userId) => ({ modelId, userId, grantedBy: adminId }))).onConflictDoNothing()
  }
}

export async function registerCatalogRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/models', async (request) => {
    const user = requireUser(request)
    const platform = modelPlatformForClient(clientAttributionForRequest(request))
    const [
      { codexAvailable, condition },
      unusableIds,
      hiddenPlatformRows,
      agentValue,
      dataRetentionTags,
      iconRows,
    ] = await Promise.all([
      userModelEligibility(user.id, db, platform),
      // Preset choices may not redirect to a model this store app or user cannot use.
      inaccessibleModelIds(user.id),
      platform
        ? db.select({ id: models.id, hiddenPlatforms: models.hiddenPlatforms }).from(models)
        : Promise.resolve([]),
      getApplicationSetting('agent'),
      readDataRetentionTags(),
      db.select().from(catalogIcons),
    ])
    if (platform) {
      for (const model of hiddenPlatformRows) {
        if (isModelHiddenOnPlatform(model, platform)) unusableIds.add(model.id)
      }
    }
    const rows = await db
      .select({ model: models, pricing: modelPricingVersions, lab: labs, provider: providerConnections })
      .from(models)
      .leftJoin(modelPricingVersions, and(
        eq(models.id, modelPricingVersions.modelId),
        isNull(modelPricingVersions.effectiveTo),
      ))
      .leftJoin(labs, eq(models.labId, labs.id))
      .innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id))
      .where(condition)
      // Lab order is the default model-menu lab order for accounts that have not reordered labs.
      .orderBy(sql`${labs.sortOrder} asc nulls last`, asc(models.sortOrder), asc(models.createdAt))
    const { presetsByModel, choicesByPreset } = await loadPresetsByModelIds(rows.map(({ model }) => model.id))
    const iconById = new Map(iconRows.map((icon) => [icon.id, icon]))
    const customIcon = (id: string | null) => id && iconById.has(id) ? catalogIconUrls(iconById.get(id)!) : null
    const agentSettings = parseAgentSettings(agentValue)
    const agentAvailable = agentSettings.enabled && Boolean(getConfig().WORKSPACE_CONTROLLER_URL && getConfig().WORKSPACE_CONTROLLER_TOKEN)
    // Whether a desktop app may offer "This computer"; the app still needs its own bridge.
    const computerAccess = agentAvailable && agentSettings.computerAccess
    // Whether cloud workspaces have a screen the chat's owner can open from a reply.
    const workspaceScreen = agentAvailable && agentSettings.workspaceDesktop
    return { codexEnabled: codexAvailable, agentAvailable, computerAccess, phoneToolsAccess: agentSettings.phoneToolsAccess, workspaceScreen, data: rows.map(({ model, pricing, lab, provider }) => ({
      id: model.id,
      upstreamModelId: model.upstreamModelId,
      name: model.name,
      description: model.description,
      warningMessage: model.warningMessage,
      warningDismissDays: model.warningDismissDays,
      enabled: model.enabled,
      visible: model.visible,
      logo: model.logo,
      customIcon: customIcon(model.customIconId),
      executionMode: model.executionMode,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      inputPriceMicros: pricing?.inputPriceMicros ?? 0,
      cachedInputPriceMicros: pricing?.cachedInputPriceMicros ?? 0,
      cacheWritePriceMicros: pricing?.cacheWritePriceMicros ?? 0,
      outputPriceMicros: pricing?.outputPriceMicros ?? 0,
      perRequestPriceMicros: pricing?.perRequestPriceMicros ?? 0,
      tags: model.tags,
      agentEnabled: model.agentEnabled,
      provider: { id: provider.id, name: provider.name },
      dataRetention: resolveDataRetentionTag(dataRetentionTags, provider.dataRetentionTagId, model.dataRetentionTagId),
      lab: lab ? { id: lab.id, name: lab.name, logo: lab.logo, customIcon: customIcon(lab.customIconId) } : null,
      iconLight: model.iconLight,
      iconDark: model.iconDark,
      presets: (presetsByModel.get(model.id) ?? []).map((preset) => {
        const allChoices = choicesByPreset.get(preset.id) ?? []
        const choices = allChoices.filter((choice) => !(choice.actionType === 'redirect' && unusableIds.has(String((choice.action as { modelId?: unknown }).modelId))))
        const defaultChoice = allChoices.find((choice) => choice.id === preset.defaultChoiceId)
        return {
          id: preset.publicId, name: preset.name, icon: preset.icon, hidden: allChoices.length > 0 && choices.length === 0,
          // A default that redirects to a hidden model falls back to the first remaining choice.
          defaultChoiceId: defaultChoice ? (choices.includes(defaultChoice) ? defaultChoice : choices[0])?.publicId ?? null : null,
          choices: choices.map((choice) => ({
            id: choice.publicId, displayName: choice.displayName, icon: choice.icon,
            action: { type: choice.actionType, ...(choice.action as Record<string, unknown>) },
          })),
        }
      }).filter((preset) => !preset.hidden).map(({ hidden: _, ...preset }) => preset),
    })) }
  })

  app.get('/api/admin/providers', async (request) => {
    requireAdmin(request)
    const rows = await db.select().from(providerConnections).where(and(
      ne(providerConnections.id, INTERNAL_PROVIDER_ID), ne(providerConnections.id, CODEX_PROVIDER_ID),
    ))
    return { data: rows.map(({ encryptedApiKey: _, ...row }) => ({ ...row, hasApiKey: true })) }
  })

  app.post('/api/admin/providers/:id/api-key/reveal', {
    config: { rateLimit: { max: 10, timeWindow: '5 minutes' } },
  }, async (request, reply) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.uuid() }).parse(request.params)
    if (id === INTERNAL_PROVIDER_ID || isManagedProviderId(id)) throw notFound('Provider')
    const [provider] = await db.select({ encryptedApiKey: providerConnections.encryptedApiKey })
      .from(providerConnections).where(eq(providerConnections.id, id)).limit(1)
    if (!provider) throw notFound('Provider')
    const input = secretRevealInputSchema.parse(request.body)
    try {
      await requireSecretRevealAuth(admin.id, input.currentPassword, input.verificationCode)
    } catch (cause) {
      await db.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'provider.api_key.reveal_denied', targetType: 'provider', targetId: id,
      })
      throw cause
    }
    const apiKey = decryptSecret(provider.encryptedApiKey, getConfig().ENCRYPTION_KEY)
    await db.insert(auditEvents).values({
      id: newId(), actorUserId: admin.id, action: 'provider.api_key.reveal', targetType: 'provider', targetId: id,
    })
    reply.header('cache-control', 'no-store')
    return { apiKey }
  })

  app.post('/api/admin/providers', async (request, reply) => {
    const admin = requireAdmin(request)
    const input = createProviderSchema.parse(request.body)
    await assertSafeProviderUrl(input.baseUrl)
    await validateDataRetentionTagId(input.dataRetentionTagId)
    const id = newId()
    await db.transaction(async (tx) => {
      await tx.insert(providerConnections).values({
        id,
        name: input.name,
        apiFormat: input.apiFormat,
        baseUrl: input.baseUrl,
        encryptedApiKey: encryptSecret(input.apiKey, getConfig().ENCRYPTION_KEY),
        organizationId: input.organizationId,
        projectId: input.projectId,
        requestTimeoutMs: input.requestTimeoutMs,
        cacheAffinityMode: input.cacheAffinityMode,
        cacheAffinityScope: input.cacheAffinityScope,
        cacheIsolationMode: input.cacheIsolationMode,
        cacheIsolationScope: input.cacheIsolationScope,
        toolResultImageMode: input.toolResultImageMode,
        convertImagesToWebp: input.convertImagesToWebp,
        webpQuality: input.webpQuality,
        dataRetentionTagId: input.dataRetentionTagId,
      })
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'provider.create', targetType: 'provider', targetId: id,
      })
    })
    reply.code(201)
    return { id }
  })

  app.patch('/api/admin/providers/:id', async (request) => {
    const admin = requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_PROVIDER_ID || isManagedProviderId(id)) throw notFound('Provider')
    const body = updateProviderSchema.parse(request.body)
    if (body.baseUrl) await assertSafeProviderUrl(body.baseUrl)
    await validateDataRetentionTagId(body.dataRetentionTagId)
    const [updated] = await db.update(providerConnections).set({
      name: body.name, apiFormat: body.apiFormat, baseUrl: body.baseUrl,
      encryptedApiKey: body.apiKey ? encryptSecret(body.apiKey, getConfig().ENCRYPTION_KEY) : undefined,
      organizationId: body.organizationId, projectId: body.projectId,
      requestTimeoutMs: body.requestTimeoutMs,
      cacheAffinityMode: body.cacheAffinityMode,
      cacheAffinityScope: body.cacheAffinityScope,
      cacheIsolationMode: body.cacheIsolationMode,
      cacheIsolationScope: body.cacheIsolationScope,
      toolResultImageMode: body.toolResultImageMode,
      convertImagesToWebp: body.convertImagesToWebp,
      webpQuality: body.webpQuality,
      dataRetentionTagId: body.dataRetentionTagId,
      enabled: body.enabled,
      updatedAt: new Date(),
    }).where(eq(providerConnections.id, id)).returning()
    if (!updated) throw notFound('Provider')
    await db.insert(auditEvents).values({ id: newId(), actorUserId: admin.id, action: 'provider.update', targetType: 'provider', targetId: id })
    const { encryptedApiKey: _, ...safe } = updated
    return { ...safe, hasApiKey: true }
  })

  app.post('/api/admin/providers/:id/health', async (request) => {
    requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_PROVIDER_ID || isManagedProviderId(id)) throw notFound('Provider')
    const [provider] = await db.select().from(providerConnections).where(eq(providerConnections.id, id)).limit(1)
    if (!provider) throw notFound('Provider')
    await assertSafeProviderUrl(provider.baseUrl)
    const started = Date.now()
    let success = false
    let error: string | null = null
    try {
      const models = providerModelsRequest({ baseUrl: provider.baseUrl, apiFormat: providerApiFormat(provider) }, decryptSecret(provider.encryptedApiKey, getConfig().ENCRYPTION_KEY))
      const response = await fetch(models.url, {
        headers: models.headers,
        signal: AbortSignal.timeout(provider.requestTimeoutMs),
      })
      success = response.ok
      if (!success) error = `Provider returned ${response.status}`
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Health check failed'
    }
    const latencyMs = Date.now() - started
    await db.transaction(async (tx) => {
      await tx.insert(providerHealthChecks).values({ id: newId(), providerConnectionId: id, success, latencyMs, error })
      await tx.update(providerConnections).set({ lastHealthStatus: success ? 'healthy' : 'unhealthy', lastHealthAt: new Date() }).where(eq(providerConnections.id, id))
    })
    return { success, latencyMs, error }
  })

  app.get('/api/admin/providers/:id/models', async (request) => {
    requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_PROVIDER_ID || isManagedProviderId(id)) throw notFound('Provider')
    const [provider] = await db.select({
      id: providerConnections.id,
      upstreamModelsSyncedAt: providerConnections.upstreamModelsSyncedAt,
    }).from(providerConnections).where(eq(providerConnections.id, id)).limit(1)
    if (!provider) throw notFound('Provider')
    const rows = await db.select({ modelId: providerUpstreamModels.modelId })
      .from(providerUpstreamModels)
      .where(eq(providerUpstreamModels.providerConnectionId, id))
      .orderBy(asc(providerUpstreamModels.modelId))
    return {
      data: rows.map((row) => row.modelId),
      syncedAt: provider.upstreamModelsSyncedAt,
    }
  })

  app.post('/api/admin/providers/:id/models/refresh', async (request) => {
    requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_PROVIDER_ID || isManagedProviderId(id)) throw notFound('Provider')
    const [provider] = await db.select().from(providerConnections).where(eq(providerConnections.id, id)).limit(1)
    if (!provider) throw notFound('Provider')
    await assertSafeProviderUrl(provider.baseUrl)
    let modelIds: string[]
    try {
      modelIds = await fetchProviderModelIds(
        { baseUrl: provider.baseUrl, apiFormat: providerApiFormat(provider), requestTimeoutMs: provider.requestTimeoutMs },
        decryptSecret(provider.encryptedApiKey, getConfig().ENCRYPTION_KEY),
      )
    } catch (cause) {
      if (cause instanceof ProviderModelsError) throw new AppError(502, cause.code, cause.message)
      throw cause
    }
    const syncedAt = new Date()
    await db.transaction(async (tx) => {
      await tx.delete(providerUpstreamModels).where(eq(providerUpstreamModels.providerConnectionId, id))
      if (modelIds.length) {
        await tx.insert(providerUpstreamModels).values(
          modelIds.map((modelId) => ({ providerConnectionId: id, modelId })),
        )
      }
      await tx.update(providerConnections).set({
        upstreamModelsSyncedAt: syncedAt,
        updatedAt: syncedAt,
      }).where(eq(providerConnections.id, id))
    })
    return { data: modelIds, syncedAt }
  })

  app.delete('/api/admin/providers/:id', async (request, reply) => {
    requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_PROVIDER_ID || isManagedProviderId(id)) throw notFound('Provider')
    const used = await db.select({ id: models.id }).from(models).where(eq(models.providerConnectionId, id)).limit(1)
    const speechUsed = await db.select({ id: speechModels.id }).from(speechModels).where(eq(speechModels.providerConnectionId, id)).limit(1)
    const imageUsed = await db.select({ id: imageModels.id }).from(imageModels).where(eq(imageModels.providerConnectionId, id)).limit(1)
    if (used.length || speechUsed.length || imageUsed.length) throw new AppError(409, 'provider_in_use', 'Delete or move this provider’s models first')
    const deleted = await db.delete(providerConnections).where(eq(providerConnections.id, id)).returning({ id: providerConnections.id })
    if (!deleted.length) throw notFound('Provider')
    reply.code(204).send()
  })

  app.get('/api/admin/labs', async (request) => {
    requireAdmin(request)
    const [labRows, modelRows] = await Promise.all([
      db.select().from(labs).where(ne(labs.id, CODEX_LAB_ID)).orderBy(asc(labs.sortOrder), asc(labs.createdAt)),
      db.select({
        id: models.id,
        labId: models.labId,
        name: models.name,
        logo: models.logo,
        customIconId: models.customIconId,
        enabled: models.enabled,
        visible: models.visible,
        sortOrder: models.sortOrder,
      }).from(models).where(and(ne(models.id, UNKNOWN_MODEL_ID), ne(models.providerConnectionId, CODEX_PROVIDER_ID))).orderBy(asc(models.sortOrder), asc(models.createdAt)),
    ])
    return { data: labRows.map((lab) => {
      const labModels = modelRows.filter((model) => model.labId === lab.id)
      return {
      ...lab,
      models: labModels,
      modelCount: labModels.length,
      builtin: lab.id === INTERNAL_LAB_ID || lab.id === CODEX_LAB_ID,
      }
    }) }
  })

  app.post('/api/admin/labs', async (request, reply) => {
    requireAdmin(request)
    const input = z.object({
      name: z.string().trim().min(1).max(120),
      logo: z.string().trim().min(1).max(120).default('pulpo'),
      customIconId: z.uuid().nullable().default(null),
    }).parse(request.body)
    if (input.customIconId) await requireCatalogIcon(input.customIconId)
    const [last] = await db.select({ sortOrder: labs.sortOrder }).from(labs).orderBy(desc(labs.sortOrder)).limit(1)
    const [created] = await db.insert(labs).values({ id: newId(), ...input, sortOrder: last ? last.sortOrder + 1 : 0 }).returning()
    reply.code(201)
    return created
  })

  app.patch('/api/admin/labs/:id', async (request) => {
    requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_LAB_ID || isManagedLabId(id)) throw new AppError(409, 'builtin_lab', 'This managed lab cannot be edited')
    const body = z.object({
      name: z.string().trim().min(1).max(120).optional(),
      logo: z.string().trim().min(1).max(120).optional(),
      customIconId: z.uuid().nullable().optional(),
    }).parse(request.body)
    if (body.customIconId) await requireCatalogIcon(body.customIconId)
    const [updated] = await db.update(labs).set({ ...body, updatedAt: new Date() }).where(eq(labs.id, id)).returning()
    if (!updated) throw notFound('Lab')
    return updated
  })

  app.put('/api/admin/labs/order', async (request) => {
    const admin = requireAdmin(request)
    const { labIds } = z.object({ labIds: z.array(z.string()).max(1_000) }).parse(request.body)
    if (new Set(labIds).size !== labIds.length) {
      throw new AppError(400, 'validation_error', 'Lab order cannot contain duplicates')
    }
    const existing = await db.select({ id: labs.id }).from(labs).where(ne(labs.id, CODEX_LAB_ID))
    const existingIds = new Set(existing.map((lab) => lab.id))
    if (labIds.length !== existingIds.size || labIds.some((labId) => !existingIds.has(labId))) {
      throw new AppError(400, 'validation_error', 'Lab order must contain every lab exactly once')
    }
    await db.transaction(async (tx) => {
      for (const [sortOrder, labId] of labIds.entries()) {
        await tx.update(labs).set({ sortOrder, updatedAt: new Date() }).where(eq(labs.id, labId))
      }
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'labs.reorder', targetType: 'lab', targetId: null,
      })
    })
    return { data: labIds }
  })

  app.put('/api/admin/labs/:id/models/order', async (request) => {
    const admin = requireAdmin(request)
    const { id } = request.params as { id: string }
    if (isManagedLabId(id)) throw new AppError(409, 'builtin_lab', 'This managed lab cannot be reordered')
    const { modelIds } = z.object({ modelIds: z.array(z.string()).max(1_000) }).parse(request.body)
    if (new Set(modelIds).size !== modelIds.length) {
      throw new AppError(400, 'validation_error', 'Model order cannot contain duplicates')
    }
    const existing = await db.select({ id: models.id }).from(models).where(and(eq(models.labId, id), ne(models.id, UNKNOWN_MODEL_ID)))
    const existingIds = new Set(existing.map((model) => model.id))
    if (modelIds.length !== existingIds.size || modelIds.some((modelId) => !existingIds.has(modelId))) {
      throw new AppError(400, 'validation_error', 'Model order must contain every model in the lab exactly once')
    }
    await db.transaction(async (tx) => {
      for (const [sortOrder, modelId] of modelIds.entries()) {
        await tx.update(models)
          .set({ sortOrder, updatedAt: new Date() })
          .where(and(eq(models.id, modelId), eq(models.labId, id)))
      }
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'lab.models.reorder', targetType: 'lab', targetId: id,
      })
    })
    return { data: modelIds }
  })

  app.delete('/api/admin/labs/:id', async (request, reply) => {
    requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === INTERNAL_LAB_ID || isManagedLabId(id)) throw new AppError(409, 'builtin_lab', 'This managed lab cannot be deleted')
    const deleted = await db.transaction(async (tx) => {
      await tx.update(models).set({ labId: INTERNAL_LAB_ID, updatedAt: new Date() }).where(eq(models.labId, id))
      return tx.delete(labs).where(eq(labs.id, id)).returning({ id: labs.id })
    })
    if (!deleted.length) throw notFound('Lab')
    reply.code(204).send()
  })

  app.get('/api/admin/models', async (request) => {
    requireAdmin(request)
    const [rows, grantsByModel] = await Promise.all([
      db.select({ model: models, pricing: modelPricingVersions }).from(models)
        .leftJoin(modelPricingVersions, and(eq(models.id, modelPricingVersions.modelId), isNull(modelPricingVersions.effectiveTo)))
        .where(and(ne(models.id, UNKNOWN_MODEL_ID), ne(models.providerConnectionId, CODEX_PROVIDER_ID)))
        .orderBy(asc(models.sortOrder), asc(models.createdAt)),
      modelGrantUserIds(),
    ])
    const { presetsByModel, choicesByPreset } = await loadPresetsByModelIds(rows.map(({ model }) => model.id))
    return { data: rows.map(({ model, pricing }) => ({
      ...model,
      allowedUserIds: grantsByModel.get(model.id) ?? [],
      inputPriceMicros: pricing?.inputPriceMicros ?? 0,
      cachedInputPriceMicros: pricing?.cachedInputPriceMicros ?? 0,
      cacheWritePriceMicros: pricing?.cacheWritePriceMicros ?? 0,
      outputPriceMicros: pricing?.outputPriceMicros ?? 0,
      perRequestPriceMicros: pricing?.perRequestPriceMicros ?? 0,
      presets: (presetsByModel.get(model.id) ?? []).map((preset) => {
        const choices = choicesByPreset.get(preset.id) ?? []
        const defaultChoice = preset.defaultChoiceId
          ? choices.find((choice) => choice.id === preset.defaultChoiceId)
          : undefined
        return {
          id: preset.publicId, name: preset.name, icon: preset.icon,
          defaultChoiceId: defaultChoice?.publicId ?? null,
          choices: choices.map((choice) => ({
            id: choice.publicId, displayName: choice.displayName, icon: choice.icon,
            action: { type: choice.actionType, ...(choice.action as Record<string, unknown>) },
          })),
        }
      }),
    })) }
  })

  app.get('/api/admin/codex-model-settings', async (request) => {
    requireAdmin(request)
    const rows = await db.select().from(models).where(and(
      eq(models.providerConnectionId, CODEX_PROVIDER_ID),
      eq(models.enabled, true),
    )).orderBy(asc(models.sortOrder), asc(models.createdAt))
    return { data: rows.map(codexModelSettings) }
  })

  app.patch('/api/admin/codex-model-settings/:modelId', async (request) => {
    const admin = requireAdmin(request)
    const { modelId } = z.object({ modelId: z.string().min(1) }).parse(request.params)
    const body = codexModelSettingsPatchSchema.parse(request.body)
    const [current] = await db.select().from(models).where(and(
      eq(models.id, modelId),
      eq(models.providerConnectionId, CODEX_PROVIDER_ID),
    )).limit(1)
    if (!current) throw notFound('Codex model')
    const safeMaximum = maximumCompactionThreshold(current.contextWindow)
    if (body.compactionThresholdTokens !== undefined && body.compactionThresholdTokens > safeMaximum) {
      throw new AppError(400, 'validation_error', `Compaction threshold cannot exceed ${safeMaximum} tokens for this model`)
    }
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx.update(models).set({
        minimumOutputReservationTokens: body.minimumOutputReservationTokens,
        compactionEnabled: true,
        compactionThresholdTokens: body.compactionThresholdTokens,
        compactionRetainedUserTokens: body.compactionRetainedUserTokens,
        updatedAt: new Date(),
      }).where(and(eq(models.id, modelId), eq(models.providerConnectionId, CODEX_PROVIDER_ID))).returning()
      if (!row) throw notFound('Codex model')
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'codex_model.settings.update', targetType: 'model', targetId: modelId,
      })
      return row
    })
    return codexModelSettings(updated)
  })

  app.post('/api/admin/models', async (request, reply) => {
    const admin = requireAdmin(request)
    const raw = z.object({ presets: chatPresetsSchema.default([]) }).passthrough().parse(request.body)
    const input = createModelSchema.parse(raw)
    if (input.id === UNKNOWN_MODEL_ID || isCodexModelId(input.id)) throw new AppError(409, 'reserved_model', 'This model ID is reserved by Pulpo')
    if (isManagedProviderId(input.providerConnectionId) || input.labId && isManagedLabId(input.labId)) {
      throw new AppError(409, 'managed_catalog', 'Managed catalog records cannot be used by admin models')
    }
    validateDefaultParameters(input.defaultParameters, input.allowedParameters)
    await validateFallback(input.id, input.fallbackModelId)
    await validateWarningLinks(input.id, input.warningMessage)
    if (input.customIconId) await requireCatalogIcon(input.customIconId)
    await validateDataRetentionTagId(input.dataRetentionTagId)
    await validatePresets(input.id, raw.presets, input.allowedParameters)
    await validateGrantUsers(input.allowedUserIds)
    const pricingId = newId()
    const labId = input.labId ?? INTERNAL_LAB_ID
    const sortOrder = await nextModelSortOrder(labId)
    await db.transaction(async (tx) => {
      await tx.insert(models).values({
        id: input.id,
        providerConnectionId: input.providerConnectionId,
        labId,
        upstreamModelId: input.upstreamModelId,
        name: input.name,
        description: input.description,
        warningMessage: input.warningMessage,
        warningDismissDays: input.warningDismissDays,
        sortOrder,
        enabled: input.enabled,
        visible: input.visible,
        hiddenPlatforms: input.hiddenPlatforms,
        restricted: input.restricted,
        logo: input.logo,
        customIconId: input.customIconId,
        dataRetentionTagId: input.dataRetentionTagId,
        systemPrompt: input.systemPrompt,
        agentEnabled: input.agentEnabled,
        agentInstructions: input.agentInstructions,
        defaultParameters: input.defaultParameters,
        promptCachingEnabled: input.promptCachingEnabled,
        interceptImagesWithOcr: input.interceptImagesWithOcr,
        contextWindow: input.contextWindow,
        maxOutputTokens: input.maxOutputTokens,
        minimumOutputReservationTokens: input.minimumOutputReservationTokens,
        compactionEnabled: input.compactionEnabled,
        compactionThresholdTokens: input.compactionThresholdTokens,
        compactionRetainedUserTokens: input.compactionRetainedUserTokens,
        executionMode: input.executionMode,
        tags: input.tags,
        allowedParameters: input.allowedParameters,
        useProviderCost: input.useProviderCost,
        fallbackModelId: input.fallbackModelId,
        maxRetries: input.maxRetries,
        retryDelaySeconds: input.retryDelaySeconds,
        stickyFallbackSeconds: input.stickyFallbackSeconds,
        firstTokenTimeoutEnabled: input.firstTokenTimeoutEnabled,
        firstTokenTimeoutSeconds: input.firstTokenTimeoutSeconds,
        slowStickyEnabled: input.slowStickyEnabled,
        slowStickyMinTokensPerSecond: input.slowStickyMinTokensPerSecond,
        slowStickyMinCompletionSeconds: input.slowStickyMinCompletionSeconds,
      })
      await tx.insert(modelPricingVersions).values({
        id: pricingId,
        modelId: input.id,
        inputPriceMicros: input.inputPriceMicros,
        cachedInputPriceMicros: input.cachedInputPriceMicros,
        cacheWritePriceMicros: input.cacheWritePriceMicros,
        outputPriceMicros: input.outputPriceMicros,
        perRequestPriceMicros: input.perRequestPriceMicros,
      })
      await replacePresets(tx, input.id, raw.presets)
      await replaceModelGrants(tx, input.id, input.allowedUserIds, admin.id)
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'model.create', targetType: 'model', targetId: input.id,
      })
    })
    reply.code(201)
    return { id: input.id, pricingVersionId: pricingId }
  })

  app.patch('/api/admin/models/:id', async (request) => {
    const admin = requireAdmin(request)
    const { id } = request.params as { id: string }
    if (id === UNKNOWN_MODEL_ID || isCodexModelId(id)) throw notFound('Model')
    const body = request.body as Record<string, unknown>
    if (body.providerConnectionId === CODEX_PROVIDER_ID || body.labId === CODEX_LAB_ID) {
      throw new AppError(409, 'managed_catalog', 'Managed catalog records cannot be used by admin models')
    }
    if (body.customIconId !== undefined && body.customIconId !== null) {
      await requireCatalogIcon(z.uuid().parse(body.customIconId))
    }
    const minimumOutputReservationTokens = createModelSchema.shape.minimumOutputReservationTokens.removeDefault().optional().parse(body.minimumOutputReservationTokens)
    const promptCachingEnabled = createModelSchema.shape.promptCachingEnabled.removeDefault().optional().parse(body.promptCachingEnabled)
    const warningMessage = createModelSchema.shape.warningMessage.removeDefault().optional().parse(body.warningMessage)
    const warningDismissDays = createModelSchema.shape.warningDismissDays.removeDefault().optional().parse(body.warningDismissDays)
    const hiddenPlatforms = modelHiddenPlatformsSchema.optional().parse(body.hiddenPlatforms)
    const restricted = z.boolean().optional().parse(body.restricted)
    const dataRetentionTagId = modelDataRetentionTagIdSchema.optional().parse(body.dataRetentionTagId)
    await validateDataRetentionTagId(dataRetentionTagId)
    const allowedUserIds = modelAllowedUserIdsSchema.optional().parse(body.allowedUserIds)
    const compactionPatch = z.object({
      compactionEnabled: z.boolean().optional(),
      compactionThresholdTokens: z.number().int().min(2_000).max(1_000_000).optional(),
      compactionRetainedUserTokens: createModelSchema.shape.compactionRetainedUserTokens.removeDefault().optional(),
    }).parse(body)
    const [current] = await db.select().from(models).where(eq(models.id, id)).limit(1)
    if (!current) throw notFound('Model')
    const parsedPresets = body.presets === undefined ? undefined : chatPresetsSchema.parse(body.presets)
    const effectiveAllowed = Array.isArray(body.allowedParameters) ? body.allowedParameters.filter((value): value is string => typeof value === 'string') : current.allowedParameters as string[]
    const effectiveDefaults = body.defaultParameters && typeof body.defaultParameters === 'object' && !Array.isArray(body.defaultParameters) ? body.defaultParameters as Record<string, unknown> : current.defaultParameters as Record<string, unknown>
    validateDefaultParameters(effectiveDefaults, effectiveAllowed)
    if (parsedPresets) await validatePresets(id, parsedPresets, effectiveAllowed)
    if (body.fallbackModelId !== undefined) await validateFallback(id, typeof body.fallbackModelId === 'string' ? body.fallbackModelId : null)
    await validateWarningLinks(id, warningMessage)
    if (allowedUserIds) await validateGrantUsers(allowedUserIds)
    const currentLabId = current.labId ?? INTERNAL_LAB_ID
    const requestedLabId = typeof body.labId === 'string' ? body.labId : body.labId === null ? INTERNAL_LAB_ID : currentLabId
    const labChanged = requestedLabId !== currentLabId
    const sortOrder = labChanged ? await nextModelSortOrder(requestedLabId) : current.sortOrder
    const [updated] = await db.update(models).set({
      name: typeof body.name === 'string' ? body.name : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      warningMessage,
      warningDismissDays,
      upstreamModelId: typeof body.upstreamModelId === 'string' ? body.upstreamModelId : undefined,
      providerConnectionId: typeof body.providerConnectionId === 'string' ? body.providerConnectionId : undefined,
      labId: labChanged ? requestedLabId : undefined,
      sortOrder: labChanged ? sortOrder : undefined,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      visible: typeof body.visible === 'boolean' ? body.visible : undefined,
      hiddenPlatforms,
      restricted,
      logo: typeof body.logo === 'string' ? body.logo : body.logo === null ? null : undefined,
      customIconId: typeof body.customIconId === 'string' ? body.customIconId : body.customIconId === null ? null : undefined,
      dataRetentionTagId,
      systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : undefined,
      agentEnabled: typeof body.agentEnabled === 'boolean' ? body.agentEnabled : undefined,
      agentInstructions: typeof body.agentInstructions === 'string' ? body.agentInstructions : undefined,
      defaultParameters: body.defaultParameters && typeof body.defaultParameters === 'object' ? body.defaultParameters : undefined,
      promptCachingEnabled,
      interceptImagesWithOcr: typeof body.interceptImagesWithOcr === 'boolean' ? body.interceptImagesWithOcr : undefined,
      contextWindow: typeof body.contextWindow === 'number' ? body.contextWindow : undefined,
      minimumOutputReservationTokens,
      maxOutputTokens: typeof body.maxOutputTokens === 'number' ? body.maxOutputTokens : undefined,
      compactionEnabled: compactionPatch.compactionEnabled,
      compactionThresholdTokens: compactionPatch.compactionThresholdTokens,
      compactionRetainedUserTokens: compactionPatch.compactionRetainedUserTokens,
      executionMode: body.executionMode === 'background' ? 'background' : body.executionMode === 'stream' ? 'stream' : undefined,
      tags: Array.isArray(body.tags) ? body.tags : undefined,
      allowedParameters: Array.isArray(body.allowedParameters) ? body.allowedParameters : undefined,
      useProviderCost: typeof body.useProviderCost === 'boolean' ? body.useProviderCost : undefined,
      fallbackModelId: typeof body.fallbackModelId === 'string' ? body.fallbackModelId : body.fallbackModelId === null ? null : undefined,
      maxRetries: typeof body.maxRetries === 'number' ? body.maxRetries : undefined,
      retryDelaySeconds: typeof body.retryDelaySeconds === 'number' ? body.retryDelaySeconds : undefined,
      stickyFallbackSeconds: typeof body.stickyFallbackSeconds === 'number' ? body.stickyFallbackSeconds : undefined,
      firstTokenTimeoutEnabled: typeof body.firstTokenTimeoutEnabled === 'boolean' ? body.firstTokenTimeoutEnabled : undefined,
      firstTokenTimeoutSeconds: typeof body.firstTokenTimeoutSeconds === 'number' ? body.firstTokenTimeoutSeconds : undefined,
      slowStickyEnabled: typeof body.slowStickyEnabled === 'boolean' ? body.slowStickyEnabled : undefined,
      slowStickyMinTokensPerSecond: typeof body.slowStickyMinTokensPerSecond === 'number' ? body.slowStickyMinTokensPerSecond : undefined,
      slowStickyMinCompletionSeconds: typeof body.slowStickyMinCompletionSeconds === 'number' ? body.slowStickyMinCompletionSeconds : undefined,
      updatedAt: new Date(),
    }).where(eq(models.id, id)).returning()
    if (['inputPriceMicros', 'cachedInputPriceMicros', 'cacheWritePriceMicros', 'outputPriceMicros', 'perRequestPriceMicros'].some((key) => typeof body[key] === 'number')) {
      const [currentPricing] = await db.select().from(modelPricingVersions)
        .where(and(eq(modelPricingVersions.modelId, id), isNull(modelPricingVersions.effectiveTo))).limit(1)
      if (!currentPricing) throw notFound('Model pricing')
      await db.update(modelPricingVersions).set({ effectiveTo: new Date() }).where(and(eq(modelPricingVersions.modelId, id), isNull(modelPricingVersions.effectiveTo)))
      await db.insert(modelPricingVersions).values({
        id: newId(), modelId: id,
        inputPriceMicros: typeof body.inputPriceMicros === 'number' ? body.inputPriceMicros : currentPricing.inputPriceMicros,
        cachedInputPriceMicros: typeof body.cachedInputPriceMicros === 'number' ? body.cachedInputPriceMicros : currentPricing.cachedInputPriceMicros,
        cacheWritePriceMicros: typeof body.cacheWritePriceMicros === 'number' ? body.cacheWritePriceMicros : currentPricing.cacheWritePriceMicros,
        outputPriceMicros: typeof body.outputPriceMicros === 'number' ? body.outputPriceMicros : currentPricing.outputPriceMicros,
        perRequestPriceMicros: typeof body.perRequestPriceMicros === 'number' ? body.perRequestPriceMicros : currentPricing.perRequestPriceMicros,
      })
    }
    if (parsedPresets) await db.transaction((tx) => replacePresets(tx, id, parsedPresets))
    if (allowedUserIds) await db.transaction((tx) => replaceModelGrants(tx, id, allowedUserIds, admin.id))
    await db.insert(auditEvents).values({ id: newId(), actorUserId: admin.id, action: 'model.update', targetType: 'model', targetId: id })
    return { ...updated, allowedUserIds: (await modelGrantUserIds(id)).get(id) ?? [] }
  })

  app.delete('/api/admin/models/:id', async (request, reply) => {
    const admin = requireAdmin(request)
    const { id } = request.params as { id: string }
    if (isCodexModelId(id)) throw notFound('Model')
    await deleteCatalogModel(id, admin.id)
    reply.code(204).send()
  })
}
