import { sharedChatSchema, type SharedChat } from '@pulpo/contracts'
import { and, asc, desc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requireUser } from '../auth/service.js'
import { db } from '../database/client.js'
import { chats, chatShares, labs, models as catalogModels, responses } from '../database/schema.js'
import { decryptSecret, encryptSecret, hashToken, randomToken } from '../lib/crypto.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { lineageFromLeaf } from '../messages/branching.js'
import { createRedis } from '../redis.js'
import { getConfig } from '../config.js'
import { accessibleChatCondition } from '../chats/temporary.js'
import { displayText, publicMessages } from './public.js'

// Legacy servers look up hashToken(token) and always serve live data. Prefix the stored
// digest (outside its base64url alphabet) so no request to an old server can match it.
function shareTokenHash(token: string): string {
  const hash = hashToken(token)
  return /^(snapshot1|live1)_[a-zA-Z0-9_-]{43}$/.test(token) ? `v2:${hash}` : hash
}

const chatFields = {
  id: chats.id, title: chats.title, createdAt: chats.createdAt,
  activeBranchLeafId: chats.activeBranchLeafId, activeResponseId: chats.activeResponseId,
}
type ShareChat = Pick<typeof chats.$inferSelect, keyof typeof chatFields>

type Reader = Pick<typeof db, 'select'>

async function ownedChat(chatId: string, userId: string, reader: Reader = db) {
  const [chat] = await reader.select(chatFields).from(chats).where(and(
    eq(chats.id, chatId), eq(chats.userId, userId), eq(chats.temporary, false),
    isNull(chats.deletedAt), isNull(chats.purgeStartedAt), accessibleChatCondition(),
  )).limit(1).for('share')
  if (!chat) throw notFound('Chat')
  return chat
}

async function transcript(chat: ShareChat, reader: Reader = db): Promise<SharedChat> {
  const allTurns = await reader.select({
    id: responses.id, parentResponseId: responses.parentResponseId, status: responses.status,
    input: responses.input, output: responses.output, createdAt: responses.createdAt, modelId: responses.modelId,
  }).from(responses).where(and(eq(responses.chatId, chat.id), isNull(responses.deletedAt)))
    .orderBy(asc(responses.createdAt), asc(responses.id))
  const turns = lineageFromLeaf(allTurns, chat.activeBranchLeafId ?? chat.activeResponseId ?? allTurns.at(-1)?.id ?? null)
  const modelIds = [...new Set(turns.map((turn) => turn.modelId))]
  const models = modelIds.length ? await reader.select({
    id: catalogModels.id, name: catalogModels.name, modelLogo: catalogModels.logo, labLogo: labs.logo,
  }).from(catalogModels).leftJoin(labs, eq(catalogModels.labId, labs.id)).where(inArray(catalogModels.id, modelIds)) : []
  const modelById = new Map(models.map((model) => [model.id, {
    id: model.id, name: model.name, logo: model.modelLogo ?? model.labLogo ?? 'pulpo',
  }]))
  return {
    chat: { id: chat.id, title: displayText(chat.title), createdAt: chat.createdAt.toISOString(), modelId: 'Pulpo' },
    responses: turns.map((turn) => {
      const model = modelById.get(turn.modelId) ?? null
      return {
        id: turn.id, modelId: model?.id ?? 'Pulpo', model, createdAt: turn.createdAt.toISOString(),
        status: turn.status === 'failed' ? 'failed' : 'completed',
        ...publicMessages(turn.input, turn.output),
      }
    }),
  }
}

const unavailable = () => new AppError(404, 'share_not_found', 'This share does not exist or has expired')

async function readShare(condition: SQL, reader: Reader = db): Promise<SharedChat> {
  const now = new Date()
  const [row] = await reader.select({ snapshot: chatShares.snapshot, chat: chatFields }).from(chatShares)
    .innerJoin(chats, eq(chats.id, chatShares.chatId))
    .where(and(
      condition, isNull(chatShares.revokedAt), isNull(chats.deletedAt), isNull(chats.purgeStartedAt), eq(chats.temporary, false),
      accessibleChatCondition(now), or(isNull(chatShares.expiresAt), gt(chatShares.expiresAt, now)),
    )).limit(1)
  if (!row) throw unavailable()
  if (row.snapshot === null) return transcript(row.chat, reader)

  const snapshot = sharedChatSchema.parse(row.snapshot)
  // Deleting a published reply invalidates the snapshot, even after switching branches.
  const ids = snapshot.responses.map(({ id }) => id)
  if (ids.length) {
    const present = await reader.select({ id: responses.id }).from(responses).where(and(
      eq(responses.chatId, row.chat.id), inArray(responses.id, ids), isNull(responses.deletedAt),
    ))
    if (present.length !== ids.length) throw unavailable()
  }
  return snapshot
}

const shareFields = {
  id: chatShares.id, chatId: chatShares.chatId, createdAt: chatShares.createdAt,
  expiresAt: chatShares.expiresAt, revokedAt: chatShares.revokedAt,
  mode: sql<string>`case when ${chatShares.snapshot} is null then 'live' else 'snapshot' end`,
}

