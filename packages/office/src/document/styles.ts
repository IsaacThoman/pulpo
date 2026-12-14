/**
 * Named styles and document defaults (`docStyles`), with Word's resolution order: document
 * defaults → paragraph style chain (`basedOn`) → character style chain → direct formatting.
 *
 * Storage: `docStyles[styleId]` is a Y.Map of the style's scalar fields plus nested Y.Maps
 * `paragraph`, `run` (and `table`) with one key per property, so two people changing different
 * properties of one style (Heading 1's font and its colour) both keep their change. Document
 * defaults are `docStyles['#defaults']` with the same `paragraph`/`run` maps.
 *
 * Built-in styles missing from a document (an import without Heading 5) resolve to the built-in
 * definitions below, so every paragraph style id the editor offers always resolves.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { isRecord } from './css.js'
import {
  mergeProps,
  normalizeBorders,
  normalizeParagraphProps,
  normalizeRunProps,
  PARAGRAPH_PROP_NORMALIZERS,
  RUN_PROP_NORMALIZERS,
  type BorderSet,
  type ParagraphProps,
  type RunProps,
} from './format.js'
import type { StyleListLookup } from './lists.js'

export type StyleType = 'paragraph' | 'character' | 'table'

export interface TableStyleProps {
  borders?: BorderSet | null
  /** Default cell padding in points. */
  cellPadding?: { top?: number; right?: number; bottom?: number; left?: number } | null
}

export interface DocumentStyle {
  id: string
  /** Display name (built-in names are translated by the UI from the id). */
  name: string
  type: StyleType
  basedOn?: string | null
  /** The style of the paragraph Enter starts after this one (Heading 1 → Normal). */
  next?: string | null
  builtin?: boolean
  /** Shown in the style menu (Word `qFormat`). */
  primary?: boolean
  /** Menu order (Word `uiPriority`). */
  order?: number
  paragraph: ParagraphProps
  run: RunProps
  table?: TableStyleProps
}

export interface DocumentDefaults {
  paragraph: ParagraphProps
  run: RunProps
}

export interface StyleSheet {
  defaults: DocumentDefaults
  styles: Record<string, DocumentStyle>
}

export const DEFAULT_PARAGRAPH_STYLE_ID = 'Normal'
/** The `docStyles` key of the document defaults (not a valid Word style id in practice). */
export const STYLE_DEFAULTS_KEY = '#defaults'

/**
 * The default font: Arial 11 pt, like Google Docs. Arial ships with Windows, macOS and iOS, and
 * has a metric-compatible open font (Liberation Sans / Arimo) for Linux, Android, and the
 * conversion service, so layout and page breaks match everywhere. Word's own defaults (Aptos,
 * formerly Calibri) have no metric-compatible open font for Aptos, and Calibri is missing on
 * Apple and Android devices.
 */
export const DEFAULT_FONT_FAMILY = 'Arial'
export const DEFAULT_FONT_SIZE = 11

export const BUILTIN_DOCUMENT_DEFAULTS: DocumentDefaults = Object.freeze({
  run: Object.freeze({ fontFamily: DEFAULT_FONT_FAMILY, fontSize: DEFAULT_FONT_SIZE, color: '#000000' }),
  paragraph: Object.freeze({ lineSpacing: 1.15, lineSpacingRule: 'auto', spaceBefore: 0, spaceAfter: 0, widowControl: true }),
}) as DocumentDefaults

const paragraphStyle = (id: string, name: string, order: number, run: RunProps, paragraph: ParagraphProps, extra: Partial<DocumentStyle> = {}): DocumentStyle => ({
  id, name, type: 'paragraph', ...(id === DEFAULT_PARAGRAPH_STYLE_ID ? {} : { basedOn: DEFAULT_PARAGRAPH_STYLE_ID }), next: DEFAULT_PARAGRAPH_STYLE_ID,
  builtin: true, order, run, paragraph, ...extra,
})

const heading = (level: number, fontSize: number, spaceBefore: number, spaceAfter: number, run: RunProps = {}): DocumentStyle =>
  paragraphStyle(`Heading${level}`, `Heading ${level}`, 2 + level, { fontSize, ...run }, {
    spaceBefore, spaceAfter, keepWithNext: true, keepLines: true, outlineLevel: level - 1,
  }, { primary: true })

