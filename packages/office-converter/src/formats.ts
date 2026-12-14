/**
 * What the converter accepts and produces. LibreOffice would guess a file's type from its
 * content, so a ".doc" holding HTML would be imported as a web page and fetch its images. Each
 * input instead names the container signatures it may have and the import filter forced for
 * each, so the bytes are only ever read by the filter their name promises.
 *
 * Ported from `packages/office-converter/src/formats.ts` on `feat-office-suite`, with the formats
 * Pulpo Files imports and previews (`@pulpo/contracts` `DOC_IMPORT_EXTENSIONS`), Windows metafiles,
 * and page images. Apple iWork is left out on purpose: Pulpo does not open it, and every import
 * filter is attack surface.
 */

import { wordFileVersion } from './cfb.js'

export type TargetFormat = 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'png'
export type DocumentFamily = 'text' | 'spreadsheet' | 'presentation' | 'graphic'
export type Signature = 'cfb' | 'zip' | 'rtf' | 'wpd' | 'emf' | 'wmf'

interface InputFormat {
  family: DocumentFamily
  /** The LibreOffice import filter for each container this extension may hold. */
  filters: Partial<Record<Signature, string>>
}

/** Encrypted Office Open XML packages are compound files, so each also accepts `cfb`. */
function ooxml(filter: string) {
  return { zip: filter, cfb: filter } as const
}

export const INPUT_FORMATS = {
  // Word processing. Many ".doc" files written by other programs are really RTF.
  doc: { family: 'text', filters: { cfb: 'MS Word 97', rtf: 'Rich Text Format' } },
  dot: { family: 'text', filters: { cfb: 'MS Word 97 Vorlage', rtf: 'Rich Text Format' } },
  rtf: { family: 'text', filters: { rtf: 'Rich Text Format' } },
  odt: { family: 'text', filters: { zip: 'writer8' } },
  ott: { family: 'text', filters: { zip: 'writer8_template' } },
  wpd: { family: 'text', filters: { wpd: 'WordPerfect' } },
  docx: { family: 'text', filters: ooxml('MS Word 2007 XML') },
  docm: { family: 'text', filters: ooxml('MS Word 2007 XML VBA') },
  dotx: { family: 'text', filters: ooxml('MS Word 2007 XML Template') },
  dotm: { family: 'text', filters: ooxml('MS Word 2007 XML Template') },
  // Spreadsheets.
  xls: { family: 'spreadsheet', filters: { cfb: 'MS Excel 97' } },
  xlt: { family: 'spreadsheet', filters: { cfb: 'MS Excel 97 Vorlage/Template' } },
  ods: { family: 'spreadsheet', filters: { zip: 'calc8' } },
  ots: { family: 'spreadsheet', filters: { zip: 'calc8_template' } },
  xlsx: { family: 'spreadsheet', filters: ooxml('Calc MS Excel 2007 XML') },
  xlsm: { family: 'spreadsheet', filters: ooxml('Calc MS Excel 2007 VBA XML') },
  xltx: { family: 'spreadsheet', filters: ooxml('Calc MS Excel 2007 XML Template') },
  xltm: { family: 'spreadsheet', filters: ooxml('Calc MS Excel 2007 XML Template') },
  xlsb: { family: 'spreadsheet', filters: ooxml('Calc MS Excel 2007 Binary') },
  // Presentations.
  ppt: { family: 'presentation', filters: { cfb: 'MS PowerPoint 97' } },
  pps: { family: 'presentation', filters: { cfb: 'MS PowerPoint 97 AutoPlay' } },
  pot: { family: 'presentation', filters: { cfb: 'MS PowerPoint 97 Vorlage' } },
  odp: { family: 'presentation', filters: { zip: 'impress8' } },
  otp: { family: 'presentation', filters: { zip: 'impress8_template' } },
  pptx: { family: 'presentation', filters: ooxml('Impress MS PowerPoint 2007 XML') },
  pptm: { family: 'presentation', filters: ooxml('Impress MS PowerPoint 2007 XML VBA') },
  potx: { family: 'presentation', filters: ooxml('Impress MS PowerPoint 2007 XML Template') },
  potm: { family: 'presentation', filters: ooxml('Impress MS PowerPoint 2007 XML Template') },
  ppsx: { family: 'presentation', filters: ooxml('Impress MS PowerPoint 2007 XML AutoPlay') },
  ppsm: { family: 'presentation', filters: ooxml('Impress MS PowerPoint 2007 XML AutoPlay') },
  // Windows metafiles found inside Office documents, rasterized for browsers that cannot draw them.
  emf: { family: 'graphic', filters: { emf: 'EMF - MS Windows Metafile' } },
  wmf: { family: 'graphic', filters: { wmf: 'WMF - MS Windows Metafile' } },
} as const satisfies Record<string, InputFormat>

