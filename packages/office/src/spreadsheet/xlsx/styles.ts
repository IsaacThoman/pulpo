/**
 * `xl/styles.xml`: cell formats (fonts, fills, borders, number formats, alignment, protection)
 * and differential formats (conditional formatting), read into model styles and written back
 * from them.
 *
 * Model cell fonts hold only what differs from the workbook's default font (the `Normal` style's),
 * so a file's xf 0 becomes "no style" and the default font a workbook setting.
 */
import { escapeXmlAttribute, XML_DECLARATION } from '../../ooxml/xml.js'
import { normalizeStyle, styleIdOf } from '../styles.js'
import type {
  AlignmentStyle,
  BorderSide,
  BorderStyle,
  CellStyle,
  DefaultFont,
  DifferentialStyle,
  FillPattern,
  FillStyle,
  FontStyle,
} from '../types.js'
import { argb, DEFAULT_INDEXED_COLORS, spreadsheetColor, type ColorContext } from './colors.js'
import { builtinNumberFormat, builtinNumberFormatId, FIRST_CUSTOM_NUMBER_FORMAT_ID } from './numfmt.js'
import { boolAttr, child, children, flag, numAttr, type XNode } from './xml.js'

export const SPREADSHEETML_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'

interface RawFont extends FontStyle {
  family?: number
  scheme?: string
}

interface RawXf {
  numFmtId: number
  fontId: number
  fillId: number
  borderId: number
  xfId: number
  alignment?: AlignmentStyle
  protection?: { locked?: boolean; hidden?: boolean }
  apply: Record<'font' | 'fill' | 'border' | 'numFmt', boolean | undefined>
}

export interface ReadStyles {
  /** The workbook's default font (the font of cell format 0). */
  defaultFont: DefaultFont
  /** Model style id by cell format (xf) index; null for formats that look like the default. */
  xfStyleIds: Array<string | null>
  /** Normalised styles by id. */
  styles: Map<string, CellStyle>
  /** Differential formats by index (conditional formatting, filters). */
  dxfs: DifferentialStyle[]
  /** The indexed palette (the file's own, when it overrides Excel's). */
  indexed: readonly string[]
}

const UNDERLINES: Record<string, FontStyle['underline']> = {
  single: 'single', double: 'double', singleAccounting: 'singleAccounting', doubleAccounting: 'doubleAccounting',
}

function readFont(node: XNode, colors: ColorContext, nameTag = 'name'): RawFont {
  const font: RawFont = {}
  const name = child(node, nameTag)?.attrs.val
  if (name) font.name = name
  const size = numAttr(child(node, 'sz'))
  if (size !== undefined && size > 0) font.size = size
  if (flag(child(node, 'b'))) font.bold = true
  if (flag(child(node, 'i'))) font.italic = true
  if (flag(child(node, 'strike'))) font.strike = true
  const underline = child(node, 'u')
  if (underline) {
    const value = underline.attrs.val ?? 'single'
    if (UNDERLINES[value]) font.underline = UNDERLINES[value]
  }
  const vertAlign = child(node, 'vertAlign')?.attrs.val
  if (vertAlign === 'superscript' || vertAlign === 'subscript') font.vertAlign = vertAlign
  const color = spreadsheetColor(child(node, 'color'), colors)
  if (color) font.color = color
  const family = numAttr(child(node, 'family'))
  if (family !== undefined) font.family = family
  const scheme = child(node, 'scheme')?.attrs.val
  if (scheme) font.scheme = scheme
  return font
}

/** A font as the model stores it on a cell or run: only what differs from the default font. */
export function relativeFont(font: FontStyle, base: DefaultFont & { color?: string }): FontStyle | undefined {
  const out: FontStyle = {}
  if (font.name && font.name !== base.name) out.name = font.name
  if (font.size !== undefined && font.size !== base.size) out.size = font.size
  if (font.bold) out.bold = true
  if (font.italic) out.italic = true
  if (font.underline) out.underline = font.underline
  if (font.strike) out.strike = true
  if (font.vertAlign) out.vertAlign = font.vertAlign
  if (font.color && font.color !== (base.color ?? '#000000')) out.color = font.color
  return Object.keys(out).length ? out : undefined
}

