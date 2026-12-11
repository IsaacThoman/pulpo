import { randomUUID } from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { db, queryClient } from '../database/client.js'
import { chats, chatShares, responses, models, providerConnections, users } from '../database/schema.js'
import { hashToken } from '../lib/crypto.js'
import { revokeDeletedSnapshots } from './cleanup.js'
import { registerShareRoutes } from './routes.js'

const enabled = process.env.PULPO_SHARE_POSTGRES_TEST === '1'
if (enabled && new URL(process.env.DATABASE_URL ?? 'http://invalid').pathname !== '/pulpo_share_test') {
  throw new Error('Share tests require the migrated disposable pulpo_share_test database')
}

vi.mock('../database/client.js', async () => {
  const [{ drizzle }, { default: postgres }] = await Promise.all([import('drizzle-orm/postgres-js'), import('postgres')])
  const queryClient = postgres(process.env.DATABASE_URL ?? 'postgres://invalid', { max: 4, prepare: false })
  return { db: drizzle(queryClient), queryClient }
})
vi.mock('../jobs.js', () => ({}))
vi.mock('../auth/service.js', () => ({ requireUser: (req: { headers: { user?: string } }) => ({ id: req.headers.user ?? userId }) }))
vi.mock('../config.js', () => ({ getConfig: () => ({ ENCRYPTION_KEY: 'test-only' }) }))
vi.mock('../redis.js', () => ({ createRedis: () => {
  const entries = new Map<string, string>()
  return {
    get: async (key: string) => entries.get(key),
    set: async (key: string, value: string) => entries.set(key, value),
    quit: async () => {},
  }
} }))

const userId = randomUUID(), chatId = randomUUID(), providerId = randomUUID(), modelId = randomUUID()
const first = randomUUID(), second = randomUUID()

