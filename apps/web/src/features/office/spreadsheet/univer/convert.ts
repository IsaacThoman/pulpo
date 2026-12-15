/**
 * The workbook model's cell values and styles ↔ Univer's `ICellData` / `IStyleData`.
 *
 * Univer can show less than the model holds (pattern fills, accounting underlines, indent,
 * shrink-to-fit, protection, CSE array flags, …). Reading a cell back therefore starts from the
 * model's previous value: a part Univer still shows exactly as the model's projection of it keeps
 * the model's richer original, so editing a cell's text never strips formatting Univer can't draw.
 */
import {
  BaselineOffset,
  BooleanNumber,
  BorderStyleTypes,
  CellValueType,
  CustomRangeType,
  HorizontalAlign,
  TextDecoration,
  VerticalAlign,
  WrapStrategy,
  type IBorderData,
  type IBorderStyleData,
  type ICellData,
  type IDocumentData,
  type IStyleData,
  type ITextRun,
  type Nullable,
} from '@univerjs/core'
import {
  ERROR_CODES,
  definedNameKey,
  formatRange,
  isDynamicArrayFormula,
  parseRangeReference,
  quoteSheetName,
  sanitizeExternalUrl,
  type Sheet,
  normalizeColor,
  normalizeStyle,
  normalizeRuns,
  stableStringify,
  type AlignmentStyle,
  type BorderLineStyle,
  type BorderSide,
  type BorderStyle,
  type CellContent,
  type CellLink,
  type CellStyle,
  type FillStyle,
  type FontStyle,
  type RichTextRun,
} from '@pulpo/office/spreadsheet'

const same = (a: unknown, b: unknown) => stableStringify(a ?? null) === stableStringify(b ?? null)
const ERRORS: ReadonlySet<string> = new Set(ERROR_CODES)

// Styles -------------------------------------------------------------------------------------

const BORDER_TO_UNIVER: Record<BorderLineStyle, BorderStyleTypes> = {
  thin: BorderStyleTypes.THIN,
  hair: BorderStyleTypes.HAIR,
  dotted: BorderStyleTypes.DOTTED,
  dashed: BorderStyleTypes.DASHED,
  dashDot: BorderStyleTypes.DASH_DOT,
  dashDotDot: BorderStyleTypes.DASH_DOT_DOT,
  double: BorderStyleTypes.DOUBLE,
  medium: BorderStyleTypes.MEDIUM,
  mediumDashed: BorderStyleTypes.MEDIUM_DASHED,
  mediumDashDot: BorderStyleTypes.MEDIUM_DASH_DOT,
  mediumDashDotDot: BorderStyleTypes.MEDIUM_DASH_DOT_DOT,
  slantDashDot: BorderStyleTypes.SLANT_DASH_DOT,
  thick: BorderStyleTypes.THICK,
}
const BORDER_FROM_UNIVER = new Map<number, BorderLineStyle>(Object.entries(BORDER_TO_UNIVER).map(([name, value]) => [value, name as BorderLineStyle]))

const HORIZONTAL_TO_UNIVER: Partial<Record<NonNullable<AlignmentStyle['horizontal']>, HorizontalAlign>> = {
  left: HorizontalAlign.LEFT,
  center: HorizontalAlign.CENTER,
  right: HorizontalAlign.RIGHT,
  justify: HorizontalAlign.JUSTIFIED,
  distributed: HorizontalAlign.DISTRIBUTED,
  // Univer has no "fill" or "center across selection": the nearest it can draw.
  fill: HorizontalAlign.LEFT,
  centerContinuous: HorizontalAlign.CENTER,
}
const HORIZONTAL_FROM_UNIVER = new Map<number, NonNullable<AlignmentStyle['horizontal']>>([
  [HorizontalAlign.LEFT, 'left'],
  [HorizontalAlign.CENTER, 'center'],
  [HorizontalAlign.RIGHT, 'right'],
  [HorizontalAlign.JUSTIFIED, 'justify'],
  [HorizontalAlign.BOTH, 'justify'],
  [HorizontalAlign.DISTRIBUTED, 'distributed'],
])

/** Univer's color form (`#rrggbb` or `rgb()`), from the model's `#RRGGBB`. */
const color = (value: string | undefined) => value ? { rgb: value } : undefined

