/**
 * Colours for document content (text, highlights, fills, shapes). These are the document's own
 * colours, not the app's theme, so they are plain hex values that export to Office files as-is.
 */

/** The ten columns of the palette, darkest grey to white then hues, as Google Docs and Word lay them out. */
export const GREY_ROW = ['#000000', '#434343', '#666666', '#999999', '#B7B7B7', '#CCCCCC', '#D9D9D9', '#EFEFEF', '#F3F3F3', '#FFFFFF'] as const

/** The vivid hues: red berry, red, orange, yellow, green, cyan, cornflower blue, blue, purple, magenta. */
export const HUE_ROW = ['#980000', '#FF0000', '#FF9900', '#FFFF00', '#00FF00', '#00FFFF', '#4A86E8', '#0000FF', '#9900FF', '#FF00FF'] as const

/**
 * Standard document colours (the Office theme's accents and text colours), offered as the row a
 * document's theme would fill: dark and light text, then six accents.
 */
export const THEME_ROW = ['#000000', '#FFFFFF', '#0E2841', '#E8E8E8', '#156082', '#E97132', '#196B24', '#0F9ED5', '#A02B93', '#4EA72E'] as const

/** Lighter tints (towards white) and darker shades (towards black) of a row, Office's 80/60/40 % and 25/50 %. */
const TINTS = [0.8, 0.6, 0.4] as const
const SHADES = [0.25, 0.5] as const

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
}

function toHex([red, green, blue]: [number, number, number]): string {
  return `#${[red, green, blue].map((part) => Math.round(Math.min(255, Math.max(0, part))).toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

/** Mixes `hex` with white by `amount` (0 keeps it, 1 is white). */
export function tint(hex: string, amount: number): string {
  return toHex(channels(hex).map((part) => part + (255 - part) * amount) as [number, number, number])
}

/** Mixes `hex` with black by `amount` (0 keeps it, 1 is black). */
export function shade(hex: string, amount: number): string {
  return toHex(channels(hex).map((part) => part * (1 - amount)) as [number, number, number])
}

/** The theme grid: the theme row, three rows of tints, two of shades. */
export function themeGrid(row: readonly string[] = THEME_ROW): string[][] {
  return [
    [...row],
    ...TINTS.map((amount) => row.map((hex) => tint(hex, amount))),
    ...SHADES.map((amount) => row.map((hex) => shade(hex, amount))),
  ]
}

/** `#RGB` or `#RRGGBB` (with or without the #), as uppercase `#RRGGBB`; null when it is neither. */
export function normalizeHexColor(value: string): string | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())
  if (!match) return null
  const digits = match[1]!.length === 3 ? [...match[1]!].map((digit) => digit + digit).join('') : match[1]!
  return `#${digits.toUpperCase()}`
}

/** Whether black or white text reads better on `hex` (WCAG relative luminance). */
export function contrastingText(hex: string): '#000000' | '#FFFFFF' {
  const [red, green, blue] = channels(hex).map((part) => {
    const value = part / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue
  return luminance > 0.179 ? '#000000' : '#FFFFFF'
}

const RECENT_KEY = 'pulpo-office-recent-colors'
const RECENT_LIMIT = 10

/** Custom colours picked recently, newest first, shared by every colour picker. */
export function recentColors(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.flatMap((value) => typeof value === 'string' && normalizeHexColor(value) ? [normalizeHexColor(value)!] : []).slice(0, RECENT_LIMIT) : []
  } catch {
    return []
  }
}

export function rememberColor(hex: string): string[] {
  const color = normalizeHexColor(hex)
  if (!color) return recentColors()
  const next = [color, ...recentColors().filter((value) => value !== color)].slice(0, RECENT_LIMIT)
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Storage full or blocked: the colour still applies, it just isn't remembered.
  }
  return next
}
