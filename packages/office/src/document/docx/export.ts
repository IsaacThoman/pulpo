/**
 * Docs model → `.docx`, with the `docx` package building the package (sections, page setup,
 * headers and footers, footnotes and endnotes, comments with replies and resolved state,
 * tables, document properties) and the writers in `write.ts` supplying what its options cannot
 * express: run and paragraph properties as the model keeps them, our own list numbering, styles
 * (including table styles), tracked changes, fields, pictures, and preserved objects written
 * back with the parts they refer to. `package.ts`-level fixes happen in `export-package.ts`.
 */
import {
  Column,
  Document,
  Footer,
  Header,
  ImportedXmlComponent,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  type FileChild,
  type IContext,
  type ISectionOptions,
  type IXmlableObject,
  type ParagraphChild,
} from 'docx'
import { normalizeZipPath, parseXmlDocument, readZip, serializeXml, type ZipLimits } from '../../ooxml/index.js'
import type { DocumentComment } from '../comments.js'
import { normalizeColor } from '../css.js'
import { normalizeBorders, normalizeParagraphProps, normalizeRunProps, type BorderSet, type ParagraphProps, type RunProps } from '../format.js'
import { LIST_NONE, type ListDefinition } from '../lists.js'
import { DEFAULT_DOCUMENT_SETTINGS } from '../meta.js'
import { documentAssetReferences, type DocumentModel } from '../model.js'
import { resolveSections, type ResolvedSection, type SectionSetup } from '../sections.js'
import {
  BUILTIN_DOCUMENT_DEFAULTS,
  BUILTIN_STYLES,
  effectiveParagraphProps,
  runPropsFromMarks,
  type DocumentStyle,
  type StyleSheet,
} from '../styles.js'
import type { DocumentJSON } from '../ydoc.js'
import { IMAGE_MIME, sniffImage } from './assets.js'
import {
  BLOCKED_PART_PATH,
  OOXML_BUNDLE_PART,
  isAllowedBundleRelationship,
  readBundleManifest,
  safeExternalUrl,
  safeHref,
  sanitizePreservedTree,
  type BundleManifest,
} from './drawing.js'
import { finishPackage, type ExtraPart, type PendingRelationship } from './export-package.js'
import { ALLOWED_FIELD_NAMES, MAX_TABLE_COLUMNS } from './import.js'
import { NAMESPACES, type El } from './xml.js'
import {
  Literal,
  borderXml,
  cleanText,
  literal,
  paragraphPropsChildren,
  runPropsChildren,
  twips,
  x,
  type XElement,
  type XNode,
} from './write.js'

export interface DocxExportOptions {
  /** An asset's bytes by SHA-256 (images, preserved-object bundles), or null when missing. */
  readAsset: (sha256: string) => Promise<Uint8Array | null> | Uint8Array | null
  /** Written as the document's creator when it has none. */
  creator?: string
}

type Mark = NonNullable<DocumentJSON['marks']>[number]

const REL = {
  image: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
  hyperlink: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
}

const NS = {
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  pic: 'http://schemas.openxmlformats.org/drawingml/2006/picture',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
}

/** Transitional namespace of each Strict one (preserved XML from Strict files is written back as transitional). */
const STRICT_TO_TRANSITIONAL: ReadonlyMap<string, string> = (() => {
  const byPrefix = new Map<string, string>()
  for (const [uri, prefix] of Object.entries(NAMESPACES) as [string, string][]) if (!uri.startsWith('http://purl.oclc.org/')) byPrefix.set(prefix, uri)
  const map = new Map<string, string>()
  for (const [uri, prefix] of Object.entries(NAMESPACES) as [string, string][]) {
    if (uri.startsWith('http://purl.oclc.org/') && byPrefix.has(prefix)) map.set(uri, byPrefix.get(prefix)!)
  }
  map.set('http://purl.oclc.org/ooxml/officeDocument/relationships', NS.r)
  return map
})()

function transitional(xml: string): string {
  if (!xml.includes('purl.oclc.org')) return xml
  let out = xml
  for (const [strict, uri] of STRICT_TO_TRANSITIONAL) out = out.split(strict).join(uri)
  return out
}

