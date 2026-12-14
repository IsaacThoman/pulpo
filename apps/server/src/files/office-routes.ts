import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import {
  fileExportQuerySchema,
  fileRenditionFormatSchema,
  fileRenditionQuerySchema,
  importOfficeFileSchema,
  isFileDocAssetSha256,
  reserveFileDocAssetSchema,
} from '@pulpo/contracts'
import { attachmentRateLimit } from '../attachments/capacity.js'
import { notFound } from '../lib/errors.js'
import { getBlobStore } from '../storage/index.js'
import { confirmDocAsset, docAssetForOwner, docAssetResponseType, reserveDocAsset } from './doc-assets.js'
import { exportFile } from './office/export.js'
import { importOfficeFile, previewOfficeImport } from './office/import.js'
import { getOriginalVersion, originalContent, restoreOriginalVersion } from './office/originals.js'
import { readyRendition, RENDITION_CONTENT_TYPES, renditionStatus } from './office/renditions.js'
import { parseFileInput, requireFilesUser } from './request.js'
import { fileContentDisposition } from './upload-routes.js'

const idParams = z.object({ id: z.uuid() })
const assetParams = z.object({ id: z.uuid(), sha256: z.string().refine(isFileDocAssetSha256, 'Expected a lowercase SHA-256 hex digest') })
const renditionParams = z.object({ id: z.uuid(), format: fileRenditionFormatSchema })

/** Office work reads whole files and may wait on the conversion service. */
const officeRateLimit = { rateLimit: { max: 30, timeWindow: '1 minute' } }

/**
 * Headers for content made from users' files: never sniffed, never run as a page (even HTML or
 * SVG opened directly), and not cached by shared caches.
 */
function fileContentHeaders(reply: FastifyReply, contentType: string, disposition: string): FastifyReply {
  return reply.type(contentType)
    .header('content-disposition', disposition)
    .header('x-content-type-options', 'nosniff')
    .header('content-security-policy', "sandbox; default-src 'none'")
    .header('cache-control', 'private, no-store')
}

/** Aborts synchronous converter work if the client disconnects before the response finishes. */
function requestAbortSignal(reply: FastifyReply): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const onClose = () => { if (!reply.raw.writableFinished) controller.abort() }
  reply.raw.once('close', onClose)
  return { signal: controller.signal, cleanup: () => reply.raw.off('close', onClose) }
}