const thinBorder = { style: 'single', width: 0.5, color: '#000000' } as const

/** Google Docs-like built-in styles, with Word's style ids so exports map onto Word's built-ins. */
export const BUILTIN_STYLES: Readonly<Record<string, DocumentStyle>> = Object.freeze(Object.fromEntries(([
  paragraphStyle('Normal', 'Normal', 0, {}, {}, { primary: true }),
  paragraphStyle('Title', 'Title', 1, { fontSize: 26 }, { spaceAfter: 3, keepWithNext: true, keepLines: true }, { primary: true }),
  paragraphStyle('Subtitle', 'Subtitle', 2, { fontSize: 15, color: '#666666' }, { spaceAfter: 16, keepWithNext: true, keepLines: true }, { primary: true }),
  heading(1, 20, 20, 6),
  heading(2, 16, 18, 6),
  heading(3, 14, 16, 4, { color: '#434343' }),
  heading(4, 12, 14, 4, { color: '#666666' }),
  heading(5, 11, 12, 4, { color: '#666666' }),
  heading(6, 11, 12, 4, { color: '#666666', italic: true }),
  paragraphStyle('Quote', 'Quote', 9, { italic: true, color: '#595959' }, { indentLeft: 36, indentRight: 36, spaceBefore: 6, spaceAfter: 6 }, { primary: true }),
  paragraphStyle('ListParagraph', 'List Paragraph', 10, {}, { contextualSpacing: true }),
  paragraphStyle('Caption', 'Caption', 11, { fontSize: 9, italic: true, color: '#595959' }, { spaceAfter: 6 }),
  paragraphStyle('Header', 'Header', 20, {}, { tabs: [{ position: 234, align: 'center' }, { position: 468, align: 'right' }] }),
  paragraphStyle('Footer', 'Footer', 21, {}, { tabs: [{ position: 234, align: 'center' }, { position: 468, align: 'right' }] }),
  paragraphStyle('FootnoteText', 'Footnote Text', 22, { fontSize: 10 }, { lineSpacing: 1 }),
  paragraphStyle('EndnoteText', 'Endnote Text', 23, { fontSize: 10 }, { lineSpacing: 1 }),
  { id: 'FootnoteReference', name: 'Footnote Reference', type: 'character', builtin: true, order: 24, run: { verticalAlign: 'superscript' }, paragraph: {} },
  { id: 'EndnoteReference', name: 'Endnote Reference', type: 'character', builtin: true, order: 25, run: { verticalAlign: 'superscript' }, paragraph: {} },
  { id: 'Hyperlink', name: 'Hyperlink', type: 'character', builtin: true, order: 26, run: { color: '#1155cc', underline: 'single' }, paragraph: {} },
  {
    id: 'TableGrid', name: 'Table Grid', type: 'table', builtin: true, order: 27, run: {}, paragraph: { spaceAfter: 0, lineSpacing: 1 },
    table: { borders: { top: thinBorder, right: thinBorder, bottom: thinBorder, left: thinBorder, insideH: thinBorder, insideV: thinBorder }, cellPadding: { left: 5.4, right: 5.4 } },
  },
] satisfies DocumentStyle[]).map((style) => [style.id, style] as const)))

const STYLE_TYPES = new Set<string>(['paragraph', 'character', 'table'])

function normalizeTableStyle(value: unknown): TableStyleProps | undefined {
  if (!isRecord(value)) return undefined
  const table: TableStyleProps = {}
  const borders = normalizeBorders(value.borders)
  if (borders) table.borders = borders
  if (isRecord(value.cellPadding)) {
    const padding: Record<string, number> = {}
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const number = value.cellPadding[side]
      if (typeof number === 'number' && Number.isFinite(number) && number >= 0) padding[side] = number
    }
    if (Object.keys(padding).length) table.cellPadding = padding
  }
  return Object.keys(table).length ? table : undefined
}

