/**
 * DrawingML reading shared by every part: colours, fills, lines, text bodies, geometry, style
 * references, hyperlinks, and keeping what we do not model as XML.
 */
import { NS } from '../../ooxml/opc.js'
import { builtinGuides, evaluateGuides, operand, type GuideValues } from '../geometry/formula.js'
import type {
  Autofit, BodyProps, Bullet, Color, ColorMod, CustomPath, Fill, Geometry, Hyperlink, ImageFill, Line, LineEnd, ListStyle, ParaProps,
  Paragraph, Rect, RelTarget, Run, RunProps, Spacing, StyleRefs, TabStop, TextBody, Xfrm,
} from '../model.js'
import type { PackageReader, ResolvedRel } from './package.js'
import type { ParseReport } from './report.js'
import { at, bool, int, kid, kids, localName, num, rawXml, type XNode } from './xml.js'

export interface PartContext {
  pkg: PackageReader
  /** The part being read. */
  part: string
  rels: Map<string, ResolvedRel>
  /** Namespace declarations of the part, for keeping XML from it. */
  ns: Record<string, string>
  /** Slide part paths → slide ids, for links that jump to a slide. */
  slideIdByPath: ReadonlyMap<string, string>
  report: ParseReport
}

export function partContext(pkg: PackageReader, part: string, slideIdByPath: ReadonlyMap<string, string>, report: ParseReport): PartContext {
  return { pkg, part, rels: pkg.rels(part), ns: pkg.namespaces(part), slideIdByPath, report }
}

/* ------------------------------------------------------------------ kept XML */

/** The relationships a kept subtree refers to (any attribute in the relationships namespace). */
export function referencedRels(nodes: readonly XNode[], ctx: PartContext, into: Record<string, RelTarget> = {}): Record<string, RelTarget> {
  const prefixes = new Set(Object.entries(ctx.ns).filter(([, uri]) => uri === NS.relationships || uri === 'http://purl.oclc.org/ooxml/officeDocument/relationships').map(([prefix]) => prefix))
  if (!prefixes.size) prefixes.add('r')
  const visit = (node: XNode, depth: number) => {
    if (depth > 128) return
    for (const [key, value] of Object.entries(node.a)) {
      const colon = key.indexOf(':')
      if (colon <= 0 || !prefixes.has(key.slice(0, colon))) continue
      const rel = ctx.rels.get(value)
      if (rel && !(value in into)) into[value] = toRelTarget(rel)
    }
    for (const child of node.c) visit(child, depth + 1)
  }
  for (const node of nodes) visit(node, 0)
  return into
}

export function toRelTarget(rel: ResolvedRel): RelTarget {
  return rel.external ? { type: rel.type, target: rel.target, external: true } : { type: rel.type, target: rel.target }
}

/** Unmodelled children as XML (in order), or undefined when there are none. */
export function keepChildren(node: XNode | undefined, modelled: ReadonlySet<string>, ctx: PartContext, rels?: Record<string, RelTarget>): string | undefined {
  if (!node) return undefined
  const kept = node.c.filter((child) => !modelled.has(child.n))
  if (!kept.length) return undefined
  if (rels) referencedRels(kept, ctx, rels)
  return kept.map((child) => rawXml(child, ctx.ns)).join('')
}

/** Attributes not in `modelled`, or undefined when there are none. */
export function keepAttrs(node: XNode | undefined, modelled: ReadonlySet<string>): Record<string, string> | undefined {
  if (!node) return undefined
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(node.a)) if (!modelled.has(key) && !key.startsWith('xmlns')) out[key] = value
  return Object.keys(out).length ? out : undefined
}

/* ------------------------------------------------------------------ colours */

const COLOR_TAGS = new Set(['a:srgbClr', 'a:schemeClr', 'a:sysClr', 'a:prstClr', 'a:scrgbClr', 'a:hslClr'])

function colorMods(node: XNode): ColorMod[] | undefined {
  const mods = node.c.map((mod) => ({ kind: localName(mod.n), val: num(mod.a.val) ?? 0 }))
  return mods.length ? mods : undefined
}

/** The colour element directly inside `parent`, if any. */
export function parseColor(parent: XNode | undefined): Color | undefined {
  const node = parent?.c.find((child) => COLOR_TAGS.has(child.n))
  return node ? parseColorElement(node) : undefined
}

