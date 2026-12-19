import { and, asc, desc, eq, inArray, isNull, ne, notInArray, or, gt, sql } from 'drizzle-orm'
import type { EpisodicMemoryProfile } from '@pulpo/contracts'
import { db } from '../database/client.js'
import {
  auditEvents,
  chats,
  chatTurnEmbeddings,
  episodicMemoryGenerations,
  responses,
  userPreferences,
  users,
} from '../database/schema.js'
import { newId } from '../lib/ids.js'
import { lineageFromLeaf } from '../messages/branching.js'
import { activeLineagePassages, chatTurnPassages } from './chunks.js'
import { OllamaClient } from './ollama.js'
import { EPISODIC_MEMORY_AUDIT_ACTIONS } from './audit.js'
import { EPISODIC_MEMORY_PROFILES } from './profiles.js'
import { readEpisodicMemorySettings } from './settings.js'
import { measureEpisodicMemoryOperation, recordEpisodicMemoryMetric } from './metrics.js'

const EMBEDDING_BATCH_SIZE = 16
const INSERT_BATCH_SIZE = 200

type Generation = typeof episodicMemoryGenerations.$inferSelect

export class EpisodicIndexCancelledError extends Error {
  constructor() {
    super('Episodic memory indexing was cancelled')
    this.name = 'EpisodicIndexCancelledError'
  }
}

export class EpisodicUserMemoryDisabledError extends Error {
  constructor(readonly userId: string) {
    super('The user disabled Memories while episodic indexing was running')
    this.name = 'EpisodicUserMemoryDisabledError'
  }
}

function eligibleChatCondition(now = new Date()) {
  return and(
    eq(chats.temporary, false),
    isNull(chats.deletedAt),
    isNull(chats.purgeStartedAt),
    or(isNull(chats.expiresAt), gt(chats.expiresAt, now)),
  )
}

export async function userMemoryIsEnabled(userId: string): Promise<boolean> {
  const [owner] = await db.select({ deleting: users.deletionRequestedAt }).from(users).where(eq(users.id, userId)).limit(1)
  if (!owner || owner.deleting) return false
  const [preference] = await db.select({ values: userPreferences.values }).from(userPreferences)
    .where(eq(userPreferences.userId, userId)).limit(1)
  return (preference?.values as { memoryEnabled?: unknown } | undefined)?.memoryEnabled === true
}

async function assertBuildIsCurrent(generation: Generation): Promise<void> {
  const [row, settings] = await Promise.all([
    db.select({ cancelRequestedAt: episodicMemoryGenerations.cancelRequestedAt }).from(episodicMemoryGenerations)
      .where(eq(episodicMemoryGenerations.id, generation.id)).limit(1).then((rows) => rows[0]),
    readEpisodicMemorySettings(),
  ])
  if (row?.cancelRequestedAt || !settings.enabled || settings.profile !== generation.profile) throw new EpisodicIndexCancelledError()
}

async function assertUserCanIndex(userId: string): Promise<void> {
  if (!await userMemoryIsEnabled(userId)) throw new EpisodicUserMemoryDisabledError(userId)
}

async function embedChatRows(generation: Generation, client: OllamaClient, chatId: string, userId: string): Promise<void> {
  const profile = EPISODIC_MEMORY_PROFILES[generation.profile as EpisodicMemoryProfile]
  const pending = await db.select({ id: chatTurnEmbeddings.id, text: chatTurnEmbeddings.chunkText })
    .from(chatTurnEmbeddings).where(and(
      eq(chatTurnEmbeddings.generationId, generation.id),
      eq(chatTurnEmbeddings.chatId, chatId),
      ne(chatTurnEmbeddings.status, 'ready'),
    ))
  for (let offset = 0; offset < pending.length; offset += EMBEDDING_BATCH_SIZE) {
    await assertBuildIsCurrent(generation)
    await assertUserCanIndex(userId)
    const batch = pending.slice(offset, offset + EMBEDDING_BATCH_SIZE)
    const indexingStarted = performance.now()
    try {
      const vectors = await measureEpisodicMemoryOperation(
        'embedding',
        () => client.embed(profile, batch.map((row) => row.text)),
        batch.length,
      )
      await assertUserCanIndex(userId)
      const now = new Date()
      if (typeof db.execute === 'function') {
        const values = batch.map((row, index) => {
          const vectorLiteral = `[${vectors[index]!.join(',')}]`
          return sql`(${row.id}::uuid, ${vectorLiteral}::halfvec)`
        })
        await db.execute(sql`
          update ${chatTurnEmbeddings} as t
          set embedding = v.embedding,
              status = 'ready',
              error = null,
              indexed_at = ${now.toISOString()}::timestamptz,
              updated_at = ${now.toISOString()}::timestamptz
          from (values ${sql.join(values, sql`, `)}) as v(id, embedding)
          where t.id = v.id
        `)
      } else {
        await db.transaction(async (tx) => {
          for (let index = 0; index < batch.length; index += 1) {
            await tx.update(chatTurnEmbeddings).set({
              embedding: vectors[index]!, status: 'ready', error: null, indexedAt: now, updatedAt: now,
            }).where(eq(chatTurnEmbeddings.id, batch[index]!.id))
          }
        })
      }
      recordEpisodicMemoryMetric({ metric: 'indexing', durationMs: performance.now() - indexingStarted, items: batch.length })
    } catch (error) {
      recordEpisodicMemoryMetric({ metric: 'indexing', durationMs: performance.now() - indexingStarted, items: batch.length, error: true })
      await db.update(chatTurnEmbeddings).set({
        status: 'failed', error: error instanceof Error ? error.message : String(error), updatedAt: new Date(),
      }).where(inArray(chatTurnEmbeddings.id, batch.map((row) => row.id)))
      throw error
    }
  }
}

