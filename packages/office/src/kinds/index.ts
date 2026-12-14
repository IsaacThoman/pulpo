/**
 * Document kinds and how each lays out its Y.Doc: root names, the Yjs type of each root, and a
 * `hasContent` probe. Depends only on Yjs and the zod-free contracts module, so the server, the
 * web editors, WebView pages, and the mobile app can all import it.
 *
 * Every kind owns its root names: none is shared between kinds, and no Office kind uses
 * Markdown's `default`. That keeps a stray update from another kind's editor from being read as
 * content, and lets the server reject updates that create roots a kind does not have.
 */
import * as Y from 'yjs'
import { OFFICE_SCHEMA_VERSIONS, type DocKind, type OfficeDocKind } from '@pulpo/contracts/doc-kinds'

export * from '@pulpo/contracts/doc-kinds'

export type DocRootType = 'map' | 'array' | 'xmlFragment' | 'text'

/** Markdown: TipTap Collaboration's default field (`DOC_FRAGMENT_NAME` in client-core). */
export const MARKDOWN_ROOTS = Object.freeze({
  body: 'default',
} as const)

/**
 * Word-processor documents. The body is a ProseMirror document (Docs schema); side tables live in
 * maps so that, for example, editing a style and typing in the body never conflict.
 */
export const DOCUMENT_ROOTS = Object.freeze({
  /** `Y.XmlFragment`: the body, bound by TipTap Collaboration (`field: 'body'`). */
  body: 'body',
  /** `Y.Map`: document settings and properties (page setup is per section, in `docSections`). */
  meta: 'docMeta',
  /** `Y.Map`: sections by id (`default`, then the id on each `sectionBreak`): page size, margins, columns, header links. */
  sections: 'docSections',
  /** `Y.Map`: named paragraph, character, and table styles, and document defaults. */
  styles: 'docStyles',
  /** `Y.Map`: list (numbering) definitions by list id. */
  lists: 'docLists',
  /** `Y.Map`: comments and replies by id; each a `Y.Map` (plain text; replies name their thread in `parentId`). */
  comments: 'docComments',
  /** `Y.Map`: footnotes and endnotes by id; each a `Y.XmlFragment`. */
  notes: 'docNotes',
  /** `Y.Map`: header and footer bodies by id; each a `Y.XmlFragment`. */
  headers: 'docHeaders',
} as const)

/**
 * Workbooks. Sheets are kept in a map by stable id (with their cells, formats, row and column
 * data nested in it) and ordered by `sheetOrder`.
 */
export const SPREADSHEET_ROOTS = Object.freeze({
  /** `Y.Map`: workbook properties (active sheet, calculation settings, defined names). */
  workbook: 'workbook',
  /** `Y.Array<string>`: sheet ids in tab order. */
  sheetOrder: 'sheetOrder',
  /** `Y.Map`: sheets by id; each a `Y.Map`. */
  sheets: 'sheets',
  /** `Y.Map`: cell styles by content-addressed id. */
  styles: 'sheetStyles',
} as const)

/**
 * Presentations, in PowerPoint's own structure: slides refer to layouts, layouts to masters,
 * masters to themes. Slides are ordered by fractional index keys inside each slide map.
 */
export const PRESENTATION_ROOTS = Object.freeze({
  /** `Y.Map`: slide size, default text style, and properties. */
  deck: 'deck',
  /** `Y.Map`: themes by id. */
  themes: 'deckThemes',
  /** `Y.Map`: slide masters by id. */
  masters: 'deckMasters',
  /** `Y.Map`: slide layouts by id. */
  layouts: 'deckLayouts',
  /** `Y.Map`: slides by id; each a `Y.Map` with its elements and speaker notes. */
  slides: 'slides',
} as const)

/** Each kind's roots and their Yjs types. */
export const DOC_ROOT_TYPES: Readonly<Record<DocKind, Readonly<Record<string, DocRootType>>>> = Object.freeze({
  markdown: Object.freeze({ [MARKDOWN_ROOTS.body]: 'xmlFragment' }),
  document: Object.freeze({
    [DOCUMENT_ROOTS.body]: 'xmlFragment',
    [DOCUMENT_ROOTS.meta]: 'map',
    [DOCUMENT_ROOTS.sections]: 'map',
    [DOCUMENT_ROOTS.styles]: 'map',
    [DOCUMENT_ROOTS.lists]: 'map',
    [DOCUMENT_ROOTS.comments]: 'map',
    [DOCUMENT_ROOTS.notes]: 'map',
    [DOCUMENT_ROOTS.headers]: 'map',
  }),
  spreadsheet: Object.freeze({
    [SPREADSHEET_ROOTS.workbook]: 'map',
    [SPREADSHEET_ROOTS.sheetOrder]: 'array',
    [SPREADSHEET_ROOTS.sheets]: 'map',
    [SPREADSHEET_ROOTS.styles]: 'map',
  }),
  presentation: Object.freeze({
    [PRESENTATION_ROOTS.deck]: 'map',
    [PRESENTATION_ROOTS.themes]: 'map',
    [PRESENTATION_ROOTS.masters]: 'map',
    [PRESENTATION_ROOTS.layouts]: 'map',
    [PRESENTATION_ROOTS.slides]: 'map',
  }),
})

