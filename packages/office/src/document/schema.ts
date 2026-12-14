/**
 * The Docs schema: the ProseMirror/TipTap document of a live word-processor document (`.docx`),
 * bound to the `body` Y.XmlFragment (and the same schema for header, footer, and note
 * fragments). It is Word-shaped and separate from the Markdown schema:
 *
 * - **One paragraph type.** Headings, Title, Subtitle, and Quote are paragraph *styles*
 *   (`styleId`), not node types, so changing a paragraph's style is an attribute change. y-prosemirror
 *   has no "set node type": it deletes and re-inserts, which would lose a collaborator's
 *   concurrent typing in that paragraph.
 * - **Flat lists.** List membership is `listId` + `listLevel` on paragraphs; definitions live in
 *   `docLists` and numbers are computed (`lists.ts`), never stored. Indenting is an attribute
 *   change, so it merges with concurrent typing (nested list nodes would lose it).
 * - **Flat scalar attributes.** Yjs attributes are last-writer-wins per key, so paragraph
 *   geometry is one key per property; two people changing different properties both win.
 * - **Side state is outside the fragment** (`DOCUMENT_ROOTS`): styles, lists, sections, comment
 *   threads, note bodies, and header/footer bodies.
 * - **Suggestions use the Markdown schema's names** (`suggestionInsert`/`suggestionDelete` marks
 *   with `{ id, changeId }`, the `suggestion` block attribute), so client-core's review code
 *   (`listSuggestions`, `resolveSuggestions`, `docView`) works on these documents unchanged.
 *
 * Units: paragraph and page lengths are points; image sizes and table column widths are CSS
 * pixels (what TipTap's resizers write); font sizes are points; colours are `#rrggbb`.
 *
 * Bump `OFFICE_SCHEMA_VERSIONS.document` (contracts) whenever a node, mark, or attribute changes:
 * clients with an older schema silently drop what they cannot represent.
 */
import { Extension, Mark, Node, getSchema, mergeAttributes, type AnyExtension, type Attribute } from '@tiptap/core'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { TextAlign } from '@tiptap/extension-text-align'
import { TextStyle } from '@tiptap/extension-text-style'
import type { Schema } from '@tiptap/pm/model'
import StarterKit from '@tiptap/starter-kit'
import { OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts/doc-kinds'
import { cssLengthToPoints, fontFamilyCss, isRecord, normalizeColor, readJsonAttribute } from './css.js'
import {
  PARAGRAPH_PROP_NORMALIZERS,
  RUN_PROP_NORMALIZERS,
  TEXT_ALIGNS,
  UNDERLINE_VARIANTS,
  normalizeBorders,
  normalizeRunProps,
  type BorderSet,
  type LineSpacingRule,
} from './format.js'

/** The editor schema version clients join with; the server refuses others. */
export const DOCUMENT_SCHEMA_VERSION = OFFICE_SCHEMA_VERSIONS.document

export const DOCUMENT_NODES = Object.freeze({
  doc: 'doc',
  paragraph: 'paragraph',
  text: 'text',
  hardBreak: 'hardBreak',
  horizontalRule: 'horizontalRule',
  codeBlock: 'codeBlock',
  table: 'table',
  tableRow: 'tableRow',
  tableCell: 'tableCell',
  tableHeader: 'tableHeader',
  image: 'image',
  pageBreak: 'pageBreak',
  sectionBreak: 'sectionBreak',
  tableOfContents: 'tableOfContents',
  noteRef: 'noteRef',
  field: 'field',
  inlineMath: 'inlineMath',
  blockMath: 'blockMath',
  preservedInline: 'preservedInline',
  preservedBlock: 'preservedBlock',
} as const)

export const DOCUMENT_MARKS = Object.freeze({
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  strike: 'strike',
  subscript: 'subscript',
  superscript: 'superscript',
  textStyle: 'textStyle',
  highlight: 'highlight',
  link: 'link',
  comment: 'comment',
  suggestionInsert: 'suggestionInsert',
  suggestionDelete: 'suggestionDelete',
  suggestionFormat: 'suggestionFormat',
} as const)

/** Same names as client-core's Markdown suggestions (`doc-schema/suggestions.ts`). */
export const SUGGESTION_INSERT_MARK = DOCUMENT_MARKS.suggestionInsert
export const SUGGESTION_DELETE_MARK = DOCUMENT_MARKS.suggestionDelete
export const SUGGESTION_FORMAT_MARK = DOCUMENT_MARKS.suggestionFormat
export const SUGGESTION_BLOCK_ATTR = 'suggestion'

/** Built-in heading style ids; paragraphs with these render as `<h1>`…`<h6>`. */
export const HEADING_STYLE_IDS = Object.freeze(['Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6'] as const)

/** 1-6 for a built-in heading style id, else null. */
export function headingLevelOfStyle(styleId: unknown): number | null {
  const index = (HEADING_STYLE_IDS as readonly unknown[]).indexOf(styleId)
  return index < 0 ? null : index + 1
}

/** CSS line-height of Word's "single" spacing relative to the font size (Arial/Times ≈ 1.15). */
export const SINGLE_LINE_HEIGHT = 1.15

/** Top-level-only blocks (the body, not table cells, headers, or notes). */
const BODY_BLOCK_GROUP = 'bodyBlock'

const SHA256 = /^[0-9a-f]{64}$/
const sha256 = (value: unknown): string | null => typeof value === 'string' && SHA256.test(value) ? value : null
const str = (max: number) => (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= max ? value : null
const oneOf = <T extends string>(values: readonly T[]) => (value: unknown): T | null =>
  typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : null
const bool = (value: unknown): boolean | null => value === true || value === 'true' ? true : value === false || value === 'false' ? false : null
const positiveNumber = (value: unknown): number | null => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) && number > 0 && number < 100_000 ? Math.round(number * 100) / 100 : null
}
const intIn = (min: number, max: number) => (value: unknown): number | null => {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number >= min && number <= max ? number : null
}
const kebab = (name: string) => name.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)