function fontToUniver(font: FontStyle | undefined, out: IStyleData): void {
  if (!font) return
  if (font.name) out.ff = font.name
  if (font.size) out.fs = font.size
  if (font.bold) out.bl = BooleanNumber.TRUE
  if (font.italic) out.it = BooleanNumber.TRUE
  if (font.underline) out.ul = { s: BooleanNumber.TRUE, ...(font.underline === 'double' || font.underline === 'doubleAccounting' ? { t: TextDecoration.DOUBLE } : {}) }
  if (font.strike) out.st = { s: BooleanNumber.TRUE }
  if (font.color) out.cl = color(font.color)
  if (font.vertAlign) out.va = font.vertAlign === 'superscript' ? BaselineOffset.SUPERSCRIPT : BaselineOffset.SUBSCRIPT
}

function fontFromUniver(u: Nullable<IStyleData>, previous: FontStyle | undefined): FontStyle | undefined {
  if (!u) return undefined
  const font: FontStyle = {}
  if (u.ff) font.name = String(u.ff)
  if (typeof u.fs === 'number' && u.fs > 0) font.size = u.fs
  if (u.bl === BooleanNumber.TRUE) font.bold = true
  if (u.it === BooleanNumber.TRUE) font.italic = true
  if (u.ul?.s === BooleanNumber.TRUE) {
    const double = u.ul.t === TextDecoration.DOUBLE
    // Accounting underlines draw as plain ones: keep them while Univer still shows that.
    const prev = previous?.underline
    font.underline = double ? (prev === 'doubleAccounting' ? prev : 'double') : (prev === 'singleAccounting' ? prev : 'single')
  }
  if (u.st?.s === BooleanNumber.TRUE) font.strike = true
  const text = normalizeColor(u.cl?.rgb)
  if (text) font.color = text
  if (u.va === BaselineOffset.SUPERSCRIPT) font.vertAlign = 'superscript'
  else if (u.va === BaselineOffset.SUBSCRIPT) font.vertAlign = 'subscript'
  return Object.keys(font).length ? font : undefined
}

/** The one color Univer paints for a fill. */
function fillColor(fill: FillStyle | undefined): string | undefined {
  if (!fill) return undefined
  if (fill.gradient) return fill.gradient.stops[0]?.color
  if (!fill.pattern || fill.pattern === 'solid') return fill.color
  // Sparse patterns look closest to their background.
  return fill.pattern.startsWith('light') || fill.pattern === 'gray125' || fill.pattern === 'gray0625' ? fill.background ?? fill.color : fill.color ?? fill.background
}

function sideToUniver(side: BorderSide | undefined): IBorderStyleData | undefined {
  return side ? { s: BORDER_TO_UNIVER[side.style], cl: { rgb: side.color ?? '#000000' } } : undefined
}

function sideFromUniver(side: Nullable<IBorderStyleData>): BorderSide | undefined {
  if (!side || !side.s) return undefined
  const style = BORDER_FROM_UNIVER.get(side.s)
  if (!style) return undefined
  const sideColor = normalizeColor(side.cl?.rgb)
  return sideColor && sideColor !== '#000000' ? { style, color: sideColor } : { style }
}

function borderToUniver(border: BorderStyle | undefined): IBorderData | undefined {
  if (!border) return undefined
  const out: IBorderData = {}
  const top = sideToUniver(border.top)
  const bottom = sideToUniver(border.bottom)
  const left = sideToUniver(border.left)
  const right = sideToUniver(border.right)
  if (top) out.t = top
  if (bottom) out.b = bottom
  if (left) out.l = left
  if (right) out.r = right
  const diagonal = sideToUniver(border.diagonal)
  if (diagonal && border.diagonalDown) out.tl_br = diagonal
  if (diagonal && border.diagonalUp) out.bl_tr = diagonal
  return Object.keys(out).length ? out : undefined
}

function borderFromUniver(bd: Nullable<IBorderData>): BorderStyle | undefined {
  if (!bd) return undefined
  const border: BorderStyle = {}
  const top = sideFromUniver(bd.t)
  const bottom = sideFromUniver(bd.b)
  const left = sideFromUniver(bd.l)
  const right = sideFromUniver(bd.r)
  if (top) border.top = top
  if (bottom) border.bottom = bottom
  if (left) border.left = left
  if (right) border.right = right
  const down = sideFromUniver(bd.tl_br)
  const up = sideFromUniver(bd.bl_tr)
  if (down || up) {
    border.diagonal = (down ?? up)!
    if (down) border.diagonalDown = true
    if (up) border.diagonalUp = true
  }
  return Object.keys(border).length ? border : undefined
}