const ROOT_NAMES: Readonly<Record<DocKind, ReadonlySet<string>>> = Object.freeze({
  markdown: new Set(Object.keys(DOC_ROOT_TYPES.markdown)),
  document: new Set(Object.keys(DOC_ROOT_TYPES.document)),
  spreadsheet: new Set(Object.keys(DOC_ROOT_TYPES.spreadsheet)),
  presentation: new Set(Object.keys(DOC_ROOT_TYPES.presentation)),
})

/** The root names a document of `kind` may contain; updates adding any other root are invalid. */
export function docRootNames(kind: DocKind): ReadonlySet<string> {
  return ROOT_NAMES[kind]
}

export function documentHasContent(doc: Y.Doc): boolean {
  return doc.getXmlFragment(DOCUMENT_ROOTS.body).length > 0
}

/** A workbook always has at least one sheet once it has been created or imported. */
export function spreadsheetHasContent(doc: Y.Doc): boolean {
  return doc.getArray(SPREADSHEET_ROOTS.sheetOrder).length > 0
}

/** A presentation has content once it has a slide, or the deck setup an import or creation writes. */
export function presentationHasContent(doc: Y.Doc): boolean {
  return doc.getMap(PRESENTATION_ROOTS.slides).size > 0 || doc.getMap(PRESENTATION_ROOTS.deck).size > 0
}

export function markdownHasContent(doc: Y.Doc): boolean {
  return doc.getXmlFragment(MARKDOWN_ROOTS.body).length > 0
}

const HAS_CONTENT: Readonly<Record<DocKind, (doc: Y.Doc) => boolean>> = Object.freeze({
  markdown: markdownHasContent,
  document: documentHasContent,
  spreadsheet: spreadsheetHasContent,
  presentation: presentationHasContent,
})

/**
 * Whether the document holds content of its kind. Reads only the kind's own roots and never emits
 * an update (defining a root type is local to the replica).
 */
export function docHasContent(kind: DocKind, doc: Y.Doc): boolean {
  return HAS_CONTENT[kind](doc)
}

/**
 * An Office kind's layout for `@pulpo/client-core/doc-sync` (`DocLayout`): pass it as `layout`
 * when opening a session. Markdown's is client-core's `MARKDOWN_LAYOUT`.
 */
export interface OfficeDocLayout {
  readonly kind: OfficeDocKind
  readonly schemaVersion: number
  hasContent(doc: Y.Doc): boolean
}

export const OFFICE_LAYOUTS: Readonly<Record<OfficeDocKind, OfficeDocLayout>> = Object.freeze({
  document: Object.freeze({ kind: 'document', schemaVersion: OFFICE_SCHEMA_VERSIONS.document, hasContent: documentHasContent }),
  spreadsheet: Object.freeze({ kind: 'spreadsheet', schemaVersion: OFFICE_SCHEMA_VERSIONS.spreadsheet, hasContent: spreadsheetHasContent }),
  presentation: Object.freeze({ kind: 'presentation', schemaVersion: OFFICE_SCHEMA_VERSIONS.presentation, hasContent: presentationHasContent }),
})

/**
 * The root types a Yjs update creates or writes to directly. Nested types are reached through
 * their root, and items positioned relative to others inherit those items' root, so these are all
 * the roots an update can add. Throws on bytes that are not a Yjs (v1) update.
 */
export function updateRootNames(update: Uint8Array): Set<string> {
  const names = new Set<string>()
  for (const struct of Y.decodeUpdate(update).structs) {
    if (struct instanceof Y.Item && typeof struct.parent === 'string') names.add(struct.parent)
  }
  return names
}

/** Roots an update writes that a document of `kind` does not have; empty when the update is fine. */
export function foreignRootNames(kind: DocKind, update: Uint8Array): string[] {
  const allowed = ROOT_NAMES[kind]
  return [...updateRootNames(update)].filter((name) => !allowed.has(name)).sort()
}
