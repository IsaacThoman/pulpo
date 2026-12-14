/**
 * The document as Markdown-flavoured text, for agents (`pulpo files cat`/`grep`), search,
 * previews, and old clients (`file_docs.markdown`). Headings become `#`, lists `-`/`1.` with
 * their computed numbers, tables GFM pipe tables, notes `[^1]` with definitions at the end, and
 * what text cannot show a bracketed placeholder (`[image: alt]`, `[page break]`). It is a
 * projection, not a format: nothing is escaped, so text reads (and greps) as written.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { readCommentThreads } from './comments.js'
import { ListNumbering, readLists, type ListDefinition } from './lists.js'
import { readDocumentSettings, type DocumentSettings } from './meta.js'
import { NoteNumbering } from './notes.js'
import { SUGGESTION_BLOCK_ATTR, SUGGESTION_DELETE_MARK, SUGGESTION_INSERT_MARK } from './schema.js'
import { readSections } from './sections.js'
import { paragraphOutlineLevel, readStyleSheet, styleListLookup, type StyleSheet } from './styles.js'
import { fragmentToJSON, ydocToDocumentJSON, type DocumentJSON } from './ydoc.js'

/** `base` hides pending suggestions (what the document says); `proposed` reads as if all were accepted. */
export type DocumentTextView = 'base' | 'proposed'

export interface DocumentTextOptions {
  view?: DocumentTextView
  /** Append footnote/endnote definitions (default true). */
  notes?: boolean
  /** Append the open comment threads (default false). */
  comments?: boolean
  /** Prepend headers and append footers (default false). */
  headersFooters?: boolean
  /** Plain text: no Markdown emphasis, link syntax, or heading and quote markers (default false). */
  plain?: boolean
}

export interface DocumentTextContext {
  styles: StyleSheet
  lists: Readonly<Record<string, ListDefinition>>
  settings?: Pick<DocumentSettings, 'footnoteFormat' | 'endnoteFormat'>
  /** A note body by id. */
  note?: (noteId: string) => DocumentJSON | null
}

interface Walk {
  context: DocumentTextContext
  view: DocumentTextView
  plain: boolean
  lists: ListNumbering
  notes: NoteNumbering
  /** Note references in order, for the definitions. */
  references: { noteId: string; label: string }[]
}

const CHECKBOX = (checked: boolean) => `- [${checked ? 'x' : ' '}] `

function blockSuggestionKind(node: DocumentJSON): string | null {
  const value = node.attrs?.[SUGGESTION_BLOCK_ATTR]
  return typeof value === 'string' ? value.slice(0, value.indexOf('|')) : null
}

/** Whether a block or inline node is left out of this view. */
function hidden(node: DocumentJSON, view: DocumentTextView): boolean {
  const removed = view === 'base' ? 'insert' : 'delete'
  if (blockSuggestionKind(node) === removed) return true
  const mark = view === 'base' ? SUGGESTION_INSERT_MARK : SUGGESTION_DELETE_MARK
  return !!node.marks?.some((item) => item.type === mark)
}

interface Segment {
  text: string
  bold: boolean
  italic: boolean
  strike: boolean
  href: string | null
}

function emphasis(segment: Segment): string {
  if (!segment.text.trim()) return segment.text
  const lead = /^\s*/.exec(segment.text)![0]
  const trail = /\s*$/.exec(segment.text)![0]
  let core = segment.text.slice(lead.length, segment.text.length - trail.length)
  if (segment.strike) core = `~~${core}~~`
  if (segment.italic) core = `*${core}*`
  if (segment.bold) core = `**${core}**`
  return lead + core + trail
}

