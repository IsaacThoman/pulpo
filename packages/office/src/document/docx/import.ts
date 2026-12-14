/**
 * `.docx` → Docs model: a hardened WordprocessingML walker (ported from the docs spike).
 *
 * Covers styles (`basedOn`, document defaults, theme fonts and colours, localized built-ins),
 * numbering (abstract/num, overrides, list styles, symbol bullets) as flat lists, tables (grid
 * widths, `gridSpan`, `vMerge`, `gridBefore/After`, table-style conditional formatting
 * flattened onto cells), pictures (inline and floating, cropping, rotation) as assets,
 * preserved objects (charts, SmartArt, shapes, equations…), headers and footers per section,
 * footnotes and endnotes, comments with replies and resolved state, tracked changes as
 * suggestion marks, sections and page setup, fields (page numbers, dates, cross references,
 * hyperlinks, TOC), bookmarks, content controls and checkboxes, Strict OOXML, and
 * `mc:AlternateContent`. What it cannot keep is reported as import issues.
 */
import * as Y from 'yjs'
import { DocxError } from './errors.js'
import {
  BLOCKED_PART_PATH,
  isMacroOrActiveXRelationship,
  readDrawing,
  readAlternateContent,
  readMath,
  readVml,
  safeHref,
  type DrawingContext,
} from './drawing.js'
import { AssetRegistry, imageSize, sha256Hex, sniffImage, type ImportedAsset } from './assets.js'
import { IssueCollector, type DocxImportIssue } from './issues.js'
import { readNumbering, type DocxNumbering } from './numbering-import.js'
import { DocxPackage, type Part } from './package.js'
import { readParagraphProps, readRevision, readRunProps, readBorders, shadingColor, type ImportedRunProps, type Revision } from './properties.js'
import { readCellMargins, readStyles, styleChain, tableConditions, toDocumentStyle, type CellFormat, type DocxStyle, type DocxStyles, type TableCondition } from './styles-import.js'
import { isSymbolFont, symbolCharacter } from './symbols.js'
import { readTheme, type DocxTheme } from './theme.js'
import { alternateBranch, attr, child, firstDescendant, intAttr, key, kids, measure, onOff, path, percent, text as textOf, twipsAttr, val, type El } from './xml.js'
import { mergeProps, type BorderSet, type RunProps } from '../format.js'
import { LIST_NONE, type ListDefinition, type NumberFormat } from '../lists.js'
import type { DocumentComment } from '../comments.js'
import type { DocumentSettingsPatch } from '../meta.js'
import { writeDocumentModel, type DocumentModel } from '../model.js'
import { DEFAULT_SECTION_ID, type SectionPatch } from '../sections.js'
import type { DocumentStyle } from '../styles.js'
import type { DocumentJSON } from '../ydoc.js'

/** The change set imported tracked changes belong to (client-core needs a string `changeId`). */
export const IMPORT_CHANGE_ID = 'import'

/** Block, table, and nesting limits: far beyond real documents, short of what would exhaust memory. */
const MAX_BLOCKS = 400_000
const MAX_DEPTH = 24
export const MAX_TABLE_COLUMNS = 128

type Mark = NonNullable<DocumentJSON['marks']>[number]

export interface DocxImportStats {
  paragraphs: number
  tables: number
  images: number
  objects: number
  comments: number
  footnotes: number
  endnotes: number
  trackedChanges: number
  sections: number
  /** Word's own page count (`docProps/app.xml`), when it wrote one. */
  pages: number | null
}

export interface DocxParseResult {
  model: DocumentModel
  assets: ImportedAsset[]
  warnings: DocxImportIssue[]
  unsupported: DocxImportIssue[]
  /** One English line about what was found ("12 pages, 3 tables, 4 images"). */
  summary: string
  stats: DocxImportStats
}

interface FieldFrame {
  instruction: string
  phase: 'instruction' | 'result'
  /** Items of the result, while it stays in one paragraph. */
  result: DocumentJSON[]
  /** Drop the result (TOC entries, page numbers Pulpo computes). */
  suppress: boolean
  /** The result crossed a paragraph: its content is kept as plain content. */
  transparent: boolean
  /** Formatting of the field's first run, for the field node. */
  marks: Mark[] | undefined
  /** A legacy checkbox form field's state. */
  checkbox: boolean | null
}

interface Story {
  part: Part
  kind: 'body' | 'header' | 'note'
  fields: FieldFrame[]
  /** Open comment ranges: Word comment id → thread id (null for replies, which have no marks). */
  comments: Map<string, string>
  /** Bookmarks started between paragraphs, for the next one. */
  bookmarks: string[]
  /** Blocks to emit before the current paragraph (a TOC that starts in it). */
  pending: DocumentJSON[]
  /** Strip one leading space from the next text (after a note's own number). */
  trimNextSpace: boolean
  /** The last suggestion hunk of the previous paragraph, continued across a tracked paragraph mark. */
  carry: { key: string; id: string } | null
}

interface RunState {
  link: string | null
  revision: { kind: 'insert' | 'delete'; revision: Revision } | null
  /** Table-style run formatting under the direct formatting (only where the paragraph style is silent). */
  base: RunProps
  paragraphStyle: string | null
}

interface CellContext {
  format: CellFormat
}

const BREAK = '#pageBreak'
const CHECKBOX = '#checkbox'

const isMarker = (item: DocumentJSON) => item.type.startsWith('#')

/** Fonts every Pulpo client has, or a metric-compatible substitute of. */
const AVAILABLE_FONTS = new Set([
  'arial', 'helvetica', 'times new roman', 'times', 'courier new', 'courier', 'georgia', 'verdana', 'tahoma', 'trebuchet ms',
  'calibri', 'calibri light', 'cambria', 'cambria math', 'symbol', 'wingdings', 'roboto', 'consolas', 'menlo', 'monospace',
  'serif', 'sans-serif', 'segoe ui symbol', 'ms gothic',
])
const AVAILABLE_FONT_PREFIXES = ['liberation ', 'dejavu ', 'noto ', 'carlito', 'caladea', 'gelasio', 'arimo', 'tinos', 'cousine']

const NOTE_FORMATS: Readonly<Record<string, NumberFormat>> = Object.freeze({
  decimal: 'decimal', lowerRoman: 'lowerRoman', upperRoman: 'upperRoman', lowerLetter: 'lowerLetter', upperLetter: 'upperLetter',
  decimalZero: 'decimalZero', ordinal: 'ordinal',
})

const FIELD_KINDS: Readonly<Record<string, string>> = Object.freeze({
  PAGE: 'page', NUMPAGES: 'pages', SECTIONPAGES: 'sectionPages', DATE: 'date', TIME: 'time', CREATEDATE: 'date',
  SAVEDATE: 'date', PRINTDATE: 'date', TITLE: 'title', AUTHOR: 'author',
})

/** Strict allowlist of benign Word field instructions preserved as field nodes. */
export const ALLOWED_FIELD_NAMES: ReadonlySet<string> = new Set([
  'PAGE', 'NUMPAGES', 'SECTIONPAGES', 'DATE', 'TIME', 'CREATEDATE', 'SAVEDATE', 'PRINTDATE',
  'TITLE', 'AUTHOR', 'REF', 'PAGEREF', 'SEQ', 'STYLEREF',
])

const FIELD_FORMATS: Readonly<Record<string, string>> = Object.freeze({
  roman: 'lowerRoman', ROMAN: 'upperRoman', alphabetic: 'lowerLetter', ALPHABETIC: 'upperLetter', Arabic: 'decimal',
})

const BOOKMARK_NAME = /^[\p{L}_][\p{L}\p{N}_-]{0,99}$/u

const plainText = (items: readonly DocumentJSON[]): string => items.map((item) => item.type === 'text' ? item.text ?? '' : item.type === 'hardBreak' ? '\n' : '').join('')

class Importer {
  readonly assets = new AssetRegistry()
  readonly issues = new IssueCollector()
  readonly stats: DocxImportStats = { paragraphs: 0, tables: 0, images: 0, objects: 0, comments: 0, footnotes: 0, endnotes: 0, trackedChanges: 0, sections: 0, pages: null }
  readonly theme: DocxTheme
  readonly styles: DocxStyles
  readonly numbering: DocxNumbering
  readonly lists = new Map<string, ListDefinition>()
  readonly notes: Record<string, DocumentJSON> = {}
  readonly headers: Record<string, DocumentJSON> = {}
  readonly headerIds = new Map<string, string>()
  readonly sections: El[] = []
  readonly fonts = new Set<string>()
  readonly linkedBookmarks = new Set<string>()
  readonly blockIds = new Set<string>()
  readonly drawingStats = { images: 0, objects: 0 }
  /** Word comment id → the comment, its thread root, and the text it was made on. */
  readonly commentInfo = new Map<string, { comment: DocumentComment; root: string | null; quote: string }>()
  private readonly noteElements = new Map<'footnote' | 'endnote', { part: Part; notes: Map<string, El> }>()
  private blockCount = 0
  private hunk = 0
  private readonly main: Part

  constructor(readonly pkg: DocxPackage) {
    this.main = pkg.part(pkg.mainPart)
    const theme = pkg.related(pkg.mainPart, 'theme')
    this.theme = readTheme(theme ? pkg.root(theme.target) : null)
    const styles = pkg.related(pkg.mainPart, 'styles')
    this.styles = readStyles(styles ? pkg.root(styles.target) : null, this.theme)
    const numbering = pkg.related(pkg.mainPart, 'numbering')
    this.numbering = readNumbering(numbering ? pkg.root(numbering.target) : null, this.styles, this.theme)
    if (this.numbering.approximated) this.issues.add('layout_simplified', 'list numbering formats shown as numbers', this.numbering.approximated)
    for (const kind of ['footnote', 'endnote'] as const) {
      const relationship = pkg.related(pkg.mainPart, `${kind}s`)
      if (!relationship) continue
      const notes = new Map<string, El>()
      for (const element of kids(pkg.root(relationship.target), `w:${kind}`)) {
        const type = attr(element, 'type')
        const id = attr(element, 'id')
        if (id !== null && (!type || type === 'normal')) notes.set(id, element)
      }
      this.noteElements.set(kind, { part: pkg.part(relationship.target), notes })
    }
  }

