import { eq, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { agentCostLimitMicrosSchema, chatSortModeSchema, colorThemeIdSchema, customThemesSchema, fileAccessModeSchema, fileDoubleClickActionSchema, newChatAutoExpireSchema, trashColorSchema } from '@pulpo/contracts'
import { requireUser } from '../auth/service.js'
import { db } from '../database/client.js'
import { userPreferences, users } from '../database/schema.js'
import { AppError } from '../lib/errors.js'
import { publishStateChange } from '../responses/events.js'
import { embeddingQueue, queueTrashPurge } from '../jobs.js'
import { DEFAULT_TRASH_RETENTION, parseTrashRetention, trashRetentionValues } from '../chats/trash.js'
import { normalizedPreferencePatch, preferencesWithModelDefaults } from './model-preferences.js'
import { automaticChatExpirationValues, parseAutomaticChatExpiration } from '../chats/expiration.js'
import { parseAuthSettings, parsePersonalizationSettings } from './application-settings.js'
import { getApplicationSetting, getApplicationSettings } from './cache.js'
import { lockUserSettings } from './account-preferences.js'
import { withNewAccountModelDefaults } from './new-account-defaults.js'
import { registerInstanceColorThemeRoutes } from './instance-color-themes.js'
import { deleteUserEpisodicMemory } from '../episodic-memory/indexer.js'
import { scheduleUserIndex } from '../episodic-memory/queue.js'
import {
  listMemoryDocumentRevisions,
  MemoryDocumentError,
  readMemoryDocument,
  restoreMemoryDocumentRevision,
  updateMemoryDocument,
} from '../memory-document/service.js'

const preferencesSchema = z.record(z.string(), z.unknown())

export async function registerSettingsRoutes(app: FastifyInstance): Promise<void> {
  registerInstanceColorThemeRoutes(app)

  app.get('/api/settings', async (request) => {
    const user = requireUser(request)
    const [[row], appSettings] = await Promise.all([
      db.select().from(userPreferences).where(eq(userPreferences.userId, user.id)).limit(1),
      getApplicationSettings(['auth', 'personalization']),
    ])
    const authSettings = parseAuthSettings(appSettings.get('auth'))
    const { values, followedModelDefaults } = withNewAccountModelDefaults(
      preferencesWithModelDefaults(row?.values as Record<string, unknown> | undefined),
      authSettings,
    )
    return {
      values: {
        ...values,
        trashRetention: parseTrashRetention(values?.trashRetention ?? DEFAULT_TRASH_RETENTION),
        automaticChatExpiration: parseAutomaticChatExpiration(values?.automaticChatExpiration),
      },
      followedModelDefaults,
      newAccountFavoriteModelIds: authSettings.newAccountModelDefaults.favoriteModelIds,
      instructionPresets: parsePersonalizationSettings(appSettings.get('personalization')).instructionPresets,
      updatedAt: row?.updatedAt.toISOString() ?? null,
    }
  })

  app.patch('/api/settings', async (request) => {
    const user = requireUser(request)
    const patch = normalizedPreferencePatch(preferencesSchema.parse(request.body))
    if ('trashRetention' in patch && !trashRetentionValues.includes(patch.trashRetention as typeof trashRetentionValues[number])) {
      throw new AppError(400, 'invalid_trash_retention', 'Choose a valid trash retention period')
    }
    if ('automaticChatExpiration' in patch && !automaticChatExpirationValues.includes(patch.automaticChatExpiration as typeof automaticChatExpirationValues[number])) {
      throw new AppError(400, 'invalid_chat_expiration', 'Choose a valid automatic chat expiration period')
    }
    if ('newChatAutoExpire' in patch && !newChatAutoExpireSchema.safeParse(patch.newChatAutoExpire).success) {
      throw new AppError(400, 'invalid_new_chat_expiration', 'Choose whether new chats should expire automatically')
    }
    if ('chatSortMode' in patch && !chatSortModeSchema.safeParse(patch.chatSortMode).success) {
      throw new AppError(400, 'invalid_chat_sort_mode', 'Choose a valid chat order')
    }
    if ('fileDoubleClickAction' in patch && !fileDoubleClickActionSchema.safeParse(patch.fileDoubleClickAction).success) {
      throw new AppError(400, 'invalid_file_double_click_action', 'Choose what double-clicking a file does')
    }
    if ('trashColor' in patch && !trashColorSchema.safeParse(patch.trashColor).success) {
      throw new AppError(400, 'invalid_trash_color', 'Choose a valid trash color')
    }
    if ('colorTheme' in patch && !colorThemeIdSchema.safeParse(patch.colorTheme).success) {
      throw new AppError(400, 'invalid_color_theme', 'Choose a valid color theme')
    }
    if ('customThemes' in patch) {
      const themes = customThemesSchema.safeParse(patch.customThemes)
      if (!themes.success) throw new AppError(400, 'invalid_custom_themes', themes.error.issues[0]?.message ?? 'Check your custom themes')
      patch.customThemes = themes.data
    }
    if ('showPromptSuggestions' in patch && typeof patch.showPromptSuggestions !== 'boolean') {
      throw new AppError(400, 'invalid_prompt_suggestions_setting', 'Choose whether prompt suggestions should be shown')
    }
    if ('showModelWarnings' in patch && typeof patch.showModelWarnings !== 'boolean') {
      throw new AppError(400, 'invalid_model_warnings_setting', 'Choose whether model warnings should be shown')
    }
    if ('composerSyncEnabled' in patch && typeof patch.composerSyncEnabled !== 'boolean') {
      throw new AppError(400, 'invalid_composer_sync_setting', 'Choose whether composer drafts should sync')
    }
    if ('memoryEnabled' in patch && typeof patch.memoryEnabled !== 'boolean') {
      throw new AppError(400, 'invalid_memory_setting', 'Choose whether Memories should be enabled')
    }
    if ('agentCostLimitEnabled' in patch && typeof patch.agentCostLimitEnabled !== 'boolean') {
      throw new AppError(400, 'invalid_agent_cost_limit_setting', 'Choose whether Agent responses should pause at a cost limit')
    }
    if ('agentCostLimitMicros' in patch && !agentCostLimitMicrosSchema.safeParse(patch.agentCostLimitMicros).success) {
      throw new AppError(400, 'invalid_agent_cost_limit', 'Choose an Agent cost limit between $0.01 and $1,000')
    }
    if ('agentFilesAskBeforeBrowsing' in patch && typeof patch.agentFilesAskBeforeBrowsing !== 'boolean') {
      throw new AppError(400, 'invalid_agent_files_browsing_setting', 'Choose whether to be asked before the agent browses your Files')
    }
    if ('agentFileChangeMode' in patch && !fileAccessModeSchema.safeParse(patch.agentFileChangeMode).success) {
      throw new AppError(400, 'invalid_agent_file_change_mode', 'Choose what the agent may change in your Files')
    }
    if ('quizzesEnabled' in patch && typeof patch.quizzesEnabled !== 'boolean') {
      throw new AppError(400, 'invalid_quizzes_setting', 'Choose whether interactive quizzes should be enabled')
    }
    let previousTrashRetention = DEFAULT_TRASH_RETENTION
    let previousMemoryEnabled = false
    let saved: typeof userPreferences.$inferSelect | undefined
    let stateRevision: number | undefined
    await db.transaction(async (tx) => {
      // Per-user lock serializes this account's PATCHes against each other and management applies
      // without blocking unrelated accounts or response admission.
      await lockUserSettings(tx, user.id)
      const [existing] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, user.id)).limit(1)
      previousTrashRetention = parseTrashRetention((existing?.values as Record<string, unknown> | undefined)?.trashRetention)
      previousMemoryEnabled = (existing?.values as { memoryEnabled?: unknown } | undefined)?.memoryEnabled === true
      const insertValues = preferencesWithModelDefaults(patch)
      const defaults = JSON.stringify(preferencesWithModelDefaults())
      const patchJson = JSON.stringify(patch)
      ;[saved] = await tx.insert(userPreferences).values({ userId: user.id, values: insertValues })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            // One SQL expression prevents concurrent PATCH requests from losing unrelated fields.
            values: sql`${defaults}::jsonb || ${userPreferences.values} || ${patchJson}::jsonb`,
            updatedAt: new Date(),
          },
        }).returning()
      const [revision] = await tx.update(users).set({
        stateRevision: sql`${users.stateRevision} + 1`,
      }).where(eq(users.id, user.id)).returning({ revision: users.stateRevision })
      stateRevision = revision?.revision
    })
    const trashRetentionChanged = 'trashRetention' in patch && parseTrashRetention(patch.trashRetention) !== previousTrashRetention
    if (stateRevision !== undefined) {
      await publishStateChange({
        userId: user.id,
        revision: stateRevision,
        scopes: trashRetentionChanged ? ['settings', 'chats'] : ['settings'],
      })
    }
    if (trashRetentionChanged) {
      await queueTrashPurge(user.id, 'settings')
    }
    if ('memoryEnabled' in patch && patch.memoryEnabled !== previousMemoryEnabled) {
      const enabled = patch.memoryEnabled === true
      if (!enabled) {
        const jobs = await embeddingQueue.getJobs(['waiting', 'delayed', 'prioritized'])
        await Promise.all(jobs.filter((job) => 'userId' in job.data && job.data.userId === user.id).map((job) => job.remove()))
        await deleteUserEpisodicMemory(user.id)
      } else {
        await scheduleUserIndex(user.id, 'memory-consent-enabled')
      }
    }
    const authValue = await getApplicationSetting('auth')
    const { values } = withNewAccountModelDefaults(
      preferencesWithModelDefaults(saved!.values as Record<string, unknown>),
      parseAuthSettings(authValue),
    )
    return {
      values: {
        ...values,
        trashRetention: parseTrashRetention(values?.trashRetention ?? DEFAULT_TRASH_RETENTION),
        automaticChatExpiration: parseAutomaticChatExpiration(values?.automaticChatExpiration),
      },
      updatedAt: saved!.updatedAt.toISOString(),
    }
  })

  app.get('/api/memory-document', async (request) => {
    const user = requireUser(request)
    const document = await readMemoryDocument(user.id)
    return { ...document, updatedAt: document.updatedAt?.toISOString() ?? null }
  })

  app.put('/api/memory-document', async (request, reply) => {
    const user = requireUser(request)
    const input = z.object({
      content: z.string(),
      expectedRevision: z.number().int().nonnegative(),
    }).parse(request.body)
    try {
      const document = await updateMemoryDocument({
        userId: user.id,
        expectedRevision: input.expectedRevision,
        content: input.content,
        editor: 'user',
        summary: input.content.trim() ? 'Edited in Settings' : 'Cleared in Settings',
      })
      return { ...document, updatedAt: document.updatedAt?.toISOString() ?? null }
    } catch (error) {
      if (!(error instanceof MemoryDocumentError)) throw error
      if (error.code === 'memory_document_conflict') {
        return reply.code(409).send({ error: {
          message: error.message,
          type: 'invalid_request_error',
          code: error.code,
          param: 'expectedRevision',
        }, currentRevision: error.currentRevision })
      }
      throw new AppError(400, error.code, error.message)
    }
  })

  app.get('/api/memory-document/revisions', async (request) => {
    const user = requireUser(request)
    const revisions = await listMemoryDocumentRevisions(user.id)
    return { data: revisions.map((revision) => ({
      ...revision,
      versionCreatedAt: revision.versionCreatedAt.toISOString(),
      supersededAt: revision.supersededAt.toISOString(),
    })) }
  })

  app.post('/api/memory-document/revisions/:id/restore', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const input = z.object({ expectedRevision: z.number().int().nonnegative() }).parse(request.body)
    try {
      const document = await restoreMemoryDocumentRevision({ userId: user.id, revisionId: id, expectedRevision: input.expectedRevision })
      return { ...document, updatedAt: document.updatedAt?.toISOString() ?? null }
    } catch (error) {
      if (!(error instanceof MemoryDocumentError)) throw error
      if (error.code === 'memory_document_conflict') {
        return reply.code(409).send({ error: {
          message: error.message,
          type: 'invalid_request_error',
          code: error.code,
          param: 'expectedRevision',
        }, currentRevision: error.currentRevision })
      }
      throw new AppError(error.code === 'memory_document_revision_not_found' ? 404 : 400, error.code, error.message)
    }
  })
}
