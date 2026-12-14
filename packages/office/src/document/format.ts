/**
 * Paragraph and character formatting, shared by paragraph attributes, named styles, and the
 * codecs. Lengths are points (twips / 20); font sizes are points; colours are `#rrggbb`.
 * `null`/absent means "inherit" (from the style chain, then the document defaults).
 */
import { finiteNumber, isRecord, normalizeColor, normalizeFontFamily, roundPoints } from './css.js'

export type TextAlign = 'left' | 'center' | 'right' | 'justify'
export const TEXT_ALIGNS: readonly TextAlign[] = Object.freeze(['left', 'center', 'right', 'justify'])

/** Word's line rules: `auto` is a multiple of single spacing (1.15), the others are points. */
export type LineSpacingRule = 'auto' | 'exact' | 'atLeast'
export const LINE_SPACING_RULES: readonly LineSpacingRule[] = Object.freeze(['auto', 'exact', 'atLeast'])

export type TextDirection = 'ltr' | 'rtl'

export type BorderStyle = 'single' | 'double' | 'dotted' | 'dashed' | 'thick' | 'dotDash' | 'wave' | 'none'
export const BORDER_STYLES: readonly BorderStyle[] = Object.freeze(['single', 'double', 'dotted', 'dashed', 'thick', 'dotDash', 'wave', 'none'])

export interface Border {
  style: BorderStyle
  /** Line width in points. */
  width: number
  color: string | null
  /** Distance from the text in points (paragraph borders). */
  space?: number
}

export type BorderSide = 'top' | 'right' | 'bottom' | 'left' | 'between' | 'insideH' | 'insideV'
export const BORDER_SIDES: readonly BorderSide[] = Object.freeze(['top', 'right', 'bottom', 'left', 'between', 'insideH', 'insideV'])
/** Borders by side: paragraphs use `between`, tables `insideH`/`insideV`. */
export type BorderSet = Partial<Record<BorderSide, Border>>

export type TabAlign = 'left' | 'center' | 'right' | 'decimal' | 'bar' | 'clear'
export type TabLeader = 'none' | 'dot' | 'hyphen' | 'underscore' | 'middleDot' | 'heavy'
export interface TabStop {
  /** From the paragraph's left indent origin (the page margin), in points. */
  position: number
  align: TabAlign
  leader?: TabLeader
}

export type UnderlineVariant = 'single' | 'double' | 'thick' | 'dotted' | 'dashed' | 'wave' | 'words'
export const UNDERLINE_VARIANTS: readonly UnderlineVariant[] = Object.freeze(['single', 'double', 'thick', 'dotted', 'dashed', 'wave', 'words'])
export type Caps = 'all' | 'small'
export type VerticalAlign = 'superscript' | 'subscript'

export interface ParagraphProps {
  textAlign?: TextAlign | null
  indentLeft?: number | null
  indentRight?: number | null
  /** Negative for a hanging indent. */
  indentFirstLine?: number | null
  spaceBefore?: number | null
  spaceAfter?: number | null
  /** A multiple (rule `auto`) or points (`exact`, `atLeast`). */
  lineSpacing?: number | null
  lineSpacingRule?: LineSpacingRule | null
  keepWithNext?: boolean | null
  keepLines?: boolean | null
  pageBreakBefore?: boolean | null
  widowControl?: boolean | null
  /** Ignore space before/after between paragraphs of the same style (Word's list paragraphs). */
  contextualSpacing?: boolean | null
  /** 0-based outline level (Heading 1 is 0); headings and the outline use it. */
  outlineLevel?: number | null
  /** Paragraph background. */
  shading?: string | null
  borders?: BorderSet | null
  tabs?: TabStop[] | null
  dir?: TextDirection | null
  /** A list from `docLists`; `LIST_NONE` turns off a list the style would apply. */
  listId?: string | null
  listLevel?: number | null
}

export interface RunProps {
  fontFamily?: string | null
  fontSize?: number | null
  color?: string | null
  /** Character shading (Word `w:shd`). */
  backgroundColor?: string | null
  /** Highlighter colour (Word `w:highlight`). */
  highlight?: string | null
  bold?: boolean | null
  italic?: boolean | null
  /** `false` turns off an underline the style would apply. */
  underline?: UnderlineVariant | false | null
  strike?: boolean | null
  doubleStrike?: boolean | null
  verticalAlign?: VerticalAlign | null
  caps?: Caps | null
  /** Extra spacing between characters in points (negative condenses). */
  letterSpacing?: number | null
}

export const PARAGRAPH_PROP_KEYS = Object.freeze([
  'textAlign', 'indentLeft', 'indentRight', 'indentFirstLine', 'spaceBefore', 'spaceAfter', 'lineSpacing',
  'lineSpacingRule', 'keepWithNext', 'keepLines', 'pageBreakBefore', 'widowControl', 'contextualSpacing',
  'outlineLevel', 'shading', 'borders', 'tabs', 'dir', 'listId', 'listLevel',
] as const satisfies readonly (keyof ParagraphProps)[])

export const RUN_PROP_KEYS = Object.freeze([
  'fontFamily', 'fontSize', 'color', 'backgroundColor', 'highlight', 'bold', 'italic', 'underline', 'strike',
  'doubleStrike', 'verticalAlign', 'caps', 'letterSpacing',
] as const satisfies readonly (keyof RunProps)[])

const oneOf = <T extends string>(values: readonly T[]) => (value: unknown): T | null =>
  typeof value === 'string' && (values as readonly string[]).includes(value) ? value as T : null

