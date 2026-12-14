/**
 * WordprocessingML writing primitives for the exporter: a small element tree that serializes to
 * a string (styles and numbering parts) or to the `docx` package's xmlable objects (content in
 * its paragraphs), and the writers for run and paragraph properties, styles, and numbering.
 *
 * The `docx` package builds the package (sections, headers, notes, comments, tables); its
 * property options cannot express everything the Docs model keeps (`w:numPr` with our own list
 * ids, explicit "off" values, symbol bullets, table styles), so properties are written here.
 */
import { XmlComponent, type IContext, type IXmlableObject } from 'docx'
import { escapeXmlAttribute, escapeXmlText } from '../../ooxml/index.js'
import type { Border, BorderSet, ParagraphProps, RunProps, TabStop } from '../format.js'
import { LIST_LEVEL_COUNT, LIST_NONE, defaultListDefinition, type ListDefinition, type ListLevel } from '../lists.js'
import type { DocumentDefaults, DocumentStyle, TableStyleProps } from '../styles.js'
import { HIGHLIGHT_COLORS } from './properties.js'
import { WORD_BUILTIN_NAMES } from './styles-import.js'

export const W_NAMESPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

type AttrValue = string | number | boolean | null | undefined

/** A child: an element, text, or a `docx` component (written by the package). */
export type XNode = XElement | string | XmlComponent

export interface XElement {
  name: string
  attrs: Record<string, AttrValue>
  children: XNode[]
}

const isElement = (node: XNode): node is XElement => typeof node === 'object' && node !== null && !(node instanceof XmlComponent) && 'name' in node

/** An element; `null`/`undefined`/`false` children are skipped. */
export function x(name: string, attrs: Record<string, AttrValue> | null = null, ...children: (XNode | null | undefined | false)[]): XElement {
  return { name, attrs: attrs ?? {}, children: children.filter((child): child is XNode => child !== null && child !== undefined && child !== false) }
}

const attrString = (value: AttrValue): string | null => value === null || value === undefined ? null : typeof value === 'boolean' ? (value ? '1' : '0') : String(value)

/** Text Word accepts: no control characters but tab and line feed, no lone surrogates. */
export function cleanText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '�')
}

/** Serializes elements to XML text (styles and numbering parts). */
export function serialize(node: XNode): string {
  if (typeof node === 'string') return escapeXmlText(cleanText(node))
  if (!isElement(node)) throw new Error('docx components cannot be serialized here')
  let out = `<${node.name}`
  for (const [name, value] of Object.entries(node.attrs)) {
    const text = attrString(value)
    if (text !== null) out += ` ${name}="${escapeXmlAttribute(cleanText(text))}"`
  }
  if (!node.children.length) return `${out}/>`
  return `${out}>${node.children.map(serialize).join('')}</${node.name}>`
}

/** Converts elements to the `docx` package's xmlable objects. */
export function toXmlable(node: XNode, context: IContext): IXmlableObject | string | undefined {
  if (typeof node === 'string') return cleanText(node)
  if (!isElement(node)) return node.prepForXml(context)
  const attrs: Record<string, string> = {}
  for (const [name, value] of Object.entries(node.attrs)) {
    const text = attrString(value)
    if (text !== null) attrs[name] = cleanText(text)
  }
  const hasAttrs = Object.keys(attrs).length > 0
  if (!node.children.length) return { [node.name]: hasAttrs ? { _attr: attrs } : {} } as IXmlableObject
  const children: unknown[] = hasAttrs ? [{ _attr: attrs }] : []
  for (const child of node.children) {
    const value = toXmlable(child, context)
    if (value !== undefined) children.push(value)
  }
  return { [node.name]: children } as IXmlableObject
}

/** A `docx` component that writes elements built here. */
export class Literal extends XmlComponent {
  constructor(private readonly nodes: readonly XNode[]) {
    super('pulpo:literal')
  }

  override prepForXml(context: IContext): IXmlableObject | undefined {
    // A component writes one element; several are returned by the caller one by one.
    const [first] = this.nodes
    return first === undefined ? undefined : toXmlable(first, context) as IXmlableObject
  }
}

/** Components for elements (one per element). */
export const literal = (...nodes: (XNode | null | undefined | false)[]): Literal[] =>
  nodes.filter((node): node is XNode => !!node).map((node) => new Literal([node]))