export function parseColorElement(node: XNode): Color | undefined {
  const mods = colorMods(node)
  const withMods = <T extends Color>(color: T): T => (mods ? { ...color, mods } : color)
  switch (node.n) {
    case 'a:srgbClr': return /^[0-9a-f]{6}$/i.test(node.a.val ?? '') ? withMods({ kind: 'srgb', hex: node.a.val!.toUpperCase() }) : undefined
    case 'a:schemeClr': return node.a.val ? withMods({ kind: 'scheme', name: node.a.val }) : undefined
    case 'a:sysClr': {
      const last = /^[0-9a-f]{6}$/i.test(node.a.lastClr ?? '') ? node.a.lastClr!.toUpperCase() : undefined
      return withMods({ kind: 'system', name: node.a.val ?? 'windowText', ...(last ? { lastColor: last } : {}) })
    }
    case 'a:prstClr': return node.a.val ? withMods({ kind: 'preset', name: node.a.val }) : undefined
    case 'a:scrgbClr': return withMods({ kind: 'scrgb', r: num(node.a.r) ?? 0, g: num(node.a.g) ?? 0, b: num(node.a.b) ?? 0 })
    case 'a:hslClr': return withMods({ kind: 'hsl', hue: (num(node.a.hue) ?? 0) / 60_000, sat: (num(node.a.sat) ?? 0) / 1000, lum: (num(node.a.lum) ?? 0) / 1000 })
  }
  return undefined
}

/* ------------------------------------------------------------------ fills */

const FILL_TAGS = new Set(['a:noFill', 'a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill', 'a:grpFill'])
export const isFillTag = (name: string) => FILL_TAGS.has(name) || name === 'p:blipFill'

const rectOf = (node: XNode | undefined): Rect | undefined => {
  if (!node) return undefined
  return { l: (num(node.a.l) ?? 0) / 1000, t: (num(node.a.t) ?? 0) / 1000, r: (num(node.a.r) ?? 0) / 1000, b: (num(node.a.b) ?? 0) / 1000 }
}

const MODELLED_BLIP_CHILDREN = new Set(['a:alphaModFix', 'a:duotone', 'a:grayscl', 'a:extLst'])

/** A picture fill (`a:blipFill` or `p:blipFill`). */
export function parseBlipFill(node: XNode, ctx: PartContext): ImageFill {
  const blip = kid(node, 'a:blip')
  const fill: ImageFill = { kind: 'image', image: null }
  const embed = blip?.a['r:embed']
  if (embed) {
    const rel = ctx.rels.get(embed)
    if (rel && !rel.external) fill.image = ctx.pkg.asset(rel.target)
    // An embed that points outside the file is a link in all but name: recorded, never fetched.
    if (rel?.external) {
      fill.link = rel.target
      ctx.report.add('external_media')
    } else if (!fill.image) ctx.report.add('missing_media')
  }
  const link = blip?.a['r:link']
  if (link) {
    const rel = ctx.rels.get(link)
    if (rel?.external) {
      fill.link = rel.target
      ctx.report.add('external_media')
    }
  }
  for (const ext of kids(kid(blip, 'a:extLst'), 'a:ext')) {
    const svg = ext.c.find((child) => child.n.endsWith(':svgBlip'))
    const rel = svg?.a['r:embed'] ? ctx.rels.get(svg.a['r:embed']) : undefined
    if (rel && !rel.external) {
      const asset = ctx.pkg.asset(rel.target)
      if (asset) fill.svg = asset
    }
  }
  const crop = rectOf(kid(node, 'a:srcRect'))
  if (crop && (crop.l || crop.t || crop.r || crop.b)) fill.crop = crop
  const stretch = kid(node, 'a:stretch')
  if (stretch) {
    const rect = rectOf(kid(stretch, 'a:fillRect'))
    if (rect && (rect.l || rect.t || rect.r || rect.b)) fill.stretch = rect
  }
  const tile = kid(node, 'a:tile')
  if (tile) {
    fill.tile = { sx: (num(tile.a.sx) ?? 100_000) / 100_000, sy: (num(tile.a.sy) ?? 100_000) / 100_000 }
    if (tile.a.tx) fill.tile.tx = num(tile.a.tx)
    if (tile.a.ty) fill.tile.ty = num(tile.a.ty)
    if (tile.a.flip) fill.tile.flip = tile.a.flip
    if (tile.a.algn) fill.tile.align = tile.a.algn
  }
  const alpha = kid(blip, 'a:alphaModFix')
  if (alpha) fill.alpha = (num(alpha.a.amt) ?? 100_000) / 1000
  const duotone = kid(blip, 'a:duotone')
  if (duotone) {
    const colors = duotone.c.map(parseColorElement).filter((color): color is Color => !!color)
    if (colors.length === 2) fill.duotone = [colors[0]!, colors[1]!]
  }
  if (kid(blip, 'a:grayscl')) fill.grayscale = true
  if (blip) {
    const effects = keepChildren(blip, MODELLED_BLIP_CHILDREN, ctx)
    if (effects) fill.effects = effects
  }
  const dpi = int(node.a.dpi)
  if (dpi) fill.dpi = dpi
  const rot = bool(node.a.rotWithShape)
  if (rot !== undefined) fill.rotWithShape = rot
  return fill
}

