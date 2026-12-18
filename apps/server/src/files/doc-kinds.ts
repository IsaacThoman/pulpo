import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import { DOC_SCHEMA_VERSION, ydocToMarkdown } from '@pulpo/client-core/doc-schema'
import {
  DOC_KIND_DEFAULT_NAMES,
  DOC_KIND_MIME,
  DOC_KINDS,
  isDocKind,
  liveExtension,
  OFFICE_DOC_KINDS,
  OFFICE_SCHEMA_VERSIONS,
  type DocImportFormat,
  type DocKind,
  type FileExportFormat,
  type OfficeDocKind,
  type OfficeDocKindVersions,
  type OfficeImportIssue,
} from '@pulpo/contracts'
import {
  DOC_ROOT_TYPES,
  DOCUMENT_ROOTS,
  docRootNames,
  PRESENTATION_ROOTS,
  SPREADSHEET_ROOTS,
  updateRootNames,
} from '@pulpo/office/kinds'
import { AppError } from '../lib/errors.js'
import { initialDocState, MAX_DOC_STATE_BYTES } from './doc-state.js'
import { installOfficeCodecs } from './office/codecs/index.js'

/**
 * The kinds of live documents and how the server treats each: one adapter per kind, so routes,
 * sync, compaction, copies, and agent tools never assume Markdown. Format codecs (DOCX, XLSX,
 * PPTX) plug into the Office adapters' optional hooks; until a kind has one, the hook is missing
 * and callers answer `office_codec_unavailable` (501).
 */

/** A binary part an import found (an image, embedded font, or kept Office part), stored as an asset. */
export interface DocImportAsset {
  /** Lowercase hex SHA-256 of `bytes`: how the imported state refers to it. */
  sha256: string
  mimeType: string
  bytes: Uint8Array
  width?: number
  height?: number
}

export interface DocImportContext {
  /** The uploaded file's name, e.g. `Report.docm`. */
  name: string
  /** What the upload is; for converted legacy files, the format it was converted from. */
  format: DocImportFormat
  /** Whether `bytes` came from the conversion service rather than the upload itself. */
  converted: boolean
  /** True during `GET /import-preview`: return warnings/unsupported/summary without building Yjs state or running external per-asset conversions. */
  dryRun?: boolean
  /** Aborted if the caller disconnects or cancels the import. */
  signal?: AbortSignal
}

export interface DocImportResult {
  /** The whole document as one Yjs update, written only to the kind's roots. */
  update: Uint8Array
  warnings: OfficeImportIssue[]
  unsupported: OfficeImportIssue[]
  /** One line about what was found, e.g. "12 pages, 3 tables, 4 images" (English). */
  summary: string
  assets: DocImportAsset[]
}

export interface DocExportContext {
  nodeId: string
  name: string
  /** The concrete format: the kind's own (`docx`, `xlsx`, `pptx`) or another it can write. */
  format: Exclude<FileExportFormat, 'native' | 'pdf'>
  /** Temporary input for a PDF or thumbnail. Embedded Office charts need static images here. */
  forConversion?: boolean
  /** For spreadsheets' CSV: the sheet to write (by name; default the first). */
  sheet?: string
  /** An asset of this document by its SHA-256, or null when it is missing. */
  readAsset(sha256: string): Promise<Uint8Array | null>
}

export interface DocExportResult {
  bytes: Uint8Array
  mimeType: string
  /** With the dot, e.g. `.docx`. */
  extension: string
}

export interface DocApplyContext {
  nodeId: string
  name: string
  readAsset(sha256: string): Promise<Uint8Array | null>
}

export interface DocApplyResult {
  /** The minimal update that makes the document match the file, or null when it already does. */
  update: Uint8Array | null
  assets: DocImportAsset[]
}

export interface DocKindAdapter {
  readonly kind: DocKind
  /** The editor schema version clients must join with (`DocJoinInput.schemaVersion`). */
  readonly schemaVersion: number
  readonly mimeType: string
  readonly defaultName: string
  /** Past this compacted state size a document stops taking edits; also caps one update. */
  readonly maxStateBytes: number
  /** The Yjs root names a document of this kind may hold; updates adding others are invalid. */
  readonly allowedRoots: ReadonlySet<string>
  /** A new, empty document's state. */
  initialState(): Uint8Array
  /** The text projection kept in `file_docs.markdown` (previews, old clients' download, agents). Throws on unreadable state. */
  deriveText(doc: Y.Doc): string
  /**
   * The same projection with work that cannot run synchronously (a spreadsheet's formula values).
   * When present, reads that can wait (agents' `cat`, text exports, `GET /markdown`) use it
   * instead of the stored projection.
   */
  deriveTextAsync?(doc: Y.Doc): Promise<string>
  /** Turns an uploaded file of this kind into the document's state. Pure: stores nothing. */
  importFile?(bytes: Uint8Array, context: DocImportContext): Promise<DocImportResult>
  /** Writes the document as a file. */
  exportFile?(doc: Y.Doc, context: DocExportContext): Promise<DocExportResult>
  /** The smallest change that makes the document match an edited file (agent push). */
  applyFile?(doc: Y.Doc, bytes: Uint8Array, context: DocApplyContext): Promise<DocApplyResult>
  /** The assets (by SHA-256) the document refers to; without it, any mention of a digest counts. */
  referencedAssets?(doc: Y.Doc): Set<string>
}