  // --------------------------------------------------------------------------- entry

  parse(): DocxParseResult {
    const document = this.pkg.root(this.pkg.mainPart)
    const body = child(document, 'w:body')
    if (!body) throw new DocxError('office_file_unreadable', 'This document has no body')
    this.readComments()
    const story = this.story(this.main, 'body')
    const blocks = this.blocks(kids(body), story, null, 0)
    const finalSection = child(body, 'w:sectPr')
    if (finalSection) this.sections.push(finalSection)
    this.closeStory(story, blocks)
    if (!this.sections.length) this.sections.push(body)

    const sections: Record<string, SectionPatch> = {}
    this.sections.forEach((sectPr, index) => {
      sections[index === 0 ? DEFAULT_SECTION_ID : `section-${index}`] = this.section(sectPr)
    })
    this.stats.sections = this.sections.length
    const settings = this.settings()
    const styles = this.documentStyles()
    for (const font of [this.styles.defaults.run.fontFamily]) if (font) this.fonts.add(font)
    this.reportFonts()
    this.stats.images = this.drawingStats.images
    this.stats.objects = this.drawingStats.objects
    const comments = [...this.commentInfo.values()].map(({ comment, quote }) => ({ ...comment, quote: comment.parentId ? null : quote.slice(0, 1000) || null }))
    const model: DocumentModel = {
      body: { type: 'doc', content: this.pruneBookmarks(blocks.length ? blocks : [{ type: 'paragraph' }]) },
      notes: Object.fromEntries(Object.entries(this.notes).map(([id, note]) => [id, { ...note, content: this.pruneBookmarks(note.content ?? []) }])),
      headers: Object.fromEntries(Object.entries(this.headers).map(([id, header]) => [id, { ...header, content: this.pruneBookmarks(header.content ?? []) }])),
      defaults: this.styles.defaults,
      styles,
      lists: Object.fromEntries(this.lists),
      sections,
      comments,
      settings,
    }
    return {
      model,
      assets: [...this.assets.assets.values()],
      warnings: this.issues.warnings,
      unsupported: this.issues.unsupported,
      summary: this.summary(),
      stats: this.stats,
    }
  }

  private story(part: Part, kind: Story['kind']): Story {
    return { part, kind, fields: [], comments: new Map(), bookmarks: [], pending: [], trimNextSpace: false, carry: null }
  }

  /** Flushes what a story left open (a TOC field that never ended). */
  private closeStory(story: Story, blocks: DocumentJSON[]): void {
    if (story.pending.length) blocks.push(...story.pending.splice(0))
    story.fields.length = 0
  }

  private drawingContext(story: Story): DrawingContext {
    return { theme: this.theme, pkg: this.pkg, part: story.part, assets: this.assets, issues: this.issues, stats: this.drawingStats }
  }

  // --------------------------------------------------------------------------- blocks

  /** Block-level content of a body, cell, header, note, or content control. */
  private blocks(elements: readonly El[], story: Story, cell: CellContext | null, depth: number): DocumentJSON[] {
    const out: DocumentJSON[] = []
    if (depth > MAX_DEPTH) {
      this.issues.add('dropped', 'deeply nested content')
      return out
    }
    for (const element of elements) {
      switch (key(element)) {
        case 'w:p': out.push(...this.paragraph(element, story, cell, depth)); break
        case 'w:tbl': {
          const table = this.table(element, story, depth)
          if (table) out.push(...story.pending.splice(0), table)
          break
        }
        case 'w:sdt': {
          this.contentControl(element)
          out.push(...this.blocks(kids(child(element, 'w:sdtContent')), story, cell, depth + 1))
          break
        }
        case 'w:customXml': case 'w:smartTag': out.push(...this.blocks(kids(element), story, cell, depth + 1)); break
        case 'mc:AlternateContent': out.push(...this.blocks(kids(alternateBranch(element)), story, cell, depth + 1)); break
        case 'w:ins': case 'w:del': case 'w:moveTo': case 'w:moveFrom': out.push(...this.blocks(kids(element), story, cell, depth + 1)); break
        case 'w:bookmarkStart': this.bookmark(element, story.bookmarks); break
        case 'w:commentRangeStart': this.openComment(element, story); break
        case 'w:commentRangeEnd': story.comments.delete(attr(element, 'id') ?? ''); break
        case 'm:oMathPara': {
          const math = readMath(element, this.drawingContext(story))
          if (math) out.push({ type: 'paragraph', content: [math] })
          break
        }
        case 'w:altChunk': this.issues.add('dropped', 'embedded HTML or RTF content'); break
        case 'w:sectPr': case 'w:bookmarkEnd': case 'w:proofErr': case 'w:permStart': case 'w:permEnd': case 'w:tblPr': case 'w:tcPr':
        case 'w:moveFromRangeStart': case 'w:moveFromRangeEnd': case 'w:moveToRangeStart': case 'w:moveToRangeEnd':
        case 'w:customXmlInsRangeStart': case 'w:customXmlInsRangeEnd': case 'w:customXmlDelRangeStart': case 'w:customXmlDelRangeEnd':
          break
        default:
          if (textOf(element).trim()) this.issues.add('dropped', `unsupported content (${element.localName})`)
      }
      if (this.blockCount > MAX_BLOCKS) throw new DocxError('office_file_too_large', 'This document is too large to edit')
    }
    return out
  }

  private contentControl(element: El): void {
    const properties = child(element, 'w:sdtPr')
    if (!properties || child(properties, 'w:docPartObj') || child(properties, 'w:docPartList')) return
    // Plain grouping controls are not worth mentioning; form controls are.
    if (child(properties, 'w:text') || child(properties, 'w:comboBox') || child(properties, 'w:dropDownList') || child(properties, 'w:date') || child(properties, 'w:picture')) {
      this.issues.add('dropped', 'content controls (their text is kept)')
    }
  }

  private bookmark(element: El, into: string[]): void {
    const name = attr(element, 'name')
    if (!name || name === '_GoBack' || !BOOKMARK_NAME.test(name) || into.includes(name) || into.length >= 20) return
    into.push(name)
  }

  /** Drops Word's hidden bookmarks (TOC targets, …) that nothing links to. */
  private pruneBookmarks(blocks: DocumentJSON[]): DocumentJSON[] {
    const visit = (node: DocumentJSON) => {
      const names = node.attrs?.bookmarks
      if (Array.isArray(names)) {
        const kept = names.filter((name: string) => !name.startsWith('_') || this.linkedBookmarks.has(name))
        if (kept.length) node.attrs!.bookmarks = kept
        else delete node.attrs!.bookmarks
      }
      node.content?.forEach(visit)
    }
    blocks.forEach(visit)
    return blocks
  }

  // --------------------------------------------------------------------------- paragraphs

  private styleDefines(styleId: string | null, prop: string, part: 'paragraph' | 'run'): boolean {
    return styleChain(this.styles, styleId ?? 'Normal').some((style) => (style[part] as Record<string, unknown>)[prop] !== undefined)
  }

  private paragraph(element: El, story: Story, cell: CellContext | null, depth: number): DocumentJSON[] {
    this.blockCount++
    const read = readParagraphProps(child(element, 'w:pPr'), this.theme)
    const styleId = read.styleId ? this.styles.ids.get(read.styleId) ?? read.styleId : null
    const knownStyle = styleId && this.styles.styles.get(styleId)?.type === 'paragraph' ? styleId : null
    const paragraphStyle = knownStyle === 'Normal' ? null : knownStyle
    const attrs: Record<string, unknown> = { ...read.props }
    if (read.frame) this.issues.add('layout_simplified', 'positioned paragraphs (frames)')
    if (read.propertyChange) this.countAccepted('paragraph formatting changes')
    // Table-style paragraph formatting sits under the paragraph style: it applies where the style is silent.
    if (cell) {
      for (const [prop, value] of Object.entries(cell.format.paragraph)) {
        if (attrs[prop] === undefined && !this.styleDefines(paragraphStyle, prop, 'paragraph')) attrs[prop] = value
      }
    }
    if (paragraphStyle) attrs.styleId = paragraphStyle
    this.listAttrs(read, paragraphStyle, attrs)
    // Word leaves HTML-style automatic spacing out between list items, as contextual spacing does.
    if (read.autoSpacing && attrs.contextualSpacing === undefined && ((typeof attrs.listId === 'string' && attrs.listId !== LIST_NONE) || (attrs.listId === undefined && styleChain(this.styles, paragraphStyle ?? 'Normal').some((style) => style.numId !== null && style.numId !== '0')))) {
      attrs.contextualSpacing = true
    }
    const mark = { ...read.mark.props }
    delete mark.hidden
    if (Object.keys(mark).length) attrs.markFormat = mark
    this.trackFonts(mark)
    const paraId = attr(element, 'paraId', 'w14')
    if (story.kind === 'body' && paraId && /^[0-9A-Fa-f]{8}$/.test(paraId) && !this.blockIds.has(paraId.toUpperCase())) {
      this.blockIds.add(paraId.toUpperCase())
      attrs.blockId = paraId.toUpperCase()
    }
    const bookmarks = story.bookmarks.splice(0)

    const suppressedAtStart = story.fields.some((frame) => frame.suppress)
    const base: RunProps = {}
    if (cell) {
      for (const [prop, value] of Object.entries(cell.format.run)) {
        if (prop !== 'hidden' && !this.styleDefines(paragraphStyle, prop, 'run')) (base as Record<string, unknown>)[prop] = value
      }
    }
    const state: RunState = { link: null, revision: null, base, paragraphStyle }
    const items: DocumentJSON[] = []
    let suppressedInside = false
    const before = story.fields.length
    this.inlines(kids(element), story, state, items, bookmarks, depth)
    if (story.fields.some((frame) => frame.suppress) || story.fields.length !== before) suppressedInside ||= story.fields.some((frame) => frame.suppress)
    // A field whose result goes on past this paragraph keeps its content as plain content.
    for (const frame of story.fields) {
      if (frame.phase === 'result' && !frame.suppress && !frame.transparent) {
        items.push(...frame.result.splice(0))
        frame.transparent = true
      }
    }
    if (bookmarks.length) attrs.bookmarks = bookmarks
    this.checkbox(items, attrs)
    this.groupSuggestions(items, story, read)
    const pending = story.pending.splice(0)
    const visible = items.filter((item) => !isMarker(item) || item.type === BREAK)
    if ((suppressedAtStart || suppressedInside) && !visible.some((item) => item.type !== BREAK)) {
      // Only a TOC's cached entries: the TOC block stands for them.
      return cell ? [] : pending
    }
    this.stats.paragraphs++
    const blocks = this.splitAtPageBreaks(items, attrs, cell !== null)
    if (read.sectPr && story.kind === 'body' && !cell) {
      this.sections.push(read.sectPr)
      blocks.push({ type: 'sectionBreak', attrs: { sectionId: `section-${this.sections.length}` } })
    }
    return cell ? blocks : [...pending, ...blocks]
  }

