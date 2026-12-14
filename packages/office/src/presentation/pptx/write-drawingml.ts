/**
 * DrawingML writing shared by every part: the mirror of `./drawingml.ts`. Colours, fills, lines,
 * text bodies, geometry, transforms, style references, and hyperlinks, each written in schema
 * order with whatever the parser kept unmodelled put back in its place.
 */
import type {
  AssetRef, BodyProps, Bullet, Color, ColorMod, Fill, Geometry, Hyperlink, ImageFill, Line, LineEnd, ListStyle, ParaProps, Paragraph,
  Rect, Run, RunProps, Spacing, StyleRefs, TextBody, Xfrm,
} from '../model.js'
import { escapeXmlText as escape } from '../../ooxml/xml.js'
import { angle, attrs as attrsOf, el, int, ordered, rotation, sanitizeXmlFragment, type Attrs, type Child } from './xml-out.js'

/** What writing DrawingML needs from the part being written. */
export interface DrawingContext {
  /** The relationship id of a picture in this part, or undefined when its bytes are missing. */
  image(asset: AssetRef): string | undefined
  /** The relationship id of an external hyperlink. */
  hyperlink(url: string): string
  /** The relationship id of a link to another slide, or undefined when that slide is gone. */
  slideLink(slideId: string): string | undefined
  /** A new GUID for a text field (`{XXXXXXXX-…}`), stable for the same part and position. */
  guid(): string
}

/* ------------------------------------------------------------------ colours */

/** Colour transforms defined by ECMA-376 DrawingML (`EG_ColorTransform`). */
const ALLOWED_COLOR_MODS = new Set([
  'tint', 'shade', 'comp', 'inv', 'gray',
  'alpha', 'alphaOff', 'alphaMod',
  'hue', 'hueOff', 'hueMod',
  'sat', 'satOff', 'satMod',
  'lum', 'lumOff', 'lumMod',
  'red', 'redOff', 'redMod',
  'green', 'greenOff', 'greenMod',
  'blue', 'blueOff', 'blueMod',
  'gamma', 'invGamma',
])

/** Colour transforms that take no value. */
const VALUELESS_MODS = new Set(['comp', 'inv', 'gray', 'gamma', 'invGamma'])

function mods(list: readonly ColorMod[] | undefined): string {
  return (list ?? [])
    .filter((mod) => ALLOWED_COLOR_MODS.has(mod.kind))
    .map((mod) => (VALUELESS_MODS.has(mod.kind) ? el(`a:${mod.kind}`) : el(`a:${mod.kind}`, { val: int(mod.val) })))
    .join('')
}

export function colorXml(color: Color): string {
  switch (color.kind) {
    case 'srgb': return el('a:srgbClr', { val: /^[0-9A-F]{6}$/i.test(color.hex) ? color.hex.toUpperCase() : '000000' }, mods(color.mods))
    case 'scheme': return el('a:schemeClr', { val: color.name }, mods(color.mods))
    case 'system': return el('a:sysClr', { val: color.name, lastClr: color.lastColor }, mods(color.mods))
    case 'preset': return el('a:prstClr', { val: color.name }, mods(color.mods))
    case 'scrgb': return el('a:scrgbClr', { r: int(color.r), g: int(color.g), b: int(color.b) }, mods(color.mods))
    case 'hsl': return el('a:hslClr', { hue: int(color.hue * 60_000), sat: int(color.sat * 1000), lum: int(color.lum * 1000) }, mods(color.mods))
  }
}

/* ------------------------------------------------------------------ fills */

const pct1000 = (value: number | undefined) => int((value ?? 0) * 1000)
const rectAttrs = (rect: Rect | undefined): Attrs => (rect ? { l: pct1000(rect.l) || undefined, t: pct1000(rect.t) || undefined, r: pct1000(rect.r) || undefined, b: pct1000(rect.b) || undefined } : {})