/** The first fill element inside `parent`. */
export function parseFill(parent: XNode | undefined, ctx: PartContext): Fill | undefined {
  if (!parent) return undefined
  for (const node of parent.c) {
    const fill = parseFillElement(node, ctx)
    if (fill) return fill
  }
  return undefined
}

export function parseFillElement(node: XNode, ctx: PartContext): Fill | undefined {
  switch (node.n) {
    case 'a:noFill': return { kind: 'none' }
    case 'a:grpFill': return { kind: 'group' }
    case 'a:solidFill': {
      const color = parseColor(node)
      return color ? { kind: 'solid', color } : { kind: 'none' }
    }
    case 'a:gradFill': {
      const stops = kids(kid(node, 'a:gsLst'), 'a:gs')
        .map((stop) => ({ pos: (num(stop.a.pos) ?? 0) / 1000, color: parseColor(stop) }))
        .filter((stop): stop is { pos: number; color: Color } => !!stop.color)
        .sort((a, b) => a.pos - b.pos)
      const fill: Fill = { kind: 'gradient', stops }
      const lin = kid(node, 'a:lin')
      if (lin) {
        fill.angle = (num(lin.a.ang) ?? 0) / 60_000
        const scaled = bool(lin.a.scaled)
        if (scaled !== undefined) fill.scaled = scaled
      }
      const path = kid(node, 'a:path')
      if (path) {
        fill.path = (path.a.path as 'circle' | 'rect' | 'shape') ?? 'circle'
        const focus = rectOf(kid(path, 'a:fillToRect'))
        if (focus) fill.focus = focus
      }
      const tileRect = rectOf(kid(node, 'a:tileRect'))
      if (tileRect) fill.tileRect = tileRect
      if (node.a.flip) fill.flip = node.a.flip
      const rot = bool(node.a.rotWithShape)
      if (rot !== undefined) fill.rotWithShape = rot
      return fill
    }
    case 'a:pattFill':
      return {
        kind: 'pattern',
        preset: node.a.prst ?? 'pct5',
        fg: parseColor(kid(node, 'a:fgClr')) ?? { kind: 'srgb', hex: '000000' },
        bg: parseColor(kid(node, 'a:bgClr')) ?? { kind: 'srgb', hex: 'FFFFFF' },
      }
    case 'a:blipFill':
    case 'p:blipFill':
      return parseBlipFill(node, ctx)
  }
  return undefined
}

/* ------------------------------------------------------------------ lines */

function lineEnd(node: XNode | undefined): LineEnd | undefined {
  if (!node?.a.type || node.a.type === 'none') return undefined
  const end: LineEnd = { type: node.a.type }
  if (node.a.w) end.w = node.a.w
  if (node.a.len) end.len = node.a.len
  return end
}