/** Live Office documents and their files: exports, imports (Edit), renditions, assets, originals. */
export async function registerOfficeRoutes(app: FastifyInstance): Promise<void> {
  // A live document as a file: its own format by default, or another its kind offers.
  app.get('/api/files/:id/export', { config: officeRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const { id } = idParams.parse(request.params)
    const { signal, cleanup } = requestAbortSignal(reply)
    try {
      const exported = await exportFile(user.id, id, fileExportQuerySchema.parse(request.query), signal)
      fileContentHeaders(reply, exported.mimeType, fileContentDisposition('attachment', exported.name))
      if ('bytes' in exported.body) return reply.header('content-length', exported.body.bytes.byteLength).send(Buffer.from(exported.body.bytes))
      return reply.header('content-length', exported.body.sizeBytes).send(await getBlobStore().getStream(exported.body.objectKey))
    } catch (error) {
      if (signal.aborted) return reply.hijack()
      throw error
    } finally {
      cleanup()
    }
  })

  // What Edit would do to an uploaded Office file, so clients can say what changes before it does.
  app.get('/api/files/:id/import-preview', { config: officeRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const { signal, cleanup } = requestAbortSignal(reply)
    try {
      return await previewOfficeImport(user.id, idParams.parse(request.params).id, signal)
    } catch (error) {
      if (signal.aborted) return reply.hijack()
      throw error
    } finally {
      cleanup()
    }
  })

  // Edit: the upload becomes a live document in place; the upload is kept as its original.
  app.post('/api/files/:id/import', { config: officeRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const { id } = idParams.parse(request.params)
    const { signal, cleanup } = requestAbortSignal(reply)
    try {
      return await importOfficeFile(user.id, id, importOfficeFileSchema.parse(request.body ?? {}), signal)
    } catch (error) {
      if (signal.aborted) return reply.hijack()
      throw error
    } finally {
      cleanup()
    }
  })

  // Asking queues a missing rendition; clients poll until it is ready, failed, or unavailable.
  app.get('/api/files/:id/rendition', async (request) => {
    const user = await requireFilesUser(request)
    const { id } = idParams.parse(request.params)
    const query = fileRenditionQuerySchema.parse(request.query)
    return query.retry
      ? renditionStatus(user.id, id, query.format, { retry: true })
      : renditionStatus(user.id, id, query.format)
  })

  app.get('/api/files/:id/rendition/:format/content', { config: attachmentRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const { id, format } = renditionParams.parse(request.params)
    const { node, row } = await readyRendition(user.id, id, format)
    const inline = format === 'pdf' || format === 'png'
    const base = node.name.replace(/\.[^.]*$/, '') || node.name
    fileContentHeaders(reply, RENDITION_CONTENT_TYPES[format], fileContentDisposition(inline ? 'inline' : 'attachment', `${base}.${format}`))
    return reply.header('content-length', row.sizeBytes).send(await getBlobStore().getStream(row.objectKey))
  })

  // Assets (images and other parts of documents) are reserved, uploaded, then confirmed, like uploads.
  app.post('/api/files/:id/assets', { config: attachmentRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const { id } = idParams.parse(request.params)
    const reservation = await reserveDocAsset(user.id, id, parseFileInput(reserveFileDocAssetSchema, request.body))
    reply.code(reservation.uploadUrl ? 201 : 200)
    return reservation
  })

  app.post('/api/files/:id/assets/:sha256/confirm', { config: attachmentRateLimit }, async (request) => {
    const user = await requireFilesUser(request)
    const { id, sha256 } = assetParams.parse(request.params)
    return confirmDocAsset(user.id, id, sha256)
  })

  // Content addressed, so it can be cached for good; only the owner's session may read it.
  app.get('/api/files/:id/assets/:sha256', { config: attachmentRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const parsed = assetParams.safeParse(request.params)
    if (!parsed.success) throw notFound('Asset')
    const { id, sha256 } = parsed.data
    const asset = await docAssetForOwner(user.id, id, sha256)
    const etag = `"${asset.sha256}"`
    reply.header('etag', etag).header('cache-control', 'private, max-age=31536000, immutable')
    if (request.headers['if-none-match'] === etag) return reply.code(304).send()
    const served = docAssetResponseType(asset.mimeType)
    reply.type(served.contentType)
      .header('content-disposition', fileContentDisposition(served.disposition, `${asset.sha256.slice(0, 16)}`))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "sandbox; default-src 'none'")
      .header('cross-origin-resource-policy', 'same-site')
      .header('content-length', asset.sizeBytes)
    return reply.send(await getBlobStore().getStream(asset.objectKey))
  })

  // The upload a live document was imported from, kept for a while after Edit.
  app.get('/api/files/:id/original', async (request) => {
    const user = await requireFilesUser(request)
    return getOriginalVersion(user.id, idParams.parse(request.params).id)
  })

  app.get('/api/files/:id/original/content', { config: attachmentRateLimit }, async (request, reply) => {
    const user = await requireFilesUser(request)
    const { original, objectKey } = await originalContent(user.id, idParams.parse(request.params).id)
    fileContentHeaders(reply, 'application/octet-stream', fileContentDisposition('attachment', original.name))
    return reply.header('content-length', original.sizeBytes).send(await getBlobStore().getStream(objectKey))
  })

  app.post('/api/files/:id/original/restore', async (request, reply) => {
    const user = await requireFilesUser(request)
    const node = await restoreOriginalVersion(user.id, idParams.parse(request.params).id)
    reply.code(201)
    return node
  })
}
