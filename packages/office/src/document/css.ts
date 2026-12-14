/**
 * Safe conversions between document values and CSS. Everything a document stores is rendered
 * into `style` attributes, and documents come from imports, pastes, and collaborators, so values
 * are validated into a canonical form (colours as `#rrggbb`, lengths as points, one font name)
 * rather than copied into CSS as they are.
 */

const POINTS_PER_UNIT: Readonly<Record<string, number>> = Object.freeze({
  pt: 1,
  px: 0.75,
  in: 72,
  cm: 72 / 2.54,
  mm: 72 / 25.4,
  pc: 12,
  q: 72 / 101.6,
})

/** Rounds to 1/100 pt, so values converted from pixels or twips stay stable across round trips. */
export const roundPoints = (points: number): number => Math.round(points * 100) / 100

/** A CSS length in points (`12px` → 9), or null for anything else (`auto`, `%`, `em`, junk). */
export function cssLengthToPoints(value: string | null | undefined): number | null {
  if (!value) return null
  const match = /^\s*(-?(?:\d+\.?\d*|\.\d+))\s*([a-z]*)\s*$/i.exec(value)
  if (!match) return null
  const number = Number(match[1])
  const unit = match[2]!.toLowerCase()
  if (!Number.isFinite(number)) return null
  if (!unit) return number === 0 ? 0 : null
  const factor = POINTS_PER_UNIT[unit]
  return factor === undefined ? null : roundPoints(number * factor)
}

/** A finite number, or null. Accepts numeric strings (attribute values read from HTML). */
export function finiteNumber(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

const NAMED_COLORS: Readonly<Record<string, string>> = Object.freeze({
  black: '#000000', white: '#ffffff', red: '#ff0000', lime: '#00ff00', green: '#008000', blue: '#0000ff',
  yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff',
  silver: '#c0c0c0', gray: '#808080', grey: '#808080', maroon: '#800000', olive: '#808000',
  purple: '#800080', teal: '#008080', navy: '#000080', orange: '#ffa500',
  // Word's highlight colours that are not CSS basic names.
  darkblue: '#00008b', darkcyan: '#008b8b', darkgreen: '#006400', darkmagenta: '#8b008b',
  darkred: '#8b0000', darkyellow: '#808000', darkgray: '#a9a9a9', darkgrey: '#a9a9a9',
  lightgray: '#d3d3d3', lightgrey: '#d3d3d3',
})

const hex2 = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0')

function channel(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed.endsWith('%')) {
    const percent = Number(trimmed.slice(0, -1))
    return Number.isFinite(percent) ? percent * 2.55 : null
  }
  const number = Number(trimmed)
  return trimmed && Number.isFinite(number) ? number : null
}

function alpha(value: string | undefined): number {
  if (value === undefined) return 1
  const trimmed = value.trim()
  const number = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed)
  return Number.isFinite(number) ? number : 1
}

/**
 * A colour as lowercase `#rrggbb`, or null for anything else: fully transparent colours,
 * `transparent`, `auto`, `inherit`, `currentColor`, and anything that is not a colour at all.
 * Accepts hex (3, 4, 6 or 8 digits; alpha 0 means none), `rgb()`/`rgba()`, and basic names.
 */
export function normalizeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().toLowerCase()
  if (!text) return null
  const named = NAMED_COLORS[text]
  if (named) return named
  let match = /^#?([0-9a-f]{3,8})$/.exec(text)
  if (match) {
    let digits = match[1]!
    if (digits.length === 3 || digits.length === 4) digits = [...digits].map((digit) => digit + digit).join('')
    if (digits.length === 8) return digits.slice(6) === '00' ? null : `#${digits.slice(0, 6)}`
    return digits.length === 6 ? `#${digits}` : null
  }
  match = /^rgba?\(([^)]*)\)$/.exec(text)
  if (match) {
    const [colours, slashAlpha] = match[1]!.split('/')
    const parts = colours!.includes(',') ? colours!.split(',') : colours!.trim().split(/\s+/)
    if (parts.length < 3 || parts.length > 4) return null
    const [r, g, b] = parts.slice(0, 3).map(channel)
    if (r == null || g == null || b == null) return null
    if (alpha(slashAlpha ?? parts[3]) <= 0) return null
    return `#${hex2(r)}${hex2(g)}${hex2(b)}`
  }
  return null
}

/**
 * One font family name without quotes or CSS punctuation (`"Times New Roman", serif` →
 * `Times New Roman`), or null. Generic families (`serif`, `sans-serif`, …) are kept as they are.
 */
export function normalizeFontFamily(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const first = value.split(/[,;]/)[0] ?? ''
  const name = first.replace(/["'`\\;{}()<>]/g, '').replace(/\s+/g, ' ').trim()
  return name && name.length <= 100 ? name : null
}

/**
 * Metric-compatible open fonts for common Office fonts, so layout (and page breaks) stay close
 * on machines without them; the same fonts are installed in the conversion service.
 */
const METRIC_FALLBACKS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'arial': ['Liberation Sans', 'Arimo', 'Helvetica', 'sans-serif'],
  'helvetica': ['Arial', 'Liberation Sans', 'Arimo', 'sans-serif'],
  'calibri': ['Carlito', 'sans-serif'],
  'calibri light': ['Carlito', 'sans-serif'],
  'cambria': ['Caladea', 'serif'],
  'times new roman': ['Liberation Serif', 'Tinos', 'Times', 'serif'],
  'times': ['Times New Roman', 'Liberation Serif', 'Tinos', 'serif'],
  'courier new': ['Liberation Mono', 'Cousine', 'Courier', 'monospace'],
  'georgia': ['Gelasio', 'serif'],
  'aptos': ['Carlito', 'sans-serif'],
  'roboto': ['sans-serif'],
  'consolas': ['Menlo', 'Liberation Mono', 'monospace'],
})

const GENERIC_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui'])

const quoteFamily = (name: string) => GENERIC_FAMILIES.has(name.toLowerCase()) ? name : `"${name}"`

/** The CSS `font-family` value for a stored font name, with metric-compatible fallbacks. */
export function fontFamilyCss(value: unknown): string | null {
  const name = normalizeFontFamily(value)
  if (!name) return null
  const fallbacks = METRIC_FALLBACKS[name.toLowerCase()] ?? []
  return [name, ...fallbacks].map(quoteFamily).join(', ')
}

/** Reads a `data-*` attribute as JSON, or null when it is missing or malformed. */
export function readJsonAttribute(element: HTMLElement, name: string): unknown {
  const raw = element.getAttribute(name)
  if (raw == null) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

/** A plain JSON object (not an array or null). */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
