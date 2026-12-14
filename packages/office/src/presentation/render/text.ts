/**
 * Text as HTML, following the rules measured against PowerPoint:
 * - single line spacing is 1.2 × the font size for every font (not the font's own metrics);
 * - percentage spacing (line, before, after) is relative to that 1.2 × size line;
 * - `normAutofit` uses the scale and line-spacing reduction stored in the file, and the reduction
 *   is subtracted (90 % spacing with a 20 % reduction draws at 70 %);
 * - space before the first paragraph of a body is ignored;
 * - an empty paragraph, or one ending in a line break, still takes a line (a zero-width span);
 * - the paragraph's strut uses the first run's font and size, or Chrome aligns two fonts'
 *   baselines and inflates every line.
 */
import type { AssetRef, BodyProps, Bullet, Color, ListStyle, Paragraph, ParaProps, RunProps, Spacing, Theme } from '../model.js'
import { colorCss } from './color.js'
import { fontStack, themeFont } from './fonts.js'
import { px, round, type PaintContext } from './paint.js'
import { mergePara, mergeRun } from './resolve.js'
import { h, type Styles, type VNode } from './vnode.js'

export interface TextContext extends PaintContext {
  theme: Pick<Theme, 'fonts'>
  /** The number a `slidenum` field shows. */
  slideNumber: number
}

export interface TextScale {
  /** Font scale (1 = as written). */
  font: number
  /** Line spacing reduction as a fraction (0.2 = 20 points of percentage spacing). */
  spacingReduction: number
}

export const NO_SCALE: TextScale = Object.freeze({ font: 1, spacingReduction: 0 })

export function autofitScale(body: BodyProps): TextScale {
  if (body.autofit?.kind !== 'normal') return NO_SCALE
  return { font: (body.autofit.fontScale ?? 100_000) / 100_000, spacingReduction: (body.autofit.lnSpcReduction ?? 0) / 100_000 }
}

/** Defaults for text that has no style of its own: a shape style's font reference. */
export interface TextDefaults {
  color?: Color
  /** `+mj-lt` or `+mn-lt`. */
  face?: string
}

const ptToPx = (pt: number) => (pt * 96) / 72
const DEFAULT_SIZE = 1800

/** Wingdings bullet characters as Unicode, for machines without the symbol fonts. */
const WINGDINGS: Record<string, string> = {
  'Ø': '➢', '§': '▪', q: '❑', 'ü': '✔', v: '❖', n: '■', l: '●', 'à': '➔', 'Ü': '➢', 'û': '✗', o: '□', p: '◆', u: '◆', 'ð': '⇨', 'è': '➔',
  'Ÿ': '•', w: '⬥', 'Ö': '➝',
}
const SYMBOL_FONT = /wingdings|symbol|webdings/i

/** The text an automatic number shows (`arabicPeriod` 3 → `3.`, `romanUcParenR` 4 → `IV)`). */
export function autoNumberText(scheme: string, n: number): string {
  const roman = (value: number) => {
    const table: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
    let out = ''
    let rest = Math.max(1, Math.min(3999, value))
    for (const [v, r] of table) while (rest >= v) { out += r; rest -= v }
    return out
  }
  const alpha = (value: number) => {
    const v = Math.max(1, Number.isFinite(value) ? Math.floor(value) : 1)
    const letter = String.fromCharCode(97 + ((v - 1) % 26))
    return letter.repeat(Math.min(10, Math.floor((v - 1) / 26) + 1))
  }
  let core = String(n)
  if (scheme.startsWith('alphaLc')) core = alpha(n)
  else if (scheme.startsWith('alphaUc')) core = alpha(n).toUpperCase()
  else if (scheme.startsWith('romanLc')) core = roman(n)
  else if (scheme.startsWith('romanUc')) core = roman(n).toUpperCase()
  else if (scheme.startsWith('circleNum')) core = n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : String(n)
  if (scheme.endsWith('ParenBoth')) return `(${core})`
  if (scheme.endsWith('ParenR')) return `${core})`
  if (scheme.endsWith('Period')) return `${core}.`
  if (scheme.endsWith('Minus')) return `- ${core} -`
  if (scheme.endsWith('Plain') || scheme.startsWith('circleNum')) return core
  return core
}

function spacingPx(spacing: Spacing | undefined, sizePt: number, scale: TextScale): number {
  if (!spacing) return 0
  if ('pts' in spacing) return ptToPx(spacing.pts)
  return ptToPx((spacing.pct / 100) * sizePt * 1.2) * (1 - scale.spacingReduction)
}

function runFill(props: RunProps, defaults: TextDefaults): Color | 'none' | undefined {
  const fill = props.fill
  if (fill?.kind === 'solid') return fill.color
  if (fill?.kind === 'gradient') return fill.stops[0]?.color
  if (fill?.kind === 'none') return 'none'
  return defaults.color
}

