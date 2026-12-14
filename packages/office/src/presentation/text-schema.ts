/**
 * The slide-text schema: what a text box, table cell, or speaker-notes fragment holds.
 *
 * `doc > paragraph+`; a paragraph holds text, `hard_break` (a line break, `a:br`) and `field`
 * (slide number, date: an atom showing the value). Paragraph attributes carry PowerPoint's
 * paragraph properties and run properties are marks, one per property, so two people setting
 * different properties on overlapping text both win. Marks carry their value (`bold: {value:
 * false}` is an explicit "not bold" that overrides an inherited bold title); an absent mark means
 * "inherit".
 *
 * The attribute lists here are the single source of truth: the TipTap extensions for the editor
 * are built from them, and `./text-yjs.ts` writes and reads Y.XmlFragments in exactly the form
 * TipTap's Yjs binding does (every attribute of a mark present, null for unset), so text written
 * on import or by the server never differs from what the editor writes.
 */
import { getSchema, Mark, Node, type AnyExtension } from '@tiptap/core'
import type { Schema } from '@tiptap/pm/model'

/** Node names. */
export const SLIDE_TEXT_NODES = Object.freeze({
  doc: 'doc',
  paragraph: 'paragraph',
  text: 'text',
  hardBreak: 'hard_break',
  field: 'field',
} as const)

/** Paragraph attributes and their defaults (values are model `ParaProps` fields). */
export const PARAGRAPH_ATTRIBUTES = Object.freeze({
  level: 0,
  align: null,
  marL: null,
  indent: null,
  lineSpacing: null,
  spaceBefore: null,
  spaceAfter: null,
  bullet: null,
  rtl: null,
  tabs: null,
  defTab: null,
  fontAlign: null,
  defRun: null,
  /** `a:endParaRPr` (run properties of the paragraph mark). */
  endProps: null,
  extra: null,
} as const)

export const HARD_BREAK_ATTRIBUTES = Object.freeze({ props: null } as const)

export const FIELD_ATTRIBUTES = Object.freeze({ fieldType: '', fieldId: null, text: '', props: null } as const)

/**
 * Marks and their attributes with defaults. Each maps to run properties:
 * bold/italic `{value}`, underline/strike `{style}`, font `{latin, ea, cs, sym}`, size `{value}`
 * (hundredths of a point), color `{fill}` (a model `Fill`), highlight `{color}`, baseline
 * `{value}`, spacing `{value}` (letter spacing), caps `{value}`, link `{url, slide, action,
 * tooltip}`, lang `{value, altLang}`, extra `{attrs, xml}` (kept, unmodelled run properties).
 */
export const SLIDE_TEXT_MARKS = Object.freeze({
  bold: Object.freeze({ value: true }),
  italic: Object.freeze({ value: true }),
  underline: Object.freeze({ style: 'sng' }),
  strike: Object.freeze({ style: 'sngStrike' }),
  font: Object.freeze({ latin: null, ea: null, cs: null, sym: null }),
  size: Object.freeze({ value: null }),
  color: Object.freeze({ fill: null }),
  highlight: Object.freeze({ color: null }),
  baseline: Object.freeze({ value: null }),
  spacing: Object.freeze({ value: null }),
  caps: Object.freeze({ value: null }),
  link: Object.freeze({ url: null, slide: null, action: null, tooltip: null }),
  lang: Object.freeze({ value: null, altLang: null }),
  extra: Object.freeze({ attrs: null, xml: null }),
} as const)

export type SlideTextMarkName = keyof typeof SLIDE_TEXT_MARKS

type AttributeDefaults = Readonly<Record<string, unknown>>

/** TipTap attribute specs; values are JSON and not rendered to the DOM by the schema itself. */
function attributes(defaults: AttributeDefaults): Record<string, { default: unknown; rendered: false }> {
  return Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, { default: value, rendered: false as const }]))
}

/**
 * The schema-defining TipTap extensions. The editor adds its own commands and views on top; it
 * must not add nodes or marks (the server and older clients would drop them).
 */
export function createSlideTextExtensions(): AnyExtension[] {
  const doc = Node.create({ name: SLIDE_TEXT_NODES.doc, topNode: true, content: 'paragraph+' })
  const text = Node.create({ name: SLIDE_TEXT_NODES.text, group: 'inline' })
  const paragraph = Node.create({
    name: SLIDE_TEXT_NODES.paragraph,
    group: 'block',
    content: 'inline*',
    addAttributes: () => attributes(PARAGRAPH_ATTRIBUTES),
    parseHTML: () => [{ tag: 'p' }],
    renderHTML: () => ['p', 0],
  })
  const hardBreak = Node.create({
    name: SLIDE_TEXT_NODES.hardBreak,
    group: 'inline',
    inline: true,
    selectable: false,
    marks: '',
    addAttributes: () => attributes(HARD_BREAK_ATTRIBUTES),
    parseHTML: () => [{ tag: 'br' }],
    renderHTML: () => ['br'],
  })
  const field = Node.create({
    name: SLIDE_TEXT_NODES.field,
    group: 'inline',
    inline: true,
    atom: true,
    marks: '',
    addAttributes: () => attributes(FIELD_ATTRIBUTES),
    parseHTML: () => [{ tag: 'span[data-slide-field]' }],
    renderHTML: ({ node }) => ['span', { 'data-slide-field': String(node.attrs.fieldType ?? '') }, String(node.attrs.text ?? '')],
  })
  const marks = Object.entries(SLIDE_TEXT_MARKS).map(([name, defaults]) => Mark.create({
    name,
    addAttributes: () => attributes(defaults),
    parseHTML: () => [{ tag: `span[data-slide-mark~="${name}"]` }],
    renderHTML: () => ['span', { 'data-slide-mark': name }, 0],
  }))
  return [doc, paragraph, text, hardBreak, field, ...marks]
}

let schema: Schema | undefined

/** The ProseMirror schema of slide text (cached). */
export function slideTextSchema(): Schema {
  schema ??= getSchema(createSlideTextExtensions())
  return schema
}
