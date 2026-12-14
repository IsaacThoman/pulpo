import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Workbook } from '@pulpo/office/spreadsheet'
import { readXlsx } from '@pulpo/office/spreadsheet/xlsx'
import { db, queryClient } from '../../../database/client.js'
import { fileDocAssets, fileDocs, fileNodes, users } from '../../../database/schema.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
vi.mock('../../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../../doc-events.js', () => ({ publishDocsClosed: vi.fn(), publishDocUpdate: vi.fn() }))
vi.mock('../../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: vi.fn() } }))
vi.mock('../../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('../../agent/test-blob-store.js')
  return { getBlobStore: () => memoryBlobStore(objects) }
})

const { loadYDoc } = await import('../../doc-store.js')
const { importOfficeFile, previewOfficeImport } = await import('../import.js')
const { exportFile } = await import('../export.js')
const { clearSpreadsheetValuesCache } = await import('./spreadsheet.js')

const enabled = process.env.PULPO_FILES_TESTS === 'true'
const FIXTURES = join(import.meta.dirname, '../../../../../../packages/office/src/spreadsheet/xlsx/fixtures')
let userId: string

async function uploadedFile(name: string, bytes: Buffer) {
  const id = randomUUID()
  const objectKey = `users/${userId}/files/${id}`
  objects.set(objectKey, bytes)
  await db.insert(fileNodes).values({ id, ownerUserId: userId, kind: 'blob', name, sizeBytes: bytes.byteLength, objectKey, mimeType: 'application/octet-stream' })
  return id
}

function exportedBytes(file: Awaited<ReturnType<typeof exportFile>>): Uint8Array {
  if (!('bytes' in file.body)) throw new Error('expected bytes')
  return file.body.bytes
}

describe.skipIf(!enabled)('live spreadsheets: xlsx and CSV files', () => {
  beforeEach(async () => {
    if (!process.env.DATABASE_URL?.endsWith('/pulpo_files_test')) throw new Error('Use the disposable pulpo_files_test database')
    userId = randomUUID()
    await db.insert(users).values({
      id: userId, name: 'Sheets files test', email: `${userId}@example.test`, username: `x${userId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 50_000_000,
    })
    clearSpreadsheetValuesCache()
  })
  afterAll(async () => { await queryClient.end() })

  it('imports an uploaded workbook in place, stores its pictures and charts, and exports it again', async () => {
    const id = await uploadedFile('Features.xlsm', readFileSync(join(FIXTURES, 'features.xlsx')))
    const preview = await previewOfficeImport(userId, id)
    expect(preview).toMatchObject({ kind: 'spreadsheet', targetName: 'Features.xlsx', summary: '3 sheets, 93 cells, 12 formulas, 7 charts, 2 images, 2 comments' })
    expect(preview.warnings.map((warning) => warning.code)).toEqual(['renamed', 'macros_removed'])

    const result = await importOfficeFile(userId, id, {})
    expect(result.node).toMatchObject({ kind: 'doc', docKind: 'spreadsheet', name: 'Features.xlsx' })
    const assets = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))
    expect(assets).toHaveLength(9)
    expect(assets.filter((asset) => asset.mimeType === 'image/png').map((asset) => [asset.width, asset.height]).sort()).toEqual([[120, 60], [40, 40]])
    const [row] = await db.select().from(fileDocs).where(eq(fileDocs.nodeId, id))
    expect(row!.markdown).toContain('Sales!G2 = =SUM(B2:E2)')
    expect(new Workbook(await loadYDoc(id)).sheets().map((sheet) => sheet.name)).toEqual(['Sales', 'Charts', 'Protected'])

    const xlsx = await exportFile(userId, id, { format: 'native' })
    expect(xlsx).toMatchObject({ name: 'Features.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    const back = readXlsx(exportedBytes(xlsx))
    expect(back.stats).toMatchObject({ sheets: 3, formulas: 12, charts: 7, images: 2 })

    const csv = await exportFile(userId, id, { format: 'csv', sheet: 'Sales' })
    const text = new TextDecoder().decode(exportedBytes(csv))
    expect(text.split('\r\n')[0]).toBe('Month,North,South,East,West,,Total,,,,,Website,Jump,Rich bold red and italic')
    expect(text.split('\r\n')[1]).toMatch(/^Jan 2026,\d+,\d+,\d+,\d+,,\d+,/)
    await expect(exportFile(userId, id, { format: 'csv', sheet: 'Nope' })).rejects.toMatchObject({ statusCode: 404, code: 'sheet_not_found' })
  }, 120_000)

  it('imports CSV uploads as one sheet', async () => {
    const id = await uploadedFile('Budget.csv', Buffer.from('Item;Cost\nRent;1200\nFood;300,50\n'))
    const result = await importOfficeFile(userId, id, {})
    expect(result.node).toMatchObject({ kind: 'doc', docKind: 'spreadsheet', name: 'Budget.xlsx' })
    const sheet = new Workbook(await loadYDoc(id)).sheets()[0]!
    expect([sheet.name, sheet.getCell(1, 1)?.v]).toEqual(['Budget', 1200])
  }, 60_000)

  it('refuses an encrypted workbook and leaves the upload as it was', async () => {
    const cfb = Buffer.alloc(2048)
    cfb.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    const id = await uploadedFile('Locked.xlsx', cfb)
    await expect(importOfficeFile(userId, id, {})).rejects.toMatchObject({ statusCode: 422, code: 'office_file_encrypted' })
    const [node] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
    expect(node!.kind).toBe('blob')
  })
})