function readFill(node: XNode, colors: ColorContext, differential: boolean): FillStyle | undefined {
  const pattern = child(node, 'patternFill')
  if (pattern) {
    const type = pattern.attrs.patternType ?? (differential ? 'solid' : 'none')
    if (type === 'none') return undefined
    const fg = spreadsheetColor(child(pattern, 'fgColor'), colors)
    const bg = spreadsheetColor(child(pattern, 'bgColor'), colors)
    if (type === 'solid') {
      // Differential formats keep a solid fill's colour in bgColor; cell formats in fgColor.
      const color = differential ? bg ?? fg : fg ?? bg
      return color ? { color } : undefined
    }
    return { pattern: type as FillPattern, ...(fg ? { color: fg } : {}), ...(bg ? { background: bg } : {}) }
  }
  const gradient = child(node, 'gradientFill')
  if (gradient) {
    const stops = children(gradient, 'stop').flatMap((stop) => {
      const color = spreadsheetColor(child(stop, 'color'), colors)
      const position = numAttr(stop, 'position')
      return color && position !== undefined ? [{ position, color }] : []
    })
    if (stops.length >= 2) {
      const degree = numAttr(gradient, 'degree')
      return { gradient: { type: gradient.attrs.type === 'path' ? 'path' : 'linear', ...(degree ? { degree } : {}), stops } }
    }
    return stops[0] ? { color: stops[0].color } : undefined
  }
  return undefined
}

function readBorder(node: XNode, colors: ColorContext): BorderStyle | undefined {
  const border: BorderStyle = {}
  const side = (element: XNode | null): BorderSide | undefined => {
    const style = element?.attrs.style
    if (!element || !style || style === 'none') return undefined
    const color = spreadsheetColor(child(element, 'color'), colors)
    return { style: style as BorderSide['style'], ...(color ? { color } : {}) }
  }
  const left = side(child(node, 'left') ?? child(node, 'start'))
  const right = side(child(node, 'right') ?? child(node, 'end'))
  const top = side(child(node, 'top'))
  const bottom = side(child(node, 'bottom'))
  const diagonal = side(child(node, 'diagonal'))
  if (top) border.top = top
  if (right) border.right = right
  if (bottom) border.bottom = bottom
  if (left) border.left = left
  if (diagonal) {
    border.diagonal = diagonal
    if (boolAttr(node, 'diagonalUp')) border.diagonalUp = true
    if (boolAttr(node, 'diagonalDown')) border.diagonalDown = true
  }
  return Object.keys(border).length ? border : undefined
}

function readAlignment(node: XNode | null): AlignmentStyle | undefined {
  if (!node) return undefined
  const alignment: AlignmentStyle = {}
  const horizontal = node.attrs.horizontal
  if (horizontal && horizontal !== 'general') alignment.horizontal = horizontal as AlignmentStyle['horizontal']
  const vertical = node.attrs.vertical
  if (vertical === 'center') alignment.vertical = 'middle'
  else if (vertical === 'top' || vertical === 'justify' || vertical === 'distributed') alignment.vertical = vertical
  if (boolAttr(node, 'wrapText')) alignment.wrap = true
  if (boolAttr(node, 'shrinkToFit')) alignment.shrink = true
  const rotation = numAttr(node, 'textRotation')
  if (rotation !== undefined && rotation !== 0) alignment.rotation = rotation > 90 && rotation <= 180 ? -(rotation - 90) : rotation
  const indent = numAttr(node, 'indent')
  if (indent) alignment.indent = indent
  const order = node.attrs.readingOrder
  if (order === '1') alignment.readingOrder = 'ltr'
  else if (order === '2') alignment.readingOrder = 'rtl'
  return Object.keys(alignment).length ? alignment : undefined
}

function readXf(node: XNode): RawXf {
  const apply = (name: string) => node.attrs[name] === undefined ? undefined : boolAttr(node, name)
  const protection = child(node, 'protection')
  return {
    numFmtId: numAttr(node, 'numFmtId') ?? 0,
    fontId: numAttr(node, 'fontId') ?? 0,
    fillId: numAttr(node, 'fillId') ?? 0,
    borderId: numAttr(node, 'borderId') ?? 0,
    xfId: numAttr(node, 'xfId') ?? 0,
    alignment: readAlignment(child(node, 'alignment')),
    protection: protection ? {
      ...(protection.attrs.locked !== undefined && !boolAttr(protection, 'locked', true) ? { locked: false } : {}),
      ...(boolAttr(protection, 'hidden') ? { hidden: true } : {}),
    } : undefined,
    apply: { font: apply('applyFont'), fill: apply('applyFill'), border: apply('applyBorder'), numFmt: apply('applyNumberFormat') },
  }
}