export function parseLine(node: XNode | undefined, ctx: PartContext): Line | undefined {
  if (!node) return undefined
  const line: Line = {}
  const width = num(node.a.w)
  if (width !== undefined) line.width = Math.max(0, width)
  if (node.a.cap === 'rnd' || node.a.cap === 'sq' || node.a.cap === 'flat') line.cap = node.a.cap
  if (node.a.cmpd) line.compound = node.a.cmpd
  if (node.a.algn === 'ctr' || node.a.algn === 'in') line.align = node.a.algn
  const fill = parseFill(node, ctx)
  if (fill) line.fill = fill
  const dash = kid(node, 'a:prstDash')
  if (dash?.a.val) line.dash = dash.a.val
  const custom = kid(node, 'a:custDash')
  if (custom) line.dash = kids(custom, 'a:ds').flatMap((ds) => [(num(ds.a.d) ?? 100_000) / 1000, (num(ds.a.sp) ?? 100_000) / 1000])
  if (kid(node, 'a:round')) line.join = 'round'
  else if (kid(node, 'a:bevel')) line.join = 'bevel'
  else if (kid(node, 'a:miter')) {
    line.join = 'miter'
    const limit = num(kid(node, 'a:miter')!.a.lim)
    if (limit !== undefined) line.miterLimit = limit
  }
  const head = lineEnd(kid(node, 'a:headEnd'))
  if (head) line.head = head
  const tail = lineEnd(kid(node, 'a:tailEnd'))
  if (tail) line.tail = tail
  return line
}

/* ------------------------------------------------------------------ hyperlinks */

export function parseHyperlink(node: XNode | undefined, ctx: PartContext): Hyperlink | undefined {
  if (!node) return undefined
  const link: Hyperlink = {}
  const id = node.a['r:id']
  const rel = id ? ctx.rels.get(id) : undefined
  if (rel?.external) link.url = rel.target
  else if (rel) {
    const slide = ctx.slideIdByPath.get(rel.target)
    if (slide) link.slide = slide
  }
  if (node.a.action) link.action = node.a.action
  if (node.a.tooltip) link.tooltip = node.a.tooltip
  return link.url || link.slide || link.action ? link : undefined
}

/* ------------------------------------------------------------------ text */

function spacing(node: XNode | undefined): Spacing | undefined {
  const pct = kid(node, 'a:spcPct')
  if (pct) return { pct: (num(pct.a.val) ?? 100_000) / 1000 }
  const pts = kid(node, 'a:spcPts')
  if (pts) return { pts: (num(pts.a.val) ?? 0) / 100 }
  return undefined
}

const RUN_ATTRS = new Set(['sz', 'b', 'i', 'u', 'strike', 'baseline', 'spc', 'cap', 'lang', 'altLang', 'dirty', 'err', 'smtClean', 'smtId'])
const RUN_CHILDREN = new Set(['a:latin', 'a:ea', 'a:cs', 'a:sym', 'a:highlight', 'a:hlinkClick', ...FILL_TAGS])

export function parseRunProps(node: XNode | undefined, ctx: PartContext): RunProps | undefined {
  if (!node) return undefined
  const props: RunProps = {}
  const size = num(node.a.sz)
  if (size !== undefined && size > 0) props.size = size
  const b = bool(node.a.b)
  if (b !== undefined) props.bold = b
  const i = bool(node.a.i)
  if (i !== undefined) props.italic = i
  if (node.a.u) props.underline = node.a.u
  if (node.a.strike) props.strike = node.a.strike
  const baseline = num(node.a.baseline)
  if (baseline !== undefined) props.baseline = baseline
  const spc = num(node.a.spc)
  if (spc !== undefined) props.spacing = spc
  if (node.a.cap === 'all' || node.a.cap === 'small' || node.a.cap === 'none') props.caps = node.a.cap
  if (node.a.lang) props.lang = node.a.lang
  if (node.a.altLang) props.altLang = node.a.altLang
  for (const [tag, key] of [['a:latin', 'latin'], ['a:ea', 'ea'], ['a:cs', 'cs'], ['a:sym', 'sym']] as const) {
    const face = kid(node, tag)?.a.typeface
    if (face !== undefined) {
      props[key] = face
      if (face && !face.startsWith('+') && key !== 'sym') ctx.report.fonts.add(face)
    }
  }
  const fill = parseFill(node, ctx)
  if (fill) props.fill = fill
  const highlight = parseColor(kid(node, 'a:highlight'))
  if (highlight) props.highlight = highlight
  const link = parseHyperlink(kid(node, 'a:hlinkClick'), ctx)
  if (link) props.link = link
  const extraAttrs = keepAttrs(node, RUN_ATTRS)
  const extraXml = keepChildren(node, RUN_CHILDREN, ctx)
  if (extraAttrs || extraXml) props.extra = { ...(extraAttrs ? { attrs: extraAttrs } : {}), ...(extraXml ? { xml: extraXml } : {}) }
  return props
}

