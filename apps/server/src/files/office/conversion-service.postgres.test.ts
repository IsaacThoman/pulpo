import { createHash, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { db, queryClient } from '../../database/client.js'
import { fileDocAssets, fileNodes, fileRenditions, fileVersions, users } from '../../database/schema.js'
import type { DocImportResult, DocKindAdapter } from '../doc-kinds.js'

/**
 * Renditions, imports and PDF exports against a stand-in conversion service over real HTTP:
 * what the server sends it, how its answers (page counts, truncation, failures) are stored, and
 * how renditions follow their item's content. The real LibreOffice service has its own suite
 * (packages/office-converter) and image smoke test.
 */

const TOKEN = 'stub-converter-token-0123456789abcdef'
// Set before any module reads the configuration.
vi.hoisted(() => {
  process.env.OFFICE_CONVERTER_URL = 'http://127.0.0.1:49547'
  process.env.OFFICE_CONVERTER_TOKEN = 'stub-converter-token-0123456789abcdef'
  process.env.OFFICE_CONVERTER_TIMEOUT_SECONDS = '5'
})
const objects = vi.hoisted(() => new Map<string, Buffer>())
const renderJobs = vi.hoisted(() => vi.fn())
const renderJobLookup = vi.hoisted(() => vi.fn<(_jobId: string) => Promise<{ getState: () => Promise<string>; remove: () => Promise<void> } | null>>().mockResolvedValue(null))
vi.mock('../../responses/events.js', () => ({ publishStateChange: vi.fn() }))
vi.mock('../doc-events.js', () => ({ publishDocsClosed: vi.fn(), publishDocUpdate: vi.fn() }))
vi.mock('../../jobs.js', () => ({ fileDocQueue: { add: vi.fn() }, officeRenderQueue: { add: renderJobs, getJob: renderJobLookup } }))
vi.mock('../../storage/index.js', async () => {
  const { memoryBlobStore } = await import('../agent/test-blob-store.js')
  return { getBlobStore: () => memoryBlobStore(objects) }
})

const { appendDocUpdate, compactDoc, createDoc } = await import('../doc-store.js')
const { DOC_KIND_ADAPTERS } = await import('../doc-kinds.js')
const { importOfficeFile, previewOfficeImport } = await import('./import.js')
const { exportFile, SHEET_PDF_EXPORT_MAX_PAGES } = await import('./export.js')
const { cleanupRenditions, processRendition, readyRendition, renditionStatus, SHEET_PREVIEW_MAX_PAGES } = await import('./renditions.js')
const { officeConversionEnabled, resetOfficeConverterHealth } = await import('./converter.js')

const enabled = process.env.PULPO_FILES_TESTS === 'true'

interface ConverterRequest {
  path: string
  query: Record<string, string>
  authorization?: string
  body: Buffer
}

/** What the stand-in answers: converted bytes with optional PDF headers, or a service error. */
type Answer = { status?: number; body?: Buffer | string; headers?: Record<string, string>; error?: string }

const service = {
  requests: [] as ConverterRequest[],
  answer: (request: ConverterRequest): Answer => ({ body: `${request.query.to} of ${request.query.from}: ${request.body.toString()}` }),
}
let server: Server

const bodyOf = (request: IncomingMessage) => new Promise<Buffer>((resolve) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks)))
})

let userId: string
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

async function replaceUpload(id: string, content: string) {
  const bytes = Buffer.from(content)
  const [row] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
  objects.set(row!.objectKey!, bytes)
  await db.update(fileNodes).set({ checksum: checksumOf(bytes), sizeBytes: bytes.byteLength }).where(eq(fileNodes.id, id))
}

async function renditionRows(nodeId: string) {
  return db.select().from(fileRenditions).where(eq(fileRenditions.nodeId, nodeId))
}