/** Reads `xl/styles.xml` (or nothing: a file without styles is all default). */
export function readStyles(root: XNode | null, context: ColorContext): ReadStyles {
  const indexedOverride = children(child(child(root, 'colors'), 'indexedColors'), 'rgbColor')
    .map((item) => item.attrs.rgb && /^[0-9a-f]{6,8}$/i.test(item.attrs.rgb) ? `#${item.attrs.rgb.slice(-6).toUpperCase()}` : '#000000')
  const indexed = indexedOverride.length ? [...indexedOverride, ...DEFAULT_INDEXED_COLORS.slice(indexedOverride.length)] : DEFAULT_INDEXED_COLORS
  const colors: ColorContext = { ...context, indexed }

  const numFmts = new Map<number, string>()
  for (const item of children(child(root, 'numFmts'), 'numFmt')) {
    const id = numAttr(item, 'numFmtId')
    if (id !== undefined && item.attrs.formatCode !== undefined) numFmts.set(id, item.attrs.formatCode)
  }
  const numFmt = (id: number) => numFmts.get(id) ?? builtinNumberFormat(id)
  const fonts = children(child(root, 'fonts'), 'font').map((item) => readFont(item, colors))
  const fills = children(child(root, 'fills'), 'fill').map((item) => readFill(item, colors, false))
  const borders = children(child(root, 'borders'), 'border').map((item) => readBorder(item, colors))
  const styleXfs = children(child(root, 'cellStyleXfs'), 'xf').map(readXf)
  const cellXfs = children(child(root, 'cellXfs'), 'xf').map(readXf)

  const base = fonts[cellXfs[0]?.fontId ?? 0] ?? fonts[0] ?? {}
  const defaultFont: DefaultFont = { name: base.name ?? 'Calibri', size: base.size ?? 11 }
  const baseFont = { ...defaultFont, color: base.color }

  const styles = new Map<string, CellStyle>()
  const xfStyleIds = cellXfs.map((xf) => {
    const parent = styleXfs[xf.xfId]
    // An explicit apply="0" takes the part from the cell style the format is based on.
    const pick = (part: 'font' | 'fill' | 'border' | 'numFmt', own: number, inherited: number | undefined) => xf.apply[part] === false && inherited !== undefined ? inherited : own
    const font = fonts[pick('font', xf.fontId, parent?.fontId)]
    const style: CellStyle = {}
    const relative = font ? relativeFont(font, baseFont) : undefined
    if (relative) style.font = relative
    const fill = fills[pick('fill', xf.fillId, parent?.fillId)]
    if (fill) style.fill = fill
    const border = borders[pick('border', xf.borderId, parent?.borderId)]
    if (border) style.border = border
    const code = numFmt(pick('numFmt', xf.numFmtId, parent?.numFmtId))
    if (code && code !== 'General') style.numFmt = code
    if (xf.alignment) style.alignment = xf.alignment
    if (xf.protection && Object.keys(xf.protection).length) style.protection = xf.protection
    const normalized = normalizeStyle(style)
    if (!normalized) return null
    const id = styleIdOf(normalized)
    styles.set(id, normalized)
    return id
  })

  const dxfs = children(child(root, 'dxfs'), 'dxf').map((item): DifferentialStyle => {
    const style: DifferentialStyle = {}
    const fontNode = child(item, 'font')
    if (fontNode) {
      const font = readFont(fontNode, colors)
      delete font.family
      delete font.scheme
      if (Object.keys(font).length) style.font = font
    }
    const fillNode = child(item, 'fill')
    const fill = fillNode ? readFill(fillNode, colors, true) : undefined
    if (fill) style.fill = fill
    const borderNode = child(item, 'border')
    const border = borderNode ? readBorder(borderNode, colors) : undefined
    if (border) style.border = border
    const code = child(item, 'numFmt')?.attrs.formatCode
    if (code && code !== 'General') style.numFmt = code
    return normalizeStyle(style) as DifferentialStyle ?? {}
  })

  return { defaultFont, xfStyleIds, styles, dxfs, indexed }
}

/** A rich-text run's font (`<rPr>`), relative to the workbook's default font. */
export function readRunFont(node: XNode | null, context: ColorContext, defaultFont: DefaultFont): FontStyle | undefined {
  if (!node) return undefined
  const font = readFont(node, context, 'rFont')
  return relativeFont(font, defaultFont)
}

// Writing ---------------------------------------------------------------------------------------