interface AttrOptions {
  /** Validates a stored or parsed value; null drops it. */
  normalize: (value: unknown) => unknown
  /** CSS for the rendered element, from the normalized value. */
  css?: (value: never, attrs: Record<string, unknown>) => string | null
  /** Read and write the HTML attribute as JSON (objects and arrays). */
  json?: boolean
  /** The HTML attribute (default `data-<kebab-name>`). */
  html?: string
  /** A fallback read from the element's own CSS (pasted HTML). */
  parseCss?: (element: HTMLElement) => unknown
  keepOnSplit?: boolean
}

/**
 * An attribute that defaults to null, renders as a `data-*` attribute (plus validated CSS), and
 * parses back from it, so copy and paste inside Pulpo keeps every value.
 */
function attr(name: string, options: AttrOptions): Attribute {
  const html = options.html ?? `data-${kebab(name)}`
  return {
    default: null,
    keepOnSplit: options.keepOnSplit ?? true,
    parseHTML: (element) => {
      const raw = options.json ? readJsonAttribute(element, html) : element.getAttribute(html)
      const value = raw == null ? null : options.normalize(raw)
      if (value != null || !options.parseCss) return value ?? null
      return options.normalize(options.parseCss(element)) ?? null
    },
    renderHTML: (attrs) => {
      const value = options.normalize(attrs[name])
      if (value == null) return {}
      const rendered: Record<string, string> = { [html]: typeof value === 'string' ? value : JSON.stringify(value) }
      const css = options.css?.(value as never, attrs)
      if (css) rendered.style = css
      return rendered
    },
  }
}

/** The CSS of a set of borders (top/right/bottom/left only). */
function bordersCss(borders: BorderSet): string | null {
  const parts: string[] = []
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const border = borders[side]
    if (!border) continue
    const style = border.style === 'none' ? 'none' : border.style === 'double' ? 'double' : border.style === 'dotted' ? 'dotted' : border.style === 'dashed' || border.style === 'dotDash' ? 'dashed' : 'solid'
    parts.push(`border-${side}: ${border.style === 'none' ? 'none' : `${border.width}pt ${style} ${border.color ?? 'currentColor'}`}`)
  }
  return parts.length ? parts.join('; ') : null
}

function lineHeightCss(value: number, attrs: Record<string, unknown>): string {
  const rule = PARAGRAPH_PROP_NORMALIZERS.lineSpacingRule(attrs.lineSpacingRule) as LineSpacingRule | null
  return rule === 'exact' || rule === 'atLeast'
    ? `line-height: ${value}pt`
    : `line-height: ${Math.round(value * SINGLE_LINE_HEIGHT * 1000) / 1000}`
}

/** Google Docs writes its spacing presets (1, 1.15, 1.5, 2) as 1.2 × the value. */
const GOOGLE_LINE_HEIGHT = 1.2
const SPACING_PRESETS = [1, 1.15, 1.5, 2]

function lineHeightFromCss(element: HTMLElement): number | null {
  const value = element.style.lineHeight
  if (!value || value === 'normal') return null
  const multiple = Number(value)
  if (!Number.isFinite(multiple) || multiple <= 0) return null
  const preset = SPACING_PRESETS.find((spacing) => Math.abs(spacing * GOOGLE_LINE_HEIGHT - multiple) < 0.006)
  return preset ?? Math.round(multiple / SINGLE_LINE_HEIGHT * 100) / 100
}

