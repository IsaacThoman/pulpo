import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { Workbook } from '@pulpo/office/spreadsheet'
import { db, queryClient } from '../../../database/client.js'
import { fileDocs, fileNodes, users } from '../../../database/schema.js'

vi.mock('../../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../../doc-events.js', () => ({ publishDocsClosed: vi.fn(), publishDocUpdate: vi.fn() }))
vi.mock('../../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: vi.fn() } }))

const { appendDocUpdate, compactDoc, createDoc, loadYDoc, readDocMarkdown, readDocText } = await import('../../doc-store.js')
const { clearSpreadsheetValuesCache } = await import('./spreadsheet.js')

const enabled = process.env.PULPO_FILES_TESTS === 'true'
let userId: string

/** Writes to a spreadsheet as an editor replica would, through the document's update log. */
async function editWorkbook(nodeId: string, write: (workbook: Workbook) => void): Promise<void> {
  const replica = await loadYDoc(nodeId)
  const vector = Y.encodeStateVector(replica)
  write(new Workbook(replica))
  await appendDocUpdate({ nodeId, ownerUserId: userId, actorUserId: userId, update: Y.encodeStateAsUpdate(replica, vector), origin: 'client' })
}

async function nodeRow(id: string) {
  const [row] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
  return row!
}

// Formula values load the engine, which takes seconds on a busy machine.
describe.skipIf(!enabled)('live spreadsheets: text projection', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    if (!process.env.DATABASE_URL?.endsWith('/pulpo_files_test')) throw new Error('Use the disposable pulpo_files_test database')
    userId = randomUUID()
    await db.insert(users).values({
      id: userId, name: 'Sheets test', email: `${userId}@example.test`, username: `s${userId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 10_000_000,
    })
    clearSpreadsheetValuesCache()
  })
  afterAll(async () => { await queryClient.end() })

  it('creates a workbook with the full model and projects it', async () => {
    const sheet = await createDoc(userId, { parentId: null, docKind: 'spreadsheet' })
    const workbook = new Workbook(await loadYDoc(sheet.id))
    expect(workbook.sheets().map((each) => [each.name, each.rowCount, each.colCount])).toEqual([['Sheet1', 1000, 26]])
    const [doc] = await db.select({ markdown: fileDocs.markdown }).from(fileDocs).where(eq(fileDocs.nodeId, sheet.id))
    expect(doc!.markdown).toBe('## Sheet1')
  })

  it('reads cells with computed formula values, before and after compaction', async () => {
    const sheet = await createDoc(userId, { parentId: null, name: 'Budget.xlsx', docKind: 'spreadsheet' })
    await editWorkbook(sheet.id, (workbook) => {
      const first = workbook.sheets()[0]!
      first.setValues(0, 0, [['Item', 'Cost'], ['Rent', 1200], ['Food', 450.25], ['Total', { f: 'SUM(B2:B3)' }]])
      first.setStyle(3, 1, { numFmt: '$#,##0.00' })
    })
    const expected = [
      '## Sheet1 (A1:B4)',
      'Sheet1!A1 = Item',
      'Sheet1!B1 = Cost',
      'Sheet1!A2 = Rent',
      'Sheet1!B2 = 1200',
      'Sheet1!A3 = Food',
      'Sheet1!B3 = 450.25',
      'Sheet1!A4 = Total',
      'Sheet1!B4 = =SUM(B2:B3) → 1650.25',
    ].join('\n')
    expect(await readDocText(await nodeRow(sheet.id))).toBe(expected)
    await compactDoc(sheet.id)
    // The stored projection has values (computed above, in this process); reads recompute anyway.
    const [doc] = await db.select({ markdown: fileDocs.markdown, pendingUpdates: fileDocs.pendingUpdates }).from(fileDocs).where(eq(fileDocs.nodeId, sheet.id))
    expect(doc).toEqual({ markdown: expected, pendingUpdates: 0 })
    clearSpreadsheetValuesCache()
    expect((await readDocMarkdown(userId, sheet.id)).markdown).toBe(expected)
  })
})
