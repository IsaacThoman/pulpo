import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { db, queryClient } from '../../database/client.js'
import { fileDocAssets, fileDocs, fileNodes, fileRenditions, fileVersions, users } from '../../database/schema.js'
import { AppError } from '../../lib/errors.js'
import { importFormatForName } from '@pulpo/contracts'
import { readZip, writeZip } from '@pulpo/office/ooxml'
import type { DocImportResult, DocKindAdapter } from '../doc-kinds.js'

const objects = vi.hoisted(() => new Map<string, Buffer>())
const converter = vi.hoisted(() => ({
  available: false,
  convert: vi.fn(async (input: { bytes: Uint8Array; from: string; to: string }) => Buffer.from(`${input.to} of ${input.from}`)),
}))
const renderJobs = vi.hoisted(() => vi.fn())
vi.mock('../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../doc-events.js', () => ({ publishDocsClosed: vi.fn(), publishDocUpdate: vi.fn() }))
vi.mock('../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: renderJobs } }))
vi.mock('../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('../agent/test-blob-store.js')
  return { getBlobStore: () => memoryBlobStore(objects) }
})
vi.mock('./converter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./converter.js')>()
  return {
    ...actual,
    officeConversionAvailable: () => converter.available,
    convertOfficeFile: converter.convert,
    requestOfficeConversion: async (input: { bytes: Uint8Array; from: string; to: string }) => ({ bytes: await converter.convert(input), truncated: false }),
  }
})

const { createDoc, loadYDoc } = await import('../doc-store.js')
const { DOC_KIND_ADAPTERS, docAdapter } = await import('../doc-kinds.js')
const { confirmDocAsset, docAssetForOwner, sha256Hex } = await import('../doc-assets.js')
const { importOfficeFile, previewOfficeImport } = await import('./import.js')
const { exportFile } = await import('./export.js')
const { cleanupRenditions, processRendition, readyRendition, renditionStatus } = await import('./renditions.js')
const { getOriginalVersion, originalContent, restoreOriginalVersion } = await import('./originals.js')
const { deleteUnusedVersions } = await import('../agent/versions.js')
const { storageUsedBytes } = await import('../../attachments/storage-quota.js')

const enabled = process.env.PULPO_FILES_TESTS === 'true'
/** The real DOCX codec hooks; tests swap in stand-ins and put these back after each test. */
const documentCodec = {
  importFile: DOC_KIND_ADAPTERS.document.importFile,
  exportFile: DOC_KIND_ADAPTERS.document.exportFile,
  referencedAssets: DOC_KIND_ADAPTERS.document.referencedAssets,
}
function withoutDocumentCodec() {
  delete DOC_KIND_ADAPTERS.document.importFile
  delete DOC_KIND_ADAPTERS.document.exportFile
}
const fixture = (name: string) => readFileSync(new URL(`../../../../../packages/office/test-fixtures/docx/${name}`, import.meta.url))
let userId: string

const IMAGE = Buffer.from('image bytes of an imported picture')
const checksumOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('base64url')

async function uploadedFile(name: string, content: string | Buffer) {
  const id = randomUUID()
  const bytes = Buffer.from(content)
  const objectKey = `users/${userId}/files/${id}`
  objects.set(objectKey, bytes)
  await db.insert(fileNodes).values({
    id, ownerUserId: userId, kind: 'blob', name, sizeBytes: bytes.byteLength, objectKey, mimeType: 'application/octet-stream', checksum: checksumOf(bytes),
  })
  return id
}

async function node(id: string) {
  const [row] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
  return row!
}

/** A codec stand-in: one paragraph holding the uploaded bytes as text, and one image asset. */
function fakeDocumentImport(options: { root?: string } = {}): NonNullable<DocKindAdapter['importFile']> {
  return async (bytes, context): Promise<DocImportResult> => {
    const doc = new Y.Doc()
    const paragraph = new Y.XmlElement('paragraph')
    paragraph.insert(0, [new Y.XmlText(Buffer.from(bytes).toString())])
    doc.getXmlFragment(options.root ?? 'body').insert(0, [paragraph])
    const image = new Y.XmlElement('image')
    image.setAttribute('src', sha256Hex(IMAGE))
    doc.getXmlFragment(options.root ?? 'body').insert(1, [image])
    return {
      update: Y.encodeStateAsUpdate(doc),
      warnings: [{ code: 'fonts', message: `Fonts in ${context.name} were substituted` }, { code: 'renamed', message: 'duplicate' }],
      unsupported: [{ code: 'smartart', message: 'SmartArt is shown as a picture' }],
      summary: '1 paragraph, 1 image',
      assets: [{ sha256: sha256Hex(IMAGE), mimeType: 'image/png', bytes: IMAGE, width: 10, height: 20 }],
    }
  }
}