export async function registerShareRoutes(app: FastifyInstance): Promise<void> {
  const redis = createRedis()
  app.addHook('onClose', async () => { await redis.quit() })

  app.get('/api/chat-shares', async (request) => {
    const user = requireUser(request)
    const { chatId } = z.object({ chatId: z.uuid().optional() }).parse(request.query)
    const scopedChatId = request.adminChatAccess?.chatId ?? chatId
    return { data: await db.select({ share: shareFields, title: chats.title }).from(chatShares)
      .innerJoin(chats, eq(chats.id, chatShares.chatId))
      .where(and(
        eq(chatShares.userId, user.id),
        scopedChatId ? eq(chatShares.chatId, scopedChatId) : undefined,
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).orderBy(desc(chatShares.createdAt)) }
  })

  app.get('/api/chats/:id/share-preview', async (request, reply) => {
    const user = requireUser(request)
    const { id } = z.object({ id: z.uuid() }).parse(request.params)
    const preview = await transcript(await ownedChat(id, user.id))
    reply.header('Cache-Control', 'no-store')
    return { preview, revision: hashToken(JSON.stringify(preview)) }
  })

  app.get('/api/chat-shares/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = z.object({ id: z.uuid() }).parse(request.params)
    reply.header('Cache-Control', 'no-store')
    return readShare(and(eq(chatShares.id, id), eq(chatShares.userId, user.id))!)
  })

  async function createShare(request: FastifyRequest, reply: FastifyReply) {
    const user = requireUser(request)
    const input = z.object({
      chatId: z.uuid(), expiresAt: z.iso.datetime().nullable().default(null),
      mode: z.enum(['snapshot', 'live']).default('snapshot'),
      throughResponseId: z.uuid().optional(), revision: z.string().optional(),
    }).parse(request.body)
    if (input.mode === 'live' && input.throughResponseId) {
      throw new AppError(400, 'invalid_share', 'Only snapshots can end at a selected reply.')
    }
    const idempotencyKey = request.headers['idempotency-key'] as string | undefined
    const redisKey = idempotencyKey ? `pulpo:idempotency:share:v2:${user.id}:${hashToken(idempotencyKey)}` : null
    const fingerprint = hashToken(JSON.stringify(input))
    const result = await db.transaction(async (tx) => {
      // Hold the lock until commit, including the encrypted Redis write. A second creator
      // must see either the committed share or an error, never a second public link.
      if (redisKey) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${redisKey}, 0))`)
      const chat = await ownedChat(input.chatId, user.id, tx)
      if (redisKey) {
        const cached = await redis.get(redisKey)
        if (cached) {
          const replay = JSON.parse(decryptSecret(cached, getConfig().ENCRYPTION_KEY))
          if (replay.fingerprint !== fingerprint) {
            throw new AppError(409, 'idempotency_conflict', 'This key was used for a different share request.')
          }
          await readShare(and(
            eq(chatShares.userId, user.id), eq(chatShares.chatId, chat.id),
            eq(chatShares.id, replay.result.id), eq(chatShares.tokenHash, shareTokenHash(replay.result.token)),
          )!, tx)
          return replay.result
        }
      }
      const preview = await transcript(chat, tx)
      if (input.revision !== undefined && input.revision !== hashToken(JSON.stringify(preview))) {
        throw new AppError(409, 'share_changed', 'This chat changed. Refresh the preview before sharing.')
      }
      if (input.throughResponseId) {
        const index = preview.responses.findIndex(({ id }) => id === input.throughResponseId)
        if (index === -1) throw notFound('Reply')
        preview.responses = preview.responses.slice(0, index + 1)
      }
      const token = `${input.mode}1_${randomToken(32)}`
      const [created] = await tx.insert(chatShares).values({
        id: newId(), chatId: chat.id, userId: user.id, tokenHash: shareTokenHash(token),
        snapshot: input.mode === 'snapshot' ? preview : null,
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      }).returning(shareFields)
      const result = { ...created, token }
      if (redisKey) {
        const cached = encryptSecret(JSON.stringify({ fingerprint, result }), getConfig().ENCRYPTION_KEY)
        await redis.set(redisKey, cached, 'EX', 86_400)
      }
      return result
    })
    reply.code(201)
    return result
  }

  app.post('/api/chat-shares', createShare)
  // Old servers silently ignore snapshot options on the original route. Reviewed requests
  // must fail closed during a rolling deployment instead of accidentally publishing live.
  app.post('/api/chat-shares/create', createShare)

  app.delete('/api/chat-shares/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const revoked = await db.update(chatShares).set({ revokedAt: new Date(), snapshot: null })
      .where(and(eq(chatShares.id, id), eq(chatShares.userId, user.id))).returning({ id: chatShares.id })
    if (!revoked.length) throw notFound('Share')
    reply.code(204).send()
  })

  app.get('/api/shares/:token', async (request, reply) => {
    const { token } = request.params as { token: string }
    reply.header('Cache-Control', 'no-store')
    return readShare(eq(chatShares.tokenHash, shareTokenHash(token)))
  })
}
