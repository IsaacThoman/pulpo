/**
 * Colours in SpreadsheetML and DrawingML: ARGB values, theme colours with tints, the legacy
 * indexed palette, and DrawingML colour transforms. The model stores plain `#RRGGBB`, so theme
 * colours are resolved when a file is read (as Excel shows them with the file's theme).
 */
import { child, numAttr, type XNode } from './xml.js'

/** Theme colours in the order of `a:clrScheme`: dk1, lt1, dk2, lt2, accent1–6, hlink, folHlink. */
export type ThemeColors = readonly string[]

/** The Office 2013–2022 theme, used when a file has none (and written into new files). */
export const OFFICE_THEME_COLORS: ThemeColors = Object.freeze([
  '#000000', '#FFFFFF', '#44546A', '#E7E6E6', '#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#0563C1', '#954F72',
])

const SCHEME_ORDER = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'] as const

export interface Theme {
  colors: ThemeColors
  /** Major (headings) and minor (body) Latin fonts. */
  majorFont?: string
  minorFont?: string
}

/** Reads `xl/theme/theme1.xml`'s colour scheme and fonts. */
export function readTheme(root: XNode | null): Theme {
  const elements = child(root, 'a:themeElements')
  const scheme = child(elements, 'a:clrScheme')
  const colors = SCHEME_ORDER.map((name, index) => {
    const entry = child(scheme, `a:${name}`)
    const srgb = child(entry, 'a:srgbClr')?.attrs.val
    const sys = child(entry, 'a:sysClr')?.attrs.lastClr
    const value = srgb ?? sys
    return value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toUpperCase()}` : OFFICE_THEME_COLORS[index]!
  })
  const fonts = child(elements, 'a:fontScheme')
  return {
    colors,
    majorFont: child(child(fonts, 'a:majorFont'), 'a:latin')?.attrs.typeface || undefined,
    minorFont: child(child(fonts, 'a:minorFont'), 'a:latin')?.attrs.typeface || undefined,
  }
}

/** Excel's default indexed palette (BIFF8): 0–63, then 64 system foreground, 65 system background. */
export const DEFAULT_INDEXED_COLORS: readonly string[] = Object.freeze([
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF',
  '800000', '008000', '000080', '808000', '800080', '008080', 'C0C0C0', '808080',
  '9999FF', '993366', 'FFFFCC', 'CCFFFF', '660066', 'FF8080', '0066CC', 'CCCCFF',
  '000080', 'FF00FF', 'FFFF00', '00FFFF', '800080', '800000', '008080', '0000FF',
  '00CCFF', 'CCFFFF', 'CCFFCC', 'FFFF99', '99CCFF', 'FF99CC', 'CC99FF', 'FFCC99',
  '3366FF', '33CCCC', '99CC00', 'FFCC00', 'FF9900', 'FF6600', '666699', '969696',
  '003366', '339966', '003300', '333300', '993300', '993366', '333399', '333333',
  '000000', 'FFFFFF',
].map((hex) => `#${hex}`))

export interface ColorContext {
  theme: Theme
  indexed: readonly string[]
}

export const DEFAULT_COLOR_CONTEXT: ColorContext = Object.freeze({ theme: { colors: OFFICE_THEME_COLORS }, indexed: DEFAULT_INDEXED_COLORS })

/** Excel's theme index order differs from the scheme's: 0 and 1, 2 and 3 are swapped (lt1, dk1, lt2, dk2, …). */
function themeColor(theme: Theme, index: number): string | undefined {
  const mapped = index === 0 ? 1 : index === 1 ? 0 : index === 2 ? 3 : index === 3 ? 2 : index
  return theme.colors[mapped]
}

/**
 * A SpreadsheetML colour element (`<color rgb|theme|indexed|auto tint>`) as `#RRGGBB`; undefined
 * for `auto`, a missing element, or an unknown index (the default colour applies).
 */
export function spreadsheetColor(node: XNode | null | undefined, context: ColorContext): string | undefined {
  if (!node) return undefined
  const { rgb, theme, indexed } = node.attrs
  let color: string | undefined
  if (rgb && /^[0-9a-f]{6,8}$/i.test(rgb)) color = `#${rgb.slice(-6).toUpperCase()}`
  else if (theme !== undefined) color = themeColor(context.theme, Number(theme))
  else if (indexed !== undefined) {
    const index = Number(indexed)
    // 64 and 65 are the system foreground and background: the defaults.
    if (index >= 64) return undefined
    color = context.indexed[index]
  }
  if (!color) return undefined
  const tint = numAttr(node, 'tint')
  return tint ? applyTint(color, tint) : color
}

// HLS with Excel's integer scale (HLSMAX 255), which is how Excel itself applies tints.
const HLSMAX = 255

function rgbToHls(hex: string): [number, number, number] {
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, l, 0]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h: number
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return [h / 6, l, s]
}

function hlsToRgb(h: number, l: number, s: number): string {
  const channel = (t: number, p: number, q: number) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  let r = l
  let g = l
  let b = l
  if (s !== 0) {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s
    const p = 2 * l - q
    r = channel(h + 1 / 3, p, q)
    g = channel(h, p, q)
    b = channel(h - 1 / 3, p, q)
  }
  const hex = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')
  return `#${hex(r)}${hex(g)}${hex(b)}`.toUpperCase()
}

/** Excel's tint: negative darkens, positive lightens, by the luminance in HLS. */
export function applyTint(hex: string, tint: number): string {
  const [h, l, s] = rgbToHls(hex)
  let lum = Math.round(l * HLSMAX)
  lum = tint < 0 ? Math.round(lum * (1 + tint)) : Math.round(lum * (1 - tint) + (HLSMAX - HLSMAX * (1 - tint)))
  return hlsToRgb(h, Math.max(0, Math.min(HLSMAX, lum)) / HLSMAX, s)
}

const DRAWING_SCHEME: Record<string, number> = {
  dk1: 0, lt1: 1, dk2: 2, lt2: 3, tx1: 0, bg1: 1, tx2: 2, bg2: 3,
  accent1: 4, accent2: 5, accent3: 6, accent4: 7, accent5: 8, accent6: 9, hlink: 10, folHlink: 11,
}

const PRESET_COLORS: Record<string, string> = {
  black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#008000', blue: '#0000FF', yellow: '#FFFF00',
  gray: '#808080', grey: '#808080', orange: '#FFA500', purple: '#800080', darkBlue: '#00008B', darkRed: '#8B0000',
}

/**
 * A DrawingML colour choice (`a:srgbClr`, `a:schemeClr`, `a:sysClr`, `a:prstClr`) inside `node`
 * as `#RRGGBB`, with its luminance and tint/shade transforms applied; undefined if none.
 */
export function drawingColor(node: XNode | null | undefined, theme: Theme): string | undefined {
  if (!node) return undefined
  for (const item of node.children) {
    let base: string | undefined
    if (item.name === 'a:srgbClr' && /^[0-9a-f]{6}$/i.test(item.attrs.val ?? '')) base = `#${item.attrs.val!.toUpperCase()}`
    else if (item.name === 'a:schemeClr') {
      const index = DRAWING_SCHEME[item.attrs.val ?? '']
      base = index === undefined ? undefined : theme.colors[index]
    } else if (item.name === 'a:sysClr' && /^[0-9a-f]{6}$/i.test(item.attrs.lastClr ?? '')) base = `#${item.attrs.lastClr!.toUpperCase()}`
    else if (item.name === 'a:prstClr') base = PRESET_COLORS[item.attrs.val ?? '']
    else continue
    return base ? applyDrawingTransforms(base, item) : undefined
  }
  return undefined
}

function applyDrawingTransforms(hex: string, node: XNode): string {
  let [h, l, s] = rgbToHls(hex)
  let changed = false
  for (const transform of node.children) {
    const value = numAttr(transform)
    if (value === undefined) continue
    const amount = value / 100_000
    switch (transform.name) {
      case 'a:lumMod': l *= amount; changed = true; break
      case 'a:lumOff': l += amount; changed = true; break
      case 'a:tint': l = l + (1 - l) * (1 - amount); changed = true; break
      case 'a:shade': l *= amount; changed = true; break
      case 'a:satMod': s *= amount; changed = true; break
      default: break
    }
  }
  return changed ? hlsToRgb(h, Math.max(0, Math.min(1, l)), Math.max(0, Math.min(1, s))) : hex
}

/** Extracts a validated uppercase `RRGGBB` hex string from `#RRGGBB` or `RRGGBB`; null otherwise. */
export function safeHexColor(color: string | undefined | null): string | null {
  if (typeof color !== 'string') return null
  const clean = color.startsWith('#') ? color.slice(1) : color
  return /^[0-9a-f]{6}$/i.test(clean) ? clean.toUpperCase() : null
}

/** `#RRGGBB` → `FFRRGGBB` (Excel's ARGB); falls back to `FF000000` for invalid values. */
export function argb(color: string): string {
  return `FF${safeHexColor(color) ?? '000000'}`
}