function alignmentToUniver(alignment: AlignmentStyle | undefined, out: IStyleData): void {
  if (!alignment) return
  const horizontal = alignment.horizontal && HORIZONTAL_TO_UNIVER[alignment.horizontal]
  if (horizontal) out.ht = horizontal
  if (alignment.vertical === 'top') out.vt = VerticalAlign.TOP
  else if (alignment.vertical) out.vt = VerticalAlign.MIDDLE
  if (alignment.wrap) out.tb = WrapStrategy.WRAP
  if (alignment.rotation === 255) out.tr = { a: 0, v: BooleanNumber.TRUE }
  // Excel turns text counterclockwise for positive angles; Univer clockwise.
  else if (alignment.rotation) out.tr = { a: -alignment.rotation, v: BooleanNumber.FALSE }
}

function alignmentFromUniver(u: IStyleData): AlignmentStyle | undefined {
  const alignment: AlignmentStyle = {}
  const horizontal = u.ht === undefined || u.ht === null ? undefined : HORIZONTAL_FROM_UNIVER.get(u.ht)
  if (horizontal) alignment.horizontal = horizontal
  if (u.vt === VerticalAlign.TOP) alignment.vertical = 'top'
  else if (u.vt === VerticalAlign.MIDDLE) alignment.vertical = 'middle'
  if (u.tb === WrapStrategy.WRAP) alignment.wrap = true
  if (u.tr?.v === BooleanNumber.TRUE) alignment.rotation = 255
  else if (typeof u.tr?.a === 'number' && u.tr.a !== 0) alignment.rotation = Math.max(-90, Math.min(90, -u.tr.a))
  return Object.keys(alignment).length ? alignment : undefined
}

/** A model style as Univer draws it. */
export function styleToUniver(style: CellStyle | null | undefined): IStyleData {
  const out: IStyleData = {}
  if (!style) return out
  fontToUniver(style.font, out)
  const fill = fillColor(style.fill)
  if (fill) out.bg = { rgb: fill }
  const border = borderToUniver(style.border)
  if (border) out.bd = border
  alignmentToUniver(style.alignment, out)
  if (style.numFmt) out.n = { pattern: style.numFmt }
  return out
}

/**
 * The model style for what Univer shows, keeping each part of `previous` that Univer still
 * shows the way it would show `previous` (so unsupported details survive edits).
 */
export function styleFromUniver(u: Nullable<IStyleData>, previous?: CellStyle | null): CellStyle | null {
  if (!u) return normalizeStyle(keepInvisible(previous))
  const projected = styleToUniver(previous)
  const style: CellStyle = {}

  const font = fontFromUniver(u, previous?.font)
  const projectedFont = fontFromUniver(projected, previous?.font)
  if (previous?.font && same(font, projectedFont)) style.font = previous.font
  else if (font) style.font = font

  const fill = normalizeColor(u.bg?.rgb)
  if (previous?.fill && fill === normalizeColor(projected.bg?.rgb)) style.fill = previous.fill
  else if (fill) style.fill = { color: fill }

  const border = borderFromUniver(u.bd)
  if (previous?.border && same(border, borderFromUniver(projected.bd))) style.border = previous.border
  else if (border) style.border = border

  const alignment = alignmentFromUniver(u)
  const projectedAlignment = alignmentFromUniver(projected)
  if (previous?.alignment && same(alignment, projectedAlignment)) style.alignment = previous.alignment
  else if (alignment) {
    // Parts Univer can't show at all are kept whatever else changed.
    const { shrink, indent, readingOrder } = previous?.alignment ?? {}
    style.alignment = { ...alignment, ...(shrink ? { shrink } : {}), ...(indent ? { indent } : {}), ...(readingOrder ? { readingOrder } : {}) }
  } else if (previous?.alignment) {
    const { shrink, indent, readingOrder } = previous.alignment
    const kept = { ...(shrink ? { shrink } : {}), ...(indent ? { indent } : {}), ...(readingOrder ? { readingOrder } : {}) }
    if (Object.keys(kept).length) style.alignment = kept
  }

  const pattern = u.n?.pattern
  if (pattern && pattern.toLowerCase() !== 'general') style.numFmt = pattern
  if (previous?.protection) style.protection = previous.protection
  return normalizeStyle(style)
}

/** The parts of a style Univer can't show, which survive a style cleared in Univer. */
function keepInvisible(previous: CellStyle | null | undefined): CellStyle | null {
  return previous?.protection ? { protection: previous.protection } : null
}

// Rich text ----------------------------------------------------------------------------------