describe.skipIf(!enabled)('Office import, export, renditions, and originals', () => {
  beforeEach(async () => {
    if (!process.env.DATABASE_URL?.endsWith('/pulpo_files_test')) throw new Error('Use the disposable pulpo_files_test database')
    userId = randomUUID()
    await db.insert(users).values({
      id: userId, name: 'Office import test', email: `${userId}@example.test`, username: `i${userId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 10_000_000,
    })
    converter.available = false
    converter.convert.mockClear()
    renderJobs.mockClear()
  })
  afterEach(() => {
    Object.assign(DOC_KIND_ADAPTERS.document, documentCodec)
  })
  afterAll(async () => { await queryClient.end() })

  describe('import', () => {
    it('fails clearly while a kind has no codec or a format needs the missing converter', async () => {
      withoutDocumentCodec()
      const report = await uploadedFile('Report.docx', 'hello')
      await expect(previewOfficeImport(userId, report)).rejects.toMatchObject({ statusCode: 501, code: 'office_codec_unavailable' })
      await expect(importOfficeFile(userId, report, {})).rejects.toMatchObject({ statusCode: 501, code: 'office_codec_unavailable' })
      const legacy = await uploadedFile('Old.doc', 'legacy')
      await expect(importOfficeFile(userId, legacy, {})).rejects.toMatchObject({ statusCode: 503, code: 'office_converter_unavailable' })
      await expect(importOfficeFile(userId, await uploadedFile('notes.txt', 'x'), {})).rejects.toMatchObject({ code: 'file_not_importable' })
      expect((await node(report)).kind).toBe('blob')
    })

    it('previews an import without changing anything', async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      const id = await uploadedFile('Plan.docm', 'hello')
      expect(await previewOfficeImport(userId, id)).toEqual({
        kind: 'document',
        targetName: 'Plan.docx',
        needsConverter: false,
        warnings: [
          { code: 'renamed', message: 'The file will be renamed to "Plan.docx"' },
          { code: 'macros_removed', message: 'Macros in this file will be removed' },
          { code: 'fonts', message: 'Fonts in Plan.docm were substituted' },
        ],
        unsupported: [{ code: 'smartart', message: 'SmartArt is shown as a picture' }],
        summary: '1 paragraph, 1 image',
      })
      expect(await node(id)).toMatchObject({ kind: 'blob', name: 'Plan.docm' })
      expect(await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))).toEqual([])
    })

    it('turns an upload into a live document in place, keeping the upload as its original', async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      await uploadedFile('Plan.docx', 'taken')
      const id = await uploadedFile('Plan.docm', 'hello')
      const before = await node(id)
      const result = await importOfficeFile(userId, id, { expectedChecksum: before.checksum! })
      expect(result.node).toMatchObject({ id, kind: 'doc', docKind: 'document', name: 'Plan (2).docx', mimeType: docAdapter('document').mimeType })
      expect(result.warnings.map((warning) => warning.code)).toEqual(['renamed', 'macros_removed', 'fonts'])
      const after = await node(id)
      expect(after).toMatchObject({ objectKey: null, checksum: null, revision: before.revision + 1 })
      const [doc] = await db.select().from(fileDocs).where(eq(fileDocs.nodeId, id))
      expect(doc).toMatchObject({ markdown: 'hello', schemaVersion: docAdapter('document').schemaVersion })
      expect((await loadYDoc(id)).getXmlFragment('body').length).toBe(2)
      const [asset] = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))
      expect(asset).toMatchObject({ sha256: sha256Hex(IMAGE), status: 'ready', width: 10, height: 20, sizeBytes: IMAGE.byteLength })
      expect(objects.get(asset!.objectKey)).toEqual(IMAGE)
      const [original] = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, id))
      expect(original).toMatchObject({ objectKey: before.objectKey, reason: 'original', name: 'Plan.docm', sizeBytes: before.sizeBytes })
      expect(objects.get(before.objectKey!)?.toString()).toBe('hello')
      // A retried Edit finds the document already live.
      expect(await importOfficeFile(userId, id, { expectedChecksum: before.checksum! })).toMatchObject({ node: { id, kind: 'doc' }, warnings: [] })
      expect(await db.select().from(fileVersions).where(eq(fileVersions.nodeId, id))).toHaveLength(1)
    })

    it('refuses an upload that changed since its preview', async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      const id = await uploadedFile('Plan.docx', 'hello')
      await expect(importOfficeFile(userId, id, { expectedChecksum: checksumOf(Buffer.from('older')) })).rejects.toMatchObject({ statusCode: 409, code: 'file_changed' })
      expect((await node(id)).kind).toBe('blob')
    })

    it('refuses a codec result that writes another kind’s roots and keeps none of its assets', async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport({ root: 'default' })
      const id = await uploadedFile('Plan.docx', 'hello')
      const keys = new Set(objects.keys())
      await expect(importOfficeFile(userId, id, {})).rejects.toMatchObject({ code: 'invalid_update' })
      expect(new Set(objects.keys())).toEqual(keys)
      expect((await node(id)).kind).toBe('blob')
    })

    it('deletes the stored assets when the swap fails', async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      const id = await uploadedFile('Plan.docx', 'hello')
      await db.update(users).set({ storageLimitBytes: 1 }).where(eq(users.id, userId))
      const keys = new Set(objects.keys())
      await expect(importOfficeFile(userId, id, {})).rejects.toBeInstanceOf(AppError)
      expect(new Set(objects.keys())).toEqual(keys)
      expect(await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))).toEqual([])
    })

    it('converts legacy formats first when the conversion service is configured', async () => {
      converter.available = true
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      const id = await uploadedFile('Old.doc', 'legacy')
      const result = await importOfficeFile(userId, id, {})
      expect(converter.convert).toHaveBeenCalledWith(expect.objectContaining({ from: '.doc', to: 'docx' }))
      expect(result.node.name).toBe('Old.docx')
      expect(result.warnings.map((warning) => warning.code)).toEqual(['renamed', 'converted', 'fonts'])
      expect((await db.select().from(fileDocs).where(eq(fileDocs.nodeId, id)))[0]!.markdown).toBe('docx of .doc')
    })
  })

  describe('ownership', () => {
    it("answers every Office route for another account's items as missing", async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      DOC_KIND_ADAPTERS.document.exportFile = async () => ({ bytes: Buffer.from('docx'), mimeType: 'application/octet-stream', extension: '.docx' })
      converter.available = true
      const otherId = randomUUID()
      await db.insert(users).values({
        id: otherId, name: 'Someone else', email: `${otherId}@example.test`, username: `o${otherId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 10_000_000,
      })
      const upload = await uploadedFile('Plan.docx', 'hello')
      const imported = await uploadedFile('Imported.docx', 'imported')
      await importOfficeFile(userId, imported, {})
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      const sha256 = sha256Hex(IMAGE)
      const missing = { statusCode: 404 }

      await expect(previewOfficeImport(otherId, upload)).rejects.toMatchObject(missing)
      await expect(importOfficeFile(otherId, upload, {})).rejects.toMatchObject(missing)
      await expect(exportFile(otherId, doc.id, { format: 'native' })).rejects.toMatchObject(missing)
      await expect(exportFile(otherId, upload, { format: 'pdf' })).rejects.toMatchObject(missing)
      await expect(renditionStatus(otherId, upload, 'pdf')).rejects.toMatchObject(missing)
      await expect(readyRendition(otherId, upload, 'pdf')).rejects.toMatchObject(missing)
      await expect(getOriginalVersion(otherId, imported)).rejects.toMatchObject(missing)
      await expect(originalContent(otherId, imported)).rejects.toMatchObject(missing)
      await expect(restoreOriginalVersion(otherId, imported)).rejects.toMatchObject(missing)
      await expect(docAssetForOwner(otherId, imported, sha256)).rejects.toMatchObject(missing)
      await expect(confirmDocAsset(otherId, imported, sha256)).rejects.toMatchObject(missing)
      // Nothing was queued, changed, or created for the other account.
      expect(renderJobs).not.toHaveBeenCalled()
      expect(await node(upload)).toMatchObject({ kind: 'blob', ownerUserId: userId })
      expect(await db.select().from(fileNodes).where(eq(fileNodes.ownerUserId, otherId))).toEqual([])
      // The owner still reaches them.
      expect((await docAssetForOwner(userId, imported, sha256)).sha256).toBe(sha256)
    })
  })

  describe('originals', () => {
    it('returns empty metadata for a new document without making the original downloadable', async () => {
      const { id } = await createDoc(userId, { parentId: null, docKind: 'document' })
      await expect(getOriginalVersion(userId, id)).resolves.toBeNull()
      await expect(originalContent(userId, id)).rejects.toMatchObject({ statusCode: 404 })
      await expect(restoreOriginalVersion(userId, id)).rejects.toMatchObject({ statusCode: 404 })
    })

    it('serves, restores, and eventually drops the upload a document came from', async () => {
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      const id = await uploadedFile('Plan.docm', 'hello')
      const objectKey = (await node(id)).objectKey!
      await importOfficeFile(userId, id, {})
      const original = await getOriginalVersion(userId, id)
      expect(original).toMatchObject({ name: 'Plan.docm', mimeType: 'application/octet-stream', sizeBytes: 5 })
      if (!original) throw new Error('Missing original')
      expect(Date.parse(original.expiresAt) - Date.parse(original.createdAt)).toBe(30 * 86_400_000)
      expect(await originalContent(userId, id)).toMatchObject({ objectKey })
      await expect(getOriginalVersion(randomUUID(), id)).rejects.toMatchObject({ statusCode: 404 })

      const usedBefore = await storageUsedBytes(db, userId)
      const restored = await restoreOriginalVersion(userId, id)
      expect(restored).toMatchObject({ kind: 'blob', name: 'Plan.docm', sizeBytes: 5, status: 'ready' })
      expect(objects.get((await node(restored.id)).objectKey!)?.toString()).toBe('hello')
      expect(await storageUsedBytes(db, userId)).toBe(usedBefore + 5)

      await deleteUnusedVersions()
      expect(await db.select().from(fileVersions).where(eq(fileVersions.nodeId, id))).toHaveLength(1)
      await db.update(fileVersions).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(fileVersions.nodeId, id))
      await deleteUnusedVersions()
      expect(await db.select().from(fileVersions).where(eq(fileVersions.nodeId, id))).toEqual([])
      expect(objects.has(objectKey)).toBe(false)
      await expect(getOriginalVersion(userId, id)).resolves.toBeNull()
      await expect(originalContent(userId, id)).rejects.toMatchObject({ statusCode: 404 })
      await expect(restoreOriginalVersion(userId, id)).rejects.toMatchObject({ statusCode: 404 })
    })
  })

  describe('export', () => {
    it('downloads Markdown and Office documents as their derived text', async () => {
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md', markdown: '# Notes' })
      const native = await exportFile(userId, notes.id, { format: 'native' })
      expect(native).toMatchObject({ name: 'Notes.md', mimeType: expect.stringMatching(/; charset=utf-8$/) })
      expect(Buffer.from((native.body as { bytes: Uint8Array }).bytes).toString()).toBe('# Notes')
      const sheet = await createDoc(userId, { parentId: null, name: 'Budget.xlsx', docKind: 'spreadsheet' })
      await expect(exportFile(userId, sheet.id, { format: 'txt' })).rejects.toMatchObject({ code: 'file_export_format' })
      const doc = await createDoc(userId, { parentId: null, name: 'Memo.docx', docKind: 'document' })
      const text = await exportFile(userId, doc.id, { format: 'txt' })
      expect(text).toMatchObject({ name: 'Memo.txt', mimeType: 'text/plain; charset=utf-8' })
    })

    it('fails clearly without a codec or converter, and refuses formats a kind does not offer', async () => {
      withoutDocumentCodec()
      const doc = await createDoc(userId, { parentId: null, name: 'Memo.docx', docKind: 'document' })
      await expect(exportFile(userId, doc.id, { format: 'native' })).rejects.toMatchObject({ statusCode: 501, code: 'office_codec_unavailable' })
      await expect(exportFile(userId, doc.id, { format: 'pdf' })).rejects.toMatchObject({ statusCode: 501, code: 'office_codec_unavailable' })
      await expect(exportFile(userId, doc.id, { format: 'xlsx' })).rejects.toMatchObject({ statusCode: 400, code: 'file_export_format' })
      const notes = await createDoc(userId, { parentId: null, name: 'Notes.md' })
      await expect(exportFile(userId, notes.id, { format: 'pdf' })).rejects.toMatchObject({ statusCode: 400, code: 'file_export_format' })
      DOC_KIND_ADAPTERS.document.exportFile = async () => ({ bytes: Buffer.from('docx bytes'), mimeType: 'application/x-test', extension: '.docx' })
      await expect(exportFile(userId, doc.id, { format: 'pdf' })).rejects.toMatchObject({ statusCode: 503, code: 'office_converter_unavailable' })
      const exported = await exportFile(userId, doc.id, { format: 'native' })
      expect(exported).toMatchObject({ name: 'Memo.docx', mimeType: 'application/x-test' })
      converter.available = true
      const pdf = await exportFile(userId, doc.id, { format: 'pdf' })
      expect(pdf).toMatchObject({ name: 'Memo.pdf', mimeType: 'application/pdf' })
      expect(converter.convert).toHaveBeenCalledWith(expect.objectContaining({ from: '.docx', to: 'pdf' }))
    })
  })

  describe('the DOCX codec', () => {
    it('previews a real file with its fidelity report', async () => {
      const id = await uploadedFile('Shapes.docx', fixture('poi-shapes-with-text.docx'))
      const preview = await previewOfficeImport(userId, id)
      expect(preview).toMatchObject({ kind: 'document', targetName: 'Shapes.docx', needsConverter: false, summary: expect.stringMatching(/paragraph|page/) })
      expect(preview.unsupported).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'shown_as_image', message: expect.stringMatching(/^Kept but can't be edited: /), count: expect.any(Number) }),
      ]))
      expect((await node(id)).kind).toBe('blob')
    })

    it('skips LibreOffice metafile conversion during import-preview (dryRun)', async () => {
      const emf = new Uint8Array(108)
      emf.set([0x01, 0, 0, 0, 108, 0, 0, 0])
      emf.set([0x20, 0x45, 0x4d, 0x46], 40)
      const zip = readZip(fixture('04-images.docx'))
      const emfDocx = writeZip(zip.entries.map((entry) => ({ path: entry.path, data: entry.path.startsWith('word/media/') ? emf : zip.read(entry.path)! })))
      const id = await uploadedFile('Metafiles.docx', Buffer.from(emfDocx))
      converter.available = true
      converter.convert.mockClear()
      const preview = await previewOfficeImport(userId, id)
      expect(preview.kind).toBe('document')
      expect(converter.convert).not.toHaveBeenCalled()
    })

    it('imports pictures as assets and exports the document in every format', async () => {
      const id = await uploadedFile('Images.docx', fixture('04-images.docx'))
      const result = await importOfficeFile(userId, id, {})
      expect(result.node).toMatchObject({ kind: 'doc', docKind: 'document', name: 'Images.docx' })
      const assets = await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))
      expect(assets.length).toBeGreaterThan(0)
      for (const asset of assets) expect(asset).toMatchObject({ status: 'ready', mimeType: 'image/png' })
      const [doc] = await db.select().from(fileDocs).where(eq(fileDocs.nodeId, id))
      expect(doc!.markdown).toMatch(/^# /)

      const native = await exportFile(userId, id, { format: 'native' })
      expect(native).toMatchObject({ name: 'Images.docx', mimeType: docAdapter('document').mimeType })
      const bytes = (native.body as { bytes: Uint8Array }).bytes
      const media = readZip(bytes).entries.filter((entry) => entry.path.startsWith('word/media/'))
      expect(media).toHaveLength(new Set(assets.map((asset) => asset.sha256)).size)
      const again = await DOC_KIND_ADAPTERS.document.importFile!(bytes, { name: 'Images.docx', format: importFormatForName('Images.docx')!, converted: false })
      expect(again.assets.map((asset) => asset.sha256).sort()).toEqual(assets.map((asset) => asset.sha256).sort())

      const html = await exportFile(userId, id, { format: 'html' })
      expect(html).toMatchObject({ name: 'Images.html', mimeType: 'text/html; charset=utf-8' })
      expect(Buffer.from((html.body as { bytes: Uint8Array }).bytes).toString()).toContain('data:image/png;base64,')
      const markdown = await exportFile(userId, id, { format: 'md' })
      expect(markdown).toMatchObject({ name: 'Images.md', mimeType: 'text/markdown; charset=utf-8' })
      expect(Buffer.from((markdown.body as { bytes: Uint8Array }).bytes).toString()).toMatch(/^# /)
      const text = await exportFile(userId, id, { format: 'txt' })
      expect(Buffer.from((text.body as { bytes: Uint8Array }).bytes).toString()).not.toMatch(/^# /)
    })

    it('refuses damaged files with the office error codes', async () => {
      const id = await uploadedFile('Broken.docx', 'PK not really a zip')
      await expect(previewOfficeImport(userId, id)).rejects.toMatchObject({ statusCode: 415, code: 'office_file_unreadable' })
      await expect(importOfficeFile(userId, id, {})).rejects.toMatchObject({ statusCode: 415, code: 'office_file_unreadable' })
      expect((await node(id)).kind).toBe('blob')
    })
  })

  describe('renditions', () => {
    it('reports renditions unavailable without the conversion service or for unsupported items', async () => {
      const id = await uploadedFile('Old.doc', 'legacy')
      expect(await renditionStatus(userId, id, 'pdf')).toMatchObject({ status: 'unavailable' })
      converter.available = true
      expect(await renditionStatus(userId, await uploadedFile('notes.txt', 'x'), 'pdf')).toMatchObject({ status: 'unavailable' })
      expect(await renditionStatus(userId, id, 'xlsx')).toMatchObject({ status: 'unavailable' })
      expect(await renditionStatus(userId, await uploadedFile('New.docx', 'x'), 'docx')).toMatchObject({ status: 'unavailable' })
      // Live documents have previews only when their kind has an exporter.
      withoutDocumentCodec()
      const doc = await createDoc(userId, { parentId: null, docKind: 'document' })
      expect(await renditionStatus(userId, doc.id, 'pdf')).toMatchObject({ status: 'unavailable' })
      expect(renderJobs).not.toHaveBeenCalled()
    })

    it('queues, makes, serves, and drops a rendition of an upload', async () => {
      converter.available = true
      const id = await uploadedFile('Old.doc', 'legacy')
      expect(await renditionStatus(userId, id, 'pdf')).toEqual({ status: 'pending' })
      const [row] = await db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, id))
      expect(renderJobs).toHaveBeenCalledWith('render', { renditionId: row!.id }, { jobId: `render-${row!.id}` })
      await processRendition(row!.id, { finalAttempt: false })
      expect(converter.convert).toHaveBeenCalledWith(expect.objectContaining({ from: 'doc', to: 'pdf' }))
      expect(await renditionStatus(userId, id, 'pdf')).toEqual({ status: 'ready', url: `/api/files/${id}/rendition/pdf/content` })
      const ready = await readyRendition(userId, id, 'pdf')
      expect(objects.get(ready.row.objectKey)?.toString()).toBe('pdf of doc')
      expect(await exportFile(userId, id, { format: 'pdf' })).toMatchObject({ name: 'Old.pdf', body: { objectKey: ready.row.objectKey } })

      // New bytes: the old rendition is of a file that no longer exists.
      const bytes = Buffer.from('replaced')
      objects.set((await node(id)).objectKey!, bytes)
      await db.update(fileNodes).set({ checksum: checksumOf(bytes), sizeBytes: bytes.byteLength }).where(eq(fileNodes.id, id))
      await expect(exportFile(userId, id, { format: 'pdf' })).rejects.toMatchObject({ statusCode: 409, code: 'file_rendition_not_ready' })
      expect(await cleanupRenditions(new Date(), { userId })).toBeGreaterThanOrEqual(1)
      expect(objects.has(ready.row.objectKey)).toBe(false)
      expect(await db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, id))).toEqual([])
    })

    it('retries busy converters and records lasting failures', async () => {
      converter.available = true
      const id = await uploadedFile('Old.ppt', 'legacy')
      await renditionStatus(userId, id, 'pptx')
      const [row] = await db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, id))
      converter.convert.mockRejectedValueOnce(new AppError(503, 'office_converter_busy', 'busy'))
      await expect(processRendition(row!.id, { finalAttempt: false })).rejects.toMatchObject({ code: 'office_converter_busy' })
      expect(await renditionStatus(userId, id, 'pptx')).toEqual({ status: 'pending' })
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        converter.convert.mockRejectedValueOnce(new AppError(422, 'office_file_encrypted', 'This file is password-protected'))
        await processRendition(row!.id, { finalAttempt: false })
      } finally { error.mockRestore() }
      expect(await renditionStatus(userId, id, 'pptx')).toEqual({ status: 'failed', error: 'This file is password-protected' })
    })

    it('drops a queued rendition whose upload became a document', async () => {
      converter.available = true
      DOC_KIND_ADAPTERS.document.importFile = fakeDocumentImport()
      const id = await uploadedFile('Plan.docx', 'hello')
      await renditionStatus(userId, id, 'pdf')
      const [row] = await db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, id))
      await importOfficeFile(userId, id, {})
      expect(await db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, id))).toEqual([])
      await processRendition(row!.id, { finalAttempt: true })
      expect(converter.convert).not.toHaveBeenCalledWith(expect.objectContaining({ to: 'pdf' }))
    })
  })
})
