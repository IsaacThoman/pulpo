/**
 * Live document kinds, their names, and the uploads that can become them.
 *
 * Zod-free on purpose: WebView bundles and other size-sensitive code import this module through
 * `@pulpo/contracts/doc-kinds` without pulling in the schema library.
 */

/**
 * Kinds of live (collaborative) document. Every one is a `doc` node; `markdown` is the original
 * kind, and the API omits `docKind` (or sends null) for it.
 */
export const DOC_KINDS = ['markdown', 'document', 'spreadsheet', 'presentation'] as const
export type DocKind = typeof DOC_KINDS[number]

/** The kinds stored as Office files: a word processor document, a workbook, and a deck. */
export const OFFICE_DOC_KINDS = ['document', 'spreadsheet', 'presentation'] as const
export type OfficeDocKind = typeof OFFICE_DOC_KINDS[number]

export function isDocKind(value: unknown): value is DocKind {
  return typeof value === 'string' && (DOC_KINDS as readonly string[]).includes(value)
}

export function isOfficeDocKind(value: unknown): value is OfficeDocKind {
  return typeof value === 'string' && (OFFICE_DOC_KINDS as readonly string[]).includes(value)
}

/**
 * The Yjs schema version each Office kind's editors speak. Ranges are disjoint from each other and
 * from Markdown's (`DOC_SCHEMA_VERSION`, a small number), so a server or client that compares
 * versions without knowing about kinds can never accept a join for the wrong kind. Bump within the
 * kind's own hundred.
 */
export const OFFICE_SCHEMA_VERSIONS: Readonly<Record<OfficeDocKind, number>> = Object.freeze({
  document: 101,
  spreadsheet: 201,
  presentation: 301,
})

/** Extensions a live document of each kind may have; the first is the one new documents get. */
const LIVE_EXTENSIONS: Readonly<Record<DocKind, readonly string[]>> = Object.freeze({
  markdown: ['.md', '.markdown'],
  document: ['.docx'],
  spreadsheet: ['.xlsx'],
  presentation: ['.pptx'],
})

export const DOC_KIND_MIME: Readonly<Record<DocKind, string>> = Object.freeze({
  markdown: 'text/markdown',
  document: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  spreadsheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  presentation: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
})

/** Names new documents get when the request names none. */
export const DOC_KIND_DEFAULT_NAMES: Readonly<Record<DocKind, string>> = Object.freeze({
  markdown: 'Untitled.md',
  document: 'Untitled document.docx',
  spreadsheet: 'Untitled spreadsheet.xlsx',
  presentation: 'Untitled presentation.pptx',
})

/** The extension, with its dot, that new documents of a kind get (and imports are renamed to). */
export function liveExtension(kind: DocKind): string {
  return LIVE_EXTENSIONS[kind][0]!
}

/** Every extension a live document of the kind may keep. */
export function liveExtensions(kind: DocKind): readonly string[] {
  return LIVE_EXTENSIONS[kind]
}

/**
 * A name's lowercase extension with its dot (letters and digits after the last dot), or '' when it
 * has none. Like `isMarkdownName`, a name that is only an extension (".md") counts as having one.
 */
export function fileExtension(name: string): string {
  return /\.[a-z0-9]{1,16}$/i.exec(name)?.[0].toLowerCase() ?? ''
}

/** The kind of live document a name can hold, or null for names that stay ordinary files. */
export function docKindForName(name: string): DocKind | null {
  const extension = fileExtension(name)
  if (!extension) return null
  for (const kind of DOC_KINDS) if (LIVE_EXTENSIONS[kind].includes(extension)) return kind
  return null
}

/** Whether a live document of `kind` may carry this name (its extension is one of the kind's). */
export function isLiveNameForKind(name: string, kind: DocKind): boolean {
  return LIVE_EXTENSIONS[kind].includes(fileExtension(name))
}

/** An uploaded file format that Edit can turn into a live document. */
export interface DocImportFormat {
  /** Lowercase, with its dot. */
  extension: string
  kind: OfficeDocKind
  /**
   * Legacy, OpenDocument, and other formats go through the conversion service (LibreOffice) to
   * the kind's Office format first; without one configured they can be previewed only if a
   * rendition exists, and cannot be edited.
   */
  needsConverter: boolean
  /** Macro-enabled Office formats: importing removes the macros. */
  macroEnabled: boolean
  /** Templates (.dotx, .xltx, .potx and their legacy and macro-enabled forms). */
  template: boolean
  /** Delimited text (.csv, .tsv): one sheet of values, no formatting or formulas. */
  delimited: boolean
}

function importFormats(kind: OfficeDocKind, entries: Array<[extension: string, flags?: Partial<Omit<DocImportFormat, 'extension' | 'kind'>>]>): DocImportFormat[] {
  return entries.map(([extension, flags]) => Object.freeze({
    extension, kind, needsConverter: false, macroEnabled: false, template: false, delimited: false, ...flags,
  }))
}

const CONVERTED = { needsConverter: true } as const
const TEMPLATE = { template: true } as const
const MACROS = { macroEnabled: true } as const

/**
 * Apple iWork files (.pages, .numbers, .key) are deliberately absent: LibreOffice imports them
 * with too little fidelity to edit, so they stay ordinary files.
 */