export async function reconcileChatGeneration(
  generation: Generation,
  chatId: string,
  userId: string,
  client = new OllamaClient(),
): Promise<number> {
  const [[chat], memoryEnabled] = await Promise.all([
    db.select({
      activeBranchLeafId: chats.activeBranchLeafId,
      activeResponseId: chats.activeResponseId,
    }).from(chats).where(and(eq(chats.id, chatId), eq(chats.userId, userId), eligibleChatCondition())).limit(1),
    userMemoryIsEnabled(userId),
  ])
  if (!chat || !memoryEnabled) {
    await db.delete(chatTurnEmbeddings).where(and(eq(chatTurnEmbeddings.chatId, chatId), eq(chatTurnEmbeddings.userId, userId)))
    return 0
  }
  let chunks: ReturnType<typeof activeLineagePassages>
  if (typeof db.execute === 'function') {
    let leafId = chat.activeBranchLeafId ?? chat.activeResponseId ?? null
    if (!leafId) {
      const [latest] = await db.select({ id: responses.id }).from(responses).where(and(
        eq(responses.chatId, chatId),
        eq(responses.userId, userId),
        isNull(responses.deletedAt),
      )).orderBy(desc(responses.createdAt), desc(responses.id)).limit(1)
      leafId = latest?.id ?? null
    }
    if (!leafId) {
      chunks = []
    } else {
      const lineageRows = await db.execute<{
        id: string
        parent_response_id?: string | null
        status: typeof responses.$inferSelect.status
        input: unknown
        output: unknown
      }>(sql`
        with recursive lineage as (
          select
            r.id,
            r.parent_response_id
          from responses r
          where r.id = ${leafId}::uuid
            and r.chat_id = ${chatId}::uuid
            and r.user_id = ${userId}::uuid
            and r.deleted_at is null
          union
          select
            p.id,
            p.parent_response_id
          from lineage l
          join responses p on p.id = l.parent_response_id
          where p.chat_id = ${chatId}::uuid
            and p.user_id = ${userId}::uuid
            and p.deleted_at is null
        )
        select
          r.id,
          r.parent_response_id,
          r.status,
          case when r.status in ('completed', 'incomplete') then r.input else null end as input,
          case when r.status in ('completed', 'incomplete') then r.output else null end as output
        from lineage l
        join responses r on r.id = l.id
      `)
      const rowsList = [...lineageRows]
      const ordered = rowsList.some((row) => row.parent_response_id !== undefined)
        ? lineageFromLeaf(
          rowsList.map((row) => ({
            id: row.id,
            parentResponseId: row.parent_response_id ?? null,
            status: row.status,
            input: row.input,
            output: row.output,
          })),
          leafId,
        )
        : rowsList
      chunks = ordered
        .filter((row) => row.status === 'completed' || row.status === 'incomplete')
        .flatMap((row) => chatTurnPassages({
          id: row.id,
          status: row.status,
          input: typeof row.input === 'string' ? JSON.parse(row.input) : row.input,
          output: typeof row.output === 'string' ? JSON.parse(row.output) : row.output,
        }))
    }
  } else {
    const turns = await db.select({
      id: responses.id,
      parentResponseId: responses.parentResponseId,
      userMessageId: responses.userMessageId,
      status: responses.status,
      input: responses.input,
      output: responses.output,
    }).from(responses).where(and(
      eq(responses.chatId, chatId),
      eq(responses.userId, userId),
      isNull(responses.deletedAt),
    )).orderBy(asc(responses.createdAt), asc(responses.id))
    chunks = activeLineagePassages(chat, turns)
  }
  const expectedIds = [...new Set(chunks.map((chunk) => chunk.responseId))]
  if (expectedIds.length) {
    await db.delete(chatTurnEmbeddings).where(and(
      eq(chatTurnEmbeddings.generationId, generation.id),
      eq(chatTurnEmbeddings.chatId, chatId),
      notInArray(chatTurnEmbeddings.responseId, expectedIds),
    ))
  } else {
    await db.delete(chatTurnEmbeddings).where(and(
      eq(chatTurnEmbeddings.generationId, generation.id),
      eq(chatTurnEmbeddings.chatId, chatId),
    ))
    return 0
  }

  const existing = await db.select({
    id: chatTurnEmbeddings.id,
    responseId: chatTurnEmbeddings.responseId,
    chunkIndex: chatTurnEmbeddings.chunkIndex,
    contentHash: chatTurnEmbeddings.contentHash,
    status: chatTurnEmbeddings.status,
    hasEmbedding: sql<boolean>`${chatTurnEmbeddings.embedding} is not null`,
  }).from(chatTurnEmbeddings).where(and(
    eq(chatTurnEmbeddings.generationId, generation.id),
    eq(chatTurnEmbeddings.chatId, chatId),
  ))
  const passageKey = (row: { responseId: string; chunkIndex: number }) => `${row.responseId}:${row.chunkIndex}`
  const expectedPassages = new Set(chunks.map(passageKey))
  const obsolete = existing.filter((row) => !expectedPassages.has(passageKey(row)))
  if (obsolete.length) await db.delete(chatTurnEmbeddings).where(inArray(chatTurnEmbeddings.id, obsolete.map((row) => row.id)))
  const byResponse = new Map(existing.map((row) => [passageKey(row), row]))
  const toInsert: Array<typeof chatTurnEmbeddings.$inferInsert> = []
  const markReadyIds: string[] = []
  const markPendingIds: string[] = []
  const now = new Date()
  for (const chunk of chunks) {
    const current = byResponse.get(passageKey(chunk))
    if (!current) {
      toInsert.push({
        id: newId(), generationId: generation.id, userId, chatId, responseId: chunk.responseId,
        chunkIndex: chunk.chunkIndex, contentHash: chunk.contentHash, chunkText: chunk.text,
      })
    } else if (current.contentHash !== chunk.contentHash) {
      await db.update(chatTurnEmbeddings).set({
        contentHash: chunk.contentHash,
        chunkText: chunk.text,
        embedding: null,
        status: 'pending',
        error: null,
        updatedAt: now,
      }).where(eq(chatTurnEmbeddings.id, current.id))
    } else if (current.status !== 'ready') {
      if (current.hasEmbedding) markReadyIds.push(current.id)
      else markPendingIds.push(current.id)
    }
  }
  for (let offset = 0; offset < toInsert.length; offset += INSERT_BATCH_SIZE) {
    await db.insert(chatTurnEmbeddings).values(toInsert.slice(offset, offset + INSERT_BATCH_SIZE))
  }
  if (markReadyIds.length) {
    await db.update(chatTurnEmbeddings).set({
      status: 'ready', error: null, updatedAt: now,
    }).where(inArray(chatTurnEmbeddings.id, markReadyIds))
  }
  if (markPendingIds.length) {
    await db.update(chatTurnEmbeddings).set({
      status: 'pending', error: null, updatedAt: now,
    }).where(inArray(chatTurnEmbeddings.id, markPendingIds))
  }
  await embedChatRows(generation, client, chatId, userId)
  return chunks.length
}

