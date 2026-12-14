/**
 * Docs model → a standalone HTML page: styles as CSS classes (resolved through `basedOn`),
 * direct formatting inline, list markers computed as the editor shows them, tables with spans,
 * pictures as data URIs, notes at the end. Shows the document as it reads without pending
 * suggestions (insertions left out, deletions kept); comments and headers are not part of it.
 */
import { escapeXmlAttribute as escapeAttribute, escapeXmlText as escapeText } from '../../ooxml/index.js'
import { fontFamilyCss, normalizeColor } from '../css.js'
import { normalizeBorders, normalizeParagraphProps, normalizeRunProps, type BorderSet, type ParagraphProps, type RunProps } from '../format.js'
import { ListNumbering, type ListMarker } from '../lists.js'
import { DEFAULT_DOCUMENT_SETTINGS } from '../meta.js'
import type { DocumentModel } from '../model.js'
import { NoteNumbering } from '../notes.js'
import { HEADING_STYLE_IDS, SUGGESTION_BLOCK_ATTR } from '../schema.js'
import { BUILTIN_DOCUMENT_DEFAULTS, BUILTIN_STYLES, resolveCharacterStyle, resolveParagraphStyle, runPropsFromMarks, styleListLookup, type StyleSheet } from '../styles.js'
import type { DocumentJSON } from '../ydoc.js'
import { IMAGE_MIME, sniffImage } from './assets.js'
import { safeHref } from './drawing.js'

export interface HtmlExportOptions {
  readAsset: (sha256: string) => Promise<Uint8Array | null> | Uint8Array | null
  /** The page title (default: the document's title setting). */
  title?: string
}

/** Pictures larger than this are linked as missing rather than inlined. */
const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024

const BROWSER_IMAGES = new Set(['png', 'jpeg', 'gif', 'bmp', 'webp', 'svg'])

const pt = (value: number) => `${Math.round(value * 100) / 100}pt`

function borderCss(borders: BorderSet | null | undefined): string[] {
  const safe = normalizeBorders(borders)
  if (!safe) return []
  const out: string[] = []
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const border = safe[side]
    if (!border) continue
    if (border.style === 'none') out.push(`border-${side}: none`)
    else out.push(`border-${side}: ${pt(Math.max(border.width, 0.25))} ${border.style === 'double' ? 'double' : border.style === 'dotted' ? 'dotted' : border.style === 'dashed' || border.style === 'dotDash' ? 'dashed' : 'solid'} ${border.color ?? '#000000'}`)
  }
  return out
}

export function paragraphCss(rawProps: ParagraphProps): string[] {
  const props = normalizeParagraphProps(rawProps)
  const css: string[] = []
  if (props.textAlign) css.push(`text-align: ${props.textAlign}`)
  if (props.indentLeft != null) css.push(`margin-left: ${pt(props.indentLeft)}`)
  if (props.indentRight != null) css.push(`margin-right: ${pt(props.indentRight)}`)
  if (props.indentFirstLine != null) css.push(`text-indent: ${pt(props.indentFirstLine)}`)
  if (props.spaceBefore != null) css.push(`margin-top: ${pt(props.spaceBefore)}`)
  if (props.spaceAfter != null) css.push(`margin-bottom: ${pt(props.spaceAfter)}`)
  if (props.lineSpacing != null) css.push(`line-height: ${(props.lineSpacingRule ?? 'auto') === 'auto' ? Math.round(props.lineSpacing * 1.15 * 100) / 100 : pt(props.lineSpacing)}`)
  if (props.shading) css.push(`background-color: ${props.shading}`)
  if (props.dir) css.push(`direction: ${props.dir}`)
  css.push(...borderCss(props.borders))
  return css
}