const attr = (name: string, value: string | number | undefined | null | false) =>
  value === undefined || value === null || value === false ? '' : ` ${name}="${escapeXmlAttribute(String(value))}"`

function colorXml(tag: string, color: string | undefined): string {
  return color ? `<${tag} rgb="${argb(color)}"/>` : ''
}

/** `<font>` (or `<rPr>` with `rFont`) children in Excel's order. */
export function fontXml(font: FontStyle & { family?: number; scheme?: string }, nameTag = 'name'): string {
  let xml = ''
  if (font.bold) xml += '<b/>'
  if (font.italic) xml += '<i/>'
  if (font.strike) xml += '<strike/>'
  if (font.underline) xml += font.underline === 'single' ? '<u/>' : `<u val="${font.underline}"/>`
  if (font.vertAlign) xml += `<vertAlign val="${font.vertAlign}"/>`
  if (font.size !== undefined) xml += `<sz val="${font.size}"/>`
  xml += font.color ? colorXml('color', font.color) : nameTag === 'name' ? '<color theme="1"/>' : ''
  if (font.name) xml += `<${nameTag} val="${escapeXmlAttribute(font.name)}"/>`
  if (font.family !== undefined) xml += `<family val="${font.family}"/>`
  return xml
}

function fillXml(fill: FillStyle | undefined, differential = false): string {
  if (!fill) return '<fill><patternFill patternType="none"/></fill>'
  if (fill.gradient) {
    const { type, degree, stops } = fill.gradient
    const head = type === 'path' ? '<gradientFill type="path" left="0.5" right="0.5" top="0.5" bottom="0.5">' : `<gradientFill${attr('degree', degree)}>`
    return `<fill>${head}${stops.map((stop) => `<stop position="${stop.position}">${colorXml('color', stop.color)}</stop>`).join('')}</gradientFill></fill>`
  }
  const pattern = fill.pattern ?? 'solid'
  if (pattern === 'solid' && differential) return `<fill><patternFill patternType="solid">${colorXml('fgColor', fill.color)}${colorXml('bgColor', fill.color)}</patternFill></fill>`
  if (pattern === 'solid') return `<fill><patternFill patternType="solid">${colorXml('fgColor', fill.color)}<bgColor indexed="64"/></patternFill></fill>`
  return `<fill><patternFill patternType="${pattern}">${colorXml('fgColor', fill.color)}${colorXml('bgColor', fill.background)}</patternFill></fill>`
}

function borderXml(border: BorderStyle | undefined): string {
  if (!border) return '<border><left/><right/><top/><bottom/><diagonal/></border>'
  const side = (tag: string, value: BorderSide | undefined) => value
    ? `<${tag} style="${value.style}">${value.color ? colorXml('color', value.color) : '<color indexed="64"/>'}</${tag}>`
    : `<${tag}/>`
  return `<border${attr('diagonalUp', border.diagonalUp ? '1' : undefined)}${attr('diagonalDown', border.diagonalDown ? '1' : undefined)}>`
    + side('left', border.left) + side('right', border.right) + side('top', border.top) + side('bottom', border.bottom) + side('diagonal', border.diagonal)
    + '</border>'
}

function alignmentXml(alignment: AlignmentStyle | undefined): string {
  if (!alignment) return ''
  const rotation = alignment.rotation === undefined ? undefined : alignment.rotation < 0 ? 90 - alignment.rotation : alignment.rotation
  const xml = attr('horizontal', alignment.horizontal)
    + attr('vertical', alignment.vertical === 'middle' ? 'center' : alignment.vertical)
    + attr('textRotation', rotation)
    + attr('wrapText', alignment.wrap ? '1' : undefined)
    + attr('indent', alignment.indent)
    + attr('shrinkToFit', alignment.shrink ? '1' : undefined)
    + attr('readingOrder', alignment.readingOrder === 'ltr' ? 1 : alignment.readingOrder === 'rtl' ? 2 : undefined)
  return xml ? `<alignment${xml}/>` : ''
}

/**
 * Collects the styles a workbook uses while its sheets are written, then writes `styles.xml`.
 * Fonts, fills, borders, number formats, and cell formats are each written once.
 */
export class StyleTable {
  private readonly fonts: string[]
  private readonly fills: string[] = [fillXml(undefined), '<fill><patternFill patternType="gray125"/></fill>']
  private readonly borders: string[] = [borderXml(undefined)]
  private readonly numFmts = new Map<string, number>()
  private readonly xfs: string[]
  private readonly xfIndex = new Map<string, number>()
  private readonly dxfs: string[] = []
  private readonly dxfIndex = new Map<string, number>()
  private readonly byStyle = new Map<string, number>()