  private listAttrs(read: ReturnType<typeof readParagraphProps>, paragraphStyle: string | null, attrs: Record<string, unknown>): void {
    const styleList = styleChain(this.styles, paragraphStyle ?? 'Normal').find((style) => style.numId !== null)
    if (read.numId === '0') {
      if (styleList) attrs.listId = LIST_NONE
      return
    }
    if (read.numId !== null) {
      const list = this.list(read.numId)
      if (!list) return
      attrs.listId = list
      attrs.listLevel = read.level ?? styleList?.level ?? 0
      return
    }
    // A level without a list id changes the level of the style's list.
    if (read.level !== null && styleList) attrs.listLevel = read.level
  }

  /** The list id for a `numId`, registering its definition on first use. */
  private list(numId: string): string | null {
    if (numId === '0') return null
    if (!this.lists.has(numId)) {
      const definition = this.numbering.lists.get(numId)
      if (!definition) return null
      this.lists.set(numId, structuredClone(definition))
      for (const level of definition.levels) if (level.marker?.fontFamily && !isSymbolFont(level.marker.fontFamily)) this.fonts.add(level.marker.fontFamily)
    }
    return numId
  }

  /** A leading checkbox control in a list paragraph makes it a checklist item. */
  private checkbox(items: DocumentJSON[], attrs: Record<string, unknown>): void {
    const index = items.findIndex((item) => item.type === CHECKBOX)
    if (index < 0) return
    const first = index === 0 || items.slice(0, index).every((item) => item.type === 'text' && !item.text?.trim())
    const listId = typeof attrs.listId === 'string' && attrs.listId !== LIST_NONE ? attrs.listId : null
    const definition = listId ? this.lists.get(listId) : null
    for (let position = items.length - 1; position >= 0; position--) {
      const item = items[position]!
      if (item.type !== CHECKBOX) continue
      const checked = item.attrs?.checked === true
      if (position === index && first && definition) {
        items.splice(0, index + 1)
        const next = items[0]
        if (next?.type === 'text' && next.text?.startsWith(' ')) {
          if (next.text.length > 1) next.text = next.text.slice(1)
          else items.shift()
        }
        attrs.checked = checked
        const level = definition.levels[Number(attrs.listLevel ?? 0)]
        if (level && (level.format === 'none' || level.format === 'bullet')) {
          level.format = 'check'
          level.text = ''
        }
      } else {
        items[position] = { type: 'text', text: checked ? '☒' : '☐', ...(item.marks ? { marks: item.marks } : {}) }
      }
    }
  }

  /**
   * Gives tracked changes their hunk ids: a run of changes by one author at one time (a typed
   * phrase, or a replacement's deletion and insertion) is one suggestion to accept or reject.
   * A paragraph that is inserted or deleted whole becomes a block suggestion.
   */
  private groupSuggestions(items: DocumentJSON[], story: Story, read: ReturnType<typeof readParagraphProps>): void {
    let previous: { key: string; id: string } | null = story.carry
    story.carry = null
    const content = items.filter((item) => !isMarker(item))
    for (const item of content) {
      const suggestion = item.marks?.find((mark) => mark.type === 'suggestionInsert' || mark.type === 'suggestionDelete')
      if (!suggestion) {
        previous = null
        continue
      }
      const groupKey = `${suggestion.attrs?.author ?? ''}|${suggestion.attrs?.date ?? ''}`
      if (!previous || previous.key !== groupKey) {
        previous = { key: groupKey, id: `t${++this.hunk}` }
        this.stats.trackedChanges++
      }
      suggestion.attrs = { ...suggestion.attrs, id: previous.id }
    }
    for (const item of content) {
      const format = item.marks?.find((mark) => mark.type === 'suggestionFormat')
      if (format) format.attrs = { ...format.attrs, id: `f${++this.hunk}` }
    }
    const markRevision = read.markInserted ?? read.markDeleted
    if (!markRevision) return
    const kind = read.markInserted ? 'insert' : 'delete'
    const markName = kind === 'insert' ? 'suggestionInsert' : 'suggestionDelete'
    const whole = content.every((item) => item.marks?.some((mark) => mark.type === markName))
    if (!whole) {
      // Splitting or joining a paragraph cannot be a suggestion here: the split is kept.
      this.countAccepted('split or joined paragraphs')
      return
    }
    const groupKey = `${markRevision.author ?? ''}|${markRevision.date ?? ''}`
    const last = content.at(-1)?.marks?.find((mark) => mark.type === markName)?.attrs?.id as string | undefined
    const id = last && previous?.key === groupKey ? last : `t${++this.hunk}`
    if (!last) this.stats.trackedChanges++
    read.props = { ...read.props }
    ;(items as DocumentJSON[] & { blockSuggestion?: string }).blockSuggestion = `${kind}|${IMPORT_CHANGE_ID}|${id}`
    story.carry = { key: groupKey, id }
  }

  /** Splits a paragraph at page breaks: page breaks are blocks in the Docs model. */
  private splitAtPageBreaks(items: DocumentJSON[] & { blockSuggestion?: string }, attrs: Record<string, unknown>, inCell: boolean): DocumentJSON[] {
    const blocks: DocumentJSON[] = []
    let current: DocumentJSON[] = []
    let first = true
    const paragraph = (content: DocumentJSON[]): DocumentJSON => {
      const own: Record<string, unknown> = first ? { ...attrs } : { ...attrs, blockId: undefined, bookmarks: undefined, pageBreakBefore: undefined }
      if (items.blockSuggestion) own.suggestion = items.blockSuggestion
      for (const name of Object.keys(own)) if (own[name] === undefined || own[name] === null) delete own[name]
      first = false
      return { type: 'paragraph', ...(Object.keys(own).length ? { attrs: own } : {}), ...(content.length ? { content } : {}) }
    }
    let breaks = 0
    for (const item of items) {
      if (item.type === CHECKBOX) continue
      if (item.type !== BREAK) {
        current.push(item)
        continue
      }
      breaks++
      // Page breaks in table cells do nothing in Word's layout either.
      if (inCell) continue
      if (current.length) blocks.push(paragraph(current))
      current = []
      blocks.push({ type: 'pageBreak' })
    }
    // A paragraph that only held a page break is the break itself.
    if (current.length || !breaks || inCell) blocks.push(paragraph(current))
    return blocks
  }

  // --------------------------------------------------------------------------- inline content

