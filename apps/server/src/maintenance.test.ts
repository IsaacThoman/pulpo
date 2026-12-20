import type { Readable } from 'node:stream'
import { getTableName, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  job: null as null | Record<string, unknown>,
  tables: new Map<string, Array<Record<string, unknown>>>(),
  updates: [] as Array<Record<string, unknown>>,
  put: vi.fn(),
  putStream: vi.fn(),
  uploadedContent: '',
  uploadedMeta: null as null | Record<string, unknown>,
  queryLog: [] as Array<{ table: string; limit?: number; hasWhere: boolean }>,
}))

vi.mock('./database/client.js', () => {
  const dialect = new PgDialect()
  return {
    db: {
      select: () => ({
        from: (table: Parameters<typeof getTableName>[0]) => {
          const name = getTableName(table)
          let cursorId: string | undefined
          let hasWhere = false
          const run = (limit?: number) => {
            mocks.queryLog.push({ table: name, limit, hasWhere })
            if (name === 'export_jobs') return mocks.job ? [mocks.job] : []
            const all = [...(mocks.tables.get(name) ?? [])].sort((a, b) => String(a.id).localeCompare(String(b.id)))
            const filtered = cursorId ? all.filter((row) => String(row.id) > cursorId!) : all
            return limit !== undefined ? filtered.slice(0, limit) : filtered
          }
          const query = {
            where: (condition?: SQL) => {
              if (condition) {
                hasWhere = true
                const rendered = dialect.sqlToQuery(condition)
                if (rendered.sql.includes('>')) cursorId = String(rendered.params[0])
              }
              return query
            },
            orderBy: () => query,
            limit: async (n: number) => run(n),
            then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve(run()).then(resolve),
          }
          return query
        },
      }),
      update: () => ({
        set: (value: Record<string, unknown>) => ({
          where: async () => { mocks.updates.push(value) },
        }),
      }),
    },
  }
})

vi.mock('./storage/index.js', () => ({
  getBlobStore: () => ({
    put: mocks.put,
    putStream: async (key: string, stream: Readable, meta: Record<string, unknown>) => {
      mocks.putStream(key, meta)
      const chunks: Buffer[] = []
      for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      mocks.uploadedContent = Buffer.concat(chunks).toString('utf8')
      mocks.uploadedMeta = meta
    },
  }),
}))

const { createExport } = await import('./maintenance.js')

describe('streaming createExport', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.job = null
    mocks.tables.clear()
    mocks.updates = []
    mocks.uploadedContent = ''
    mocks.uploadedMeta = null
    mocks.queryLog = []
  })

  it('streams chats and responses in keyset batches via putStream without full-table buffering', async () => {
    mocks.job = { id: 'exp-1', userId: 'u-1', type: 'chats', status: 'queued' }
    mocks.tables.set('chats', Array.from({ length: 505 }, (_, i) => ({
      id: `chat-${String(i).padStart(4, '0')}`,
      title: `Chat ${i}`,
    })))
    mocks.tables.set('responses', Array.from({ length: 205 }, (_, i) => ({
      id: `resp-${String(i).padStart(4, '0')}`,
      output: [{ text: `reply ${i}` }],
    })))

    await createExport('exp-1')

    expect(mocks.put).not.toHaveBeenCalled()
    expect(mocks.putStream).toHaveBeenCalledTimes(1)
    expect(mocks.uploadedMeta).toEqual({
      contentType: 'application/json',
      contentLength: Buffer.byteLength(mocks.uploadedContent, 'utf8'),
      contentDisposition: 'attachment',
    })
    const parsed = JSON.parse(mocks.uploadedContent) as { version: number; chats: unknown[]; responses: unknown[] }
    expect(parsed.version).toBe(1)
    expect(parsed.chats).toHaveLength(505)
    expect(parsed.responses).toHaveLength(205)
    // Chats fetched in 2 keyset batches (500 + 5), responses fetched in 2 keyset batches (200 + 5).
    expect(mocks.queryLog.filter((q) => q.table === 'chats')).toHaveLength(2)
    expect(mocks.queryLog.filter((q) => q.table === 'responses')).toHaveLength(2)
    expect(mocks.updates.at(-1)).toMatchObject({ status: 'completed', objectKey: 'exports/u-1/exp-1' })
  })

  it('streams users and usage CSV exports via putStream with proper quoting and empty-table handling', async () => {
    mocks.job = { id: 'exp-2', userId: 'u-1', type: 'users', status: 'queued' }
    mocks.tables.set('users', [
      { id: 'u-01', email: 'a@test', name: 'Ada, "Lovelace"', role: 'user', balanceMicros: 10, blocked: false, createdAt: '2026-01-01' },
      { id: 'u-02', email: 'b@test', name: 'Grace', role: 'admin', balanceMicros: 20, blocked: false, createdAt: '2026-01-02' },
    ])

    await createExport('exp-2')
    expect(mocks.uploadedMeta).toMatchObject({ contentType: 'text/csv' })
    expect(mocks.uploadedContent).toBe(
      'id,email,name,role,balanceMicros,blocked,createdAt\n'
      + 'u-01,a@test,"Ada, ""Lovelace""",user,10,false,2026-01-01\n'
      + 'u-02,b@test,Grace,admin,20,false,2026-01-02\n',
    )

    // Empty usage export produces a 0-byte CSV stream cleanly.
    mocks.job = { id: 'exp-3', userId: 'u-1', type: 'usage', status: 'queued' }
    mocks.uploadedContent = 'stale'
    await createExport('exp-3')
    expect(mocks.uploadedContent).toBe('')
    expect(mocks.uploadedMeta).toMatchObject({ contentType: 'text/csv', contentLength: 0 })
  })
})
