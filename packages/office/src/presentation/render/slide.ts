/**
 * Slides to DOM/SVG: absolutely positioned boxes at 1 px = 9,525 EMU (96 dpi), shapes and
 * pictures as inline SVG, text as real HTML text, tables as HTML tables. The host scales the
 * slide with a CSS transform (`mountSlide` does this), so one drawing serves the editor stage,
 * the slide sorter, thumbnails, and previews.
 *
 * Every element's box carries `data-element-id` and `data-element-type`, and text boxes
 * `data-text-for`, so an editor can hit-test and overlay its own text editing.
 */
import {
  clampSlideDimension,
  type AssetRef, type ChartElement, type Color, type Deck, type Fill, type GraphicElement, type GroupElement, type Line, type PictureElement, type ShapeElement, type Slide, type SlideElement, type TableElement,
  type TableStyle, type TableStylePart, type TextBody, type Xfrm,
} from '../model.js'
import { compareOrder } from '../order.js'
import { shapeGeometry, type GeoResult } from '../geometry/index.js'
import { drawChart } from './chart.js'
import { fontStack } from './fonts.js'
import { cssBackground, cssBorder, imageNode, paint, px, round, strokeAttributes } from './paint.js'
import { inherit, levelStyles, mergeBody, partChain, placeholderChain, resolveBackground, styleFill, styleLine, type Owner, type PartChain, type PlaceholderChain } from './resolve.js'
import { autofitScale, NO_SCALE, renderParagraphs, type TextContext, type TextDefaults } from './text.js'
import { builtinTableStyle } from './table-styles.js'
import { h, s, toHtml, type Styles, type VElement, type VNode } from './vnode.js'

export interface RenderOptions {
  /** A URL for an asset (a `blob:` or served URL). Pictures without one draw as grey boxes. */
  assetUrl?: (asset: AssetRef) => string | undefined
  /** Prefix for SVG ids, unique per drawing in a page (one is generated when absent). */
  idPrefix?: string
  /** The slide number fields show (defaults to the slide's position plus `firstSlideNumber`). */
  slideNumber?: number
  /**
   * Edit mode: text for empty placeholders ("Click to add title"); the layout's own prompt wins
   * when it has a custom one. Omit to draw empty placeholders as nothing, as a slide show does.
   */
  placeholderPrompt?: (type: string) => string | undefined
  /** Elements to draw without their text (the one the editor is typing into). */
  omitText?: ReadonlySet<string>
  /** Elements to leave out entirely. */
  hide?: ReadonlySet<string>
  /** Draws a chart (with a chart library); the built-in SVG drawing is used when it returns undefined. */
  renderChart?: (element: ChartElement, size: { w: number; h: number }) => VNode | undefined
}

export interface RenderedSlide {
  /** The slide's root node: `width` × `height` CSS pixels, `position: relative`. */
  node: VElement
  width: number
  height: number
  /** Things drawn approximately or not at all (unsupported pictures, missing layouts). */
  warnings: string[]
}

interface Context extends TextContext {
  deck: Pick<Deck, 'tableStyles' | 'defaultTextStyle' | 'size'>
  chain: PartChain
  owner: Owner
  options: RenderOptions
}

let drawings = 0

function context(deck: Deck, chain: PartChain, options: RenderOptions, slideNumber: number, warnings: Set<string>): Context {
  const prefix = options.idPrefix ?? `ps${(drawings++).toString(36)}-`
  let next = 0
  return {
    deck,
    chain,
    owner: 'slide',
    options,
    colors: chain.colors,
    defs: [],
    id: () => `${prefix}${(next++).toString(36)}`,
    assetUrl: (asset) => options.assetUrl?.(asset),
    warn: (message) => warnings.add(message),
    theme: chain.theme,
    slideNumber,
  }
}

/* ------------------------------------------------------------------ boxes */

function transform(xfrm: Xfrm, flips: boolean): string | undefined {
  const parts: string[] = []
  if (xfrm.rot) parts.push(`rotate(${round(xfrm.rot)}deg)`)
  if (flips && xfrm.flipH) parts.push('scaleX(-1)')
  if (flips && xfrm.flipV) parts.push('scaleY(-1)')
  return parts.length ? parts.join(' ') : undefined
}