const bool = (value: unknown): boolean | null => typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : null
const points = (value: unknown): number | null => {
  const number = finiteNumber(value)
  return number === null || Math.abs(number) > 50_000 ? null : roundPoints(number)
}
const positivePoints = (value: unknown): number | null => {
  const number = points(value)
  return number === null || number < 0 ? null : number
}
const integer = (min: number, max: number) => (value: unknown): number | null => {
  const number = finiteNumber(value)
  return number === null || !Number.isInteger(number) || number < min || number > max ? null : number
}
const id = (value: unknown): string | null => typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null

export function normalizeBorder(value: unknown): Border | null {
  if (!isRecord(value)) return null
  const style = oneOf(BORDER_STYLES)(value.style)
  const width = positivePoints(value.width)
  if (!style || width === null) return null
  const border: Border = { style, width: Math.min(width, 72), color: normalizeColor(value.color) }
  const space = positivePoints(value.space)
  if (space !== null) border.space = Math.min(space, 72)
  return border
}

export function normalizeBorders(value: unknown): BorderSet | null {
  if (!isRecord(value)) return null
  const borders: BorderSet = {}
  for (const side of BORDER_SIDES) {
    const border = normalizeBorder(value[side])
    if (border) borders[side] = border
  }
  return Object.keys(borders).length ? borders : null
}

const TAB_ALIGNS = oneOf<TabAlign>(['left', 'center', 'right', 'decimal', 'bar', 'clear'])
const TAB_LEADERS = oneOf<TabLeader>(['none', 'dot', 'hyphen', 'underscore', 'middleDot', 'heavy'])

export function normalizeTabs(value: unknown): TabStop[] | null {
  if (!Array.isArray(value)) return null
  const tabs: TabStop[] = []
  for (const item of value.slice(0, 64)) {
    if (!isRecord(item)) continue
    const position = points(item.position)
    const align = TAB_ALIGNS(item.align)
    if (position === null || !align) continue
    const leader = TAB_LEADERS(item.leader)
    tabs.push(leader && leader !== 'none' ? { position, align, leader } : { position, align })
  }
  return tabs.length ? tabs.sort((left, right) => left.position - right.position) : null
}

/** Validators for each paragraph property; each returns null for an invalid value. */
export const PARAGRAPH_PROP_NORMALIZERS: { readonly [K in keyof Required<ParagraphProps>]: (value: unknown) => ParagraphProps[K] } = Object.freeze({
  textAlign: oneOf(TEXT_ALIGNS),
  indentLeft: points,
  indentRight: points,
  indentFirstLine: points,
  spaceBefore: positivePoints,
  spaceAfter: positivePoints,
  lineSpacing: (value: unknown) => {
    const number = positivePoints(value)
    return number === null || number === 0 ? null : number
  },
  lineSpacingRule: oneOf(LINE_SPACING_RULES),
  keepWithNext: bool,
  keepLines: bool,
  pageBreakBefore: bool,
  widowControl: bool,
  contextualSpacing: bool,
  outlineLevel: integer(0, 8),
  shading: normalizeColor,
  borders: normalizeBorders,
  tabs: normalizeTabs,
  dir: oneOf<TextDirection>(['ltr', 'rtl']),
  listId: id,
  listLevel: integer(0, 8),
})

export const RUN_PROP_NORMALIZERS: { readonly [K in keyof Required<RunProps>]: (value: unknown) => RunProps[K] } = Object.freeze({
  fontFamily: normalizeFontFamily,
  fontSize: (value: unknown) => {
    const number = positivePoints(value)
    return number === null || number < 1 || number > 1638 ? null : number
  },
  color: normalizeColor,
  backgroundColor: normalizeColor,
  highlight: normalizeColor,
  bold: bool,
  italic: bool,
  underline: (value: unknown) => value === false ? false : oneOf(UNDERLINE_VARIANTS)(value),
  strike: bool,
  doubleStrike: bool,
  verticalAlign: oneOf<VerticalAlign>(['superscript', 'subscript']),
  caps: oneOf<Caps>(['all', 'small']),
  letterSpacing: points,
})

function normalizeProps<T extends object>(value: unknown, normalizers: Record<string, (value: unknown) => unknown>): T {
  const props: Record<string, unknown> = {}
  if (!isRecord(value)) return props as T
  for (const [key, normalize] of Object.entries(normalizers)) {
    if (!(key in value)) continue
    const normalized = normalize(value[key])
    if (normalized !== null && normalized !== undefined) props[key] = normalized
  }
  return props as T
}

/** The valid paragraph properties of `value`, dropping unknown keys, nulls, and invalid values. */
export const normalizeParagraphProps = (value: unknown): ParagraphProps => normalizeProps(value, PARAGRAPH_PROP_NORMALIZERS as unknown as Record<string, (value: unknown) => unknown>)
/** The valid run properties of `value`, dropping unknown keys, nulls, and invalid values. */
export const normalizeRunProps = (value: unknown): RunProps => normalizeProps(value, RUN_PROP_NORMALIZERS as unknown as Record<string, (value: unknown) => unknown>)

/** `base` overlaid with every property of `over` that is set (not null/undefined). */
export function mergeProps<T extends object>(base: T, over: Partial<T> | null | undefined): T {
  if (!over) return base
  const merged: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [key, value] of Object.entries(over as Record<string, unknown>)) if (value !== null && value !== undefined) merged[key] = value
  return merged as T
}