const UNDERLINE_STYLE: Record<string, string> = {
  dbl: 'double', dotted: 'dotted', dottedHeavy: 'dotted', dash: 'dashed', dashHeavy: 'dashed', dashLong: 'dashed', dashLongHeavy: 'dashed',
  dotDash: 'dashed', dotDashHeavy: 'dashed', dotDotDash: 'dashed', dotDotDashHeavy: 'dashed', wavy: 'wavy', wavyHeavy: 'wavy', wavyDbl: 'wavy',
}

/** CSS for a run with its inherited properties merged in. */
export function runStyle(props: RunProps, ctx: TextContext, scale: TextScale, defaults: TextDefaults = {}): Styles {
  const sizePt = ((props.size ?? DEFAULT_SIZE) / 100) * scale.font
  const face = themeFont(props.latin ?? defaults.face, ctx.theme) ?? ctx.theme.fonts.minor.latin
  const style: Styles = {
    'font-size': `${round(ptToPx(sizePt))}px`,
    'font-family': fontStack(face, themeFont(props.ea, ctx.theme)),
    'font-weight': props.bold ? 'bold' : 'normal',
    'font-style': props.italic ? 'italic' : 'normal',
  }
  const decorations: string[] = []
  if (props.underline && props.underline !== 'none') decorations.push('underline')
  if (props.strike && props.strike !== 'noStrike') decorations.push('line-through')
  if (props.link && !decorations.includes('underline')) decorations.push('underline')
  if (decorations.length) style['text-decoration-line'] = decorations.join(' ')
  const underlineStyle = props.underline ? UNDERLINE_STYLE[props.underline] : undefined
  if (props.strike === 'dblStrike') style['text-decoration-style'] = 'double'
  else if (underlineStyle) style['text-decoration-style'] = underlineStyle
  const fill = runFill(props, defaults)
  const color = props.link && !props.fill ? colorCss({ kind: 'scheme', name: 'hlink' }, ctx.colors) : fill === 'none' ? 'transparent' : fill ? colorCss(fill, ctx.colors) : '#000000'
  style.color = color
  if (props.spacing) style['letter-spacing'] = `${round(ptToPx(props.spacing / 100) * scale.font)}px`
  if (props.caps === 'all') style['text-transform'] = 'uppercase'
  else if (props.caps === 'small') style['font-variant-caps'] = 'small-caps'
  if (props.baseline) {
    style['font-size'] = `${round(ptToPx(sizePt) * (2 / 3))}px`
    style['vertical-align'] = `${round(ptToPx(sizePt) * (props.baseline / 100_000))}px`
  }
  if (props.highlight) style['background-color'] = colorCss(props.highlight, ctx.colors)
  return style
}

function bulletNode(bullet: Bullet, first: RunProps, ctx: TextContext, scale: TextScale, defaults: TextDefaults, counter: number, indentPx: number): VNode | undefined {
  let text = ''
  let face: string | undefined = bullet.font && bullet.font !== 'text' ? bullet.font : undefined
  let picture: AssetRef | undefined
  if (bullet.type === 'char' && bullet.char) {
    text = bullet.char
    if (face && SYMBOL_FONT.test(face)) {
      const code = text.charCodeAt(0)
      const low = String.fromCharCode(code >= 0xf000 ? code - 0xf000 : code)
      text = (/wingdings/i.test(face) ? WINGDINGS[low] : undefined) ?? '•'
      face = undefined
    }
  } else if (bullet.type === 'autonum') {
    text = autoNumberText(bullet.scheme ?? 'arabicPeriod', counter)
  } else if (bullet.type === 'picture') {
    picture = bullet.picture
    text = '•'
  }
  if (!text) return undefined
  const firstSize = first.size ?? DEFAULT_SIZE
  const size = bullet.size === undefined || bullet.size === 'text' ? firstSize : 'pct' in bullet.size ? (firstSize * bullet.size.pct) / 100 : bullet.size.pts * 100
  const props: RunProps = { ...first, size, underline: undefined, strike: undefined, link: undefined, baseline: undefined, highlight: undefined }
  if (face) props.latin = face
  if (bullet.color && bullet.color !== 'text') props.fill = { kind: 'solid', color: bullet.color }
  const style: Styles = { ...runStyle(props, ctx, scale, defaults), 'text-decoration-line': 'none', 'white-space': 'nowrap' }
  // A hanging indent gives the bullet its own column; otherwise it is followed by a small gap.
  // Large numbers can be wider than the hanging indent. Keep the marker on
  // one line and make room for it instead of overlapping the first word.
  if (indentPx < 0) Object.assign(style, { display: 'inline-block', 'min-width': `${round(-indentPx)}px`, 'box-sizing': 'border-box', 'padding-right': '0.15em', 'text-indent': '0' })
  else style['padding-right'] = '0.4em'
  const url = picture ? ctx.assetUrl(picture) : undefined
  if (url) {
    const edge = round(ptToPx((size / 100) * scale.font))
    return h('span', { 'data-bullet': '' }, style, [h('img', { src: url, alt: '' }, { width: `${edge}px`, height: `${edge}px`, 'vertical-align': 'middle' })])
  }
  return h('span', { 'data-bullet': '', 'aria-hidden': 'true' }, style, [text])
}