function box(element: SlideElement, xfrm: Xfrm, children: VNode[], options: { flips?: boolean; extraStyle?: Styles; attrs?: Record<string, string | undefined> } = {}): VElement {
  const attrs: Record<string, string | undefined> = { 'data-element-id': element.id, 'data-element-type': element.type, ...options.attrs }
  if (element.placeholder) attrs['data-placeholder'] = element.placeholder.type
  if (element.link?.url) attrs['data-link-url'] = element.link.url
  if (element.link?.slide) attrs['data-link-slide'] = element.link.slide
  if (element.descr) attrs['aria-label'] = element.descr
  return h('div', attrs, {
    position: 'absolute',
    left: `${round(px(xfrm.x))}px`,
    top: `${round(px(xfrm.y))}px`,
    width: `${round(px(xfrm.w))}px`,
    height: `${round(px(xfrm.h))}px`,
    transform: transform(xfrm, options.flips ?? false),
    ...options.extraStyle,
  }, children)
}

function svgCanvas(w: number, h: number, children: VNode[], flip?: { h?: boolean; v?: boolean }): VElement {
  const flips = [flip?.h ? `scale(-1,1) translate(${round(-w)},0)` : '', flip?.v ? `scale(1,-1) translate(0,${round(-h)})` : ''].filter(Boolean).join(' ')
  return s('svg', { width: round(Math.max(w, 0.01)), height: round(Math.max(h, 0.01)), overflow: 'visible' }, [flips ? s('g', { transform: flips }, children) : s('g', {}, children)], {
    position: 'absolute', left: '0', top: '0', overflow: 'visible',
  })
}

/* ------------------------------------------------------------------ fills and outlines */

function hasStyle(element: SlideElement): element is ShapeElement | PictureElement {
  return element.type === 'shape' || element.type === 'picture'
}

/** Fill per level: the element's own, then its style reference, then the next placeholder down. */
function resolvedFill(chain: PlaceholderChain, ctx: Context): { fill?: Fill; ph?: Color } {
  for (let i = chain.elements.length - 1; i >= 0; i -= 1) {
    const element = chain.elements[i]!
    if (element.type === 'shape' && element.fill) return { fill: element.fill }
    if (hasStyle(element)) {
      const fromStyle = styleFill(element.style, ctx.chain.theme)
      if (fromStyle.fill) return fromStyle
    }
  }
  return {}
}

function resolvedLine(chain: PlaceholderChain, ctx: Context): { line?: Line; ph?: Color } {
  for (let i = chain.elements.length - 1; i >= 0; i -= 1) {
    const element = chain.elements[i]!
    const own = hasStyle(element) ? element.line : undefined
    const fromStyle = hasStyle(element) ? styleLine(element.style, ctx.chain.theme) : {}
    if (own || fromStyle.line) {
      const line = { ...fromStyle.line, ...own }
      return own?.fill ? { line } : { line, ...(fromStyle.ph ? { ph: fromStyle.ph } : {}) }
    }
  }
  return {}
}

function geometryOf(chain: PlaceholderChain, w: number, h: number): GeoResult {
  const geometry = inherit(chain, (element) => (element.type === 'shape' || element.type === 'picture' ? element.geometry : undefined))
  return shapeGeometry(geometry, w, h)
}

/* ------------------------------------------------------------------ text */

function promptBody(element: ShapeElement, chain: PlaceholderChain, ctx: Context): TextBody | undefined {
  if (!element.placeholder || ctx.owner !== 'slide' || !ctx.options.placeholderPrompt) return undefined
  // A layout placeholder with a custom prompt shows its own text.
  const layoutPlaceholder = chain.elements.length > 1 ? chain.elements[chain.elements.length - 2] : undefined
  if (layoutPlaceholder?.type === 'shape' && layoutPlaceholder.placeholder?.hasCustomPrompt && layoutPlaceholder.text?.paragraphs.some((p) => p.runs.length)) {
    return { body: {}, listStyle: [], paragraphs: layoutPlaceholder.text.paragraphs }
  }
  const prompt = ctx.options.placeholderPrompt(element.placeholder.type)
  return prompt ? { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: prompt, props: {} }] }] } : undefined
}