const IMPORT_FORMATS: ReadonlyMap<string, DocImportFormat> = new Map([
  ...importFormats('document', [
    ['.docx'], ['.docm', MACROS], ['.dotx', TEMPLATE], ['.dotm', { ...TEMPLATE, ...MACROS }],
    ['.doc', CONVERTED], ['.dot', { ...CONVERTED, ...TEMPLATE }], ['.odt', CONVERTED], ['.rtf', CONVERTED], ['.wpd', CONVERTED],
  ]),
  ...importFormats('spreadsheet', [
    ['.xlsx'], ['.xlsm', MACROS], ['.xltx', TEMPLATE], ['.xltm', { ...TEMPLATE, ...MACROS }],
    ['.csv', { delimited: true }], ['.tsv', { delimited: true }],
    ['.xls', CONVERTED], ['.xlt', { ...CONVERTED, ...TEMPLATE }], ['.xlsb', CONVERTED], ['.ods', CONVERTED],
  ]),
  ...importFormats('presentation', [
    ['.pptx'], ['.pptm', MACROS], ['.potx', TEMPLATE], ['.potm', { ...TEMPLATE, ...MACROS }],
    ['.ppsx'], ['.ppsm', MACROS],
    ['.ppt', CONVERTED], ['.pot', { ...CONVERTED, ...TEMPLATE }], ['.pps', CONVERTED], ['.odp', CONVERTED],
  ]),
].map((format) => [format.extension, format]))

/** Every extension Edit can import, lowercase with its dot. */
export const DOC_IMPORT_EXTENSIONS: readonly string[] = Object.freeze([...IMPORT_FORMATS.keys()])

/** How an uploaded file would be imported by Edit, or null if it cannot become a live document. */
export function importFormatForName(name: string): DocImportFormat | null {
  return IMPORT_FORMATS.get(fileExtension(name)) ?? null
}

/**
 * The Office kind an uploaded file can become with Edit, or null. Markdown uploads are not listed
 * here; `isMarkdownName` covers them, as before.
 */
export function importKindForName(name: string): OfficeDocKind | null {
  return importFormatForName(name)?.kind ?? null
}

/** Whether importing this upload needs the conversion service (legacy and OpenDocument formats). */
export function needsConverter(name: string): boolean {
  return importFormatForName(name)?.needsConverter ?? false
}

const FILE_NAME_MAX_CODE_POINTS = 255

/**
 * The name a document of `kind` gets from `name`: unchanged when it already has one of the kind's
 * extensions, otherwise with a known document or import extension swapped for the kind's live one
 * (`Report.doc` → `Report.docx`, `data.csv` → `data.xlsx`) or the live extension appended. The base
 * is shortened if needed so the result stays within the file name limit.
 */
export function liveNameFor(kind: DocKind, name: string): string {
  if (isLiveNameForKind(name, kind)) return name
  const extension = fileExtension(name)
  const known = extension !== '' && (IMPORT_FORMATS.has(extension) || docKindForName(name) !== null)
  const base = known ? name.slice(0, name.length - extension.length) : name
  const target = liveExtension(kind)
  const points = [...base]
  const room = FILE_NAME_MAX_CODE_POINTS - target.length
  return (points.length > room ? points.slice(0, room).join('') : base) + target
}

/**
 * Formats a live document can be downloaded as. `native` is the kind's own file (.md, .docx,
 * .xlsx, .pptx); `csv` exports one sheet.
 */
export const FILE_EXPORT_FORMATS = ['native', 'pdf', 'docx', 'xlsx', 'pptx', 'csv', 'md', 'txt', 'html'] as const
export type FileExportFormat = typeof FILE_EXPORT_FORMATS[number]

const EXPORT_FORMATS_BY_KIND: Readonly<Record<DocKind, readonly FileExportFormat[]>> = Object.freeze({
  markdown: ['native', 'md', 'txt'],
  document: ['native', 'pdf', 'docx', 'md', 'txt', 'html'],
  spreadsheet: ['native', 'pdf', 'xlsx', 'csv'],
  presentation: ['native', 'pdf', 'pptx', 'txt'],
})

/** Download formats a live document of `kind` offers, its own format first. */
export function exportFormatsForKind(kind: DocKind): readonly FileExportFormat[] {
  return EXPORT_FORMATS_BY_KIND[kind]
}

/** File extension and MIME type of each concrete export format. */
export const EXPORT_FORMAT_FILES: Readonly<Record<Exclude<FileExportFormat, 'native'>, { extension: string; mimeType: string }>> = Object.freeze({
  pdf: { extension: '.pdf', mimeType: 'application/pdf' },
  docx: { extension: '.docx', mimeType: DOC_KIND_MIME.document },
  xlsx: { extension: '.xlsx', mimeType: DOC_KIND_MIME.spreadsheet },
  pptx: { extension: '.pptx', mimeType: DOC_KIND_MIME.presentation },
  csv: { extension: '.csv', mimeType: 'text/csv' },
  md: { extension: '.md', mimeType: 'text/markdown' },
  txt: { extension: '.txt', mimeType: 'text/plain' },
  html: { extension: '.html', mimeType: 'text/html' },
})

/** The concrete format `native` stands for. */
export function nativeExportFormat(kind: DocKind): Exclude<FileExportFormat, 'native'> {
  switch (kind) {
    case 'markdown': return 'md'
    case 'document': return 'docx'
    case 'spreadsheet': return 'xlsx'
    case 'presentation': return 'pptx'
  }
}

/** The download name for a live document exported as `format`: its base name with that format's extension. */
export function exportFileName(name: string, kind: DocKind, format: FileExportFormat): string {
  const concrete = format === 'native' ? nativeExportFormat(kind) : format
  if (concrete === nativeExportFormat(kind) && isLiveNameForKind(name, kind)) return name
  const extension = fileExtension(name)
  const base = isLiveNameForKind(name, kind) && extension ? name.slice(0, name.length - extension.length) : name
  return base + EXPORT_FORMAT_FILES[concrete].extension
}
