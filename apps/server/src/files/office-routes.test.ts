import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import { AppError } from '../lib/errors.js'

const mocks = vi.hoisted(() => ({
  exportFile: vi.fn(),
  previewOfficeImport: vi.fn(),
  importOfficeFile: vi.fn(),
  renditionStatus: vi.fn(),
  readyRendition: vi.fn(),
  reserveDocAsset: vi.fn(),
  confirmDocAsset: vi.fn(),
  docAssetForOwner: vi.fn(),
  getOriginalVersion: vi.fn(),
  originalContent: vi.fn(),
  restoreOriginalVersion: vi.fn(),
  requireFilesUser: vi.fn(),
}))
vi.mock('../storage/index.js', () => ({ getBlobStore: () => ({ getStream: async (key: string) => Readable.from([Buffer.from(`object ${key}`)]) }) }))
vi.mock('./office/export.js', () => ({ exportFile: mocks.exportFile }))
vi.mock('./office/import.js', () => ({ importOfficeFile: mocks.importOfficeFile, previewOfficeImport: mocks.previewOfficeImport }))
vi.mock('./office/renditions.js', async () => ({
  readyRendition: mocks.readyRendition,
  renditionStatus: mocks.renditionStatus,
  RENDITION_CONTENT_TYPES: { pdf: 'application/pdf', png: 'image/png', docx: 'application/x-docx', xlsx: 'application/x-xlsx', pptx: 'application/x-pptx' },
}))
vi.mock('./office/originals.js', () => ({
  getOriginalVersion: mocks.getOriginalVersion, originalContent: mocks.originalContent, restoreOriginalVersion: mocks.restoreOriginalVersion,
}))
vi.mock('./doc-assets.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./doc-assets.js')>()
  return { ...actual, confirmDocAsset: mocks.confirmDocAsset, docAssetForOwner: mocks.docAssetForOwner, reserveDocAsset: mocks.reserveDocAsset }
})
vi.mock('./request.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./request.js')>()
  return { ...actual, requireFilesUser: mocks.requireFilesUser }
})

const { registerOfficeRoutes } = await import('./office-routes.js')

const id = '01900000-0000-7000-8000-000000000001'
const sha256 = 'ab'.repeat(32)
let app: FastifyInstance

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.requireFilesUser.mockResolvedValue({ id: 'owner' })
  app = Fastify()
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } })
    if (error instanceof ZodError) return reply.code(400).send({ error: { code: 'validation_error' } })
    return reply.code(500).send({ error: { code: 'server_error' } })
  })
  await registerOfficeRoutes(app)
})
afterEach(async () => { await app.close() })

const safeHeaders = { 'x-content-type-options': 'nosniff', 'content-security-policy': "sandbox; default-src 'none'" }