function parseBullet(pPr: XNode, ctx: PartContext): Bullet | undefined {
  const bullet: Bullet = {}
  if (kid(pPr, 'a:buNone')) bullet.type = 'none'
  const char = kid(pPr, 'a:buChar')
  if (char) {
    bullet.type = 'char'
    bullet.char = char.a.char ?? '•'
  }
  const auto = kid(pPr, 'a:buAutoNum')
  if (auto) {
    bullet.type = 'autonum'
    bullet.scheme = auto.a.type ?? 'arabicPeriod'
    const start = int(auto.a.startAt)
    if (start !== undefined) bullet.startAt = Math.max(1, Math.min(32_767, start))
  }
  const blip = kid(pPr, 'a:buBlip')
  if (blip) {
    bullet.type = 'picture'
    const fill = parseBlipFill(blip, ctx)
    if (fill.image) bullet.picture = fill.image
  }
  if (kid(pPr, 'a:buFontTx')) bullet.font = 'text'
  const font = kid(pPr, 'a:buFont')?.a.typeface
  if (font) bullet.font = font
  if (kid(pPr, 'a:buClrTx')) bullet.color = 'text'
  const color = parseColor(kid(pPr, 'a:buClr'))
  if (color) bullet.color = color
  if (kid(pPr, 'a:buSzTx')) bullet.size = 'text'
  const pct = kid(pPr, 'a:buSzPct')
  if (pct) bullet.size = { pct: (num(pct.a.val) ?? 100_000) / 1000 }
  const pts = kid(pPr, 'a:buSzPts')
  if (pts) bullet.size = { pts: (num(pts.a.val) ?? 0) / 100 }
  return Object.keys(bullet).length ? bullet : undefined
}

const PARA_ATTRS = new Set(['lvl', 'algn', 'marL', 'indent', 'rtl', 'defTabSz', 'fontAlgn'])
const PARA_CHILDREN = new Set([
  'a:lnSpc', 'a:spcBef', 'a:spcAft', 'a:buNone', 'a:buChar', 'a:buAutoNum', 'a:buBlip', 'a:buFontTx', 'a:buFont', 'a:buClrTx', 'a:buClr',
  'a:buSzTx', 'a:buSzPct', 'a:buSzPts', 'a:tabLst', 'a:defRPr',
])

export function parseParaProps(node: XNode | undefined, ctx: PartContext): ParaProps | undefined {
  if (!node) return undefined
  const props: ParaProps = {}
  const level = int(node.a.lvl)
  if (level !== undefined && level > 0) props.level = Math.min(8, level)
  if (node.a.algn) props.align = node.a.algn as ParaProps['align']
  const marL = num(node.a.marL)
  if (marL !== undefined) props.marL = marL
  const indent = num(node.a.indent)
  if (indent !== undefined) props.indent = indent
  const rtl = bool(node.a.rtl)
  if (rtl !== undefined) props.rtl = rtl
  const defTab = num(node.a.defTabSz)
  if (defTab !== undefined) props.defTab = defTab
  if (node.a.fontAlgn) props.fontAlign = node.a.fontAlgn
  const lineSpacing = spacing(kid(node, 'a:lnSpc'))
  if (lineSpacing) props.lineSpacing = lineSpacing
  const before = spacing(kid(node, 'a:spcBef'))
  if (before) props.spaceBefore = before
  const after = spacing(kid(node, 'a:spcAft'))
  if (after) props.spaceAfter = after
  const bullet = parseBullet(node, ctx)
  if (bullet) props.bullet = bullet
  const tabs = kids(kid(node, 'a:tabLst'), 'a:tab').map((tab): TabStop => ({ pos: num(tab.a.pos) ?? 0, ...(tab.a.algn ? { align: tab.a.algn as TabStop['align'] } : {}) }))
  if (tabs.length) props.tabs = tabs
  const defRun = parseRunProps(kid(node, 'a:defRPr'), ctx)
  if (defRun && Object.keys(defRun).length) props.defRun = defRun
  const extraAttrs = keepAttrs(node, PARA_ATTRS)
  const extraXml = keepChildren(node, PARA_CHILDREN, ctx)
  if (extraAttrs || extraXml) props.extra = { ...(extraAttrs ? { attrs: extraAttrs } : {}), ...(extraXml ? { xml: extraXml } : {}) }
  return props
}