function textFrame(element: ShapeElement, chain: PlaceholderChain, rect: { x: number; y: number; w: number; h: number }, ctx: Context): VNode | undefined {
  if (ctx.options.omitText?.has(element.id)) return undefined
  let body = element.text
  let prompt = false
  if (!body || !body.paragraphs.some((paragraph) => paragraph.runs.length)) {
    body = promptBody(element, chain, ctx)
    prompt = true
    if (!body) return undefined
  }
  const props = mergeBody(chain)
  const insets = { l: px(props.insets?.l ?? 91_440), t: px(props.insets?.t ?? 45_720), r: px(props.insets?.r ?? 91_440), b: px(props.insets?.b ?? 45_720) }
  const levels = levelStyles(ctx.deck, ctx.chain.master, chain)
  const fontRef = inherit(chain, (item) => (item.type === 'shape' ? item.style?.font : undefined))
  const defaults: TextDefaults = {}
  if (fontRef?.color) defaults.color = fontRef.color
  if (fontRef?.idx === 'major') defaults.face = '+mj-lt'
  else if (fontRef?.idx === 'minor') defaults.face = '+mn-lt'
  const paragraphs = renderParagraphs(body.paragraphs, levels, ctx, autofitScale(props), defaults)
  let { x, y, w, h: height } = rect
  const vertical = props.vert && props.vert !== 'horz'
  const rotations: string[] = []
  if (vertical) {
    const cx = x + w / 2
    const cy = y + height / 2
    ;[w, height] = [height, w]
    x = cx - w / 2
    y = cy - height / 2
    rotations.push(`rotate(${props.vert === 'vert270' ? -90 : 90}deg)`)
  }
  if (props.rot) rotations.push(`rotate(${round(props.rot)}deg)`)
  const justify = { t: 'flex-start', ctr: 'center', b: 'flex-end', just: 'flex-start', dist: 'space-between' }[props.anchor ?? 't']
  const columns = props.numCol && props.numCol > 1
  const inner = h('div', {}, columns ? { 'column-count': props.numCol, 'column-gap': `${round(px(props.spcCol ?? 0))}px`, 'column-fill': 'auto', height: '100%' } : undefined, paragraphs)
  return h('div', { 'data-text-for': element.id, ...(prompt ? { 'data-prompt': '' } : {}) }, {
    position: 'absolute',
    left: `${round(x + insets.l)}px`,
    top: `${round(y + insets.t)}px`,
    width: `${round(Math.max(0, w - insets.l - insets.r))}px`,
    height: `${round(Math.max(0, height - insets.t - insets.b))}px`,
    display: 'flex',
    'flex-direction': 'column',
    'justify-content': justify,
    'white-space': props.wrap === 'none' ? 'nowrap' : undefined,
    transform: rotations.length ? rotations.join(' ') : undefined,
    overflow: 'visible',
    'pointer-events': 'none',
  }, [inner])
}

/* ------------------------------------------------------------------ elements */

function renderShape(element: ShapeElement, ctx: Context): VNode | undefined {
  const chain = placeholderChain(element, ctx.owner, ctx.chain.layout, ctx.chain.master)
  const xfrm = element.xfrm ?? inherit(chain, (item) => item.xfrm)
  if (!xfrm) {
    ctx.warn(`shape without a position: ${element.name}`)
    return undefined
  }
  const w = px(xfrm.w)
  const height = px(xfrm.h)
  const geometry = geometryOf(chain, w, height)
  const { fill, ph } = element.connector ? {} : resolvedFill(chain, ctx)
  const fillPaint = paint(fill, ctx, { w, h: height }, ph)
  const { line, ph: linePh } = resolvedLine(chain, ctx)
  const stroke = strokeAttributes(line, ctx, { w, h: height }, linePh)
  const paths: VNode[] = []
  for (const path of geometry.paths) {
    const filled = path.fill !== 'none' && !element.connector
    paths.push(s('path', { d: path.d, fill: filled ? fillPaint : 'none', ...(path.stroke ? stroke : { stroke: 'none' }) }))
    if (filled && fillPaint !== 'none' && path.fill !== 'norm') {
      const dark = path.fill.startsWith('darken')
      const amount = path.fill.endsWith('Less') ? 0.2 : 0.4
      paths.push(s('path', { d: path.d, fill: dark ? `rgba(0,0,0,${amount})` : `rgba(255,255,255,${amount})`, stroke: 'none' }))
    }
  }
  const children: VNode[] = [svgCanvas(w, height, paths, { h: xfrm.flipH, v: xfrm.flipV })]
  const rect = element.textXfrm
    ? { x: px(element.textXfrm.x - xfrm.x), y: px(element.textXfrm.y - xfrm.y), w: px(element.textXfrm.w), h: px(element.textXfrm.h) }
    : { x: geometry.textRect.l, y: geometry.textRect.t, w: geometry.textRect.r - geometry.textRect.l, h: geometry.textRect.b - geometry.textRect.t }
  const text = element.type === 'shape' ? textFrame(element, chain, rect, ctx) : undefined
  if (text) children.push(text)
  return box(element, xfrm, children)
}

