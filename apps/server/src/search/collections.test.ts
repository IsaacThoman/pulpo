import { randomUUID } from 'node:crypto'
import type { SearchCollection } from '@pulpo/contracts/search'
import rateLimit from '@fastify/rate-limit'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError, unauthorized } from '../lib/errors.js'
import { registerSearchCollectionsRoutes } from './collections.js'

const { accounts } = vi.hoisted(() => ({ accounts: new Map<string, Record<string, unknown>>() }))
vi.mock('./bootstrap.js', () => ({
  readSearchPreferenceValues: async (id: string) => accounts.get(id),
}))
vi.mock('../settings/account-preferences.js', () => ({
  patchAccountPreferences: async (id: string, patch: (values: Record<string, unknown>) => Record<string, unknown>) => {
    const current = accounts.get(id) ?? {}
    const updated = { ...current, ...patch(current) }
    accounts.set(id, updated)
    return updated
  },
}))

const path = '/api/search/collections'
let app: FastifyInstance
let userId: string | undefined
beforeEach(async () => {
  accounts.clear()
  userId = 'account-one'
  app = Fastify()
  app.setErrorHandler((error, _request, reply) => {
    return reply.code(error instanceof AppError ? error.statusCode : 400).send()
  })
  app.addHook('onRequest', async request => {
    request.user = userId ? { id: userId } as FastifyRequest['user'] : null
  })
  await app.register(rateLimit, { global: false })
  registerSearchCollectionsRoutes(app, (request, reply) => {
    reply.header('cache-control', 'no-store')
    if (!request.user) throw unauthorized()
    return request.user
  })
})
afterEach(() => app.close())

const create = (name: string) => app.inject({ method: 'POST', url: path, payload: { name } })
const patch = (id: string, payload: Record<string, unknown>) => app.inject({ method: 'PATCH', url: path + '/' + id, payload })

describe('search collections', () => {
  it('lists, creates, renames, saves, removes, and deletes within a single account', async () => {
    accounts.set('account-one', { theme: 'dark' })
    expect((await app.inject(path)).json()).toEqual({ collections: [] })
    const creation = await create('  Reference  ')
    expect(creation.statusCode).toBe(201)
    const { collection } = creation.json<{ collection: SearchCollection }>()
    expect(collection).toMatchObject({ name: 'Reference', items: [] })
    const update = await patch(collection.id, {
      name: 'Web docs', addItem: { url: 'HTTPS://EXAMPLE.ORG', title: 'Reference', snippet: 'Summary' },
    })
    const item = update.json().collection.items[0]
    expect(update.json()).toMatchObject({ collection: {
      name: 'Web docs', items: [{ url: 'https://example.org/', title: 'Reference', snippet: 'Summary', savedAt: expect.any(String) }],
    } })
    const retry = await patch(collection.id, { addItem: { url: 'https://example.org/', title: 'Edited' } })
    expect(retry.json().collection.items).toEqual([{ url: 'https://example.org/', title: 'Edited', savedAt: item.savedAt }])
    expect((await app.inject(path)).json()).toMatchObject({ collections: [{ id: collection.id, name: 'Web docs' }] })
    expect(accounts.get('account-one')).toMatchObject({ theme: 'dark' })

    userId = 'account-two'
    expect((await app.inject(path)).json()).toEqual({ collections: [] })
    expect((await patch(collection.id, { name: 'Cross-account change' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'DELETE', url: path + '/' + collection.id })).statusCode).toBe(404)
    userId = 'account-one'
    expect((await patch(collection.id, { removeUrl: 'https://Example.ORG' })).json().collection.items).toEqual([])
    expect((await app.inject({ method: 'DELETE', url: path + '/' + collection.id })).statusCode).toBe(204)
    expect((await app.inject(path)).json()).toEqual({ collections: [] })
  })

  it('rejects unauthenticated calls and invalid URLs and enforces both limits', async () => {
    userId = undefined
    expect((await app.inject(path)).statusCode).toBe(401)
    expect((await create('Inbox')).statusCode).toBe(401)
    userId = 'account-one'
    const id = randomUUID()
    const items = Array.from({ length: 100 }, (_, i) => ({
      url: 'https://example.org/' + i, title: 'Saved item', savedAt: '2026-01-01T00:00:00.000Z',
    }))
    accounts.set('account-one', { searchCollections: [{ id, name: 'Full', items },
      ...Array.from({ length: 19 }, (_, i) => ({ id: randomUUID(), name: 'Collection ' + i, items: [] })),
    ] })
    expect((await create('Over capacity')).statusCode).toBe(409)
    expect((await patch(id, { addItem: { url: 'https://example.org/new', title: 'Over capacity' } })).statusCode).toBe(409)
    expect((await patch(id, { addItem: { url: 'http://example.org/new', title: 'New', snippet: 'HTTP is supported' },
      removeUrl: items[0]!.url })).statusCode).toBe(200)
    for (const url of ['javascript:alert(1)', 'http://127.0.0.1', 'http://[::1]/', 'https://host.internal', 'https://user:pass@example.org']) {
      expect((await patch(id, { addItem: { url, title: 'Invalid destination' } })).statusCode).toBe(400)
    }
  })
})