/** `a:lstStyle`: nine levels, with `defPPr` folded into each defined level. */
export function parseListStyle(node: XNode | undefined, ctx: PartContext): ListStyle {
  const out: ListStyle = []
  if (!node) return out
  const defaults = parseParaProps(kid(node, 'a:defPPr'), ctx)
  for (let i = 0; i < 9; i += 1) {
    const level = parseParaProps(kid(node, `a:lvl${i + 1}pPr`), ctx)
    out[i] = level || defaults ? { ...defaults, ...level } : undefined
  }
  while (out.length && out.at(-1) === undefined) out.pop()
  return out
}

const BODY_ATTRS = new Set(['lIns', 'tIns', 'rIns', 'bIns', 'anchor', 'anchorCtr', 'wrap', 'vert', 'numCol', 'spcCol', 'rtlCol', 'rot', 'upright', 'horzOverflow', 'vertOverflow'])
const BODY_CHILDREN = new Set(['a:noAutofit', 'a:normAutofit', 'a:spAutoFit'])

export function parseBodyProps(node: XNode | undefined, ctx: PartContext): BodyProps {
  const body: BodyProps = {}
  if (!node) return body
  const insets: NonNullable<BodyProps['insets']> = {}
  for (const [key, attr] of [['l', 'lIns'], ['t', 'tIns'], ['r', 'rIns'], ['b', 'bIns']] as const) {
    const value = num(node.a[attr])
    if (value !== undefined) insets[key] = value
  }
  if (Object.keys(insets).length) body.insets = insets
  if (node.a.anchor) body.anchor = node.a.anchor as BodyProps['anchor']
  const anchorCtr = bool(node.a.anchorCtr)
  if (anchorCtr !== undefined) body.anchorCtr = anchorCtr
  if (node.a.wrap === 'square' || node.a.wrap === 'none') body.wrap = node.a.wrap
  if (node.a.vert) body.vert = node.a.vert
  const numCol = int(node.a.numCol)
  if (numCol !== undefined) body.numCol = Math.max(1, Math.min(16, numCol))
  const spcCol = num(node.a.spcCol)
  if (spcCol !== undefined) body.spcCol = spcCol
  const rtlCol = bool(node.a.rtlCol)
  if (rtlCol !== undefined) body.rtlCol = rtlCol
  const rot = num(node.a.rot)
  if (rot !== undefined) body.rot = rot / 60_000
  const upright = bool(node.a.upright)
  if (upright !== undefined) body.upright = upright
  if (node.a.horzOverflow) body.horzOverflow = node.a.horzOverflow
  if (node.a.vertOverflow) body.vertOverflow = node.a.vertOverflow
  let autofit: Autofit | undefined
  if (kid(node, 'a:noAutofit')) autofit = { kind: 'none' }
  if (kid(node, 'a:spAutoFit')) autofit = { kind: 'shape' }
  const normal = kid(node, 'a:normAutofit')
  if (normal) {
    autofit = { kind: 'normal' }
    const fontScale = num(normal.a.fontScale)
    const reduction = num(normal.a.lnSpcReduction)
    if (fontScale !== undefined) autofit.fontScale = fontScale
    if (reduction !== undefined) autofit.lnSpcReduction = reduction
  }
  if (autofit) body.autofit = autofit
  const extraAttrs = keepAttrs(node, BODY_ATTRS)
  const extraXml = keepChildren(node, BODY_CHILDREN, ctx)
  if (extraAttrs || extraXml) body.extra = { ...(extraAttrs ? { attrs: extraAttrs } : {}), ...(extraXml ? { xml: extraXml } : {}) }
  return body
}

