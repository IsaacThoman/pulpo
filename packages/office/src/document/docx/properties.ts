/**
 * WordprocessingML run and paragraph properties (`w:rPr`, `w:pPr`) read into the Docs model's
 * `RunProps` / `ParagraphProps` (points, `#rrggbb`), shared by styles, numbering, and the body.
 */
import { roundPoints } from '../css.js'
import {
  normalizeParagraphProps,
  normalizeRunProps,
  type Border,
  type BorderSet,
  type BorderStyle,
  type ParagraphProps,
  type RunProps,
  type TabAlign,
  type TabLeader,
  type TabStop,
  type UnderlineVariant,
} from '../format.js'
import { hexColor, themeColor, themeFont, type DocxTheme } from './theme.js'
import { attr, child, kids, measure, onOff, twipsAttr, val, type El } from './xml.js'

/** Word's highlighter colours. */
export const HIGHLIGHT_COLORS: Readonly<Record<string, string>> = Object.freeze({
  yellow: '#ffff00', green: '#00ff00', cyan: '#00ffff', magenta: '#ff00ff', blue: '#0000ff', red: '#ff0000',
  darkBlue: '#000080', darkCyan: '#008080', darkGreen: '#008000', darkMagenta: '#800080', darkRed: '#800000',
  darkYellow: '#808000', darkGray: '#808080', lightGray: '#c0c0c0', black: '#000000', white: '#ffffff',
})

const UNDERLINES: Readonly<Record<string, UnderlineVariant | false>> = Object.freeze({
  single: 'single', words: 'words', double: 'double', thick: 'thick', dotted: 'dotted', dottedHeavy: 'dotted',
  dash: 'dashed', dashedHeavy: 'dashed', dashLong: 'dashed', dashLongHeavy: 'dashed', dotDash: 'dashed', dashDotHeavy: 'dashed',
  dotDotDash: 'dashed', dashDotDotHeavy: 'dashed', wave: 'wave', wavyHeavy: 'wave', wavyDouble: 'wave', none: false,
})

/** Run properties plus what only an import cares about. */
export interface ImportedRunProps extends RunProps {
  /** Hidden text (`w:vanish`). */
  hidden?: boolean
}

export interface RunReadResult {
  props: ImportedRunProps
  /** The character style (`w:rStyle`). */
  styleId: string | null
}

/** A colour, from `w:color`-style attributes (`val`, `themeColor`, tint/shade); null for `auto`. */
export function colorOf(element: El | null, theme: DocxTheme): string | null {
  if (!element) return null
  const themed = themeColor(theme, attr(element, 'themeColor'), attr(element, 'themeTint'), attr(element, 'themeShade'))
  return themed ?? hexColor(val(element))
}

function mix(foreground: string, background: string, fraction: number): string {
  const channel = (color: string, index: number) => parseInt(color.slice(1 + index * 2, 3 + index * 2), 16)
  return `#${[0, 1, 2].map((index) => Math.round(channel(foreground, index) * fraction + channel(background, index) * (1 - fraction)).toString(16).padStart(2, '0')).join('')}`
}

/** The colour a shading element (`w:shd`) shows, or null for none. */
export function shadingColor(element: El | null, theme: DocxTheme): string | null {
  if (!element) return null
  const pattern = val(element) ?? 'clear'
  if (pattern === 'nil') return null
  const fill = themeColor(theme, attr(element, 'themeFill'), attr(element, 'themeFillTint'), attr(element, 'themeFillShade')) ?? hexColor(attr(element, 'fill'))
  const color = themeColor(theme, attr(element, 'themeColor'), attr(element, 'themeTint'), attr(element, 'themeShade')) ?? hexColor(attr(element, 'color'))
  if (pattern === 'solid') return color ?? (attr(element, 'color') === 'auto' ? '#000000' : fill)
  const percentage = /^pct(\d+)$/.exec(pattern)
  if (percentage) return mix(color ?? '#000000', fill ?? '#ffffff', Number(percentage[1]) / 100)
  return fill
}

