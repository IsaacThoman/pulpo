import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDeck } from '@pulpo/office/presentation'
import { parsePptx } from '@pulpo/office/presentation/pptx'
import { db, queryClient } from '../../../database/client.js'
import { fileDocAssets, fileNodes, users } from '../../../database/schema.js'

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

const enabled = process.env.PULPO_FILES_TESTS === 'true'
const FIXTURES = new URL('../../../../../../packages/office/fixtures/pptx/', import.meta.url)
let userId: string

async function uploadedDeck(fixture: string, name = fixture) {
  const id = randomUUID()
  const bytes = readFileSync(new URL(fixture, FIXTURES))
  const objectKey = `users/${userId}/files/${id}`
  objects.set(objectKey, bytes)
  await db.insert(fileNodes).values({
    id, ownerUserId: userId, kind: 'blob', name, sizeBytes: bytes.byteLength, objectKey, mimeType: 'application/octet-stream',
    checksum: createHash('sha256').update(bytes).digest('base64url'),
  })
  return id
}

describe.skipIf(!enabled)('presentation import and export', () => {
  beforeEach(async () => {
    if (!process.env.DATABASE_URL?.endsWith('/pulpo_files_test')) throw new Error('Use the disposable pulpo_files_test database')
    userId = randomUUID()
    await db.insert(users).values({
      id: userId, name: 'Presentation codec test', email: `${userId}@example.test`, username: `p${userId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 50_000_000,
    })
  })
  afterAll(async () => { await queryClient.end() })

  it('previews, imports, and downloads a deck with its pictures', async () => {
    const id = await uploadedDeck('02-shapes-16x9.pptx', 'Shapes.pptm')
    const preview = await previewOfficeImport(userId, id)
    expect(preview).toMatchObject({ kind: 'presentation', targetName: 'Shapes.pptx', summary: '6 slides, 1 table, 4 pictures, 3 charts, speaker notes on 2 slides' })
    expect(preview.warnings.map((issue) => issue.code)).toEqual(expect.arrayContaining(['renamed', 'macros_removed']))

    await importOfficeFile(userId, id, {})
    const [row] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
    expect(row).toMatchObject({ kind: 'doc', docKind: 'presentation', name: 'Shapes.pptx' })
    const assets = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))
    expect(assets.length).toBeGreaterThan(0)
    expect(readDeck(await loadYDoc(id)).slides).toHaveLength(6)

    const native = await exportFile(userId, id, { format: 'native' })
    expect(native).toMatchObject({ name: 'Shapes.pptx' })
    const bytes = (native.body as { bytes: Uint8Array }).bytes
    const again = parsePptx(new Uint8Array(bytes))
    expect(again.deck.slides).toHaveLength(6)
    expect(again.stats.pictures).toBe(4)
    expect(again.issues.filter((issue) => issue.code === 'missing_media')).toEqual([])

    const text = await exportFile(userId, id, { format: 'txt' })
    expect(text).toMatchObject({ name: 'Shapes.txt' })
  })

  it('reports SmartArt in the preview and refuses a damaged file', async () => {
    const smartArt = await previewOfficeImport(userId, await uploadedDeck('poi-SmartArt.pptx'))
    expect(smartArt.unsupported).toContainEqual(expect.objectContaining({ code: 'shown_as_image' }))
    const broken = randomUUID()
    const bytes = Buffer.from('PK\u0003\u0004 not really a zip')
    objects.set(`users/${userId}/files/${broken}`, bytes)
    await db.insert(fileNodes).values({
      id: broken, ownerUserId: userId, kind: 'blob', name: 'Broken.pptx', sizeBytes: bytes.byteLength, objectKey: `users/${userId}/files/${broken}`,
      mimeType: 'application/octet-stream', checksum: createHash('sha256').update(bytes).digest('base64url'),
    })
    await expect(previewOfficeImport(userId, broken)).rejects.toMatchObject({ statusCode: 415, code: 'office_file_unreadable' })
  })
})