  private inlines(elements: readonly El[], story: Story, state: RunState, out: DocumentJSON[], bookmarks: string[], depth: number): void {
    if (depth > MAX_DEPTH * 2) return
    for (const element of elements) {
      switch (key(element)) {
        case 'w:r': this.run(element, story, state, out); break
        case 'w:hyperlink': {
          const id = attr(element, 'id', 'r')
          const anchor = attr(element, 'anchor')
          const relationship = id ? story.part.rels.get(id) : undefined
          const target = relationship?.external ? relationship.target : null
          const href = safeHref(target ? `${target}${anchor ? `#${anchor}` : ''}` : anchor ? `#${anchor}` : null)
          if (href?.startsWith('#') && !story.fields.some((frame) => frame.suppress)) this.linkedBookmarks.add(href.slice(1))
          this.inlines(kids(element), story, { ...state, link: href ?? state.link }, out, bookmarks, depth + 1)
          break
        }
        case 'w:ins': case 'w:moveTo': case 'w:del': case 'w:moveFrom': {
          const kind = key(element) === 'w:ins' || key(element) === 'w:moveTo' ? 'insert' : 'delete'
          this.inlines(kids(element), story, { ...state, revision: { kind, revision: readRevision(element) } }, out, bookmarks, depth + 1)
          break
        }
        case 'w:fldSimple': {
          this.fieldBegin(story, null)
          story.fields.at(-1)!.instruction = attr(element, 'instr') ?? ''
          this.fieldSeparate(story)
          this.inlines(kids(element), story, state, out, bookmarks, depth + 1)
          this.fieldEnd(story, out)
          break
        }
        case 'w:sdt': {
          const checkbox = firstDescendant(child(element, 'w:sdtPr'), 'w14:checkbox')
          if (checkbox) {
            const checked = onOff(child(checkbox, 'w14:checked')) === true
            this.emit(story, out, { type: CHECKBOX, attrs: { checked }, ...this.markSet(state, story, {}, null) })
            break
          }
          this.contentControl(element)
          this.inlines(kids(child(element, 'w:sdtContent')), story, state, out, bookmarks, depth + 1)
          break
        }
        case 'w:smartTag': case 'w:customXml': case 'w:dir': case 'w:bdo': this.inlines(kids(element), story, state, out, bookmarks, depth + 1); break
        case 'mc:AlternateContent': this.inlines(kids(alternateBranch(element)), story, state, out, bookmarks, depth + 1); break
        case 'w:commentRangeStart': this.openComment(element, story); break
        case 'w:commentRangeEnd': story.comments.delete(attr(element, 'id') ?? ''); break
        case 'w:bookmarkStart': this.bookmark(element, bookmarks); break
        case 'm:oMath': case 'm:oMathPara': {
          const math = readMath(element, this.drawingContext(story))
          if (math) this.emit(story, out, { ...math, ...this.markSet(state, story, {}, null, true) })
          break
        }
        case 'w:subDoc': this.issues.add('dropped', 'linked subdocuments'); break
        case 'w:pPr': case 'w:bookmarkEnd': case 'w:proofErr': case 'w:permStart': case 'w:permEnd': case 'w:rPr':
        case 'w:moveFromRangeStart': case 'w:moveFromRangeEnd': case 'w:moveToRangeStart': case 'w:moveToRangeEnd':
          break
        default:
          // Unknown wrappers (newer Word versions) keep their runs.
          if (kids(element).length) this.inlines(kids(element), story, state, out, bookmarks, depth + 1)
      }
    }
  }

  private openComment(element: El, story: Story): void {
    const id = attr(element, 'id')
    if (id === null) return
    const info = this.commentInfo.get(id)
    if (info?.root) story.comments.set(id, info.root)
  }

  /** Routes an inline item: into an open field's result, nowhere (suppressed), or the paragraph. */
  private emit(story: Story, out: DocumentJSON[], item: DocumentJSON): void {
    if (story.fields.some((frame) => frame.suppress)) return
    const top = story.fields.at(-1)
    if (top && top.phase === 'instruction') return
    if (top && !top.transparent) top.result.push(item)
    else out.push(item)
    if (item.type === 'text' && story.comments.size) {
      for (const [id] of story.comments) {
        const info = this.commentInfo.get(id)
        if (info && info.quote.length < 1000) info.quote += item.text ?? ''
      }
    }
  }

  /** The marks of content: direct formatting (over table-style formatting), link, comments, suggestion. */
  private markSet(state: RunState, story: Story, props: ImportedRunProps, characterStyle: string | null, plainObject = false): { marks?: Mark[] } {
    const marks: Mark[] = []
    if (!plainObject) {
      const run: RunProps = mergeProps(this.characterBase(state.base, characterStyle), props as RunProps)
      if (run.bold) marks.push({ type: 'bold' })
      if (run.italic) marks.push({ type: 'italic' })
      if (run.underline) marks.push(run.underline === 'single' ? { type: 'underline' } : { type: 'underline', attrs: { variant: run.underline } })
      if (run.doubleStrike) marks.push({ type: 'strike', attrs: { double: true } })
      else if (run.strike) marks.push({ type: 'strike' })
      if (run.verticalAlign === 'superscript') marks.push({ type: 'superscript' })
      if (run.verticalAlign === 'subscript') marks.push({ type: 'subscript' })
      if (run.highlight) marks.push({ type: 'highlight', attrs: { color: run.highlight } })
      const style: Record<string, unknown> = {}
      // Links carry their own look: the Hyperlink style is implied (and written back on export).
      if (characterStyle && !(state.link && characterStyle === 'Hyperlink')) style.styleId = characterStyle
      for (const prop of ['fontFamily', 'fontSize', 'color', 'backgroundColor', 'caps', 'letterSpacing'] as const) {
        if (run[prop] !== undefined && run[prop] !== null) style[prop] = run[prop]
      }
      if (Object.keys(style).length) marks.push({ type: 'textStyle', attrs: style })
      this.trackFonts(run)
    }
    if (state.link) marks.push({ type: 'link', attrs: { href: state.link } })
    for (const thread of new Set(story.comments.values())) marks.push({ type: 'comment', attrs: { threadId: thread } })
    if (state.revision) {
      const { revision } = state.revision
      marks.push({
        type: state.revision.kind === 'insert' ? 'suggestionInsert' : 'suggestionDelete',
        attrs: { id: '', changeId: IMPORT_CHANGE_ID, ...(revision.author ? { author: revision.author } : {}), ...(revision.date ? { date: revision.date } : {}) },
      })
    }
    return marks.length ? { marks } : {}
  }

  /** Table-style run formatting a character style overrides. */
  private characterBase(base: RunProps, characterStyle: string | null): RunProps {
    if (!characterStyle || !Object.keys(base).length) return base
    const filtered: Record<string, unknown> = {}
    for (const [prop, value] of Object.entries(base)) if (!this.styleDefines(characterStyle, prop, 'run')) filtered[prop] = value
    return filtered as RunProps
  }

  private trackFonts(props: RunProps): void {
    if (props.fontFamily && !isSymbolFont(props.fontFamily)) this.fonts.add(props.fontFamily)
  }

  private run(element: El, story: Story, state: RunState, out: DocumentJSON[]): void {
    const rPr = child(element, 'w:rPr')
    const { props, styleId } = readRunProps(rPr, this.theme)
    const characterStyle = styleId ? this.styles.ids.get(styleId) ?? styleId : null
    const validCharacterStyle = characterStyle && this.styles.styles.get(characterStyle)?.type === 'character' && characterStyle !== 'DefaultParagraphFont' ? characterStyle : null
    if (props.hidden || (validCharacterStyle && styleChain(this.styles, validCharacterStyle).some((style) => style.run.hidden))) {
      if (textOf(element).trim()) this.issues.add('dropped', 'hidden text')
      return
    }
    const markSet = this.markSet(state, story, props, validCharacterStyle)
    const change = child(rPr, 'w:rPrChange')
    if (change) {
      const previous = readRunProps(child(change, 'w:rPr'), this.theme)
      const revision = readRevision(change)
      const before = this.markSet({ ...state, link: null, revision: null }, { ...story, comments: new Map() }, previous.props, previous.styleId ? this.styles.ids.get(previous.styleId) ?? previous.styleId : null).marks ?? []
      ;(markSet.marks ??= []).push({
        type: 'suggestionFormat',
        attrs: { id: '', changeId: IMPORT_CHANGE_ID, ...(revision.author ? { author: revision.author } : {}), ...(revision.date ? { date: revision.date } : {}), previous: JSON.stringify(before) },
      })
      this.stats.trackedChanges++
    }
    const fonts = child(rPr, 'w:rFonts')
    const symbolFont = isSymbolFont(props.fontFamily) ? props.fontFamily : null
    let text = ''
    let customMark: DocumentJSON | null = null
    const flush = () => {
      if (!text) return
      if (customMark) {
        customMark.attrs = { ...customMark.attrs, customMark: text.slice(0, 10) }
        customMark = null
        text = ''
        return
      }
      if (story.trimNextSpace) {
        story.trimNextSpace = false
        if (text.startsWith(' ')) text = text.slice(1)
        if (!text) return
      }
      this.emit(story, out, { type: 'text', text, ...markSet })
      text = ''
    }
    for (const node of kids(element)) {
      switch (key(node)) {
        case 't': case 'w:t': case 'w:delText': {
          const value = node.textContent ?? ''
          text += symbolFont ? [...value].map((character) => symbolCharacter(symbolFont, character.codePointAt(0)!) ?? character).join('') : value
          break
        }
        case 'w:instrText': case 'w:delInstrText': {
          const top = story.fields.at(-1)
          if (top?.phase === 'instruction') top.instruction += node.textContent ?? ''
          break
        }
        case 'w:tab': case 'w:ptab': text += '\t'; break
        case 'w:noBreakHyphen': text += '‑'; break
        case 'w:softHyphen': text += '­'; break
        case 'w:sym': {
          const code = parseInt(attr(node, 'char') ?? '', 16)
          const font = attr(node, 'font') ?? attr(fonts, 'ascii')
          if (Number.isFinite(code)) text += symbolCharacter(font, code) ?? String.fromCodePoint(code >= 0xf000 && code <= 0xf0ff ? code - 0xf000 : code)
          break
        }
        case 'w:br': case 'w:cr': {
          const type = attr(node, 'type')
          flush()
          if (type === 'page') this.emit(story, out, { type: BREAK })
          else this.emit(story, out, { type: 'hardBreak', ...(type === 'column' ? { attrs: { kind: 'column' } } : {}), ...markSet })
          break
        }
        case 'w:fldChar': {
          flush()
          const type = attr(node, 'fldCharType')
          if (type === 'begin') this.fieldBegin(story, node, markSet.marks)
          else if (type === 'separate') this.fieldSeparate(story)
          else if (type === 'end') this.fieldEnd(story, out)
          break
        }
        case 'w:drawing': {
          flush()
          const drawing = readDrawing(node, this.drawingContext(story))
          if (drawing) this.emit(story, out, { ...drawing, ...this.markSet(state, story, {}, null, true) })
          break
        }
        case 'w:pict': case 'w:object': {
          flush()
          const object = readVml(node, this.drawingContext(story))
          if (object) this.emit(story, out, { ...object, ...this.markSet(state, story, {}, null, true) })
          break
        }
        case 'mc:AlternateContent': {
          flush()
          const object = readAlternateContent(node, this.drawingContext(story))
          if (object) this.emit(story, out, { ...object, ...this.markSet(state, story, {}, null, true) })
          break
        }
        case 'w:footnoteReference': case 'w:endnoteReference': {
          flush()
          const reference = this.noteReference(node, key(node) === 'w:footnoteReference' ? 'footnote' : 'endnote')
          if (reference) {
            const item: DocumentJSON = { ...reference, ...this.markSet(state, story, {}, null, true) }
            this.emit(story, out, item)
            if (/^(1|true|on)$/.test(attr(node, 'customMarkFollows') ?? '')) customMark = item
          }
          break
        }
        case 'w:footnoteRef': case 'w:endnoteRef': story.trimNextSpace = true; break
        case 'w:pgNum': flush(); this.emit(story, out, { type: 'field', attrs: { kind: 'page' }, ...markSet }); break
        case 'w:contentPart': this.issues.add('dropped', 'ink'); break
        case 'w:ruby': text += textOf(path(node, 'w:rubyBase')); break
        case 'w:rPr': case 'w:lastRenderedPageBreak': case 'w:annotationRef': case 'w:commentReference': case 'w:separator':
        case 'w:continuationSeparator': case 'w:dayShort': case 'w:monthShort': case 'w:yearShort': case 'w:dayLong':
        case 'w:monthLong': case 'w:yearLong':
          break
        default:
          break
      }
    }
    flush()
  }

  // --------------------------------------------------------------------------- fields

  private fieldBegin(story: Story, begin: El | null, marks?: Mark[]): void {
    const checkBox = path(begin, 'w:ffData', 'w:checkBox')
    let checkbox: boolean | null = null
    if (checkBox) checkbox = onOff(child(checkBox, 'w:checked')) ?? onOff(child(checkBox, 'w:default')) === true
    story.fields.push({ instruction: '', phase: 'instruction', result: [], suppress: false, transparent: false, marks, checkbox })
  }

  private fieldName(frame: FieldFrame): string {
    return frame.instruction.trim().split(/\s+/)[0]?.toUpperCase() ?? ''
  }

  private fieldSeparate(story: Story): void {
    const frame = story.fields.at(-1)
    if (!frame || frame.phase === 'result') return
    frame.phase = 'result'
    const name = this.fieldName(frame)
    if (name === 'TOC') {
      frame.suppress = true
      story.pending.push(this.tableOfContents(frame.instruction))
    } else if (FIELD_KINDS[name]) {
      // Computed fields show their cached result only as the node's value.
      frame.transparent = false
    }
  }

  private fieldEnd(story: Story, out: DocumentJSON[]): void {
    const frame = story.fields.pop()
    if (!frame) return
    const instruction = frame.instruction.trim().replace(/\s+/g, ' ')
    const name = this.fieldName(frame)
    const parent = story.fields.at(-1)
    // A field inside another field's instruction (`IF { PAGE } = 1 …`) adds its value to it.
    if (parent?.phase === 'instruction') {
      parent.instruction += plainText(frame.result)
      return
    }
    if (frame.suppress) {
      if (name === 'TOC' && frame.phase === 'instruction') story.pending.push(this.tableOfContents(instruction))
      return
    }
    if (frame.transparent) return
    const emit = (item: DocumentJSON) => this.emit(story, out, item)
    if (name === 'TOC') {
      story.pending.push(this.tableOfContents(instruction))
      return
    }
    if (frame.checkbox !== null) {
      emit({ type: 'text', text: frame.checkbox ? '☒' : '☐', ...(frame.marks ? { marks: frame.marks } : {}) })
      this.issues.add('dropped', 'form fields (their values are kept)')
      return
    }
    if (name === 'HYPERLINK') {
      const match = /HYPERLINK\s+"([^"]*)"(?:.*?\\l\s+"([^"]+)")?/i.exec(instruction) ?? /HYPERLINK\s+\\l\s+"([^"]+)"/i.exec(instruction)
      const target = match ? (match[2] ? `${match[1] ?? ''}#${match[2]}` : match[1]!.startsWith('\\') ? null : match[1]) : null
      const anchorOnly = /HYPERLINK\s+\\l\s+"([^"]+)"/i.exec(instruction)
      const href = safeHref(anchorOnly ? `#${anchorOnly[1]}` : target?.startsWith('#') || !target ? target : target)
      if (href?.startsWith('#')) this.linkedBookmarks.add(href.slice(1))
      for (const item of frame.result) {
        if (href && !isMarker(item) && !item.marks?.some((mark) => mark.type === 'link')) {
          item.marks = [...(item.marks ?? []).flatMap((mark) => {
            if (mark.type !== 'textStyle' || mark.attrs?.styleId !== 'Hyperlink') return [mark]
            const { styleId: _styleId, ...rest } = mark.attrs
            void _styleId
            return Object.keys(rest).length ? [{ ...mark, attrs: rest }] : []
          }), { type: 'link', attrs: { href } }]
        }
        emit(item)
      }
      return
    }
    if (name.startsWith('FORM')) this.issues.add('dropped', 'form fields (their values are kept)')
    const cached = plainText(frame.result)
    const richResult = frame.result.some((item) => item.type !== 'text' && item.type !== 'hardBreak')
    const kind = FIELD_KINDS[name]
    if (kind || (ALLOWED_FIELD_NAMES.has(name) && !richResult && cached.length <= 200)) {
      const attrs: Record<string, unknown> = { kind: kind ?? 'other', instruction: instruction.slice(0, 1000) }
      const format = /\\\*\s*(\w+)/.exec(instruction)?.[1]
      const date = /\\@\s*"([^"]{1,100})"/.exec(instruction)?.[1]
      if (date) attrs.format = date
      else if (format && FIELD_FORMATS[format]) attrs.format = FIELD_FORMATS[format]
      if (cached) attrs.cached = cached.slice(0, 1000)
      const marks = frame.result.find((item) => item.marks)?.marks ?? frame.marks
      emit({ type: 'field', attrs, ...(marks?.length ? { marks: marks.filter((mark) => mark.type !== 'link') } : {}) })
      return
    }
    for (const item of frame.result) emit(item)
  }

  private tableOfContents(instruction: string): DocumentJSON {
    const attrs: Record<string, unknown> = { instruction: instruction.trim().slice(0, 500) }
    const levels = /\\o\s+"(\d)-(\d)"/.exec(instruction)
    if (levels) {
      attrs.minLevel = Number(levels[1])
      attrs.maxLevel = Number(levels[2])
    }
    attrs.hyperlinks = /\\h\b/.test(instruction)
    attrs.pageNumbers = !/\\n(\s|$)/.test(instruction)
    return { type: 'tableOfContents', attrs }
  }

  // --------------------------------------------------------------------------- notes

  private noteReference(element: El, kind: 'footnote' | 'endnote'): DocumentJSON | null {
    const id = attr(element, 'id')
    const source = this.noteElements.get(kind)
    const note = id === null ? undefined : source?.notes.get(id)
    if (id === null || !source || !note) return null
    const noteId = `${kind}-${id}`
    if (!this.notes[noteId]) {
      this.notes[noteId] = { type: 'doc', content: [] }
      this.stats[kind === 'footnote' ? 'footnotes' : 'endnotes']++
      const story = this.story(source.part, 'note')
      const blocks = this.blocks(kids(note), story, null, 1)
      this.closeStory(story, blocks)
      this.notes[noteId] = { type: 'doc', content: blocks.length ? blocks : [{ type: 'paragraph' }] }
    }
    return { type: 'noteRef', attrs: { noteId, kind } }
  }

  // --------------------------------------------------------------------------- comments

  private readComments(): void {
    const relationship = this.pkg.related(this.pkg.mainPart, 'comments')
    const root = relationship ? this.pkg.root(relationship.target) : null
    if (!root) return
    // Replies and resolved state (Word 2013+) are keyed by the comment's last paragraph's paraId.
    const extended = new Map<string, { parent: string | null; done: boolean }>()
    const extendedPart = this.pkg.related(this.pkg.mainPart, 'commentsExtended')
    for (const element of kids(extendedPart ? this.pkg.root(extendedPart.target) : null)) {
      const paraId = attr(element, 'paraId')
      if (paraId) extended.set(paraId.toUpperCase(), { parent: attr(element, 'paraIdParent')?.toUpperCase() ?? null, done: /^(1|true)$/.test(attr(element, 'done') ?? '') })
    }
    // Exact UTC times (Word 2019+): paraId → durableId → dateUtc.
    const durable = new Map<string, string>()
    const idsPart = this.pkg.related(this.pkg.mainPart, 'commentsIds')
    for (const element of kids(idsPart ? this.pkg.root(idsPart.target) : null)) {
      const paraId = attr(element, 'paraId')
      const durableId = attr(element, 'durableId')
      if (paraId && durableId) durable.set(paraId.toUpperCase(), durableId.toUpperCase())
    }
    const utc = new Map<string, string>()
    const extensiblePart = this.pkg.related(this.pkg.mainPart, 'commentsExtensible')
    for (const element of kids(extensiblePart ? this.pkg.root(extensiblePart.target) : null)) {
      const durableId = attr(element, 'durableId')
      const date = attr(element, 'dateUtc')
      if (durableId && date) utc.set(durableId.toUpperCase(), date)
    }
    const byParaId = new Map<string, string>()
    const pending: { id: string; paraId: string | null }[] = []
    for (const element of kids(root, 'w:comment').slice(0, 20_000)) {
      const id = attr(element, 'id')
      if (id === null || this.commentInfo.has(id)) continue
      const paragraphs = kids(element, 'w:p')
      const paraId = attr(paragraphs.at(-1), 'paraId', 'w14')?.toUpperCase() ?? null
      if (paraId) byParaId.set(paraId, id)
      const dateUtc = paraId ? utc.get(durable.get(paraId) ?? '') : undefined
      const date = dateUtc ?? attr(element, 'date')
      const comment: DocumentComment = {
        id,
        parentId: null,
        author: (attr(element, 'author') ?? '').slice(0, 200),
        authorId: null,
        initials: attr(element, 'initials')?.slice(0, 20) ?? null,
        text: paragraphs.map((paragraph) => this.commentText(paragraph)).join('\n'),
        createdAt: date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : '1970-01-01T00:00:00.000Z',
        editedAt: null,
        resolved: false,
        resolvedBy: null,
        resolvedAt: null,
        quote: null,
      }
      this.commentInfo.set(id, { comment, root: id, quote: '' })
      pending.push({ id, paraId })
      this.stats.comments++
    }
    for (const { id, paraId } of pending) {
      const info = extended.get(paraId ?? '')
      if (!info) continue
      const entry = this.commentInfo.get(id)!
      const parent = info.parent ? byParaId.get(info.parent) : undefined
      if (parent && parent !== id) {
        entry.comment.parentId = parent
        entry.root = null
      }
      if (info.done) entry.comment.resolved = true
    }
    // A reply's thread is its top comment; resolving is per thread.
    for (const entry of this.commentInfo.values()) {
      let parent = entry.comment.parentId
      for (let depth = 0; parent && depth < 32; depth++) {
        const next = this.commentInfo.get(parent)?.comment.parentId
        if (!next) break
        parent = next
      }
      if (parent) entry.comment.parentId = parent
    }
  }

  private commentText(paragraph: El): string {
    let out = ''
    const stack = [paragraph]
    const ordered: El[] = []
    while (stack.length) {
      const element = stack.pop()!
      ordered.push(element)
      const children = kids(element)
      for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]!)
    }
    for (const element of ordered) {
      switch (key(element)) {
        case 'w:t': out += element.textContent ?? ''; break
        case 'w:tab': out += '\t'; break
        case 'w:br': case 'w:cr': out += '\n'; break
      }
    }
    return out
  }

  // --------------------------------------------------------------------------- tables

  private table(element: El, story: Story, depth: number): DocumentJSON | null {
    this.blockCount++
    this.stats.tables++
    const tblPr = child(element, 'w:tblPr')
    const rawStyle = val(child(tblPr, 'w:tblStyle'))
    const mappedStyle = rawStyle ? this.styles.ids.get(rawStyle) ?? rawStyle : null
    const styleId = mappedStyle && this.styles.styles.get(mappedStyle)?.type === 'table' ? mappedStyle : null
    const conditionsStyle = styleId ?? this.styles.defaultTableStyle
    const conditions = tableConditions(this.styles, conditionsStyle)
    const look = child(tblPr, 'w:tblLook')
    const lookValue = parseInt(attr(look, 'val') ?? '04A0', 16) || 0
    const flag = (name: string, bit: number) => {
      const value = attr(look, name)
      return value !== null ? /^(1|true|on)$/.test(value) : (lookValue & bit) !== 0
    }
    const firstRow = flag('firstRow', 0x20)
    const lastRow = flag('lastRow', 0x40)
    const firstColumn = flag('firstColumn', 0x80)
    const lastColumn = flag('lastColumn', 0x100)
    const rowBands = !flag('noHBand', 0x200)
    const columnBands = !flag('noVBand', 0x400)
    const styleChainList = styleChain(this.styles, conditionsStyle)
    const rowBand = styleChainList[0]?.rowBand ?? 1
    const colBand = styleChainList[0]?.colBand ?? 1

    const grid = kids(child(element, 'w:tblGrid'), 'w:gridCol').slice(0, MAX_TABLE_COLUMNS).map((column) => twipsAttr(column, 'w') ?? 0)
    const tableMargins = readCellMargins(child(tblPr, 'w:tblCellMar'))

    interface RawCell { element: El | null; column: number; span: number; merge: 'restart' | 'continue' | null; filler?: boolean }
    interface RawRow { element: El; cells: RawCell[]; header: boolean; height: number | null; heightRule: string | null; cantSplit: boolean; revision: 'insert' | 'delete' | null }
    const rows: RawRow[] = []
    const rowElements = this.tableRows(element, depth)
    for (const row of rowElements) {
      const trPr = child(row, 'w:trPr')
      let column = Math.max(0, Math.min(MAX_TABLE_COLUMNS, intAttr(child(trPr, 'w:gridBefore'), 'val') ?? 0))
      const cells: RawCell[] = []
      if (column > 0) cells.push({ element: null, column: 0, span: column, merge: null, filler: true })
      for (const cell of this.tableCells(row, depth)) {
        if (column >= MAX_TABLE_COLUMNS) break
        const tcPr = child(cell, 'w:tcPr')
        const remaining = MAX_TABLE_COLUMNS - column
        const span = Math.max(1, Math.min(remaining, intAttr(child(tcPr, 'w:gridSpan'), 'val') ?? 1))
        const vMerge = child(tcPr, 'w:vMerge')
        const merge = vMerge ? (val(vMerge) === 'restart' ? 'restart' : 'continue') : null
        if (child(tcPr, 'w:cellIns') || child(tcPr, 'w:cellDel') || child(tcPr, 'w:cellMerge')) this.countAccepted('inserted or deleted table cells')
        // Legacy horizontal merges (`w:hMerge`) join a continuing cell into the previous one.
        if (val(child(tcPr, 'w:hMerge')) === 'continue' && cells.length && !cells.at(-1)!.filler) {
          const prev = cells.at(-1)!
          const nextSpan = Math.min(MAX_TABLE_COLUMNS - prev.column, prev.span + span)
          column = prev.column + nextSpan
          prev.span = nextSpan
          continue
        }
        cells.push({ element: cell, column, span, merge })
        column += span
      }
      const after = Math.max(0, Math.min(MAX_TABLE_COLUMNS - column, intAttr(child(trPr, 'w:gridAfter'), 'val') ?? 0))
      if (after > 0) cells.push({ element: null, column, span: after, merge: null, filler: true })
      const heightElement = child(trPr, 'w:trHeight')
      const inserted = child(trPr, 'w:ins')
      const deleted = child(trPr, 'w:del')
      if (child(trPr, 'w:trPrChange')) this.countAccepted('table formatting changes')
      rows.push({
        element: row, cells, header: onOff(child(trPr, 'w:tblHeader')) === true,
        height: twipsAttr(heightElement, 'val'), heightRule: attr(heightElement, 'hRule'),
        cantSplit: onOff(child(trPr, 'w:cantSplit')) === true, revision: inserted ? 'insert' : deleted ? 'delete' : null,
      })
    }
    if (!rows.length) return null
    let columns = Math.min(grid.length, MAX_TABLE_COLUMNS)
    for (const row of rows) {
      let end = 0
      for (const cell of row.cells) {
        const right = cell.column + cell.span
        if (right > end) end = right
      }
      if (end > columns) columns = end
    }
    columns = Math.min(columns, MAX_TABLE_COLUMNS)
    // Rows short of the grid get filler cells, so the table is rectangular (editors would add them anyway).
    for (const row of rows) {
      let end = 0
      for (const cell of row.cells) {
        const right = cell.column + cell.span
        if (right > end) end = right
      }
      if (end < columns) row.cells.push({ element: null, column: end, span: columns - end, merge: null, filler: true })
    }
    if (child(tblPr, 'w:tblPrChange')) this.countAccepted('table formatting changes')

    const headerRows = rows.findIndex((row) => !row.header)
    const leadingHeaders = headerRows < 0 ? rows.length : headerRows
    const origins = new Map<number, DocumentJSON>()
    const json: DocumentJSON[] = []
    rows.forEach((row, rowIndex) => {
      const cells: DocumentJSON[] = []
      const dataIndex = rowIndex - (firstRow ? 1 : 0)
      for (const cell of row.cells) {
        if (cell.merge === 'continue') {
          const origin = origins.get(cell.column)
          if (origin && (origin.attrs!.colspan ?? 1) === cell.span) {
            origin.attrs!.rowspan = Number(origin.attrs!.rowspan ?? 1) + 1
            continue
          }
        }
        const applicable: TableCondition[] = ['wholeTable']
        const columnData = cell.column - (firstColumn ? 1 : 0)
        if (columnBands && columnData >= 0 && !(firstColumn && cell.column === 0) && !(lastColumn && cell.column + cell.span === columns)) {
          applicable.push(Math.floor(columnData / colBand) % 2 === 0 ? 'band1Vert' : 'band2Vert')
        }
        const isFirstRow = firstRow && rowIndex === 0
        const isLastRow = lastRow && rowIndex === rows.length - 1
        if (rowBands && dataIndex >= 0 && !isFirstRow && !isLastRow) applicable.push(Math.floor(dataIndex / rowBand) % 2 === 0 ? 'band1Horz' : 'band2Horz')
        if (firstColumn && cell.column === 0) applicable.push('firstCol')
        if (lastColumn && cell.column + cell.span === columns) applicable.push('lastCol')
        if (isFirstRow) applicable.push('firstRow')
        if (isLastRow) applicable.push('lastRow')
        if (isFirstRow && firstColumn && cell.column === 0) applicable.push('nwCell')
        if (isFirstRow && lastColumn && cell.column + cell.span === columns) applicable.push('neCell')
        if (isLastRow && firstColumn && cell.column === 0) applicable.push('swCell')
        if (isLastRow && lastColumn && cell.column + cell.span === columns) applicable.push('seCell')
        const format = this.mergedCellFormat(conditions, applicable)
        const cellJSON = this.cell(cell, format, story, depth, tableMargins, grid, rowIndex < leadingHeaders)
        if (cell.merge === 'restart' || cell.merge === null) origins.set(cell.column, cellJSON)
        for (let column = cell.column + 1; column < cell.column + cell.span; column++) origins.delete(column)
        cells.push(cellJSON)
      }
      const attrs: Record<string, unknown> = {}
      if (row.height !== null && row.height > 0 && row.heightRule !== 'auto') {
        attrs.height = row.height
        if (row.heightRule === 'exact') attrs.heightRule = 'exact'
      }
      if (row.cantSplit) attrs.cantSplit = true
      if (row.revision) {
        attrs.suggestion = `${row.revision}|${IMPORT_CHANGE_ID}|t${++this.hunk}`
        this.stats.trackedChanges++
      }
      if (cells.length) json.push({ type: 'tableRow', ...(Object.keys(attrs).length ? { attrs } : {}), content: cells })
    })
    if (!json.length) return null

    const attrs: Record<string, unknown> = {}
    if (styleId) attrs.styleId = styleId
    const alignment = val(child(tblPr, 'w:jc'))
    if (alignment === 'center') attrs.align = 'center'
    else if (alignment === 'right' || alignment === 'end') attrs.align = 'right'
    const indent = twipsAttr(child(tblPr, 'w:tblInd'), 'w')
    if (indent !== null && indent !== 0 && (attr(child(tblPr, 'w:tblInd'), 'type') ?? 'dxa') === 'dxa') attrs.indent = indent
    const width = child(tblPr, 'w:tblW')
    const widthType = attr(width, 'type') ?? 'dxa'
    if (widthType === 'pct') {
      const fraction = percent(attr(width, 'w'))
      if (fraction !== null && fraction > 0) {
        attrs.width = Math.round(fraction * 10000) / 100
        attrs.widthType = 'pct'
      }
    } else if (widthType === 'dxa') {
      const points = twipsAttr(width, 'w')
      if (points !== null && points > 0) {
        attrs.width = points
        attrs.widthType = 'pt'
      }
    }
    if (val(child(tblPr, 'w:tblLayout')) === 'fixed') attrs.layout = 'fixed'
    let styleBorders: BorderSet | null = null
    for (const style of styleChainList.reverse()) if (style.tableBorders) styleBorders = Object.assign(styleBorders ?? {}, style.tableBorders)
    const ownBorders = readBorders(child(tblPr, 'w:tblBorders'), this.theme)
    const borders = styleBorders || ownBorders ? { ...styleBorders, ...ownBorders } : null
    if (borders) attrs.borders = borders
    return { type: 'table', ...(Object.keys(attrs).length ? { attrs } : {}), content: json }
  }

  private tableRows(element: El | null | undefined, depth = 0): El[] {
    if (!element) return []
    if (depth > MAX_DEPTH) {
      this.issues.add('dropped', 'deeply nested content')
      return []
    }
    const rows: El[] = []
    for (const kid of kids(element)) {
      const name = key(kid)
      if (name === 'w:tr') rows.push(kid)
      else if (name === 'w:sdt') rows.push(...this.tableRows(child(kid, 'w:sdtContent'), depth + 1))
      else if (name === 'w:customXml' || name === 'w:ins' || name === 'w:del') rows.push(...this.tableRows(kid, depth + 1))
    }
    return rows
  }

  private tableCells(row: El | null | undefined, depth = 0): El[] {
    if (!row) return []
    if (depth > MAX_DEPTH) {
      this.issues.add('dropped', 'deeply nested content')
      return []
    }
    const cells: El[] = []
    for (const kid of kids(row)) {
      const name = key(kid)
      if (name === 'w:tc') cells.push(kid)
      else if (name === 'w:sdt') cells.push(...this.tableCells(child(kid, 'w:sdtContent'), depth + 1))
      else if (name === 'w:customXml') cells.push(...this.tableCells(kid, depth + 1))
    }
    return cells
  }

  private mergedCellFormat(conditions: Partial<Record<TableCondition, CellFormat>>, applicable: TableCondition[]): CellFormat {
    let merged: CellFormat = { paragraph: {}, run: {}, shading: null, borders: null, verticalAlign: null }
    for (const condition of applicable) {
      const format = conditions[condition]
      if (!format) continue
      merged = {
        paragraph: mergeProps(merged.paragraph, format.paragraph),
        run: mergeProps(merged.run, format.run),
        shading: format.shading ?? merged.shading,
        borders: format.borders ? { ...merged.borders, ...format.borders } : merged.borders,
        verticalAlign: format.verticalAlign ?? merged.verticalAlign,
      }
    }
    return merged
  }

  private cell(cell: { element: El | null; column: number; span: number; filler?: boolean }, format: CellFormat, story: Story, depth: number, tableMargins: Record<string, number> | null | undefined, grid: number[], header: boolean): DocumentJSON {
    const attrs: Record<string, unknown> = {}
    if (cell.span > 1) attrs.colspan = cell.span
    const widths = grid.slice(cell.column, cell.column + cell.span).map((points) => Math.round(points * 96 / 72))
    if (widths.length === cell.span && widths.every((width) => width > 0)) attrs.colwidth = widths
    if (cell.filler || !cell.element) {
      const none = { style: 'none', width: 0, color: null }
      attrs.borders = { top: none, right: none, bottom: none, left: none }
      return { type: header ? 'tableHeader' : 'tableCell', attrs, content: [{ type: 'paragraph' }] }
    }
    const tcPr = child(cell.element, 'w:tcPr')
    const shading = shadingColor(child(tcPr, 'w:shd'), this.theme) ?? format.shading
    if (shading) attrs.backgroundColor = shading
    const vAlign = val(child(tcPr, 'w:vAlign'))
    const verticalAlign = vAlign === 'center' ? 'middle' : vAlign === 'bottom' ? 'bottom' : vAlign === 'top' ? 'top' : format.verticalAlign
    if (verticalAlign && verticalAlign !== 'top') attrs.verticalAlign = verticalAlign
    const ownBorders = readBorders(child(tcPr, 'w:tcBorders'), this.theme)
    const conditionBorders = format.borders ? Object.fromEntries(Object.entries(format.borders).filter(([side]) => side === 'top' || side === 'bottom' || side === 'left' || side === 'right')) : null
    const borders = ownBorders || (conditionBorders && Object.keys(conditionBorders).length) ? { ...conditionBorders, ...ownBorders } : null
    if (borders) attrs.borders = borders
    const padding = readCellMargins(child(tcPr, 'w:tcMar')) ?? tableMargins
    if (padding) attrs.padding = padding
    if (child(tcPr, 'w:textDirection') && val(child(tcPr, 'w:textDirection')) !== 'lrTb') this.issues.add('layout_simplified', 'vertical text in table cells')
    const content = this.blocks(kids(cell.element).filter((kid) => key(kid) !== 'w:tcPr'), story, { format }, depth + 1)
    // Cells hold no page-level blocks.
    const blocks = content.filter((block) => block.type !== 'pageBreak' && block.type !== 'sectionBreak' && block.type !== 'tableOfContents')
    return { type: header ? 'tableHeader' : 'tableCell', ...(Object.keys(attrs).length ? { attrs } : {}), content: blocks.length ? blocks : [{ type: 'paragraph' }] }
  }

  // --------------------------------------------------------------------------- sections, headers, settings

  private section(sectPr: El): SectionPatch {
    const patch: SectionPatch = {}
    if (key(sectPr) !== 'w:sectPr') return patch
    const size = child(sectPr, 'w:pgSz')
    const width = twipsAttr(size, 'w')
    const height = twipsAttr(size, 'h')
    if (width && height) {
      patch.pageWidth = width
      patch.pageHeight = height
    }
    const orientation = attr(size, 'orient')
    patch.orientation = orientation === 'landscape' || (!orientation && width && height && width > height) ? 'landscape' : 'portrait'
    const margins = child(sectPr, 'w:pgMar')
    const marginKeys = [['marginTop', 'top'], ['marginRight', 'right'], ['marginBottom', 'bottom'], ['marginLeft', 'left'], ['marginHeader', 'header'], ['marginFooter', 'footer'], ['marginGutter', 'gutter']] as const
    for (const [prop, name] of marginKeys) {
      const value = twipsAttr(margins, name)
      if (value !== null) patch[prop] = value
    }
    const columns = child(sectPr, 'w:cols')
    const count = intAttr(columns, 'num')
    if (count && count > 1) {
      patch.columns = Math.min(count, 45)
      const space = twipsAttr(columns, 'space')
      if (space !== null) patch.columnSpace = space
      if (/^(1|true|on)$/.test(attr(columns, 'sep') ?? '')) patch.columnSeparator = true
      if (/^(0|false|off)$/.test(attr(columns, 'equalWidth') ?? '')) {
        const widths = kids(columns, 'w:col').map((column) => twipsAttr(column, 'w') ?? 0)
        if (widths.length === count && widths.every((value) => value > 0)) patch.columnWidths = widths
      }
    }
    const type = val(child(sectPr, 'w:type'))
    if (type === 'continuous' || type === 'evenPage' || type === 'oddPage') patch.start = type
    else if (type === 'nextColumn') patch.start = 'continuous'
    if (onOff(child(sectPr, 'w:titlePg'))) patch.titlePage = true
    const numbers = child(sectPr, 'w:pgNumType')
    const start = intAttr(numbers, 'start')
    if (start !== null && start >= 0) patch.pageNumberStart = start
    const format = attr(numbers, 'fmt')
    if (format && format !== 'decimal') patch.pageNumberFormat = format
    const vertical = val(child(sectPr, 'w:vAlign'))
    if (vertical === 'center' || vertical === 'bottom' || vertical === 'both') patch.verticalAlign = vertical
    for (const reference of [...kids(sectPr, 'w:headerReference'), ...kids(sectPr, 'w:footerReference')]) {
      const kind = key(reference) === 'w:headerReference' ? 'header' : 'footer'
      const type = attr(reference, 'type') ?? 'default'
      const slot = `${kind}${type === 'first' ? 'First' : type === 'even' ? 'Even' : 'Default'}` as const
      const id = this.headerFooter(attr(reference, 'id', 'r'))
      if (id) patch[slot] = id
    }
    if (child(sectPr, 'w:pgBorders')) this.issues.add('layout_simplified', 'page borders')
    if (child(sectPr, 'w:lnNumType')) this.issues.add('layout_simplified', 'line numbers')
    if (child(sectPr, 'w:sectPrChange')) this.countAccepted('page setup changes')
    return patch
  }

  private headerFooter(relationshipId: string | null): string | null {
    const relationship = relationshipId ? this.main.rels.get(relationshipId) : undefined
    if (!relationship || relationship.external) return null
    const existing = this.headerIds.get(relationship.target)
    if (existing) return existing
    const root = this.pkg.root(relationship.target)
    if (!root) return null
    const name = relationship.target.slice(relationship.target.lastIndexOf('/') + 1).replace(/\.xml$/i, '').replace(/[^\w-]/g, '').slice(0, 60) || 'header'
    let id = name
    for (let index = 2; Object.values(Object.fromEntries(this.headerIds)).includes(id); index++) id = `${name}-${index}`
    this.headerIds.set(relationship.target, id)
    const story = this.story(this.pkg.part(relationship.target), 'header')
    const blocks = this.blocks(kids(root), story, null, 1)
    this.closeStory(story, blocks)
    this.headers[id] = { type: 'doc', content: blocks.length ? blocks : [{ type: 'paragraph' }] }
    return id
  }

  private settings(): DocumentSettingsPatch {
    const patch: DocumentSettingsPatch = {}
    const relationship = this.pkg.related(this.pkg.mainPart, 'settings')
    const root = relationship ? this.pkg.root(relationship.target) : null
    if (root) {
      if (onOff(child(root, 'w:evenAndOddHeaders'))) patch.evenAndOddHeaders = true
      const tab = measure(val(child(root, 'w:defaultTabStop')), 20)
      if (tab !== null && tab > 0 && tab !== 36) patch.defaultTabStop = tab
      const footnote = NOTE_FORMATS[val(path(root, 'w:footnotePr', 'w:numFmt')) ?? '']
      if (footnote && footnote !== 'decimal') patch.footnoteFormat = footnote
      const endnote = NOTE_FORMATS[val(path(root, 'w:endnotePr', 'w:numFmt')) ?? '']
      if (endnote && endnote !== 'lowerRoman') patch.endnoteFormat = endnote
      if (child(root, 'w:documentProtection') && /^(1|true|on)$/.test(attr(child(root, 'w:documentProtection'), 'enforcement') ?? '')) {
        this.issues.add('dropped', 'editing restrictions')
      }
    }
    const styles = this.pkg.related(this.pkg.mainPart, 'styles')
    const language = val(path(this.pkg.root(styles?.target ?? ''), 'w:docDefaults', 'w:rPrDefault', 'w:rPr', 'w:lang'))
    if (language && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(language)) patch.language = language
    // Core properties (`docProps/core.xml`).
    for (const relationship of this.pkg.rels('').values()) {
      if (relationship.external) continue
      if (relationship.type === 'core-properties') {
        const core = this.pkg.root(relationship.target)
        for (const element of kids(core)) {
          const value = (element.textContent ?? '').trim()
          if (!value) continue
          switch (element.localName) {
            case 'title': patch.title = value.slice(0, 1000); break
            case 'subject': patch.subject = value.slice(0, 1000); break
            case 'description': patch.description = value.slice(0, 10_000); break
            case 'keywords': patch.keywords = value.slice(0, 1000); break
          }
        }
      } else if (relationship.type === 'extended-properties') {
        const pages = Number(kids(this.pkg.root(relationship.target)).find((element) => element.localName === 'Pages')?.textContent)
        if (Number.isInteger(pages) && pages > 0) this.stats.pages = pages
      }
    }
    if (this.hasMacrosOrActiveX()) {
      this.issues.add('macros_removed', 'macros or ActiveX controls')
    }
    return patch
  }

  /** Scans all package entries and `.rels` parts for VBA/ActiveX regardless of `macroEnabled`. */
  private hasMacrosOrActiveX(): boolean {
    if (this.pkg.info.macroEnabled) return true
    for (const entry of this.pkg.zip.entries) {
      if (BLOCKED_PART_PATH.test(entry.path)) return true
      const contentType = this.pkg.contentType(entry.path)
      if (contentType && /(?:vba|macro|activex)/i.test(contentType)) return true
      if (entry.path.toLowerCase().endsWith('.rels')) {
        const owner = entry.path.toLowerCase() === '_rels/.rels'
          ? ''
          : entry.path.replace(/(^|\/)_rels\/([^/]+)\.rels$/i, '$1$2')
        for (const relationship of this.pkg.rels(owner).values()) {
          if (isMacroOrActiveXRelationship(relationship.typeUri, relationship.target)) return true
        }
      }
    }
    return false
  }

  private documentStyles(): Record<string, DocumentStyle> {
    const styles: Record<string, DocumentStyle> = {}
    for (const style of this.styles.styles.values()) {
      if (this.neutralDefault(style)) continue
      const document = toDocumentStyle(style, (numId) => this.list(numId))
      if (!document) continue
      this.trackFonts(document.run)
      styles[document.id] = document
    }
    return styles
  }

  /**
   * Word's empty default character style and a default table style with only Word's own cell
   * margins: what every exported file declares anyway, so they are not stored.
   */
  private neutralDefault(style: DocxStyle): boolean {
    const empty = (props: object) => Object.keys(props).length === 0
    if (style.basedOn || !empty(style.paragraph) || !empty(style.run)) return false
    if (style.id === this.styles.defaultCharacterStyle) return style.type === 'character'
    if (style.id !== this.styles.defaultTableStyle || style.type !== 'table' || style.tableBorders) return false
    const whole = style.conditions.wholeTable
    if (whole && (!empty(whole.paragraph) || !empty(whole.run) || whole.borders || whole.shading || whole.verticalAlign)) return false
    const padding = style.cellPadding ?? {}
    return Object.entries(padding).every(([side, value]) => value === ((side === 'left' || side === 'right') ? 5.4 : 0))
  }

  private reportFonts(): void {
    for (const font of this.fonts) {
      const name = font.toLowerCase()
      if (AVAILABLE_FONTS.has(name) || AVAILABLE_FONT_PREFIXES.some((prefix) => name.startsWith(prefix))) continue
      this.issues.add('fonts_substituted', font)
    }
  }

  private countAccepted(what: string): void {
    this.issues.add('tracked_changes_accepted', what)
  }

  private summary(): string {
    const parts: string[] = []
    const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
    if (this.stats.pages) parts.push(plural(this.stats.pages, 'page', 'pages'))
    else parts.push(plural(this.stats.paragraphs, 'paragraph', 'paragraphs'))
    if (this.stats.tables) parts.push(plural(this.stats.tables, 'table', 'tables'))
    if (this.stats.images) parts.push(plural(this.stats.images, 'image', 'images'))
    if (this.stats.comments) parts.push(plural(this.stats.comments, 'comment', 'comments'))
    if (this.stats.footnotes + this.stats.endnotes) parts.push(plural(this.stats.footnotes + this.stats.endnotes, 'note', 'notes'))
    if (this.stats.trackedChanges) parts.push(plural(this.stats.trackedChanges, 'tracked change', 'tracked changes'))
    return parts.join(', ')
  }
}