/** Reads `w:rPr`. */
export function readRunProps(element: El | null, theme: DocxTheme): RunReadResult {
  if (!element) return { props: {}, styleId: null }
  const props: ImportedRunProps = {}
  const bold = onOff(child(element, 'w:b'))
  if (bold !== undefined) props.bold = bold
  const italic = onOff(child(element, 'w:i'))
  if (italic !== undefined) props.italic = italic
  const underline = child(element, 'w:u')
  if (underline) {
    const value = val(underline) ?? 'single'
    props.underline = UNDERLINES[value] ?? 'single'
  }
  const strike = onOff(child(element, 'w:strike'))
  if (strike !== undefined) props.strike = strike
  const doubleStrike = onOff(child(element, 'w:dstrike'))
  if (doubleStrike !== undefined) props.doubleStrike = doubleStrike
  const vertical = val(child(element, 'w:vertAlign'))
  if (vertical === 'superscript' || vertical === 'subscript') props.verticalAlign = vertical
  const color = colorOf(child(element, 'w:color'), theme)
  if (color) props.color = color
  const highlight = val(child(element, 'w:highlight'))
  if (highlight && highlight !== 'none') props.highlight = HIGHLIGHT_COLORS[highlight] ?? hexColor(highlight) ?? '#ffff00'
  const shading = shadingColor(child(element, 'w:shd'), theme)
  if (shading) props.backgroundColor = shading
  const fonts = child(element, 'w:rFonts')
  if (fonts) {
    const family = attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi') ?? themeFont(theme, attr(fonts, 'asciiTheme') ?? attr(fonts, 'hAnsiTheme'))
      ?? attr(fonts, 'eastAsia') ?? attr(fonts, 'cs') ?? themeFont(theme, attr(fonts, 'eastAsiaTheme') ?? attr(fonts, 'cstheme'))
    if (family) props.fontFamily = family
  }
  const size = measure(val(child(element, 'w:sz')), 2) ?? measure(val(child(element, 'w:szCs')), 2)
  if (size !== null && size > 0) props.fontSize = size
  const caps = onOff(child(element, 'w:caps'))
  const smallCaps = onOff(child(element, 'w:smallCaps'))
  if (caps) props.caps = 'all'
  else if (smallCaps) props.caps = 'small'
  const spacing = measure(val(child(element, 'w:spacing')), 20)
  if (spacing !== null && spacing !== 0) props.letterSpacing = spacing
  const hidden = onOff(child(element, 'w:vanish'))
  if (hidden) props.hidden = true
  const normalized: ImportedRunProps = normalizeRunProps(props)
  if (props.hidden) normalized.hidden = true
  return { props: normalized, styleId: val(child(element, 'w:rStyle')) }
}

const BORDER_STYLES: Readonly<Record<string, BorderStyle>> = Object.freeze({
  single: 'single', thick: 'thick', double: 'double', dotted: 'dotted', dashed: 'dashed', dashSmallGap: 'dashed',
  dotDash: 'dotDash', dotDotDash: 'dotDash', triple: 'double', thinThickSmallGap: 'double', thickThinSmallGap: 'double',
  thinThickMediumGap: 'double', thickThinMediumGap: 'double', thinThickLargeGap: 'double', thickThinLargeGap: 'double',
  wave: 'wave', doubleWave: 'wave', threeDEmboss: 'single', threeDEngrave: 'single', outset: 'single', inset: 'single',
  none: 'none', nil: 'none',
})

/** One border (`w:top`, `w:insideH`, …); `none`/`nil` is kept as an explicit "no border". */
export function readBorder(element: El | null, theme: DocxTheme): Border | null {
  if (!element) return null
  const value = val(element) ?? 'single'
  const style = BORDER_STYLES[value] ?? 'single'
  if (style === 'none') return { style: 'none', width: 0, color: null }
  // Sizes are eighths of a point (2-96); art borders use other units, but those are rare.
  const width = Math.min(72, Math.max(0.25, (measure(attr(element, 'sz'), 8) ?? 0.5)))
  const color = themeColor(theme, attr(element, 'themeColor'), attr(element, 'themeTint'), attr(element, 'themeShade')) ?? hexColor(attr(element, 'color'))
  const border: Border = { style, width: roundPoints(width), color }
  const space = measure(attr(element, 'space'), 1)
  if (space !== null && space > 0) border.space = Math.min(space, 72)
  return border
}