/** A bundled part's path under its object's folder: without `word/` or an earlier export's folder. */
const bundlePath = (path: string) => path.replace(/^word\//, '').replace(/^pulpo\/\d+\//, '')

const transitionalRelationshipType = (type: string) => type.replace('http://purl.oclc.org/ooxml/officeDocument/relationships/', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/')

/** A paragraph whose properties are written here (the `docx` package only adds a section's `w:sectPr`). */
class DocxParagraph extends Paragraph {
  constructor(children: readonly unknown[], private readonly pulpoProperties: readonly XNode[], private readonly paraId: string | null) {
    super({ children: children as ParagraphChild[] })
  }

  override prepForXml(context: IContext): IXmlableObject | undefined {
    const result = super.prepForXml(context) as Record<string, unknown> | undefined
    if (!result) return result
    const raw = result['w:p']
    const items: unknown[] = Array.isArray(raw) ? [...raw] : []
    let sectPr: unknown = null
    const at = items.findIndex((item) => !!item && typeof item === 'object' && 'w:pPr' in (item as object))
    if (at >= 0) {
      const own = (items[at] as Record<string, unknown>)['w:pPr']
      if (Array.isArray(own)) sectPr = own.find((item) => !!item && typeof item === 'object' && 'w:sectPr' in (item as object)) ?? null
      items.splice(at, 1)
    }
    const properties: unknown[] = []
    for (const node of this.pulpoProperties) {
      const value = new Literal([node]).prepForXml(context)
      if (value !== undefined) properties.push(value)
    }
    if (sectPr) properties.push(sectPr)
    const attributeIndex = items.findIndex((item) => !!item && typeof item === 'object' && '_attr' in (item as object))
    if (properties.length) items.splice(attributeIndex + 1, 0, { 'w:pPr': properties })
    if (this.paraId) {
      if (attributeIndex >= 0) Object.assign((items[attributeIndex] as { _attr: Record<string, string> })._attr, { 'w14:paraId': this.paraId, 'w14:textId': '77777777' })
      else items.unshift({ _attr: { 'w14:paraId': this.paraId, 'w14:textId': '77777777' } })
    }
    return { 'w:p': items } as IXmlableObject
  }
}

/** A table without borders of its own (the package would add single lines). */
class DocxTable extends Table {
  constructor(options: ConstructorParameters<typeof Table>[0], private readonly ownBorders: boolean) {
    super(options)
  }

  override prepForXml(context: IContext): IXmlableObject | undefined {
    const result = super.prepForXml(context) as Record<string, unknown> | undefined
    if (!result || this.ownBorders) return result
    const items = result['w:tbl']
    if (Array.isArray(items)) {
      for (const item of items) {
        const properties = item && typeof item === 'object' ? (item as Record<string, unknown>)['w:tblPr'] : undefined
        if (Array.isArray(properties)) {
          const index = properties.findIndex((entry) => !!entry && typeof entry === 'object' && 'w:tblBorders' in (entry as object))
          if (index >= 0) properties.splice(index, 1)
        }
      }
    }
    return result as IXmlableObject
  }
}

/** FNV-1a, for stable paragraph ids from block ids that are not Word's. */
function hash32(text: string): number {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value
}

const FIELD_INSTRUCTIONS: Readonly<Record<string, string>> = Object.freeze({
  page: 'PAGE', pages: 'NUMPAGES', sectionPages: 'SECTIONPAGES', date: 'DATE', time: 'TIME', title: 'TITLE', author: 'AUTHOR',
})
const FIELD_FORMAT_SWITCHES: Readonly<Record<string, string>> = Object.freeze({
  lowerRoman: 'roman', upperRoman: 'ROMAN', lowerLetter: 'alphabetic', upperLetter: 'ALPHABETIC', decimal: 'Arabic',
})

const WRAP_ELEMENTS: Readonly<Record<string, string>> = Object.freeze({ square: 'wp:wrapSquare', tight: 'wp:wrapTight', through: 'wp:wrapThrough', topAndBottom: 'wp:wrapTopAndBottom' })

const EMU_PER_PIXEL = 9525
const EMU_PER_POINT = 12700

/** Tight ZIP limits when re-reading preserved-object bundles on export. */
const BUNDLE_ZIP_LIMITS: Readonly<ZipLimits> = Object.freeze({
  maxEntries: 250,
  maxTotalBytes: 64 * 1024 * 1024,
  maxEntryBytes: 60 * 1024 * 1024,
  maxCompressionRatio: 200,
  ratioThresholdBytes: 1024 * 1024,
  maxPathLength: 512,
})
const MAX_BUNDLE_MANIFEST_BYTES = 4 * 1024 * 1024
const MAX_TABLE_ROWSPAN = 1000

interface StoryContext {
  kind: 'body' | 'header' | 'note' | 'comment'
  /** Paragraph ids are written in the body (Word keeps them stable; agents use them). */
  paraIds: boolean
}

interface RevisionInfo { kind: 'insert' | 'delete'; author: string; date: string | null; key: string }

class Exporter {
  readonly sheet: StyleSheet
  readonly extraParts: ExtraPart[] = []
  readonly relationships: PendingRelationship[] = []
  private readonly assets: Map<string, Uint8Array | null>
  private readonly numIds = new Map<string, number>()
  private readonly commentIds = new Map<string, number>()
  private readonly usedCommentIds = new Set<number>()
  private maxCommentId = -1
  private readonly commentsById = new Map<string, DocumentComment>()
  private readonly repliesByThread = new Map<string, DocumentComment[]>()
  private readonly anchoredThreads = new Set<string>()
  private readonly noteIds = new Map<string, { id: number; kind: 'footnote' | 'endnote' }>()
  private readonly footnotes: Record<number, { children: Paragraph[] }> = {}
  private readonly endnotes: Record<number, { children: Paragraph[] }> = {}
  private readonly paraIds = new Set<string>()
  private readonly mediaParts = new Map<string, string>()
  private readonly bundleParts = new Map<string, { prefix: string; manifest: BundleManifest; included: Set<string> } | null>()
  private readonly tocBookmarks = new Map<DocumentJSON, string>()
  private relationshipCounter = 0
  private revisionCounter = 1
  private bookmarkCounter = 1
  private drawingCounter = 1000
  private bundleCounter = 0
  private missingAssets = 0

  constructor(private readonly model: DocumentModel, assets: Map<string, Uint8Array | null>, private readonly options: DocxExportOptions) {
    this.assets = assets
    const styles: Record<string, DocumentStyle> = { ...BUILTIN_STYLES, ...model.styles }
    this.sheet = { defaults: model.defaults ?? BUILTIN_DOCUMENT_DEFAULTS, styles }
    this.assignListIds(model.lists)
    for (const comment of model.comments) {
      this.commentsById.set(comment.id, comment)
      if (/^\d{1,9}$/.test(comment.id)) {
        const numeric = Number(comment.id)
        if (numeric > this.maxCommentId) this.maxCommentId = numeric
      }
    }
    for (const comment of model.comments) {
      if (!comment.parentId) continue
      const replies = this.repliesByThread.get(comment.parentId) ?? []
      replies.push(comment)
      this.repliesByThread.set(comment.parentId, replies)
    }
  }

  // --------------------------------------------------------------------------- ids

  private assignListIds(lists: Record<string, ListDefinition>): void {
    const used = new Set<number>()
    for (const id of Object.keys(lists)) {
      const number = /^\d{1,5}$/.test(id) ? Number(id) : NaN
      if (number >= 1 && number <= 32767 && !used.has(number)) {
        this.numIds.set(id, number)
        used.add(number)
      }
    }
    let maxUsed = 0
    for (const number of used) if (number > maxUsed) maxUsed = number
    let next = maxUsed + 1
    for (const id of Object.keys(lists)) if (!this.numIds.has(id)) this.numIds.set(id, next++)
  }

  numId(listId: string): number | null {
    return this.numIds.get(listId) ?? null
  }

  numberingLists(): { listId: string; numId: number; definition: ListDefinition }[] {
    return Object.entries(this.model.lists).map(([listId, definition]) => ({ listId, numId: this.numIds.get(listId)!, definition }))
  }

  private commentId(id: string): number {
    let value = this.commentIds.get(id)
    if (value === undefined) {
      const number = /^\d{1,9}$/.test(id) ? Number(id) : NaN
      if (Number.isFinite(number) && !this.usedCommentIds.has(number)) {
        value = number
        if (value > this.maxCommentId) this.maxCommentId = value
      } else {
        value = ++this.maxCommentId
      }
      this.usedCommentIds.add(value)
      this.commentIds.set(id, value)
    }
    return value
  }

  private paraId(blockId: unknown): string | null {
    if (typeof blockId !== 'string' || !blockId) return null
    let value = /^[0-9A-Fa-f]{8}$/.test(blockId) ? parseInt(blockId, 16) : NaN
    // Word's ids are below 0x80000000; tiny ones could clash with the ids comments get.
    if (!(value >= 0x1000 && value < 0x80000000)) value = (hash32(blockId) & 0x7fffffff) | 0x10000000
    let id = value.toString(16).toUpperCase().padStart(8, '0')
    while (this.paraIds.has(id)) {
      value = ((value + 1) & 0x7fffffff) | 0x10000000
      id = value.toString(16).toUpperCase().padStart(8, '0')
    }
    this.paraIds.add(id)
    return id
  }

  private readonly commentParaIds = new Map<string, string>()

  private commentParaId(commentId: string): string {
    let id = this.commentParaIds.get(commentId)
    if (!id) this.commentParaIds.set(commentId, id = this.paraId(`comment:${commentId}`)!)
    return id
  }

  /**
   * `word/commentsExtended.xml`: which comments are replies (to their thread's first comment)
   * and which threads are resolved, by the paragraph ids of the comments' last paragraphs.
   */
  commentsExtended(): string | null {
    const entries = this.model.comments.filter((comment) => this.commentParaIds.has(comment.id)).map((comment) => {
      const parent = comment.parentId ? this.commentParaIds.get(comment.parentId) : undefined
      const thread = comment.parentId ? this.commentsById.get(comment.parentId) : comment
      return `<w15:commentEx w15:paraId="${this.commentParaIds.get(comment.id)}"${parent ? ` w15:paraIdParent="${parent}"` : ''} w15:done="${thread?.resolved ? 1 : 0}"/>`
    })
    if (!entries.length) return null
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" mc:Ignorable="w15">${entries.join('')}</w15:commentsEx>`
  }

  private relationship(type: string, target: PendingRelationship['target']): string {
    const id = `rIdPulpo${++this.relationshipCounter}`
    this.relationships.push({ id, type, target })
    return id
  }

  private revision(info: { author: string; date: string | null }): Record<string, string | number> {
    return { 'w:id': this.revisionCounter++, 'w:author': info.author || 'Unknown', ...(info.date ? { 'w:date': info.date.replace(/\.\d{3}Z$/, 'Z') } : {}) }
  }

  // --------------------------------------------------------------------------- blocks

  blocks(blocks: readonly DocumentJSON[], story: StoryContext): FileChild[] {
    const out: FileChild[] = []
    for (const block of blocks) out.push(...this.block(block, story))
    return out
  }

  private block(block: DocumentJSON, story: StoryContext): FileChild[] {
    switch (block.type) {
      case 'paragraph': return [this.paragraph(block, story)]
      case 'table': return [this.table(block, story)]
      case 'pageBreak': return [new DocxParagraph(literal(x('w:r', null, x('w:br', { 'w:type': 'page' }))), [], null)]
      case 'sectionBreak': return []
      case 'horizontalRule':
        return [new DocxParagraph([], paragraphPropsChildren({ borders: { bottom: { style: 'single', width: 0.75, color: '#a0a0a0', space: 1 } } }), story.paraIds ? this.paraId(block.attrs?.blockId) : null)]
      case 'codeBlock': {
        const lines = (block.content ?? []).map((item) => item.text ?? '').join('').split('\n')
        return lines.map((line) => new DocxParagraph(literal(this.textRun(line, { fontFamily: 'Courier New' }, null, false)), paragraphPropsChildren({ spaceAfter: 0, lineSpacing: 1 }), null))
      }
      case 'blockMath':
        return [new DocxParagraph(literal(this.textRun(String(block.attrs?.latex ?? ''), { fontFamily: 'Cambria Math' }, null, false)), paragraphPropsChildren({ textAlign: 'center' }), null)]
      case 'tableOfContents': return [this.tableOfContents(block) as unknown as FileChild]
      case 'preservedBlock': {
        const component = this.preservedComponent(block)
        if (component) return [component as unknown as FileChild]
        return [new DocxParagraph(literal(this.textRun(`[${String(block.attrs?.label ?? 'object')}]`, {}, null, false)), [], null)]
      }
      default:
        return block.content?.length ? this.blocks(block.content, story) : []
    }
  }

  private paragraph(block: DocumentJSON, story: StoryContext): DocxParagraph {
    const attrs = block.attrs ?? {}
    const props: ParagraphProps = normalizeParagraphProps(attrs)
    const styleId = typeof attrs.styleId === 'string' && this.sheet.styles[attrs.styleId] ? attrs.styleId : null
    const listId = typeof attrs.listId === 'string' ? attrs.listId : null
    const level = typeof attrs.listLevel === 'number' ? attrs.listLevel : null
    let numId: number | null = null
    let numLevel: number | null = level
    if (listId === LIST_NONE) {
      numId = 0
      numLevel = 0
    } else if (listId) {
      numId = this.numId(listId)
      numLevel = level ?? 0
    }
    // The block's own suggestion: an inserted or deleted paragraph (mark).
    const suggestion = typeof attrs.suggestion === 'string' ? attrs.suggestion.split('|') : null
    const blockRevision = suggestion && (suggestion[0] === 'insert' || suggestion[0] === 'delete')
      ? this.blockRevision(block, suggestion[0], suggestion[2] ?? '')
      : null
    const markProps: RunProps = normalizeRunProps(attrs.markFormat)
    const markChildren = runPropsChildren(markProps, {
      inserted: blockRevision?.kind === 'insert' ? x('w:ins', this.revision(blockRevision)) : null,
      deleted: blockRevision?.kind === 'delete' ? x('w:del', this.revision(blockRevision)) : null,
    })
    const properties = paragraphPropsChildren(props, {
      styleId,
      numId: numId ?? undefined,
      level: numLevel,
      mark: markChildren.length ? x('w:rPr', null, ...markChildren) : null,
    })
    const children: unknown[] = []
    const bookmarks = Array.isArray(attrs.bookmarks) ? attrs.bookmarks.filter((name): name is string => typeof name === 'string') : []
    for (const name of bookmarks) {
      const id = this.bookmarkCounter++
      children.push(...literal(x('w:bookmarkStart', { 'w:id': id, 'w:name': name }), x('w:bookmarkEnd', { 'w:id': id })))
    }
    // A checklist item starts with Word's checkbox content control.
    const definition = listId && listId !== LIST_NONE ? this.model.lists[listId] : undefined
    const isCheck = definition?.levels[numLevel ?? 0]?.format === 'check'
    if (isCheck) children.push(...literal(this.checkbox(attrs.checked === true), x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, ' '))))
    const toc = this.tocBookmarks.get(block)
    const inline = this.inlines(block.content ?? [], story, blockRevision)
    if (toc) {
      const id = this.bookmarkCounter++
      children.push(...literal(x('w:bookmarkStart', { 'w:id': id, 'w:name': toc })), ...inline, ...literal(x('w:bookmarkEnd', { 'w:id': id })))
    } else {
      children.push(...inline)
    }
    return new DocxParagraph(children, properties, story.paraIds ? this.paraId(attrs.blockId) : null)
  }

  private blockRevision(block: DocumentJSON, kind: 'insert' | 'delete', id: string): RevisionInfo {
    const markName = kind === 'insert' ? 'suggestionInsert' : 'suggestionDelete'
    for (const item of block.content ?? []) {
      const mark = item.marks?.find((candidate) => candidate.type === markName && (!id || candidate.attrs?.id === id))
      if (mark) return { kind, author: String(mark.attrs?.author ?? 'Unknown'), date: typeof mark.attrs?.date === 'string' ? mark.attrs.date : null, key: '' }
    }
    return { kind, author: 'Unknown', date: null, key: '' }
  }

  private checkbox(checked: boolean): XElement {
    const font = 'MS Gothic'
    return x('w:sdt', null,
      x('w:sdtPr', null, x('w14:checkbox', null,
        x('w14:checked', { 'w14:val': checked ? '1' : '0' }),
        x('w14:checkedState', { 'w14:val': '2612', 'w14:font': font }),
        x('w14:uncheckedState', { 'w14:val': '2610', 'w14:font': font }))),
      x('w:sdtContent', null, x('w:r', null, x('w:rPr', null, x('w:rFonts', { 'w:ascii': font, 'w:eastAsia': font, 'w:hAnsi': font })), x('w:t', null, checked ? '☒' : '☐'))))
  }

  // --------------------------------------------------------------------------- inline content

  /**
   * Inline content as paragraph children: runs grouped into hyperlinks and tracked changes, with
   * comment ranges around them.
   */
  private inlines(items: readonly DocumentJSON[], story: StoryContext, blockRevision: RevisionInfo | null): unknown[] {
    const root = x('#root')
    const open = new Set<string>()
    let link: XElement | null = null
    let linkHref: string | null = null
    let change: XElement | null = null
    let changeKey: string | null = null
    const closeChange = () => {
      change = null
      changeKey = null
    }
    const closeLink = () => {
      closeChange()
      link = null
      linkHref = null
    }
    const ids = (thread: string) => [thread, ...(this.repliesByThread.get(thread) ?? []).map((reply) => reply.id)]
    const endThreads = (threads: Iterable<string>) => {
      for (const thread of threads) {
        for (const id of ids(thread)) root.children.push(x('w:commentRangeEnd', { 'w:id': this.commentId(id) }))
        for (const id of ids(thread)) root.children.push(x('w:r', null, x('w:commentReference', { 'w:id': this.commentId(id) })))
        open.delete(thread)
      }
    }
    for (const item of items) {
      const marks = item.marks ?? []
      const threads = story.kind === 'comment' ? [] : marks.filter((mark) => mark.type === 'comment' && typeof mark.attrs?.threadId === 'string' && this.commentsById.has(mark.attrs.threadId as string)).map((mark) => mark.attrs!.threadId as string)
      const ending = [...open].filter((thread) => !threads.includes(thread))
      const starting = threads.filter((thread) => !open.has(thread))
      if (ending.length || starting.length) {
        closeLink()
        endThreads(ending)
        for (const thread of starting) {
          for (const id of ids(thread)) root.children.push(x('w:commentRangeStart', { 'w:id': this.commentId(id) }))
          open.add(thread)
          this.anchoredThreads.add(thread)
        }
      }
      // Equations sit beside runs, not in them.
      if (item.type === 'preservedInline' && /^<m:oMath/.test(String(item.attrs?.xml ?? ''))) {
        closeLink()
        const component = this.preservedComponent(item)
        if (component) root.children.push(component)
        continue
      }
      const linkMark = marks.find((mark) => mark.type === 'link')
      const href = typeof linkMark?.attrs?.href === 'string' ? safeHref(linkMark.attrs.href) : null
      if (href !== linkHref) {
        closeLink()
        if (href) {
          const anchor = href.startsWith('#') ? href.slice(1) : null
          const element: XElement = anchor
            ? x('w:hyperlink', { 'w:anchor': anchor, 'w:history': '1' })
            : x('w:hyperlink', { 'r:id': this.relationship(REL.hyperlink, { url: href }), 'w:history': '1' })
          root.children.push(element)
          link = element
          linkHref = href
        }
      }
      const revision = this.inlineRevision(marks, blockRevision)
      if ((revision?.key ?? null) !== changeKey) {
        closeChange()
        if (revision) {
          const element = x(revision.kind === 'insert' ? 'w:ins' : 'w:del', this.revision(revision))
          ;((link as XElement | null) ?? root).children.push(element)
          change = element
          changeKey = revision.key
        }
      }
      const container = (change as XElement | null) ?? (link as XElement | null) ?? root
      container.children.push(...this.runs(item, marks, revision?.kind === 'delete', !!href))
    }
    closeLink()
    endThreads([...open])
    return root.children.map((node) => node instanceof Literal || !(typeof node === 'object' && 'name' in node) ? node : new Literal([node]))
  }

  private inlineRevision(marks: readonly Mark[], blockRevision: RevisionInfo | null): RevisionInfo | null {
    const mark = marks.find((candidate) => candidate.type === 'suggestionInsert' || candidate.type === 'suggestionDelete')
    if (mark) {
      const kind = mark.type === 'suggestionInsert' ? 'insert' : 'delete'
      const author = String(mark.attrs?.author ?? 'Unknown')
      const date = typeof mark.attrs?.date === 'string' ? mark.attrs.date : null
      return { kind, author, date, key: `${kind}|${String(mark.attrs?.id ?? '')}|${author}|${date ?? ''}` }
    }
    // Content of an inserted or deleted paragraph is part of the change.
    return blockRevision ? { ...blockRevision, key: `${blockRevision.kind}|#block|${blockRevision.author}|${blockRevision.date ?? ''}` } : null
  }

  /** Run properties from marks (plus the paragraph mark's revision bits, for tracked formatting). */
  private runProperties(marks: readonly Mark[], inLink: boolean, extra: RunProps = {}): XElement | null {
    const { run, characterStyle } = runPropsFromMarks(marks)
    const props = { ...extra, ...run }
    const styleId = characterStyle && this.sheet.styles[characterStyle] ? characterStyle : inLink ? 'Hyperlink' : null
    const formatChange = marks.find((mark) => mark.type === 'suggestionFormat')
    let change: XElement | null = null
    if (formatChange) {
      let previous: Mark[] = []
      try {
        const parsed = JSON.parse(String(formatChange.attrs?.previous ?? '[]')) as unknown
        if (Array.isArray(parsed)) previous = parsed as Mark[]
      } catch {
        previous = []
      }
      const before = runPropsFromMarks(previous)
      change = x('w:rPrChange', this.revision({ author: String(formatChange.attrs?.author ?? 'Unknown'), date: typeof formatChange.attrs?.date === 'string' ? formatChange.attrs.date : null }),
        x('w:rPr', null, ...runPropsChildren(before.run, { styleId: before.characterStyle && this.sheet.styles[before.characterStyle] ? before.characterStyle : null })))
    }
    const children = runPropsChildren(props, { styleId, change })
    return children.length ? x('w:rPr', null, ...children) : null
  }

  private textRun(text: string, props: RunProps, rPr: XElement | null, deleted: boolean): XElement {
    const own = rPr ?? (Object.keys(props).length ? x('w:rPr', null, ...runPropsChildren(props)) : null)
    const children: XNode[] = []
    let buffer = ''
    const flush = () => {
      if (buffer) children.push(x(deleted ? 'w:delText' : 'w:t', { 'xml:space': 'preserve' }, buffer))
      buffer = ''
    }
    for (const character of cleanText(text)) {
      switch (character) {
        case '\t': flush(); children.push(x('w:tab')); break
        case '\n': flush(); children.push(x('w:br')); break
        case '‑': flush(); children.push(x('w:noBreakHyphen')); break
        case '­': flush(); children.push(x('w:softHyphen')); break
        default: buffer += character
      }
    }
    flush()
    return x('w:r', null, own, ...children)
  }

  private runs(item: DocumentJSON, marks: readonly Mark[], deleted: boolean, inLink: boolean): XNode[] {
    switch (item.type) {
      case 'text': return item.text ? [this.textRun(item.text, {}, this.runProperties(marks, inLink), deleted)] : []
      case 'hardBreak': return [x('w:r', null, this.runProperties(marks, inLink), x('w:br', item.attrs?.kind === 'column' ? { 'w:type': 'column' } : null))]
      case 'image': return this.image(item)
      case 'noteRef': return this.noteReference(item, marks)
      case 'field': return this.field(item, marks, deleted)
      case 'preservedInline': {
        const component = this.preservedComponent(item)
        return component ? [x('w:r', null, component)] : []
      }
      case 'inlineMath': return [this.textRun(String(item.attrs?.latex ?? ''), { fontFamily: 'Cambria Math' }, null, deleted)]
      default: return item.text ? [this.textRun(item.text, {}, this.runProperties(marks, inLink), deleted)] : []
    }
  }

  private field(item: DocumentJSON, marks: readonly Mark[], deleted: boolean): XNode[] {
    const attrs = item.attrs ?? {}
    const kind = String(attrs.kind ?? 'other')
    let instruction = typeof attrs.instruction === 'string' && attrs.instruction.trim() ? attrs.instruction.trim() : FIELD_INSTRUCTIONS[kind] ?? ''
    const fieldName = instruction.split(/\s+/)[0]?.toUpperCase() ?? ''
    if (!instruction || !ALLOWED_FIELD_NAMES.has(fieldName)) {
      return attrs.cached ? [this.textRun(String(attrs.cached), {}, this.runProperties(marks, false), deleted)] : []
    }
    if (typeof attrs.instruction !== 'string' && typeof attrs.format === 'string') {
      if (kind === 'date' || kind === 'time') instruction += ` \\@ "${attrs.format.replace(/"/g, '').slice(0, 100)}"`
      else if (FIELD_FORMAT_SWITCHES[attrs.format]) instruction += ` \\* ${FIELD_FORMAT_SWITCHES[attrs.format]}`
    }
    instruction = cleanText(instruction).slice(0, 1000)
    const rPr = () => this.runProperties(marks, false)
    const cached = typeof attrs.cached === 'string' ? attrs.cached : ''
    return [
      x('w:r', null, rPr(), x('w:fldChar', { 'w:fldCharType': 'begin' })),
      x('w:r', null, rPr(), x(deleted ? 'w:delInstrText' : 'w:instrText', { 'xml:space': 'preserve' }, ` ${instruction} `)),
      x('w:r', null, rPr(), x('w:fldChar', { 'w:fldCharType': 'separate' })),
      ...(cached ? [this.textRun(cached, {}, rPr(), deleted)] : []),
      x('w:r', null, rPr(), x('w:fldChar', { 'w:fldCharType': 'end' })),
    ]
  }

  private noteReference(item: DocumentJSON, marks: readonly Mark[]): XNode[] {
    const noteId = typeof item.attrs?.noteId === 'string' ? item.attrs.noteId : null
    const content = noteId ? this.model.notes[noteId] : undefined
    if (!noteId || !content) return []
    const kind = item.attrs?.kind === 'endnote' ? 'endnote' : 'footnote'
    let entry = this.noteIds.get(noteId)
    if (!entry) {
      const taken = new Set([...this.noteIds.values()].filter((value) => value.kind === kind).map((value) => value.id))
      const own = /-(\d{1,6})$/.exec(noteId)
      let id = own ? Number(own[1]) : 1
      let maxNoteId = 0
      for (const noteIdValue of taken) if (noteIdValue > maxNoteId) maxNoteId = noteIdValue
      if (!(id >= 1) || taken.has(id)) id = maxNoteId + 1
      entry = { id, kind }
      this.noteIds.set(noteId, entry)
      // Word puts a space between the note's number (added by the package) and its text.
      const [first, ...rest] = content.content?.length ? content.content : [{ type: 'paragraph' }]
      const lead = first!.type === 'paragraph' ? [{ ...first!, content: [{ type: 'text', text: ' ' }, ...first!.content ?? []] }] : [first!]
      const blocks = this.blocks([...lead, ...rest], { kind: 'note', paraIds: false })
      ;(kind === 'footnote' ? this.footnotes : this.endnotes)[id] = { children: blocks as Paragraph[] }
    }
    const style = kind === 'footnote' ? 'FootnoteReference' : 'EndnoteReference'
    const custom = typeof item.attrs?.customMark === 'string' && item.attrs.customMark ? item.attrs.customMark : null
    const { run } = runPropsFromMarks(marks.filter((mark) => mark.type !== 'link'))
    const rPr = x('w:rPr', null, ...runPropsChildren(run, { styleId: style }))
    return [x('w:r', null, rPr,
      x(kind === 'footnote' ? 'w:footnoteReference' : 'w:endnoteReference', { ...(custom ? { 'w:customMarkFollows': '1' } : {}), 'w:id': entry.id }),
      custom ? x('w:t', { 'xml:space': 'preserve' }, custom) : null)]
  }

  // --------------------------------------------------------------------------- pictures and preserved objects

  private image(item: DocumentJSON): XNode[] {
    const attrs = item.attrs ?? {}
    const sha = typeof attrs.asset === 'string' ? attrs.asset : null
    const bytes = sha ? this.assets.get(sha) : null
    if (!sha || !bytes) {
      this.missingAssets++
      return attrs.alt ? [this.textRun(`[${String(attrs.alt)}]`, {}, null, false)] : []
    }
    const type = sniffImage(bytes)
    const mime = type ? IMAGE_MIME[type] : 'image/png'
    const extension = type === 'jpeg' ? 'jpeg' : type ?? 'png'
    let path = this.mediaParts.get(sha)
    if (!path) {
      path = `word/media/pulpo-${sha.slice(0, 16)}.${extension}`
      this.mediaParts.set(sha, path)
      this.extraParts.push({ path, data: bytes, contentType: mime })
    }
    const rId = this.relationship(REL.image, { part: path })
    const width = typeof attrs.width === 'number' && attrs.width > 0 ? attrs.width : 300
    const height = typeof attrs.height === 'number' && attrs.height > 0 ? attrs.height : 200
    const cx = Math.round(width * EMU_PER_PIXEL)
    const cy = Math.round(height * EMU_PER_PIXEL)
    const id = this.drawingCounter++
    const name = `Picture ${id}`
    const crop = (attrs.crop ?? {}) as Record<string, number>
    const cropped = ['left', 'top', 'right', 'bottom'].some((side) => typeof crop[side] === 'number' && crop[side] !== 0)
    const rotation = typeof attrs.rotation === 'number' ? Math.round(attrs.rotation * 60000) : 0
    const graphic = x('a:graphic', { 'xmlns:a': NS.a },
      x('a:graphicData', { uri: NS.pic },
        x('pic:pic', { 'xmlns:pic': NS.pic },
          x('pic:nvPicPr', null, x('pic:cNvPr', { id: 0, name: `image.${extension}`, descr: typeof attrs.alt === 'string' ? attrs.alt : null }), x('pic:cNvPicPr')),
          x('pic:blipFill', null,
            x('a:blip', { 'r:embed': rId }),
            cropped ? x('a:srcRect', {
              l: crop.left ? Math.round(crop.left * 100000) : null,
              t: crop.top ? Math.round(crop.top * 100000) : null,
              r: crop.right ? Math.round(crop.right * 100000) : null,
              b: crop.bottom ? Math.round(crop.bottom * 100000) : null,
            }) : null,
            x('a:stretch', null, x('a:fillRect'))),
          x('pic:spPr', null,
            x('a:xfrm', rotation ? { rot: rotation } : null, x('a:off', { x: 0, y: 0 }), x('a:ext', { cx, cy })),
            x('a:prstGeom', { prst: 'rect' }, x('a:avLst'))))))
    const docPr = x('wp:docPr', { id, name, descr: typeof attrs.alt === 'string' ? attrs.alt : null, title: typeof attrs.title === 'string' ? attrs.title : null })
    const frame = x('wp:cNvGraphicFramePr', null, x('a:graphicFrameLocks', { 'xmlns:a': NS.a, noChangeAspect: '1' }))
    const wrap = typeof attrs.wrap === 'string' ? attrs.wrap : null
    if (!wrap) {
      return [x('w:r', null, x('w:drawing', null, x('wp:inline', { distT: 0, distB: 0, distL: 0, distR: 0 },
        x('wp:extent', { cx, cy }), x('wp:effectExtent', { l: 0, t: 0, r: 0, b: 0 }), docPr, frame, graphic)))]
    }
    const anchor = (attrs.anchor ?? {}) as Record<string, unknown>
    const distance = (anchor.distance ?? {}) as Record<string, number>
    const emu = (points: unknown) => typeof points === 'number' ? Math.round(points * EMU_PER_POINT) : 0
    const position = (name: string, value: unknown, fallback: string) => {
      const record = (value ?? {}) as Record<string, unknown>
      return x(name, { relativeFrom: typeof record.relativeTo === 'string' ? record.relativeTo : fallback },
        typeof record.align === 'string' ? x('wp:align', null, record.align) : x('wp:posOffset', null, String(emu(record.offset))))
    }
    const wrapName = WRAP_ELEMENTS[wrap]
    const polygon = wrap === 'tight' || wrap === 'through'
      ? x('wp:wrapPolygon', { edited: '0' }, x('wp:start', { x: 0, y: 0 }), x('wp:lineTo', { x: 0, y: 21600 }), x('wp:lineTo', { x: 21600, y: 21600 }), x('wp:lineTo', { x: 21600, y: 0 }), x('wp:lineTo', { x: 0, y: 0 }))
      : null
    const wrapElement = wrapName
      ? x(wrapName, wrap === 'topAndBottom' ? null : { wrapText: typeof anchor.wrapSide === 'string' ? anchor.wrapSide : 'bothSides' }, polygon)
      : x('wp:wrapNone')
    return [x('w:r', null, x('w:drawing', null, x('wp:anchor', {
      distT: emu(distance.top), distB: emu(distance.bottom), distL: emu(distance.left), distR: emu(distance.right),
      simplePos: '0', relativeHeight: 251658240 + id, behindDoc: wrap === 'behind' ? '1' : '0', locked: '0',
      layoutInCell: anchor.layoutInCell === true ? '1' : '0', allowOverlap: anchor.allowOverlap === true ? '1' : '0',
    },
    x('wp:simplePos', { x: 0, y: 0 }),
    position('wp:positionH', anchor.horizontal, 'column'),
    position('wp:positionV', anchor.vertical, 'paragraph'),
    x('wp:extent', { cx, cy }), x('wp:effectExtent', { l: 0, t: 0, r: 0, b: 0 }),
    wrapElement, docPr, frame, graphic)))]
  }

  /**
   * A preserved object's original XML as a component, its relationships pointing at the parts
   * of its bundle (added to the package under `word/pulpo/<n>/`).
   */
  private preservedComponent(item: DocumentJSON): ImportedXmlComponent | null {
    const xml = typeof item.attrs?.xml === 'string' ? transitional(item.attrs.xml) : null
    if (!xml) return null
    let document: ReturnType<typeof parseXmlDocument>
    try {
      document = parseXmlDocument(xml)
    } catch {
      return null
    }
    const root = document.documentElement
    if (!root) return null
    const parts = (item.attrs?.parts ?? {}) as Record<string, string>
    const bundleSha = parts[OOXML_BUNDLE_PART]
    const { ids, internalIds } = bundleSha ? this.bundleRelationships(bundleSha) : { ids: new Map<string, string>(), internalIds: new Set<string>() }
    const sanitized = sanitizePreservedTree(root as unknown as El, internalIds)
    if (!sanitized.ok) return null
    // Relationship ids to the new ones; drawing ids made unique again.
    const stack = [root]
    while (stack.length) {
      const element = stack.pop()!
      const attributes = element.attributes
      for (let index = 0; index < attributes.length; index++) {
        const attribute = attributes.item(index)!
        const namespace = attribute.namespaceURI ?? ''
        if (namespace === NS.r || (namespace === 'urn:schemas-microsoft-com:office:office' && attribute.localName === 'relid')) {
          const next = ids.get(attribute.value)
          // An id whose part is gone would make the file unreadable; the object loses that link.
          attribute.value = next ?? ''
        }
      }
      if (element.localName === 'docPr' && element.hasAttribute('id')) element.setAttribute('id', String(this.drawingCounter++))
      for (let child = element.lastChild; child; child = child.previousSibling) if (child.nodeType === 1) stack.push(child as typeof root)
    }
    // `mc:Choice Requires="wps"` names prefixes that must be declared where it is.
    for (const choice of Array.from(root.getElementsByTagNameNS('http://schemas.openxmlformats.org/markup-compatibility/2006', 'Choice'))) {
      for (const prefix of (choice.getAttribute('Requires') ?? '').split(/\s+/).filter(Boolean)) {
        const uri = Object.entries(NAMESPACES).find(([namespace, name]) => name === prefix && !namespace.startsWith('http://purl.oclc.org/'))?.[0]
        if (uri && !choice.lookupNamespaceURI(prefix)) choice.setAttribute(`xmlns:${prefix}`, uri)
      }
    }
    try {
      return ImportedXmlComponent.fromXmlString(serializeXml(root))
    } catch {
      return null
    }
  }

  /** Adds a bundle's parts (once, inflating the ZIP at most once) and returns its relationship ids → new placeholder ids. */
  private bundleRelationships(sha: string): { ids: Map<string, string>; internalIds: Set<string> } {
    const ids = new Map<string, string>()
    const internalIds = new Set<string>()
    let entry = this.bundleParts.get(sha)
    if (entry === undefined) {
      const bytes = this.assets.get(sha)
      if (!bytes) {
        this.missingAssets++
        this.bundleParts.set(sha, null)
        return { ids, internalIds }
      }
      let manifest: BundleManifest | null = null
      let zip: ReturnType<typeof readZip>
      try {
        zip = readZip(bytes, BUNDLE_ZIP_LIMITS)
        const manifestEntry = zip.entry('manifest.json')
        if (!manifestEntry || manifestEntry.size > MAX_BUNDLE_MANIFEST_BYTES) {
          this.bundleParts.set(sha, null)
          return { ids, internalIds }
        }
        manifest = readBundleManifest(zip.readText('manifest.json') ?? '')
      } catch {
        this.bundleParts.set(sha, null)
        return { ids, internalIds }
      }
      if (!manifest) {
        this.bundleParts.set(sha, null)
        return { ids, internalIds }
      }
      const prefix = `word/pulpo/${++this.bundleCounter}/`
      const safeParts = manifest.parts.filter((part) => {
        if (typeof part.path !== 'string' || BLOCKED_PART_PATH.test(part.path)) return false
        const normalized = normalizeZipPath(bundlePath(part.path))
        return normalized !== null && !normalized.endsWith('/')
      })
      const included = new Set(safeParts.map((part) => part.path))
      for (const part of safeParts) {
        const data = zip.read(`parts/${part.path}`)
        if (!data) {
          included.delete(part.path)
          continue
        }
        const isXml = /\.(xml|rels|vml)$/i.test(part.path)
        this.extraParts.push({
          path: prefix + bundlePath(part.path),
          data: isXml ? new TextEncoder().encode(transitional(new TextDecoder().decode(data))) : data,
          contentType: part.contentType,
          relationships: part.relationships.flatMap((relationship): PendingRelationship[] => {
            if (!isAllowedBundleRelationship(relationship)) return []
            if (relationship.external) {
              const url = safeExternalUrl(relationship.target)
              return url ? [{ id: relationship.id, type: transitionalRelationshipType(relationship.type), target: { url } }] : []
            }
            return included.has(relationship.target)
              ? [{ id: relationship.id, type: transitionalRelationshipType(relationship.type), target: { part: prefix + bundlePath(relationship.target) } }]
              : []
          }),
        })
      }
      entry = { prefix, manifest, included }
      this.bundleParts.set(sha, entry)
    }
    if (!entry) return { ids, internalIds }
    for (const relationship of entry.manifest.relationships) {
      if (!isAllowedBundleRelationship(relationship)) continue
      if (relationship.external) {
        const url = safeExternalUrl(relationship.target)
        if (!url) continue
        ids.set(relationship.id, this.relationship(transitionalRelationshipType(relationship.type), { url }))
      } else {
        if (!entry.included.has(relationship.target)) continue
        ids.set(relationship.id, this.relationship(transitionalRelationshipType(relationship.type), { part: entry.prefix + bundlePath(relationship.target) }))
        internalIds.add(relationship.id)
      }
    }
    return { ids, internalIds }
  }

  // --------------------------------------------------------------------------- tables

  private table(block: DocumentJSON, story: StoryContext): DocxTable {
    const attrs = block.attrs ?? {}
    const rows = (block.content ?? []).filter((row) => row.type === 'tableRow')
    // Column widths: from the first row that gives every grid column a width.
    let columnWidths: number[] | null = null
    for (const row of rows) {
      const widths: number[] = []
      let complete = true
      for (const cell of row.content ?? []) {
        if (widths.length >= MAX_TABLE_COLUMNS) break
        const rawSpan = Math.trunc(Number(cell.attrs?.colspan ?? 1))
        const span = Math.max(1, Math.min(MAX_TABLE_COLUMNS - widths.length, Number.isFinite(rawSpan) && rawSpan > 0 ? rawSpan : 1))
        const colwidth = Array.isArray(cell.attrs?.colwidth) ? cell.attrs.colwidth as number[] : []
        for (let index = 0; index < span; index++) {
          const width = colwidth[index]
          if (typeof width === 'number' && Number.isFinite(width) && width > 0) widths.push(width)
          else complete = false
        }
      }
      if (complete && widths.length) {
        columnWidths = widths
        break
      }
    }
    const border = (value: unknown) => {
      const element = borderXml('w:x', value as never)
      if (!element) return undefined
      const values = element.attrs
      return { style: String(values['w:val']), size: Number(values['w:sz'] ?? 0), color: String(values['w:color'] ?? 'auto'), space: Number(values['w:space'] ?? 0) }
    }
    const tableBorders: BorderSet | null = normalizeBorders(attrs.borders)
    const tableRows = rows.map((row) => {
      const cells = (row.content ?? []).map((cell) => {
        const cellAttrs = cell.attrs ?? {}
        const rawColspan = Math.trunc(Number(cellAttrs.colspan ?? 1))
        const colspan = Math.max(1, Math.min(MAX_TABLE_COLUMNS, Number.isFinite(rawColspan) && rawColspan > 0 ? rawColspan : 1))
        const rawRowspan = Math.trunc(Number(cellAttrs.rowspan ?? 1))
        const rowspan = Math.max(1, Math.min(MAX_TABLE_ROWSPAN, Number.isFinite(rawRowspan) && rawRowspan > 0 ? rawRowspan : 1))
        const colwidth = Array.isArray(cellAttrs.colwidth) ? (cellAttrs.colwidth as number[]).slice(0, MAX_TABLE_COLUMNS).filter((width) => typeof width === 'number' && Number.isFinite(width) && width > 0) : []
        const borders = normalizeBorders(cellAttrs.borders)
        const backgroundColor = normalizeColor(cellAttrs.backgroundColor)
        const padding = cellAttrs.padding as Record<string, number> | undefined
        const content = this.blocks(cell.content?.length ? cell.content : [{ type: 'paragraph' }], story)
        // A cell ends with a paragraph.
        if (!(content.at(-1) instanceof Paragraph)) content.push(new DocxParagraph([], [], null))
        return new TableCell({
          children: content as (Paragraph | Table)[],
          columnSpan: colspan > 1 ? colspan : undefined,
          rowSpan: rowspan > 1 ? rowspan : undefined,
          width: colwidth.length ? { size: colwidth.reduce((sum, width) => sum + width, 0) * 15, type: 'dxa' } : undefined,
          shading: backgroundColor ? { type: 'clear', color: 'auto', fill: backgroundColor.replace('#', '').toUpperCase() } : undefined,
          verticalAlign: cellAttrs.verticalAlign === 'middle' ? 'center' : cellAttrs.verticalAlign === 'bottom' ? 'bottom' : undefined,
          borders: borders ? { top: border(borders.top), left: border(borders.left), bottom: border(borders.bottom), right: border(borders.right) } : undefined,
          margins: padding ? { marginUnitType: 'dxa', top: typeof padding.top === 'number' && Number.isFinite(padding.top) && padding.top >= 0 ? twips(padding.top) : undefined, bottom: typeof padding.bottom === 'number' && Number.isFinite(padding.bottom) && padding.bottom >= 0 ? twips(padding.bottom) : undefined, left: typeof padding.left === 'number' && Number.isFinite(padding.left) && padding.left >= 0 ? twips(padding.left) : undefined, right: typeof padding.right === 'number' && Number.isFinite(padding.right) && padding.right >= 0 ? twips(padding.right) : undefined } : undefined,
        } as ConstructorParameters<typeof TableCell>[0])
      })
      const rowAttrs = row.attrs ?? {}
      const suggestion = typeof rowAttrs.suggestion === 'string' ? rowAttrs.suggestion.split('|') : null
      const revision = suggestion && (suggestion[0] === 'insert' || suggestion[0] === 'delete') ? this.revisionFromCells(row, suggestion[0]) : null
      const header = (row.content ?? []).length > 0 && (row.content ?? []).every((cell) => cell.type === 'tableHeader')
      return new TableRow({
        children: cells,
        tableHeader: header || undefined,
        cantSplit: rowAttrs.cantSplit === true || undefined,
        height: typeof rowAttrs.height === 'number' && rowAttrs.height > 0 ? { value: twips(rowAttrs.height), rule: rowAttrs.heightRule === 'exact' ? 'exact' : 'atLeast' } : undefined,
        insertion: revision?.kind === 'insert' ? { id: this.revisionCounter++, author: revision.author, date: revision.date ?? new Date(0).toISOString() } : undefined,
        deletion: revision?.kind === 'delete' ? { id: this.revisionCounter++, author: revision.author, date: revision.date ?? new Date(0).toISOString() } : undefined,
      } as ConstructorParameters<typeof TableRow>[0])
    })
    const width = typeof attrs.width === 'number' && attrs.width > 0
      ? attrs.widthType === 'pct' ? { size: `${Math.round(attrs.width * 100) / 100}%`, type: 'pct' } : { size: twips(attrs.width), type: 'dxa' }
      : columnWidths ? undefined : { size: '100%', type: 'pct' }
    return new DocxTable({
      rows: tableRows,
      columnWidths: columnWidths ? columnWidths.map((pixels) => Math.round(pixels * 15)) : undefined,
      width,
      style: typeof attrs.styleId === 'string' && this.sheet.styles[attrs.styleId]?.type === 'table' ? attrs.styleId : undefined,
      alignment: attrs.align === 'center' ? 'center' : attrs.align === 'right' ? 'right' : undefined,
      indent: typeof attrs.indent === 'number' && attrs.indent !== 0 ? { size: twips(attrs.indent), type: 'dxa' } : undefined,
      layout: attrs.layout === 'fixed' ? 'fixed' : undefined,
      borders: tableBorders ? {
        top: border(tableBorders.top), bottom: border(tableBorders.bottom), left: border(tableBorders.left), right: border(tableBorders.right),
        insideHorizontal: border(tableBorders.insideH), insideVertical: border(tableBorders.insideV),
      } : undefined,
    } as unknown as ConstructorParameters<typeof Table>[0], !!tableBorders)
  }

  private revisionFromCells(row: DocumentJSON, kind: 'insert' | 'delete'): RevisionInfo {
    const markName = kind === 'insert' ? 'suggestionInsert' : 'suggestionDelete'
    const stack = [...row.content ?? []]
    while (stack.length) {
      const node = stack.pop()!
      const mark = node.marks?.find((candidate) => candidate.type === markName)
      if (mark) return { kind, author: String(mark.attrs?.author ?? 'Unknown'), date: typeof mark.attrs?.date === 'string' ? mark.attrs.date : null, key: '' }
      stack.push(...node.content ?? [])
    }
    return { kind, author: 'Unknown', date: null, key: '' }
  }

  // --------------------------------------------------------------------------- table of contents

  /** Headings the TOCs list get bookmarks, so the cached entries can link to them. */
  prepareTableOfContents(blocks: readonly DocumentJSON[]): void {
    if (!blocks.some((block) => block.type === 'tableOfContents')) return
    let counter = 0
    for (const block of blocks) {
      if (block.type !== 'paragraph') continue
      const level = this.outlineLevel(block)
      if (level !== null && level < 9) this.tocBookmarks.set(block, `_Toc${String(100000000 + ++counter)}`)
    }
  }

  private outlineLevel(block: DocumentJSON): number | null {
    const props = effectiveParagraphProps(this.sheet, block.attrs ?? {})
    return typeof props.outlineLevel === 'number' ? props.outlineLevel : null
  }

  private tableOfContents(block: DocumentJSON): Literal {
    const attrs = block.attrs ?? {}
    const min = typeof attrs.minLevel === 'number' ? attrs.minLevel : 1
    const max = typeof attrs.maxLevel === 'number' ? attrs.maxLevel : 3
    const hyperlinks = attrs.hyperlinks !== false
    const instruction = typeof attrs.instruction === 'string' && /^\s*TOC\b/i.test(attrs.instruction)
      ? attrs.instruction.trim()
      : `TOC \\o "${min}-${max}"${hyperlinks ? ' \\h' : ''} \\z \\u${attrs.pageNumbers === false ? ' \\n' : ''}`
    const entries = [...this.tocBookmarks].filter(([heading]) => {
      const level = this.outlineLevel(heading)
      return level !== null && level + 1 >= min && level + 1 <= max
    })
    const begin = [
      x('w:r', null, x('w:fldChar', { 'w:fldCharType': 'begin' })),
      x('w:r', null, x('w:instrText', { 'xml:space': 'preserve' }, ` ${instruction} `)),
      x('w:r', null, x('w:fldChar', { 'w:fldCharType': 'separate' })),
    ]
    const end = x('w:r', null, x('w:fldChar', { 'w:fldCharType': 'end' }))
    const paragraphs: XElement[] = []
    entries.forEach(([heading, bookmark], index) => {
      const level = (this.outlineLevel(heading) ?? 0) + 1
      const text = (heading.content ?? []).map((item) => item.type === 'text' ? item.text ?? '' : item.type === 'hardBreak' ? ' ' : '').join('').trim()
      const run = x('w:r', null, x('w:t', { 'xml:space': 'preserve' }, text || ' '))
      const entry = hyperlinks ? x('w:hyperlink', { 'w:anchor': bookmark, 'w:history': '1' }, run) : run
      paragraphs.push(x('w:p', null,
        x('w:pPr', null, x('w:pStyle', { 'w:val': `TOC${Math.min(9, level)}` })),
        ...(index === 0 ? begin : []), entry, index === entries.length - 1 ? end : null))
    })
    if (!paragraphs.length) paragraphs.push(x('w:p', null, ...begin, end))
    return new Literal([x('w:sdt', null,
      x('w:sdtPr', null, x('w:docPartObj', null, x('w:docPartGallery', { 'w:val': 'Table of Contents' }), x('w:docPartUnique'))),
      x('w:sdtContent', null, ...paragraphs))])
  }

  // --------------------------------------------------------------------------- sections, document

  private headerCache = new Map<string, Header | Footer>()

  private headerFooter(id: string | undefined, kind: 'header' | 'footer'): Header | Footer | undefined {
    if (!id) return undefined
    const key = `${kind}:${id}`
    const cached = this.headerCache.get(key)
    if (cached) return cached
    const content = this.model.headers[id]
    if (!content) return undefined
    const children = this.blocks(content.content?.length ? content.content : [{ type: 'paragraph' }], { kind: 'header', paraIds: false }) as Paragraph[]
    const value = kind === 'header' ? new Header({ children }) : new Footer({ children })
    this.headerCache.set(key, value)
    return value
  }

  private sectionProperties(section: ResolvedSection, index: number): ISectionOptions['properties'] {
    const portrait = section.pageWidth <= section.pageHeight
    const landscape = section.orientation === 'landscape'
    const columns = section.columns > 1 ? {
      count: section.columns,
      space: twips(section.columnSpace),
      separate: section.columnSeparator || undefined,
      ...(section.columnWidths?.length === section.columns ? {
        equalWidth: false,
        children: section.columnWidths.map((width, column) => new Column({ width: twips(width), ...(column < section.columns - 1 ? { space: twips(section.columnSpace) } : {}) })),
      } : {}),
    } : undefined
    return {
      type: index > 0 && section.start !== 'nextPage' ? section.start : undefined,
      page: {
        size: {
          width: twips(landscape ? Math.min(section.pageWidth, section.pageHeight) : section.pageWidth),
          height: twips(landscape ? Math.max(section.pageWidth, section.pageHeight) : section.pageHeight),
          orientation: landscape ? 'landscape' : portrait ? 'portrait' : 'portrait',
        },
        margin: {
          top: twips(section.marginTop), right: twips(section.marginRight), bottom: twips(section.marginBottom), left: twips(section.marginLeft),
          header: twips(section.marginHeader), footer: twips(section.marginFooter), gutter: twips(section.marginGutter),
        },
        pageNumbers: section.pageNumberStart !== null || section.pageNumberFormat ? {
          ...(section.pageNumberStart !== null ? { start: section.pageNumberStart } : {}),
          ...(section.pageNumberFormat ? { formatType: section.pageNumberFormat } : {}),
        } : undefined,
      },
      column: columns,
      titlePage: section.titlePage || undefined,
      verticalAlign: section.verticalAlign !== 'top' ? section.verticalAlign : undefined,
    } as ISectionOptions['properties']
  }

  build(): Document {
    const blocks = this.model.body.content?.length ? this.model.body.content : [{ type: 'paragraph' }]
    this.prepareTableOfContents(blocks)
    const resolved = resolveSections(this.model.sections, blocks)
    const sections: ISectionOptions[] = resolved.map((section, index) => {
      const own = blocks.slice(section.startIndex, section.endIndex).filter((block) => block.type !== 'sectionBreak')
      const children = this.blocks(own, { kind: 'body', paraIds: true })
      // A section ends in a paragraph, which carries its properties.
      if (index < resolved.length - 1 && !(children.at(-1) instanceof Paragraph)) children.push(new DocxParagraph([], [], null))
      if (!children.length) children.push(new DocxParagraph([], [], null))
      // Headers and footers are written where a section sets them; Word carries them on.
      const record = this.model.sections[section.id] ?? {}
      const explicit = (slot: keyof SectionSetup) => index === 0 || record[slot] !== undefined ? section[slot] as string | undefined : undefined
      const headers = {
        default: this.headerFooter(explicit('headerDefault'), 'header') as Header | undefined,
        first: this.headerFooter(explicit('headerFirst'), 'header') as Header | undefined,
        even: this.headerFooter(explicit('headerEven'), 'header') as Header | undefined,
      }
      const footers = {
        default: this.headerFooter(explicit('footerDefault'), 'footer') as Footer | undefined,
        first: this.headerFooter(explicit('footerFirst'), 'footer') as Footer | undefined,
        even: this.headerFooter(explicit('footerEven'), 'footer') as Footer | undefined,
      }
      return { properties: this.sectionProperties(section, index), headers, footers, children }
    })
    const settings = { ...DEFAULT_DOCUMENT_SETTINGS, ...Object.fromEntries(Object.entries(this.model.settings).filter(([, value]) => value !== null && value !== undefined)) }
    const comments = this.model.comments
      .filter((comment) => this.anchoredThreads.has(comment.parentId ?? comment.id))
      .map((comment) => ({
        id: this.commentId(comment.id),
        author: comment.author || 'Unknown',
        initials: comment.initials ?? undefined,
        date: new Date(Number.isNaN(Date.parse(comment.createdAt)) ? 0 : Date.parse(comment.createdAt)),
        children: comment.text.split('\n').map((line, index, lines) => new DocxParagraph(
          literal(this.textRun(line, {}, null, false)),
          [],
          // The last paragraph's id is how commentsExtended.xml refers to the comment.
          index === lines.length - 1 ? this.commentParaId(comment.id) : null,
        )),
      }))
    const document = new Document({
      creator: this.options.creator ?? 'Pulpo',
      title: settings.title ?? undefined,
      subject: settings.subject ?? undefined,
      description: settings.description ?? undefined,
      keywords: settings.keywords ?? undefined,
      evenAndOddHeaderAndFooters: settings.evenAndOddHeaders || undefined,
      defaultTabStop: twips(settings.defaultTabStop),
      features: { updateFields: false },
      footnotes: this.footnotes,
      endnotes: this.endnotes,
      comments: { children: comments },
      sections,
    })
    return document
  }

  get missing(): number {
    return this.missingAssets
  }
}