/** Asks for a rendition and runs its queued job, as the office-render worker would. */
async function render(nodeId: string, format: 'pdf' | 'png' | 'docx' | 'xlsx' | 'pptx', finalAttempt = true) {
  const status = await renditionStatus(userId, nodeId, format)
  if (status.status !== 'pending') return status
  const id = renderJobs.mock.calls.at(-1)![1].renditionId as string
  await processRendition(id, { finalAttempt })
  return renditionStatus(userId, nodeId, format)
}

/** A codec stand-in that keeps the (converted) bytes it was given as one paragraph of text. */
function textImport(kind: 'document' | 'spreadsheet' | 'presentation', seen: Array<{ bytes: string; converted: boolean }>): NonNullable<DocKindAdapter['importFile']> {
  return async (bytes, context): Promise<DocImportResult> => {
    seen.push({ bytes: Buffer.from(bytes).toString(), converted: context.converted })
    const doc = new Y.Doc()
    if (kind === 'document') {
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText(Buffer.from(bytes).toString())])
      doc.getXmlFragment('body').insert(0, [paragraph])
    } else if (kind === 'spreadsheet') {
      doc.getMap('sheets').set('sheet-1', new Y.Map([['name', Buffer.from(bytes).toString()]]))
    } else {
      doc.getMap('slides').set('slide-1', new Y.Map([['order', 0]]))
    }
    return { update: Y.encodeStateAsUpdate(doc), warnings: [], unsupported: [], summary: '', assets: [] }
  }
}

function textOf(update: Uint8Array): string {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, update)
  return doc.getXmlFragment('body').toString()
}

