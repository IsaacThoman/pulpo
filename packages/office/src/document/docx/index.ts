/**
 * The Docs codec: `.docx` import (a hardened WordprocessingML walker) and export (the `docx`
 * package plus our own property, style, and numbering writers), and HTML, Markdown, and plain
 * text exports. Pure: runs in Node and browsers; assets come and go as bytes with SHA-256s.
 */
export const DOCX_MAIN_PART = 'word/document.xml'

export { DocxError, type DocxErrorCode } from './errors.js'
export {
  importDocx,
  parseDocx,
  IMPORT_CHANGE_ID,
  IMPORT_ORIGIN,
  type DocxImportOptions,
  type DocxImportResult,
  type DocxParseResult,
  type DocxImportStats,
} from './import.js'
export { sha256Hex, sniffImage, imageSize, IMAGE_MIME, IMAGE_TYPES_TO_CONVERT, type ImportedAsset, type ImageType } from './assets.js'
export { OOXML_BUNDLE_MIME, OOXML_BUNDLE_PART, readBundleManifest, type BundleManifest } from './drawing.js'
export type { DocxImportIssue, DocxIssueCode } from './issues.js'
export { documentAssetReferences } from '../model.js'
export { exportDocx, type DocxExportOptions, type DocxExportResult } from './export.js'
export { exportHtml, type HtmlExportOptions } from './html.js'
export { exportMarkdown, exportText } from './text-export.js'