export interface DocxExportResult {
  bytes: Uint8Array
  /** Images or objects whose assets could not be read (left out). */
  missingAssets: number
}

/** Writes a document model as `.docx`. */
export async function exportDocx(model: DocumentModel, options: DocxExportOptions): Promise<DocxExportResult> {
  const assets = new Map<string, Uint8Array | null>()
  await Promise.all([...documentAssetReferences(model)].map(async (sha) => {
    if (!/^[0-9a-f]{64}$/.test(sha)) return
    try {
      assets.set(sha, await options.readAsset(sha))
    } catch {
      assets.set(sha, null)
    }
  }))
  const exporter = new Exporter(model, assets, options)
  const document = exporter.build()
  const packed = await Packer.toBuffer(document)
  const commentsExtended = exporter.commentsExtended()
  const bytes = finishPackage(new Uint8Array(packed), {
    documentParts: commentsExtended ? [{
      path: 'word/commentsExtended.xml',
      data: new TextEncoder().encode(commentsExtended),
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml',
      relationshipType: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
    }] : [],
    sheet: exporter.sheet,
    language: typeof model.settings.language === 'string' ? model.settings.language : null,
    numId: (listId) => exporter.numId(listId),
    lists: exporter.numberingLists(),
    extraParts: exporter.extraParts,
    relationships: exporter.relationships,
    footnoteFormat: typeof model.settings.footnoteFormat === 'string' ? model.settings.footnoteFormat : null,
    endnoteFormat: typeof model.settings.endnoteFormat === 'string' ? model.settings.endnoteFormat : null,
  })
  return { bytes, missingAssets: exporter.missing }
}
