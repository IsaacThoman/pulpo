/**
 * DrawingML colours to CSS: scheme colours through the colour map, `phClr`, system and preset
 * colours, and the colour transforms, applied in order as Office does (tint and shade in linear
 * RGB, the HSL ones in HSL).
 */
import type { Color, ColorMod, Theme } from '../model.js'

/** Red, green, blue in 0–1, alpha in 0–1. */
export type Rgba = [number, number, number, number]

export interface ColorContext {
  theme: Pick<Theme, 'colors'>
  /** `bg1` → `lt1` and so on: the master's map with layout and slide overrides applied. */
  clrMap: Record<string, string>
  /** What `phClr` means here (a style reference's colour). */
  ph?: Color
}

/** The standard colour map, for parts without one. */
export const DEFAULT_CLR_MAP: Readonly<Record<string, string>> = Object.freeze({
  bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2',
  accent1: 'accent1', accent2: 'accent2', accent3: 'accent3', accent4: 'accent4', accent5: 'accent5', accent6: 'accent6',
  hlink: 'hlink', folHlink: 'folHlink',
})

const SYSTEM: Record<string, string> = {
  windowText: '000000', window: 'FFFFFF', menuText: '000000', menu: 'F0F0F0', btnFace: 'F0F0F0', btnText: '000000', highlight: '0078D7',
  highlightText: 'FFFFFF', grayText: '6D6D6D', captionText: '000000', infoText: '000000', infoBk: 'FFFFE1', '3dDkShadow': '696969',
  '3dLight': 'E3E3E3', btnShadow: 'A0A0A0', btnHighlight: 'FFFFFF', scrollBar: 'C8C8C8', background: '000000', activeCaption: '99B4D1',
  inactiveCaption: 'BFCDDB', activeBorder: 'B4B4B4', inactiveBorder: 'F4F7FC', appWorkspace: 'ABABAB', windowFrame: '646464',
  gradientActiveCaption: 'B9D1EA', gradientInactiveCaption: 'D7E4F2', hotLight: '0066CC', menuHighlight: '3399FF', menuBar: 'F0F0F0',
}

/** CSS named colours; DrawingML preset names map onto them (`dkBlue` → `darkblue`). */
const NAMED: Record<string, string> = {
  aliceblue: 'F0F8FF', antiquewhite: 'FAEBD7', aqua: '00FFFF', aquamarine: '7FFFD4', azure: 'F0FFFF', beige: 'F5F5DC', bisque: 'FFE4C4',
  black: '000000', blanchedalmond: 'FFEBCD', blue: '0000FF', blueviolet: '8A2BE2', brown: 'A52A2A', burlywood: 'DEB887', cadetblue: '5F9EA0',
  chartreuse: '7FFF00', chocolate: 'D2691E', coral: 'FF7F50', cornflowerblue: '6495ED', cornsilk: 'FFF8DC', crimson: 'DC143C', cyan: '00FFFF',
  darkblue: '00008B', darkcyan: '008B8B', darkgoldenrod: 'B8860B', darkgray: 'A9A9A9', darkgreen: '006400', darkgrey: 'A9A9A9',
  darkkhaki: 'BDB76B', darkmagenta: '8B008B', darkolivegreen: '556B2F', darkorange: 'FF8C00', darkorchid: '9932CC', darkred: '8B0000',
  darksalmon: 'E9967A', darkseagreen: '8FBC8F', darkslateblue: '483D8B', darkslategray: '2F4F4F', darkslategrey: '2F4F4F',
  darkturquoise: '00CED1', darkviolet: '9400D3', deeppink: 'FF1493', deepskyblue: '00BFFF', dimgray: '696969', dimgrey: '696969',
  dodgerblue: '1E90FF', firebrick: 'B22222', floralwhite: 'FFFAF0', forestgreen: '228B22', fuchsia: 'FF00FF', gainsboro: 'DCDCDC',
  ghostwhite: 'F8F8FF', gold: 'FFD700', goldenrod: 'DAA520', gray: '808080', green: '008000', greenyellow: 'ADFF2F', grey: '808080',
  honeydew: 'F0FFF0', hotpink: 'FF69B4', indianred: 'CD5C5C', indigo: '4B0082', ivory: 'FFFFF0', khaki: 'F0E68C', lavender: 'E6E6FA',
  lavenderblush: 'FFF0F5', lawngreen: '7CFC00', lemonchiffon: 'FFFACD', lightblue: 'ADD8E6', lightcoral: 'F08080', lightcyan: 'E0FFFF',
  lightgoldenrodyellow: 'FAFAD2', lightgray: 'D3D3D3', lightgreen: '90EE90', lightgrey: 'D3D3D3', lightpink: 'FFB6C1', lightsalmon: 'FFA07A',
  lightseagreen: '20B2AA', lightskyblue: '87CEFA', lightslategray: '778899', lightslategrey: '778899', lightsteelblue: 'B0C4DE',
  lightyellow: 'FFFFE0', lime: '00FF00', limegreen: '32CD32', linen: 'FAF0E6', magenta: 'FF00FF', maroon: '800000',
  mediumaquamarine: '66CDAA', mediumblue: '0000CD', mediumorchid: 'BA55D3', mediumpurple: '9370DB', mediumseagreen: '3CB371',
  mediumslateblue: '7B68EE', mediumspringgreen: '00FA9A', mediumturquoise: '48D1CC', mediumvioletred: 'C71585', midnightblue: '191970',
  mintcream: 'F5FFFA', mistyrose: 'FFE4E1', moccasin: 'FFE4B5', navajowhite: 'FFDEAD', navy: '000080', oldlace: 'FDF5E6', olive: '808000',
  olivedrab: '6B8E23', orange: 'FFA500', orangered: 'FF4500', orchid: 'DA70D6', palegoldenrod: 'EEE8AA', palegreen: '98FB98',
  paleturquoise: 'AFEEEE', palevioletred: 'DB7093', papayawhip: 'FFEFD5', peachpuff: 'FFDAB9', peru: 'CD853F', pink: 'FFC0CB',
  plum: 'DDA0DD', powderblue: 'B0E0E6', purple: '800080', red: 'FF0000', rosybrown: 'BC8F8F', royalblue: '4169E1', saddlebrown: '8B4513',
  salmon: 'FA8072', sandybrown: 'F4A460', seagreen: '2E8B57', seashell: 'FFF5EE', sienna: 'A0522D', silver: 'C0C0C0', skyblue: '87CEEB',
  slateblue: '6A5ACD', slategray: '708090', slategrey: '708090', snow: 'FFFAFA', springgreen: '00FF7F', steelblue: '4682B4', tan: 'D2B48C',
  teal: '008080', thistle: 'D8BFD8', tomato: 'FF6347', turquoise: '40E0D0', violet: 'EE82EE', wheat: 'F5DEB3', white: 'FFFFFF',
  whitesmoke: 'F5F5F5', yellow: 'FFFF00', yellowgreen: '9ACD32',
}