/** A borders element (`w:pBdr`, `w:tblBorders`, `w:tcBorders`). `start`/`end` read as left/right. */
export function readBorders(element: El | null, theme: DocxTheme): BorderSet | null {
  if (!element) return null
  const borders: BorderSet = {}
  const sides: [keyof BorderSet, string[]][] = [
    ['top', ['w:top']], ['left', ['w:left', 'w:start']], ['bottom', ['w:bottom']], ['right', ['w:right', 'w:end']],
    ['between', ['w:between']], ['insideH', ['w:insideH']], ['insideV', ['w:insideV']],
  ]
  for (const [side, names] of sides) {
    for (const name of names) {
      const border = readBorder(child(element, name), theme)
      if (border) {
        borders[side] = border
        break
      }
    }
  }
  return Object.keys(borders).length ? borders : null
}

const TAB_ALIGNS: Readonly<Record<string, TabAlign>> = Object.freeze({
  left: 'left', start: 'left', num: 'left', right: 'right', end: 'right', center: 'center', decimal: 'decimal', bar: 'bar', clear: 'clear',
})
const TAB_LEADERS: Readonly<Record<string, TabLeader>> = Object.freeze({
  none: 'none', dot: 'dot', hyphen: 'hyphen', underscore: 'underscore', heavy: 'heavy', middleDot: 'middleDot',
})

export function readTabs(element: El | null): TabStop[] | null {
  if (!element) return null
  const tabs: TabStop[] = []
  for (const tab of kids(element, 'w:tab').slice(0, 64)) {
    const position = twipsAttr(tab, 'pos')
    const align = TAB_ALIGNS[val(tab) ?? 'left'] ?? 'left'
    if (position === null) continue
    const leader = TAB_LEADERS[attr(tab, 'leader') ?? 'none'] ?? 'none'
    tabs.push(leader === 'none' ? { position, align } : { position, align, leader })
  }
  return tabs.length ? tabs : null
}

const ALIGNMENTS: Readonly<Record<string, ParagraphProps['textAlign']>> = Object.freeze({
  left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify',
  mediumKashida: 'justify', highKashida: 'justify', lowKashida: 'justify', thaiDistribute: 'justify',
})

/** A tracked change's identity (`w:ins`, `w:del`, `w:pPrChange` …). */
export interface Revision {
  id: string | null
  author: string | null
  date: string | null
}

export function readRevision(element: El): Revision {
  return { id: attr(element, 'id'), author: attr(element, 'author'), date: attr(element, 'date') }
}

export interface ParagraphReadResult {
  props: ParagraphProps
  styleId: string | null
  /** `w:numPr`: the list (`'0'` turns a style's list off) and level. */
  numId: string | null
  level: number | null
  /** The paragraph mark's run properties. */
  mark: RunReadResult
  markInserted: Revision | null
  markDeleted: Revision | null
  /** Tracked paragraph or mark property changes (accepted on import). */
  propertyChange: boolean
  /** Positioned frames (`w:framePr`) and other layout Pulpo flows instead. */
  frame: boolean
  /** HTML-style automatic spacing (`beforeAutospacing`/`afterAutospacing`). */
  autoSpacing: boolean
  sectPr: El | null
}

