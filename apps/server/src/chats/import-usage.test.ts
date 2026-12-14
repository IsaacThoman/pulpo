import type { FastifyInstance, FastifyRequest } from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  insertedResponses: [] as Array<Record<string, unknown>>,
}))

vi.mock('../database/client.js', async () => {
  const { responses } = await import('../database/schema.js')
  // Every query chain resolves to an empty result; inserts into `responses` are captured.
  const chain = (result: unknown[] = []): Record<string, unknown> => {
    const builder: Record<string, unknown> = {}
    for (const method of ['from', 'where', 'limit', 'set', 'returning', 'orderBy']) builder[method] = vi.fn(() => builder)
    builder.then = (resolve: (value: unknown[]) => unknown, reject: (error: unknown) => unknown) => Promise.resolve(result).then(resolve, reject)
    return builder
  }
  const client = {
    select: vi.fn(() => chain()),
    update: vi.fn(() => chain()),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((values: Record<string, unknown> | Array<Record<string, unknown>>) => {
        if (table === responses) {
          if (Array.isArray(values)) mocks.insertedResponses.push(...values)
          else mocks.insertedResponses.push(values)
        }
        return chain()
      }),
    })),
  }
  return { db: { ...client, transaction: vi.fn(async (run: (tx: typeof client) => Promise<unknown>) => run(client)) } }
})
vi.mock('../auth/service.js', () => ({
  requireUser: (request: FastifyRequest) => request.user,
  billingUserForRequest: (request: FastifyRequest) => request.user,
}))
vi.mock('../episodic-memory/queue.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../episodic-memory/queue.js')>(),
  scheduleUserIndex: vi.fn(async () => undefined),
}))

import { registerChatRoutes } from './routes.js'

type Handler = (request: FastifyRequest) => Promise<unknown>

async function importHandler(): Promise<Handler> {
  let handler: Handler | undefined
  const app = {
    get: vi.fn(),
    post: vi.fn((path: string, ...rest: unknown[]) => {
      if (path === '/api/chats/import') handler = rest.at(-1) as Handler
    }),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  } as unknown as FastifyInstance
  await registerChatRoutes(app)
  return handler!
}

async function importUsages(usages: unknown[]) {
  const request = {
    user: { id: 'user-1', role: 'user' },
    body: {
      source: 'pulpo',
      data: {
        chats: [{ id: 'chat-1', title: 'Imported' }],
        responses: usages.map((usage, index) => ({ id: `response-${index}`, chatId: 'chat-1', usage })),
      },
    },
  } as unknown as FastifyRequest
  await expect((await importHandler())(request)).resolves.toMatchObject({ imported: 1 })
  return mocks.insertedResponses.map((response) => response.usage)
}

describe('chat import response usage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.insertedResponses = []
  })

  it('keeps Pulpo export usage and normalizes OpenAI-style snake_case usage', async () => {
    const pulpoUsage = { inputTokens: 12, cachedInputTokens: 2, cacheWriteTokens: 0, outputTokens: 5, reasoningTokens: 1, totalTokens: 17 }
    expect(await importUsages([
      pulpoUsage,
      { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
      {
        input_tokens: 20, output_tokens: 6, total_tokens: 26,
        input_tokens_details: { cached_tokens: 8 }, output_tokens_details: { reasoning_tokens: 3 },
      },
    ])).toEqual([
      pulpoUsage,
      { inputTokens: 10, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 4, reasoningTokens: 0, totalTokens: 14 },
      { inputTokens: 20, cachedInputTokens: 8, cacheWriteTokens: 0, outputTokens: 6, reasoningTokens: 3, totalTokens: 26 },
    ])
  })

  it('stores null for missing or unparseable usage', async () => {
    expect(await importUsages([
      undefined,
      null,
      'lots of tokens',
      { prompt: 5 },
      { inputTokens: '10', outputTokens: 4, totalTokens: 14 },
      { input_tokens: -1, output_tokens: 4 },
    ])).toEqual([null, null, null, null, null, null])
  })
})
