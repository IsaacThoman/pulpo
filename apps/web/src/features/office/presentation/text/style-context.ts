/**
 * What the slide renderer needs to style a text body the way it draws it: the inherited list
 * styles, the shape style's font defaults, the autofit scale, and the colour and font context of
 * the slide. The in-place text editor styles its paragraphs and runs from this, so typing looks
 * exactly like the drawn slide.
 */
import type { AssetRef, Deck, ListStyle, Paragraph, RunProps, Slide, SlideElement, TableElement, TableStylePart } from '@pulpo/office/presentation'
import {
  autofitScale, builtinTableStyle, inherit, levelStyles, mergeBody, NO_SCALE, partChain, placeholderChain, renderParagraphs,
  type TextContext, type TextDefaults, type TextScale, type VElement, type VNode,
} from '@pulpo/office/presentation/render'

export interface TextStyleContext {
  levels: ListStyle
  defaults: TextDefaults
  ctx: TextContext
  scale: TextScale
  /** Run properties a table style imposes (bold header rows), under the runs' own. */
  forced?: RunProps
}

const MEDIUM_STYLE_2_ACCENT_1 = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}'

function textContext(deck: Deck, slide: Slide, assetUrl: (asset: AssetRef) => string | undefined): TextContext {
  const chain = partChain(deck, { slide })
  const index = deck.slides.findIndex((item) => item.id === slide.id)
  let next = 0
  return {
    colors: chain.colors,
    theme: chain.theme,
    slideNumber: (deck.firstSlideNumber ?? 1) + Math.max(0, index),
    defs: [],
    id: () => `pe-${(next++).toString(36)}`,
    assetUrl,
    warn: () => undefined,
  }
}

/** The style context of a shape's text (a slide element, possibly a placeholder). */
export function shapeTextContext(deck: Deck, slide: Slide, element: SlideElement, assetUrl: (asset: AssetRef) => string | undefined = () => undefined): TextStyleContext {
  const parts = partChain(deck, { slide })
  const chain = placeholderChain(element, 'slide', parts.layout, parts.master)
  const levels = levelStyles(deck, parts.master, chain)
  const fontRef = inherit(chain, (item) => (item.type === 'shape' ? item.style?.font : undefined))
  const defaults: TextDefaults = {}
  if (fontRef?.color) defaults.color = fontRef.color
  if (fontRef?.idx === 'major') defaults.face = '+mj-lt'
  else if (fontRef?.idx === 'minor') defaults.face = '+mn-lt'
  return { levels, defaults, ctx: textContext(deck, slide, assetUrl), scale: autofitScale(mergeBody(chain)) }
}

function tableParts(table: TableElement, row: number, col: number): string[] {
  const parts = ['wholeTbl']
  const { flags } = table
  if (flags.bandRow) {
    const index = row - (flags.firstRow ? 1 : 0)
    if (index >= 0) parts.push(index % 2 === 0 ? 'band1H' : 'band2H')
  }
  if (flags.bandCol) {
    const index = col - (flags.firstCol ? 1 : 0)
    if (index >= 0) parts.push(index % 2 === 0 ? 'band1V' : 'band2V')
  }
  if (flags.firstCol && col === 0) parts.push('firstCol')
  if (flags.lastCol && col === table.columns.length - 1) parts.push('lastCol')
  if (flags.lastRow && row === table.rows.length - 1) parts.push('lastRow')
  if (flags.firstRow && row === 0) parts.push('firstRow')
  return parts
}

/** The style context of a table cell's text, with the table style's text colour and weight. */
export function cellTextContext(deck: Deck, slide: Slide, table: TableElement, rowId: string, colId: string, assetUrl: (asset: AssetRef) => string | undefined = () => undefined): TextStyleContext {
  const parts = partChain(deck, { slide })
  const r = table.rows.findIndex((row) => row.id === rowId)
  const c = table.columns.findIndex((column) => column.id === colId)
  const cell = table.rows[r]?.cells[c]
  const style = (table.styleId ? deck.tableStyles[table.styleId] : undefined) ?? builtinTableStyle(table.styleId ?? (Object.keys(deck.tableStyles).length ? undefined : MEDIUM_STYLE_2_ACCENT_1))
  let color = undefined as TextDefaults['color']
  const forced: RunProps = {}
  for (const name of tableParts(table, Math.max(0, r), Math.max(0, c))) {
    const part: TableStylePart | undefined = style?.parts[name]
    if (!part) continue
    if (part.textColor) color = part.textColor
    if (part.bold) forced.bold = true
    if (part.italic) forced.italic = true
  }
  const chain = { elements: [{ id: '', name: '', z: '', type: 'shape' as const, text: cell?.text ?? { body: {}, listStyle: [], paragraphs: [] } }], category: 'none' as const }
  return {
    levels: levelStyles(deck, parts.master, chain),
    defaults: { color: color ?? { kind: 'scheme', name: 'tx1' } },
    ctx: textContext(deck, slide, assetUrl),
    scale: NO_SCALE,
    ...(Object.keys(forced).length ? { forced } : {}),
  }
}

/** Plain-looking notes: no inherited slide styles, the app's own font and colour. */
export function notesTextContext(deck: Deck, slide: Slide): TextStyleContext {
  return { levels: [], defaults: {}, ctx: textContext(deck, slide, () => undefined), scale: NO_SCALE }
}

/** Paragraphs drawn with the context, as the renderer would (for measuring and styling). */
export function styledParagraphs(paragraphs: readonly Paragraph[], context: TextStyleContext, scale: TextScale = context.scale): VElement[] {
  const runs = context.forced
    ? paragraphs.map((paragraph) => ({ ...paragraph, runs: paragraph.runs.map((run) => ({ ...run, props: { ...context.forced, ...run.props } })) }))
    : paragraphs
  return renderParagraphs(runs, context.levels, context.ctx, scale, context.defaults).filter((node): node is VElement => typeof node !== 'string')
}

export type { VNode }