/** A valid style from stored or imported JSON (`id` wins over any id inside), or null. */
export function normalizeStyle(id: string, value: unknown): DocumentStyle | null {
  if (!isRecord(value)) return null
  const type = typeof value.type === 'string' && STYLE_TYPES.has(value.type) ? value.type as StyleType : 'paragraph'
  const style: DocumentStyle = {
    id,
    name: typeof value.name === 'string' && value.name ? value.name.slice(0, 200) : id,
    type,
    paragraph: normalizeParagraphProps(value.paragraph),
    run: normalizeRunProps(value.run),
  }
  if (typeof value.basedOn === 'string' && value.basedOn && value.basedOn !== id) style.basedOn = value.basedOn
  if (typeof value.next === 'string' && value.next) style.next = value.next
  if (value.builtin === true) style.builtin = true
  if (value.primary === true) style.primary = true
  if (typeof value.order === 'number' && Number.isFinite(value.order)) style.order = value.order
  const table = normalizeTableStyle(value.table)
  if (table) style.table = table
  return style
}

const json = (value: unknown): unknown => value instanceof Y.AbstractType ? value.toJSON() : value

/** The styles and defaults of a document, with built-in styles filling any gaps. */
export function readStyleSheet(doc: Y.Doc): StyleSheet {
  const root = doc.getMap<unknown>(DOCUMENT_ROOTS.styles)
  const styles: Record<string, DocumentStyle> = {}
  for (const [id, style] of Object.entries(BUILTIN_STYLES)) styles[id] = style
  let defaults: DocumentDefaults = BUILTIN_DOCUMENT_DEFAULTS
  root.forEach((value, id) => {
    const stored = json(value)
    if (id === STYLE_DEFAULTS_KEY) {
      if (isRecord(stored)) defaults = { paragraph: normalizeParagraphProps(stored.paragraph), run: normalizeRunProps(stored.run) }
      return
    }
    const style = normalizeStyle(id, stored)
    if (style) styles[id] = style
  })
  return { defaults, styles }
}

function propsMap(props: Record<string, unknown>): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  for (const [key, value] of Object.entries(props)) if (value !== null && value !== undefined) map.set(key, value)
  return map
}

function styleMap(style: DocumentStyle): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  map.set('name', style.name)
  map.set('type', style.type)
  for (const key of ['basedOn', 'next', 'builtin', 'primary', 'order'] as const) {
    const value = style[key]
    if (value !== null && value !== undefined) map.set(key, value)
  }
  map.set('paragraph', propsMap(normalizeParagraphProps(style.paragraph) as Record<string, unknown>))
  map.set('run', propsMap(normalizeRunProps(style.run) as Record<string, unknown>))
  const table = normalizeTableStyle(style.table)
  if (table) map.set('table', propsMap(table as Record<string, unknown>))
  return map
}

/** Writes a whole style (creating or replacing it). */
export function writeStyle(doc: Y.Doc, style: DocumentStyle): void {
  const normalized = normalizeStyle(style.id, style)
  if (!normalized || style.id === STYLE_DEFAULTS_KEY) throw new Error(`Invalid style ${style.id}`)
  doc.getMap<unknown>(DOCUMENT_ROOTS.styles).set(style.id, styleMap(normalized))
}

/** Writes the document defaults (replacing them). */
export function writeDocumentDefaults(doc: Y.Doc, defaults: DocumentDefaults): void {
  const map = new Y.Map<unknown>()
  map.set('paragraph', propsMap(normalizeParagraphProps(defaults.paragraph) as Record<string, unknown>))
  map.set('run', propsMap(normalizeRunProps(defaults.run) as Record<string, unknown>))
  doc.getMap<unknown>(DOCUMENT_ROOTS.styles).set(STYLE_DEFAULTS_KEY, map)
}

export interface StylePatch {
  name?: string
  basedOn?: string | null
  next?: string | null
  primary?: boolean | null
  order?: number | null
  /** Properties to set; null removes a property (inherit it again). */
  paragraph?: { [K in keyof ParagraphProps]?: ParagraphProps[K] | null }
  run?: { [K in keyof RunProps]?: RunProps[K] | null }
}

