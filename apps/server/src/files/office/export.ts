import {
  EXPORT_FORMAT_FILES,
  exportFileName,
  exportFormatsForKind,
  fileExtension,
  nativeExportFormat,
  type FileExportFormat,
  type FileExportQuery,
} from '@pulpo/contracts'
import { db } from '../../database/client.js'
import { AppError, notFound } from '../../lib/errors.js'
import { resolveFileAccess, type FileNodeRow } from '../access.js'
import { readDocAsset } from '../doc-assets.js'
import { adapterOf, officeCodecUnavailable, ydocFromState } from '../doc-kinds.js'
import { loadDocUpdate, readDocText } from '../doc-store.js'
import { officeConversionAvailable, officeConverterUnavailable, requestOfficeConversion } from './converter.js'
import { docRenditionChecksum, readyRendition, readyRenditionFor, RENDITION_CONTENT_TYPES } from './renditions.js'

export interface ExportedFile {
  name: string
  mimeType: string
  /** Bytes made for this request, or a stored object to stream. */
  body: { bytes: Uint8Array } | { objectKey: string; sizeBytes: number }
}

/** Text exports are UTF-8 and say so, so browsers and editors never guess another encoding. */
function textFile(name: string, mimeType: string, text: string): ExportedFile {
  return { name, mimeType: `${mimeType}; charset=utf-8`, body: { bytes: Buffer.from(text, 'utf8') } }
}

/**
 * PDF downloads of spreadsheets stop after this many pages (a sheet can paginate into tens of
 * thousands); far more than anyone prints, and the .xlsx download has everything.
 */
export const SHEET_PDF_EXPORT_MAX_PAGES = 2_000

/** A live document written in its kind's own format (or another its codec writes). */
async function codecExport(node: FileNodeRow, format: Exclude<FileExportFormat, 'native' | 'pdf'>, sheet?: string, conversion?: { state: Uint8Array }): Promise<{ bytes: Uint8Array; mimeType: string; extension: string }> {
  const adapter = adapterOf(node)
  if (!adapter.exportFile) throw officeCodecUnavailable(adapter.kind, 'export')
  return adapter.exportFile(ydocFromState(conversion?.state ?? await loadDocUpdate(node.id)), {
    nodeId: node.id, name: node.name, format, sheet, forConversion: Boolean(conversion),
    readAsset: (sha256) => readDocAsset(node.id, sha256),
  })
}

async function exportLiveDoc(node: FileNodeRow, query: { format: FileExportFormat; sheet?: string }, signal?: AbortSignal): Promise<ExportedFile> {
  const adapter = adapterOf(node)
  if (!exportFormatsForKind(adapter.kind).includes(query.format)) {
    throw new AppError(400, 'file_export_format', `This document cannot be downloaded as .${query.format}`, 'invalid_request_error', 'format')
  }
  const format = query.format === 'native' ? nativeExportFormat(adapter.kind) : query.format
  const name = exportFileName(node.name, adapter.kind, format)
  // The text projections: a codec's own Markdown and plain text when it writes them (Docs), else
  // Markdown documents' own text and other Office documents' derived text.
  if (format === 'md' || format === 'txt') {
    if (adapter.kind === 'document' && adapter.exportFile) {
      const exported = await codecExport(node, format)
      return { name, mimeType: exported.mimeType, body: { bytes: exported.bytes } }
    }
    return textFile(name, EXPORT_FORMAT_FILES[format].mimeType, await readDocText(node))
  }
  if (format === 'pdf') {
    if (adapter.kind === 'markdown') throw new AppError(400, 'file_export_format', 'Markdown documents cannot be downloaded as PDF here', 'invalid_request_error', 'format')
    // Checked first, so a missing service does not wait for a large export.
    if (!adapter.exportFile) throw officeCodecUnavailable(adapter.kind, 'export')
    if (!officeConversionAvailable()) throw officeConverterUnavailable()
    signal?.throwIfAborted()
    const state = await loadDocUpdate(node.id)
    // A complete PDF preview of exactly this content is already the download.
    const cached = await readyRenditionFor(node.id, docRenditionChecksum(state), 'pdf')
    if (cached && !cached.truncated) return { name, mimeType: EXPORT_FORMAT_FILES.pdf.mimeType, body: { objectKey: cached.objectKey, sizeBytes: cached.sizeBytes } }
    signal?.throwIfAborted()
    const native = await codecExport(node, nativeExportFormat(adapter.kind) as 'docx' | 'xlsx' | 'pptx', undefined, { state })
    const pdf = await requestOfficeConversion({
      bytes: native.bytes, from: native.extension, to: 'pdf', signal,
      ...adapter.kind === 'spreadsheet' ? { maxPages: SHEET_PDF_EXPORT_MAX_PAGES } : {},
    })
    if (pdf.truncated) console.warn(JSON.stringify({ level: 'warn', event: 'files.office_pdf_export_truncated', nodeId: node.id, pages: pdf.pageCount }))
    return { name, mimeType: EXPORT_FORMAT_FILES.pdf.mimeType, body: { bytes: pdf.bytes } }
  }
  const exported = await codecExport(node, format, query.sheet)
  return { name, mimeType: exported.mimeType, body: { bytes: exported.bytes } }
}

/**
 * `GET /api/files/:id/export`: a live document as a file, in its own format by default (Markdown
 * for Markdown documents) or another its kind offers (`exportFormatsForKind`). Uploads have only
 * their PDF rendition here, once it is ready; their own bytes come from `/download`.
 */
export async function exportFile(userId: string, nodeId: string, query: FileExportQuery & { format: FileExportFormat }, signal?: AbortSignal): Promise<ExportedFile> {
  const access = await resolveFileAccess(db, userId, nodeId)
  if (!access || access.node.trashedAt || access.node.status !== 'ready') throw notFound('File')
  const node = access.node
  if (node.kind === 'doc') return exportLiveDoc(node, query, signal)
  if (node.kind === 'blob' && query.format === 'pdf') {
    const ready = await readyRendition(userId, node.id, 'pdf').catch(() => {
      throw new AppError(409, 'file_rendition_not_ready', 'The PDF of this file is not ready; ask for its rendition first')
    })
    return {
      name: `${node.name.slice(0, node.name.length - fileExtension(node.name).length)}.pdf`,
      mimeType: RENDITION_CONTENT_TYPES.pdf,
      body: { objectKey: ready.row.objectKey, sizeBytes: ready.row.sizeBytes },
    }
  }
  throw new AppError(400, 'file_export_format', 'Only live documents can be downloaded in other formats', 'invalid_request_error', 'format')
}
