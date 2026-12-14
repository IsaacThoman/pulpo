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

/** The chat's side margins, for text not yet measured outside a chat. */
const UNMEASURED_INSET = 32

export interface MeasuredTextWidth { layoutWidth: number; width: number }

/**
 * The text's width for sizing inline math: the widest width measured since the layout it sits in
 * (the chat's column, or the window outside a chat) last changed width. In a container sized to its
 * text, promoting a formula to its own line changes the text's width, which would change what is
 * promoted again; never shrinking settles that.
 */
export function widestTextWidth(previous: MeasuredTextWidth | undefined, layoutWidth: number, width: number): MeasuredTextWidth {
  if (previous?.layoutWidth !== layoutWidth || width > previous.width) return { layoutWidth, width }
  return previous
}

/**
 * The width Android sizes inline math against. Text in a bubble sized to its content gives the
 * width the bubble can grow to (`available`), since its measured width is only as wide as the text
 * already is. Other text uses its measured width, and the chat's column (or the window less the
 * chat's margins, outside a chat) until it has been measured.
 */
export function inlineMathTextWidth({ available, measured, columnWidth, windowWidth }: {
  available?: number
  measured?: number
  columnWidth: number | null
  windowWidth: number
}): number {
  return available ?? measured ?? columnWidth ?? windowWidth - UNMEASURED_INSET
}