describe.skipIf(!enabled)('share lifecycle on PostgreSQL', () => {
  const app = Fastify()
  beforeAll(async () => {
    await db.insert(users).values({ id: userId, name: 'Test', email: `${userId}@example.test`, username: userId })
    await db.insert(providerConnections).values({ id: providerId, name: 'Test', encryptedApiKey: 'unused' })
    await db.insert(models).values({ id: modelId, providerConnectionId: providerId, name: 'Test', upstreamModelId: 'test', contextWindow: 4096, maxOutputTokens: 1024 })
    await db.insert(chats).values({ id: chatId, userId, title: 'Before', modelId, activeBranchLeafId: second })
    await db.insert(responses).values([first, second].map((id, index) => ({
      id, chatId, userId, modelId, parentResponseId: index ? first : null, status: 'completed' as const,
      input: [{ role: 'user', content: index ? 'Later' : 'First' }],
      output: [{ type: 'pulpo_tool', output: 'private-tool' }, { type: 'message', role: 'assistant', content: 'Answer' }],
    })))
    await registerShareRoutes(app)
  })
  afterAll(async () => {
    await app.close()
    await db.delete(users).where(eq(users.id, userId))
    await db.delete(models).where(eq(models.id, modelId))
    await db.delete(providerConnections).where(eq(providerConnections.id, providerId))
    await queryClient.end()
  })

  it('freezes a reviewed prefix by default, follows live changes only by request and enforces access', async () => {
    const previewUrl = `/api/chats/${chatId}/share-preview`
    const preview = (await app.inject(previewUrl)).json()
    expect(preview.preview.responses).toHaveLength(2)
    expect(JSON.stringify(preview)).not.toContain('private-tool')
    const create = (extra: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/chat-shares', payload: { chatId, ...extra } })
    const snapshot = (await app.inject({
      method: 'POST', url: '/api/chat-shares/create', payload: { chatId, throughResponseId: first, revision: preview.revision },
    })).json()
    expect(snapshot.mode).toBe('snapshot')
    expect(await db.select().from(chatShares).where(eq(chatShares.tokenHash, hashToken(snapshot.token)))).toHaveLength(0)
    const live = (await create({ mode: 'live' })).json()
    expect(live.mode).toBe('live')
    const listing = await app.inject(`/api/chat-shares?chatId=${chatId}`)
    expect(listing.json().data.map((row: { share: { mode: string } }) => row.share.mode).sort()).toEqual(['live', 'snapshot'])
    expect(listing.body).not.toContain('tokenHash')
    expect(listing.body).not.toContain('Answer')
    const get = (token: string) => app.inject(`/api/shares/${token}`)
    const legacy = randomUUID()
    await db.insert(chatShares).values({ id: randomUUID(), chatId, userId, tokenHash: hashToken(legacy) })
    expect((await get(legacy)).json()).toEqual(preview.preview)
    const review = `/api/chat-shares/${live.id}`
    expect((await app.inject(review)).json()).toEqual((await get(live.token)).json())
    for (const url of [review, previewUrl]) expect((await app.inject({ url, headers: { user: randomUUID() } })).statusCode).toBe(404)
    expect((await create({ throughResponseId: randomUUID() })).statusCode).toBe(404)
    await db.update(chats).set({ title: 'After', activeBranchLeafId: first }).where(eq(chats.id, chatId))
    await db.update(responses).set({ input: [{ role: 'user', content: 'Edited' }] }).where(eq(responses.id, first))
    expect((await create({ revision: preview.revision })).statusCode).toBe(409)
    expect((await get(snapshot.token)).json()).toEqual({ chat: preview.preview.chat, responses: [preview.preview.responses[0]] })
    expect((await get(live.token)).json()).toMatchObject({ chat: { title: 'After' }, responses: [{ input: [{ content: 'Edited' }] }] })
    await db.update(chats).set({ deletedAt: new Date() }).where(eq(chats.id, chatId))
    for (const share of [snapshot, live]) expect((await get(share.token)).statusCode).toBe(404)
    await db.update(chats).set({ deletedAt: null }).where(eq(chats.id, chatId))
    await db.update(chatShares).set({ expiresAt: new Date(0) }).where(eq(chatShares.id, live.id))
    expect((await get(live.token)).statusCode).toBe(404)
    await db.update(chatShares).set({ expiresAt: null }).where(eq(chatShares.id, live.id))
    expect((await app.inject({ method: 'DELETE', url: review })).statusCode).toBe(204)
    expect((await get(live.token)).statusCode).toBe(404)
    await db.update(responses).set({ deletedAt: new Date() }).where(eq(responses.id, first))
    expect((await get(snapshot.token)).statusCode).toBe(404)
    await db.transaction((tx) => revokeDeletedSnapshots(tx, chatId, new Set([first]), new Date()))
    const [cleared] = await db.select().from(chatShares).where(eq(chatShares.id, snapshot.id))
    expect(cleared?.snapshot).toBeNull()
    expect(cleared?.revokedAt).toBeInstanceOf(Date)
  })

  it('serializes retries and refuses to replay across requests or after access changes', async () => {
    const ids = [randomUUID(), randomUUID()]
    await db.insert(chats).values(ids.map((id) => ({ id, userId, modelId, title: 'Replay test' })))
    const key = randomUUID()
    const create = (extra: Record<string, unknown> = {}) => app.inject({
      method: 'POST', url: '/api/chat-shares', headers: { 'idempotency-key': key },
      payload: { chatId: ids[0], mode: 'live', ...extra },
    })
    const results = await Promise.all([create(), create(), create()])
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201])
    expect(new Set(results.map((r) => r.json().token)).size).toBe(1)
    expect(await db.select().from(chatShares).where(eq(chatShares.chatId, ids[0]!))).toHaveLength(1)
    for (const extra of [{ mode: 'snapshot' }, { chatId: ids[1] }, { revision: 'another' }, { expiresAt: new Date().toISOString() }]) {
      expect((await create(extra)).statusCode).toBe(409)
    }
    expect((await create({ chatId: randomUUID() })).statusCode).toBe(404)
    await db.update(chats).set({ deletedAt: new Date() }).where(eq(chats.id, ids[0]!))
    expect((await create()).statusCode).toBe(404)
    await db.update(chats).set({ deletedAt: null }).where(eq(chats.id, ids[0]!))
    const id = results[0].json().id
    await db.update(chatShares).set({ expiresAt: new Date(0) }).where(eq(chatShares.id, id))
    expect((await create()).statusCode).toBe(404)
    await db.update(chatShares).set({ expiresAt: null, revokedAt: new Date() }).where(eq(chatShares.id, id))
    expect((await create()).statusCode).toBe(404)
  })
})