const MB = 1_000_000

/** The characters of an XML text node, or of every text node below an element, in order. */
function collectXmlText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText, out: string[]): void {
  if (node instanceof Y.XmlText) {
    for (const op of node.toDelta() as Array<{ insert?: unknown }>) if (typeof op.insert === 'string') out.push(op.insert)
    return
  }
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlText || child instanceof Y.XmlElement) collectXmlText(child, out)
  }
}

/** The plain text of each top-level block of a ProseMirror fragment; nested blocks become lines. */
export function xmlFragmentBlocks(fragment: Y.XmlFragment): string[] {
  const blocks: string[] = []
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlText) {
      const parts: string[] = []
      collectXmlText(child, parts)
      blocks.push(parts.join(''))
      continue
    }
    if (!(child instanceof Y.XmlElement)) continue
    const nested = child.toArray()
    // A block whose children are blocks (lists, tables, quotes): one line per inner block.
    if (nested.length && nested.every((inner) => inner instanceof Y.XmlElement)) {
      blocks.push(xmlFragmentBlocks(child as unknown as Y.XmlFragment).join('\n'))
      continue
    }
    const parts: string[] = []
    collectXmlText(child, parts)
    blocks.push(parts.join(''))
  }
  return blocks
}

const joinBlocks = (blocks: string[]) => blocks.map((block) => block.trimEnd()).filter(Boolean).join('\n\n')

/**
 * Interim projections, used until each kind's codec track provides its own (spec §8): a
 * document's paragraphs, a workbook's sheet names, and a presentation's text per slide. Every
 * one is empty for an empty document and never throws on valid state.
 */
function documentText(doc: Y.Doc): string {
  return joinBlocks(xmlFragmentBlocks(doc.getXmlFragment(DOCUMENT_ROOTS.body)))
}

function spreadsheetText(doc: Y.Doc): string {
  const sheets = doc.getMap<unknown>(SPREADSHEET_ROOTS.sheets)
  const lines: string[] = []
  for (const id of doc.getArray<unknown>(SPREADSHEET_ROOTS.sheetOrder).toArray()) {
    const sheet = typeof id === 'string' ? sheets.get(id) : undefined
    const name = sheet instanceof Y.Map ? sheet.get('name') : undefined
    lines.push(`## ${typeof name === 'string' && name ? name : 'Sheet'}`)
  }
  return lines.join('\n\n')
}

/** Every XML fragment's text below a type, in document order. */
function nestedFragmentText(type: unknown, out: string[]): void {
  if (type instanceof Y.XmlFragment) {
    const text = joinBlocks(xmlFragmentBlocks(type))
    if (text) out.push(text)
  } else if (type instanceof Y.Map) {
    for (const key of [...type.keys()].sort()) nestedFragmentText(type.get(key), out)
  } else if (type instanceof Y.Array) {
    for (const item of type.toArray()) nestedFragmentText(item, out)
  }
}

function presentationText(doc: Y.Doc): string {
  const slides = doc.getMap<unknown>(PRESENTATION_ROOTS.slides)
  const ordered = [...slides.entries()].map(([id, slide]) => {
    const order = slide instanceof Y.Map ? slide.get('order') ?? slide.get('index') : undefined
    return { id, slide, order: typeof order === 'string' || typeof order === 'number' ? String(order) : id }
  }).sort((left, right) => left.order < right.order ? -1 : left.order > right.order ? 1 : 0)
  return ordered.map(({ slide }, index) => {
    const parts: string[] = []
    nestedFragmentText(slide, parts)
    return [`## Slide ${index + 1}`, ...parts].join('\n\n')
  }).join('\n\n')
}

/** A new document: one empty paragraph, as the Docs editor's TipTap schema writes it. */
function initialDocumentState(): Uint8Array {
  const doc = new Y.Doc()
  doc.getXmlFragment(DOCUMENT_ROOTS.body).insert(0, [new Y.XmlElement('paragraph')])
  return Y.encodeStateAsUpdate(doc)
}

/**
 * A new workbook: one sheet named Sheet1. The server writes it because `sheetOrder` is a Y.Array,
 * where two editors initialising the same empty workbook at once would add two sheets.
 */