// ----------------------------------------------------------------------------- units

/** Points as twentieths of a point. */
export const twips = (points: number): number => Math.round(points * 20)
const hex = (color: string | null | undefined): string => color ? color.replace('#', '').toUpperCase() : 'auto'
const val = (name: string, value: AttrValue) => x(name, { 'w:val': value })
const flag = (name: string, value: boolean | null | undefined) => value === undefined || value === null ? null : x(name, value ? {} : { 'w:val': '0' })

// ----------------------------------------------------------------------------- borders, tabs

const BORDER_VALUES: Readonly<Record<string, string>> = Object.freeze({
  single: 'single', double: 'double', dotted: 'dotted', dashed: 'dashed', thick: 'thick', dotDash: 'dotDash', wave: 'wave', none: 'nil',
})

export function borderXml(name: string, border: Border | null | undefined): XElement | null {
  if (!border) return null
  if (border.style === 'none') return x(name, { 'w:val': 'nil' })
  return x(name, {
    'w:val': BORDER_VALUES[border.style] ?? 'single',
    'w:sz': Math.max(2, Math.min(96, Math.round(border.width * 8))),
    'w:space': Math.round(border.space ?? 0),
    'w:color': hex(border.color),
  })
}

/** Borders in schema order; `sides` lists which sides the element allows. */
export function bordersXml(name: string, borders: BorderSet | null | undefined, sides: readonly (keyof BorderSet)[]): XElement | null {
  if (!borders) return null
  const children = sides.map((side) => borderXml(`w:${side}`, borders[side]))
  return children.some(Boolean) ? x(name, null, ...children) : null
}

export const PARAGRAPH_BORDER_SIDES = ['top', 'left', 'bottom', 'right', 'between'] as const
export const TABLE_BORDER_SIDES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'] as const
export const CELL_BORDER_SIDES = ['top', 'left', 'bottom', 'right'] as const

function tabsXml(tabs: readonly TabStop[] | null | undefined): XElement | null {
  if (!tabs?.length) return null
  return x('w:tabs', null, ...[...tabs].sort((a, b) => a.position - b.position).map((tab) => x('w:tab', {
    'w:val': tab.align,
    'w:leader': tab.leader && tab.leader !== 'none' ? tab.leader : null,
    'w:pos': twips(tab.position),
  })))
}

const shadingXml = (color: string | null | undefined) => color ? x('w:shd', { 'w:val': 'clear', 'w:color': 'auto', 'w:fill': hex(color) }) : null

// ----------------------------------------------------------------------------- run properties

const UNDERLINE_VALUES: Readonly<Record<string, string>> = Object.freeze({
  single: 'single', double: 'double', thick: 'thick', dotted: 'dotted', dashed: 'dash', wave: 'wave', words: 'words',
})

const HIGHLIGHT_NAMES: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(Object.entries(HIGHLIGHT_COLORS).map(([name, color]) => [color, name])))

export interface RunExtras {
  styleId?: string | null
  language?: string | null
  /** Revision marks of a paragraph mark (`w:ins`/`w:del` first in its `w:rPr`). */
  inserted?: XElement | null
  deleted?: XElement | null
  /** `w:rPrChange` (last). */
  change?: XElement | null
}

