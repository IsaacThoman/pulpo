/**
 * Inheritance, resolved only when drawing: placeholder chains (slide → layout → master), the
 * text style cascade, theme style references, colour maps, and backgrounds.
 */
import type {
  Background, BodyProps, Color, Deck, Fill, Layout, Line, ListStyle, Master, ParaProps, RunProps, Slide, SlideElement, StyleRefs, Theme,
} from '../model.js'
import { DEFAULT_CLR_MAP, type ColorContext } from './color.js'

/** Which master text style a placeholder's text starts from. */
export type TextCategory = 'title' | 'body' | 'other' | 'none'

const TITLE = new Set(['title', 'ctrTitle'])
const OTHER = new Set(['dt', 'ftr', 'sldNum', 'hdr'])
const BODYISH = new Set(['body', 'obj', 'subTitle'])

/** The master placeholder type a slide or layout placeholder type inherits from. */
export function masterPlaceholderType(type: string): string {
  if (TITLE.has(type)) return 'title'
  if (OTHER.has(type)) return type
  return 'body'
}

export function textCategory(type: string | undefined): TextCategory {
  if (type === undefined) return 'none'
  if (TITLE.has(type)) return 'title'
  if (OTHER.has(type)) return 'other'
  return 'body'
}

/** Finds the placeholder an element inherits from among a layout's or master's elements. */
export function findPlaceholder(elements: readonly SlideElement[], ph: { type: string; idx?: number }, level: 'layout' | 'master'): SlideElement | undefined {
  const placeholders = elements.filter((element) => element.placeholder)
  if (level === 'master') {
    const want = masterPlaceholderType(ph.type)
    return placeholders.find((element) => element.placeholder!.type === want)
      ?? (want === 'body' ? placeholders.find((element) => BODYISH.has(element.placeholder!.type)) : undefined)
  }
  // Layouts: by index first (titles have none that matter), then by type.
  if (ph.idx !== undefined && !TITLE.has(ph.type)) {
    const byIdx = placeholders.find((element) => element.placeholder!.idx === ph.idx)
    if (byIdx) return byIdx
  }
  const byType = placeholders.find((element) => element.placeholder!.type === ph.type || (TITLE.has(ph.type) && TITLE.has(element.placeholder!.type)))
  if (byType) return byType
  return BODYISH.has(ph.type) && ph.idx === undefined ? placeholders.find((element) => BODYISH.has(element.placeholder!.type)) : undefined
}

export type Owner = 'slide' | 'layout' | 'master'

export interface PlaceholderChain {
  /** From lowest precedence (the master placeholder) to the element itself. */
  elements: SlideElement[]
  category: TextCategory
}

export function placeholderChain(element: SlideElement, owner: Owner, layout: Layout | undefined, master: Master | undefined): PlaceholderChain {
  const ph = element.placeholder
  if (!ph) return { elements: [element], category: 'none' }
  const chain: SlideElement[] = []
  const layoutElement = owner === 'slide' && layout ? findPlaceholder(layout.elements, ph, 'layout') : undefined
  // The layout's own placeholder decides which master placeholder applies.
  const masterSource = layoutElement?.placeholder ?? ph
  const masterElement = owner !== 'master' && master ? findPlaceholder(master.elements, masterSource, 'master') : undefined
  if (masterElement) chain.push(masterElement)
  if (layoutElement) chain.push(layoutElement)
  chain.push(element)
  return { elements: chain, category: textCategory((layoutElement ?? element).placeholder!.type) }
}

/** The first value defined walking from the element back to the master. */
export function inherit<T>(chain: PlaceholderChain, get: (element: SlideElement) => T | undefined): T | undefined {
  for (let i = chain.elements.length - 1; i >= 0; i -= 1) {
    const value = get(chain.elements[i]!)
    if (value !== undefined) return value
  }
  return undefined
}

function bodyOf(element: SlideElement): BodyProps | undefined {
  return element.type === 'shape' ? element.text?.body : undefined
}

/** Body properties merged master → layout → element (insets per side). */
export function mergeBody(chain: PlaceholderChain): BodyProps {
  const out: BodyProps = {}
  for (const element of chain.elements) {
    const body = bodyOf(element)
    if (!body) continue
    const { insets, extra: _extra, ...rest } = body
    Object.assign(out, rest)
    if (insets) out.insets = { ...out.insets, ...insets }
  }
  return out
}

export function mergeRun(...layers: (RunProps | undefined)[]): RunProps {
  const out: RunProps = {}
  for (const layer of layers) {
    if (!layer) continue
    for (const [key, value] of Object.entries(layer)) if (value !== undefined && key !== 'extra') (out as Record<string, unknown>)[key] = value
  }
  return out
}