const PARAGRAPH_NODE_ATTRS = (): Record<string, Attribute> => ({
  styleId: attr('styleId', { normalize: str(200) }),
  indentLeft: attr('indentLeft', { normalize: PARAGRAPH_PROP_NORMALIZERS.indentLeft, css: (value: number) => `margin-left: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.marginLeft) }),
  indentRight: attr('indentRight', { normalize: PARAGRAPH_PROP_NORMALIZERS.indentRight, css: (value: number) => `margin-right: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.marginRight) }),
  indentFirstLine: attr('indentFirstLine', { normalize: PARAGRAPH_PROP_NORMALIZERS.indentFirstLine, css: (value: number) => `text-indent: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.textIndent) }),
  spaceBefore: attr('spaceBefore', { normalize: PARAGRAPH_PROP_NORMALIZERS.spaceBefore, css: (value: number) => `margin-top: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.marginTop) }),
  spaceAfter: attr('spaceAfter', { normalize: PARAGRAPH_PROP_NORMALIZERS.spaceAfter, css: (value: number) => `margin-bottom: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.marginBottom) }),
  lineSpacing: attr('lineSpacing', { normalize: PARAGRAPH_PROP_NORMALIZERS.lineSpacing, css: lineHeightCss, parseCss: lineHeightFromCss }),
  lineSpacingRule: attr('lineSpacingRule', { normalize: PARAGRAPH_PROP_NORMALIZERS.lineSpacingRule }),
  keepWithNext: attr('keepWithNext', { normalize: PARAGRAPH_PROP_NORMALIZERS.keepWithNext }),
  keepLines: attr('keepLines', { normalize: PARAGRAPH_PROP_NORMALIZERS.keepLines }),
  pageBreakBefore: attr('pageBreakBefore', { normalize: PARAGRAPH_PROP_NORMALIZERS.pageBreakBefore, keepOnSplit: false }),
  widowControl: attr('widowControl', { normalize: PARAGRAPH_PROP_NORMALIZERS.widowControl }),
  contextualSpacing: attr('contextualSpacing', { normalize: PARAGRAPH_PROP_NORMALIZERS.contextualSpacing }),
  outlineLevel: attr('outlineLevel', { normalize: PARAGRAPH_PROP_NORMALIZERS.outlineLevel }),
  shading: attr('shading', { normalize: PARAGRAPH_PROP_NORMALIZERS.shading, css: (value: string) => `background-color: ${value}` }),
  borders: attr('borders', { normalize: normalizeBorders, json: true, css: bordersCss }),
  tabs: attr('tabs', { normalize: PARAGRAPH_PROP_NORMALIZERS.tabs, json: true }),
  dir: attr('dir', { normalize: PARAGRAPH_PROP_NORMALIZERS.dir, html: 'dir' }),
  listId: attr('listId', { normalize: PARAGRAPH_PROP_NORMALIZERS.listId }),
  listLevel: attr('listLevel', { normalize: PARAGRAPH_PROP_NORMALIZERS.listLevel }),
  /** A checklist item's state (the paragraph's list level has format `check`). */
  checked: attr('checked', { normalize: bool, keepOnSplit: false }),
  /** Formatting of the paragraph mark: empty lines' height and list markers' font. */
  markFormat: attr('markFormat', {
    json: true,
    normalize: (value) => {
      const props = normalizeRunProps(value)
      return Object.keys(props).length ? props : null
    },
  }),
  /** Bookmarks that start in this paragraph (Word `w:bookmarkStart`): targets of `#name` links. */
  bookmarks: attr('bookmarks', {
    json: true,
    keepOnSplit: false,
    normalize: (value) => {
      if (!Array.isArray(value)) return null
      const names = [...new Set(value.filter((name): name is string => typeof name === 'string' && /^[\p{L}_][\p{L}\p{N}_-]{0,99}$/u.test(name)))].slice(0, 20)
      return names.length ? names : null
    },
  }),
})

/** Paragraph tags by built-in style; everything else is a `<p>`. */
const STYLE_TAGS: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(HEADING_STYLE_IDS.map((id, index) => [id, `h${index + 1}`])))

const Document = Node.create({
  name: DOCUMENT_NODES.doc,
  topNode: true,
  content: `(block | ${BODY_BLOCK_GROUP})+`,
})