/** The children of `w:rPr`, in schema order. */
export function runPropsChildren(props: RunProps, extras: RunExtras = {}): XElement[] {
  const children: (XElement | null)[] = [
    extras.inserted ?? null,
    extras.deleted ?? null,
    extras.styleId ? val('w:rStyle', extras.styleId) : null,
    props.fontFamily ? x('w:rFonts', { 'w:ascii': props.fontFamily, 'w:hAnsi': props.fontFamily, 'w:eastAsia': props.fontFamily, 'w:cs': props.fontFamily }) : null,
    flag('w:b', props.bold),
    flag('w:bCs', props.bold),
    flag('w:i', props.italic),
    flag('w:iCs', props.italic),
    props.caps === 'all' ? x('w:caps') : null,
    props.caps === 'small' ? x('w:smallCaps') : null,
    flag('w:strike', props.strike),
    flag('w:dstrike', props.doubleStrike),
    props.color ? val('w:color', hex(props.color)) : null,
    props.letterSpacing ? val('w:spacing', twips(props.letterSpacing)) : null,
    props.fontSize ? val('w:sz', Math.round(props.fontSize * 2)) : null,
    props.fontSize ? val('w:szCs', Math.round(props.fontSize * 2)) : null,
    props.highlight && HIGHLIGHT_NAMES[props.highlight] ? val('w:highlight', HIGHLIGHT_NAMES[props.highlight]) : null,
    props.underline === false ? val('w:u', 'none') : props.underline ? val('w:u', UNDERLINE_VALUES[props.underline] ?? 'single') : null,
    // A highlight outside Word's palette is written as shading.
    shadingXml(props.backgroundColor ?? (props.highlight && !HIGHLIGHT_NAMES[props.highlight] ? props.highlight : null)),
    props.verticalAlign ? val('w:vertAlign', props.verticalAlign) : null,
    extras.language ? x('w:lang', { 'w:val': extras.language, 'w:eastAsia': extras.language, 'w:bidi': extras.language }) : null,
    extras.change ?? null,
  ]
  return children.filter((child): child is XElement => child !== null)
}

export function runPropsXml(props: RunProps, extras: RunExtras = {}): XElement | null {
  const children = runPropsChildren(props, extras)
  return children.length ? x('w:rPr', null, ...children) : null
}

// ----------------------------------------------------------------------------- paragraph properties

const JUSTIFICATION: Readonly<Record<string, string>> = Object.freeze({ left: 'left', center: 'center', right: 'right', justify: 'both' })

export interface ParagraphExtras {
  styleId?: string | null
  /** `w:numPr` numId (`0` turns a style's list off) and level. */
  numId?: number | null
  level?: number | null
  /** The paragraph mark's run properties. */
  mark?: XElement | null
  /** `w:sectPr` (written by the `docx` package for section ends). */
  sectPr?: XNode | null
}

/** The children of `w:pPr`, in schema order. */
export function paragraphPropsChildren(props: ParagraphProps, extras: ParagraphExtras = {}): XNode[] {
  const indent = props.indentLeft != null || props.indentRight != null || props.indentFirstLine != null
  const spacing = props.spaceBefore != null || props.spaceAfter != null || props.lineSpacing != null
  const children: (XNode | null)[] = [
    extras.styleId ? val('w:pStyle', extras.styleId) : null,
    flag('w:keepNext', props.keepWithNext),
    flag('w:keepLines', props.keepLines),
    flag('w:pageBreakBefore', props.pageBreakBefore),
    flag('w:widowControl', props.widowControl),
    extras.numId !== undefined && extras.numId !== null
      ? x('w:numPr', null, val('w:ilvl', Math.max(0, Math.min(8, extras.level ?? 0))), val('w:numId', extras.numId))
      // A level alone moves the paragraph within its style's list.
      : extras.level !== undefined && extras.level !== null ? x('w:numPr', null, val('w:ilvl', Math.max(0, Math.min(8, extras.level)))) : null,
    bordersXml('w:pBdr', props.borders, PARAGRAPH_BORDER_SIDES),
    shadingXml(props.shading),
    tabsXml(props.tabs),
    props.dir ? flag('w:bidi', props.dir === 'rtl') : null,
    spacing ? x('w:spacing', {
      'w:before': props.spaceBefore != null ? twips(props.spaceBefore) : null,
      'w:after': props.spaceAfter != null ? twips(props.spaceAfter) : null,
      ...(props.lineSpacing != null
        ? (props.lineSpacingRule ?? 'auto') === 'auto'
          ? { 'w:line': Math.round(props.lineSpacing * 240), 'w:lineRule': 'auto' }
          : { 'w:line': twips(props.lineSpacing), 'w:lineRule': props.lineSpacingRule === 'exact' ? 'exact' : 'atLeast' }
        : {}),
    }) : null,
    indent ? x('w:ind', {
      'w:left': props.indentLeft != null ? twips(props.indentLeft) : null,
      'w:right': props.indentRight != null ? twips(props.indentRight) : null,
      ...(props.indentFirstLine != null ? props.indentFirstLine < 0 ? { 'w:hanging': twips(-props.indentFirstLine) } : { 'w:firstLine': twips(props.indentFirstLine) } : {}),
    }) : null,
    flag('w:contextualSpacing', props.contextualSpacing),
    props.textAlign ? val('w:jc', JUSTIFICATION[props.textAlign] ?? 'left') : null,
    props.outlineLevel != null ? val('w:outlineLvl', props.outlineLevel) : null,
    extras.mark ?? null,
    extras.sectPr ?? null,
  ]
  return children.filter((child): child is XNode => child !== null)
}