describe.skipIf(!enabled)('Office conversion service integration', () => {
  beforeAll(async () => {
    server = createServer(async (request, response) => {
      const url = new URL(request.url!, 'http://stub')
      if (url.pathname === '/healthz') {
        response.writeHead(200, { 'content-type': 'application/json' })
        return response.end('{"status":"ok"}')
      }
      if (request.headers.authorization !== `Bearer ${TOKEN}`) {
        response.writeHead(401, { 'content-type': 'application/json' })
        return response.end('{"error":{"code":"unauthorized"}}')
      }
      if (url.pathname === '/v1/formats') {
        response.writeHead(200, { 'content-type': 'application/json' })
        return response.end('{"conversions":[]}')
      }
      const recorded: ConverterRequest = { path: url.pathname, query: Object.fromEntries(url.searchParams), authorization: request.headers.authorization, body: await bodyOf(request) }
      service.requests.push(recorded)
      const answer = service.answer(recorded)
      if (answer.error) {
        response.writeHead(answer.status ?? 422, { 'content-type': 'application/json' })
        return response.end(JSON.stringify({ error: { code: answer.error, message: answer.error } }))
      }
      response.writeHead(answer.status ?? 200, { 'content-type': 'application/octet-stream', ...answer.headers })
      response.end(answer.body ?? '')
    })
    await new Promise<void>((resolve) => server.listen(49547, '127.0.0.1', resolve))
    expect((server.address() as AddressInfo).port).toBe(49547)
  })
  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await queryClient.end()
  })
  beforeEach(async () => {
    if (!process.env.DATABASE_URL?.endsWith('/pulpo_files_test')) throw new Error('Use the disposable pulpo_files_test database')
    userId = randomUUID()
    await db.insert(users).values({
      id: userId, name: 'Office conversion test', email: `${userId}@example.test`, username: `c${userId.replaceAll('-', '')}`, role: 'user', storageLimitBytes: 10_000_000,
    })
    service.requests = []
    service.answer = (request) => ({ body: `${request.query.to} of ${request.query.from}: ${request.body.toString()}` })
    renderJobs.mockClear()
    renderJobLookup.mockReset().mockResolvedValue(null)
    resetOfficeConverterHealth()
  })
  afterEach(() => {
    for (const kind of ['document', 'spreadsheet', 'presentation'] as const) {
      delete DOC_KIND_ADAPTERS[kind].importFile
      delete DOC_KIND_ADAPTERS[kind].exportFile
    }
  })

  it('offers conversion while the service is healthy and accepts our token', async () => {
    expect(await officeConversionEnabled()).toBe(true)
  })

  describe('import of legacy and OpenDocument files', () => {
    it.each([
      ['Old.doc', 'document', 'docx', 'Old.docx'],
      ['Notes.odt', 'document', 'docx', 'Notes.docx'],
      ['Budget.xls', 'spreadsheet', 'xlsx', 'Budget.xlsx'],
      ['Deck.ppt', 'presentation', 'pptx', 'Deck.pptx'],
      ['Deck.odp', 'presentation', 'pptx', 'Deck.pptx'],
    ] as const)('converts %s to the %s codec’s format first, then imports it in place', async (name, kind, to, target) => {
      const seen: Array<{ bytes: string; converted: boolean }> = []
      DOC_KIND_ADAPTERS[kind].importFile = textImport(kind, seen)
      const id = await uploadedFile(name, 'legacy bytes')
      const preview = await previewOfficeImport(userId, id)
      expect(preview).toMatchObject({ kind, targetName: target, needsConverter: true })
      const result = await importOfficeFile(userId, id, {})
      expect(result.node).toMatchObject({ id, kind: 'doc', docKind: kind, name: target })
      const from = name.split('.').pop()
      expect(service.requests.map((request) => request.query)).toEqual([{ from, to }, { from, to }])
      expect(service.requests.every((request) => request.authorization === `Bearer ${TOKEN}` && request.body.toString() === 'legacy bytes')).toBe(true)
      expect(seen.at(-1)).toEqual({ bytes: `${to} of ${from}: legacy bytes`, converted: true })
      // The upload is kept as the original version.
      const [original] = await db.select().from(fileVersions).where(eq(fileVersions.nodeId, id))
      expect(original).toMatchObject({ reason: 'original', name })
    })

    it('imports modern formats without the converter', async () => {
      const seen: Array<{ bytes: string; converted: boolean }> = []
      DOC_KIND_ADAPTERS.document.importFile = textImport('document', seen)
      const id = await uploadedFile('Plan.docx', 'modern bytes')
      await importOfficeFile(userId, id, {})
      expect(service.requests).toEqual([])
      expect(seen).toEqual([{ bytes: 'modern bytes', converted: false }])
    })

    it.each([
      ['encrypted', 422, 'office_file_encrypted'],
      ['unexpected_content', 415, 'office_file_unreadable'],
      ['conversion_failed', 422, 'office_conversion_failed'],
      ['busy', 503, 'office_converter_busy'],
    ])('leaves the upload untouched when the service answers %s', async (error, statusCode, code) => {
      DOC_KIND_ADAPTERS.document.importFile = textImport('document', [])
      service.answer = () => ({ error, status: error === 'busy' ? 503 : error === 'unexpected_content' ? 415 : 422 })
      const id = await uploadedFile('Locked.doc', 'secret')
      const before = new Set(objects.keys())
      await expect(importOfficeFile(userId, id, {})).rejects.toMatchObject({ statusCode, code })
      const [row] = await db.select().from(fileNodes).where(eq(fileNodes.id, id))
      expect(row).toMatchObject({ kind: 'blob', name: 'Locked.doc' })
      expect(await db.select().from(fileVersions).where(eq(fileVersions.nodeId, id))).toEqual([])
      expect(await db.select().from(fileDocAssets).where(eq(fileDocAssets.nodeId, id))).toEqual([])
      expect(new Set(objects.keys())).toEqual(before)
    })
  })

  describe('renditions of uploads', () => {
    it('makes PDF previews and first-page thumbnails, and serves them until the upload changes', async () => {
      const id = await uploadedFile('Report.doc', 'v1')
      expect(await render(id, 'pdf')).toEqual({ status: 'ready', url: `/api/files/${id}/rendition/pdf/content` })
      expect(await render(id, 'png')).toEqual({ status: 'ready', url: `/api/files/${id}/rendition/png/content` })
      expect(service.requests.map((request) => request.query)).toEqual([{ from: 'doc', to: 'pdf' }, { from: 'doc', to: 'png' }])
      const pdf = await readyRendition(userId, id, 'pdf')
      expect(objects.get(pdf.row.objectKey)?.toString()).toBe('pdf of doc: v1')
      // Asking again uses the stored one.
      expect(await renditionStatus(userId, id, 'pdf')).toMatchObject({ status: 'ready' })
      expect(service.requests).toHaveLength(2)

      await replaceUpload(id, 'v2')
      // Stale renditions are never served and are replaced on the next request.
      await expect(readyRendition(userId, id, 'pdf')).rejects.toMatchObject({ statusCode: 404 })
      expect(await render(id, 'pdf')).toMatchObject({ status: 'ready' })
      const fresh = await readyRendition(userId, id, 'pdf')
      expect(objects.get(fresh.row.objectKey)?.toString()).toBe('pdf of doc: v2')
      // Every rendition of v1, the thumbnail too, went with it.
      expect(objects.has(pdf.row.objectKey)).toBe(false)
      expect((await renditionRows(id)).map((row) => row.format)).toEqual(['pdf'])

      // Without anyone asking, maintenance drops renditions of a replaced upload.
      await replaceUpload(id, 'v3')
      await cleanupRenditions(new Date(), { userId })
      expect(await renditionRows(id)).toEqual([])
      expect(objects.has(fresh.row.objectKey)).toBe(false)
    })

    it('converts legacy uploads to their kind’s Office format', async () => {
      const id = await uploadedFile('Budget.ods', 'cells')
      expect(await render(id, 'xlsx')).toMatchObject({ status: 'ready' })
      expect(service.requests[0]!.query).toEqual({ from: 'ods', to: 'xlsx' })
      expect(await renditionStatus(userId, id, 'docx')).toMatchObject({ status: 'unavailable' })
    })

    it('bounds spreadsheet previews and reports truncation', async () => {
      service.answer = (request) => ({ body: '%PDF-', headers: { 'x-page-count': request.query.maxPages!, 'x-truncated': 'true' } })
      const sheet = await uploadedFile('Huge.xlsx', 'rows')
      expect(await render(sheet, 'pdf')).toEqual({ status: 'ready', url: `/api/files/${sheet}/rendition/pdf/content`, truncated: true })
      expect(service.requests[0]!.query).toEqual({ from: 'xlsx', to: 'pdf', maxPages: String(SHEET_PREVIEW_MAX_PAGES) })
      // Documents are not cut short.
      service.answer = () => ({ body: '%PDF-', headers: { 'x-page-count': '3' } })
      const doc = await uploadedFile('Long.docx', 'pages')
      expect(await render(doc, 'pdf')).toEqual({ status: 'ready', url: `/api/files/${doc}/rendition/pdf/content` })
      expect(service.requests[1]!.query).toEqual({ from: 'docx', to: 'pdf' })
    })

    it('rasterizes uploaded Windows metafiles, and only to PNG', async () => {
      const id = await uploadedFile('Logo.emf', 'metafile')
      expect(await render(id, 'png')).toMatchObject({ status: 'ready' })
      expect(service.requests[0]!.query).toEqual({ from: 'emf', to: 'png', maxPixels: '2048' })
      expect(await renditionStatus(userId, id, 'pdf')).toMatchObject({ status: 'unavailable' })
      expect(await renditionStatus(userId, await uploadedFile('data.csv', 'a,b'), 'pdf')).toMatchObject({ status: 'unavailable' })
    })

    it('retries a busy service and records lasting failures', async () => {
      const id = await uploadedFile('Deck.ppt', 'slides')
      service.answer = () => ({ error: 'busy', status: 503 })
      const status = await renditionStatus(userId, id, 'pdf')
      expect(status).toEqual({ status: 'pending' })
      const renditionId = renderJobs.mock.calls.at(-1)![1].renditionId as string
      await expect(processRendition(renditionId, { finalAttempt: false })).rejects.toMatchObject({ code: 'office_converter_busy' })
      expect(await renditionStatus(userId, id, 'pdf')).toEqual({ status: 'pending' })
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await processRendition(renditionId, { finalAttempt: true })
      } finally { error.mockRestore() }
      expect(await renditionStatus(userId, id, 'pdf')).toEqual({ status: 'failed', error: 'The converter is busy. Try again in a moment', code: 'office_converter_busy' })
      // A failed rendition is tried again once maintenance has cleared it.
      await db.update(fileRenditions).set({ updatedAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(fileRenditions.nodeId, id))
      await cleanupRenditions(new Date(), { userId })
      expect(await renditionRows(id)).toEqual([])
      service.answer = () => ({ body: '%PDF-' })
      expect(await render(id, 'pdf')).toMatchObject({ status: 'ready' })
    })

    it('makes a rendition that failed for a passing reason again when asked a while later (Retry)', async () => {
      const id = await uploadedFile('Notes.odt', 'notes')
      service.answer = () => ({ error: 'busy', status: 503 })
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await render(id, 'pdf')).toMatchObject({ status: 'failed', code: 'office_converter_busy' })
      } finally { error.mockRestore() }
      // Asked again straight away: still failed, nothing queued.
      const jobs = renderJobs.mock.calls.length
      expect(await renditionStatus(userId, id, 'pdf')).toMatchObject({ status: 'failed' })
      expect(renderJobs.mock.calls.length).toBe(jobs)
      // Half a minute later the reader's Retry queues it again.
      await db.update(fileRenditions).set({ updatedAt: new Date(Date.now() - 60_000) }).where(eq(fileRenditions.nodeId, id))
      service.answer = () => ({ body: '%PDF-' })
      expect(await render(id, 'pdf')).toMatchObject({ status: 'ready' })
      expect(renderJobs.mock.calls.length).toBe(jobs + 1)
    })

    it('gives lasting failures and unavailable renditions a code, and does not make them again', async () => {
      const id = await uploadedFile('Locked.doc', 'secret')
      service.answer = () => ({ error: 'encrypted', status: 422 })
      expect(await render(id, 'pdf')).toEqual({
        status: 'failed', code: 'office_file_encrypted', error: 'This file is password-protected. Remove the password and upload it again to convert it',
      })
      await db.update(fileRenditions).set({ updatedAt: new Date(Date.now() - 60_000) }).where(eq(fileRenditions.nodeId, id))
      const jobs = renderJobs.mock.calls.length
      expect(await renditionStatus(userId, id, 'pdf')).toMatchObject({ status: 'failed', code: 'office_file_encrypted' })
      expect(renderJobs.mock.calls.length).toBe(jobs)
      expect(await renditionStatus(userId, await uploadedFile('data.csv', 'a,b'), 'pdf')).toMatchObject({ status: 'unavailable', code: 'office_conversion_unsupported' })
      expect(await renditionStatus(userId, await uploadedFile('Report.docx', 'x'), 'docx')).toMatchObject({ status: 'unavailable', code: 'office_conversion_unsupported' })
      // Even an explicit retry does not re-queue a permanent failure.
      expect(await renditionStatus(userId, id, 'pdf', { retry: true })).toMatchObject({ status: 'failed', code: 'office_file_encrypted' })
      expect(renderJobs.mock.calls.length).toBe(jobs)
    })

    it('immediately retries retryable and unexpected failures on explicit retry, throttles rapid repeats, and clears leftover failed BullMQ jobs', async () => {
      const id = await uploadedFile('Notes.odt', 'notes')
      service.answer = () => ({ error: 'busy', status: 503 })
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await render(id, 'pdf')).toMatchObject({ status: 'failed', code: 'office_converter_busy' })
      } finally { error.mockRestore() }

      // Leftover failed BullMQ job with the same deterministic jobId is removed before re-adding.
      const remove = vi.fn().mockResolvedValue(undefined)
      renderJobLookup.mockResolvedValueOnce({ getState: async () => 'failed', remove })
      const jobsBefore = renderJobs.mock.calls.length
      expect(await renditionStatus(userId, id, 'pdf', { retry: true })).toEqual({ status: 'pending' })
      expect(remove).toHaveBeenCalledOnce()
      expect(renderJobs.mock.calls.length).toBe(jobsBefore + 1)

      // If it fails again right away, an immediate second explicit retry is throttled with retryAfterSeconds.
      const renditionId = renderJobs.mock.calls.at(-1)![1].renditionId as string
      const error2 = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await processRendition(renditionId, { finalAttempt: true })
      } finally { error2.mockRestore() }
      const throttled = await renditionStatus(userId, id, 'pdf', { retry: true })
      expect(throttled).toMatchObject({ status: 'failed', code: 'office_converter_busy' })
      expect(throttled.retryAfterSeconds).toBeGreaterThanOrEqual(1)
      expect(renderJobs.mock.calls.length).toBe(jobsBefore + 1)

      // Unexpected runtime/storage failure (code === undefined) is also retryable on explicit retry and after cooldown.
      const unexpectedId = await uploadedFile('Report.doc', 'doc')
      await renditionStatus(userId, unexpectedId, 'pdf')
      const [row] = await renditionRows(unexpectedId)
      await db.update(fileRenditions).set({ status: 'failed', error: 'Making this preview failed', updatedAt: new Date() }).where(eq(fileRenditions.id, row!.id))
      expect(await renditionStatus(userId, unexpectedId, 'pdf')).toEqual({ status: 'failed', error: 'Making this preview failed' })
      expect(await renditionStatus(userId, unexpectedId, 'pdf', { retry: true })).toEqual({ status: 'pending' })
    })

    it('deletes the uploaded rendition blob if the DB update throws after put()', async () => {
      const id = await uploadedFile('LeakCheck.doc', 'bytes')
      await renditionStatus(userId, id, 'pdf')
      const [row] = await renditionRows(id)
      const objectKey = `users/${userId}/files/renditions/${row!.id}`
      const originalUpdate = db.update.bind(db)
      let updateCalls = 0
      const updateSpy = vi.spyOn(db, 'update').mockImplementation(((table: unknown) => {
        updateCalls += 1
        if (updateCalls === 1) {
          return { set: () => ({ where: () => ({ returning: async () => { throw new Error('db connection lost') } }) }) } as never
        }
        return originalUpdate(table as never)
      }) as typeof db.update)
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        await processRendition(row!.id, { finalAttempt: true })
      } finally {
        updateSpy.mockRestore()
        consoleError.mockRestore()
      }
      expect(objects.has(objectKey)).toBe(false)
      expect(await renditionStatus(userId, id, 'pdf')).toEqual({ status: 'failed', error: 'Making this preview failed' })
    })
  })

  describe('live documents', () => {
    async function editedDocument(text: string) {
      const node = await createDoc(userId, { parentId: null, name: 'Memo.docx', docKind: 'document' })
      await edit(node.id, text)
      return node
    }
    async function edit(nodeId: string, text: string) {
      const doc = new Y.Doc()
      const paragraph = new Y.XmlElement('paragraph')
      paragraph.insert(0, [new Y.XmlText(text)])
      doc.getXmlFragment('body').insert(0, [paragraph])
      // A separate client's insert, merged into the stored state.
      await appendDocUpdate({ nodeId, actorUserId: userId, update: Y.encodeStateAsUpdate(doc), origin: 'client' })
    }
    function exportsText() {
      DOC_KIND_ADAPTERS.document.exportFile = async (doc) => ({
        bytes: Buffer.from(doc.getXmlFragment('body').toString()), mimeType: 'application/octet-stream', extension: '.docx',
      })
    }

    it('previews the native export, and follows edits but not compaction', async () => {
      exportsText()
      const node = await editedDocument('first')
      expect(await render(node.id, 'pdf')).toMatchObject({ status: 'ready' })
      expect(service.requests[0]).toMatchObject({ query: { from: 'docx', to: 'pdf' } })
      expect(service.requests[0]!.body.toString()).toContain('first')
      const [made] = await renditionRows(node.id)

      // Compaction re-encodes the same content: the preview still counts as current.
      await compactDoc(node.id)
      expect(await renditionStatus(userId, node.id, 'pdf')).toMatchObject({ status: 'ready' })
      expect(service.requests).toHaveLength(1)

      // An edit makes it stale: maintenance drops it even if nobody asks again.
      await new Promise((resolve) => setTimeout(resolve, 5))
      await edit(node.id, 'second')
      await expect(readyRendition(userId, node.id, 'pdf')).rejects.toMatchObject({ statusCode: 404 })
      await cleanupRenditions(new Date(), { userId })
      expect(await renditionRows(node.id)).toEqual([])
      expect(objects.has(made!.objectKey!)).toBe(false)
      expect(await render(node.id, 'pdf')).toMatchObject({ status: 'ready' })
      expect(service.requests.at(-1)!.body.toString()).toContain('second')
    })

    it('downloads a PDF through the service, reusing a complete preview of the same content', async () => {
      exportsText()
      const node = await editedDocument('report')
      const direct = await exportFile(userId, node.id, { format: 'pdf' })
      expect(direct).toMatchObject({ name: 'Memo.pdf', mimeType: 'application/pdf' })
      expect(Buffer.from((direct.body as { bytes: Uint8Array }).bytes).toString()).toContain('pdf of docx')
      expect(service.requests).toHaveLength(1)
      await render(node.id, 'pdf')
      const reused = await exportFile(userId, node.id, { format: 'pdf' })
      expect(reused.body).toMatchObject({ objectKey: expect.stringContaining('/renditions/') })
      expect(service.requests).toHaveLength(2)
    })

    it('bounds spreadsheet PDF downloads and never reuses a truncated preview', async () => {
      DOC_KIND_ADAPTERS.spreadsheet.exportFile = async () => ({ bytes: Buffer.from('xlsx'), mimeType: 'application/octet-stream', extension: '.xlsx' })
      service.answer = (request) => ({ body: '%PDF-', headers: request.query.maxPages === String(SHEET_PREVIEW_MAX_PAGES) ? { 'x-truncated': 'true' } : {} as Record<string, string> })
      const sheet = await createDoc(userId, { parentId: null, name: 'Budget.xlsx', docKind: 'spreadsheet' })
      expect(await render(sheet.id, 'pdf')).toMatchObject({ status: 'ready', truncated: true })
      const download = await exportFile(userId, sheet.id, { format: 'pdf' })
      expect(download.body).toHaveProperty('bytes')
      expect(service.requests.map((request) => request.query.maxPages)).toEqual([String(SHEET_PREVIEW_MAX_PAGES), String(SHEET_PDF_EXPORT_MAX_PAGES)])
    })

    it('imports a converted legacy file whose text reaches the document', async () => {
      DOC_KIND_ADAPTERS.document.importFile = textImport('document', [])
      const id = await uploadedFile('Letter.rtf', '{\\rtf1 hi}')
      await importOfficeFile(userId, id, {})
      const { loadDocUpdate } = await import('../doc-store.js')
      expect(textOf(await loadDocUpdate(id))).toContain('docx of rtf')
    })

    it('forwards abort signals from PDF export to the conversion service', async () => {
      exportsText()
      const node = await editedDocument('cancel me')
      const controller = new AbortController()
      controller.abort(new DOMException('client disconnected', 'AbortError'))
      await expect(exportFile(userId, node.id, { format: 'pdf' }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
      expect(service.requests).toEqual([])
    })
  })
})