/** The `a:blip` and what follows it inside a blip fill. */
function blipFillContent(fill: ImageFill, ctx: DrawingContext): string {
  const embed = fill.image ? ctx.image(fill.image) : undefined
  const link = !embed && fill.link ? ctx.hyperlink(fill.link) : undefined
  const svg = fill.svg ? ctx.image(fill.svg) : undefined
  const blipChildren: Child[] = []
  if (fill.alpha !== undefined && fill.alpha < 100) blipChildren.push(el('a:alphaModFix', { amt: pct1000(fill.alpha) }))
  if (fill.duotone) blipChildren.push(el('a:duotone', {}, colorXml(fill.duotone[0]), colorXml(fill.duotone[1])))
  if (fill.grayscale) blipChildren.push(el('a:grayscl'))
  if (fill.effects) blipChildren.push(sanitizeXmlFragment(fill.effects))
  if (svg) {
    blipChildren.push(el('a:extLst', {}, el('a:ext', { uri: '{96DAC541-7B7A-43D3-8B79-37D633B846F1}' }, el('asvg:svgBlip', { 'xmlns:asvg': 'http://schemas.microsoft.com/office/drawing/2016/SVG/main', 'r:embed': svg }))))
  }
  const blip = embed || link || blipChildren.length ? el('a:blip', { 'r:embed': embed, 'r:link': link }, ...blipChildren) : ''
  const crop = fill.crop ? el('a:srcRect', rectAttrs(fill.crop)) : ''
  const mode = fill.tile
    ? el('a:tile', { tx: fill.tile.tx === undefined ? undefined : int(fill.tile.tx), ty: fill.tile.ty === undefined ? undefined : int(fill.tile.ty), sx: int(fill.tile.sx * 100_000), sy: int(fill.tile.sy * 100_000), flip: fill.tile.flip, algn: fill.tile.align })
    : el('a:stretch', {}, el('a:fillRect', rectAttrs(fill.stretch)))
  return blip + crop + mode
}

/** A picture fill as `a:blipFill` (shapes, backgrounds) or `p:blipFill` (pictures). */
export function blipFillXml(fill: ImageFill, ctx: DrawingContext, tag: 'a:blipFill' | 'p:blipFill' = 'a:blipFill'): string {
  return el(tag, { dpi: fill.dpi, rotWithShape: fill.rotWithShape }, blipFillContent(fill, ctx))
}

export function fillXml(fill: Fill | undefined, ctx: DrawingContext): string {
  if (!fill) return ''
  switch (fill.kind) {
    case 'none': return el('a:noFill')
    case 'group': return el('a:grpFill')
    case 'solid': return el('a:solidFill', {}, colorXml(fill.color))
    case 'pattern': return el('a:pattFill', { prst: fill.preset }, el('a:fgClr', {}, colorXml(fill.fg)), el('a:bgClr', {}, colorXml(fill.bg)))
    case 'image': return blipFillXml(fill, ctx)
    case 'gradient': {
      const stops = fill.stops.length ? [...fill.stops] : []
      if (!stops.length) return el('a:noFill')
      // A gradient needs two stops; one stop is a solid colour.
      if (stops.length === 1) stops.push({ ...stops[0]!, pos: 100 })
      const list = el('a:gsLst', {}, ...stops.map((stop) => el('a:gs', { pos: Math.max(0, Math.min(100_000, pct1000(stop.pos))) }, colorXml(stop.color))))
      const shade = fill.path
        ? el('a:path', { path: fill.path }, fill.focus ? el('a:fillToRect', rectAttrs(fill.focus)) : '')
        : fill.angle !== undefined || fill.scaled !== undefined ? el('a:lin', { ang: angle(fill.angle) ?? 0, scaled: fill.scaled }) : ''
      return el('a:gradFill', { flip: fill.flip, rotWithShape: fill.rotWithShape }, list, shade, fill.tileRect ? el('a:tileRect', rectAttrs(fill.tileRect)) : '')
    }
  }
}

/* ------------------------------------------------------------------ lines */

const lineEnd = (tag: string, end: LineEnd | undefined) => (end ? el(tag, { type: end.type, w: end.w, len: end.len }) : '')

