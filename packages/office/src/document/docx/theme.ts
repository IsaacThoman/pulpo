/**
 * The document theme (`word/theme/theme1.xml`): the major/minor fonts runs refer to with
 * `w:asciiTheme`, and the colour scheme `w:themeColor` refers to.
 */
import { attr, child, kids, path, type El } from './xml.js'

export interface DocxTheme {
  majorFont: string
  minorFont: string
  /** Scheme colours by name (`dk1`, `accent1`, …) as `#rrggbb`. */
  colors: Map<string, string>
}

/** Word 2013+'s defaults when a document has no theme (python-docx's template has Calibri). */
export const DEFAULT_THEME: Readonly<DocxTheme> = Object.freeze({
  majorFont: 'Calibri Light',
  minorFont: 'Calibri',
  colors: new Map([
    ['dk1', '#000000'], ['lt1', '#ffffff'], ['dk2', '#44546a'], ['lt2', '#e7e6e6'],
    ['accent1', '#4472c4'], ['accent2', '#ed7d31'], ['accent3', '#a5a5a5'], ['accent4', '#ffc000'],
    ['accent5', '#5b9bd5'], ['accent6', '#70ad47'], ['hlink', '#0563c1'], ['folHlink', '#954f72'],
  ]),
})

function schemeColor(element: El): string | null {
  const srgb = child(element, 'a:srgbClr')
  if (srgb) return hexColor(attr(srgb, 'val'))
  const system = child(element, 'a:sysClr')
  if (system) return hexColor(attr(system, 'lastClr')) ?? (attr(system, 'val') === 'window' ? '#ffffff' : '#000000')
  return null
}

export function hexColor(value: string | null | undefined): string | null {
  if (!value || !/^[0-9a-f]{6}$/i.test(value)) return null
  return `#${value.toLowerCase()}`
}

export function readTheme(root: El | null): DocxTheme {
  if (!root) return { ...DEFAULT_THEME, colors: new Map(DEFAULT_THEME.colors) }
  const elements = path(root, 'a:themeElements')
  const fonts = child(elements, 'a:fontScheme')
  const latin = (name: string) => attr(path(fonts, name, 'a:latin'), 'typeface')
  const colors = new Map(DEFAULT_THEME.colors)
  for (const element of kids(child(elements, 'a:clrScheme'))) {
    const color = schemeColor(element)
    if (color) colors.set(element.localName ?? '', color)
  }
  return {
    majorFont: latin('a:majorFont') || DEFAULT_THEME.majorFont,
    minorFont: latin('a:minorFont') || DEFAULT_THEME.minorFont,
    colors,
  }
}

/** `w:themeColor` values → scheme colour names. */
const THEME_COLOR_NAMES: Readonly<Record<string, string>> = Object.freeze({
  dark1: 'dk1', light1: 'lt1', dark2: 'dk2', light2: 'lt2', text1: 'dk1', background1: 'lt1', text2: 'dk2', background2: 'lt2',
  accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6',
  hyperlink: 'hlink', followedHyperlink: 'folHlink',
})

/**
 * A theme colour with Word's tint (towards white) or shade (towards black), each a hex byte
 * (`BF` = 75%), as `#rrggbb`; null when the name is unknown.
 */
export function themeColor(theme: DocxTheme, name: string | null, tint: string | null, shade: string | null): string | null {
  if (!name) return null
  const base = theme.colors.get(THEME_COLOR_NAMES[name] ?? name)
  if (!base) return null
  const fraction = (value: string | null) => value && /^[0-9a-f]{1,2}$/i.test(value) ? parseInt(value, 16) / 255 : null
  const tintFraction = fraction(tint)
  const shadeFraction = fraction(shade)
  if (tintFraction === null && shadeFraction === null) return base
  // Word scales the colour's HSL luminance: a shade towards black, a tint towards white.
  const [h, sat, light] = toHsl(base)
  let luminance = light
  if (tintFraction !== null) luminance = luminance * tintFraction + (1 - tintFraction)
  if (shadeFraction !== null) luminance *= shadeFraction
  return fromHsl(h, sat, Math.max(0, Math.min(1, luminance)))
}

function toHsl(color: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((index) => parseInt(color.slice(index, index + 2), 16) / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const light = (max + min) / 2
  if (max === min) return [0, 0, light]
  const delta = max - min
  const sat = delta / (1 - Math.abs(2 * light - 1))
  const hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
  return [(hue * 60 + 360) % 360, sat, light]
}

function fromHsl(hue: number, sat: number, light: number): string {
  const chroma = (1 - Math.abs(2 * light - 1)) * sat
  const x = chroma * (1 - Math.abs((hue / 60) % 2 - 1))
  const m = light - chroma / 2
  const sector = Math.floor(hue / 60) % 6
  const [r, g, b] = [[chroma, x, 0], [x, chroma, 0], [0, chroma, x], [0, x, chroma], [x, 0, chroma], [chroma, 0, x]][sector]!
  return `#${[r!, g!, b!].map((channel) => Math.max(0, Math.min(255, Math.round((channel + m) * 255))).toString(16).padStart(2, '0')).join('')}`
}

/** Resolves a theme font reference (`majorHAnsi`, `minorBidi`, …). */
export function themeFont(theme: DocxTheme, reference: string | null): string | null {
  if (!reference) return null
  return reference.startsWith('major') ? theme.majorFont : reference.startsWith('minor') ? theme.minorFont : null
}
