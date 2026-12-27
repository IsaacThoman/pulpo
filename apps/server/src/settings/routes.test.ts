import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  existingValues: {} as Record<string, unknown>,
  savedValues: {} as Record<string, unknown>,
  publishStateChange: vi.fn(),
  queueTrashPurge: vi.fn(),
  getApplicationSetting: vi.fn(),
}))

vi.mock('../database/client.js', () => ({
  db: {
    transaction: async (callback: (tx: unknown) => unknown) => callback({
      execute: async () => undefined,
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ values: mocks.existingValues }],
          }),
        }),
      }),
      insert: () => ({
        values: (row: { values: Record<string, unknown> }) => ({
          onConflictDoUpdate: () => ({
            returning: async () => [{
              values: { ...mocks.existingValues, ...row.values, ...mocks.savedValues },
              updatedAt: new Date('2026-12-24T22:00:00.000Z'),
            }],
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => [{ revision: 42 }],
          }),
        }),
      }),
    }),
  },
}))
vi.mock('../auth/service.js', () => ({
  requireUser: (request: FastifyRequest) => request.user,
}))
vi.mock('../responses/events.js', () => ({
  publishStateChange: mocks.publishStateChange,
}))
vi.mock('../jobs.js', () => ({
  embeddingQueue: { getJobs: vi.fn(async () => []) },
  queueTrashPurge: mocks.queueTrashPurge,
}))
vi.mock('./cache.js', () => ({
  getApplicationSetting: mocks.getApplicationSetting,
  getApplicationSettings: vi.fn(async () => new Map()),
}))
vi.mock('./instance-color-themes.js', () => ({
  registerInstanceColorThemeRoutes: vi.fn(),
}))
vi.mock('../episodic-memory/indexer.js', () => ({
  deleteUserEpisodicMemory: vi.fn(),
}))
vi.mock('../episodic-memory/queue.js', () => ({
  scheduleUserIndex: vi.fn(),
}))
vi.mock('../memory-document/service.js', () => ({
  listMemoryDocumentRevisions: vi.fn(),
  MemoryDocumentError: class extends Error {},
  readMemoryDocument: vi.fn(),
  restoreMemoryDocumentRevision: vi.fn(),
  updateMemoryDocument: vi.fn(),
}))

import { registerSettingsRoutes } from './routes.js'

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>

async function patchSettings(body: Record<string, unknown>) {
  let handler: Handler | undefined
  const app = {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    patch: (url: string, ...args: unknown[]) => {
      if (url === '/api/settings') handler = args.at(-1) as Handler
    },
  } as unknown as FastifyInstance
  await registerSettingsRoutes(app)
  const request = { user: { id: 'user-1' }, body } as unknown as FastifyRequest
  return handler!(request, {} as FastifyReply)
}

describe('PATCH /api/settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.existingValues = { trashRetention: '30d' }
    mocks.savedValues = {}
    mocks.getApplicationSetting.mockResolvedValue(null)
  })

  it('publishes a settings-scoped revision and returns normalized values', async () => {
    mocks.savedValues = { customInstructions: 'Be terse.' }
    const result = await patchSettings({ customInstructions: 'Be terse.' }) as { values: Record<string, unknown>; updatedAt: string }
    expect(mocks.publishStateChange).toHaveBeenCalledWith({
      userId: 'user-1',
      revision: 42,
      scopes: ['settings'],
    })
    expect(mocks.queueTrashPurge).not.toHaveBeenCalled()
    expect(result.values).toMatchObject({
      customInstructions: 'Be terse.',
      trashRetention: '30d',
      automaticChatExpiration: '24h',
    })
  })

  it('includes the chats scope when trashRetention changes', async () => {
    mocks.savedValues = { trashRetention: '7d' }
    await patchSettings({ trashRetention: '7d' })
    expect(mocks.publishStateChange).toHaveBeenCalledWith({
      userId: 'user-1',
      revision: 42,
      scopes: ['settings', 'chats'],
    })
    expect(mocks.queueTrashPurge).toHaveBeenCalledWith('user-1', 'settings')
  })
})