export type InputExtension = keyof typeof INPUT_FORMATS

/** The editable format each document family converts to. */
export const EDITABLE_TARGET: Record<Exclude<DocumentFamily, 'graphic'>, 'docx' | 'xlsx' | 'pptx'> = {
  text: 'docx',
  spreadsheet: 'xlsx',
  presentation: 'pptx',
}

/** `--convert-to` filters; `png` of a document is an image of its first page. */
const EXPORT_FILTERS: Record<DocumentFamily, Partial<Record<TargetFormat, string>>> = {
  text: { docx: 'docx:MS Word 2007 XML', pdf: 'pdf:writer_pdf_Export', png: 'png:writer_png_Export' },
  spreadsheet: { xlsx: 'xlsx:Calc MS Excel 2007 XML', pdf: 'pdf:calc_pdf_Export', png: 'png:calc_png_Export' },
  presentation: { pptx: 'pptx:Impress MS PowerPoint 2007 XML', pdf: 'pdf:impress_pdf_Export', png: 'png:impress_png_Export' },
  graphic: { png: 'png:draw_png_Export' },
}

export const TARGET_CONTENT_TYPES: Record<TargetFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  png: 'image/png',
}

export function isInputExtension(value: string): value is InputExtension {
  return Object.hasOwn(INPUT_FORMATS, value)
}

export function isTargetFormat(value: string): value is TargetFormat {
  return Object.hasOwn(TARGET_CONTENT_TYPES, value)
}

/** The family an input belongs to, or null for unknown extensions. */
export function familyOf(from: string): DocumentFamily | null {
  return isInputExtension(from) ? INPUT_FORMATS[from].family : null
}

/**
 * Whether `from` can become `to`: its family's editable format (never itself; a template, legacy
 * or macro-enabled file becomes the ordinary Office form), PDF, or a PNG of its first page.
 * Metafiles only become PNGs.
 */
export function supportsConversion(from: string, to: string): boolean {
  if (!isInputExtension(from) || !isTargetFormat(to) || from === to) return false
  return Object.hasOwn(EXPORT_FILTERS[INPUT_FORMATS[from].family], to)
}

/** Every supported conversion, for `/v1/formats` and the server's capability check. */
export function supportedConversions(): Array<{ from: InputExtension; to: TargetFormat }> {
  return (Object.keys(INPUT_FORMATS) as InputExtension[]).flatMap((from) =>
    (Object.keys(TARGET_CONTENT_TYPES) as TargetFormat[]).filter((to) => supportsConversion(from, to)).map((to) => ({ from, to })))
}

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

function startsWith(bytes: Uint8Array, prefix: ArrayLike<number>, offset = 0): boolean {
  if (bytes.length < offset + prefix.length) return false
  for (let index = 0; index < prefix.length; index += 1) if (bytes[offset + index] !== prefix[index]) return false
  return true
}

/** The container the bytes are, judged by their first bytes only. */
export function sniffSignature(bytes: Uint8Array): Signature | null {
  if (startsWith(bytes, CFB_MAGIC)) return 'cfb'
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'zip'
  if (startsWith(bytes, [0x7b, 0x5c, 0x72, 0x74, 0x66])) return 'rtf' // {\rtf
  if (startsWith(bytes, [0xff, 0x57, 0x50, 0x43])) return 'wpd' // \xFFWPC
  // EMF: an EMR_HEADER record (type 1) whose signature at offset 40 is " EMF".
  if (startsWith(bytes, [0x01, 0x00, 0x00, 0x00]) && startsWith(bytes, [0x20, 0x45, 0x4d, 0x46], 40)) return 'emf'
  // WMF: the placeable ("Aldus") header, or a bare memory/disk metafile header of version 3.
  if (startsWith(bytes, [0xd7, 0xcd, 0xc6, 0x9a])) return 'wmf'
  if ((startsWith(bytes, [0x01, 0x00, 0x09, 0x00]) || startsWith(bytes, [0x02, 0x00, 0x09, 0x00])) && (bytes[5] === 0x01 || bytes[5] === 0x03) && bytes[4] === 0x00) return 'wmf'
  return null
}