/**
 * Reads a `.docx` (or `.docm`, `.dotx`, `.dotm`) into the Docs model, its assets, and a
 * fidelity report. Synchronous and pure (Node and browsers). Throws `DocxError` for files that
 * are not Word documents, are damaged, password-protected, or too large.
 */
export function parseDocx(bytes: Uint8Array): DocxParseResult {
  const pkg = new DocxPackage(bytes)
  return new Importer(pkg).parse()
}

export interface DocxImportOptions {
  /**
   * Converts a picture browsers cannot show (EMF, WMF, TIFF) to PNG, or returns null. Without
   * it (or when it fails) the picture keeps its format and is reported as not shown.
   */
  convertImage?: (bytes: Uint8Array, mimeType: string) => Promise<Uint8Array | null>
  /**
   * Used for dry-run previews (when `convertImage` is omitted): returns whether the real import
   * would convert this picture, so `images_not_shown` reflects only pictures that won't be shown.
   */
  willConvertImage?: (bytes: Uint8Array, mimeType: string) => boolean
}

export interface DocxImportResult extends DocxParseResult {
  /** The document as one Yjs update (a new document's whole state). */
  update: Uint8Array
}

/** Replaces asset digests in every story (pictures, previews, bundles). */
function replaceAssets(model: DocumentModel, replacements: ReadonlyMap<string, string>): void {
  if (!replacements.size) return
  const visit = (node: DocumentJSON) => {
    const attrs = node.attrs
    if (attrs) {
      for (const name of ['asset', 'preview'] as const) {
        const value = attrs[name]
        if (typeof value === 'string' && replacements.has(value)) attrs[name] = replacements.get(value)
      }
    }
    node.content?.forEach(visit)
  }
  visit(model.body)
  Object.values(model.notes).forEach(visit)
  Object.values(model.headers).forEach(visit)
}

