import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OllamaClient } from './ollama.js'

const mocks = vi.hoisted(() => ({
  selects: [] as Array<{ table: string; projection: Record<string, unknown> | undefined }>,
  inserts: [] as Array<{ table: string; values: unknown }>,
  updates: [] as Array<{ table: string; set: Record<string, unknown> }>,
  executes: [] as string[],
  lineageRows: [] as Array<{ id: string; status: string; input: unknown; output: unknown }>,
  existingEmbeddings: [] as Array<Record<string, unknown>>,
  pendingEmbeddings: [] as Array<{ id: string; text: string }>,
  progressRow: { total: 4, ready: 4, failed: 0 },
  embedCallCount: 0,
}))

vi.mock('../database/client.js', () => {
  const dialect = new PgDialect()
  return {
    db: {
      select: (projection?: Record<string, unknown>) => ({
        from: (table: Parameters<typeof getTableName>[0]) => {
          const name = getTableName(table)
          mocks.selects.push({ table: name, projection })
          const rows = () => {
            if (name === 'chats') return [{ activeBranchLeafId: '00000000-0000-4000-8000-000000000002', activeResponseId: null }]
            if (name === 'users') return [{ deleting: null }]
            if (name === 'user_preferences') return [{ values: { memoryEnabled: true } }]
            if (name === 'episodic_memory_generations') return [{
              id: 'gen-1', profile: 'embeddinggemma', model: 'embeddinggemma', modelDigest: 'digest',
              cancelRequestedAt: null,
            }]
            if (name === 'chat_turn_embeddings') {
              if (projection && 'total' in projection) return [mocks.progressRow]
              if (projection && 'text' in projection) return mocks.pendingEmbeddings
              return mocks.existingEmbeddings
            }
            return []
          }
          const query = {
            where: () => query,
            orderBy: () => query,
            limit: async () => rows(),
            then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows()).then(resolve),
          }
          return query
        },
      }),
      insert: (table: Parameters<typeof getTableName>[0]) => ({
        values: async (values: unknown) => { mocks.inserts.push({ table: getTableName(table), values }) },
      }),
      update: (table: Parameters<typeof getTableName>[0]) => ({
        set: (set: Record<string, unknown>) => ({
          where: async () => { mocks.updates.push({ table: getTableName(table), set }) },
        }),
      }),
      delete: () => ({ where: async () => undefined }),
      execute: async (query: SQL) => {
        const rendered = dialect.sqlToQuery(query).sql.toLowerCase()
        mocks.executes.push(rendered)
        if (rendered.includes('with recursive lineage')) return mocks.lineageRows
        return []
      },
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({
        execute: async () => [],
        update: () => ({ set: () => ({ where: async () => undefined }) }),
        delete: () => ({ where: async () => undefined }),
        insert: () => ({ values: async () => undefined }),
      }),
    },
  }
})
vi.mock('./settings.js', () => ({ readEpisodicMemorySettings: async () => ({ enabled: true, profile: 'embeddinggemma' }) }))
vi.mock('./metrics.js', () => ({
  recordEpisodicMemoryMetric: vi.fn(),
  measureEpisodicMemoryOperation: (_metric: string, fn: () => Promise<unknown>) => fn(),
}))

const { reconcileChatGeneration, buildAndActivateGeneration } = await import('./indexer.js')

const generation = {
  id: 'gen-1',
  indexVersion: 2,
  profile: 'embeddinggemma',
  model: 'embeddinggemma',
  dimension: 768,
  modelDigest: 'digest',
  status: 'indexing',
  active: false,
  downloadTotalBytes: 0,
  downloadCompletedBytes: 0,
  totalItems: 0,
  completedItems: 0,
  failedItems: 0,
  error: null,
  cancelRequestedAt: null,
  startedAt: null,
  completedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

describe('episodic-memory indexer optimizations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.selects = []
    mocks.inserts = []
    mocks.updates = []
    mocks.executes = []
    mocks.lineageRows = []
    mocks.existingEmbeddings = []
    mocks.pendingEmbeddings = []
  })

  it('reconciles only active lineage via CTE, projects hash metadata without embedding/chunkText, batches inserts and batched vector updates', async () => {
    const r1 = '00000000-0000-4000-8000-000000000001'
    const r2 = '00000000-0000-4000-8000-000000000002'
    mocks.lineageRows = [
      { id: r1, status: 'completed', input: JSON.stringify([{ role: 'user', content: 'First question' }]), output: JSON.stringify([{ type: 'message', content: [{ type: 'output_text', text: 'First answer' }] }]) },
      { id: r2, status: 'completed', input: JSON.stringify([{ role: 'user', content: 'Second question' }]), output: JSON.stringify([{ type: 'message', content: [{ type: 'output_text', text: 'Second answer' }] }]) },
    ]
    mocks.pendingEmbeddings = [
      { id: '00000000-0000-4000-8000-0000000000a1', text: 'User: First question\n\nAssistant: First answer' },
      { id: '00000000-0000-4000-8000-0000000000a2', text: 'User: Second question\n\nAssistant: Second answer' },
    ]
    const client = {
      embed: vi.fn(async (_profile: unknown, texts: string[]) => texts.map(() => [0.1, 0.2])),
    } as unknown as OllamaClient

    const count = await reconcileChatGeneration(generation, '00000000-0000-4000-8000-000000000010', '00000000-0000-4000-8000-000000000020', client)

    expect(count).toBe(2)
    // Active lineage fetched via O(N) UNION recursive CTE without quadratic path arrays.
    expect(mocks.executes[0]).toContain('with recursive lineage')
    expect(mocks.executes[0]).not.toContain('l.path')
    expect(mocks.executes[0]).toContain('r.parent_response_id')
    // Existing hash comparison omits embedding and chunkText columns.
    const existingQuery = mocks.selects.find((s) => s.table === 'chat_turn_embeddings' && s.projection && 'hasEmbedding' in s.projection)
    expect(existingQuery).toBeDefined()
    expect(existingQuery!.projection).not.toHaveProperty('embedding')
    expect(existingQuery!.projection).not.toHaveProperty('chunkText')
    // Both new chunks inserted in ONE batched insert.
    expect(mocks.inserts).toHaveLength(1)
    expect(Array.isArray(mocks.inserts[0]!.values)).toBe(true)
    expect(mocks.inserts[0]!.values as unknown[]).toHaveLength(2)
    // Embeddings updated via single batched UPDATE ... FROM (VALUES ...) statement.
    expect(mocks.executes.some((sqlText) => sqlText.includes('update "chat_turn_embeddings"') && sqlText.includes('from (values'))).toBe(true)
  })

  it('computes generation progress with a single SQL aggregate instead of loading every embedding row', async () => {
    mocks.progressRow = { total: 5, ready: 5, failed: 0 }
    const client = {
      status: vi.fn(async () => ({ healthy: true, installedModels: [{ name: 'embeddinggemma', digest: 'digest' }] })),
    } as unknown as OllamaClient

    await buildAndActivateGeneration('gen-1', client)
    const progressSelect = mocks.selects.find((s) => s.table === 'chat_turn_embeddings' && s.projection && 'total' in s.projection)
    expect(progressSelect).toBeDefined()
    expect(Object.keys(progressSelect!.projection!)).toEqual(['total', 'ready', 'failed'])
    expect(mocks.updates.some((u) => u.table === 'episodic_memory_generations' && u.set.totalItems === 5 && u.set.completedItems === 5 && u.set.failedItems === 0)).toBe(true)
  })
})