/** A Univer document body for a cell's rich text and link. */
export function richTextToUniver(text: string, runs: RichTextRun[] | null | undefined, link: CellLink | null | undefined, linkId = 'link'): IDocumentData {
  const textRuns: ITextRun[] = []
  if (runs?.length) {
    let at = 0
    for (const run of runs) {
      const ts: IStyleData = {}
      fontToUniver(run.font, ts)
      if (Object.keys(ts).length) textRuns.push({ st: at, ed: at + run.t.length, ts })
      at += run.t.length
    }
  }
  const url = link ? linkUrl(link) : null
  return {
    id: 'cell',
    documentStyle: {},
    body: {
      dataStream: `${text}\r\n`,
      textRuns,
      paragraphs: [{ startIndex: text.length, paragraphId: 'p0' }],
      customRanges: url && text.length ? [{
        startIndex: 0,
        endIndex: text.length - 1,
        rangeId: linkId,
        rangeType: CustomRangeType.HYPERLINK,
        properties: { url, ...(link?.tooltip ? { tooltip: link.tooltip } : {}) },
      }] : [],
    },
  }
}

interface RichTextRead {
  text: string
  runs: RichTextRun[] | null
  link: CellLink | null
}

/**
 * Drops run formatting that is not formatting: Univer's cell editor stamps the default font and
 * its theme's text color on typed text. Fonts equal to the workbook default lose those parts,
 * and when every run then looks the same the text is plain.
 */
function meaningfulRuns(runs: RichTextRun[] | null, defaults?: { name: string; size: number }): RichTextRun[] | null {
  if (!runs) return null
  const cleaned = runs.map((run) => {
    if (!run.font) return run
    const font = { ...run.font }
    if (defaults && font.name === defaults.name) delete font.name
    if (defaults && font.size === defaults.size) delete font.size
    return Object.keys(font).length ? { ...run, font } : { t: run.t }
  })
  const first = JSON.stringify(cleaned[0]?.font ?? null)
  return cleaned.every((run) => JSON.stringify(run.font ?? null) === first) ? null : cleaned
}