function fieldText(fieldType: string, text: string, ctx: TextContext): string {
  if (fieldType === 'slidenum') return String(ctx.slideNumber)
  return text
}

/**
 * Paragraphs as `<p>` nodes. `levels` is the inherited list style; `defaults` the shape style's
 * font colour and face, which sit between the list style and the runs.
 */
export function renderParagraphs(paragraphs: readonly Paragraph[], levels: ListStyle, ctx: TextContext, scale: TextScale, defaults: TextDefaults = {}): VNode[] {
  const counters: number[] = []
  const schemes: string[] = []
  return paragraphs.map((paragraph, index) => {
    const level = Math.min(8, Math.max(0, paragraph.props.level ?? 0))
    const props: ParaProps = mergePara(levels[level], paragraph.props)
    const baseRun = mergeRun(props.defRun, defaults.face ? { latin: defaults.face } : undefined, defaults.color ? { fill: { kind: 'solid', color: defaults.color } } : undefined)
    const firstRun = mergeRun(baseRun, paragraph.runs.find((run) => run.kind !== 'break')?.props ?? paragraph.endProps)
    const sizePt = ((firstRun.size ?? DEFAULT_SIZE) / 100) * scale.font
    const face = themeFont(firstRun.latin, ctx.theme) ?? ctx.theme.fonts.minor.latin
    let lineHeight: string
    if (props.lineSpacing && 'pts' in props.lineSpacing) lineHeight = `${round(ptToPx(props.lineSpacing.pts) * scale.font)}px`
    else lineHeight = String(round(1.2 * Math.max(0.1, (props.lineSpacing?.pct ?? 100) / 100 - scale.spacingReduction)))
    const marL = px(props.marL ?? 0)
    const indent = px(props.indent ?? 0)
    const align = { l: 'left', ctr: 'center', r: 'right', just: 'justify', justLow: 'justify', dist: 'justify', thaiDist: 'justify' }[props.align ?? 'l']
    const style: Styles = {
      margin: '0',
      'padding-left': `${round(marL)}px`,
      'text-indent': `${round(indent)}px`,
      'text-align': align,
      'line-height': lineHeight,
      'margin-top': `${index === 0 ? 0 : round(spacingPx(props.spaceBefore, sizePt, scale))}px`,
      'margin-bottom': `${round(spacingPx(props.spaceAfter, sizePt, scale))}px`,
      'font-size': `${round(ptToPx(sizePt))}px`,
      'font-family': fontStack(face),
      'tab-size': `${round(px(props.defTab ?? 914_400))}px`,
      'white-space': 'pre-wrap',
      'overflow-wrap': 'break-word',
    }
    if (props.align === 'dist') style['text-align-last'] = 'justify'
    if (props.rtl) style.direction = 'rtl'
    const hasText = paragraph.runs.some((run) => run.kind === 'field' || (run.kind === 'text' && run.text.length > 0))
    const children: VNode[] = []
    const bullet = props.bullet
    if (bullet?.type === 'autonum') {
      const key = `${bullet.scheme ?? ''}:${bullet.startAt ?? 1}`
      if (schemes[level] !== key || counters[level] === undefined) {
        schemes[level] = key
        counters[level] = (bullet.startAt ?? 1) - 1
      }
      if (hasText) counters[level] = counters[level]! + 1
      counters.length = level + 1
    } else {
      // Numbering restarts after a paragraph at the same or a lower level without it.
      counters.length = level
      schemes.length = level
    }
    if (bullet && bullet.type && bullet.type !== 'none' && hasText) {
      const node = bulletNode(bullet, firstRun, ctx, scale, defaults, counters[level] ?? 1, indent)
      if (node) children.push(node)
    }
    for (const run of paragraph.runs) {
      if (run.kind === 'break') {
        children.push(h('br'))
        continue
      }
      const runProps = mergeRun(baseRun, run.props)
      const text = run.kind === 'field' ? fieldText(run.fieldType, run.text, ctx) : run.text
      const attrs: Record<string, string | undefined> = {}
      if (run.kind === 'field') attrs['data-field'] = run.fieldType
      if (runProps.link?.url) attrs['data-link-url'] = runProps.link.url
      if (runProps.link?.slide) attrs['data-link-slide'] = runProps.link.slide
      if (runProps.link?.action) attrs['data-link-action'] = runProps.link.action
      if (runProps.link?.tooltip) attrs.title = runProps.link.tooltip
      children.push(h('span', attrs, runStyle(runProps, ctx, scale, defaults), [text]))
    }
    const last = paragraph.runs[paragraph.runs.length - 1]
    if (!hasText || last?.kind === 'break') {
      children.push(h('span', {}, runStyle(mergeRun(baseRun, paragraph.endProps), ctx, scale, defaults), ['​']))
    }
    return h('p', {}, style, children)
  })
}
