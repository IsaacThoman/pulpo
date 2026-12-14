import { DOC_KIND_MIME, EXPORT_FORMAT_FILES } from '@pulpo/contracts'
import { createInitialDocumentState, documentAssetReferences, documentToText, readDocumentModel } from '@pulpo/office/document'
import type * as Y from 'yjs'
import { AppError } from '../../../lib/errors.js'
import type { DocExportContext, DocExportResult, DocImportContext, DocImportResult, DocKindAdapter } from '../../doc-kinds.js'
import { convertOfficeFile, officeConversionAvailable } from '../converter.js'

/** At most this many pictures per import go to the conversion service; the rest keep their format. */
export const MAX_IMAGE_CONVERSIONS = 40
/** Shared time budget across all metafile conversions in one document import. */
export const IMAGE_CONVERSION_BUDGET_MS = 30_000
/** Only formats the conversion service supports converting to PNG (not TIFF). */
const CONVERTIBLE_IMAGE_TYPES = new Set(['emf', 'wmf'])

/** The DOCX codec, loaded the first time a document is imported or exported. */
const loadCodec = () => import('@pulpo/office/document/docx')

type DocxCodec = Awaited<ReturnType<typeof loadCodec>>

/** The codec's failures (damaged, encrypted, or oversized files) as the server's `office_*` errors. */
function asAppError(codec: DocxCodec, error: unknown): unknown {
  if (error instanceof codec.DocxError) return new AppError(error.status, error.code, error.message)
  return error
}

/**
 * Converts EMF and WMF pictures to PNG with the conversion service, when this server has one.
 * Best effort: a picture it cannot convert (including TIFF) keeps its format (and the import says so).
 */
function imageConverter(codec: DocxCodec, callerSignal?: AbortSignal): ((bytes: Uint8Array) => Promise<Uint8Array | null>) | undefined {
  if (!officeConversionAvailable()) return undefined
  let remaining = MAX_IMAGE_CONVERSIONS
  const budget = AbortSignal.timeout(IMAGE_CONVERSION_BUDGET_MS)
  const signal = callerSignal ? AbortSignal.any([callerSignal, budget]) : budget
  return async (bytes) => {
    if (signal.aborted || remaining <= 0) return null
    const type = codec.sniffImage(bytes)
    if (!type || !CONVERTIBLE_IMAGE_TYPES.has(type)) return null
    remaining--
    try {
      return await convertOfficeFile({ bytes, from: type, to: 'png', signal })
    } catch {
      return null
    }
  }
}

/** Dry-run estimator: reports which pictures would convert during import without invoking LibreOffice. */
function dryRunImageEstimator(codec: DocxCodec): ((bytes: Uint8Array) => boolean) | undefined {
  if (!officeConversionAvailable()) return undefined
  let remaining = MAX_IMAGE_CONVERSIONS
  return (bytes) => {
    if (remaining <= 0) return false
    const type = codec.sniffImage(bytes)
    if (!type || !CONVERTIBLE_IMAGE_TYPES.has(type)) return false
    remaining--
    return true
  }
}

export async function importDocument(bytes: Uint8Array, context?: DocImportContext): Promise<DocImportResult> {
  const codec = await loadCodec()
  try {
    const options = context?.dryRun
      ? { willConvertImage: dryRunImageEstimator(codec) }
      : { convertImage: imageConverter(codec, context?.signal) }
    const result = await codec.importDocx(bytes, options)
    context?.signal?.throwIfAborted()
    return {
      update: result.update,
      warnings: result.warnings,
      unsupported: result.unsupported,
      summary: result.summary,
      assets: result.assets.map(({ sha256, mimeType, bytes: assetBytes, width, height }) => ({
        sha256, mimeType, bytes: assetBytes,
        ...width !== undefined && height !== undefined ? { width, height } : {},
      })),
    }
  } catch (error) {
    throw asAppError(codec, error)
  }
}

const utf8 = (text: string) => new TextEncoder().encode(text)

export async function exportDocument(doc: Y.Doc, context: DocExportContext): Promise<DocExportResult> {
  const codec = await loadCodec()
  const model = readDocumentModel(doc)
  switch (context.format) {
    case 'docx': {
      const { bytes } = await codec.exportDocx(model, { readAsset: context.readAsset })
      return { bytes, mimeType: DOC_KIND_MIME.document, extension: EXPORT_FORMAT_FILES.docx.extension }
    }
    case 'html': {
      const title = context.name.replace(/\.[^.]+$/, '')
      const html = await codec.exportHtml(model, { readAsset: context.readAsset, title })
      return { bytes: utf8(html), mimeType: `${EXPORT_FORMAT_FILES.html.mimeType}; charset=utf-8`, extension: EXPORT_FORMAT_FILES.html.extension }
    }
    case 'md':
      return { bytes: utf8(codec.exportMarkdown(model)), mimeType: `${EXPORT_FORMAT_FILES.md.mimeType}; charset=utf-8`, extension: EXPORT_FORMAT_FILES.md.extension }
    case 'txt':
      return { bytes: utf8(codec.exportText(model)), mimeType: `${EXPORT_FORMAT_FILES.txt.mimeType}; charset=utf-8`, extension: EXPORT_FORMAT_FILES.txt.extension }
    default:
      throw new AppError(400, 'file_export_format', `This document cannot be downloaded as .${context.format}`, 'invalid_request_error', 'format')
  }
}

/**
 * The assets a document refers to: pictures (and previews) and kept Office objects' bundles.
 * Should its state not read as a model, every digest it mentions counts, so none is lost.
 */
export function documentAssets(doc: Y.Doc): Set<string> {
  try {
    return documentAssetReferences(readDocumentModel(doc))
  } catch {
    const found = new Set<string>()
    for (const type of doc.share.values()) {
      const json: unknown = type.toJSON()
      for (const match of (typeof json === 'string' ? json : JSON.stringify(json)).matchAll(/[0-9a-f]{64}/g)) found.add(match[0])
    }
    return found
  }
}

/**
 * Adds the document codec hooks to the document adapter: a new document's initial state (one
 * empty Normal paragraph, Letter page setup, built-in styles; see `@pulpo/office/document`), the
 * Markdown-flavoured text projection kept in `file_docs.markdown`, and `.docx` import and export
 * (plus HTML, Markdown, and plain text), loaded lazily from `@pulpo/office/document/docx`.
 */
export function installDocumentCodec(adapter: DocKindAdapter): void {
  adapter.initialState = () => createInitialDocumentState()
  adapter.deriveText = (doc) => documentToText(doc)
  adapter.importFile = (bytes, context) => importDocument(bytes, context)
  adapter.exportFile = (doc, context) => exportDocument(doc, context)
  adapter.referencedAssets = (doc) => documentAssets(doc)
}
