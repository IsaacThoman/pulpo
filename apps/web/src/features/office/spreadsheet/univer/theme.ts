/**
 * A Univer theme from Pulpo's tokens. Univer paints its canvas (grid, headers, selection) and its
 * panels from a theme of color scales; Pulpo's tokens are CSS colors in any syntax (oklch, hex,
 * a color theme's own), so each is resolved to hex through a canvas first.
 */
import { defaultTheme } from '@univerjs/presets'

type Theme = typeof defaultTheme
type Rgb = [number, number, number]

let probe: CanvasRenderingContext2D | null = null

/**
 * A CSS color as RGB (null when the browser can't read it). A translucent color (Pulpo's dark
 * borders are white at 9%) is composited over `backdrop`, default white.
 */
export function cssColorToRgb(color: string, backdrop: Rgb = [255, 255, 255]): Rgb | null {
  if (typeof document === 'undefined') return null
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  if (!probe) return null
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = '#000'
  probe.fillStyle = color
  probe.fillRect(0, 0, 1, 1)
  const [r = 0, g = 0, b = 0, a = 0] = probe.getImageData(0, 0, 1, 1).data
  if (a === 0) return null
  const alpha = a / 255
  return alpha === 1 ? [r, g, b] : mix(backdrop, [r, g, b], alpha)
}

const hex = ([r, g, b]: Rgb) => `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const chroma = ([r, g, b]: Rgb) => Math.max(r, g, b) - Math.min(r, g, b)

function token(name: string, fallback: Rgb, backdrop?: Rgb): Rgb {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return (value && cssColorToRgb(value, backdrop)) || fallback
}

/** The theme for the page's current tokens and appearance. */
export function pulpoUniverTheme(dark: boolean): Theme {
  const background = token('--background', dark ? [24, 24, 27] : [255, 255, 255])
  const foreground = token('--foreground', dark ? [250, 250, 250] : [9, 9, 11])
  const border = token('--border', dark ? [39, 39, 42] : [228, 228, 231], background)
  // Univer's scales run light (0) to dark (1000); its dark mode reads the dark end.
  const light = dark ? foreground : background
  const darkEnd = dark ? background : foreground
  const steps = [0, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000] as const
  const gray = Object.fromEntries(steps.map((step) => [step, hex(mix(light, darkEnd, step / 1000))])) as Theme['gray']
  // Grid lines and the header rule match Pulpo's borders.
  if (dark) gray[800] = hex(border)
  else gray[200] = hex(border)

  // The selection color: the theme's action color when it has one, else Sheets' blue.
  const action = token('--primary', [0, 0, 0])
  const theme: Theme = { ...defaultTheme, gray }
  if (chroma(action) > 40) {
    const white: Rgb = [255, 255, 255]
    const black: Rgb = [0, 0, 0]
    const primary = { ...defaultTheme.primary }
    const keys = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900] as const
    keys.forEach((key, i) => {
      const t = i / (keys.length - 1)
      primary[key] = hex(t < 0.6 ? mix(white, action, 0.1 + (t / 0.6) * 0.9) : mix(action, black, ((t - 0.6) / 0.4) * 0.6))
    })
    theme.primary = primary
  }
  return theme
}