export function runCss(rawProps: RunProps): string[] {
  const props = normalizeRunProps(rawProps)
  const css: string[] = []
  if (props.fontFamily) css.push(`font-family: ${fontFamilyCss(props.fontFamily) ?? 'inherit'}`)
  if (props.fontSize) css.push(`font-size: ${pt(props.fontSize)}`)
  if (props.color) css.push(`color: ${props.color}`)
  if (props.backgroundColor || props.highlight) css.push(`background-color: ${props.highlight ?? props.backgroundColor}`)
  if (props.bold === true) css.push('font-weight: bold')
  else if (props.bold === false) css.push('font-weight: normal')
  if (props.italic === true) css.push('font-style: italic')
  else if (props.italic === false) css.push('font-style: normal')
  const decorations = [props.underline ? 'underline' : '', props.strike || props.doubleStrike ? 'line-through' : ''].filter(Boolean)
  if (decorations.length) css.push(`text-decoration: ${decorations.join(' ')}`)
  if (props.underline && props.underline !== 'single' && props.underline !== 'words') css.push(`text-decoration-style: ${props.underline === 'wave' ? 'wavy' : props.underline === 'thick' ? 'solid' : props.underline}`)
  if (props.verticalAlign) css.push(`vertical-align: ${props.verticalAlign === 'superscript' ? 'super' : 'sub'}`, 'font-size: smaller')
  if (props.caps === 'all') css.push('text-transform: uppercase')
  if (props.caps === 'small') css.push('font-variant: small-caps')
  if (props.letterSpacing) css.push(`letter-spacing: ${pt(props.letterSpacing)}`)
  return css
}

const className = (id: string) => `s-${id.replace(/[^\w-]/g, '_')}`

class HtmlWriter {
  private readonly lists: ListNumbering
  private readonly notes: NoteNumbering
  private readonly references: { noteId: string; label: string; index: number }[] = []

  constructor(private readonly model: DocumentModel, private readonly sheet: StyleSheet, private readonly images: Map<string, string | null>) {
    this.lists = new ListNumbering(model.lists, styleListLookup(sheet))
    const settings = { ...DEFAULT_DOCUMENT_SETTINGS, ...model.settings }
    this.notes = new NoteNumbering({ footnoteFormat: settings.footnoteFormat ?? 'decimal', endnoteFormat: settings.endnoteFormat ?? 'lowerRoman' })
  }

  styleSheetCss(): string {
    const rules: string[] = []
    const base = resolveParagraphStyle(this.sheet, null)
    rules.push(`body { ${[...runCss(base.run), 'max-width: 46em', 'margin: 2em auto', 'padding: 0 1em'].join('; ')} }`)
    rules.push(`p, h1, h2, h3, h4, h5, h6 { margin: 0; ${paragraphCss(base.paragraph).join('; ')} }`)
    rules.push('table { border-collapse: collapse; margin: 0.5em 0 } td, th { vertical-align: top; padding: 2pt 5pt; text-align: left; font-weight: inherit }')
    rules.push('.marker { display: inline-block; min-width: 1.5em } sup.note { font-size: smaller } img { max-width: 100% } .notes { margin-top: 2em; border-top: 1px solid #ccc; font-size: smaller }')
    for (const style of Object.values(this.sheet.styles)) {
      if (style.type === 'paragraph') {
        const resolved = resolveParagraphStyle(this.sheet, style.id)
        rules.push(`.${className(style.id)} { ${[...paragraphCss(resolved.paragraph), ...runCss(resolved.run)].join('; ')} }`)
      } else if (style.type === 'character') {
        rules.push(`.${className(style.id)} { ${runCss(resolveCharacterStyle(this.sheet, style.id)).join('; ')} }`)
      }
    }
    return rules.join('\n')
  }

  blocks(blocks: readonly DocumentJSON[] | undefined): string {
    return (blocks ?? []).map((block) => this.block(block)).join('\n')
  }

  private hidden(node: DocumentJSON): boolean {
    const suggestion = node.attrs?.[SUGGESTION_BLOCK_ATTR]
    if (typeof suggestion === 'string' && suggestion.startsWith('insert|')) return true
    return !!node.marks?.some((mark) => mark.type === 'suggestionInsert')
  }