/** Reads `w:pPr` (paragraphs, styles, and numbering levels). */
export function readParagraphProps(element: El | null, theme: DocxTheme): ParagraphReadResult {
  const result: ParagraphReadResult = {
    props: {}, styleId: null, numId: null, level: null, mark: { props: {}, styleId: null },
    markInserted: null, markDeleted: null, propertyChange: false, frame: false, autoSpacing: false, sectPr: null,
  }
  if (!element) return result
  const props: ParagraphProps = {}
  const alignment = ALIGNMENTS[val(child(element, 'w:jc')) ?? '']
  if (alignment) props.textAlign = alignment
  const indent = child(element, 'w:ind')
  if (indent) {
    const left = twipsAttr(indent, 'left') ?? twipsAttr(indent, 'start')
    if (left !== null) props.indentLeft = left
    const right = twipsAttr(indent, 'right') ?? twipsAttr(indent, 'end')
    if (right !== null) props.indentRight = right
    const hanging = twipsAttr(indent, 'hanging')
    const firstLine = twipsAttr(indent, 'firstLine')
    if (hanging !== null) props.indentFirstLine = hanging ? -hanging : 0
    else if (firstLine !== null) props.indentFirstLine = firstLine
  }
  const spacing = child(element, 'w:spacing')
  if (spacing) {
    // HTML-style automatic spacing is 14 pt in Word.
    const automatic = (name: string) => /^(1|true|on)$/.test(attr(spacing, name) ?? '')
    result.autoSpacing = automatic('beforeAutospacing') || automatic('afterAutospacing')
    const before = automatic('beforeAutospacing') ? 14 : twipsAttr(spacing, 'before')
    if (before !== null) props.spaceBefore = before
    const after = automatic('afterAutospacing') ? 14 : twipsAttr(spacing, 'after')
    if (after !== null) props.spaceAfter = after
    const line = attr(spacing, 'line')
    if (line !== null) {
      const rule = attr(spacing, 'lineRule') ?? 'auto'
      if (rule === 'auto') {
        const multiple = measure(line, 240)
        if (multiple !== null && multiple > 0) {
          props.lineSpacing = Math.round(multiple * 100) / 100
          props.lineSpacingRule = 'auto'
        }
      } else {
        const points = measure(line, 20)
        if (points !== null && points > 0) {
          props.lineSpacing = points
          props.lineSpacingRule = rule === 'exact' ? 'exact' : 'atLeast'
        }
      }
    }
  }
  const flags: [keyof ParagraphProps, string][] = [
    ['keepWithNext', 'w:keepNext'], ['keepLines', 'w:keepLines'], ['pageBreakBefore', 'w:pageBreakBefore'],
    ['widowControl', 'w:widowControl'], ['contextualSpacing', 'w:contextualSpacing'],
  ]
  for (const [prop, name] of flags) {
    const value = onOff(child(element, name))
    if (value !== undefined) (props as Record<string, unknown>)[prop] = value
  }
  const outline = val(child(element, 'w:outlineLvl'))
  if (outline !== null && /^\d$/.test(outline) && Number(outline) < 9) props.outlineLevel = Number(outline)
  const shading = shadingColor(child(element, 'w:shd'), theme)
  if (shading) props.shading = shading
  const borders = readBorders(child(element, 'w:pBdr'), theme)
  if (borders) props.borders = borders
  const tabs = readTabs(child(element, 'w:tabs'))
  if (tabs) props.tabs = tabs
  const bidi = onOff(child(element, 'w:bidi'))
  if (bidi !== undefined) props.dir = bidi ? 'rtl' : 'ltr'
  // Explicit "off" values and zeros are kept: they override a style.
  result.props = normalizeParagraphProps(props)
  result.styleId = val(child(element, 'w:pStyle'))
  const numbering = child(element, 'w:numPr')
  if (numbering) {
    result.numId = val(child(numbering, 'w:numId'))
    const level = val(child(numbering, 'w:ilvl'))
    if (level !== null && /^\d$/.test(level)) result.level = Number(level)
  }
  const markProps = child(element, 'w:rPr')
  if (markProps) {
    result.mark = readRunProps(markProps, theme)
    const inserted = child(markProps, 'w:ins') ?? child(markProps, 'w:moveTo')
    const deleted = child(markProps, 'w:del') ?? child(markProps, 'w:moveFrom')
    if (inserted) result.markInserted = readRevision(inserted)
    if (deleted) result.markDeleted = readRevision(deleted)
    if (child(markProps, 'w:rPrChange')) result.propertyChange = true
  }
  if (child(element, 'w:pPrChange')) result.propertyChange = true
  if (child(element, 'w:framePr')) result.frame = true
  result.sectPr = child(element, 'w:sectPr')
  return result
}
