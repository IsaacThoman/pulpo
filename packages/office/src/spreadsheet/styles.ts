/**
 * Cell styles: normalisation and content-addressed ids. Two replicas that apply the same style
 * produce the same id without coordinating, so the shared style table never holds duplicates
 * and concurrent formatting converges.
 */
import { sha256Hex, stableStringify } from './hash.js'
import type {
  AlignmentStyle,
  BorderSide,
  BorderStyle,
  CellStyle,
  FillStyle,
  FontStyle,
  ProtectionStyle,
  RichTextRun,
} from './types.js'

const HEX6 = /^#?([0-9a-f]{6})$/i
const HEX3 = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/i
const HEX8 = /^#?([0-9a-f]{8})$/i
const RGB = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*[\d.]+\s*)?\)$/i

/**
 * `#RRGGBB` (uppercase) from `#RGB`, `#RRGGBB`, Excel's `AARRGGBB`, or `rgb(r, g, b)`; null for
 * anything else. Alpha is dropped: Excel ignores it for cell colours.
 */
export function normalizeColor(color: unknown): string | null {
  if (typeof color !== 'string') return null
  const text = color.trim()
  let match = HEX6.exec(text)
  if (match) return `#${match[1]!.toUpperCase()}`
  match = HEX8.exec(text)
  if (match) return `#${match[1]!.slice(2).toUpperCase()}`
  match = HEX3.exec(text)
  if (match) return `#${match.slice(1, 4).map((digit) => digit + digit).join('').toUpperCase()}`
  match = RGB.exec(text)
  if (match) {
    const parts = match.slice(1, 4).map(Number)
    if (parts.every((part) => part <= 255)) return `#${parts.map((part) => part.toString(16).padStart(2, '0')).join('').toUpperCase()}`
  }
  return null
}

const UNDERLINES = new Set(['single', 'double', 'singleAccounting', 'doubleAccounting'])
const PATTERNS = new Set([
  'solid', 'darkGray', 'mediumGray', 'lightGray', 'gray125', 'gray0625', 'darkHorizontal', 'darkVertical', 'darkDown',
  'darkUp', 'darkGrid', 'darkTrellis', 'lightHorizontal', 'lightVertical', 'lightDown', 'lightUp', 'lightGrid', 'lightTrellis',
])
const BORDER_STYLES = new Set([
  'thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair', 'mediumDashed', 'dashDot', 'mediumDashDot',
  'dashDotDot', 'mediumDashDotDot', 'slantDashDot',
])
const HORIZONTAL = new Set(['left', 'center', 'right', 'fill', 'justify', 'centerContinuous', 'distributed'])
const VERTICAL = new Set(['top', 'middle', 'justify', 'distributed'])

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const compact = <T extends object>(value: T): T | undefined => Object.keys(value).length ? value : undefined

export function normalizeFont(input: unknown): FontStyle | undefined {
  if (!isRecord(input)) return undefined
  const font: FontStyle = {}
  if (typeof input.name === 'string' && input.name.trim()) font.name = input.name.trim()
  if (finite(input.size) && input.size > 0 && input.size <= 409) font.size = Math.round(input.size * 100) / 100
  if (input.bold === true) font.bold = true
  if (input.italic === true) font.italic = true
  if (input.underline === true) font.underline = 'single'
  else if (typeof input.underline === 'string' && UNDERLINES.has(input.underline)) font.underline = input.underline as FontStyle['underline']
  if (input.strike === true) font.strike = true
  const color = normalizeColor(input.color)
  if (color) font.color = color
  if (input.vertAlign === 'superscript' || input.vertAlign === 'subscript') font.vertAlign = input.vertAlign
  return compact(font)
}

function normalizeFill(input: unknown): FillStyle | undefined {
  if (!isRecord(input)) return undefined
  const fill: FillStyle = {}
  if (isRecord(input.gradient) && Array.isArray(input.gradient.stops)) {
    const stops = input.gradient.stops.flatMap((stop) => {
      const color = isRecord(stop) ? normalizeColor(stop.color) : null
      return color && isRecord(stop) && finite(stop.position) ? [{ position: Math.min(1, Math.max(0, stop.position)), color }] : []
    })
    if (stops.length >= 2) {
      fill.gradient = { type: input.gradient.type === 'path' ? 'path' : 'linear', stops }
      if (finite(input.gradient.degree) && input.gradient.degree !== 0) fill.gradient.degree = input.gradient.degree
      return fill
    }
  }
  const pattern = typeof input.pattern === 'string' && PATTERNS.has(input.pattern) ? input.pattern as FillStyle['pattern'] : 'solid'
  const color = normalizeColor(input.color)
  const background = normalizeColor(input.background)
  if (pattern === 'solid') {
    if (!color) return undefined
    fill.color = color
    return fill
  }
  fill.pattern = pattern
  if (color) fill.color = color
  if (background) fill.background = background
  return fill
}