  constructor(private readonly defaultFont: DefaultFont) {
    this.fonts = [`<font>${fontXml({ name: defaultFont.name, size: defaultFont.size, family: 2 })}</font>`]
    this.xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']
    this.xfIndex.set(this.xfs[0]!, 0)
  }

  private intern(list: string[], xml: string): number {
    const index = list.indexOf(xml)
    if (index >= 0) return index
    list.push(xml)
    return list.length - 1
  }

  numFmtId(code: string | undefined): number {
    if (!code || code === 'General') return 0
    const builtin = builtinNumberFormatId(code)
    if (builtin !== undefined) return builtin
    let id = this.numFmts.get(code)
    if (id === undefined) {
      id = FIRST_CUSTOM_NUMBER_FORMAT_ID + this.numFmts.size
      this.numFmts.set(code, id)
    }
    return id
  }

  /** The cell format index (`s`) for a model style. */
  xf(styleId: string | undefined, style: CellStyle | undefined): number {
    if (!style) return 0
    if (styleId !== undefined) {
      const known = this.byStyle.get(styleId)
      if (known !== undefined) return known
    }
    const font = style.font ? { ...style.font, name: style.font.name ?? this.defaultFont.name, size: style.font.size ?? this.defaultFont.size, family: 2 } : undefined
    const fontId = font ? this.intern(this.fonts, `<font>${fontXml(font)}</font>`) : 0
    const fillId = style.fill ? this.intern(this.fills, fillXml(style.fill)) : 0
    const borderId = style.border ? this.intern(this.borders, borderXml(style.border)) : 0
    const numFmtId = this.numFmtId(style.numFmt)
    const alignment = alignmentXml(style.alignment)
    const protection = style.protection && (style.protection.locked === false || style.protection.hidden)
      ? `<protection${attr('locked', style.protection.locked === false ? '0' : undefined)}${attr('hidden', style.protection.hidden ? '1' : undefined)}/>`
      : ''
    const xml = `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"`
      + attr('applyNumberFormat', numFmtId ? '1' : undefined)
      + attr('applyFont', fontId ? '1' : undefined)
      + attr('applyFill', fillId ? '1' : undefined)
      + attr('applyBorder', borderId ? '1' : undefined)
      + attr('applyAlignment', alignment ? '1' : undefined)
      + attr('applyProtection', protection ? '1' : undefined)
      + (alignment || protection ? `>${alignment}${protection}</xf>` : '/>')
    let index = this.xfIndex.get(xml)
    if (index === undefined) {
      index = this.xfs.length
      this.xfs.push(xml)
      this.xfIndex.set(xml, index)
    }
    if (styleId !== undefined) this.byStyle.set(styleId, index)
    return index
  }

  /** A differential format index (conditional formats, colour filters). */
  dxf(style: DifferentialStyle | undefined): number {
    const font = style?.font ? `<font>${fontXml(style.font)}</font>`.replace('<color theme="1"/>', '') : ''
    const numFmt = style?.numFmt ? `<numFmt numFmtId="${this.numFmtId(style.numFmt)}" formatCode="${escapeXmlAttribute(style.numFmt)}"/>` : ''
    const fill = style?.fill ? fillXml(style.fill, true) : ''
    const border = style?.border ? borderXml(style.border) : ''
    const xml = `<dxf>${font}${numFmt}${fill}${border}</dxf>`
    let index = this.dxfIndex.get(xml)
    if (index === undefined) {
      index = this.dxfs.length
      this.dxfs.push(xml)
      this.dxfIndex.set(xml, index)
    }
    return index
  }

  toXml(): string {
    const numFmts = this.numFmts.size
      ? `<numFmts count="${this.numFmts.size}">${[...this.numFmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${escapeXmlAttribute(code)}"/>`).join('')}</numFmts>`
      : ''
    return `${XML_DECLARATION}<styleSheet xmlns="${SPREADSHEETML_NS}">`
      + numFmts
      + `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>`
      + `<fills count="${this.fills.length}">${this.fills.join('')}</fills>`
      + `<borders count="${this.borders.length}">${this.borders.join('')}</borders>`
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>`
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + `<dxfs count="${this.dxfs.length}">${this.dxfs.join('')}</dxfs>`
      + '<tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/>'
      + '</styleSheet>'
  }
}