function renderPicture(element: PictureElement, ctx: Context): VNode | undefined {
  const chain = placeholderChain(element, ctx.owner, ctx.chain.layout, ctx.chain.master)
  const xfrm = element.xfrm ?? inherit(chain, (item) => item.xfrm)
  if (!xfrm) return undefined
  const w = px(xfrm.w)
  const height = px(xfrm.h)
  const geometry = geometryOf(chain, w, height)
  const clip = ctx.id()
  ctx.defs.push(s('clipPath', { id: clip }, geometry.paths.filter((path) => path.fill !== 'none').map((path) => s('path', { d: path.d }))))
  const { line, ph } = resolvedLine(chain, ctx)
  const stroke = strokeAttributes(line, ctx, { w, h: height }, ph)
  const nodes: VNode[] = [s('g', { 'clip-path': `url(#${clip})` }, [imageNode(element.fill, { w, h: height }, ctx)])]
  if (stroke.stroke !== 'none') for (const path of geometry.paths) if (path.stroke) nodes.push(s('path', { d: path.d, fill: 'none', ...stroke }))
  const attrs: Record<string, string | undefined> = {}
  if (element.media) attrs['data-media'] = element.media.kind
  return box(element, xfrm, [svgCanvas(w, height, nodes, { h: xfrm.flipH, v: xfrm.flipV })], { attrs })
}

/** Children of a group in its box: the child coordinate space mapped onto the group's size. */
function mapChildren(children: readonly SlideElement[], space: GroupElement['child'], xfrm: Xfrm): SlideElement[] {
  const sx = space.w ? xfrm.w / space.w : 1
  const sy = space.h ? xfrm.h / space.h : 1
  const map = (value: Xfrm): Xfrm => ({ ...value, x: (value.x - space.x) * sx, y: (value.y - space.y) * sy, w: value.w * sx, h: value.h * sy })
  return children.map((child) => {
    if (!child.xfrm) return child
    const mapped = { ...child, xfrm: map(child.xfrm) } as SlideElement
    if (mapped.type === 'shape' && mapped.textXfrm) mapped.textXfrm = map(mapped.textXfrm)
    return mapped
  })
}

function renderGroupLike(element: SlideElement, xfrm: Xfrm, space: GroupElement['child'], children: readonly SlideElement[], ctx: Context, fill?: Fill): VNode {
  const inner = { ...ctx, ...(fill ? { groupFill: fill } : {}) }
  const nodes = sortByZ(mapChildren(children, space, xfrm)).map((child) => renderElement(child, inner)).filter((node): node is VNode => !!node)
  return box(element, xfrm, nodes, { flips: true })
}

function sortByZ(elements: readonly SlideElement[]): SlideElement[] {
  return [...elements].sort((a, b) => compareOrder({ order: a.z, id: a.id }, { order: b.z, id: b.id }))
}

const MEDIUM_STYLE_2_ACCENT_1 = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}'