/** Paragraphs of a text body (`a:p` children). */
export function parseParagraphs(node: XNode | undefined, ctx: PartContext): Paragraph[] {
  return kids(node, 'a:p').map((p) => {
    const runs: Run[] = []
    for (const child of p.c) {
      if (child.n === 'a:r') {
        const text = kid(child, 'a:t')?.t ?? ''
        if (text) runs.push({ kind: 'text', text, props: parseRunProps(kid(child, 'a:rPr'), ctx) ?? {} })
        ctx.report.countText(text.length)
      } else if (child.n === 'a:br') {
        runs.push({ kind: 'break', props: parseRunProps(kid(child, 'a:rPr'), ctx) ?? {} })
      } else if (child.n === 'a:fld') {
        const run: Run = { kind: 'field', fieldType: child.a.type ?? '', text: kid(child, 'a:t')?.t ?? '', props: parseRunProps(kid(child, 'a:rPr'), ctx) ?? {} }
        if (child.a.id) run.id = child.a.id
        runs.push(run)
      } else if (child.n === 'mc:AlternateContent') {
        // Equations (a14:m) inside text: keep the fallback's text, report the loss.
        ctx.report.add('math')
        const fallback = kid(child, 'mc:Fallback')
        for (const r of kids(fallback, 'a:r')) {
          const text = kid(r, 'a:t')?.t ?? ''
          if (text) runs.push({ kind: 'text', text, props: parseRunProps(kid(r, 'a:rPr'), ctx) ?? {} })
        }
      }
    }
    const paragraph: Paragraph = { props: parseParaProps(kid(p, 'a:pPr'), ctx) ?? {}, runs }
    const end = parseRunProps(kid(p, 'a:endParaRPr'), ctx)
    if (end) paragraph.endProps = end
    return paragraph
  })
}

export function parseTextBody(node: XNode | undefined, ctx: PartContext): TextBody | undefined {
  if (!node) return undefined
  return { body: parseBodyProps(kid(node, 'a:bodyPr'), ctx), listStyle: parseListStyle(kid(node, 'a:lstStyle'), ctx), paragraphs: parseParagraphs(node, ctx) }
}

/* ------------------------------------------------------------------ geometry and transforms */

export function parseXfrm(node: XNode | undefined): Xfrm | undefined {
  const off = kid(node, 'a:off')
  const ext = kid(node, 'a:ext')
  if (!node || !off || !ext) return undefined
  const xfrm: Xfrm = { x: num(off.a.x) ?? 0, y: num(off.a.y) ?? 0, w: Math.max(0, num(ext.a.cx) ?? 0), h: Math.max(0, num(ext.a.cy) ?? 0) }
  const rot = num(node.a.rot)
  if (rot) xfrm.rot = rot / 60_000
  if (bool(node.a.flipH)) xfrm.flipH = true
  if (bool(node.a.flipV)) xfrm.flipV = true
  return xfrm
}

const pathNumber = (value: number) => String(Math.round(value * 1000) / 1000)

/**
 * Custom geometry as model paths: guides are evaluated against the shape's size, coordinates
 * become numbers in each path's own space (the shape's EMU size when the path has none), arc
 * angles become degrees, and the text rectangle and connection sites become fractions of the box.
 */