/** Sheets can paginate into thousands of pages; PDFs of them stop here unless asked otherwise. */
export const DEFAULT_SHEET_PAGE_LIMIT = 200
/** No PDF is cut shorter or longer than this through the API. */
export const MAX_PAGE_LIMIT = 10_000
/** Metafile images are rasterized at twice their natural size, capped at this many pixels on the long side. */
export const DEFAULT_MAX_PIXELS = 2048
export const MAX_PIXELS_LIMIT = 4096

export interface ConversionOptions {
  /** PDF only: render at most this many pages (LibreOffice `PageRange`). */
  maxPages?: number
  /** Metafile PNG only: the longest side of the image, in pixels. */
  maxPixels?: number
  /** The limit for spreadsheet PDFs when `maxPages` is not given (default `DEFAULT_SHEET_PAGE_LIMIT`). */
  sheetPageLimit?: number
}

export interface ConversionPlan {
  family: DocumentFamily
  signature: Signature
  /** Passed to `soffice --infilter`. */
  importFilter: string
  /** Passed to `soffice --convert-to`, without filter options (those depend on the content). */
  exportFilter: string
  /** The extension LibreOffice gives the output file. */
  outputExtension: TargetFormat
  /** PDF page limit in force, if any. */
  pageLimit?: number
}

export class UnsupportedConversionError extends Error {
  constructor(readonly code: 'unsupported_conversion' | 'unexpected_content', message: string) {
    super(message)
  }
}

/** The first Word binary format (`nFib`) of Word 97; Word 6 and 95 files are older and need their own filter. */
const WORD_97_FILE_VERSION = 193

/**
 * Word 6 and Word 95 `.doc`/`.dot` files: LibreOffice's Word 97 filter refuses them, so they get the
 * Word 95 filter (which reads Word 6 too). Null for every other file, which keeps its usual filter.
 */
function wordBinaryFilter(from: string, signature: Signature, bytes: Uint8Array): string | null {
  if (signature !== 'cfb' || (from !== 'doc' && from !== 'dot')) return null
  const version = wordFileVersion(bytes)
  if (version === null || version >= WORD_97_FILE_VERSION) return null
  return from === 'dot' ? 'MS Word 95 Vorlage' : 'MS Word 95'
}

/** How to convert these bytes, or why they cannot be converted. */
export function planConversion(from: string, to: string, bytes: Uint8Array, options: ConversionOptions = {}): ConversionPlan {
  if (!supportsConversion(from, to)) throw new UnsupportedConversionError('unsupported_conversion', `Converting .${from.slice(0, 16)} files to .${to.slice(0, 16)} is not supported`)
  const format: InputFormat = INPUT_FORMATS[from as InputExtension]
  const target = to as TargetFormat
  const signature = sniffSignature(bytes)
  const importFilter = signature ? wordBinaryFilter(from, signature, bytes) ?? format.filters[signature] : undefined
  if (!signature || !importFilter) {
    throw new UnsupportedConversionError('unexpected_content', `This file does not contain a .${from} document`)
  }
  const pageLimit = target !== 'pdf' ? undefined : options.maxPages ?? (format.family === 'spreadsheet' ? options.sheetPageLimit ?? DEFAULT_SHEET_PAGE_LIMIT : undefined)
  return {
    family: format.family,
    signature,
    importFilter,
    exportFilter: EXPORT_FILTERS[format.family][target]!,
    outputExtension: target,
    ...pageLimit ? { pageLimit } : {},
  }
}

/** A LibreOffice filter-options value as `--convert-to` reads it (`filter:name:{json}`). */
export function filterOptions(values: Record<string, { type: 'string' | 'long' | 'boolean'; value: string | number | boolean }>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(values).map(([name, entry]) => [name, { type: entry.type, value: String(entry.value) }])))
}