/** Inline content as text with Markdown emphasis and links. */
function inlineText(nodes: readonly DocumentJSON[] | undefined, walk: Walk): string {
  const segments: Segment[] = []
  const push = (text: string, marks: DocumentJSON['marks'], plain = false) => {
    const has = (type: string) => !plain && !!marks?.some((mark) => mark.type === type)
    const link = marks?.find((mark) => mark.type === 'link')
    const href = typeof link?.attrs?.href === 'string' ? link.attrs.href : null
    const segment: Segment = { text, bold: has('bold'), italic: has('italic'), strike: has('strike'), href }
    const last = segments.at(-1)
    if (last && last.bold === segment.bold && last.italic === segment.italic && last.strike === segment.strike && last.href === segment.href) last.text += text
    else segments.push(segment)
  }
  for (const node of nodes ?? []) {
    if (hidden(node, walk.view)) continue
    const attrs = node.attrs ?? {}
    switch (node.type) {
      case 'text': push(node.text ?? '', node.marks); break
      case 'hardBreak': push('\n', node.marks, true); break
      case 'image': push(typeof attrs.alt === 'string' && attrs.alt ? `[image: ${attrs.alt}]` : '[image]', node.marks, true); break
      case 'noteRef': {
        const reference = walk.notes.next(attrs)
        if (reference) {
          walk.references.push({ noteId: reference.noteId, label: reference.label })
          push(`[^${reference.label}]`, node.marks, true)
        }
        break
      }
      case 'field': push(typeof attrs.cached === 'string' && attrs.cached ? attrs.cached : `[${typeof attrs.kind === 'string' ? attrs.kind : 'field'}]`, node.marks, true); break
      case 'inlineMath': push(`$${typeof attrs.latex === 'string' ? attrs.latex : ''}$`, node.marks, true); break
      case 'preservedInline': push(`[${placeholderLabel(attrs)}]`, node.marks, true); break
      default:
        if (node.content) push(inlineText(node.content, walk), node.marks, true)
    }
  }
  let out = ''
  if (walk.plain) {
    for (const segment of segments) out += segment.href && !segment.href.startsWith('#') && segment.text.trim() !== segment.href ? `${segment.text} (${segment.href})` : segment.text
    return out
  }
  for (let index = 0; index < segments.length;) {
    const href = segments[index]!.href
    let end = index
    let inner = ''
    while (end < segments.length && segments[end]!.href === href) inner += emphasis(segments[end++]!)
    out += href ? `[${inner}](${href})` : inner
    index = end
  }
  return out
}

function placeholderLabel(attrs: Record<string, unknown>): string {
  const kind = typeof attrs.kind === 'string' ? attrs.kind : 'object'
  return typeof attrs.label === 'string' && attrs.label ? `${kind}: ${attrs.label}` : kind
}

/** Prefixes every line after the first (continuation lines of list items, quotes, notes). */
const continueLines = (text: string, prefix: string) => text.replace(/\n/g, `\n${prefix}`).replace(/[ \t]+$/gm, '')

interface Block {
  text: string
  /** List items join with single line breaks. */
  list: boolean
}

function paragraphBlock(node: DocumentJSON, walk: Walk): Block {
  const attrs = node.attrs ?? {}
  const text = inlineText(node.content, walk)
  const marker = walk.lists.next(attrs)
  if (marker) {
    const indent = '  '.repeat(marker.level)
    const prefix = marker.format === 'check' ? CHECKBOX(marker.checked === true)
      : marker.format === 'bullet' || !marker.label ? '- '
        : `${marker.label} `
    return { text: indent + prefix + continueLines(text, `${indent}  `), list: true }
  }
  if (!text.trim()) return { text: '', list: false }
  if (walk.plain) return { text, list: false }
  const styleId = typeof attrs.styleId === 'string' ? attrs.styleId : null
  if (styleId === 'Title') return { text: `# ${continueLines(text, '')}`, list: false }
  const outline = paragraphOutlineLevel(walk.context.styles, attrs)
  if (outline !== null && outline < 9) return { text: `${'#'.repeat(Math.min(outline + 1, 6))} ${text.replace(/\n/g, ' ')}`, list: false }
  if (styleId === 'Quote') return { text: `> ${continueLines(text, '> ')}`, list: false }
  return { text, list: false }
}

const cellText = (cell: DocumentJSON, walk: Walk) =>
  blocksText(cell.content, walk).replace(/\|/g, '\\|').replace(/\n+/g, '<br>')

