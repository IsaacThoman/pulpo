export { linkMarkdownImages, normalizeMathDelimiters, unwrapBoxedMinipages } from '@pulpo/client-core'

/** Whether the first visible Markdown block is an ATX heading. */
export function beginsWithMarkdownHeading(content: string): boolean {
  return /^(?:[ \t]*\r?\n)*[ \t]{0,3}#{1,6}(?:[ \t]+|$)/.test(content)
}

const SCALED_MARKDOWN_KEYS = new Set(['fontSize', 'lineHeight', 'marginTop', 'marginBottom'])

/** Enlarges every text size (and the spacing that goes with it) by the in-app Text size preference. */
export function scaleMarkdownStyle<T extends object>(style: T, scale: number): T {
  if (scale === 1) return style
  return Object.fromEntries(Object.entries(style).map(([element, values]) => [
    element,
    Object.fromEntries(Object.entries(values as Record<string, unknown>).map(([key, value]) => [
      key,
      SCALED_MARKDOWN_KEYS.has(key) && typeof value === 'number' ? Math.round(value * scale * 10) / 10 : value,
    ])),
  ])) as T
}

export interface MeasuredTextWidth { windowWidth: number; width: number }

/**
 * The text column's width for sizing inline math: the widest width measured since the window last
 * changed size. In a bubble sized to its text, promoting a formula to its own line changes the
 * bubble's width, which would change what is promoted again; never shrinking settles that.
 */
export function widestTextWidth(previous: MeasuredTextWidth | undefined, windowWidth: number, width: number): MeasuredTextWidth {
  if (previous?.windowWidth !== windowWidth || width > previous.width) return { windowWidth, width }
  return previous
}