/**
 * Imports a `.docx`: parses it, converts pictures browsers cannot show (when a converter is
 * given), and writes the model into a new Y.Doc. Throws `DocxError` for unusable files.
 */
export async function importDocx(bytes: Uint8Array, options: DocxImportOptions = {}): Promise<DocxImportResult> {
  const parsed = parseDocx(bytes)
  const replacements = new Map<string, string>()
  let notShown = 0
  const assets: ImportedAsset[] = []
  for (const asset of parsed.assets) {
    if (!asset.convert) {
      assets.push(asset)
      continue
    }
    let converted: Uint8Array | null = null
    if (options.convertImage) {
      try {
        converted = await options.convertImage(asset.bytes, asset.mimeType)
      } catch {
        converted = null
      }
    } else if (options.willConvertImage?.(asset.bytes, asset.mimeType)) {
      assets.push(asset)
      continue
    }
    if (converted && sniffImage(converted) === 'png') {
      const sha256 = sha256Hex(converted)
      const size = imageSize(converted, 'png')
      replacements.set(asset.sha256, sha256)
      if (!assets.some((existing) => existing.sha256 === sha256)) {
        assets.push({ sha256, mimeType: 'image/png', bytes: converted, ...(size ? { width: size.width, height: size.height } : {}) })
      }
    } else {
      notShown++
      assets.push(asset)
    }
  }
  replaceAssets(parsed.model, replacements)
  const warnings = [...parsed.warnings]
  if (notShown) warnings.push({ code: 'images_not_shown', message: `Pictures in formats browsers can't show (EMF, WMF, TIFF) (${notShown})`, count: notShown })
  const doc = new Y.Doc()
  try {
    writeDocumentModel(doc, parsed.model, IMPORT_ORIGIN)
  } catch (error) {
    throw new DocxError('office_file_unreadable', 'This document could not be read', { cause: error })
  }
  const update = Y.encodeStateAsUpdate(doc)
  doc.destroy()
  return { ...parsed, assets, warnings, update }
}

/** The transaction origin of an import's writes. */
export const IMPORT_ORIGIN = 'pulpo-docx-import'