const Paragraph = Node.create({
  name: DOCUMENT_NODES.paragraph,
  priority: 1000,
  group: 'block',
  content: 'inline*',
  addAttributes: PARAGRAPH_NODE_ATTRS,
  parseHTML() {
    return [
      // A quotation's paragraphs take the Quote style; the blockquote itself is not a node.
      { tag: 'p', getAttrs: (element) => (element as HTMLElement).closest('blockquote') ? { styleId: 'Quote' } : {} },
      ...HEADING_STYLE_IDS.map((styleId, index) => ({ tag: `h${index + 1}`, attrs: { styleId } })),
    ]
  },
  renderHTML({ node, HTMLAttributes }) {
    return [STYLE_TAGS[node.attrs.styleId as string] ?? 'p', HTMLAttributes, 0]
  },
})

const CodeBlock = Node.create({
  name: DOCUMENT_NODES.codeBlock,
  group: 'block',
  content: 'text*',
  marks: `${SUGGESTION_INSERT_MARK} ${SUGGESTION_DELETE_MARK} ${DOCUMENT_MARKS.comment}`,
  code: true,
  defining: true,
  addAttributes: () => ({
    language: attr('language', { normalize: (value) => typeof value === 'string' && /^[\w+#.-]{1,40}$/.test(value) ? value : null }),
  }),
  parseHTML: () => [{
    tag: 'pre',
    preserveWhitespace: 'full',
    getAttrs: (element) => {
      const className = (element as HTMLElement).querySelector('code')?.className ?? ''
      const language = /(?:^|\s)language-([\w+#.-]{1,40})/.exec(className)?.[1]
      return language ? { language } : {}
    },
  }],
  renderHTML: ({ node, HTMLAttributes }) => ['pre', HTMLAttributes, ['code', node.attrs.language ? { class: `language-${node.attrs.language as string}` } : {}, 0]],
})

const PageBreak = Node.create({
  name: DOCUMENT_NODES.pageBreak,
  group: BODY_BLOCK_GROUP,
  atom: true,
  selectable: true,
  parseHTML: () => [{ tag: 'div[data-page-break]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-page-break': '', class: 'pulpo-page-break' })],
})

/**
 * Ends one section and starts the next, whose page setup is `docSections[sectionId]`. The first
 * section (before any break) is `docSections[DEFAULT_SECTION_ID]`.
 */
const SectionBreak = Node.create({
  name: DOCUMENT_NODES.sectionBreak,
  group: BODY_BLOCK_GROUP,
  atom: true,
  selectable: true,
  addAttributes: () => ({ sectionId: attr('sectionId', { normalize: str(200) }) }),
  parseHTML: () => [{ tag: 'div[data-section-break]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-section-break': '', class: 'pulpo-section-break' })],
})

/** A table of contents; its entries are computed from the headings when shown or exported. */
const TableOfContents = Node.create({
  name: DOCUMENT_NODES.tableOfContents,
  group: BODY_BLOCK_GROUP,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    minLevel: attr('minLevel', { normalize: intIn(1, 9) }),
    maxLevel: attr('maxLevel', { normalize: intIn(1, 9) }),
    hyperlinks: attr('hyperlinks', { normalize: bool }),
    pageNumbers: attr('pageNumbers', { normalize: bool }),
    /** Word's field instruction, kept for a faithful export (`TOC \o "1-3" \h \z \u`). */
    instruction: attr('instruction', { normalize: str(500) }),
  }),
  parseHTML: () => [{ tag: 'nav[data-toc]' }],
  renderHTML: ({ HTMLAttributes }) => ['nav', mergeAttributes(HTMLAttributes, { 'data-toc': '', class: 'pulpo-toc' })],
})

const IMAGE_WRAPS = ['square', 'tight', 'through', 'topAndBottom', 'behind', 'inFront'] as const
export type ImageWrap = typeof IMAGE_WRAPS[number]

function normalizeRecord(value: unknown, maxLength = 4000): Record<string, unknown> | null {
  if (!isRecord(value)) return null
  const json = JSON.stringify(value)
  return json.length <= maxLength ? JSON.parse(json) as Record<string, unknown> : null
}

/** An image stored as a document asset (`/api/files/:docId/assets/:sha256`); never a URL. */
const Image = Node.create({
  name: DOCUMENT_NODES.image,
  group: 'inline',
  inline: true,
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes: () => ({
    asset: attr('asset', { normalize: sha256 }),
    alt: attr('alt', { normalize: str(2000), html: 'alt' }),
    title: attr('title', { normalize: str(2000), html: 'title' }),
    /** CSS pixels. */
    width: attr('width', { normalize: positiveNumber, html: 'width' }),
    height: attr('height', { normalize: positiveNumber, html: 'height' }),
    /** Text wrapping of a floating image; null is inline with the text. */
    wrap: attr('wrap', { normalize: oneOf(IMAGE_WRAPS) }),
    /** Where a floating image sits (`{ horizontal: { relativeTo, align | offset }, vertical, distance }`). */
    anchor: attr('anchor', { normalize: (value) => normalizeRecord(value), json: true }),
    /** Cropping as fractions of each side (`{ top, right, bottom, left }`). */
    crop: attr('crop', { normalize: (value) => normalizeRecord(value, 200), json: true }),
    /** Clockwise rotation in degrees. */
    rotation: attr('rotation', { normalize: (value) => {
      const number = typeof value === 'string' ? Number(value) : value
      return typeof number === 'number' && Number.isFinite(number) && number !== 0 ? ((number % 360) + 360) % 360 : null
    } }),
  }),
  parseHTML: () => [{ tag: 'img[data-asset]' }],
  renderHTML: ({ HTMLAttributes }) => ['img', mergeAttributes(HTMLAttributes, { class: 'pulpo-image', draggable: 'true' })],
  renderText: ({ node }) => node.attrs.alt ? `[${node.attrs.alt as string}]` : '',
})

export const NOTE_KINDS = ['footnote', 'endnote'] as const
export type NoteKind = typeof NOTE_KINDS[number]

/** A footnote or endnote reference; the note's body is `docNotes[noteId]`. Numbers are computed. */
const NoteRef = Node.create({
  name: DOCUMENT_NODES.noteRef,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    noteId: attr('noteId', { normalize: str(200) }),
    kind: attr('kind', { normalize: oneOf(NOTE_KINDS), html: 'data-note-kind' }),
    /** A custom mark (`*`, `†`) instead of the automatic number. */
    customMark: attr('customMark', { normalize: str(10) }),
  }),
  // Ahead of the superscript mark, which also reads `<sup>`.
  parseHTML: () => [{ tag: 'sup[data-note-id]', priority: 60 }],
  renderHTML: ({ node, HTMLAttributes }) => ['sup', mergeAttributes(HTMLAttributes, { class: 'pulpo-note-ref' }), (node.attrs.customMark as string | null) ?? ''],
  renderText: () => '',
})

