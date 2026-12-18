/**
 * Font families the editors offer. Office's common faces are listed by their Office names and
 * drawn with metric-compatible open faces where the system lacks them (Carlito for Calibri,
 * Caladea for Cambria, Liberation for Arial, Times New Roman, and Courier New, Gelasio for
 * Georgia), so a document laid out here keeps its line breaks in Word and back.
 */
const METRIC_COMPATIBLE: Readonly<Record<string, { fallback: string; generic: 'sans-serif' | 'serif' | 'monospace' }>> = {
  Aptos: { fallback: 'Carlito', generic: 'sans-serif' },
  Arial: { fallback: 'Liberation Sans', generic: 'sans-serif' },
  Calibri: { fallback: 'Carlito', generic: 'sans-serif' },
  Cambria: { fallback: 'Caladea', generic: 'serif' },
  'Courier New': { fallback: 'Liberation Mono', generic: 'monospace' },
  Georgia: { fallback: 'Gelasio', generic: 'serif' },
  Helvetica: { fallback: 'Liberation Sans', generic: 'sans-serif' },
  'Times New Roman': { fallback: 'Liberation Serif', generic: 'serif' },
  Verdana: { fallback: 'DejaVu Sans', generic: 'sans-serif' },
}

const GENERIC: Readonly<Record<string, 'sans-serif' | 'serif' | 'monospace'>> = {
  Inter: 'sans-serif',
  'JetBrains Mono': 'monospace',
  'Noto Sans': 'sans-serif',
  'Noto Serif': 'serif',
  Roboto: 'sans-serif',
  'Source Sans 3': 'sans-serif',
  'Merriweather': 'serif',
  Lora: 'serif',
}

export const DEFAULT_FONT_FAMILIES: readonly string[] = [
  'Aptos', 'Arial', 'Calibri', 'Cambria', 'Courier New', 'Georgia', 'Helvetica', 'Inter',
  'JetBrains Mono', 'Lora', 'Merriweather', 'Noto Sans', 'Noto Serif', 'Roboto', 'Source Sans 3',
  'Times New Roman', 'Verdana',
]

const quote = (family: string) => (/^[\w-]+$/.test(family) ? family : `"${family.replace(/"/g, '')}"`)

/** A CSS `font-family` for a document's family name, with its metric-compatible stand-in and a generic family. */
export function fontStack(family: string): string {
  const compatible = METRIC_COMPATIBLE[family]
  const generic = compatible?.generic ?? GENERIC[family] ?? 'sans-serif'
  return [family, compatible?.fallback, generic].filter((part): part is string => Boolean(part)).map((part) => part === generic ? part : quote(part)).join(', ')
}

/** Sizes in points the size list offers, as in Word. */
export const FONT_SIZES: readonly number[] = [6, 7, 8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 60, 72, 96]

/** The next listed size up or down (Word's Grow and Shrink Font), by tens past the list's ends. */
export function stepFontSize(size: number, direction: 1 | -1, min = 1, max = 400): number {
  const next = direction > 0 ? FONT_SIZES.find((candidate) => candidate > size) : [...FONT_SIZES].reverse().find((candidate) => candidate < size)
  const stepped = next ?? (direction > 0 ? Math.floor(size / 10) * 10 + 10 : Math.max(min, size - 1))
  return Math.min(max, Math.max(min, stepped))
}
