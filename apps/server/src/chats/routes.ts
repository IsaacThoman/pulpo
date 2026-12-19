import { historyPageQuery, loadActiveScopedChatTurns, loadHistoryPage, normalizePublicResponseRow, publicResponseColumns } from './history-page.js'
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from 'drizzle-orm'
import { union } from 'drizzle-orm/pg-core'
import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { type QueuedMessage, createChatResponseSchema, createChatSchema, createQueuedMessageSchema, filesPermissionAnswerSchema, findCostLimitItem, findFilesPermissionItems, reorderQueuedMessageSchema, startChatSchema, updateChatSchema, updateQueuedMessageSchema, type StateInvalidationScope } from '@pulpo/contracts'
import { db } from '../database/client.js'
import { attachments, chatImportSources, chats, models, requestLogs, responses, usageEvents, users, workspaceLeases } from '../database/schema.js'
import { billingUserForRequest, requireUser } from '../auth/service.js'
import { AppError, forbidden, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { createResponse, toSnapshot } from '../responses/service.js'
import { responseCompactionStrategy, responseSearchVectorSql } from '../responses/search-vector.js'
import { publishChatStarted, publishStateChange, requestCancellation } from '../responses/events.js'
import { publishAdminUsage } from '../admin/usage-events.js'
import { queueTrashPurge } from '../jobs.js'
import { cancelChatWork, getTrashRetention, markChatsForPurge, purgeAtFor, trashedChatValues } from './trash.js'
import { planDuplicateTree } from './duplicate.js'
import { toPublicChat, toPublicChatResponses, withoutWorkspaceScope } from './public.js'
import { assertFileScope, defaultFileChangeMode, mergedFileAccessSql, scopedFileAccess } from './file-scope.js'
import { recordFilesPermissionDecision } from '../files/agent/permission.js'
import { patchAccountPreferences } from '../settings/account-preferences.js'
import { chatFolderId } from '../files/chat-items.js'
import { topChatOrder, topSortOrder } from '../files/order.js'
import { recoverChats, trashChats } from './trash-service.js'
import { responseAttachmentIds } from '../messages/input.js'
import { parseResponseUsage } from '../responses/usage.js'
import {
  accessibleChatCondition,
  scheduleTemporaryChatExpiry,
  temporaryChatExpiresAt,
  temporaryChatIsExpired,
} from './temporary.js'
import { advanceMessageQueue, createQueuedMessage, deleteQueuedMessage, listQueuedMessages, reorderQueuedMessage, updateQueuedMessage } from './message-queue.js'
import { automaticChatExpiresAt, getAutomaticChatExpiration, normalChatIsExpired, scheduleNormalChatExpiry } from './expiration.js'
import { workspaceContinueWithoutAgentIsAvailable } from '../agent/capacity.js'
import { requestCostLimitContinue } from '../agent/cost-limit.js'
import { scheduleChatIndex, scheduleUserIndex } from '../episodic-memory/queue.js'
import { createChatExportPayload } from './export-format.js'
import { importedModelIdentity } from './modelIdentity.js'
import { assertModelsAvailableOnPlatform } from '../catalog/model-platforms.js'
import { assertModelsAccessibleToUser } from '../catalog/model-access.js'
import { clientAttributionForRequest } from '../analytics/capture.js'

export const CHAT_IMPORT_ROUTE_OPTIONS = { bodyLimit: 100 * 1024 * 1024 } as const

const chatListColumns = {
  id: chats.id,
  userId: chats.userId,
  folderId: chats.folderId,
  inFilesRoot: chats.inFilesRoot,
  title: chats.title,
  modelId: chats.modelId,
  pinned: chats.pinned,
  sortOrder: chats.sortOrder,
  temporary: chats.temporary,
  fileScopeIds: chats.fileScopeIds,
  fileScopeAccess: chats.fileScopeAccess,
  fileChangeMode: chats.fileChangeMode,
  filesBrowseAllowed: chats.filesBrowseAllowed,
  activeBranchLeafId: chats.activeBranchLeafId,
  activeResponseId: chats.activeResponseId,
  expiresAt: chats.expiresAt,
  createdAt: chats.createdAt,
  updatedAt: chats.updatedAt,
} as const

export interface ParsedChatListEtag {
  raw: string
  userTag: string
  stateRevision: number
  latestUpdatedAtMs: number
  earliestExpiryMs: number
  inFlightDigest: string
}

export function chatListUserTag(userId: string): string {
  return createHash('sha256').update(userId).digest('hex').slice(0, 12)
}

export function chatListInFlightDigest(inFlight: ReadonlyArray<{ chatId: string; id: string }>): string {
  if (!inFlight.length) return '0'
  const sorted = inFlight.map((row) => `${row.chatId}:${row.id}`).sort()
  return createHash('sha256').update(sorted.join(',')).digest('hex').slice(0, 16)
}

export function formatChatListEtag(input: {
  userId: string
  stateRevision: number
  latestUpdatedAtMs: number
  earliestExpiryMs: number
  inFlightDigest: string
}): string {
  return `W/"chats-v1:${chatListUserTag(input.userId)}:${input.stateRevision}:${input.latestUpdatedAtMs}:${input.earliestExpiryMs}:${input.inFlightDigest}"`
}

export function matchChatListIfNoneMatch(
  header: string | string[] | undefined,
  userId: string,
  stateRevision: number,
  nowMs: number,
): ParsedChatListEtag | null {
  if (!header) return null
  const rawHeader = Array.isArray(header) ? header.join(',') : header
  const expectedUserTag = chatListUserTag(userId)
  for (const part of rawHeader.split(',')) {
    const token = part.trim()
    const match = /^(?:W\/)?"chats-v1:([0-9a-f]{12}):(\d+):(\d+):(\d+):([0-9a-f]+)"$/.exec(token)
    if (!match) continue
    const userTag = match[1]!
    const rev = Number(match[2])
    const latestUpdatedAtMs = Number(match[3])
    const earliestExpiryMs = Number(match[4])
    const inFlightDigest = match[5]!
    if (userTag !== expectedUserTag || rev !== stateRevision) continue
    if (earliestExpiryMs > 0 && nowMs >= earliestExpiryMs) continue
    return {
      raw: `W/"chats-v1:${userTag}:${rev}:${latestUpdatedAtMs}:${earliestExpiryMs}:${inFlightDigest}"`,
      userTag,
      stateRevision: rev,
      latestUpdatedAtMs,
      earliestExpiryMs,
      inFlightDigest,
    }
  }
  return null
}

async function requestedNormalChatExpiry(userId: string, enabled: boolean, now: Date): Promise<Date | null> {
  if (!enabled) return null
  const expiresAt = automaticChatExpiresAt(await getAutomaticChatExpiration(userId), now)
  if (!expiresAt) {
    throw new AppError(400, 'automatic_chat_expiration_disabled', 'Choose an automatic chat expiration period in Data controls')
  }
  return expiresAt
}

/** Device selections can contain private configuration from the owner's devices. */
function queuedMessagesForViewer<T extends QueuedMessage | null>(request: FastifyRequest, messages: T[]): T[] {
  return request.adminChatAccess ? messages.map((message) => message && { ...message, computer: null, phone: null }) : messages
}

/** New and newly persisted chats go to the top of the unfiled chats, above any Files items there. */
async function topLooseChatSortOrder(userId: string): Promise<number> {
  return topChatOrder(db, userId, null)
}

export async function registerChatRoutes(app: FastifyInstance): Promise<void> {
  const bumpRevision = async (userId: string, chatId?: string, scopes?: StateInvalidationScope[]) => {
    const [updated] = await db.update(users)
      .set({ stateRevision: sql`${users.stateRevision} + 1` })
      .where(eq(users.id, userId))
      .returning({ revision: users.stateRevision })
    if (updated) await publishStateChange({ userId, revision: updated.revision, chatId, scopes })
  }

  app.get('/api/chats', async (request, reply) => {
    const user = requireUser(request)
    const now = new Date()
    const stateRevision = typeof user.stateRevision === 'number' ? user.stateRevision : null
    const candidateEtag = stateRevision !== null
      ? matchChatListIfNoneMatch(request.headers?.['if-none-match'], user.id, stateRevision, now.getTime())
      : null

    const liveChatsWhere = and(
      eq(chats.userId, user.id),
      isNull(chats.deletedAt),
      eq(chats.temporary, false),
      accessibleChatCondition(now),
    )
    const loadInFlight = () => db.select({ id: responses.id, chatId: responses.chatId })
      .from(responses)
      .where(and(
        eq(responses.userId, user.id),
        inArray(responses.status, ['queued', 'in_progress']),
        isNull(responses.deletedAt),
      ))

    let rows: Array<{
      id: string
      userId: string
      folderId: string | null
      inFilesRoot: boolean
      title: string
      modelId: string
      pinned: boolean
      sortOrder: number
      temporary: boolean
      fileScopeIds: string[]
      fileScopeAccess: Record<string, string>
      fileChangeMode: string
      filesBrowseAllowed: boolean
      activeBranchLeafId: string | null
      activeResponseId: string | null
      expiresAt: Date | null
      createdAt: Date
      updatedAt: Date
    }>
    let inFlight: Array<{ id: string; chatId: string }>

    if (candidateEtag) {
      const [latest, activeResponses] = await Promise.all([
        db.select({ updatedAt: chats.updatedAt })
          .from(chats)
          .where(liveChatsWhere)
          .orderBy(desc(chats.updatedAt))
          .limit(1),
        loadInFlight(),
      ])
      const latestUpdatedAtMs = latest[0]?.updatedAt.getTime() ?? 0
      const inFlightDigest = chatListInFlightDigest(activeResponses)
      if (latestUpdatedAtMs === candidateEtag.latestUpdatedAtMs && inFlightDigest === candidateEtag.inFlightDigest) {
        reply.header('etag', candidateEtag.raw).header('cache-control', 'private, no-cache')
        return reply.code(304).send()
      }
      inFlight = activeResponses
      rows = await db.select(chatListColumns).from(chats).where(liveChatsWhere).orderBy(desc(chats.updatedAt))
    } else {
      ;[rows, inFlight] = await Promise.all([
        db.select(chatListColumns).from(chats).where(liveChatsWhere).orderBy(desc(chats.updatedAt)),
        // Uses the partial (user_id, status) index instead of passing all chat IDs in an IN list.
        loadInFlight(),
      ])
    }

    if (stateRevision !== null) {
      const latestUpdatedAtMs = rows[0]?.updatedAt.getTime() ?? 0
      let earliestExpiryMs = 0
      for (const row of rows) {
        if (!row.expiresAt) continue
        const ms = row.expiresAt.getTime()
        if (earliestExpiryMs === 0 || ms < earliestExpiryMs) earliestExpiryMs = ms
      }
      const etag = formatChatListEtag({
        userId: user.id,
        stateRevision,
        latestUpdatedAtMs,
        earliestExpiryMs,
        inFlightDigest: chatListInFlightDigest(inFlight),
      })
      reply.header('etag', etag).header('cache-control', 'private, no-cache')
    }

    const responseIdsByChat = new Map<string, string[]>()
    for (const response of inFlight) {
      const ids = responseIdsByChat.get(response.chatId)
      if (ids) ids.push(response.id)
      else responseIdsByChat.set(response.chatId, [response.id])
    }
    return {
      data: rows.map((chat) => ({
        ...chat,
        inFlightResponseIds: responseIdsByChat.get(chat.id) ?? [],
      })),
    }
  })

  app.get('/api/chats/deleted', async (request) => {
    const user = requireUser(request)
    const retention = await getTrashRetention(user.id)
    const rows = await db.select({
      id: chats.id,
      title: chats.title,
      modelId: chats.modelId,
      deletedAt: chats.deletedAt,
    }).from(chats).where(and(
      eq(chats.userId, user.id),
      isNotNull(chats.deletedAt),
      isNull(chats.purgeStartedAt),
      eq(chats.temporary, false),
    )).orderBy(desc(chats.deletedAt))
    return {
      data: rows.map((row) => ({
        ...row,
        purgeAt: row.deletedAt ? purgeAtFor(row.deletedAt, retention) : null,
      })),
    }
  })

  app.get('/api/chats/search', async (request) => {
    const user = requireUser(request)
    const query = String((request.query as { q?: string }).q ?? '').trim().slice(0, 200)
    if (!query) return { data: [] }
    const now = new Date()
    const tsQuery = sql`plainto_tsquery('simple', ${query})`
    const anyTermQuery = sql`to_tsquery('simple', replace(plainto_tsquery('simple', ${query})::text, ' & ', ' | '))`
    const visibleChat = and(
      eq(chats.userId, user.id),
      isNull(chats.deletedAt),
      eq(chats.temporary, false),
      accessibleChatCondition(now),
    )
    const titleMatches = db
      .select({ id: chats.id })
      .from(chats)
      .where(and(
        visibleChat,
        sql`to_tsvector('simple', ${chats.title}) @@ ${tsQuery}`,
      ))
    const responseMatches = db
      .select({ id: chats.id })
      .from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        visibleChat,
        sql`${responses.searchVector} @@ ${anyTermQuery}`,
        sql`(to_tsvector('simple', ${chats.title}) || ${responses.searchVector}) @@ ${tsQuery}`,
      ))
    const matched = db.$with('matched').as(union(titleMatches, responseMatches))
    const result = await db
      .with(matched)
      .select(chatListColumns)
      .from(chats)
      .innerJoin(matched, eq(chats.id, matched.id))
      .orderBy(desc(chats.updatedAt))
      .limit(50)
    return { data: result.map((chat) => toPublicChat(chat)) }
  })

  app.get('/api/chats/export', async (request, reply) => {
    const user = requireUser(request)
    const chatRows = await db.select().from(chats).where(and(eq(chats.userId, user.id), eq(chats.temporary, false)))
    const responseRows = chatRows.length
      ? await db.select().from(responses).where(and(
        eq(responses.userId, user.id),
        inArray(responses.chatId, chatRows.map((chat) => chat.id)),
      ))
      : []
    return reply.type('application/json').header('content-disposition', 'attachment; filename="pulpo-chats.json"')
      .send(createChatExportPayload(chatRows.map(withoutWorkspaceScope), responseRows.map(withoutWorkspaceScope)))
  })

  app.post('/api/chats/import', CHAT_IMPORT_ROUTE_OPTIONS, async (request) => {
    const user = requireUser(request)
    const body = request.body as { source?: 'pulpo'; data?: unknown }
    if (!body.data || body.source !== 'pulpo') throw new AppError(400, 'invalid_import', 'Choose a valid Pulpo chat export')
    const enabled = await db.select({ id: models.id }).from(models).where(eq(models.enabled, true))
    const enabledIds = new Set(enabled.map((model) => model.id))
    const rawChats = (body.data as { chats?: unknown[] }).chats
    if (!Array.isArray(rawChats) || rawChats.length > 5_000) throw new AppError(400, 'import_limit', 'The import must contain at most 5,000 chats')
    const warnings: string[] = []
    let imported = 0; let duplicates = 0
    const allResponses = (body.data as { responses?: Array<Record<string, unknown>> }).responses ?? []
    const responsesBySourceChatId = new Map<string, Array<Record<string, unknown>>>()
    for (const response of allResponses) {
      const key = String(response.chatId ?? response.chat_id ?? '')
      const list = responsesBySourceChatId.get(key)
      if (list) list.push(response)
      else responsesBySourceChatId.set(key, [response])
    }
    const preparedChats = rawChats.map((raw) => {
      const wrapped = raw as Record<string, unknown>
      const chatValue = (wrapped.chat && typeof wrapped.chat === 'object' ? wrapped.chat : wrapped) as Record<string, unknown>
      const fingerprint = createHash('sha256').update(JSON.stringify(chatValue)).digest('hex')
      const sourceChatId = String(wrapped.id ?? chatValue.id ?? '') || fingerprint
      return { chatValue, sourceChatId, fingerprint }
    })
    await db.transaction(async (tx) => {
      const uniqueSourceChatIds = [...new Set(preparedChats.map((entry) => entry.sourceChatId))]
      const existingSourceIds = new Set<string>()
      const SOURCE_CHECK_BATCH = 1_000
      for (let offset = 0; offset < uniqueSourceChatIds.length; offset += SOURCE_CHECK_BATCH) {
        const chunk = uniqueSourceChatIds.slice(offset, offset + SOURCE_CHECK_BATCH)
        const existingRows = await tx.select({ sourceChatId: chatImportSources.sourceChatId })
          .from(chatImportSources)
          .where(and(
            eq(chatImportSources.userId, user.id),
            eq(chatImportSources.source, 'pulpo'),
            inArray(chatImportSources.sourceChatId, chunk),
          ))
        for (const row of existingRows) existingSourceIds.add(row.sourceChatId)
      }
      for (const { chatValue, sourceChatId, fingerprint } of preparedChats) {
        if (existingSourceIds.has(sourceChatId)) { duplicates += 1; continue }
        const chatId = newId()
        const source = chatValue
        const sourceIdValue = String(source.id ?? '')
        const sourceResponses = responsesBySourceChatId.get(sourceIdValue) ?? []
        const sourceModel = String(source.modelId ?? source.model_id ?? '')
        const { modelId } = importedModelIdentity(sourceModel, enabledIds)
        await tx.insert(chats).values({ id: chatId, userId: user.id, title: String(source.title ?? 'Imported chat').slice(0, 200), modelId, pinned: Boolean(source.pinned), createdAt: source.createdAt ? new Date(String(source.createdAt)) : new Date(), updatedAt: source.updatedAt ? new Date(String(source.updatedAt)) : new Date() })
        const ids = new Map(sourceResponses.map((response) => [String(response.id), newId()]))
        const userVariantIds = new Map<string, string>()
        const responseRowsToInsert: Array<Omit<typeof responses.$inferInsert, 'searchVector'> & { searchVector?: SQL<string> | string | null }> = []
        for (const response of sourceResponses) {
          const sourceResponseModel = String(response.modelId ?? response.model_id ?? sourceModel)
          const sourceMetadata = response.metadata && typeof response.metadata === 'object' ? response.metadata as Record<string, string> : {}
          const { modelId: responseModel, metadata } = importedModelIdentity(sourceResponseModel, enabledIds, sourceMetadata)
          const sourceUserMessageId = String(response.userMessageId ?? response.user_message_id ?? response.id)
          const userMessageId = userVariantIds.get(sourceUserMessageId) ?? newId(); userVariantIds.set(sourceUserMessageId, userMessageId)
          const importedInput = response.input ?? []
          const importedOutput = response.output ?? []
          responseRowsToInsert.push({
            id: ids.get(String(response.id))!,
            chatId,
            userId: user.id,
            modelId: responseModel,
            actualModelId: responseModel,
            parentResponseId: ids.get(String(response.parentResponseId ?? response.parent_response_id ?? '')) ?? null,
            previousResponseId: ids.get(String(response.previousResponseId ?? response.previous_response_id ?? '')) ?? null,
            userMessageId,
            branchReason: String(response.branchReason ?? response.branch_reason ?? 'message'),
            status: (['queued', 'in_progress', 'completed', 'failed', 'cancelled', 'incomplete'].includes(String(response.status)) ? response.status : 'completed') as typeof responses.$inferInsert.status,
            input: importedInput,
            instructions: typeof response.instructions === 'string' ? response.instructions : null,
            parameters: response.parameters ?? {},
            output: importedOutput,
            usage: parseResponseUsage(response.usage),
            error: response.error,
            metadata,
            searchVector: responseSearchVectorSql(importedInput, importedOutput),
            compactionStrategy: responseCompactionStrategy(importedOutput, false),
            createdAt: response.createdAt ? new Date(String(response.createdAt)) : new Date(),
            completedAt: response.completedAt ? new Date(String(response.completedAt)) : null,
          })
        }
        const BATCH_SIZE = 200
        for (let offset = 0; offset < responseRowsToInsert.length; offset += BATCH_SIZE) {
          await tx.insert(responses).values(responseRowsToInsert.slice(offset, offset + BATCH_SIZE))
        }
        const active = ids.get(String(source.activeResponseId ?? source.active_response_id ?? '')) ?? [...ids.values()].at(-1)
        if (active) await tx.update(chats).set({ activeResponseId: active, activeBranchLeafId: active }).where(eq(chats.id, chatId))
        await tx.insert(chatImportSources).values({ userId: user.id, source: 'pulpo', sourceChatId, chatId, fingerprint })
        existingSourceIds.add(sourceChatId)
        imported += 1
      }
    })
    await bumpRevision(user.id)
    if (imported) await scheduleUserIndex(user.id, 'chat-import')
    return { imported, duplicates, warnings }
  })

  app.delete('/api/chats', async (request, reply) => {
    const user = requireUser(request)
    const active = await db.select({ id: chats.id }).from(chats).where(and(eq(chats.userId, user.id), isNull(chats.deletedAt)))
    const ids = active.map((chat) => chat.id)
    const now = new Date()
    const retention = await getTrashRetention(user.id)
    await db.update(chats).set(trashedChatValues(now, retention)).where(and(eq(chats.userId, user.id), isNull(chats.deletedAt)))
    await cancelChatWork(ids)
    if (retention === 'instant' && ids.length) await queueTrashPurge(user.id, 'delete-all')
    await bumpRevision(user.id)
    await scheduleUserIndex(user.id, 'delete-all-chats')
    reply.code(204).send()
  })

  app.delete('/api/chats/deleted', async (request, reply) => {
    const user = requireUser(request)
    const deleted = await db.select({ id: chats.id }).from(chats).where(and(
      eq(chats.userId, user.id), isNotNull(chats.deletedAt), isNull(chats.purgeStartedAt),
    ))
    const deleting = await markChatsForPurge(deleted.map((chat) => chat.id), user.id)
    if (deleting) await queueTrashPurge(user.id, 'trash-all')
    await bumpRevision(user.id)
    reply.code(202)
    return { deleting }
  })

  app.post('/api/chats', async (request, reply) => {
    const user = requireUser(request)
    const input = createChatSchema.parse(request.body)
    await assertFileScope(user.id, input.fileScopeIds)
    const [model] = await db.select({ id: models.id }).from(models).where(and(eq(models.id, input.modelId), eq(models.enabled, true))).limit(1)
    if (!model) throw new AppError(400, 'model_not_found', 'The selected model is unavailable')
    await assertModelsAvailableOnPlatform([model.id], clientAttributionForRequest(request))
    await assertModelsAccessibleToUser([model.id], user.id)
    const id = input.clientId ?? newId()
    const createdAt = new Date()
    const expiresAt = input.temporary
      ? temporaryChatExpiresAt(createdAt)
      : await requestedNormalChatExpiry(user.id, input.autoExpire, createdAt)
    const [created] = await db.insert(chats).values({
      id,
      userId: user.id,
      modelId: input.modelId,
      title: input.title ?? 'New chat',
      temporary: input.temporary,
      fileScopeIds: input.fileScopeIds,
      fileScopeAccess: scopedFileAccess(input.fileScopeIds, input.fileScopeAccess),
      fileChangeMode: input.fileChangeMode ?? await defaultFileChangeMode(user.id),
      sortOrder: input.temporary ? 0 : await topLooseChatSortOrder(user.id),
      expiresAt,
      createdAt,
      updatedAt: createdAt,
    }).onConflictDoNothing().returning()
    if (!created) {
      const [existing] = await db.select().from(chats).where(and(eq(chats.id, id), eq(chats.userId, user.id))).limit(1)
      if (!existing) throw new AppError(409, 'chat_id_conflict', 'Chat identifier is already in use')
      return withoutWorkspaceScope(existing)
    }
    if (created.temporary && created.expiresAt) {
      await scheduleTemporaryChatExpiry({ chatId: created.id, userId: user.id, expiresAt: created.expiresAt })
    }
    if (!created.temporary && created.expiresAt) {
      await scheduleNormalChatExpiry({ chatId: created.id, userId: user.id, expiresAt: created.expiresAt })
    }
    if (!created.temporary) await bumpRevision(user.id, id)
    reply.code(201)
    return withoutWorkspaceScope(created!)
  })

  app.post('/api/chats/start', async (request, reply) => {
    const user = requireUser(request)
    const input = startChatSchema.parse(request.body)
    if (input.response.parentResponseId) {
      throw new AppError(400, 'invalid_parent_response', 'A new chat cannot start from an existing response')
    }
    await assertFileScope(user.id, input.chat.fileScopeIds)
    const [model] = await db.select().from(models).where(and(
      eq(models.id, input.chat.modelId), eq(models.enabled, true),
    )).limit(1)
    if (!model) throw new AppError(400, 'model_not_found', 'The selected model is unavailable')
    const client = clientAttributionForRequest(request)
    const checkedModelIds = new Set([model.id, input.response.modelId])
    // Check before inserting so a rejected start does not leave an empty chat behind.
    await assertModelsAvailableOnPlatform([...checkedModelIds], client)
    await assertModelsAccessibleToUser([...checkedModelIds], user.id)
    const createdAt = new Date()
    const expiresAt = input.chat.temporary
      ? temporaryChatExpiresAt(createdAt)
      : await requestedNormalChatExpiry(user.id, input.chat.autoExpire, createdAt)
    const [inserted] = await db.insert(chats).values({
      id: input.chat.clientId,
      userId: user.id,
      modelId: input.chat.modelId,
      title: input.chat.title ?? 'New chat',
      temporary: input.chat.temporary,
      fileScopeIds: input.chat.fileScopeIds,
      fileScopeAccess: scopedFileAccess(input.chat.fileScopeIds, input.chat.fileScopeAccess),
      fileChangeMode: input.chat.fileChangeMode ?? await defaultFileChangeMode(user.id),
      sortOrder: input.chat.temporary ? 0 : await topLooseChatSortOrder(user.id),
      expiresAt,
      createdAt,
      updatedAt: createdAt,
    }).onConflictDoNothing().returning()
    let chat = inserted
    if (!chat) {
      const [existing] = await db.select().from(chats).where(and(
        eq(chats.id, input.chat.clientId), eq(chats.userId, user.id), isNull(chats.deletedAt),
      )).limit(1)
      if (!existing) throw new AppError(409, 'chat_id_conflict', 'Chat identifier is already in use')
      chat = existing
    }
    try {
      let updatedChat: typeof chats.$inferSelect | undefined
      const response = await createResponse({
        requestReceivedAt: request.requestReceivedAt,
        ownerUserId: user.id,
        billingUserId: billingUserForRequest(request).id,
        actorUserId: request.adminChatAccess?.actorUser.id,
        chatId: chat.id,
        input: input.response,
        parentResponseId: null,
        idempotencyKey: request.headers['idempotency-key'] as string | undefined,
        client,
        preloaded: {
          chat,
          modelsById: new Map([[model.id, model]]),
          platformCheckedModelIds: checkedModelIds,
          accessCheckedModelIds: checkedModelIds,
          onUpdatedChat: (row) => { updatedChat = row },
        },
      })
      if (!chat.temporary) await bumpRevision(user.id, chat.id)
      if (inserted && !chat.temporary && chat.expiresAt) {
        await scheduleNormalChatExpiry({ chatId: chat.id, userId: user.id, expiresAt: chat.expiresAt })
      }
      const finalChat = updatedChat ?? (await db.select().from(chats).where(eq(chats.id, chat.id)).limit(1))[0] ?? chat
      const result = { chat: withoutWorkspaceScope(finalChat), response: toSnapshot(response) }
      if (inserted && !chat.temporary) {
        // Navigation is best effort; a notification failure cannot undo an accepted send.
        await publishChatStarted(user.id, { chatId: chat.id, responseId: response.id })
          .catch((error) => request.log.warn({ err: error, chatId: chat.id }, 'Unable to notify clients of chat start'))
      }
      reply.code(202)
      return result
    } catch (error) {
      if (inserted) {
        if (input.response.attachmentIds.length) {
          await db.update(attachments).set({ chatId: null, updatedAt: new Date() }).where(and(
            eq(attachments.userId, user.id),
            eq(attachments.chatId, inserted.id),
            inArray(attachments.id, input.response.attachmentIds),
          ))
        }
        await db.delete(chats).where(and(eq(chats.id, inserted.id), eq(chats.userId, user.id)))
      }
      throw error
    }
  })

  app.post('/api/chats/:id/persist', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const now = new Date()
    const [current] = await db.select().from(chats).where(and(
      eq(chats.id, id),
      eq(chats.userId, user.id),
    )).limit(1)
    if (!current) throw notFound('Chat')
    if (temporaryChatIsExpired(current, now)) {
      throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
    }
    if (normalChatIsExpired(current, now)) throw notFound('Chat')
    if (current.deletedAt || current.purgeStartedAt) throw notFound('Chat')
    if (!current.temporary) return current

    const [updated] = await db.update(chats).set({
      temporary: false,
      expiresAt: null,
      sortOrder: await topLooseChatSortOrder(user.id),
      updatedAt: now,
    }).where(and(
      eq(chats.id, id),
      eq(chats.userId, user.id),
      eq(chats.temporary, true),
      isNull(chats.deletedAt),
      isNull(chats.purgeStartedAt),
      accessibleChatCondition(now),
    )).returning()
    if (!updated) {
      const [afterRace] = await db.select().from(chats).where(and(
        eq(chats.id, id),
        eq(chats.userId, user.id),
      )).limit(1)
      if (afterRace && temporaryChatIsExpired(afterRace, new Date())) {
        throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
      }
      if (afterRace && !afterRace.temporary && !afterRace.deletedAt && !afterRace.purgeStartedAt) return withoutWorkspaceScope(afterRace)
      throw notFound('Chat')
    }
    await bumpRevision(user.id, id)
    return withoutWorkspaceScope(updated)
  })

  app.post('/api/chats/:id/duplicate', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [source] = await db.select().from(chats).where(and(
      eq(chats.id, id),
      eq(chats.userId, user.id),
      isNull(chats.deletedAt),
      eq(chats.temporary, false),
      accessibleChatCondition(),
    )).limit(1)
    if (!source) throw notFound('Chat')
    const sourceResponses = await db.select().from(responses).where(and(
      eq(responses.chatId, id),
      eq(responses.userId, user.id),
      isNull(responses.deletedAt),
    )).orderBy(asc(responses.createdAt), asc(responses.id))
    const chatId = newId()
    const plan = planDuplicateTree(sourceResponses, newId)
    const now = new Date()
    // The copy sits beside the original in its folder; a pinned original's order is its place
    // in the pinned list, so the unpinned copy goes to the top of the folder instead.
    const sortOrder = !source.pinned ? source.sortOrder
      : source.inFilesRoot ? await topSortOrder(db, user.id, null) : await topChatOrder(db, user.id, source.folderId)
    const title = source.title.endsWith(' copy') ? source.title : `${source.title} copy`
    const activeResponseId = source.activeResponseId ? plan.responseIds.get(source.activeResponseId) ?? null : null
    const activeBranchLeafId = source.activeBranchLeafId ? plan.responseIds.get(source.activeBranchLeafId) ?? null : null
    await db.transaction(async (tx) => {
      await tx.insert(chats).values({
        ...source,
        workspaceScopeId: newId(),
        id: chatId,
        userId: user.id,
        title: title.slice(0, 200),
        pinned: false,
        sortOrder,
        temporary: false,
        activeResponseId,
        activeBranchLeafId,
        expiresAt: null,
        deletedAt: null,
        purgeStartedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      const duplicateRows = sourceResponses.map((response) => {
        const mapped = plan.remap(response)
        return {
          ...response,
          ...mapped,
          workspaceScopeId: newId(),
          chatId,
          userId: user.id,
          openaiResponseId: null,
          idempotencyKey: null,
          // Device sessions belonged to the original reply's message.
          computer: null,
          phone: null,
          searchVector: responseSearchVectorSql(response.input, response.output),
          compactionStrategy: response.compactionStrategy ?? responseCompactionStrategy(response.output, response.agentMode),
          createdAt: response.createdAt,
          updatedAt: now,
        }
      })
      const BATCH_SIZE = 200
      for (let offset = 0; offset < duplicateRows.length; offset += BATCH_SIZE) {
        await tx.insert(responses).values(duplicateRows.slice(offset, offset + BATCH_SIZE))
      }
    })
    // The copy shows in Files listings, which list filed chats.
    await bumpRevision(user.id, chatId, ['chats', 'files', 'folders'])
    await scheduleChatIndex(chatId, user.id, 'chat-duplicate')
    reply.code(201)
    return { ...withoutWorkspaceScope(source), id: chatId, title: title.slice(0, 200), pinned: false, sortOrder, temporary: false, activeResponseId, activeBranchLeafId, expiresAt: null, createdAt: now, updatedAt: now }
  })

  app.put('/api/chats/order', async (request) => {
    const user = requireUser(request)
    const body = request.body as { chatIds?: string[] }
    const chatIds = Array.isArray(body.chatIds) ? body.chatIds.filter((id) => typeof id === 'string') : []
    if (chatIds.length === 0 || chatIds.length > 5_000) {
      throw new AppError(400, 'validation_error', 'Chat order must include between 1 and 5,000 chat ids')
    }
    if (new Set(chatIds).size !== chatIds.length) {
      throw new AppError(400, 'validation_error', 'Chat order cannot contain duplicates')
    }
    const existing = await db.select({ id: chats.id }).from(chats).where(and(
      eq(chats.userId, user.id),
      isNull(chats.deletedAt),
      eq(chats.temporary, false),
      accessibleChatCondition(),
      inArray(chats.id, chatIds),
    ))
    if (existing.length !== chatIds.length) throw notFound('Chat')
    // One statement keeps long unfiled chat lists cheap to reorder.
    await db.update(chats)
      .set({ sortOrder: sql`case ${chats.id} ${sql.join(chatIds.map((chatId, sortOrder) => sql`when ${chatId} then ${sortOrder}::int`), sql` `)} end` })
      .where(and(eq(chats.userId, user.id), eq(chats.temporary, false), inArray(chats.id, chatIds)))
    await bumpRevision(user.id)
    return { data: chatIds }
  })

  app.get('/api/chats/:id', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const query = request.query as { format?: string; scope?: string; historyLimit?: string; before?: string }
    const compact = query.format === 'compact'
    const activeScope = query.scope === 'active'
    const now = new Date()
    const [chat] = await db.select().from(chats).where(and(
      eq(chats.id, id),
      eq(chats.userId, user.id),
      request.adminChatAccess ? undefined : isNull(chats.deletedAt),
      accessibleChatCondition(now),
    )).limit(1)
    if (!chat) {
      const [owned] = await db.select({ temporary: chats.temporary, expiresAt: chats.expiresAt })
        .from(chats).where(and(eq(chats.id, id), eq(chats.userId, user.id), isNull(chats.deletedAt))).limit(1)
      if (owned && temporaryChatIsExpired(owned, now)) {
        throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
      }
      if (user.role === 'admin' && !request.adminChatAccess) {
        const [foreign] = await db.select({ id: chats.id }).from(chats).where(and(
          eq(chats.id, id),
          ne(chats.userId, user.id),
          isNull(chats.purgeStartedAt),
          accessibleChatCondition(now),
        )).limit(1)
        if (foreign) {
          throw new AppError(403, 'chat_not_in_account', 'This chat belongs to another account')
        }
      }
      throw notFound('Chat')
    }
    if (chat.deletedAt) {
      return {
        ...toPublicChat(chat),
        deletedAt: chat.deletedAt.toISOString(),
        attachments: [],
        queuedMessages: [],
        responses: [],
      }
    }
    if (query.historyLimit !== undefined) {
      const { historyLimit, before, maxBytes } = historyPageQuery.parse(query)
      const [page, queued] = await Promise.all([
        loadHistoryPage(id, user.id, chat.activeBranchLeafId ?? chat.activeResponseId, historyLimit, before, maxBytes),
        listQueuedMessages(id, user.id),
      ])
      return {
        ...toPublicChat(chat), deletedAt: null,
        ...page,
        queuedMessages: queuedMessagesForViewer(request, queued),
      }
    }
    if (activeScope) {
      const [scoped, queued] = await Promise.all([
        loadActiveScopedChatTurns(id, chat.activeBranchLeafId ?? chat.activeResponseId),
        listQueuedMessages(id, user.id),
      ])
      const activeIdSet = new Set(scoped.activeIds)
      const referencedAttachmentIds = [...new Set(
        scoped.allTurns.filter((response) => activeIdSet.has(response.id)).flatMap((response) => responseAttachmentIds(response.input)),
      )]
      const attachmentRows = referencedAttachmentIds.length ? await db.select({
        id: attachments.id,
        originalName: attachments.originalName,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
      }).from(attachments).where(and(
        eq(attachments.userId, user.id),
        eq(attachments.status, 'ready'),
        inArray(attachments.id, referencedAttachmentIds),
      )) : []
      return {
        ...toPublicChat(chat),
        deletedAt: null,
        attachments: attachmentRows,
        queuedMessages: queuedMessagesForViewer(request, queued),
        responses: toPublicChatResponses(
          scoped.allTurns,
          chat.activeBranchLeafId ?? chat.activeResponseId,
          { compact, activeOnly: true, usageCostsByResponseId: scoped.usageCostsByResponseId },
        ),
      }
    }
    const [rawTurns, queued] = await Promise.all([
      db.select(publicResponseColumns)
        .from(responses)
        .where(and(eq(responses.chatId, id), isNull(responses.deletedAt)))
        .orderBy(asc(responses.createdAt), asc(responses.id)),
      listQueuedMessages(id, user.id),
    ])
    const allTurns = rawTurns.map(normalizePublicResponseRow)
    const referencedAttachmentIds = [...new Set(allTurns.flatMap((response) => responseAttachmentIds(response.input)))]
    const [costRows, attachmentRows] = await Promise.all([
      allTurns.length ? db.select({
        responseId: usageEvents.responseId,
        costMicros: usageEvents.costMicros,
        inferenceReferenceCostMicros: usageEvents.inferenceReferenceCostMicros,
        subscriptionCoveredMicros: sql<number>`${usageEvents.weeklyCostMicros} + ${usageEvents.sharedCostMicros} + ${usageEvents.customCostMicros}`,
      }).from(usageEvents).where(inArray(usageEvents.responseId, allTurns.map((response) => response.id))) : Promise.resolve([]),
      referencedAttachmentIds.length ? db.select({
        id: attachments.id,
        originalName: attachments.originalName,
        mimeType: attachments.mimeType,
        sizeBytes: attachments.sizeBytes,
      }).from(attachments).where(and(
        eq(attachments.userId, user.id),
        eq(attachments.status, 'ready'),
        inArray(attachments.id, referencedAttachmentIds),
      )) : Promise.resolve([]),
    ])
    const usageCostsByResponseId = new Map(costRows.flatMap((row) => (
      row.responseId ? [[row.responseId, {
        costMicros: Number(row.costMicros),
        inferenceReferenceCostMicros: Number(row.inferenceReferenceCostMicros),
        subscriptionCoveredMicros: Number(row.subscriptionCoveredMicros),
      }] as const] : []
    )))
    const queue = queuedMessagesForViewer(request, queued)
    return {
      ...toPublicChat(chat),
      deletedAt: null,
      attachments: attachmentRows,
      queuedMessages: queue,
      responses: toPublicChatResponses(
        allTurns,
        chat.activeBranchLeafId ?? chat.activeResponseId,
        { compact, activeOnly: false, usageCostsByResponseId },
      ),
    }
  })

  app.patch('/api/chats/:id', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const patch = updateChatSchema.parse(request.body)
    let fileScopeAccess: SQL | undefined
    if (patch.fileScopeIds || patch.fileScopeAccess || patch.fileChangeMode || patch.filesBrowseAllowed !== undefined) {
      if (request.adminChatAccess) throw forbidden('Chat file scope cannot be changed during admin chat access')
      if (patch.fileScopeIds) await assertFileScope(user.id, patch.fileScopeIds)
      // Modes follow their entries: removed entries lose theirs, and unchanged ones keep them.
      // The chat's change mode replaces every entry's own mode.
      if (patch.fileScopeIds || patch.fileScopeAccess) fileScopeAccess = mergedFileAccessSql(patch.fileScopeIds, patch.fileScopeAccess ?? {})
      if (patch.fileChangeMode) fileScopeAccess = sql`'{}'::jsonb`
    }
    // Any live folder in Files can hold chats; the Chats folder itself means unfiled.
    const folderId = patch.folderId === undefined ? undefined : await chatFolderId(db, user.id, patch.folderId)
    const now = new Date()
    const expiresAt = patch.autoExpire === undefined
      ? undefined
      : await requestedNormalChatExpiry(user.id, patch.autoExpire, now)
    const [updated] = await db.update(chats).set({
      title: patch.title?.trim(),
      pinned: patch.pinned,
      folderId,
      // Filed by folder (or unfiled), a chat is no longer at the top of My files.
      inFilesRoot: folderId === undefined ? undefined : false,
      modelId: patch.modelId,
      // Refiled without a position, a chat goes to the top of its new folder; one that stays
      // pinned keeps its place in the pinned list.
      sortOrder: typeof patch.sortOrder === 'number' ? patch.sortOrder
        : folderId === undefined ? undefined
        : patch.pinned === undefined ? sql`case when ${chats.pinned} then ${chats.sortOrder} else ${await topChatOrder(db, user.id, folderId)} end`
        : await topChatOrder(db, user.id, folderId),
      fileScopeIds: patch.fileScopeIds,
      fileScopeAccess,
      fileChangeMode: patch.fileChangeMode,
      filesBrowseAllowed: patch.filesBrowseAllowed,
      expiresAt,
      updatedAt: now,
    }).where(and(
      eq(chats.id, id), eq(chats.userId, user.id), eq(chats.temporary, false),
      isNull(chats.deletedAt), isNull(chats.purgeStartedAt), accessibleChatCondition(now),
    )).returning()
    if (!updated) throw notFound('Chat')
    if (patch.autoExpire && updated.expiresAt) {
      await scheduleNormalChatExpiry({ chatId: updated.id, userId: user.id, expiresAt: updated.expiresAt })
    }
    // Renames and moves show in Files listings, which list filed chats.
    await bumpRevision(user.id, id, patch.title !== undefined || patch.folderId !== undefined ? ['chats', 'files', 'folders'] : undefined)
    if (patch.autoExpire !== undefined) await scheduleChatIndex(id, user.id, 'chat-expiration-change')
    return withoutWorkspaceScope(updated)
  })

  app.delete('/api/chats/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    if (!(await trashChats(user.id, [id])).length) throw notFound('Chat')
    await bumpRevision(user.id, id)
    reply.code(204).send()
  })

  app.post('/api/chats/:id/recover', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [recovered] = await recoverChats(user.id, [id])
    if (!recovered) throw notFound('Deleted chat')
    await bumpRevision(user.id, id)
    return recovered
  })

  app.delete('/api/chats/:id/permanent', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const deleting = await markChatsForPurge([id], user.id)
    if (!deleting) throw notFound('Deleted chat')
    await queueTrashPurge(user.id, 'permanent')
    await bumpRevision(user.id, id)
    reply.code(202)
    return { deleting: 1 }
  })

  app.post('/api/chats/:id/responses', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const input = createChatResponseSchema.parse(request.body)
    const response = await createResponse({
      requestReceivedAt: request.requestReceivedAt,
      ownerUserId: user.id,
      billingUserId: billingUserForRequest(request).id,
      actorUserId: request.adminChatAccess?.actorUser.id,
      chatId: id,
      input,
      parentResponseId: input.parentResponseId,
      invalidParentError: () => new AppError(400, 'invalid_parent_response', 'The selected parent response is unavailable'),
      idempotencyKey: request.headers['idempotency-key'] as string | undefined,
      client: clientAttributionForRequest(request),
    })
    await bumpRevision(user.id, id)
    reply.code(202)
    return { response: toSnapshot(response) }
  })

  app.post('/api/chats/:id/queued-messages', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const input = createQueuedMessageSchema.parse(request.body)
    const result = await createQueuedMessage(user.id, id, input, {
      requestReceivedAt: request.requestReceivedAt,
      billingUserId: billingUserForRequest(request).id,
      actorUserId: request.adminChatAccess?.actorUser.id,
      client: clientAttributionForRequest(request),
    })
    reply.code(202)
    return { ...result, queuedMessage: queuedMessagesForViewer(request, [result.queuedMessage])[0] ?? null }
  })

  app.patch('/api/chats/:id/queued-messages/:messageId', async (request) => {
    const user = requireUser(request)
    const { id, messageId } = request.params as { id: string; messageId: string }
    const input = updateQueuedMessageSchema.parse(request.body)
    const [queuedMessage] = queuedMessagesForViewer(request, [await updateQueuedMessage(user.id, id, messageId, input, {
      billingUserId: billingUserForRequest(request).id,
      actorUserId: request.adminChatAccess?.actorUser.id,
      client: clientAttributionForRequest(request),
    })])
    return { queuedMessage }
  })

  app.patch('/api/chats/:id/queued-messages/:messageId/reorder', async (request) => {
    const user = requireUser(request)
    const { id, messageId } = request.params as { id: string; messageId: string }
    const input = reorderQueuedMessageSchema.parse(request.body)
    return { queuedMessages: queuedMessagesForViewer(request, await reorderQueuedMessage(user.id, id, messageId, input)) }
  })

  app.delete('/api/chats/:id/queued-messages/:messageId', async (request, reply) => {
    const user = requireUser(request)
    const { id, messageId } = request.params as { id: string; messageId: string }
    await deleteQueuedMessage(user.id, id, messageId)
    reply.code(204).send()
  })

  app.get('/api/responses/:id', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [row] = await db.select({ response: responses }).from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.id, id),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).limit(1)
    if (!row) throw notFound('Response')
    return toSnapshot(row.response)
  })

  app.post('/api/responses/:id/cancel', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [row] = await db.select({ response: responses }).from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.id, id),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).limit(1)
    const response = row?.response
    if (!response) throw notFound('Response')
    if (!['queued', 'in_progress'].includes(response.status)) return toSnapshot(response)
    await requestCancellation(id)
    await db.update(responses).set({ status: 'cancelled', completedAt: new Date(), updatedAt: new Date() }).where(eq(responses.id, id))
    await db.update(workspaceLeases).set({ status: 'released', capacityState: null, releasedAt: new Date(), error: 'Generation cancelled while waiting for capacity', updatedAt: new Date() }).where(and(eq(workspaceLeases.responseId, id), eq(workspaceLeases.status, 'provisioning')))
    const [log] = await db.update(requestLogs).set({ status: 'cancelled', errorCategory: 'cancellation', completedAt: new Date(), updatedAt: new Date() }).where(eq(requestLogs.responseId, id)).returning({ id: requestLogs.id })
    if (log) await publishAdminUsage(log.id, true)
    const [cancelled] = await db.select().from(responses).where(eq(responses.id, id)).limit(1)
    await advanceMessageQueue(response.chatId)
    return toSnapshot(cancelled!)
  })

  app.post('/api/responses/:id/continue-without-agent', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [row] = await db.select({ response: responses }).from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.id, id),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).limit(1)
    const response = row?.response
    if (!response) throw notFound('Response')
    if (!response.agentMode || !['queued', 'in_progress'].includes(response.status)) throw new AppError(409, 'agent_not_waiting', 'This response cannot continue without agent tools')
    const [waitingLease] = await db.select({ id: workspaceLeases.id, createdAt: workspaceLeases.createdAt }).from(workspaceLeases).where(and(eq(workspaceLeases.responseId, id), eq(workspaceLeases.status, 'provisioning'), inArray(workspaceLeases.capacityState, ['waiting', 'claiming']))).limit(1)
    if (!waitingLease) throw new AppError(409, 'agent_not_waiting', 'This response is not waiting for workspace capacity')
    if (!workspaceContinueWithoutAgentIsAvailable(waitingLease.createdAt)) {
      throw new AppError(409, 'agent_wait_required', 'Continue without agent tools is available after 15 seconds of waiting for workspace capacity')
    }
    await db.update(responses).set({ agentCapacityAction: 'continue_without_agent', updatedAt: new Date() }).where(eq(responses.id, id))
    const [updated] = await db.select().from(responses).where(eq(responses.id, id)).limit(1)
    return toSnapshot(updated!)
  })

  app.post('/api/responses/:id/continue-past-cost-limit', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const [row] = await db.select({ response: responses }).from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.id, id),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).limit(1)
    const response = row?.response
    if (!response) throw notFound('Response')
    const pause = findCostLimitItem(response.output as unknown[])
    if ((!response.agentMode && !response.phone) || response.status !== 'in_progress' || pause?.status !== 'awaiting_confirmation') {
      throw new AppError(409, 'agent_not_paused', 'This response is not paused at your cost limit')
    }
    await requestCostLimitContinue(id, pause.limit_micros)
    return toSnapshot(response)
  })

  // Answers an Agent reply's request to browse the owner's Files. The grant is saved here, before
  // the waiting reply hears the answer, so its next command already sees it.
  app.post('/api/responses/:id/files-permission', async (request) => {
    const user = requireUser(request)
    if (request.adminChatAccess) throw forbidden('Files permissions cannot be answered during admin chat access')
    const { id } = request.params as { id: string }
    const answer = filesPermissionAnswerSchema.parse(request.body)
    const [row] = await db.select({ response: responses }).from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.id, id),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).limit(1)
    const response = row?.response
    if (!response) throw notFound('Response')
    const item = findFilesPermissionItems(response.output as unknown[]).find((candidate) => candidate.id === answer.itemId)
    if (!response.agentMode || response.status !== 'in_progress' || item?.status !== 'awaiting_decision' || Date.parse(item.expires_at) <= Date.now()) {
      throw new AppError(409, 'files_permission_not_pending', 'This reply is no longer waiting for your answer')
    }
    if (answer.decision === 'allow_chat') {
      await db.update(chats).set({ filesBrowseAllowed: true }).where(and(eq(chats.id, response.chatId), eq(chats.userId, user.id)))
      await bumpRevision(user.id, response.chatId)
    }
    if (answer.decision === 'allow_always') await patchAccountPreferences(user.id, { agentFilesAskBeforeBrowsing: false })
    await recordFilesPermissionDecision(id, item.id, answer.decision)
    return toSnapshot(response)
  })
}