export async function deleteUserEpisodicMemory(userId: string): Promise<void> {
  await db.delete(chatTurnEmbeddings).where(eq(chatTurnEmbeddings.userId, userId))
}

export async function reconcileUserGeneration(
  generation: Generation,
  userId: string,
  client = new OllamaClient(),
): Promise<number> {
  if (!await userMemoryIsEnabled(userId)) {
    await deleteUserEpisodicMemory(userId)
    return 0
  }
  const eligible = await db.select({ id: chats.id }).from(chats).where(and(eq(chats.userId, userId), eligibleChatCondition()))
  const eligibleIds = eligible.map((chat) => chat.id)
  if (eligibleIds.length) {
    await db.delete(chatTurnEmbeddings).where(and(
      eq(chatTurnEmbeddings.generationId, generation.id),
      eq(chatTurnEmbeddings.userId, userId),
      notInArray(chatTurnEmbeddings.chatId, eligibleIds),
    ))
  } else {
    await db.delete(chatTurnEmbeddings).where(and(
      eq(chatTurnEmbeddings.generationId, generation.id),
      eq(chatTurnEmbeddings.userId, userId),
    ))
  }
  let count = 0
  for (const chat of eligible) {
    await assertBuildIsCurrent(generation)
    count += await reconcileChatGeneration(generation, chat.id, userId, client)
  }
  return count
}