function normalizeBorderSide(input: unknown): BorderSide | undefined {
  if (!isRecord(input) || typeof input.style !== 'string' || !BORDER_STYLES.has(input.style)) return undefined
  const side: BorderSide = { style: input.style as BorderSide['style'] }
  const color = normalizeColor(input.color)
  if (color && color !== '#000000') side.color = color
  return side
}

function normalizeBorder(input: unknown): BorderStyle | undefined {
  if (!isRecord(input)) return undefined
  const border: BorderStyle = {}
  for (const edge of ['top', 'right', 'bottom', 'left', 'diagonal'] as const) {
    const side = normalizeBorderSide(input[edge])
    if (side) border[edge] = side
  }
  if (border.diagonal) {
    if (input.diagonalUp === true) border.diagonalUp = true
    if (input.diagonalDown === true) border.diagonalDown = true
    if (!border.diagonalUp && !border.diagonalDown) delete border.diagonal
  }
  return compact(border)
}

function normalizeAlignment(input: unknown): AlignmentStyle | undefined {
  if (!isRecord(input)) return undefined
  const alignment: AlignmentStyle = {}
  if (typeof input.horizontal === 'string' && HORIZONTAL.has(input.horizontal)) alignment.horizontal = input.horizontal as AlignmentStyle['horizontal']
  if (typeof input.vertical === 'string' && VERTICAL.has(input.vertical)) alignment.vertical = input.vertical as AlignmentStyle['vertical']
  if (input.wrap === true) alignment.wrap = true
  if (input.shrink === true) alignment.shrink = true
  if (finite(input.rotation)) {
    const rotation = Math.round(input.rotation)
    if (rotation === 255 || (rotation >= -90 && rotation <= 90 && rotation !== 0)) alignment.rotation = rotation
  }
  if (finite(input.indent) && input.indent > 0) alignment.indent = Math.min(250, Math.round(input.indent))
  if (input.readingOrder === 'ltr' || input.readingOrder === 'rtl') alignment.readingOrder = input.readingOrder
  return compact(alignment)
}

function normalizeProtection(input: unknown): ProtectionStyle | undefined {
  if (!isRecord(input)) return undefined
  const protection: ProtectionStyle = {}
  if (input.locked === false) protection.locked = false
  if (input.hidden === true) protection.hidden = true
  return compact(protection)
}

/**
 * A style with defaults, unknown fields, and empty parts removed, colours normalised, and values
 * clamped; null when nothing is left (the cell then has no style entry).
 */
export function normalizeStyle(input: unknown): CellStyle | null {
  if (!isRecord(input)) return null
  const style: CellStyle = {}
  const font = normalizeFont(input.font)
  if (font) style.font = font
  const fill = normalizeFill(input.fill)
  if (fill) style.fill = fill
  const border = normalizeBorder(input.border)
  if (border) style.border = border
  const alignment = normalizeAlignment(input.alignment)
  if (alignment) style.alignment = alignment
  if (typeof input.numFmt === 'string' && input.numFmt && input.numFmt.toLowerCase() !== 'general') style.numFmt = input.numFmt
  const protection = normalizeProtection(input.protection)
  if (protection) style.protection = protection
  return Object.keys(style).length ? style : null
}

/** The content-addressed id of a normalised style. */
export function styleIdOf(style: CellStyle): string {
  return `s${sha256Hex(stableStringify(style)).slice(0, 16)}`
}

/**
 * A style patch: each part present replaces or merges into the base's. `null` for a whole part
 * (or a field inside font, alignment, fill, protection, or a border edge) clears it.
 */
export type StylePatch = {
  [Part in keyof CellStyle]?: CellStyle[Part] extends object | undefined
    ? { [Field in keyof NonNullable<CellStyle[Part]>]?: NonNullable<CellStyle[Part]>[Field] | null } | null
    : CellStyle[Part] | null
}

function mergePart(base: unknown, patch: unknown): unknown {
  if (patch === null) return undefined
  if (!isRecord(patch) || !isRecord(base)) return patch
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (value === null) delete out[key]
    else out[key] = value
  }
  return out
}

/** Applies a patch to a style and normalises the result. */
export function applyStylePatch(base: CellStyle | null | undefined, patch: StylePatch): CellStyle | null {
  const out: Record<string, unknown> = { ...(base ?? {}) }
  for (const [part, value] of Object.entries(patch)) {
    if (value === undefined) continue
    out[part] = mergePart(out[part], value)
  }
  return normalizeStyle(out)
}

/** Rich text runs with empty runs dropped, neighbours with equal fonts joined, and fonts normalised. */
export function normalizeRuns(input: unknown): RichTextRun[] | null {
  if (!Array.isArray(input)) return null
  const runs: RichTextRun[] = []
  for (const run of input) {
    if (!isRecord(run) || typeof run.t !== 'string' || !run.t) continue
    const font = normalizeFont(run.font)
    const last = runs.at(-1)
    if (last && stableStringify(last.font ?? null) === stableStringify(font ?? null)) last.t += run.t
    else runs.push(font ? { t: run.t, font } : { t: run.t })
  }
  return runs.length > 1 || (runs.length === 1 && runs[0]!.font) ? runs : null
}