export const FIELD_KINDS = ['page', 'pages', 'sectionPages', 'date', 'time', 'title', 'author', 'other'] as const
export type FieldKind = typeof FIELD_KINDS[number]

/** A computed value: page number, page count, date… Shown from `cached` until recomputed. */
const Field = Node.create({
  name: DOCUMENT_NODES.field,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    kind: attr('kind', { normalize: oneOf(FIELD_KINDS), html: 'data-field' }),
    /** A number format (`decimal`, `upperRoman`…) or date pattern (`yyyy-MM-dd`). */
    format: attr('format', { normalize: str(100) }),
    /** Word's field instruction, for kinds Pulpo does not compute (`other`) and faithful export. */
    instruction: attr('instruction', { normalize: str(1000) }),
    /** The last shown value. */
    cached: attr('cached', { normalize: (value) => typeof value === 'string' && value.length <= 1000 ? value : null }),
  }),
  parseHTML: () => [{ tag: 'span[data-field]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { class: 'pulpo-field' }), (node.attrs.cached as string | null) || '#'],
  renderText: ({ node }) => (node.attrs.cached as string | null) ?? '',
})

const LATEX = (value: unknown): string | null => typeof value === 'string' && value.length <= 20_000 ? value : null

/** Inline TeX (KaTeX-compatible); same name and attribute as TipTap's Mathematics extension. */
const InlineMath = Node.create({
  name: DOCUMENT_NODES.inlineMath,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ latex: { ...attr('latex', { normalize: LATEX }), default: '' } }),
  parseHTML: () => [{ tag: 'span[data-type="inline-math"]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-type': 'inline-math' }), node.attrs.latex as string],
  renderText: ({ node }) => node.attrs.latex as string,
})

