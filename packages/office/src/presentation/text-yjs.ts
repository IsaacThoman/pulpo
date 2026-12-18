/**
 * Slide text in Yjs: model paragraphs to and from `Y.XmlFragment`s, in the exact form TipTap's
 * Yjs binding (`@tiptap/y-tiptap`) writes for `./text-schema.ts`: a `paragraph` element per
 * paragraph with its non-null attributes, runs of text as `Y.XmlText` with one attribute per mark
 * (the mark's full attribute object), and `hard_break`/`field` elements in between.
 *
 * Writing directly (instead of through ProseMirror) keeps the server and the import path free of
 * ProseMirror, and reading directly lets the renderer draw text without a schema. A test checks
 * both directions against y-tiptap.
 */
import * as Y from 'yjs'
import type { Fill, Hyperlink, ParaProps, Paragraph, Run, RunProps } from './model.js'
import { FIELD_ATTRIBUTES, HARD_BREAK_ATTRIBUTES, PARAGRAPH_ATTRIBUTES, SLIDE_TEXT_MARKS, SLIDE_TEXT_NODES, type SlideTextMarkName } from './text-schema.js'

type Attrs = Record<string, unknown>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function markAttrs(name: SlideTextMarkName, values: Attrs): Attrs {
  const out: Attrs = { ...SLIDE_TEXT_MARKS[name] }
  for (const [key, value] of Object.entries(values)) if (value !== undefined && key in out) out[key] = value
  return out
}

/** The marks (by name, with full attributes) that carry a run's properties. */
export function runPropsToMarks(props: RunProps): Record<string, Attrs> {
  const marks: Record<string, Attrs> = {}
  if (props.bold !== undefined) marks.bold = markAttrs('bold', { value: props.bold })
  if (props.italic !== undefined) marks.italic = markAttrs('italic', { value: props.italic })
  if (props.underline !== undefined) marks.underline = markAttrs('underline', { style: props.underline })
  if (props.strike !== undefined) marks.strike = markAttrs('strike', { style: props.strike })
  if (props.latin !== undefined || props.ea !== undefined || props.cs !== undefined || props.sym !== undefined) {
    marks.font = markAttrs('font', { latin: props.latin ?? null, ea: props.ea ?? null, cs: props.cs ?? null, sym: props.sym ?? null })
  }
  if (props.size !== undefined) marks.size = markAttrs('size', { value: props.size })
  if (props.fill !== undefined) marks.color = markAttrs('color', { fill: props.fill })
  if (props.highlight !== undefined) marks.highlight = markAttrs('highlight', { color: props.highlight })
  if (props.baseline !== undefined) marks.baseline = markAttrs('baseline', { value: props.baseline })
  if (props.spacing !== undefined) marks.spacing = markAttrs('spacing', { value: props.spacing })
  if (props.caps !== undefined) marks.caps = markAttrs('caps', { value: props.caps })
  if (props.link !== undefined) {
    marks.link = markAttrs('link', { url: props.link.url ?? null, slide: props.link.slide ?? null, action: props.link.action ?? null, tooltip: props.link.tooltip ?? null })
  }
  if (props.lang !== undefined || props.altLang !== undefined) marks.lang = markAttrs('lang', { value: props.lang ?? null, altLang: props.altLang ?? null })
  if (props.extra !== undefined) marks.extra = markAttrs('extra', { attrs: props.extra.attrs ?? null, xml: props.extra.xml ?? null })
  return marks
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined)