export function lineXml(line: Line | undefined, ctx: DrawingContext, tag = 'a:ln'): string {
  if (!line) return ''
  const fill = line.fill && line.fill.kind !== 'image' && line.fill.kind !== 'group' ? fillXml(line.fill, ctx) : ''
  const dash = typeof line.dash === 'string'
    ? el('a:prstDash', { val: line.dash })
    : Array.isArray(line.dash) && line.dash.length >= 2
      ? el('a:custDash', {}, ...pairs(line.dash).map(([d, sp]) => el('a:ds', { d: pct1000(d), sp: pct1000(sp) })))
      : ''
  const join = line.join === 'round' ? el('a:round') : line.join === 'bevel' ? el('a:bevel') : line.join === 'miter' ? el('a:miter', { lim: line.miterLimit === undefined ? undefined : int(line.miterLimit) }) : ''
  return el(tag, { w: line.width === undefined ? undefined : Math.max(0, int(line.width)), cap: line.cap, cmpd: line.compound, algn: line.align }, fill, dash, join, lineEnd('a:headEnd', line.head), lineEnd('a:tailEnd', line.tail))
}

function pairs(values: readonly number[]): [number, number][] {
  const out: [number, number][] = []
  for (let i = 0; i + 1 < values.length; i += 2) out.push([values[i]!, values[i + 1]!])
  return out
}

/* ------------------------------------------------------------------ hyperlinks */

/** `a:hlinkClick` (or another hyperlink tag) for a link, or '' when its target is gone. */
export function hyperlinkXml(link: Hyperlink | undefined, ctx: DrawingContext, tag = 'a:hlinkClick'): string {
  if (!link) return ''
  if (link.url) return el(tag, { 'r:id': ctx.hyperlink(link.url), action: link.action, tooltip: link.tooltip })
  if (link.slide) {
    const id = ctx.slideLink(link.slide)
    return id ? el(tag, { 'r:id': id, action: link.action ?? 'ppaction://hlinksldjump', tooltip: link.tooltip }) : ''
  }
  // Actions without a target (next slide, end show, …) carry an empty id, as PowerPoint writes them.
  return link.action ? el(tag, { 'r:id': '', action: link.action, tooltip: link.tooltip }) : ''
}

/* ------------------------------------------------------------------ text */