const BlockMath = Node.create({
  name: DOCUMENT_NODES.blockMath,
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: () => ({ latex: { ...attr('latex', { normalize: LATEX }), default: '' } }),
  parseHTML: () => [{ tag: 'div[data-type="block-math"]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'block-math' }), node.attrs.latex as string],
})

/**
 * Imported content Pulpo cannot edit (charts, SmartArt, shapes, text boxes, OLE objects…), kept
 * so that exporting writes it back. Shown as its preview image (an asset) or a labelled box.
 */
const preservedAttrs = (): Record<string, Attribute> => ({
  kind: attr('kind', { normalize: (value) => typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : null, html: 'data-preserved' }),
  label: attr('label', { normalize: str(500) }),
  /** The original OOXML, re-emitted (after validation) on export. */
  xml: attr('xml', { normalize: (value) => typeof value === 'string' && value.length <= 4_000_000 ? value : null }),
  /** Assets (SHA-256) the XML's relationships point at, keyed by relationship id. */
  parts: attr('parts', {
    json: true,
    normalize: (value) => {
      if (!isRecord(value)) return null
      const parts = Object.fromEntries(Object.entries(value).filter(([key, digest]) => key.length <= 100 && sha256(digest)).slice(0, 200))
      return Object.keys(parts).length ? parts : null
    },
  }),
  preview: attr('preview', { normalize: sha256 }),
  width: attr('width', { normalize: positiveNumber }),
  height: attr('height', { normalize: positiveNumber }),
})

const PreservedInline = Node.create({
  name: DOCUMENT_NODES.preservedInline,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: preservedAttrs,
  parseHTML: () => [{ tag: 'span[data-preserved]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { class: 'pulpo-preserved' }), (node.attrs.label as string | null) ?? ''],
  renderText: ({ node }) => node.attrs.label ? `[${node.attrs.label as string}]` : '',
})

const PreservedBlock = Node.create({
  name: DOCUMENT_NODES.preservedBlock,
  group: 'block',
  atom: true,
  selectable: true,
  addAttributes: preservedAttrs,
  parseHTML: () => [{ tag: 'div[data-preserved]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { class: 'pulpo-preserved' }), (node.attrs.label as string | null) ?? ''],
})

const cellAttrs = (): Record<string, Attribute> => ({
  backgroundColor: attr('backgroundColor', { normalize: normalizeColor, css: (value: string) => `background-color: ${value}`, parseCss: (element) => element.style.backgroundColor }),
  verticalAlign: attr('verticalAlign', { normalize: oneOf(['top', 'middle', 'bottom'] as const), css: (value: string) => `vertical-align: ${value}` }),
  borders: attr('borders', { normalize: normalizeBorders, json: true, css: bordersCss }),
  /** Cell padding in points (`{ top, right, bottom, left }`). */
  padding: attr('padding', { normalize: (value) => normalizeRecord(value, 200), json: true }),
})

const DocTable = Table.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      /** A table style from `docStyles` (its formatting is also flattened onto cells at import). */
      styleId: attr('styleId', { normalize: str(200) }),
      align: attr('align', { normalize: oneOf(['left', 'center', 'right'] as const) }),
      /** Indent from the left margin in points. */
      indent: attr('indent', { normalize: PARAGRAPH_PROP_NORMALIZERS.indentLeft }),
      /** Preferred width: points, or percent of the text width with `widthType: 'pct'`. */
      width: attr('width', { normalize: positiveNumber }),
      widthType: attr('widthType', { normalize: oneOf(['pt', 'pct'] as const) }),
      layout: attr('layout', { normalize: oneOf(['fixed', 'auto'] as const) }),
      borders: attr('borders', { normalize: normalizeBorders, json: true }),
    }
  },
})

const DocTableRow = TableRow.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      /** Row height in points; `heightRule` says whether it is a minimum (default) or exact. */
      height: attr('height', { normalize: positiveNumber }),
      heightRule: attr('heightRule', { normalize: oneOf(['atLeast', 'exact'] as const) }),
      /** Keep the row on one page. */
      cantSplit: attr('cantSplit', { normalize: bool }),
    }
  },
})

const DocTableCell = TableCell.extend({ addAttributes() { return { ...this.parent?.(), ...cellAttrs() } } })
const DocTableHeader = TableHeader.extend({ addAttributes() { return { ...this.parent?.(), ...cellAttrs() } } })