  private block(block: DocumentJSON): string {
    if (this.hidden(block)) return ''
    const attrs = block.attrs ?? {}
    switch (block.type) {
      case 'paragraph': return this.paragraph(block)
      case 'table': return this.table(block)
      case 'pageBreak': return '<div style="page-break-after: always"></div>'
      case 'sectionBreak': return ''
      case 'horizontalRule': return '<hr>'
      case 'codeBlock': return `<pre><code>${escapeText((block.content ?? []).map((item) => item.text ?? '').join(''))}</code></pre>`
      case 'blockMath': return `<div class="math">${escapeText(String(attrs.latex ?? ''))}</div>`
      case 'tableOfContents': return this.tableOfContents()
      case 'preservedBlock': return `<div>${this.preserved(block)}</div>`
      default: return this.blocks(block.content)
    }
  }

  private paragraph(block: DocumentJSON): string {
    const attrs = block.attrs ?? {}
    const styleId = typeof attrs.styleId === 'string' && this.sheet.styles[attrs.styleId] ? attrs.styleId : null
    const headingIndex = styleId ? (HEADING_STYLE_IDS as readonly string[]).indexOf(styleId) : -1
    const tag = styleId === 'Title' ? 'h1' : headingIndex >= 0 ? `h${headingIndex + 1}` : 'p'
    const direct = normalizeParagraphProps(attrs)
    const marker = this.lists.next(attrs)
    const css = paragraphCss(direct)
    if (marker && direct.indentLeft == null) css.push(`margin-left: ${pt(marker.indentLeft)}`, `text-indent: ${pt(-marker.hanging)}`)
    const mark = normalizeRunProps(attrs.markFormat)
    const classes = [styleId ? className(styleId) : ''].filter(Boolean)
    const content = this.inlines(block.content)
    const id = Array.isArray(attrs.bookmarks) ? attrs.bookmarks.find((name): name is string => typeof name === 'string') : undefined
    return `<${tag}${classes.length ? ` class="${classes.join(' ')}"` : ''}${id ? ` id="${escapeAttribute(id)}"` : ''}${css.length ? ` style="${escapeAttribute(css.join('; '))}"` : ''}${direct.dir ? ` dir="${direct.dir}"` : ''}>${marker ? this.marker(marker, mark) : ''}${content || '<br>'}</${tag}>`
  }

  private marker(marker: ListMarker, mark: RunProps): string {
    const text = marker.format === 'check' ? (marker.checked ? '☑' : '☐') : marker.label
    const css = runCss({ ...mark, ...marker.marker, fontFamily: marker.format === 'bullet' ? null : marker.marker?.fontFamily ?? mark.fontFamily })
    return `<span class="marker"${css.length ? ` style="${escapeAttribute(css.join('; '))}"` : ''}>${escapeText(text)}</span>`
  }

  private inlines(items: readonly DocumentJSON[] | undefined): string {
    let out = ''
    for (const item of items ?? []) {
      if (this.hidden(item)) continue
      const marks = item.marks ?? []
      let html = this.inline(item)
      if (!html) continue
      if (item.type === 'text' || item.type === 'field' || item.type === 'hardBreak') {
        const { run, characterStyle } = runPropsFromMarks(marks)
        const css = runCss(run)
        const style = characterStyle && this.sheet.styles[characterStyle] ? className(characterStyle) : null
        if (css.length || style) html = `<span${style ? ` class="${style}"` : ''}${css.length ? ` style="${escapeAttribute(css.join('; '))}"` : ''}>${html}</span>`
      }
      const link = marks.find((mark) => mark.type === 'link')
      const href = typeof link?.attrs?.href === 'string' ? safeHref(link.attrs.href) : null
      if (href) html = `<a href="${escapeAttribute(href)}">${html}</a>`
      out += html
    }
    return out
  }