export function richTextFromUniver(p: IDocumentData, defaults?: { name: string; size: number }): RichTextRead | null {
  const body = p.body
  if (!body) return null
  const text = body.dataStream.replace(/\r\n$/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const runs: RichTextRun[] = []
  let at = 0
  const sorted = [...(body.textRuns ?? [])].sort((a, b) => a.st - b.st)
  for (const run of sorted) {
    if (run.st > at) runs.push({ t: text.slice(at, run.st) })
    const font = fontFromUniver(run.ts ?? null, undefined)
    const piece = text.slice(Math.max(run.st, at), run.ed)
    if (piece) runs.push(font ? { t: piece, font } : { t: piece })
    at = Math.max(at, run.ed)
  }
  if (at < text.length) runs.push({ t: text.slice(at) })
  const range = body.customRanges?.find((candidate) => candidate.rangeType === CustomRangeType.HYPERLINK)
  const url = typeof range?.properties?.url === 'string' ? range.properties.url : null
  const tooltip = typeof range?.properties?.tooltip === 'string' ? range.properties.tooltip : undefined
  return { text, runs: meaningfulRuns(normalizeRuns(runs), defaults), link: url ? linkFromUrl(url, tooltip) : null }
}

/** Univer navigates by persistent sheet id. The model and Excel use sheet-qualified A1 text. */
export function gridLink(sheet: Sheet, link: CellLink | null): CellLink | null {
  if (!link?.location) return link
  const target = parseRangeReference(link.location)
  if (target) {
    const destination = target.sheet ? sheet.workbook.sheetByName(target.sheet) : sheet
    if (destination) return { ...link, url: `#gid=${encodeURIComponent(destination.id)}&range=${formatRange(target.range)}` }
  }
  const name = sheet.workbook.definedNames().find((item) => item.name === link.location && (!item.scope || item.scope === sheet.id))
  if (name) return { ...link, url: `#rangeid=${encodeURIComponent(definedNameKey(name.name, name.scope))}` }
  return link
}

export function modelLink(sheet: Sheet, link: CellLink | null, names: Record<string, { name: string }>): CellLink | null {
  if (!link?.location) return link
  const query = new URLSearchParams(link.location)
  const id = query.get('gid')
  const destination = id ? sheet.workbook.sheet(id) : null
  if (destination) return { ...link, location: `${quoteSheetName(destination.name)}!${query.get('range') || 'A1'}` }
  const name = query.get('rangeid')
  return name && names[name] ? { ...link, location: names[name].name } : link
}

export function linkUrl(link: CellLink): string | null {
  if (link.url) {
    if (link.url.startsWith('#')) return link.url
    return sanitizeExternalUrl(link.url)
  }
  if (link.location) return `#${INTERNAL_PREFIX}${encodeURIComponent(link.location)}`
  return null
}

const INTERNAL_PREFIX = 'location='

export function linkFromUrl(url: string, tooltip?: string): CellLink | null {
  const base: CellLink = tooltip ? { tooltip } : {}
  if (url.startsWith(`#${INTERNAL_PREFIX}`)) return { ...base, location: new URLSearchParams(url.slice(1)).get('location') ?? '' }
  if (url.startsWith('#')) return { ...base, location: url.slice(1) }
  const safe = sanitizeExternalUrl(url)
  if (!safe) return null
  return { ...base, url: safe }
}

// Values -------------------------------------------------------------------------------------

/** Text Univer would otherwise read as a number, so it's marked as forced text. */
const NUMERIC_TEXT = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i

/**
 * The value part of a Univer cell (`v`, `t`, `f`, `p`) for a model cell and its link, with
 * explicit nulls so a merge into an existing Univer cell clears what is gone.
 */
export function contentToUniver(content: CellContent | null | undefined, link: CellLink | null | undefined): Pick<ICellData, 'v' | 't' | 'f' | 'si' | 'p'> {
  const out: Pick<ICellData, 'v' | 't' | 'f' | 'si' | 'p'> = { v: null, f: null, si: null, p: null }
  if (!content) {
    if (link) out.p = richTextToUniver('', null, link)
    return out
  }
  if (content.f !== undefined) {
    out.f = `=${content.f}`
    return out
  }
  const value = content.v
  if ((content.r?.length || link) && typeof value === 'string') {
    out.p = richTextToUniver(value, content.r, link)
    out.v = value
    out.t = CellValueType.STRING
    return out
  }
  if (typeof value === 'number') {
    out.v = value
    out.t = CellValueType.NUMBER
  } else if (typeof value === 'boolean') {
    out.v = value ? 1 : 0
    out.t = CellValueType.BOOLEAN
  } else if (typeof value === 'string') {
    out.v = value
    out.t = content.t !== 'e' && NUMERIC_TEXT.test(value) ? CellValueType.FORCE_STRING : CellValueType.STRING
  }
  if (link && value !== undefined) out.p = richTextToUniver(String(value), null, link)
  return out
}

export interface CellRead {
  content: CellContent | null
  link: CellLink | null
}

/**
 * The model content and link of a Univer cell. `formula` is the cell's resolved formula (shared
 * formulas only carry an id); `previous` is the model's content, whose flags Univer can't hold
 * (CSE arrays, error literals) are kept while the cell still says the same.
 */
export function contentFromUniver(cell: Nullable<ICellData>, formula: Nullable<string>, previous: CellContent | null | undefined, defaults?: { name: string; size: number }): CellRead {
  if (formula) {
    const f = formula.replace(/^=+/, '')
    const content: CellContent = { f }
    if (previous?.f === f) {
      if (previous.a) content.a = previous.a
      if (previous.d) content.d = previous.d
    } else if (isDynamicArrayFormula(f)) {
      content.d = true
    }
    return { content, link: null }
  }
  if (!cell) return { content: null, link: null }
  if (cell.p?.body) {
    const read = richTextFromUniver(cell.p, defaults)
    if (read) {
      const content: CellContent | null = read.text ? (read.runs ? { v: read.text, r: read.runs } : scalarFromText(read.text, cell, previous)) : null
      return { content, link: read.link }
    }
  }
  const v = cell.v
  if (v === undefined || v === null || v === '') return { content: null, link: null }
  if (cell.t === CellValueType.BOOLEAN) return { content: { v: v === 1 || v === true || String(v).toUpperCase() === 'TRUE' }, link: null }
  if (typeof v === 'number') return { content: { v: Object.is(v, -0) ? 0 : v }, link: null }
  if (typeof v === 'boolean') return { content: { v }, link: null }
  if (cell.t === CellValueType.NUMBER && v.trim() !== '' && Number.isFinite(Number(v))) return { content: { v: Number(v) }, link: null }
  return { content: scalarFromText(String(v), cell, previous), link: null }
}

function scalarFromText(text: string, cell: ICellData, previous: CellContent | null | undefined): CellContent {
  if (cell.t === CellValueType.NUMBER && text.trim() !== '' && Number.isFinite(Number(text))) return { v: Number(text) }
  if (cell.t === CellValueType.BOOLEAN) return { v: text.toUpperCase() === 'TRUE' || text === '1' }
  // Error literals are text to Univer; they stay errors while the text is unchanged (or typed as one).
  if (ERRORS.has(text.toUpperCase()) && (previous?.t === 'e' || cell.t !== CellValueType.FORCE_STRING)) return { v: text.toUpperCase(), t: 'e' }
  return { v: text }
}