/** Run properties from marks as stored (unknown marks and malformed values are ignored). */
export function marksToRunProps(marks: Attrs | undefined | null): RunProps {
  const props: RunProps = {}
  if (!marks) return props
  for (const [name, raw] of Object.entries(marks)) {
    const attrs = isRecord(raw) ? raw : {}
    switch (name) {
      case 'bold': props.bold = bool(attrs.value) ?? true; break
      case 'italic': props.italic = bool(attrs.value) ?? true; break
      case 'underline': props.underline = str(attrs.style) ?? 'sng'; break
      case 'strike': props.strike = str(attrs.style) ?? 'sngStrike'; break
      case 'font': {
        const latin = str(attrs.latin)
        const ea = str(attrs.ea)
        const cs = str(attrs.cs)
        const sym = str(attrs.sym)
        if (latin !== undefined) props.latin = latin
        if (ea !== undefined) props.ea = ea
        if (cs !== undefined) props.cs = cs
        if (sym !== undefined) props.sym = sym
        break
      }
      case 'size': { const v = num(attrs.value); if (v !== undefined) props.size = v; break }
      case 'color': if (isRecord(attrs.fill)) props.fill = attrs.fill as unknown as Fill; break
      case 'highlight': if (isRecord(attrs.color)) props.highlight = attrs.color as unknown as RunProps['highlight']; break
      case 'baseline': { const v = num(attrs.value); if (v !== undefined) props.baseline = v; break }
      case 'spacing': { const v = num(attrs.value); if (v !== undefined) props.spacing = v; break }
      case 'caps': { const v = str(attrs.value); if (v === 'all' || v === 'small' || v === 'none') props.caps = v; break }
      case 'link': {
        const link: Hyperlink = {}
        const url = str(attrs.url)
        const slide = str(attrs.slide)
        const action = str(attrs.action)
        const tooltip = str(attrs.tooltip)
        if (url !== undefined) link.url = url
        if (slide !== undefined) link.slide = slide
        if (action !== undefined) link.action = action
        if (tooltip !== undefined) link.tooltip = tooltip
        props.link = link
        break
      }
      case 'lang': {
        const value = str(attrs.value)
        const altLang = str(attrs.altLang)
        if (value !== undefined) props.lang = value
        if (altLang !== undefined) props.altLang = altLang
        break
      }
      case 'extra': {
        const extra: NonNullable<RunProps['extra']> = {}
        if (isRecord(attrs.attrs)) extra.attrs = attrs.attrs as Record<string, string>
        const xml = str(attrs.xml)
        if (xml !== undefined) extra.xml = xml
        props.extra = extra
        break
      }
    }
  }
  return props
}

const PARAGRAPH_KEYS = Object.keys(PARAGRAPH_ATTRIBUTES) as (keyof typeof PARAGRAPH_ATTRIBUTES)[]

/** Paragraph node attributes (all of them, defaults for unset) for paragraph properties and end props. */
export function paragraphAttrs(paragraph: Pick<Paragraph, 'props' | 'endProps'>): Attrs {
  const attrs: Attrs = { ...PARAGRAPH_ATTRIBUTES }
  for (const key of PARAGRAPH_KEYS) {
    if (key === 'endProps') continue
    const value = (paragraph.props as Record<string, unknown>)[key]
    if (value !== undefined) attrs[key] = value
  }
  if (paragraph.endProps !== undefined) attrs.endProps = paragraph.endProps
  return attrs
}

/** Paragraph properties and end props back from node attributes. */
export function paragraphFromAttrs(attrs: Attrs): Pick<Paragraph, 'props' | 'endProps'> {
  const props: ParaProps = {}
  let endProps: RunProps | undefined
  for (const key of PARAGRAPH_KEYS) {
    const value = attrs[key]
    if (value === null || value === undefined) continue
    if (key === 'endProps') {
      if (isRecord(value)) endProps = value as RunProps
      continue
    }
    if (key === 'level') {
      if (typeof value === 'number' && value > 0) props.level = Math.min(8, Math.floor(value))
      continue
    }
    ;(props as Record<string, unknown>)[key] = value
  }
  return endProps ? { props, endProps } : { props }
}

function nonNull(attrs: Attrs): [string, unknown][] {
  return Object.entries(attrs).filter(([, value]) => value !== null && value !== undefined)
}