  private inline(item: DocumentJSON): string {
    const attrs = item.attrs ?? {}
    switch (item.type) {
      case 'text': return escapeText(item.text ?? '').replace(/\t/g, '&emsp;')
      case 'hardBreak': return '<br>'
      case 'image': {
        const source = typeof attrs.asset === 'string' ? this.images.get(attrs.asset) : null
        const alt = typeof attrs.alt === 'string' ? attrs.alt : ''
        if (!source) return alt ? `[${escapeText(alt)}]` : ''
        const size = [typeof attrs.width === 'number' ? ` width="${Math.round(attrs.width)}"` : '', typeof attrs.height === 'number' ? ` height="${Math.round(attrs.height)}"` : ''].join('')
        return `<img src="${source}" alt="${escapeAttribute(alt)}"${size}>`
      }
      case 'noteRef': {
        const reference = this.notes.next(attrs)
        if (!reference) return ''
        const index = this.references.length + 1
        this.references.push({ noteId: reference.noteId, label: reference.label, index })
        return `<sup class="note"><a id="note-ref-${index}" href="#note-${index}">${escapeText(reference.label)}</a></sup>`
      }
      case 'field': return escapeText(typeof attrs.cached === 'string' ? attrs.cached : '')
      case 'inlineMath': return `<span class="math">${escapeText(String(attrs.latex ?? ''))}</span>`
      case 'preservedInline': return this.preserved(item)
      default: return item.content ? this.inlines(item.content) : escapeText(item.text ?? '')
    }
  }

  private preserved(node: DocumentJSON): string {
    const attrs = node.attrs ?? {}
    const preview = typeof attrs.preview === 'string' ? this.images.get(attrs.preview) : null
    const label = typeof attrs.label === 'string' ? attrs.label : typeof attrs.kind === 'string' ? attrs.kind : 'object'
    if (preview) return `<img src="${preview}" alt="${escapeAttribute(label)}"${typeof attrs.width === 'number' ? ` width="${Math.round(attrs.width)}"` : ''}>`
    return `[${escapeText(label)}]`
  }

  private table(block: DocumentJSON): string {
    const attrs = block.attrs ?? {}
    const tableBorders = normalizeBorders(attrs.borders)
    const css = borderCss(tableBorders)
    if (typeof attrs.width === 'number' && Number.isFinite(attrs.width) && attrs.width > 0) css.push(`width: ${attrs.widthType === 'pct' ? `${attrs.width}%` : pt(attrs.width)}`)
    if (attrs.align === 'center') css.push('margin-left: auto', 'margin-right: auto')
    const rows = (block.content ?? []).filter((row) => !this.hidden(row)).map((row) => `<tr>${(row.content ?? []).map((cell) => {
      const cellAttrs = cell.attrs ?? {}
      const tag = cell.type === 'tableHeader' ? 'th' : 'td'
      const cellCss = borderCss(normalizeBorders(cellAttrs.borders) ?? tableBorders)
      const backgroundColor = normalizeColor(cellAttrs.backgroundColor)
      if (backgroundColor) cellCss.push(`background-color: ${backgroundColor}`)
      if (cellAttrs.verticalAlign === 'top' || cellAttrs.verticalAlign === 'middle' || cellAttrs.verticalAlign === 'bottom') {
        cellCss.push(`vertical-align: ${cellAttrs.verticalAlign}`)
      }
      const widths = Array.isArray(cellAttrs.colwidth) ? (cellAttrs.colwidth as number[]).slice(0, 128).filter((width) => typeof width === 'number' && Number.isFinite(width) && width > 0) : []
      if (widths.length) cellCss.push(`width: ${widths.reduce((sum, width) => sum + width, 0)}px`)
      const rawColspan = Math.trunc(Number(cellAttrs.colspan ?? 1))
      const colspan = Math.max(1, Math.min(128, Number.isFinite(rawColspan) && rawColspan > 0 ? rawColspan : 1))
      const rawRowspan = Math.trunc(Number(cellAttrs.rowspan ?? 1))
      const rowspan = Math.max(1, Math.min(1000, Number.isFinite(rawRowspan) && rawRowspan > 0 ? rawRowspan : 1))
      const span = [colspan > 1 ? ` colspan="${colspan}"` : '', rowspan > 1 ? ` rowspan="${rowspan}"` : ''].join('')
      return `<${tag}${span}${cellCss.length ? ` style="${escapeAttribute(cellCss.join('; '))}"` : ''}>${this.blocks(cell.content)}</${tag}>`
    }).join('')}</tr>`)
    return `<table${css.length ? ` style="${escapeAttribute(css.join('; '))}"` : ''}>${rows.join('')}</table>`
  }

