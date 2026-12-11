import { randomUUID } from 'node:crypto'
import type { SearchCollection } from '@pulpo/contracts/search'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { AppError, notFound } from '../lib/errors.js'
import { patchAccountPreferences } from '../settings/account-preferences.js'
import * as bootstrap from './bootstrap.js'
import { publicHttpUrl, publicHttpUrlSchema } from './quick-answer-policy.js'

const key = 'searchCollections'
const maxCollections = 20
const maxItems = 100
const nameSchema = z.string().trim().min(1).max(80)
const urlSchema = publicHttpUrlSchema.transform(value => publicHttpUrl(value)!.href)
  .refine(url => url.length <= 2048)
const itemSchema = z.strictObject({
  url: urlSchema,
  title: z.string().trim().min(1).max(300),
  snippet: z.string().trim().max(1200).optional(),
})
const collectionSchema = z.object({
  id: z.uuid(),
  name: nameSchema,
  items: z.array(itemSchema.extend({ savedAt: z.iso.datetime() })).max(maxItems),
})
const params = z.object({ id: z.uuid() })
const patchSchema = z.strictObject({
  name: nameSchema.optional(),
  addItem: itemSchema.optional(),
  removeUrl: urlSchema.optional(),
}).refine(patch => Object.keys(patch).length > 0)

function readCollections(values: Record<string, unknown> | undefined): SearchCollection[] {
  const saved = values?.[key]
  if (!Array.isArray(saved)) return []
  return saved.slice(0, maxCollections).flatMap(value => {
    const parsed = collectionSchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
}

async function updateCollections(userId: string, update: (collections: SearchCollection[]) => SearchCollection[]) {
  const values = await patchAccountPreferences(userId, values => ({ [key]: update(readCollections(values)) }))
  if ('invalidateSearchPreferences' in bootstrap && typeof bootstrap.invalidateSearchPreferences === 'function') {
    bootstrap.invalidateSearchPreferences(userId)
  }
  return values
}

export function registerSearchCollectionsRoutes(
  app: FastifyInstance,
  authorize: (request: FastifyRequest, reply: FastifyReply) => { id: string },
) {
  const options = {
    bodyLimit: 8192,
    config: { rateLimit: {
      max: 30, timeWindow: '1 minute', hook: 'preHandler',
      keyGenerator: (request: FastifyRequest) => request.user?.id ?? request.ip,
    } },
  } as const
  const path = '/api/search/collections'

  app.get(path, options, async (request, reply) => {
    const user = authorize(request, reply)
    return { collections: readCollections(await bootstrap.readSearchPreferenceValues(user.id)) }
  })

  app.post(path, options, async (request, reply) => {
    const user = authorize(request, reply)
    const { name } = z.strictObject({ name: nameSchema }).parse(request.body)
    const collection = { id: randomUUID(), name, items: [] }
    await updateCollections(user.id, collections => {
      if (collections.length >= maxCollections) {
        throw new AppError(409, 'search_collection_limit', 'Save up to 20 search collections.')
      }
      return [...collections, collection]
    })
    return reply.code(201).send({ collection })
  })

  app.patch(path + '/:id', options, async (request, reply) => {
    const user = authorize(request, reply)
    const { id } = params.parse(request.params)
    const { name, addItem, removeUrl } = patchSchema.parse(request.body)
    const values = await updateCollections(user.id, collections => {
      const collection = collections.find(item => item.id === id)
      if (!collection) throw notFound('Search collection')
      if (name !== undefined) collection.name = name
      if (removeUrl) collection.items = collection.items.filter(item => item.url !== removeUrl)
      if (addItem) {
        const previous = collection.items.find(item => item.url === addItem.url)
        if (!previous && collection.items.length >= maxItems) {
          throw new AppError(409, 'search_saved_item_limit', 'Save up to 100 items per search collection.')
        }
        const item = { ...addItem, savedAt: previous?.savedAt ?? new Date().toISOString() }
        collection.items = previous ? collection.items.map(existing => existing === previous ? item : existing) : [...collection.items, item]
      }
      return collections
    })
    return { collection: readCollections(values).find(item => item.id === id) }
  })

  app.delete(path + '/:id', options, async (request, reply) => {
    const user = authorize(request, reply)
    const { id } = params.parse(request.params)
    await updateCollections(user.id, collections => {
      const remaining = collections.filter(item => item.id !== id)
      if (remaining.length === collections.length) throw notFound('Search collection')
      return remaining
    })
    return reply.code(204).send()
  })
}