export function parseCustomGeometry(node: XNode, size: { w: number; h: number } | undefined, ctx: PartContext): Geometry {
  const w = size?.w || 0
  const h = size?.h || 0
  const values: GuideValues = builtinGuides(w, h)
  const guides = (list: XNode | undefined) => kids(list, 'a:gd').map((gd) => [gd.a.name ?? '', gd.a.fmla ?? 'val 0'] as const)
  evaluateGuides(guides(kid(node, 'a:avLst')), values)
  evaluateGuides(guides(kid(node, 'a:gdLst')), values)
  const value = (token: string | undefined) => operand(token, values)
  const paths: CustomPath[] = []
  let commands = 0
  for (const path of kids(kid(node, 'a:pathLst'), 'a:path')) {
    const tokens: string[] = []
    const point = (pt: XNode | undefined) => tokens.push(pathNumber(value(pt?.a.x)), pathNumber(value(pt?.a.y)))
    for (const command of path.c) {
      commands += 1
      switch (command.n) {
        case 'a:moveTo': tokens.push('M'); point(kid(command, 'a:pt')); break
        case 'a:lnTo': tokens.push('L'); point(kid(command, 'a:pt')); break
        case 'a:quadBezTo': tokens.push('Q'); for (const pt of kids(command, 'a:pt').slice(0, 2)) point(pt); break
        case 'a:cubicBezTo': tokens.push('C'); for (const pt of kids(command, 'a:pt').slice(0, 3)) point(pt); break
        case 'a:arcTo':
          tokens.push('A', pathNumber(value(command.a.wR)), pathNumber(value(command.a.hR)), pathNumber(value(command.a.stAng) / 60_000), pathNumber(value(command.a.swAng) / 60_000))
          break
        case 'a:close': tokens.push('Z'); break
      }
    }
    const out: CustomPath = { d: tokens.join(' ') }
    const pw = num(path.a.w)
    const ph = num(path.a.h)
    if (pw) out.w = pw
    else if (w) out.w = w
    if (ph) out.h = ph
    else if (h) out.h = h
    if (path.a.fill && path.a.fill !== 'norm') out.fill = path.a.fill as CustomPath['fill']
    if (path.a.stroke === '0' || path.a.stroke === 'false') out.stroke = false
    if (path.a.extrusionOk === '0' || path.a.extrusionOk === 'false') out.extrusionOk = false
    paths.push(out)
  }
  ctx.report.countGeometry(commands)
  const geometry: Geometry = { kind: 'custom', paths }
  const rect = kid(node, 'a:rect')
  if (rect && w && h) {
    const textRect = { l: value(rect.a.l) / w, t: value(rect.a.t) / h, r: value(rect.a.r) / w, b: value(rect.a.b) / h }
    if (textRect.l || textRect.t || textRect.r !== 1 || textRect.b !== 1) geometry.textRect = textRect
  }
  const sites = kids(kid(node, 'a:cxnLst'), 'a:cxn')
  if (sites.length && w && h) {
    geometry.connections = sites.map((site) => {
      const pos = kid(site, 'a:pos')
      return { x: value(pos?.a.x) / w, y: value(pos?.a.y) / h, ang: value(site.a.ang) / 60_000 }
    })
  }
  return geometry
}

export function parseGeometry(spPr: XNode | undefined, size: { w: number; h: number } | undefined, ctx: PartContext): Geometry | undefined {
  const preset = kid(spPr, 'a:prstGeom')
  if (preset) {
    const geometry: Geometry = { kind: 'preset', name: preset.a.prst ?? 'rect' }
    const adj: Record<string, number> = {}
    for (const gd of kids(kid(preset, 'a:avLst'), 'a:gd')) {
      const match = /^val\s+(-?\d+(?:\.\d+)?)/.exec(gd.a.fmla ?? '')
      if (match && gd.a.name) adj[gd.a.name] = Number(match[1])
    }
    if (Object.keys(adj).length) geometry.adj = adj
    return geometry
  }
  const custom = kid(spPr, 'a:custGeom')
  return custom ? parseCustomGeometry(custom, size, ctx) : undefined
}

export function parseStyleRefs(node: XNode | undefined): StyleRefs | undefined {
  if (!node) return undefined
  const refs: StyleRefs = {}
  const ref = (tag: string) => {
    const element = kid(node, tag)
    if (!element) return undefined
    const color = parseColor(element)
    return { idx: int(element.a.idx) ?? 0, ...(color ? { color } : {}) }
  }
  const fill = ref('a:fillRef')
  if (fill) refs.fill = fill
  const line = ref('a:lnRef')
  if (line) refs.line = line
  const effect = ref('a:effectRef')
  if (effect) refs.effect = effect
  const font = kid(node, 'a:fontRef')
  if (font) {
    const color = parseColor(font)
    const idx = font.a.idx === 'major' || font.a.idx === 'none' ? font.a.idx : 'minor'
    refs.font = { idx, ...(color ? { color } : {}) }
  }
  return Object.keys(refs).length ? refs : undefined
}

/** `a:effectLst`/`a:effectDag` kept as XML. */
export function parseEffects(spPr: XNode | undefined, ctx: PartContext): string | undefined {
  const effects = spPr?.c.filter((child) => child.n === 'a:effectLst' || child.n === 'a:effectDag')
  return effects?.length ? effects.map((node) => rawXml(node, ctx.ns)).join('') : undefined
}

export { at }