function patchProps(parent: Y.Map<unknown>, key: string, patch: Record<string, unknown> | undefined, normalizers: Record<string, (value: unknown) => unknown>): void {
  if (!patch) return
  let map = parent.get(key)
  if (!(map instanceof Y.Map)) {
    map = new Y.Map<unknown>()
    parent.set(key, map)
  }
  for (const [prop, value] of Object.entries(patch)) {
    const normalize = normalizers[prop]
    if (!normalize) continue
    const normalized = value === null || value === undefined ? null : normalize(value)
    if (normalized === null || normalized === undefined) (map as Y.Map<unknown>).delete(prop)
    else (map as Y.Map<unknown>).set(prop, normalized)
  }
}

/**
 * Changes some properties of a style, one Yjs key per property. A built-in style the document
 * does not store yet is written first.
 */
export function updateStyle(doc: Y.Doc, id: string, patch: StylePatch): void {
  if (id === STYLE_DEFAULTS_KEY) throw new Error('Use updateDocumentDefaults for the document defaults')
  const root = doc.getMap<unknown>(DOCUMENT_ROOTS.styles)
  doc.transact(() => {
    let map = root.get(id)
    if (!(map instanceof Y.Map)) {
      const base = normalizeStyle(id, json(map)) ?? BUILTIN_STYLES[id] ?? { id, name: id, type: 'paragraph' as const, basedOn: DEFAULT_PARAGRAPH_STYLE_ID, paragraph: {}, run: {} }
      map = styleMap(base)
      root.set(id, map)
    }
    const style = map as Y.Map<unknown>
    if (typeof patch.name === 'string' && patch.name) style.set('name', patch.name.slice(0, 200))
    for (const key of ['basedOn', 'next', 'primary', 'order'] as const) {
      if (!(key in patch)) continue
      const value = patch[key]
      if (key === 'basedOn' && value === id) continue
      if (value === null || value === undefined) style.delete(key)
      else style.set(key, value)
    }
    patchProps(style, 'paragraph', patch.paragraph, PARAGRAPH_PROP_NORMALIZERS)
    patchProps(style, 'run', patch.run, RUN_PROP_NORMALIZERS)
  })
}

/** Changes some document default properties (null removes one). */
export function updateDocumentDefaults(doc: Y.Doc, patch: Pick<StylePatch, 'paragraph' | 'run'>): void {
  const root = doc.getMap<unknown>(DOCUMENT_ROOTS.styles)
  doc.transact(() => {
    let map = root.get(STYLE_DEFAULTS_KEY)
    if (!(map instanceof Y.Map)) {
      writeDocumentDefaults(doc, BUILTIN_DOCUMENT_DEFAULTS)
      map = root.get(STYLE_DEFAULTS_KEY)
    }
    patchProps(map as Y.Map<unknown>, 'paragraph', patch.paragraph, PARAGRAPH_PROP_NORMALIZERS)
    patchProps(map as Y.Map<unknown>, 'run', patch.run, RUN_PROP_NORMALIZERS)
  })
}

export function deleteStyle(doc: Y.Doc, id: string): void {
  doc.getMap<unknown>(DOCUMENT_ROOTS.styles).delete(id)
}

/** A style and its `basedOn` ancestors, nearest first; stops at cycles and missing styles. */
export function styleChain(sheet: StyleSheet, styleId: string | null | undefined): DocumentStyle[] {
  const chain: DocumentStyle[] = []
  const seen = new Set<string>()
  let id = styleId
  while (id && !seen.has(id) && chain.length < 32) {
    seen.add(id)
    const style = sheet.styles[id]
    if (!style) break
    chain.push(style)
    id = style.basedOn
  }
  return chain
}

export interface ResolvedStyle {
  paragraph: ParagraphProps
  run: RunProps
}

/** A paragraph style's own and inherited properties over the document defaults (null → Normal). */
export function resolveParagraphStyle(sheet: StyleSheet, styleId: string | null | undefined): ResolvedStyle {
  const id = styleId && sheet.styles[styleId]?.type === 'paragraph' ? styleId : DEFAULT_PARAGRAPH_STYLE_ID
  let paragraph: ParagraphProps = { ...sheet.defaults.paragraph }
  let run: RunProps = { ...sheet.defaults.run }
  for (const style of styleChain(sheet, id).reverse()) {
    paragraph = mergeProps(paragraph, style.paragraph)
    run = mergeProps(run, style.run)
  }
  return { paragraph, run }
}