const RPR_SEQUENCE = ['ln', 'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'effectLst', 'effectDag', 'highlight', 'uLnTx', 'uLn', 'uFillTx', 'uFill', 'latin', 'ea', 'cs', 'sym', 'hlinkClick', 'hlinkMouseOver', 'rtl', 'extLst']

/** Run properties (`a:rPr`, `a:endParaRPr`, `a:defRPr`), or '' when there are none and `always` is not set. */
function runPropsXml(tag: string, props: RunProps | undefined, ctx: DrawingContext, always = false): string {
  if (!props || !Object.keys(props).length) return always ? el(tag) : ''
  const values: Attrs = {
    ...props.extra?.attrs,
    lang: props.lang,
    altLang: props.altLang,
    sz: props.size === undefined ? undefined : Math.max(100, Math.min(400_000, int(props.size))),
    b: props.bold,
    i: props.italic,
    u: props.underline,
    strike: props.strike,
    cap: props.caps,
    spc: props.spacing === undefined ? undefined : int(props.spacing),
    baseline: props.baseline === undefined ? undefined : int(props.baseline),
  }
  const font = (name: string, face: string | undefined) => (face === undefined ? '' : el(name, { typeface: face }))
  const children = ordered(RPR_SEQUENCE, [
    ['solidFill', props.fill && props.fill.kind !== 'group' ? fillXml(props.fill, ctx) : ''],
    ['highlight', props.highlight ? el('a:highlight', {}, colorXml(props.highlight)) : ''],
    ['latin', font('a:latin', props.latin)],
    ['ea', font('a:ea', props.ea)],
    ['cs', font('a:cs', props.cs)],
    ['sym', font('a:sym', props.sym)],
    ['hlinkClick', hyperlinkXml(props.link, ctx)],
  ], props.extra?.xml)
  return el(tag, values, children)
}

const spacingXml = (tag: string, spacing: Spacing | undefined) => {
  if (!spacing) return ''
  return el(tag, {}, 'pct' in spacing ? el('a:spcPct', { val: int(spacing.pct * 1000) }) : el('a:spcPts', { val: Math.max(0, Math.min(158_400, int(spacing.pts * 100))) }))
}

function bulletXml(bullet: Bullet | undefined, ctx: DrawingContext): [string, Child][] {
  if (!bullet) return []
  const out: [string, Child][] = []
  if (bullet.color === 'text') out.push(['buClrTx', el('a:buClrTx')])
  else if (bullet.color) out.push(['buClr', el('a:buClr', {}, colorXml(bullet.color))])
  if (bullet.size === 'text') out.push(['buSzTx', el('a:buSzTx')])
  else if (bullet.size && 'pct' in bullet.size) out.push(['buSzPct', el('a:buSzPct', { val: Math.max(25_000, Math.min(400_000, int(bullet.size.pct * 1000))) })])
  else if (bullet.size && 'pts' in bullet.size) out.push(['buSzPts', el('a:buSzPts', { val: Math.max(100, Math.min(400_000, int(bullet.size.pts * 100))) })])
  if (bullet.font === 'text') out.push(['buFontTx', el('a:buFontTx')])
  else if (bullet.font) out.push(['buFont', el('a:buFont', { typeface: bullet.font })])
  switch (bullet.type) {
    case 'none': out.push(['buNone', el('a:buNone')]); break
    case 'char': out.push(['buChar', el('a:buChar', { char: bullet.char || '•' })]); break
    case 'autonum': out.push(['buAutoNum', el('a:buAutoNum', { type: bullet.scheme ?? 'arabicPeriod', startAt: bullet.startAt === undefined ? undefined : Math.max(1, Math.min(32_767, int(bullet.startAt))) })]); break
    case 'picture': {
      const id = bullet.picture ? ctx.image(bullet.picture) : undefined
      // A picture bullet whose picture is gone becomes a plain one.
      out.push(id ? ['buBlip', el('a:buBlip', {}, el('a:blip', { 'r:embed': id }))] : ['buChar', el('a:buChar', { char: '•' })])
      break
    }
  }
  return out
}

const PPR_SEQUENCE = ['lnSpc', 'spcBef', 'spcAft', 'buClrTx', 'buClr', 'buSzTx', 'buSzPct', 'buSzPts', 'buFontTx', 'buFont', 'buNone', 'buAutoNum', 'buChar', 'buBlip', 'tabLst', 'defRPr', 'extLst']

/** Paragraph properties (`a:pPr`, `a:lvl1pPr`, …), or '' when there are none and `always` is not set. */
function paraPropsXml(tag: string, props: ParaProps | undefined, ctx: DrawingContext, always = false): string {
  if (!props || !Object.keys(props).length) return always ? el(tag) : ''
  const values: Attrs = {
    ...props.extra?.attrs,
    marL: props.marL === undefined ? undefined : Math.max(0, Math.min(51_206_400, int(props.marL))),
    lvl: props.level ? Math.min(8, Math.max(0, int(props.level))) : undefined,
    indent: props.indent === undefined ? undefined : Math.max(-51_206_400, Math.min(51_206_400, int(props.indent))),
    algn: props.align,
    defTabSz: props.defTab === undefined ? undefined : int(props.defTab),
    rtl: props.rtl,
    fontAlgn: props.fontAlign,
  }
  const children = ordered(PPR_SEQUENCE, [
    ['lnSpc', spacingXml('a:lnSpc', props.lineSpacing)],
    ['spcBef', spacingXml('a:spcBef', props.spaceBefore)],
    ['spcAft', spacingXml('a:spcAft', props.spaceAfter)],
    ...bulletXml(props.bullet, ctx),
    ['tabLst', props.tabs?.length ? el('a:tabLst', {}, ...props.tabs.map((tab) => el('a:tab', { pos: int(tab.pos), algn: tab.align }))) : ''],
    ['defRPr', runPropsXml('a:defRPr', props.defRun, ctx)],
  ], props.extra?.xml)
  return el(tag, values, children)
}

/** A list style (`a:lstStyle`, `p:titleStyle`, …): nine levels, written when defined. */
export function listStyleXml(tag: string, style: ListStyle | undefined, ctx: DrawingContext, always = true): string {
  const levels = (style ?? []).slice(0, 9).map((level, index) => (level ? paraPropsXml(`a:lvl${index + 1}pPr`, level, ctx, true) : '')).join('')
  return levels || always ? el(tag, {}, levels) : ''
}

function runXml(run: Run, ctx: DrawingContext): string {
  switch (run.kind) {
    case 'text': return `<a:r>${runPropsXml('a:rPr', run.props, ctx)}<a:t>${escape(run.text)}</a:t></a:r>`
    case 'break': return el('a:br', {}, runPropsXml('a:rPr', run.props, ctx))
    case 'field': {
      const id = run.id && /^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$/.test(run.id) ? run.id : ctx.guid()
      return `<a:fld${attrsOf({ id, type: run.fieldType || undefined })}>${runPropsXml('a:rPr', run.props, ctx)}<a:t>${escape(run.text)}</a:t></a:fld>`
    }
  }
}

function paragraphXml(paragraph: Paragraph, ctx: DrawingContext): string {
  return `<a:p>${paraPropsXml('a:pPr', paragraph.props, ctx)}${paragraph.runs.map((run) => runXml(run, ctx)).join('')}${runPropsXml('a:endParaRPr', paragraph.endProps, ctx, paragraph.endProps !== undefined)}</a:p>`
}

const BODY_SEQUENCE = ['prstTxWarp', 'noAutofit', 'normAutofit', 'spAutoFit', 'scene3d', 'sp3d', 'flatTx', 'extLst']

function bodyPropsXml(body: BodyProps | undefined, always = true): string {
  const b = body ?? {}
  const values: Attrs = {
    ...b.extra?.attrs,
    rot: rotation(b.rot),
    vertOverflow: b.vertOverflow,
    horzOverflow: b.horzOverflow,
    vert: b.vert,
    wrap: b.wrap,
    lIns: b.insets?.l === undefined ? undefined : int(b.insets.l),
    tIns: b.insets?.t === undefined ? undefined : int(b.insets.t),
    rIns: b.insets?.r === undefined ? undefined : int(b.insets.r),
    bIns: b.insets?.b === undefined ? undefined : int(b.insets.b),
    numCol: b.numCol === undefined ? undefined : Math.max(1, Math.min(16, int(b.numCol))),
    spcCol: b.spcCol === undefined ? undefined : Math.max(0, int(b.spcCol)),
    rtlCol: b.rtlCol,
    anchor: b.anchor,
    anchorCtr: b.anchorCtr,
    upright: b.upright,
  }
  const fit = b.autofit
  const autofit: [string, string] | undefined = !fit
    ? undefined
    : fit.kind === 'none'
      ? ['noAutofit', el('a:noAutofit')]
      : fit.kind === 'shape'
        ? ['spAutoFit', el('a:spAutoFit')]
        : ['normAutofit', el('a:normAutofit', { fontScale: fit.fontScale === undefined ? undefined : int(fit.fontScale), lnSpcReduction: fit.lnSpcReduction === undefined ? undefined : int(fit.lnSpcReduction) })]
  const children = ordered(BODY_SEQUENCE, autofit ? [autofit] : [], b.extra?.xml)
  if (!always && !children && !Object.values(values).some((value) => value !== undefined)) return ''
  return el('a:bodyPr', values, children)
}

/** A text body (`p:txBody` in shapes, `a:txBody` in table cells); always at least one paragraph. */
export function textBodyXml(tag: string, text: TextBody, ctx: DrawingContext): string {
  const paragraphs = text.paragraphs.length ? text.paragraphs : [{ props: {}, runs: [] }]
  return `<${tag}>${bodyPropsXml(text.body)}${listStyleXml('a:lstStyle', text.listStyle, ctx)}${paragraphs.map((paragraph) => paragraphXml(paragraph, ctx)).join('')}</${tag}>`
}

/* ------------------------------------------------------------------ geometry and transforms */

export function xfrmXml(tag: string, xfrm: Xfrm | undefined, child?: { x: number; y: number; w: number; h: number }): string {
  const x = xfrm ?? { x: 0, y: 0, w: 0, h: 0 }
  return el(tag, { rot: rotation(x.rot), flipH: x.flipH || undefined, flipV: x.flipV || undefined },
    el('a:off', { x: int(x.x), y: int(x.y) }),
    el('a:ext', { cx: Math.max(0, int(x.w)), cy: Math.max(0, int(x.h)) }),
    child ? el('a:chOff', { x: int(child.x), y: int(child.y) }) : '',
    child ? el('a:chExt', { cx: Math.max(0, int(child.w)), cy: Math.max(0, int(child.h)) }) : '')
}

const PATH_ARGS: Record<string, number> = { M: 2, L: 2, Q: 4, C: 6, A: 4, Z: 0 }

/** A model path (`M x y L …`, see `../geometry`) as DrawingML path commands. */
function pathCommandsXml(d: string): string {
  const tokens = d.trim().split(/[\s,]+/).filter(Boolean)
  const out: string[] = []
  let i = 0
  const n = () => int(Number(tokens[i++]))
  const pt = () => el('a:pt', { x: n(), y: n() })
  while (i < tokens.length) {
    const command = tokens[i++]!
    const count = PATH_ARGS[command]
    if (count === undefined || i + count > tokens.length) break
    switch (command) {
      case 'M': out.push(el('a:moveTo', {}, pt())); break
      case 'L': out.push(el('a:lnTo', {}, pt())); break
      case 'Q': out.push(el('a:quadBezTo', {}, pt(), pt())); break
      case 'C': out.push(el('a:cubicBezTo', {}, pt(), pt(), pt())); break
      case 'A': {
        const wR = n()
        const hR = n()
        const stAng = int(Number(tokens[i++]) * 60_000)
        const swAng = int(Number(tokens[i++]) * 60_000)
        out.push(el('a:arcTo', { wR, hR, stAng, swAng }))
        break
      }
      case 'Z': out.push(el('a:close')); break
    }
  }
  return out.join('')
}

/** `a:prstGeom` or `a:custGeom`; a rectangle when there is no geometry and `fallback` is set. */
export function geometryXml(geometry: Geometry | undefined, size: { w: number; h: number } | undefined, fallback = true): string {
  if (!geometry) return fallback ? el('a:prstGeom', { prst: 'rect' }, el('a:avLst')) : ''
  if (geometry.kind === 'preset') {
    const adj = Object.entries(geometry.adj ?? {}).filter(([, value]) => Number.isFinite(value))
    return el('a:prstGeom', { prst: geometry.name || 'rect' }, `<a:avLst>${adj.map(([name, value]) => el('a:gd', { name, fmla: `val ${int(value)}` })).join('')}</a:avLst>`)
  }
  const w = size?.w ?? 0
  const h = size?.h ?? 0
  const sites = w && h ? (geometry.connections ?? []).map((site) => el('a:cxn', { ang: int(site.ang * 60_000) }, el('a:pos', { x: int(site.x * w), y: int(site.y * h) }))).join('') : ''
  // The text box in EMU; one that rounds to the whole shape is written as the shape's own edges.
  const box = geometry.textRect && w && h
    ? { l: int(geometry.textRect.l * w), t: int(geometry.textRect.t * h), r: int(geometry.textRect.r * w), b: int(geometry.textRect.b * h) }
    : undefined
  const whole = !box || (box.l === 0 && box.t === 0 && box.r === int(w) && box.b === int(h))
  const rect = whole ? el('a:rect', { l: 'l', t: 't', r: 'r', b: 'b' }) : el('a:rect', box)
  const paths = geometry.paths.map((path) => el('a:path', {
    w: path.w === undefined ? undefined : Math.max(0, int(path.w)),
    h: path.h === undefined ? undefined : Math.max(0, int(path.h)),
    fill: path.fill,
    stroke: path.stroke === false ? false : undefined,
    extrusionOk: path.extrusionOk === false ? false : undefined,
  }, pathCommandsXml(path.d)))
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/>${sites ? `<a:cxnLst>${sites}</a:cxnLst>` : '<a:cxnLst/>'}${rect}<a:pathLst>${paths.join('')}</a:pathLst></a:custGeom>`
}

/** `p:style`: all four references are required, so missing ones are written as "none" (index 0). */
export function styleRefsXml(style: StyleRefs | undefined, tag = 'p:style'): string {
  if (!style) return ''
  const ref = (name: string, value: { idx: number; color?: Color } | undefined) => el(name, { idx: int(value?.idx) }, value?.color ? colorXml(value.color) : '')
  return el(tag, {}, ref('a:lnRef', style.line), ref('a:fillRef', style.fill), ref('a:effectRef', style.effect), el('a:fontRef', { idx: style.font?.idx ?? 'minor' }, style.font?.color ? colorXml(style.font.color) : ''))
}
