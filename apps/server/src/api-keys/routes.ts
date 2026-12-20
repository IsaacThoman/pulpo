import argon2 from 'argon2'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { and, asc, eq, gte, inArray, ne, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { createApiKeySchema, updateApiKeySchema } from '@pulpo/contracts'
import { db } from '../database/client.js'
import { apiKeyModelPermissions, apiKeys, modelPresetChoices, modelPresets, models, usageEvents, users } from '../database/schema.js'
import { AppError, unauthorized } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { randomToken } from '../lib/crypto.js'
import { decryptSecret, encryptSecret } from '../lib/crypto.js'
import { requireUser, serializeUser } from '../auth/service.js'
import { createRedis } from '../redis.js'
import { getConfig } from '../config.js'
import { parseAuthSettings } from '../settings/application-settings.js'
import { getApplicationSetting } from '../settings/cache.js'
import { modelPermissionAllows } from './model-permissions.js'
import { apiKeyOwnerCanSpend } from './access.js'
import { CODEX_PROVIDER_ID, isCodexModelId } from '../codex/constants.js'
import { modelAccessibleToUserCondition } from '../catalog/model-access.js'

const API_KEY_PROOF_CACHE_MAX = 2_048
const API_KEY_LAST_USED_THROTTLE_MS = 5 * 60 * 1_000
const API_KEY_TOUCH_CACHE_MAX = 10_000

// Process-ephemeral key binds cached proofs to this process; key status, user status, and scopes
// are ALWAYS queried live from Postgres on every request.
const processProofKey = randomBytes(32)
const verifiedSecretProofs = new Map<string, Buffer>()
const recentApiKeyTouches = new Map<string, number>()

function secretProof(secret: string): Buffer {
  return createHmac('sha256', processProofKey).update(secret).digest()
}

function recordApiKeyTouch(keyId: string, nowMs: number): void {
  recentApiKeyTouches.delete(keyId)
  recentApiKeyTouches.set(keyId, nowMs)
  if (recentApiKeyTouches.size > API_KEY_TOUCH_CACHE_MAX) {
    const oldestKey = recentApiKeyTouches.keys().next().value
    if (oldestKey !== undefined) recentApiKeyTouches.delete(oldestKey)
  }
}

/**
 * Pure deterministic proof check for `(secretHash, secret)`. Must only be called AFTER
 * loading the live key/user row from Postgres so disabled/deleted/rotated keys fail immediately.
 */
export async function verifyApiKeySecret(
  secretHash: string,
  secret: string,
  verifyArgon2: (hash: string, candidate: string) => Promise<boolean> = argon2.verify,
): Promise<boolean> {
  const candidate = secretProof(secret)
  const cached = verifiedSecretProofs.get(secretHash)
  if (cached) {
    if (cached.length === candidate.length && timingSafeEqual(cached, candidate)) {
      verifiedSecretProofs.delete(secretHash)
      verifiedSecretProofs.set(secretHash, cached)
      return true
    }
    return false
  }
  if (!(await verifyArgon2(secretHash, secret))) return false
  if (verifiedSecretProofs.size >= API_KEY_PROOF_CACHE_MAX) {
    const oldestHash = verifiedSecretProofs.keys().next().value
    if (oldestHash !== undefined) verifiedSecretProofs.delete(oldestHash)
  }
  verifiedSecretProofs.set(secretHash, candidate)
  return true
}

/** @internal Test helper to reset in-memory secret proof and lastUsedAt throttle caches. */
export function resetApiKeyAuthCachesForTests(): void {
  verifiedSecretProofs.clear()
  recentApiKeyTouches.clear()
}

async function assertApiKeysEnabled(): Promise<void> {
  const setting = await getApplicationSetting('auth')
  if (!parseAuthSettings(setting).apiKeysEnabled) throw new AppError(403, 'api_keys_disabled', 'API keys are disabled by the administrator', 'permission_error')
}

export async function authenticateApiKey(request: FastifyRequest, requiredScope: 'responses' | 'models') {
  await assertApiKeysEnabled()
  // Anthropic clients send keys in `x-api-key`; OpenAI clients use a bearer token.
  const authorization = request.headers.authorization
  const headerKey = request.headers['x-api-key']
  const secret = authorization?.startsWith('Bearer sk-pulpo-')
    ? authorization.slice(7)
    : typeof headerKey === 'string' && headerKey.startsWith('sk-pulpo-') ? headerKey : undefined
  if (!secret) throw unauthorized('Invalid API key')
  const prefix = secret.split('.', 1)[0]
  // Always query key and user status live from Postgres so revocation/blocking is immediate.
  const [row] = await db
    .select({ key: apiKeys, user: users })
    .from(apiKeys)
    .innerJoin(users, eq(apiKeys.userId, users.id))
    .where(and(eq(apiKeys.prefix, prefix!), eq(apiKeys.status, 'active')))
    .limit(1)
  if (!row || !apiKeyOwnerCanSpend(row.user) || !(await verifyApiKeySecret(row.key.secretHash, secret))) throw unauthorized('Invalid API key')
  const scopes = row.key.scopes as string[]
  if (!scopes.includes(requiredScope)) throw new AppError(403, 'scope_missing', `API key lacks the ${requiredScope} scope`, 'permission_error')
  const nowMs = Date.now()
  const lastUsedMs = Math.max(
    row.key.lastUsedAt?.getTime() ?? 0,
    recentApiKeyTouches.get(row.key.id) ?? 0,
  )
  if (nowMs - lastUsedMs > API_KEY_LAST_USED_THROTTLE_MS) {
    recordApiKeyTouch(row.key.id, nowMs)
    void db.update(apiKeys).set({ lastUsedAt: new Date(nowMs) }).where(eq(apiKeys.id, row.key.id)).catch((error) => {
      console.warn('[api-keys] failed to update apiKey lastUsedAt', error)
    })
  }
  request.apiKeyId = row.key.id
  request.user = serializeUser(row.user)
  return row.key
}

export async function assertApiKeyModelAllowed(apiKeyId: string, modelId: string): Promise<void> {
  if (!(await apiKeyModelAllowed(apiKeyId, modelId))) {
    throw new AppError(403, 'model_not_allowed', 'This API key cannot use the selected model', 'permission_error')
  }
}

async function loadApiKeyModelPermissionContext(apiKeyId: string) {
  const permissions = await db.select({ modelId: apiKeyModelPermissions.modelId }).from(apiKeyModelPermissions).where(eq(apiKeyModelPermissions.apiKeyId, apiKeyId))
  const permittedModelIds = permissions.map((permission) => permission.modelId)
  if (permittedModelIds.length === 0) return { permittedModelIds, catalog: [], redirects: [] }
  const [catalog, redirectRows] = await Promise.all([
    db.select({ id: models.id, enabled: models.enabled, visible: models.visible, fallbackModelId: models.fallbackModelId }).from(models),
    db.select({ modelId: modelPresets.modelId, action: modelPresetChoices.action })
      .from(modelPresetChoices)
      .innerJoin(modelPresets, eq(modelPresets.id, modelPresetChoices.presetId))
      .where(eq(modelPresetChoices.actionType, 'redirect')),
  ])
  const redirects = redirectRows.flatMap((row) => {
    const targetModelId = (row.action as { modelId?: unknown }).modelId
    return typeof targetModelId === 'string' ? [{ modelId: row.modelId, targetModelId }] : []
  })
  return { permittedModelIds, catalog, redirects }
}

export async function apiKeyModelAllowed(apiKeyId: string, modelId: string): Promise<boolean> {
  const context = await loadApiKeyModelPermissionContext(apiKeyId)
  return context.permittedModelIds.length === 0
    || modelPermissionAllows(modelId, context.permittedModelIds, context.catalog, context.redirects)
}

export async function filterApiKeyAllowedModels<T extends { id: string }>(apiKeyId: string, rows: T[]): Promise<T[]> {
  const context = await loadApiKeyModelPermissionContext(apiKeyId)
  if (context.permittedModelIds.length === 0) return rows
  return rows.filter((row) => modelPermissionAllows(row.id, context.permittedModelIds, context.catalog, context.redirects))
}

export async function registerApiKeyRoutes(app: FastifyInstance): Promise<void> {
  const redis = createRedis()
  app.addHook('onClose', async () => { await redis.quit() })
  app.get('/api/api-keys', async (request) => {
    const user = requireUser(request)
    const [authSetting, rows] = await Promise.all([
      getApplicationSetting('auth'),
      db.select().from(apiKeys).where(eq(apiKeys.userId, user.id)),
    ])
    const enabled = parseAuthSettings(authSetting).apiKeysEnabled
    if (!rows.length) return { enabled, data: [] }
    const keyIds = rows.map((row) => row.id)
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1))
    const [permissionRows, spendRows] = await Promise.all([
      db.select({
        apiKeyId: apiKeyModelPermissions.apiKeyId,
        modelId: apiKeyModelPermissions.modelId,
      }).from(apiKeyModelPermissions).where(inArray(apiKeyModelPermissions.apiKeyId, keyIds)),
      db.select({
        apiKeyId: usageEvents.apiKeyId,
        lifetime: sql<number>`coalesce(sum(${usageEvents.costMicros}), 0)::bigint`,
        monthly: sql<number>`coalesce(sum(${usageEvents.costMicros}) filter (where ${gte(usageEvents.createdAt, monthStart)}), 0)::bigint`,
      }).from(usageEvents)
        .where(inArray(usageEvents.apiKeyId, keyIds))
        .groupBy(usageEvents.apiKeyId),
    ])
    const modelsByKey = new Map<string, string[]>()
    for (const item of permissionRows) {
      const list = modelsByKey.get(item.apiKeyId)
      if (list) list.push(item.modelId)
      else modelsByKey.set(item.apiKeyId, [item.modelId])
    }
    const spendByKey = new Map(spendRows.flatMap((row) => (
      row.apiKeyId ? [[row.apiKeyId, {
        monthly: Number(row.monthly ?? 0),
        lifetime: Number(row.lifetime ?? 0),
      }] as const] : []
    )))
    return {
      enabled,
      data: rows.map(({ secretHash: _, ...row }) => {
        const spend = spendByKey.get(row.id)
        return {
          ...row,
          allowedModels: modelsByKey.get(row.id) ?? [],
          spentThisMonthMicros: spend?.monthly ?? 0,
          spentLifetimeMicros: spend?.lifetime ?? 0,
        }
      }),
    }
  })

  app.get('/api/api-keys/:id/models', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [key] = await db.select({ id: apiKeys.id }).from(apiKeys)
      .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, user.id))).limit(1)
    if (!key) throw new AppError(404, 'not_found', 'API key not found')
    // Match the public model catalog and its fallback/preset permission rules.
    const rows = await db.select({ id: models.id, name: models.name }).from(models).where(and(
      eq(models.enabled, true), eq(models.visible, true), ne(models.providerConnectionId, CODEX_PROVIDER_ID),
      modelAccessibleToUserCondition(user.id),
    )).orderBy(asc(models.sortOrder), asc(models.createdAt))
    return { data: await filterApiKeyAllowedModels(key.id, rows) }
  })

  app.post('/api/api-keys', async (request, reply) => {
    const user = requireUser(request)
    await assertApiKeysEnabled()
    const input = createApiKeySchema.parse(request.body)
    if (input.allowedModels.some(isCodexModelId)) {
      throw new AppError(400, 'codex_ui_only', 'Codex subscription models cannot be assigned to Pulpo API keys')
    }
    const idempotencyKey = request.headers['idempotency-key'] as string | undefined
    const redisKey = idempotencyKey ? `pulpo:idempotency:api-key:${user.id}:${idempotencyKey}` : null
    if (redisKey) {
      const cached = await redis.get(redisKey)
      if (cached) {
        reply.code(201)
        return JSON.parse(decryptSecret(cached, getConfig().ENCRYPTION_KEY))
      }
    }
    const id = newId()
    const prefix = `sk-pulpo-${randomToken(6)}`
    const secret = `${prefix}.${randomToken(32)}`
    await db.transaction(async (tx) => {
      await tx.insert(apiKeys).values({
        id,
        userId: user.id,
        name: input.name,
        prefix,
        secretHash: await argon2.hash(secret, { type: argon2.argon2id }),
        scopes: input.scopes,
        monthlyBudgetMicros: input.monthlyBudgetMicros,
        lifetimeBudgetMicros: input.lifetimeBudgetMicros,
      })
      if (input.allowedModels.length > 0) {
        await tx.insert(apiKeyModelPermissions).values(input.allowedModels.map((modelId) => ({ apiKeyId: id, modelId })))
      }
    })
    const result = { id, prefix, secret }
    if (redisKey) await redis.set(redisKey, encryptSecret(JSON.stringify(result), getConfig().ENCRYPTION_KEY), 'EX', 86_400, 'NX')
    reply.code(201)
    return result
  })

  app.patch('/api/api-keys/:id', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const input = updateApiKeySchema.parse(request.body)
    const { allowedModels, enabled, ...settings } = input
    if (allowedModels?.some(isCodexModelId)) {
      throw new AppError(400, 'codex_ui_only', 'Codex subscription models cannot be assigned to Pulpo API keys')
    }
    await db.transaction(async (tx) => {
      const values = {
        ...settings,
        ...(enabled !== undefined ? { status: enabled ? 'active' as const : 'disabled' as const, disabledAt: enabled ? null : new Date() } : {}),
      }
      const ownedKey = and(eq(apiKeys.id, id), eq(apiKeys.userId, user.id))
      // Lock the owned key before replacing permissions, including model-only edits.
      const result = Object.values(values).some((value) => value !== undefined)
        ? await tx.update(apiKeys).set(values).where(ownedKey).returning({ id: apiKeys.id })
        : await tx.select({ id: apiKeys.id }).from(apiKeys).where(ownedKey).for('update')
      if (!result.length) throw new AppError(404, 'not_found', 'API key not found')
      if (allowedModels !== undefined) {
        await tx.delete(apiKeyModelPermissions).where(eq(apiKeyModelPermissions.apiKeyId, id))
        if (allowedModels.length > 0) {
          await tx.insert(apiKeyModelPermissions).values([...new Set(allowedModels)].map((modelId) => ({ apiKeyId: id, modelId })))
        }
      }
    })
    return { id, ...input }
  })

  app.delete('/api/api-keys/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const deleted = await db.delete(apiKeys).where(and(eq(apiKeys.id, id), eq(apiKeys.userId, user.id))).returning({ id: apiKeys.id })
    if (!deleted.length) throw new AppError(404, 'not_found', 'API key not found')
    reply.code(204).send()
  })
}