  private tableOfContents(): string {
    const entries: string[] = []
    for (const block of this.model.body.content ?? []) {
      if (block.type !== 'paragraph') continue
      const styleId = typeof block.attrs?.styleId === 'string' ? block.attrs.styleId : null
      const level = styleId ? (HEADING_STYLE_IDS as readonly string[]).indexOf(styleId) : -1
      if (level < 0 || level > 2) continue
      const text = (block.content ?? []).map((item) => item.text ?? '').join('')
      if (text.trim()) entries.push(`<li style="margin-left: ${level * 1.5}em">${escapeText(text)}</li>`)
    }
    return entries.length ? `<nav class="toc"><ul style="list-style: none; padding: 0">${entries.join('')}</ul></nav>` : ''
  }

  notesHtml(): string {
    if (!this.references.length) return ''
    const items = this.references.map(({ noteId, label, index }) => {
      const note = this.model.notes[noteId]
      // Notes number their own lists.
      const writer = new HtmlWriter(this.model, this.sheet, this.images)
      return `<li id="note-${index}"><a href="#note-ref-${index}">${escapeText(label)}</a> ${note ? writer.blocks(note.content) : ''}</li>`
    })
    return `<section class="notes"><ol style="list-style: none; padding: 0">${items.join('\n')}</ol></section>`
  }
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Base64 without `Buffer` (the codec also runs in browsers). */
export function base64(bytes: Uint8Array): string {
  let out = ''
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index]!
    const b = bytes[index + 1]
    const c = bytes[index + 2]
    out += BASE64[a >> 2]! + BASE64[((a & 3) << 4) | ((b ?? 0) >> 4)]!
    out += b === undefined ? '=' : BASE64[((b & 15) << 2) | ((c ?? 0) >> 6)]!
    out += c === undefined ? '=' : BASE64[c & 63]!
  }
  return out
}

/** The images a document shows, as data URIs (browsers' formats only). */
async function loadImages(model: DocumentModel, readAsset: HtmlExportOptions['readAsset']): Promise<Map<string, string | null>> {
  const wanted = new Set<string>()
  const visit = (node: DocumentJSON) => {
    if (node.type === 'image' && typeof node.attrs?.asset === 'string') wanted.add(node.attrs.asset)
    if (node.type.startsWith('preserved') && typeof node.attrs?.preview === 'string') wanted.add(node.attrs.preview)
    node.content?.forEach(visit)
  }
  visit(model.body)
  Object.values(model.notes).forEach(visit)
  const images = new Map<string, string | null>()
  await Promise.all([...wanted].map(async (sha) => {
    let bytes: Uint8Array | null = null
    try {
      bytes = /^[0-9a-f]{64}$/.test(sha) ? await readAsset(sha) : null
    } catch {
      bytes = null
    }
    const type = bytes ? sniffImage(bytes) : null
    images.set(sha, bytes && type && BROWSER_IMAGES.has(type) && bytes.byteLength <= MAX_INLINE_IMAGE_BYTES
      ? `data:${IMAGE_MIME[type]};base64,${base64(bytes)}`
      : null)
  }))
  return images
}

/** Writes a document model as one HTML page. */
export async function exportHtml(model: DocumentModel, options: HtmlExportOptions): Promise<string> {
  const sheet: StyleSheet = { defaults: model.defaults ?? BUILTIN_DOCUMENT_DEFAULTS, styles: { ...BUILTIN_STYLES, ...model.styles } }
  const writer = new HtmlWriter(model, sheet, await loadImages(model, options.readAsset))
  const body = writer.blocks(model.body.content)
  const notes = writer.notesHtml()
  const title = options.title ?? (typeof model.settings.title === 'string' ? model.settings.title : '')
  const language = typeof model.settings.language === 'string' ? model.settings.language : null
  return `<!DOCTYPE html>
<html${language ? ` lang="${escapeAttribute(language)}"` : ''}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(title)}</title>
<style>
${writer.styleSheetCss().replace(/<\//g, '<\\/')}
</style>
</head>
<body>
${body}
${notes}
</body>
</html>
`
}