// ----------------------------------------------------------------------------- styles part

const STYLES_NAMESPACES = {
  'xmlns:w': W_NAMESPACE,
  'xmlns:r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'xmlns:mc': 'http://schemas.openxmlformats.org/markup-compatibility/2006',
  'xmlns:w14': 'http://schemas.microsoft.com/office/word/2010/wordml',
  'mc:Ignorable': 'w14',
}

export interface StylesPartInput {
  defaults: DocumentDefaults
  styles: readonly DocumentStyle[]
  language: string | null
  /** The `w:numId` of a list id. */
  numId: (listId: string) => number | null
}

function cellMarginsXml(name: string, padding: TableStyleProps['cellPadding']): XElement | null {
  if (!padding) return null
  const sides = (['top', 'left', 'bottom', 'right'] as const).filter((side) => padding[side] != null)
  return sides.length ? x(name, null, ...sides.map((side) => x(`w:${side}`, { 'w:w': twips(padding[side]!), 'w:type': 'dxa' }))) : null
}

/** `word/styles.xml`: document defaults, then every style. */
export function stylesPart(input: StylesPartInput): string {
  const { defaults } = input
  const styles = input.styles.map((style) => {
    const word = WORD_BUILTIN_NAMES[style.id]
    const listId = style.paragraph.listId
    const numId = listId === LIST_NONE ? 0 : listId ? input.numId(listId) : null
    const { listId: _listId, listLevel, ...paragraph } = style.paragraph
    void _listId
    const pPr = style.type === 'character' ? [] : paragraphPropsChildren(paragraph, { numId, level: numId !== null && numId !== 0 ? listLevel ?? 0 : null })
    const rPr = runPropsChildren(style.run)
    const table = style.type === 'table' && style.table ? x('w:tblPr', null,
      bordersXml('w:tblBorders', style.table.borders, TABLE_BORDER_SIDES),
      cellMarginsXml('w:tblCellMar', style.table.cellPadding),
    ) : null
    return x('w:style', {
      'w:type': style.type,
      'w:default': style.id === 'Normal' && style.type === 'paragraph' ? '1' : null,
      'w:customStyle': style.builtin || word ? null : '1',
      'w:styleId': style.id,
    },
    val('w:name', word ?? style.name ?? style.id),
    style.basedOn && style.basedOn !== style.id ? val('w:basedOn', style.basedOn) : null,
    style.next && style.type === 'paragraph' ? val('w:next', style.next) : null,
    style.order !== undefined ? val('w:uiPriority', Math.max(0, Math.min(99, Math.round(style.order)))) : null,
    style.primary ? x('w:qFormat') : null,
    pPr.length ? x('w:pPr', null, ...pPr) : null,
    rPr.length ? x('w:rPr', null, ...rPr) : null,
    table && table.children.length ? table : null)
  })
  const hasStyle = (id: string, type: string) => input.styles.some((style) => style.id === id && style.type === type)
  const root = x('w:styles', STYLES_NAMESPACES,
    x('w:docDefaults', null,
      x('w:rPrDefault', null, x('w:rPr', null, ...runPropsChildren(defaults.run, { language: input.language }))),
      x('w:pPrDefault', null, x('w:pPr', null, ...paragraphPropsChildren(defaults.paragraph)))),
    hasStyle('DefaultParagraphFont', 'character') ? null : x('w:style', { 'w:type': 'character', 'w:default': '1', 'w:styleId': 'DefaultParagraphFont' },
      val('w:name', 'Default Paragraph Font'), val('w:uiPriority', 1), x('w:semiHidden'), x('w:unhideWhenUsed')),
    hasStyle('TableNormal', 'table') ? null : x('w:style', { 'w:type': 'table', 'w:default': '1', 'w:styleId': 'TableNormal' },
      val('w:name', 'Normal Table'), val('w:uiPriority', 99), x('w:semiHidden'), x('w:unhideWhenUsed'),
      x('w:tblPr', null, x('w:tblInd', { 'w:w': 0, 'w:type': 'dxa' }),
        x('w:tblCellMar', null, x('w:top', { 'w:w': 0, 'w:type': 'dxa' }), x('w:left', { 'w:w': 108, 'w:type': 'dxa' }), x('w:bottom', { 'w:w': 0, 'w:type': 'dxa' }), x('w:right', { 'w:w': 108, 'w:type': 'dxa' })))),
    hasStyle('NoList', 'numbering') ? null : x('w:style', { 'w:type': 'numbering', 'w:default': '1', 'w:styleId': 'NoList' },
      val('w:name', 'No List'), val('w:uiPriority', 99), x('w:semiHidden'), x('w:unhideWhenUsed')),
    ...styles)
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${serialize(root)}`
}

// ----------------------------------------------------------------------------- numbering part

const ALIGN_VALUES: Readonly<Record<string, string>> = Object.freeze({ left: 'left', center: 'center', right: 'right' })

function levelXml(level: ListLevel, index: number): XElement {
  const format = level.format === 'check' ? 'none' : level.format
  const text = level.format === 'check' || level.format === 'none' ? '' : level.text
  const indentLeft = level.indentLeft ?? 36 * (index + 1)
  const hanging = level.hanging ?? 18
  return x('w:lvl', { 'w:ilvl': index },
    val('w:start', level.start ?? 1),
    val('w:numFmt', format),
    level.restartAfter !== undefined ? val('w:lvlRestart', level.restartAfter) : null,
    level.legal ? x('w:isLgl') : null,
    level.suffix && level.suffix !== 'tab' ? val('w:suff', level.suffix) : null,
    val('w:lvlText', text),
    val('w:lvlJc', ALIGN_VALUES[level.align ?? 'left'] ?? 'left'),
    x('w:pPr', null, x('w:ind', { 'w:left': twips(indentLeft), 'w:hanging': twips(hanging) })),
    runPropsXml(level.marker ?? {}))
}

/** A definition's levels (at least one; Word fills missing levels itself). */
export function definedLevels(definition: ListDefinition): ListLevel[] {
  return definition.levels.length ? definition.levels.slice(0, LIST_LEVEL_COUNT) : defaultListDefinition('bullet').levels.slice(0, 1)
}

const sameLevel = (a: ListLevel, b: ListLevel) => JSON.stringify(a) === JSON.stringify(b)

/**
 * `word/numbering.xml`. Lists of one group share an abstract numbering (so their counters run on
 * together); a list whose levels differ from its group's first overrides them.
 */
export function numberingPart(lists: readonly { listId: string; numId: number; definition: ListDefinition }[]): string {
  const abstracts: XElement[] = []
  const nums: XElement[] = []
  const groups = new Map<string, { abstractId: number; levels: ListLevel[] }>()
  for (const { listId, numId, definition } of lists) {
    const groupKey = definition.group ?? `#${listId}`
    const levels = definedLevels(definition)
    let group = groups.get(groupKey)
    if (!group) {
      group = { abstractId: abstracts.length + 1, levels }
      groups.set(groupKey, group)
      abstracts.push(x('w:abstractNum', { 'w:abstractNumId': group.abstractId },
        val('w:multiLevelType', levels.every((level, index) => !/%[2-9]/.test(level.text) || index === 0) ? 'hybridMultilevel' : 'multilevel'),
        ...levels.map(levelXml)))
    }
    const overrides: XElement[] = []
    for (let index = 0; index < LIST_LEVEL_COUNT; index++) {
      const start = definition.startOverrides?.[String(index)]
      const differs = levels[index] !== undefined && (group.levels[index] === undefined || !sameLevel(levels[index]!, group.levels[index]!))
      if (start === undefined && !differs) continue
      overrides.push(x('w:lvlOverride', { 'w:ilvl': index },
        start !== undefined ? val('w:startOverride', start) : null,
        differs ? levelXml(levels[index]!, index) : null))
    }
    nums.push(x('w:num', { 'w:numId': numId }, val('w:abstractNumId', group.abstractId), ...overrides))
  }
  const root = x('w:numbering', STYLES_NAMESPACES, ...abstracts, ...nums)
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${serialize(root)}`
}