function tableParts(table: TableElement, row: number, col: number): string[] {
  const parts = ['wholeTbl']
  const rows = table.rows.length
  const cols = table.columns.length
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
  if (flags.lastCol && col === cols - 1) parts.push('lastCol')
  if (flags.lastRow && row === rows - 1) parts.push('lastRow')
  if (flags.firstRow && row === 0) parts.push('firstRow')
  return parts
}

function cellBorder(style: TableStyle | undefined, parts: string[], side: 'left' | 'right' | 'top' | 'bottom', edge: boolean): Line | undefined {
  let line: Line | undefined
  for (const name of parts) {
    const borders = style?.parts[name]?.borders
    if (!borders) continue
    const inside = side === 'left' || side === 'right' ? borders.insideV : borders.insideH
    const value = borders[side] ?? (edge ? undefined : inside)
    if (value) line = value
  }
  return line
}

function renderTable(element: TableElement, ctx: Context): VNode | undefined {
  const xfrm = element.xfrm
  if (!xfrm) return undefined
  const style = (element.styleId ? ctx.deck.tableStyles[element.styleId] : undefined) ?? builtinTableStyle(element.styleId ?? (Object.keys(ctx.deck.tableStyles).length ? undefined : MEDIUM_STYLE_2_ACCENT_1))
  const fontFamily = fontStack(ctx.chain.theme.fonts.minor.latin)
  const colgroup = h('colgroup', {}, undefined, element.columns.map((column) => h('col', {}, { width: `${round(px(column.w))}px` })))
  const rows = element.rows.map((row, r) => {
    const cells: VNode[] = []
    row.cells.forEach((cell, c) => {
      if (cell.hMerge || cell.vMerge) return
      const parts = tableParts(element, r, c)
      let background: string | undefined = style?.background ? cssBackground(style.background, ctx) : undefined
      let textColor: Color | undefined
      let bold = false
      let italic = false
      for (const name of parts) {
        const part: TableStylePart | undefined = style?.parts[name]
        if (!part) continue
        if (part.fill) background = cssBackground(part.fill, ctx) ?? background
        else if (part.fillRef) {
          const fromTheme = styleFill({ fill: part.fillRef }, ctx.chain.theme)
          background = cssBackground(fromTheme.fill, ctx, fromTheme.ph) ?? background
        }
        if (part.textColor) textColor = part.textColor
        if (part.bold) bold = true
        if (part.italic) italic = true
      }
      if (cell.fill) background = cssBackground(cell.fill, ctx)
      const lastCol = c + (cell.gridSpan ?? 1) - 1 >= element.columns.length - 1
      const lastRow = r + (cell.rowSpan ?? 1) - 1 >= element.rows.length - 1
      const borders = {
        left: cell.borders?.l ?? cellBorder(style, parts, 'left', c === 0),
        right: cell.borders?.r ?? cellBorder(style, parts, 'right', lastCol),
        top: cell.borders?.t ?? cellBorder(style, parts, 'top', r === 0),
        bottom: cell.borders?.b ?? cellBorder(style, parts, 'bottom', lastRow),
      }
      const margins = cell.margins ?? {}
      const runs = (bold || italic)
        ? cell.text.paragraphs.map((paragraph) => ({ ...paragraph, runs: paragraph.runs.map((run) => ({ ...run, props: { ...(bold ? { bold: true } : {}), ...(italic ? { italic: true } : {}), ...run.props } })) }))
        : cell.text.paragraphs
      const chain: PlaceholderChain = { elements: [{ id: '', name: '', z: '', type: 'shape', text: cell.text }], category: 'none' }
      const paragraphs = ctx.options.omitText?.has(element.id) ? [] : renderParagraphs(runs, levelStyles(ctx.deck, ctx.chain.master, chain), ctx, NO_SCALE, { color: textColor ?? { kind: 'scheme', name: 'tx1' } })
      cells.push(h('td', {
        colspan: cell.gridSpan && cell.gridSpan > 1 ? String(cell.gridSpan) : undefined,
        rowspan: cell.rowSpan && cell.rowSpan > 1 ? String(cell.rowSpan) : undefined,
        'data-cell': `${row.id}/${element.columns[c]?.id ?? c}`,
      }, {
        background,
        'border-left': cssBorder(borders.left, ctx),
        'border-right': cssBorder(borders.right, ctx),
        'border-top': cssBorder(borders.top, ctx),
        'border-bottom': cssBorder(borders.bottom, ctx),
        padding: `${round(px(margins.t ?? 45_720))}px ${round(px(margins.r ?? 91_440))}px ${round(px(margins.b ?? 45_720))}px ${round(px(margins.l ?? 91_440))}px`,
        'vertical-align': { t: 'top', ctr: 'middle', b: 'bottom' }[cell.anchor ?? 't'],
        overflow: 'hidden',
        'font-family': fontFamily,
      }, paragraphs))
    })
    return h('tr', {}, { height: `${round(px(row.h))}px` }, cells)
  })
  const width = element.columns.reduce((sum, column) => sum + px(column.w), 0)
  const table = h('table', {}, { 'border-collapse': 'collapse', 'table-layout': 'fixed', width: `${round(width)}px`, background: cssBackground(element.fill, ctx) }, [colgroup, h('tbody', {}, undefined, rows)])
  return box(element, xfrm, [table], { extraStyle: { height: 'auto', 'min-height': `${round(px(xfrm.h))}px` } })
}