/** Character formatting on TipTap's `textStyle` mark (validated; sizes in points). */
const TextStyleAttributes = Extension.create({
  name: 'documentTextStyle',
  addGlobalAttributes: () => [{
    types: [DOCUMENT_MARKS.textStyle],
    attributes: {
      /** A character style from `docStyles` (Word `w:rStyle`). */
      styleId: attr('styleId', { normalize: str(200), html: 'data-char-style' }),
      fontFamily: attr('fontFamily', { normalize: RUN_PROP_NORMALIZERS.fontFamily, css: (value: string) => `font-family: ${fontFamilyCss(value) ?? 'inherit'}`, parseCss: (element) => element.style.fontFamily }),
      fontSize: attr('fontSize', { normalize: RUN_PROP_NORMALIZERS.fontSize, css: (value: number) => `font-size: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.fontSize) }),
      color: attr('color', { normalize: RUN_PROP_NORMALIZERS.color, css: (value: string) => `color: ${value}`, parseCss: (element) => element.style.color }),
      backgroundColor: attr('backgroundColor', { normalize: RUN_PROP_NORMALIZERS.backgroundColor, css: (value: string) => `background-color: ${value}`, parseCss: (element) => element.style.backgroundColor }),
      caps: attr('caps', {
        normalize: RUN_PROP_NORMALIZERS.caps,
        css: (value: string) => value === 'small' ? 'font-variant: small-caps' : 'text-transform: uppercase',
        parseCss: (element) => element.style.fontVariant === 'small-caps' ? 'small' : element.style.textTransform === 'uppercase' ? 'all' : null,
      }),
      letterSpacing: attr('letterSpacing', { normalize: RUN_PROP_NORMALIZERS.letterSpacing, css: (value: number) => `letter-spacing: ${value}pt`, parseCss: (element) => cssLengthToPoints(element.style.letterSpacing) }),
    },
  }],
})

/** Highlighter colour (Word `w:highlight`), kept apart from character shading. */
const Highlight = Mark.create({
  name: DOCUMENT_MARKS.highlight,
  addAttributes: () => ({
    color: attr('color', { normalize: normalizeColor, css: (value: string) => `background-color: ${value}; color: inherit`, parseCss: (element) => element.style.backgroundColor || '#ffff00' }),
  }),
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: ({ HTMLAttributes }) => ['mark', HTMLAttributes, 0],
})

/** Underline variants (double, dotted, wave…) and strike variants on the core marks. */
const MarkVariants = Extension.create({
  name: 'documentMarkVariants',
  addGlobalAttributes: () => [
    {
      types: [DOCUMENT_MARKS.underline],
      attributes: {
        variant: attr('variant', {
          normalize: (value) => value === 'single' ? null : oneOf(UNDERLINE_VARIANTS)(value),
          html: 'data-underline',
          css: (value: string) => value === 'thick' ? 'text-decoration-thickness: 2px' : value === 'wave' ? 'text-decoration-style: wavy' : value === 'words' ? 'text-decoration-skip-ink: auto' : `text-decoration-style: ${value}`,
        }),
      },
    },
    {
      types: [DOCUMENT_MARKS.strike],
      attributes: { double: attr('double', { normalize: (value) => bool(value) || null, html: 'data-double', css: () => 'text-decoration-style: double' }) },
    },
  ],
})

/**
 * A comment thread's anchor: the thread is `docComments[threadId]`. Ranges of different threads
 * overlap (`excludes: ''`), and typing at either edge is not part of the comment.
 */
const Comment = Mark.create({
  name: DOCUMENT_MARKS.comment,
  inclusive: false,
  excludes: '',
  spanning: true,
  addAttributes: () => ({ threadId: { default: null, renderHTML: (attrs) => attrs.threadId ? { 'data-comment-id': attrs.threadId as string } : {} } }),
  // No parseHTML: pasted content must not attach to (or invent) comment threads.
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes({ class: 'pulpo-comment' }, HTMLAttributes), 0],
})

const suggestionAttrs = () => ({
  id: { default: null, renderHTML: (attrs: Record<string, unknown>) => ({ 'data-suggestion-id': attrs.id }) },
  /** The change set (agent reply's `file_changes` row, a user's suggesting session, or an import). */
  changeId: { default: null, renderHTML: (attrs: Record<string, unknown>) => ({ 'data-change-id': attrs.changeId }) },
  /** Who suggested it (display name), as Word's `w:author`. */
  author: { default: null, renderHTML: (attrs: Record<string, unknown>) => attrs.author ? { 'data-author': attrs.author } : {} },
  /** ISO 8601 time of the suggestion. */
  date: { default: null, renderHTML: (attrs: Record<string, unknown>) => attrs.date ? { 'data-date': attrs.date } : {} },
})

function suggestionMark(name: string, className: string) {
  return Mark.create({
    name,
    inclusive: false,
    excludes: `${SUGGESTION_INSERT_MARK} ${SUGGESTION_DELETE_MARK}`,
    addAttributes: suggestionAttrs,
    // No parseHTML: pasted or imported HTML must never smuggle in suggestions.
    renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes({ class: className }, HTMLAttributes), 0],
  })
}

/**
 * A suggested formatting change (Word `w:rPrChange`): the text shows the new formatting;
 * `previous` holds the marks it had before as a JSON string (`[{"type":"bold"}]`), which
 * rejecting restores. A string, not an array: Yjs compares formatting values shallowly, so an
 * array would be rewritten on every diff.
 */
const SuggestionFormat = Mark.create({
  name: SUGGESTION_FORMAT_MARK,
  inclusive: false,
  addAttributes: () => ({ ...suggestionAttrs(), previous: { default: null, renderHTML: () => ({}) } }),
  renderHTML: ({ HTMLAttributes }) => ['span', mergeAttributes({ class: 'pulpo-suggestion-format' }, HTMLAttributes), 0],
})

/** Every block type a suggestion can insert or delete whole. */
export const SUGGESTION_BLOCK_TYPES: readonly string[] = Object.freeze([
  DOCUMENT_NODES.paragraph, DOCUMENT_NODES.codeBlock, DOCUMENT_NODES.horizontalRule, DOCUMENT_NODES.table,
  DOCUMENT_NODES.tableRow, DOCUMENT_NODES.tableCell, DOCUMENT_NODES.tableHeader, DOCUMENT_NODES.pageBreak,
  DOCUMENT_NODES.sectionBreak, DOCUMENT_NODES.tableOfContents, DOCUMENT_NODES.blockMath, DOCUMENT_NODES.preservedBlock,
])

/** Blocks that carry a stable `blockId` (Word `w14:paraId`), for agent diffs and links. */
export const BLOCK_ID_TYPES: readonly string[] = Object.freeze([
  DOCUMENT_NODES.paragraph, DOCUMENT_NODES.codeBlock, DOCUMENT_NODES.horizontalRule, DOCUMENT_NODES.table,
  DOCUMENT_NODES.pageBreak, DOCUMENT_NODES.sectionBreak, DOCUMENT_NODES.tableOfContents, DOCUMENT_NODES.blockMath,
  DOCUMENT_NODES.preservedBlock,
])

const BlockAttributes = Extension.create({
  name: 'documentBlockAttributes',
  addGlobalAttributes: () => [
    {
      types: [...BLOCK_ID_TYPES],
      attributes: {
        // A split paragraph's second half is a new block; the editor gives it its own id.
        blockId: attr('blockId', { normalize: (value) => typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : null, keepOnSplit: false }),
      },
    },
    {
      types: [...SUGGESTION_BLOCK_TYPES],
      attributes: {
        [SUGGESTION_BLOCK_ATTR]: {
          default: null,
          keepOnSplit: false,
          parseHTML: () => null,
          renderHTML: (attrs) => {
            const value = attrs[SUGGESTION_BLOCK_ATTR]
            if (typeof value !== 'string') return {}
            const [kind, changeId, id] = value.split('|')
            return kind && id ? { 'data-suggestion': kind, 'data-suggestion-id': id, 'data-change-id': changeId } : {}
          },
        },
      },
    },
    {
      // Word's column break; a plain hard break is a line break.
      types: [DOCUMENT_NODES.hardBreak],
      attributes: { kind: attr('kind', { normalize: oneOf(['column'] as const), html: 'data-break' }) },
    },
  ],
})

/** The schema-defining extensions, shared by the editors, the server, and the codecs. */
export function createDocumentExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      // Yjs owns history; editor-only plugins (cursors, trailing node) are added by the editors.
      undoRedo: false,
      dropcursor: false,
      gapcursor: false,
      trailingNode: false,
      document: false,
      paragraph: false,
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      listItem: false,
      listKeymap: false,
      codeBlock: false,
      code: false,
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https' },
    }),
    Document,
    Paragraph,
    CodeBlock,
    PageBreak,
    SectionBreak,
    TableOfContents,
    Image,
    NoteRef,
    Field,
    InlineMath,
    BlockMath,
    PreservedInline,
    PreservedBlock,
    DocTable.configure({ resizable: true }),
    DocTableRow,
    DocTableHeader,
    DocTableCell,
    TextAlign.configure({ types: [DOCUMENT_NODES.paragraph], alignments: [...TEXT_ALIGNS] }),
    TextStyle,
    TextStyleAttributes,
    Highlight,
    Subscript.extend({ excludes: DOCUMENT_MARKS.superscript }),
    Superscript.extend({ excludes: DOCUMENT_MARKS.subscript }),
    MarkVariants,
    Comment,
    suggestionMark(SUGGESTION_INSERT_MARK, 'pulpo-suggestion-insert'),
    suggestionMark(SUGGESTION_DELETE_MARK, 'pulpo-suggestion-delete'),
    SuggestionFormat,
    BlockAttributes,
  ]
}

let schema: Schema | undefined

/** The Docs ProseMirror schema (built once). */
export function documentSchema(): Schema {
  schema ??= getSchema(createDocumentExtensions())
  return schema
}