/** A paragraph as a (not yet integrated) `paragraph` element. */
export function paragraphToYElement(paragraph: Paragraph): Y.XmlElement {
  const element = new Y.XmlElement(SLIDE_TEXT_NODES.paragraph)
  for (const [key, value] of nonNull(paragraphAttrs(paragraph))) element.setAttribute(key, value as string)
  const children: (Y.XmlText | Y.XmlElement)[] = []
  let delta: { insert: string; attributes: Attrs }[] = []
  const flush = () => {
    if (!delta.length) return
    const text = new Y.XmlText()
    text.applyDelta(delta)
    children.push(text)
    delta = []
  }
  for (const run of paragraph.runs) {
    if (run.kind === 'text') {
      if (run.text) delta.push({ insert: run.text, attributes: runPropsToMarks(run.props) })
      continue
    }
    flush()
    if (run.kind === 'break') {
      const node = new Y.XmlElement(SLIDE_TEXT_NODES.hardBreak)
      const attrs: Attrs = { ...HARD_BREAK_ATTRIBUTES, props: Object.keys(run.props).length ? run.props : null }
      for (const [key, value] of nonNull(attrs)) node.setAttribute(key, value as string)
      children.push(node)
    } else {
      const node = new Y.XmlElement(SLIDE_TEXT_NODES.field)
      const attrs: Attrs = { ...FIELD_ATTRIBUTES, fieldType: run.fieldType, fieldId: run.id ?? null, text: run.text, props: Object.keys(run.props).length ? run.props : null }
      for (const [key, value] of nonNull(attrs)) node.setAttribute(key, value as string)
      children.push(node)
    }
  }
  flush()
  if (children.length) element.insert(0, children)
  return element
}

/**
 * Replaces a fragment's content with paragraphs. The fragment should belong to a document (be
 * integrated) so the change is one transaction.
 */
export function writeParagraphs(fragment: Y.XmlFragment, paragraphs: readonly Paragraph[]): void {
  const write = () => {
    if (fragment.length) fragment.delete(0, fragment.length)
    if (paragraphs.length) fragment.insert(0, paragraphs.map(paragraphToYElement))
  }
  if (fragment.doc) fragment.doc.transact(write)
  else write()
}

/** A fragment holding the paragraphs; insert it into a map or array to integrate it. */
export function paragraphsToFragment(paragraphs: readonly Paragraph[]): Y.XmlFragment {
  const fragment = new Y.XmlFragment()
  if (paragraphs.length) fragment.insert(0, paragraphs.map(paragraphToYElement))
  return fragment
}

function readInline(node: Y.XmlText | Y.XmlElement | Y.XmlHook, runs: Run[]): void {
  if (node instanceof Y.XmlText) {
    for (const op of node.toDelta() as { insert?: unknown; attributes?: Attrs }[]) {
      if (typeof op.insert !== 'string' || !op.insert) continue
      runs.push({ kind: 'text', text: op.insert, props: marksToRunProps(op.attributes) })
    }
    return
  }
  if (!(node instanceof Y.XmlElement)) return
  const attrs = node.getAttributes() as Attrs
  if (node.nodeName === SLIDE_TEXT_NODES.hardBreak) {
    runs.push({ kind: 'break', props: isRecord(attrs.props) ? (attrs.props as RunProps) : {} })
  } else if (node.nodeName === SLIDE_TEXT_NODES.field) {
    const run: Run = { kind: 'field', fieldType: str(attrs.fieldType) ?? '', text: str(attrs.text) ?? '', props: isRecord(attrs.props) ? (attrs.props as RunProps) : {} }
    const id = str(attrs.fieldId)
    if (id) run.id = id
    runs.push(run)
  } else {
    // A node this version does not know (a newer client's): keep its text readable.
    for (const child of node.toArray()) readInline(child, runs)
  }
}

/** The paragraphs of a slide-text fragment. Elements other than paragraphs are read for their text. */
export function readParagraphs(fragment: Y.XmlFragment): Paragraph[] {
  const paragraphs: Paragraph[] = []
  for (const child of fragment.toArray()) {
    if (child instanceof Y.XmlElement && child.nodeName === SLIDE_TEXT_NODES.paragraph) {
      const runs: Run[] = []
      for (const inline of child.toArray()) readInline(inline, runs)
      paragraphs.push({ ...paragraphFromAttrs(child.getAttributes() as Attrs), runs })
    } else if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      const runs: Run[] = []
      readInline(child, runs)
      paragraphs.push({ props: {}, runs })
    }
  }
  return paragraphs
}

/** A paragraph's visible text: line breaks as `\n`, fields as their shown value. */
export function paragraphText(paragraph: Paragraph): string {
  return paragraph.runs.map((run) => (run.kind === 'break' ? '\n' : run.text)).join('')
}