function initialSpreadsheetState(): Uint8Array {
  const doc = new Y.Doc()
  const id = `sheet-${randomUUID()}`
  doc.transact(() => {
    const sheet = new Y.Map<unknown>()
    doc.getMap(SPREADSHEET_ROOTS.sheets).set(id, sheet)
    sheet.set('name', 'Sheet1')
    doc.getArray<string>(SPREADSHEET_ROOTS.sheetOrder).push([id])
  })
  return Y.encodeStateAsUpdate(doc)
}

/**
 * A new presentation starts empty: its theme, master, layouts, and first slide come from the
 * Presentation editor on first open. Every presentation root is a Y.Map, and the editor writes
 * its starting content under fixed keys, so editors that initialise the same deck at once
 * converge on one copy instead of adding a slide each.
 */
function initialPresentationState(): Uint8Array {
  return Y.encodeStateAsUpdate(new Y.Doc())
}

/**
 * The adapters by kind. Each office kind's codec hooks (`importFile`, `exportFile`, `applyFile`,
 * `referencedAssets`) are added by `office/codecs/<kind>.ts`; the record itself is fixed.
 */
export const DOC_KIND_ADAPTERS: Readonly<Record<DocKind, DocKindAdapter>> = Object.freeze({
  markdown: {
    kind: 'markdown',
    schemaVersion: DOC_SCHEMA_VERSION,
    mimeType: DOC_KIND_MIME.markdown,
    defaultName: DOC_KIND_DEFAULT_NAMES.markdown,
    maxStateBytes: MAX_DOC_STATE_BYTES,
    allowedRoots: docRootNames('markdown'),
    initialState: () => initialDocState().state,
    deriveText: (doc: Y.Doc) => ydocToMarkdown(doc),
  },
  document: {
    kind: 'document',
    schemaVersion: OFFICE_SCHEMA_VERSIONS.document,
    mimeType: DOC_KIND_MIME.document,
    defaultName: DOC_KIND_DEFAULT_NAMES.document,
    maxStateBytes: 16 * MB,
    allowedRoots: docRootNames('document'),
    initialState: initialDocumentState,
    deriveText: documentText,
  },
  spreadsheet: {
    kind: 'spreadsheet',
    schemaVersion: OFFICE_SCHEMA_VERSIONS.spreadsheet,
    mimeType: DOC_KIND_MIME.spreadsheet,
    defaultName: DOC_KIND_DEFAULT_NAMES.spreadsheet,
    maxStateBytes: 48 * MB,
    allowedRoots: docRootNames('spreadsheet'),
    initialState: initialSpreadsheetState,
    deriveText: spreadsheetText,
  },
  presentation: {
    kind: 'presentation',
    schemaVersion: OFFICE_SCHEMA_VERSIONS.presentation,
    mimeType: DOC_KIND_MIME.presentation,
    defaultName: DOC_KIND_DEFAULT_NAMES.presentation,
    maxStateBytes: 16 * MB,
    allowedRoots: docRootNames('presentation'),
    initialState: initialPresentationState,
    deriveText: presentationText,
  },
} satisfies Record<DocKind, DocKindAdapter>)

installOfficeCodecs(DOC_KIND_ADAPTERS)

/** The largest update any kind takes; the socket's buffer and per-message checks use it. */
export const MAX_DOC_UPDATE_BYTES_ANY_KIND = Math.max(...DOC_KINDS.map((kind) => DOC_KIND_ADAPTERS[kind].maxStateBytes))

export function docAdapter(kind: DocKind): DocKindAdapter {
  return DOC_KIND_ADAPTERS[kind]
}

/** A node's document kind: null for anything that is not a live document. */
export function docKindOf(row: { kind: string; docKind?: string | null }): DocKind | null {
  if (row.kind !== 'doc') return null
  // An unknown stored value cannot come from this binary (the check constraint lists the kinds);
  // treating it as Markdown would let the Markdown editor overwrite it, so fail loudly instead.
  if (row.docKind == null) return 'markdown'
  if (isDocKind(row.docKind) && row.docKind !== 'markdown') return row.docKind
  throw new AppError(500, 'file_doc_kind_unknown', 'This document is of a kind this server does not know', 'server_error')
}

/** The stored `file_nodes.doc_kind`: Markdown stays null, so binaries from before kinds keep working. */
export function storedDocKind(kind: DocKind): OfficeDocKind | null {
  return kind === 'markdown' ? null : kind
}

export function adapterOf(row: { kind: string; docKind?: string | null }): DocKindAdapter {
  const kind = docKindOf(row)
  if (!kind) throw new AppError(400, 'file_not_doc', 'This item is not a live document')
  return DOC_KIND_ADAPTERS[kind]
}

