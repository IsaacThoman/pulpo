import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'

const mocks = vi.hoisted(() => ({
  attachmentRows: [] as Array<Record<string, unknown>>,
  cteRows: [] as Array<{ id: string; input: unknown }>,
  execute: vi.fn(),
  selectTables: [] as unknown[],
}))

vi.mock('../database/client.js', () => ({
  db: {
    select: vi.fn(() => ({
      from: (table: unknown) => {
        mocks.selectTables.push(table)
        return {
          where: () => ({
            orderBy: async () => mocks.attachmentRows,
          }),
        }
      },
    })),
    execute: (query: SQL) => {
      mocks.execute(query)
      return Promise.resolve(mocks.cteRows)
    },
  },
}))

import { loadWorkspaceAttachments } from './attachment-manifest.js'

describe('loadWorkspaceAttachments', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.attachmentRows = []
    mocks.cteRows = []
    mocks.selectTables = []
  })

  it('returns [] immediately without querying responses when the chat has no ready attachments', async () => {
    const result = await loadWorkspaceAttachments({
      responseId: '00000000-0000-4000-8000-000000000001',
      chatId: '00000000-0000-4000-8000-000000000002',
      userId: '00000000-0000-4000-8000-000000000003',
    })
    expect(result).toEqual([])
    expect(mocks.selectTables).toHaveLength(1)
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('walks only active non-deleted ancestors via a cycle-guarded CTE projecting id and input', async () => {
    const replyId = '00000000-0000-4000-8000-000000000010'
    const parentId = '00000000-0000-4000-8000-000000000009'
    mocks.attachmentRows = [
      { id: 'att-1', originalName: 'notes.txt', origin: 'user', workspacePath: null, sourceResponseId: null },
      { id: 'att-2', originalName: 'report.txt', origin: 'assistant', workspacePath: '/workspace/report.txt', sourceResponseId: parentId },
    ]
    // Simulate PostgreSQL losslessJson text column returned by db.execute.
    mocks.cteRows = [
      { id: parentId, input: JSON.stringify([{ role: 'user', content: [{ type: 'input_file', attachment_id: 'att-1' }] }]) },
      { id: replyId, input: JSON.stringify([]) },
    ]

    const result = await loadWorkspaceAttachments({
      responseId: replyId,
      chatId: '00000000-0000-4000-8000-000000000002',
      userId: '00000000-0000-4000-8000-000000000003',
    })

    expect(mocks.execute).toHaveBeenCalledTimes(1)
    const rendered = new PgDialect().sqlToQuery(mocks.execute.mock.calls[0]![0] as SQL).sql.toLowerCase()
    expect(rendered).toContain('with recursive lineage')
    expect(rendered).toContain('deleted_at is null')
    expect(rendered).not.toContain('l.path')
    expect(rendered).toContain('select r.id, r.parent_response_id, r.input')
    expect(rendered).not.toContain('r.output')
    expect(result.map((file) => file.id)).toEqual(['att-2', 'att-1'])
  })
})