function renderChart(element: ChartElement, ctx: Context): VNode | undefined {
  const chain = placeholderChain(element, ctx.owner, ctx.chain.layout, ctx.chain.master)
  const xfrm = element.xfrm ?? inherit(chain, (item) => item.xfrm)
  if (!xfrm) return undefined
  const size = { w: px(xfrm.w), h: px(xfrm.h) }
  const custom = ctx.options.renderChart?.(element, size)
  if (custom) return box(element, xfrm, [custom])
  const fontSize = ((element.chart.textSize ?? 1800) / 100) * (96 / 72)
  const nodes = drawChart(element.chart, size.w, size.h, { colors: ctx.colors, fontFamily: fontStack(ctx.chain.theme.fonts.minor.latin), fontSize })
  return box(element, xfrm, [s('svg', { width: round(size.w), height: round(size.h), role: 'img', 'aria-label': element.chart.title ?? element.name }, nodes, { position: 'absolute', left: '0', top: '0' })])
}

function renderGraphic(element: GraphicElement, ctx: Context): VNode | undefined {
  const xfrm = element.xfrm
  if (!xfrm) return undefined
  const w = px(xfrm.w)
  const height = px(xfrm.h)
  if (element.children?.length) return renderGroupLike(element, xfrm, { x: 0, y: 0, w: xfrm.w, h: xfrm.h }, element.children, ctx)
  if (element.fallback) return box(element, xfrm, [svgCanvas(w, height, [imageNode(element.fallback, { w, h: height }, ctx)])])
  ctx.warn(`${element.kind} drawn as a placeholder`)
  return box(element, xfrm, [svgCanvas(w, height, [s('rect', { width: round(w), height: round(height), fill: '#F4F4F5', stroke: '#A1A1AA', 'stroke-dasharray': '4 3' })])])
}

function renderElement(element: SlideElement, ctx: Context): VNode | undefined {
  if (element.hidden || ctx.options.hide?.has(element.id)) return undefined
  switch (element.type) {
    case 'shape': return renderShape(element, ctx)
    case 'picture': return renderPicture(element, ctx)
    case 'group': return element.xfrm ? renderGroupLike(element, element.xfrm, element.child, element.children, ctx, element.fill) : undefined
    case 'table': return renderTable(element, ctx)
    case 'chart': return renderChart(element, ctx)
    case 'graphic': return renderGraphic(element, ctx)
  }
  return undefined
}

/* ------------------------------------------------------------------ slides */