export const officeCodecUnavailable = (kind: DocKind, action: 'import' | 'export' | 'apply') => new AppError(
  501,
  'office_codec_unavailable',
  `${action === 'import' ? 'Importing' : action === 'export' ? 'Exporting' : 'Updating'} ${KIND_NOUNS[kind]} files is not available on this server yet`,
  'server_error',
)

const KIND_NOUNS: Readonly<Record<DocKind, string>> = Object.freeze({
  markdown: 'Markdown',
  document: `${liveExtension('document')} document`,
  spreadsheet: `${liveExtension('spreadsheet')} spreadsheet`,
  presentation: `${liveExtension('presentation')} presentation`,
})

/** How people and agents call a kind, e.g. "Markdown document" or "live spreadsheet (.xlsx)". */
export function docKindLabel(kind: DocKind): string {
  return kind === 'markdown' ? 'Markdown document' : `live ${kind} (${liveExtension(kind)})`
}

/** A live Office document keeps its kind's extension; renaming it to another is refused. */
export const docExtensionLocked = (kind: DocKind) => new AppError(
  400,
  'file_doc_extension',
  `Live ${kind}s keep their ${liveExtension(kind)} extension; download one to save it in another format`,
  'invalid_request_error',
  'name',
)

/**
 * Throws `invalid_update` unless `update` is a Yjs update that writes only to `kind`'s roots.
 * Items placed next to existing ones inherit their root, so checking the roots an update names
 * covers everything it can add.
 */
export function assertUpdateRoots(kind: DocKind, update: Uint8Array): void {
  let roots: Set<string>
  try {
    roots = updateRootNames(update)
  } catch {
    throw invalidUpdate()
  }
  const allowed = DOC_KIND_ADAPTERS[kind].allowedRoots
  for (const root of roots) if (!allowed.has(root)) throw invalidUpdate()
}

const invalidUpdate = () => new AppError(400, 'invalid_update', 'The document update is invalid')

/**
 * The kinds whose roots hold everything a stored state writes to: every kind for an empty state,
 * none for one mixing kinds or holding unknown roots (or bytes that are not a state). Guards the
 * paths that read a document as Markdown and drop its state against a mislabelled Office document,
 * which a binary from before document kinds can leave behind (its copies lose `doc_kind`).
 */
export function stateDocKinds(state: Uint8Array): DocKind[] {
  let roots: Set<string>
  try {
    roots = updateRootNames(state)
  } catch {
    return []
  }
  return DOC_KINDS.filter((kind) => [...roots].every((root) => DOC_KIND_ADAPTERS[kind].allowedRoots.has(root)))
}

/** Refuses to turn a document whose state is not Markdown into a Markdown file. */
export const docStateNotMarkdown = () => new AppError(
  409,
  'file_doc_kind_mismatch',
  'This document holds content Markdown cannot represent, so it was not changed',
)

/** A Y.Doc holding `state`. */
export function ydocFromState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, state)
  return doc
}

/** The kind's text projection, or `fallback` when the state cannot be projected. */
export function deriveDocText(kind: DocKind, doc: Y.Doc, fallback = ''): string {
  try {
    return DOC_KIND_ADAPTERS[kind].deriveText(doc)
  } catch {
    return fallback
  }
}

/**
 * The asset digests among `candidates` a document refers to. Kinds without their own listing
 * count any mention of a digest anywhere in their roots, which errs on keeping assets.
 */
export function referencedAssetDigests(kind: DocKind, doc: Y.Doc, candidates: Iterable<string>): Set<string> {
  const adapter = DOC_KIND_ADAPTERS[kind]
  const wanted = new Set(candidates)
  if (adapter.referencedAssets) return new Set([...adapter.referencedAssets(doc)].filter((digest) => wanted.has(digest)))
  const text = Object.entries(DOC_ROOT_TYPES[kind]).map(([name, type]) => {
    const root = type === 'map' ? doc.getMap(name) : type === 'array' ? doc.getArray(name) : type === 'text' ? doc.getText(name) : doc.getXmlFragment(name)
    const json: unknown = root.toJSON()
    return typeof json === 'string' ? json : JSON.stringify(json)
  }).join('\n')
  return new Set([...wanted].filter((digest) => text.includes(digest)))
}

/**
 * The Office kinds this server hosts with each one's schema version, as capabilities report them
 * (`/api/auth/settings` and the mobile config). Clients offer a kind only when their editor
 * speaks the same version.
 */
export function hostedOfficeDocKinds(): Required<OfficeDocKindVersions> {
  return Object.fromEntries(OFFICE_DOC_KINDS.map((kind) => [kind, DOC_KIND_ADAPTERS[kind].schemaVersion])) as Required<OfficeDocKindVersions>
}