/** A character style's own and inherited run properties (not including any defaults). */
export function resolveCharacterStyle(sheet: StyleSheet, styleId: string | null | undefined): RunProps {
  if (!styleId || sheet.styles[styleId]?.type !== 'character') return {}
  let run: RunProps = {}
  for (const style of styleChain(sheet, styleId).reverse()) run = mergeProps(run, style.run)
  return run
}

/** A paragraph's effective properties: its style's, overridden by its own attributes. */
export function effectiveParagraphProps(sheet: StyleSheet, attrs: Record<string, unknown>): ParagraphProps {
  const styleId = typeof attrs.styleId === 'string' ? attrs.styleId : null
  return mergeProps(resolveParagraphStyle(sheet, styleId).paragraph, normalizeParagraphProps(attrs))
}

/** The direct run formatting ProseMirror marks (JSON or nodes) express. */
export function runPropsFromMarks(marks: readonly { type: string | { name: string }; attrs?: Record<string, unknown> | null }[] | null | undefined): { run: RunProps; characterStyle: string | null } {
  const run: RunProps = {}
  let characterStyle: string | null = null
  for (const mark of marks ?? []) {
    const type = typeof mark.type === 'string' ? mark.type : mark.type.name
    const attrs = mark.attrs ?? {}
    switch (type) {
      case 'bold': run.bold = true; break
      case 'italic': run.italic = true; break
      case 'underline': run.underline = RUN_PROP_NORMALIZERS.underline(attrs.variant) || 'single'; break
      case 'strike': if (attrs.double === true) run.doubleStrike = true; else run.strike = true; break
      case 'subscript': run.verticalAlign = 'subscript'; break
      case 'superscript': run.verticalAlign = 'superscript'; break
      case 'highlight': run.highlight = RUN_PROP_NORMALIZERS.highlight(attrs.color) ?? '#ffff00'; break
      case 'textStyle': {
        Object.assign(run, normalizeRunProps(attrs))
        if (typeof attrs.styleId === 'string') characterStyle = attrs.styleId
        break
      }
    }
  }
  return { run, characterStyle }
}

/** A run's effective formatting: paragraph style → character style → direct formatting. */
export function effectiveRunProps(sheet: StyleSheet, paragraphStyleId: string | null | undefined, marks: Parameters<typeof runPropsFromMarks>[0]): RunProps {
  const { run, characterStyle } = runPropsFromMarks(marks)
  return mergeProps(mergeProps(resolveParagraphStyle(sheet, paragraphStyleId).run, resolveCharacterStyle(sheet, characterStyle)), run)
}

/** The 0-based outline level of a paragraph (headings), or null for body text. */
export function paragraphOutlineLevel(sheet: StyleSheet, attrs: Record<string, unknown>): number | null {
  const own = PARAGRAPH_PROP_NORMALIZERS.outlineLevel(attrs.outlineLevel)
  if (own !== null && own !== undefined) return own
  const styleId = typeof attrs.styleId === 'string' ? attrs.styleId : null
  return resolveParagraphStyle(sheet, styleId).paragraph.outlineLevel ?? null
}

/** The list a paragraph style applies (Word's numbered headings, "List Bullet"…), for `ListNumbering`. */
export function styleListLookup(sheet: StyleSheet): StyleListLookup {
  return (styleId) => {
    const { paragraph } = resolveParagraphStyle(sheet, styleId)
    return paragraph.listId ? { listId: paragraph.listId, listLevel: paragraph.listLevel ?? null } : null
  }
}

/** Paragraph styles for a style menu, in menu order (primary ones first). */
export function paragraphStylesForMenu(sheet: StyleSheet): DocumentStyle[] {
  return Object.values(sheet.styles)
    .filter((style) => style.type === 'paragraph')
    .sort((left, right) => Number(right.primary ?? false) - Number(left.primary ?? false) || (left.order ?? 99) - (right.order ?? 99) || left.name.localeCompare(right.name))
}