function frame(deck: Deck, ctx: Context, owner: Owner, layers: VNode[]): RenderedSlide & { warnings: string[] } {
  const width = px(clampSlideDimension(deck.size.cx, 12_192_000))
  const height = px(clampSlideDimension(deck.size.cy, 6_858_000))
  const background = resolveBackground(ctx.chain, owner)
  const fill = background.fill ? paint(background.fill, ctx, { w: width, h: height }, background.ph) : '#FFFFFF'
  const backdrop = s('svg', { width: round(width), height: round(height), 'aria-hidden': 'true' }, [
    s('defs', {}, ctx.defs),
    s('rect', { width: round(width), height: round(height), fill: fill === 'none' ? '#FFFFFF' : fill }),
  ], { position: 'absolute', left: '0', top: '0' })
  const node = h('div', { 'data-slide': '' }, {
    position: 'relative',
    width: `${round(width)}px`,
    height: `${round(height)}px`,
    overflow: 'hidden',
    'background-color': '#FFFFFF',
    'text-align': 'left',
    'line-height': 'normal',
    'font-kerning': 'normal',
    '-webkit-font-smoothing': 'antialiased',
  }, [backdrop, ...layers])
  return { node, width: round(width), height: round(height), warnings: [] }
}

const notPlaceholder = (element: SlideElement) => !element.placeholder

/** Draws a slide. `slide` is a slide of `deck` or a live one read from the document. */
export function renderSlide(deck: Deck, slide: Slide, options: RenderOptions = {}): RenderedSlide {
  const warnings = new Set<string>()
  const chain = partChain(deck, { slide })
  if (!chain.layout) warnings.add(`slide ${slide.id} has no layout`)
  const position = deck.slides.findIndex((item) => item.id === slide.id)
  const slideNumber = options.slideNumber ?? (deck.firstSlideNumber ?? 1) + Math.max(0, position)
  const ctx = context(deck, chain, options, slideNumber, warnings)
  const layers: VNode[] = []
  const showMaster = slide.showMasterShapes !== false
  if (showMaster && chain.master && chain.layout?.showMasterShapes !== false) {
    ctx.owner = 'master'
    for (const element of sortByZ(chain.master.elements.filter(notPlaceholder))) {
      const node = renderElement(element, ctx)
      if (node) layers.push(node)
    }
  }
  if (showMaster && chain.layout) {
    ctx.owner = 'layout'
    for (const element of sortByZ(chain.layout.elements.filter(notPlaceholder))) {
      const node = renderElement(element, ctx)
      if (node) layers.push(node)
    }
  }
  ctx.owner = 'slide'
  for (const element of sortByZ(slide.elements)) {
    const node = renderElement(element, ctx)
    if (node) layers.push(node)
  }
  const out = frame(deck, ctx, 'slide', layers)
  out.node.attrs = { ...out.node.attrs, 'data-slide': slide.id }
  out.warnings = [...warnings]
  return out
}

/** Draws a layout as the layout picker shows it: master decorations, then all its placeholders. */
export function renderLayout(deck: Deck, layoutId: string, options: RenderOptions = {}): RenderedSlide {
  const warnings = new Set<string>()
  const chain = partChain(deck, { layoutId })
  const ctx = context(deck, chain, options, 1, warnings)
  const layers: VNode[] = []
  if (chain.master && chain.layout?.showMasterShapes !== false) {
    ctx.owner = 'master'
    for (const element of sortByZ(chain.master.elements.filter(notPlaceholder))) {
      const node = renderElement(element, ctx)
      if (node) layers.push(node)
    }
  }
  ctx.owner = 'layout'
  for (const element of sortByZ(chain.layout?.elements ?? [])) {
    // Inherit from the master, as a slide would.
    const node = element.placeholder ? renderLayoutPlaceholder(element, ctx) : renderElement(element, ctx)
    if (node) layers.push(node)
  }
  const out = frame(deck, ctx, 'layout', layers)
  out.node.attrs = { ...out.node.attrs, 'data-layout': layoutId }
  out.warnings = [...warnings]
  return out
}

function renderLayoutPlaceholder(element: SlideElement, ctx: Context): VNode | undefined {
  // Layout placeholders inherit from the master: draw them with the slide rules and the layout as the "slide".
  const layoutAsSlide: Context = { ...ctx, owner: 'slide', chain: { ...ctx.chain, layout: { ...ctx.chain.layout!, elements: [] } } }
  return renderElement(element, layoutAsSlide)
}

/** A slide as an HTML string (server previews, tests). */
export function renderSlideHtml(deck: Deck, slide: Slide, options: RenderOptions = {}): string {
  return toHtml(renderSlide(deck, slide, options).node)
}

export type { Context as RenderContext }