function presetHex(name: string): string | undefined {
  const key = name.replace(/^dk/, 'dark').replace(/^lt/, 'light').replace(/^med/, 'medium').toLowerCase()
  return NAMED[key]
}

const clamp = (value: number) => Math.min(1, Math.max(0, value))
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.max(0, c) ** (1 / 2.4) - 0.055)

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [hue / 6, sat, l]
}

export function hslToRgb(hue: number, sat: number, lum: number): [number, number, number] {
  if (sat === 0) return [lum, lum, lum]
  const q = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat
  const p = 2 * lum - q
  const channel = (t: number) => {
    const x = ((t % 1) + 1) % 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [channel(hue + 1 / 3), channel(hue), channel(hue - 1 / 3)]
}

function hexToRgba(hex: string): Rgba | undefined {
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return undefined
  return [parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255, 1]
}

/** Applies colour transforms in file order. */
export function applyColorMods(color: Rgba, mods: readonly ColorMod[]): Rgba {
  let [r, g, b, a] = color
  for (const mod of mods) {
    const v = mod.val / 100_000
    switch (mod.kind) {
      case 'alpha': a = clamp(v); break
      case 'alphaMod': a = clamp(a * v); break
      case 'alphaOff': a = clamp(a + v); break
      case 'lum': case 'lumMod': case 'lumOff': case 'sat': case 'satMod': case 'satOff': case 'hue': case 'hueMod': case 'hueOff': {
        let [hue, sat, lum] = rgbToHsl(r, g, b)
        if (mod.kind === 'lum') lum = v
        else if (mod.kind === 'lumMod') lum *= v
        else if (mod.kind === 'lumOff') lum += v
        else if (mod.kind === 'sat') sat = v
        else if (mod.kind === 'satMod') sat *= v
        else if (mod.kind === 'satOff') sat += v
        // Hue values are in 60,000ths of a degree.
        else if (mod.kind === 'hue') hue = mod.val / 60_000 / 360
        else if (mod.kind === 'hueMod') hue *= v
        else hue += mod.val / 60_000 / 360
        ;[r, g, b] = hslToRgb(((hue % 1) + 1) % 1, clamp(sat), clamp(lum))
        break
      }
      case 'tint': [r, g, b] = [r, g, b].map((x) => toSrgb(1 - (1 - toLinear(x)) * v)) as [number, number, number]; break
      case 'shade': [r, g, b] = [r, g, b].map((x) => toSrgb(toLinear(x) * v)) as [number, number, number]; break
      case 'comp': {
        const [hue, sat, lum] = rgbToHsl(r, g, b)
        ;[r, g, b] = hslToRgb((hue + 0.5) % 1, sat, lum)
        break
      }
      case 'inv': [r, g, b] = [1 - r, 1 - g, 1 - b]; break
      case 'gray': { const y = 0.3 * r + 0.59 * g + 0.11 * b; r = g = b = y; break }
      case 'red': r = clamp(toSrgb(v)); break
      case 'redMod': r = clamp(toSrgb(toLinear(r) * v)); break
      case 'redOff': r = clamp(toSrgb(toLinear(r) + v)); break
      case 'green': g = clamp(toSrgb(v)); break
      case 'greenMod': g = clamp(toSrgb(toLinear(g) * v)); break
      case 'greenOff': g = clamp(toSrgb(toLinear(g) + v)); break
      case 'blue': b = clamp(toSrgb(v)); break
      case 'blueMod': b = clamp(toSrgb(toLinear(b) * v)); break
      case 'blueOff': b = clamp(toSrgb(toLinear(b) + v)); break
      case 'gamma': [r, g, b] = [r, g, b].map(toSrgb) as [number, number, number]; break
      case 'invGamma': [r, g, b] = [r, g, b].map(toLinear) as [number, number, number]; break
    }
  }
  return [clamp(r), clamp(g), clamp(b), clamp(a)]
}

/** Resolves a colour to RGBA, or undefined when it names nothing (an unmapped scheme slot, `phClr` without context). */
export function resolveColor(color: Color | undefined, ctx: ColorContext, depth = 0): Rgba | undefined {
  if (!color || depth > 4) return undefined
  let base: Rgba | undefined
  switch (color.kind) {
    case 'srgb': base = hexToRgba(color.hex); break
    case 'scheme': {
      if (color.name === 'phClr') {
        base = ctx.ph ? resolveColor(ctx.ph, { ...ctx, ph: undefined }, depth + 1) : undefined
        break
      }
      const mapped = ctx.clrMap[color.name] ?? DEFAULT_CLR_MAP[color.name] ?? color.name
      base = hexToRgba(ctx.theme.colors[mapped] ?? '')
      break
    }
    case 'system': base = hexToRgba(color.lastColor ?? SYSTEM[color.name] ?? '000000'); break
    case 'preset': base = hexToRgba(presetHex(color.name) ?? ''); break
    case 'scrgb': base = [clamp(toSrgb(color.r / 100_000)), clamp(toSrgb(color.g / 100_000)), clamp(toSrgb(color.b / 100_000)), 1]; break
    case 'hsl': base = [...hslToRgb(((color.hue / 360) % 1 + 1) % 1, clamp(color.sat / 100), clamp(color.lum / 100)), 1]; break
  }
  return base && color.mods?.length ? applyColorMods(base, color.mods) : base
}

const byte = (value: number) => Math.round(clamp(value) * 255)

/** CSS for a resolved colour (`transparent` when unresolved). */
export function rgbaCss(color: Rgba | undefined): string {
  if (!color) return 'transparent'
  const [r, g, b, a] = color
  if (a >= 1) return `#${[r, g, b].map((x) => byte(x).toString(16).padStart(2, '0')).join('')}`
  return `rgba(${byte(r)},${byte(g)},${byte(b)},${Math.round(a * 1000) / 1000})`
}

export const colorCss = (color: Color | undefined, ctx: ColorContext): string => rgbaCss(resolveColor(color, ctx))

/** Blends two colours in linear RGB (`t` 0 → `a`, 1 → `b`), as Office blends gradients. */
export function mixLinear(a: Rgba, b: Rgba, t: number): Rgba {
  const mix = (x: number, y: number) => toSrgb(toLinear(x) + (toLinear(y) - toLinear(x)) * t)
  return [clamp(mix(a[0], b[0])), clamp(mix(a[1], b[1])), clamp(mix(a[2], b[2])), clamp(a[3] + (b[3] - a[3]) * t)]
}

/** Relative luminance (0 black – 1 white), for picking readable text over a fill. */
export function luminance(color: Rgba): number {
  return 0.2126 * toLinear(color[0]) + 0.7152 * toLinear(color[1]) + 0.0722 * toLinear(color[2])
}