function tableBlock(node: DocumentJSON, walk: Walk): Block {
  const grid: string[][] = []
  const header: boolean[] = []
  const rows = (node.content ?? []).filter((row) => !hidden(row, walk.view))
  rows.forEach((row, rowIndex) => {
    grid[rowIndex] ??= []
    let column = 0
    let headerRow = true
    for (const cell of row.content ?? []) {
      if (hidden(cell, walk.view)) continue
      while (grid[rowIndex]![column] !== undefined) column++
      const colspan = Math.max(1, Math.min(1000, Number(cell.attrs?.colspan ?? 1) || 1))
      const rowspan = Math.max(1, Math.min(1000, Number(cell.attrs?.rowspan ?? 1) || 1))
      const text = cellText(cell, walk)
      if (cell.type !== 'tableHeader') headerRow = false
      for (let r = 0; r < rowspan && rowIndex + r < rows.length; r++) {
        grid[rowIndex + r] ??= []
        for (let c = 0; c < colspan; c++) grid[rowIndex + r]![column + c] = r === 0 && c === 0 ? text : ''
      }
      column += colspan
    }
    header[rowIndex] = headerRow
  })
  if (!grid.length) return { text: '', list: false }
  const width = Math.max(1, ...grid.map((row) => row.length))
  const line = (row: string[]) => `| ${Array.from({ length: width }, (_, index) => row[index] ?? '').join(' | ')} |`
  const lines = [line(grid[0]!), `|${' --- |'.repeat(width)}`, ...grid.slice(1).map(line)]
  return { text: lines.join('\n'), list: false }
}

function block(node: DocumentJSON, walk: Walk): Block {
  const attrs = node.attrs ?? {}
  switch (node.type) {
    case 'paragraph': return paragraphBlock(node, walk)
    case 'table': return tableBlock(node, walk)
    case 'codeBlock': {
      const language = typeof attrs.language === 'string' ? attrs.language : ''
      return { text: `\`\`\`${language}\n${inlineText(node.content, walk)}\n\`\`\``, list: false }
    }
    case 'horizontalRule': return { text: '---', list: false }
    case 'pageBreak': return { text: '[page break]', list: false }
    case 'sectionBreak': return { text: '[section break]', list: false }
    case 'tableOfContents': return { text: '[table of contents]', list: false }
    case 'blockMath': return { text: `$$\n${typeof attrs.latex === 'string' ? attrs.latex : ''}\n$$`, list: false }
    case 'preservedBlock': return { text: `[${placeholderLabel(attrs)}]`, list: false }
    default:
      // A node from a newer schema: keep whatever text it holds.
      return node.content ? { text: blocksText(node.content, walk), list: false } : { text: node.text ?? '', list: false }
  }
}

/** Blocks joined by blank lines (list items by single line breaks); empty blocks dropped. */
function blocksText(nodes: readonly DocumentJSON[] | undefined, walk: Walk): string {
  let out = ''
  let previousList = false
  for (const node of nodes ?? []) {
    if (hidden(node, walk.view)) continue
    const { text, list } = block(node, walk)
    if (!text.trim()) continue
    out += out ? (list && previousList ? '\n' : '\n\n') : ''
    out += text.replace(/[ \t]+$/gm, '')
    previousList = list
  }
  return out
}

function newWalk(context: DocumentTextContext, view: DocumentTextView, plain = false): Walk {
  return {
    context,
    view,
    plain,
    lists: new ListNumbering(context.lists, styleListLookup(context.styles)),
    notes: new NoteNumbering(context.settings),
    references: [],
  }
}

/** A story's text on its own (a header, footer, or note body), with its own list numbering. */
function storyText(json: DocumentJSON, context: DocumentTextContext, view: DocumentTextView, plain = false): string {
  return blocksText(json.content, newWalk(context, view, plain))
}