async function enabledUserIds(): Promise<string[]> {
  const rows = await db.select({ userId: userPreferences.userId }).from(userPreferences)
    .where(sql`${userPreferences.values}->>'memoryEnabled' = 'true'`)
  return rows.map((row) => row.userId)
}

async function updateProgress(generationId: string): Promise<{ total: number; ready: number; failed: number }> {
  const [row] = await db.select({
    total: sql<number>`count(*)::int`,
    ready: sql<number>`count(*) filter (where ${chatTurnEmbeddings.status} = 'ready')::int`,
    failed: sql<number>`count(*) filter (where ${chatTurnEmbeddings.status} = 'failed')::int`,
  }).from(chatTurnEmbeddings)
    .where(eq(chatTurnEmbeddings.generationId, generationId))
  const progress = {
    total: Number(row?.total ?? 0),
    ready: Number(row?.ready ?? 0),
    failed: Number(row?.failed ?? 0),
  }
  await db.update(episodicMemoryGenerations).set({
    totalItems: progress.total,
    completedItems: progress.ready,
    failedItems: progress.failed,
    updatedAt: new Date(),
  }).where(eq(episodicMemoryGenerations.id, generationId))
  return progress
}

async function reconciliationPass(generation: Generation, client: OllamaClient): Promise<void> {
  const userIds = await enabledUserIds()
  if (userIds.length) {
    await db.delete(chatTurnEmbeddings).where(and(
      eq(chatTurnEmbeddings.generationId, generation.id),
      notInArray(chatTurnEmbeddings.userId, userIds),
    ))
  } else {
    await db.delete(chatTurnEmbeddings).where(eq(chatTurnEmbeddings.generationId, generation.id))
  }
  for (const userId of userIds) {
    await assertBuildIsCurrent(generation)
    try {
      await reconcileUserGeneration(generation, userId, client)
    } catch (error) {
      if (!(error instanceof EpisodicUserMemoryDisabledError)) throw error
      await deleteUserEpisodicMemory(userId)
    }
    await updateProgress(generation.id)
  }
}

export async function buildAndActivateGeneration(generationId: string, client = new OllamaClient()): Promise<void> {
  const [generation] = await db.select().from(episodicMemoryGenerations)
    .where(eq(episodicMemoryGenerations.id, generationId)).limit(1)
  if (!generation || !generation.modelDigest) throw new Error('Embedding generation is not ready to index')
  await reconciliationPass(generation, client)
  // Re-read every eligible lineage once more before cutover so changes during the backfill are reconciled.
  await reconciliationPass(generation, client)
  const progress = await updateProgress(generation.id)
  if (progress.failed > 0 || progress.ready !== progress.total) {
    throw new Error(`Embedding reconciliation has ${progress.total - progress.ready} incomplete items`)
  }
  const runtime = await client.status()
  const installed = runtime.installedModels.find((model) => model.name === generation.model)
  if (!runtime.healthy || installed?.digest !== generation.modelDigest) {
    throw new Error('The installed Ollama model digest changed during indexing')
  }
  await assertBuildIsCurrent(generation)
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(1886747745)`)
    await tx.update(episodicMemoryGenerations).set({ active: false, updatedAt: new Date() })
      .where(eq(episodicMemoryGenerations.active, true))
    await tx.update(episodicMemoryGenerations).set({
      active: true, status: 'ready', completedAt: new Date(), error: null, updatedAt: new Date(),
    }).where(eq(episodicMemoryGenerations.id, generation.id))
    await tx.delete(chatTurnEmbeddings).where(ne(chatTurnEmbeddings.generationId, generation.id))
    await tx.insert(auditEvents).values({
      id: newId(), action: EPISODIC_MEMORY_AUDIT_ACTIONS.modelActivate, targetType: 'episodic_memory_generation', targetId: generation.id,
      metadata: { profile: generation.profile, model: generation.model, digest: generation.modelDigest, items: progress.total },
    })
  })
}

export async function activeGeneration(): Promise<Generation | null> {
  const [generation] = await db.select().from(episodicMemoryGenerations).where(and(
    eq(episodicMemoryGenerations.active, true),
    eq(episodicMemoryGenerations.status, 'ready'),
  )).limit(1)
  return generation ?? null
}