describe('Office routes', () => {
  it('downloads exports as attachments that are never sniffed, run, or cached', async () => {
    mocks.exportFile.mockResolvedValue({ name: 'Memo.txt', mimeType: 'text/plain; charset=utf-8', body: { bytes: Buffer.from('hello') } })
    const response = await app.inject(`/api/files/${id}/export?format=txt`)
    expect(response.statusCode).toBe(200)
    expect(response.body).toBe('hello')
    expect(response.headers).toMatchObject({
      ...safeHeaders, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', 'content-length': '5',
      'content-disposition': "attachment; filename*=UTF-8''Memo.txt",
    })
    expect(mocks.exportFile).toHaveBeenCalledWith('owner', id, { format: 'txt' }, expect.any(AbortSignal))

    mocks.exportFile.mockResolvedValue({ name: 'Old.pdf', mimeType: 'application/pdf', body: { objectKey: 'rendition-key', sizeBytes: 21 } })
    const stored = await app.inject(`/api/files/${id}/export?format=pdf`)
    expect(stored.body).toBe('object rendition-key')
    expect(stored.headers['content-length']).toBe('21')
    expect(mocks.exportFile).toHaveBeenLastCalledWith('owner', id, { format: 'pdf' }, expect.any(AbortSignal))
  })

  it('defaults exports to the native format and passes codec and converter failures through', async () => {
    mocks.exportFile.mockRejectedValue(new AppError(501, 'office_codec_unavailable', 'Not yet'))
    const response = await app.inject(`/api/files/${id}/export`)
    expect(response.statusCode).toBe(501)
    expect(response.json()).toMatchObject({ error: { code: 'office_codec_unavailable' } })
    expect(mocks.exportFile).toHaveBeenCalledWith('owner', id, { format: 'native' }, expect.any(AbortSignal))
    expect((await app.inject(`/api/files/${id}/export?format=exe`)).statusCode).toBe(400)
    expect((await app.inject('/api/files/not-a-uuid/export')).statusCode).toBe(400)
  })

  it('previews and runs imports', async () => {
    mocks.previewOfficeImport.mockResolvedValue({ kind: 'document', targetName: 'A.docx', needsConverter: false, warnings: [], unsupported: [], summary: '' })
    expect((await app.inject(`/api/files/${id}/import-preview`)).json()).toMatchObject({ kind: 'document' })
    expect(mocks.previewOfficeImport).toHaveBeenCalledWith('owner', id, expect.any(AbortSignal))
    mocks.importOfficeFile.mockRejectedValue(new AppError(503, 'office_converter_unavailable', 'No converter'))
    const response = await app.inject({ method: 'POST', url: `/api/files/${id}/import`, payload: { expectedChecksum: 'abc' } })
    expect(response.statusCode).toBe(503)
    expect(mocks.importOfficeFile).toHaveBeenCalledWith('owner', id, { expectedChecksum: 'abc' }, expect.any(AbortSignal))
    await app.inject({ method: 'POST', url: `/api/files/${id}/import` })
    expect(mocks.importOfficeFile).toHaveBeenLastCalledWith('owner', id, {}, expect.any(AbortSignal))
  })

  it('aborts import-preview and export signals when the client disconnects', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' })
    const port = (app.server.address() as AddressInfo).port

    const checkDisconnect = async (path: string, mock: ReturnType<typeof vi.fn>) => {
      let seenSignal: AbortSignal | undefined
      let started!: () => void
      const ready = new Promise<void>((resolve) => { started = resolve })
      mock.mockImplementationOnce((...args: unknown[]) => {
        seenSignal = args.at(-1) as AbortSignal
        started()
        return new Promise((_resolve, reject) => {
          seenSignal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
        })
      })
      const req = httpRequest(`http://127.0.0.1:${port}${path}`)
      req.on('error', () => undefined)
      req.end()
      await ready
      expect(seenSignal?.aborted).toBe(false)
      req.destroy()
      await vi.waitFor(() => expect(seenSignal?.aborted).toBe(true))
    }

    await checkDisconnect(`/api/files/${id}/import-preview`, mocks.previewOfficeImport)
    await checkDisconnect(`/api/files/${id}/export?format=pdf`, mocks.exportFile)
  })

  it('reports and streams renditions', async () => {
    mocks.renditionStatus.mockResolvedValue({ status: 'pending' })
    expect((await app.inject(`/api/files/${id}/rendition?format=pdf`)).json()).toEqual({ status: 'pending' })
    expect(mocks.renditionStatus).toHaveBeenLastCalledWith('owner', id, 'pdf')
    expect((await app.inject(`/api/files/${id}/rendition?format=pdf&retry=1`)).json()).toEqual({ status: 'pending' })
    expect(mocks.renditionStatus).toHaveBeenLastCalledWith('owner', id, 'pdf', { retry: true })
    expect((await app.inject(`/api/files/${id}/rendition?format=gif`)).statusCode).toBe(400)
    mocks.readyRendition.mockResolvedValue({ node: { name: 'Old deck.ppt' }, row: { objectKey: 'key', sizeBytes: 10 } })
    const pdf = await app.inject(`/api/files/${id}/rendition/pdf/content`)
    expect(pdf.headers).toMatchObject({ ...safeHeaders, 'content-type': 'application/pdf', 'content-disposition': "inline; filename*=UTF-8''Old%20deck.pdf" })
    const pptx = await app.inject(`/api/files/${id}/rendition/pptx/content`)
    expect(pptx.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Old%20deck.pptx")
  })

  it('answers 201 for a new asset reservation and 200 for bytes already stored', async () => {
    const body = { sha256, mimeType: 'image/png', sizeBytes: 10 }
    mocks.reserveDocAsset.mockResolvedValue({ asset: {}, uploadUrl: 'https://upload', uploadHeaders: {} })
    expect((await app.inject({ method: 'POST', url: `/api/files/${id}/assets`, payload: body })).statusCode).toBe(201)
    mocks.reserveDocAsset.mockResolvedValue({ asset: {}, uploadUrl: null, uploadHeaders: {} })
    expect((await app.inject({ method: 'POST', url: `/api/files/${id}/assets`, payload: body })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: `/api/files/${id}/assets`, payload: { ...body, sha256: 'AB'.repeat(32) } })).statusCode).toBe(400)
    mocks.confirmDocAsset.mockResolvedValue({ sha256 })
    expect((await app.inject({ method: 'POST', url: `/api/files/${id}/assets/${sha256}/confirm` })).json()).toEqual({ sha256 })
  })

  it('serves assets immutably, revalidates by digest, and only renders safe images inline', async () => {
    mocks.docAssetForOwner.mockResolvedValue({ sha256, mimeType: 'image/png', sizeBytes: 10, objectKey: 'asset-key' })
    const image = await app.inject(`/api/files/${id}/assets/${sha256}`)
    expect(image.statusCode).toBe(200)
    expect(image.headers).toMatchObject({
      ...safeHeaders, etag: `"${sha256}"`, 'cache-control': 'private, max-age=31536000, immutable', 'content-type': 'image/png',
      'cross-origin-resource-policy': 'same-site', 'content-disposition': expect.stringMatching(/^inline/),
    })
    expect((await app.inject({ url: `/api/files/${id}/assets/${sha256}`, headers: { 'if-none-match': `"${sha256}"` } })).statusCode).toBe(304)
    mocks.docAssetForOwner.mockResolvedValue({ sha256, mimeType: 'image/svg+xml', sizeBytes: 10, objectKey: 'asset-key' })
    const svg = await app.inject(`/api/files/${id}/assets/${sha256}`)
    expect(svg.headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-disposition': expect.stringMatching(/^attachment/) })
    expect((await app.inject(`/api/files/${id}/assets/not-a-digest`)).statusCode).toBe(404)
  })

  it('returns JSON null when a live document has no original upload', async () => {
    mocks.getOriginalVersion.mockResolvedValue(null)
    const result = await app.inject(`/api/files/${id}/original`)
    expect(result.statusCode).toBe(200)
    expect(result.json()).toBeNull()
  })

  it('describes, downloads, and restores originals', async () => {
    const original = { name: 'Plan.docm', mimeType: 'application/x', sizeBytes: 12, createdAt: 'a', expiresAt: 'b' }
    mocks.getOriginalVersion.mockResolvedValue(original)
    expect((await app.inject(`/api/files/${id}/original`)).json()).toEqual(original)
    mocks.originalContent.mockResolvedValue({ original, objectKey: 'original-key' })
    const content = await app.inject(`/api/files/${id}/original/content`)
    expect(content.body).toBe('object original-key')
    expect(content.headers).toMatchObject({ ...safeHeaders, 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''Plan.docm" })
    mocks.restoreOriginalVersion.mockResolvedValue({ id: 'restored' })
    const restored = await app.inject({ method: 'POST', url: `/api/files/${id}/original/restore` })
    expect(restored.statusCode).toBe(201)
    expect(restored.json()).toEqual({ id: 'restored' })
  })

  it('requires a Files user', async () => {
    mocks.requireFilesUser.mockRejectedValue(new AppError(403, 'files_disabled', 'Files is off'))
    for (const url of [`/api/files/${id}/export`, `/api/files/${id}/rendition?format=pdf`, `/api/files/${id}/assets/${sha256}`, `/api/files/${id}/original`]) {
      expect((await app.inject(url)).statusCode).toBe(403)
    }
    expect(mocks.exportFile).not.toHaveBeenCalled()
  })
})