/** The body's text, with note definitions when `options.notes` is not false. */
export function documentJSONToText(body: DocumentJSON, context: DocumentTextContext, options: DocumentTextOptions = {}): string {
  const view = options.view ?? 'base'
  const walk = newWalk(context, view, options.plain === true)
  let text = blocksText(body.content, walk)
  if (options.notes !== false && context.note && walk.references.length) {
    const definitions: string[] = []
    const seen = new Set<string>()
    for (const { noteId, label } of walk.references) {
      if (seen.has(`${noteId}\u0000${label}`)) continue
      seen.add(`${noteId}\u0000${label}`)
      const note = context.note(noteId)
      const noteText = note ? storyText(note, context, view, options.plain === true) : ''
      definitions.push(`[^${label}]:${noteText ? ` ${continueLines(noteText, '    ')}` : ''}`)
    }
    text += `${text ? '\n\n' : ''}${definitions.join('\n')}`
  }
  return text
}

/** The context the projection needs, read from the document's side maps. */
export function documentTextContext(doc: Y.Doc): DocumentTextContext {
  const notes = doc.getMap<unknown>(DOCUMENT_ROOTS.notes)
  return {
    styles: readStyleSheet(doc),
    lists: readLists(doc),
    settings: readDocumentSettings(doc),
    note: (noteId) => {
      const fragment = notes.get(noteId)
      return fragment instanceof Y.XmlFragment ? fragmentToJSON(fragment) : null
    },
  }
}

function headerFooterText(doc: Y.Doc, body: DocumentJSON, context: DocumentTextContext, view: DocumentTextView, kind: 'header' | 'footer'): string[] {
  const headers = doc.getMap<unknown>(DOCUMENT_ROOTS.headers)
  const ids = new Set<string>()
  for (const section of readSections(doc, body.content ?? [])) {
    for (const slot of [`${kind}First`, `${kind}Default`, `${kind}Even`] as const) {
      const id = section[slot]
      if (id) ids.add(id)
    }
  }
  const texts: string[] = []
  for (const id of ids) {
    const fragment = headers.get(id)
    if (!(fragment instanceof Y.XmlFragment)) continue
    const text = storyText(fragmentToJSON(fragment), context, view)
    if (text) texts.push(`[${kind}: ${text.replace(/\n+/g, ' ')}]`)
  }
  return texts
}

function commentsText(doc: Y.Doc): string {
  const threads = readCommentThreads(doc).filter((thread) => !thread.resolved)
  if (!threads.length) return ''
  const lines = ['## Comments']
  for (const thread of threads) {
    lines.push('')
    if (thread.quote) lines.push(`> ${thread.quote.replace(/\n+/g, ' ')}`)
    lines.push(`- ${thread.author || 'Someone'}: ${continueLines(thread.text, '  ')}`)
    for (const reply of thread.replies) lines.push(`  - ${reply.author || 'Someone'}: ${continueLines(reply.text, '    ')}`)
  }
  return lines.join('\n')
}

/**
 * The document's text projection (see the module comment). The default (base view, notes, no
 * comments) is what `file_docs.markdown` keeps.
 */
export function documentToText(doc: Y.Doc, options: DocumentTextOptions = {}): string {
  const body = ydocToDocumentJSON(doc)
  const context = documentTextContext(doc)
  const view = options.view ?? 'base'
  const parts: string[] = []
  if (options.headersFooters) parts.push(...headerFooterText(doc, body, context, view, 'header'))
  const text = documentJSONToText(body, context, options)
  if (text) parts.push(text)
  if (options.headersFooters) parts.push(...headerFooterText(doc, body, context, view, 'footer'))
  if (options.comments) {
    const comments = commentsText(doc)
    if (comments) parts.push(comments)
  }
  return parts.join('\n\n')
}

/** Whether the document shows nothing: only empty paragraphs (a new document is empty). */
export function documentIsEmpty(doc: Y.Doc): boolean {
  const isEmpty = (nodes: readonly DocumentJSON[] | undefined): boolean => (nodes ?? []).every((node) =>
    node.type === 'paragraph' ? (node.content ?? []).every((child) => child.type === 'text' && !child.text?.trim()) && !node.attrs?.listId : false)
  return isEmpty(ydocToDocumentJSON(doc).content)
}