export function mergePara(...layers: (ParaProps | undefined)[]): ParaProps {
  const out: ParaProps = {}
  for (const layer of layers) {
    if (!layer) continue
    for (const [key, value] of Object.entries(layer)) {
      if (value === undefined || key === 'extra') continue
      if (key === 'defRun') out.defRun = mergeRun(out.defRun, value as RunProps)
      else if (key === 'bullet') out.bullet = { ...out.bullet, ...(value as ParaProps['bullet']) }
      else (out as Record<string, unknown>)[key] = value
    }
  }
  return out
}

/**
 * Paragraph properties per list level: the presentation default (non-placeholders) or the
 * master text style for the category, then each placeholder's list style, then the element's.
 */
export function levelStyles(deck: Pick<Deck, 'defaultTextStyle'>, master: Master | undefined, chain: PlaceholderChain): ListStyle {
  const base = chain.category === 'none' || !master ? deck.defaultTextStyle ?? [] : master.textStyles[chain.category]
  const layers: ListStyle[] = [base, ...chain.elements.map((element) => (element.type === 'shape' ? element.text?.listStyle ?? [] : []))]
  const out: ListStyle = []
  for (let level = 0; level < 9; level += 1) out[level] = mergePara(...layers.map((layer) => layer[level]))
  return out
}

/* ------------------------------------------------------------------ theme references */

/** A fill from the theme's format scheme (`idx` 1–999 fills, 1001+ background fills). */
export function themeFill(theme: Theme, idx: number): Fill | undefined {
  if (idx <= 0) return undefined
  return idx >= 1001 ? theme.bgFillStyles[idx - 1001] : theme.fillStyles[idx - 1]
}

export function styleFill(style: StyleRefs | undefined, theme: Theme): { fill?: Fill; ph?: Color } {
  const ref = style?.fill
  if (!ref) return {}
  const fill = themeFill(theme, ref.idx)
  return fill ? { fill, ...(ref.color ? { ph: ref.color } : {}) } : {}
}

export function styleLine(style: StyleRefs | undefined, theme: Theme): { line?: Line; ph?: Color } {
  const ref = style?.line
  if (!ref || ref.idx <= 0) return {}
  const line = theme.lineStyles[ref.idx - 1]
  return line ? { line, ...(ref.color ? { ph: ref.color } : {}) } : {}
}

/* ------------------------------------------------------------------ parts */

export interface PartChain {
  slide?: Slide
  layout?: Layout
  master?: Master
  theme: Theme
  colors: ColorContext
}

/** A theme for decks that lack one (damaged files): Office colours and Calibri. */
export const FALLBACK_THEME: Theme = Object.freeze({
  id: '',
  name: 'Office',
  colors: {
    dk1: '000000', lt1: 'FFFFFF', dk2: '44546A', lt2: 'E7E6E6', accent1: '4472C4', accent2: 'ED7D31', accent3: 'A5A5A5', accent4: 'FFC000',
    accent5: '5B9BD5', accent6: '70AD47', hlink: '0563C1', folHlink: '954F72',
  },
  fonts: { major: { latin: 'Calibri Light' }, minor: { latin: 'Calibri' } },
  fillStyles: [],
  lineStyles: [],
  effectStyles: [],
  bgFillStyles: [],
}) as Theme

/** The layout, master, theme, and colour map that apply to a slide (or to a layout or master). */
export function partChain(deck: Pick<Deck, 'layouts' | 'masters' | 'themes'>, part: { slide?: Slide; layoutId?: string; masterId?: string }): PartChain {
  const layout = deck.layouts[part.slide?.layoutId ?? part.layoutId ?? ''] ?? (part.slide && !part.masterId ? Object.values(deck.layouts)[0] : undefined)
  const master = deck.masters[layout?.masterId ?? part.masterId ?? ''] ?? Object.values(deck.masters)[0]
  const theme = deck.themes[master?.themeId ?? ''] ?? Object.values(deck.themes)[0] ?? FALLBACK_THEME
  const clrMap = { ...DEFAULT_CLR_MAP, ...master?.clrMap, ...layout?.clrMapOverride, ...part.slide?.clrMapOverride }
  return { ...(part.slide ? { slide: part.slide } : {}), ...(layout ? { layout } : {}), ...(master ? { master } : {}), theme, colors: { theme, clrMap } }
}

/** The background in effect, as a fill plus the colour a theme background style uses for `phClr`. */
export function resolveBackground(chain: Pick<PartChain, 'slide' | 'layout' | 'master' | 'theme'>, owner: Owner = 'slide'): { fill?: Fill; ph?: Color } {
  const levels: (Background | undefined)[] = owner === 'slide' ? [chain.slide?.background, chain.layout?.background, chain.master?.background]
    : owner === 'layout' ? [chain.layout?.background, chain.master?.background] : [chain.master?.background]
  const background = levels.find((level) => level?.fill || level?.ref)
  if (!background) return {}
  if (background.fill) return { fill: background.fill }
  const fill = background.ref ? themeFill(chain.theme, background.ref.idx) : undefined
  return fill ? { fill, ...(background.ref?.color ? { ph: background.ref.color } : {}) } : {}
}
