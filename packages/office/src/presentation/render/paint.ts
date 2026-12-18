/**
 * Fills and outlines as SVG paint: solid colours, gradients (vectors in the shape's own space so
 * the box corners land on 0 % and 100 %, as in PowerPoint), pictures (stretch, tile, crop,
 * transparency, duotone, greyscale), patterns, and line dashes and arrowheads.
 */
import type { AssetRef, Color, Fill, ImageFill, Line, LineEnd } from '../model.js'
import { colorCss, mixLinear, resolveColor, rgbaCss, type ColorContext, type Rgba } from './color.js'
import { s, type VNode } from './vnode.js'

export const EMU_PER_PX = 9525
export const px = (emu: number) => emu / EMU_PER_PX
export const round = (n: number) => Math.round(n * 100) / 100

export interface PaintContext {
  colors: ColorContext
  /** Collected `<defs>` children. */
  defs: VNode[]
  /** A document-unique id. */
  id: () => string
  assetUrl: (asset: AssetRef) => string | undefined
  warn: (message: string) => void
  /** The enclosing group's fill, for `grpFill`. */
  groupFill?: Fill
}

export interface Box {
  w: number
  h: number
}

/** Formats unsupported by browsers. */
export function drawableImage(asset: AssetRef | null | undefined): asset is AssetRef {
  return !!asset && !/^image\/(x-emf|x-wmf|emf|wmf|tiff|vnd\.ms-photo)$/.test(asset.mime)
}

/** The asset to draw for a picture fill: the SVG version when there is one. */
export function imageAsset(fill: ImageFill): AssetRef | undefined {
  if (fill.svg) return fill.svg
  return fill.image ?? undefined
}

/**
 * Gradient stops. Office blends gradient colours in linear RGB, which SVG renderers do not
 * support, so each span between two stops gets intermediate stops blended that way.
 */
function stopNodes(fill: Extract<Fill, { kind: 'gradient' }>, colors: ColorContext): VNode[] {
  const resolved = [...fill.stops]
    .sort((a, b) => a.pos - b.pos)
    .map((stop) => ({ pos: stop.pos, color: resolveColor(stop.color, colors) ?? ([0, 0, 0, 0] as Rgba) }))
  const nodes: VNode[] = []
  const push = (pos: number, color: Rgba) => nodes.push(s('stop', {
    offset: `${round(pos)}%`,
    'stop-color': rgbaCss([color[0], color[1], color[2], 1]),
    'stop-opacity': round(color[3]),
  }))
  resolved.forEach((stop, index) => {
    const next = resolved[index + 1]
    push(stop.pos, stop.color)
    if (!next || next.pos - stop.pos < 1) return
    for (let step = 1; step < GRADIENT_STEPS; step += 1) {
      const t = step / GRADIENT_STEPS
      push(stop.pos + (next.pos - stop.pos) * t, mixLinear(stop.color, next.color, t))
    }
  })
  return nodes
}

const GRADIENT_STEPS = 8

/** Duotone or greyscale as an SVG filter id. */
function imageFilter(fill: ImageFill, ctx: PaintContext, colors: ColorContext): string | undefined {
  if (fill.duotone) {
    const [a, b] = fill.duotone.map((color) => resolveColor(color, colors) ?? ([0, 0, 0, 1] as Rgba)) as [Rgba, Rgba]
    const id = ctx.id()
    const table = (i: number) => `${a[i]!.toFixed(3)} ${b[i]!.toFixed(3)}`
    ctx.defs.push(s('filter', { id, 'color-interpolation-filters': 'sRGB' }, [
      s('feColorMatrix', { type: 'saturate', values: '0' }),
      s('feComponentTransfer', {}, [
        s('feFuncR', { type: 'table', tableValues: table(0) }),
        s('feFuncG', { type: 'table', tableValues: table(1) }),
        s('feFuncB', { type: 'table', tableValues: table(2) }),
      ]),
    ]))
    return id
  }
  if (fill.grayscale) {
    const id = ctx.id()
    ctx.defs.push(s('filter', { id, 'color-interpolation-filters': 'sRGB' }, [s('feColorMatrix', { type: 'saturate', values: '0' })]))
    return id
  }
  return undefined
}

/**
 * Lays out a picture in a `box`: the stretch rectangle, then the crop (the picture grows so the
 * cropped part fills the rectangle). Returns the picture's own rectangle in box coordinates.
 */
export function imageRect(fill: ImageFill, box: Box): { x: number; y: number; w: number; h: number } {
  const stretch = fill.stretch ?? { l: 0, t: 0, r: 0, b: 0 }
  const bx = (box.w * stretch.l) / 100
  const by = (box.h * stretch.t) / 100
  const bw = box.w * (1 - (stretch.l + stretch.r) / 100)
  const bh = box.h * (1 - (stretch.t + stretch.b) / 100)
  const crop = fill.crop ?? { l: 0, t: 0, r: 0, b: 0 }
  const iw = bw / Math.max(0.0001, 1 - (crop.l + crop.r) / 100)
  const ih = bh / Math.max(0.0001, 1 - (crop.t + crop.b) / 100)
  return { x: bx - (crop.l / 100) * iw, y: by - (crop.t / 100) * ih, w: iw, h: ih }
}

/** An `<image>` for a picture fill in a box (or a grey stand-in when it cannot be drawn). */
export function imageNode(fill: ImageFill, box: Box, ctx: PaintContext, colors: ColorContext = ctx.colors): VNode {
  const asset = imageAsset(fill)
  const url = drawableImage(asset) ? ctx.assetUrl(asset) : undefined
  if (!url) {
    const mime = asset?.mime
    if (mime && !drawableImage(asset)) ctx.warn(`unsupported image format ${mime}`)
    return s('rect', { width: round(box.w), height: round(box.h), fill: '#E4E4E7', 'data-missing-image': mime ?? 'missing' })
  }
  const rect = imageRect(fill, box)
  const filter = imageFilter(fill, ctx, colors)
  return s('image', {
    href: url,
    x: round(rect.x),
    y: round(rect.y),
    width: round(rect.w),
    height: round(rect.h),
    preserveAspectRatio: 'none',
    opacity: fill.alpha !== undefined ? round(fill.alpha / 100) : undefined,
    filter: filter ? `url(#${filter})` : undefined,
  })
}

/** A pattern's foreground share, approximating DrawingML's preset hatches by blending. */
function patternShare(preset: string): number {
  const pct = /^pct(\d+)$/.exec(preset)?.[1]
  if (pct) return Number(pct) / 100
  if (preset.startsWith('lt')) return 0.25
  if (preset.startsWith('dk')) return 0.6
  return 0.4
}

/**
 * An SVG paint value (`none`, a colour, or `url(#id)`) for a fill drawn in a box. Gradients and
 * pictures are defined in the box's user space.
 */
export function paint(fill: Fill | undefined, ctx: PaintContext, box: Box, ph?: Color): string {
  const colors = ph ? { ...ctx.colors, ph } : ctx.colors
  if (!fill || fill.kind === 'none') return 'none'
  switch (fill.kind) {
    case 'group':
      return ctx.groupFill && ctx.groupFill.kind !== 'group' ? paint(ctx.groupFill, { ...ctx, groupFill: undefined }, box, ph) : 'none'
    case 'solid':
      return colorCss(fill.color, colors)
    case 'gradient': {
      if (!fill.stops.length) return 'none'
      const id = ctx.id()
      const stops = stopNodes(fill, colors)
      if (fill.path) {
        // Position 0 sits at the focus rectangle, 100 % at the farthest corner.
        const focus = fill.focus ?? { l: 50, t: 50, r: 50, b: 50 }
        const cx = ((focus.l + (100 - focus.r)) / 200) * box.w
        const cy = ((focus.t + (100 - focus.b)) / 200) * box.h
        const r = Math.max(...[[0, 0], [box.w, 0], [0, box.h], [box.w, box.h]].map(([x, y]) => Math.hypot(x! - cx, y! - cy)), 0.01)
        // DrawingML path gradients run from the focus (first stop) outwards; SVG radial gradients
        // run from the centre, which matches.
        ctx.defs.push(s('radialGradient', { id, gradientUnits: 'userSpaceOnUse', cx: round(cx), cy: round(cy), r: round(r) }, stops))
      } else {
        const angle = ((fill.angle ?? 0) * Math.PI) / 180
        const half = (Math.abs(box.w * Math.cos(angle)) + Math.abs(box.h * Math.sin(angle))) / 2
        const x1 = box.w / 2 - half * Math.cos(angle)
        const y1 = box.h / 2 - half * Math.sin(angle)
        ctx.defs.push(s('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1: round(x1), y1: round(y1), x2: round(box.w - x1), y2: round(box.h - y1) }, stops))
      }
      return `url(#${id})`
    }
    case 'image': {
      const id = ctx.id()
      const asset = imageAsset(fill)
      if (fill.tile && drawableImage(asset)) {
        const url = ctx.assetUrl(asset)
        if (!url) return 'none'
        const tw = Math.max(1, (asset.width ?? 96) * fill.tile.sx)
        const th = Math.max(1, (asset.height ?? 96) * fill.tile.sy)
        const filter = imageFilter(fill, ctx, colors)
        ctx.defs.push(s('pattern', {
          id, patternUnits: 'userSpaceOnUse', width: round(tw), height: round(th),
          x: round(px(fill.tile.tx ?? 0)), y: round(px(fill.tile.ty ?? 0)),
        }, [s('image', {
          href: url, width: round(tw), height: round(th), preserveAspectRatio: 'none',
          opacity: fill.alpha !== undefined ? round(fill.alpha / 100) : undefined, filter: filter ? `url(#${filter})` : undefined,
        })]))
        return `url(#${id})`
      }
      ctx.defs.push(s('pattern', { id, patternUnits: 'userSpaceOnUse', width: round(box.w), height: round(box.h) }, [imageNode(fill, box, ctx, colors)]))
      return `url(#${id})`
    }
    case 'pattern': {
      const fg = resolveColor(fill.fg, colors)
      const bg = resolveColor(fill.bg, colors)
      if (!fg || !bg) return 'none'
      const k = patternShare(fill.preset)
      return rgbaCss([0, 1, 2, 3].map((i) => bg[i]! + (fg[i]! - bg[i]!) * k) as Rgba)
    }
  }
  return 'none'
}

/** A CSS background for HTML boxes (table cells): solids and gradients; pictures fall back to their average look. */
export function cssBackground(fill: Fill | undefined, ctx: PaintContext, ph?: Color): string | undefined {
  const colors = ph ? { ...ctx.colors, ph } : ctx.colors
  if (!fill || fill.kind === 'none') return undefined
  if (fill.kind === 'solid') return colorCss(fill.color, colors)
  if (fill.kind === 'group') return ctx.groupFill ? cssBackground(ctx.groupFill, { ...ctx, groupFill: undefined }, ph) : undefined
  if (fill.kind === 'gradient') {
    if (!fill.stops.length) return undefined
    const stops = fill.stops.map((stop) => `${colorCss(stop.color, colors)} ${round(stop.pos)}%`).join(', ')
    return fill.path ? `radial-gradient(${stops})` : `linear-gradient(${round((fill.angle ?? 0) + 90)}deg, ${stops})`
  }
  if (fill.kind === 'pattern') {
    const fg = resolveColor(fill.fg, colors)
    const bg = resolveColor(fill.bg, colors)
    if (!fg || !bg) return undefined
    const k = patternShare(fill.preset)
    return rgbaCss([0, 1, 2, 3].map((i) => bg[i]! + (fg[i]! - bg[i]!) * k) as Rgba)
  }
  return undefined
}

const DASHES: Record<string, number[]> = {
  dash: [4, 3], sysDash: [3, 1], sysDot: [1, 1], dot: [1, 3], dashDot: [4, 3, 1, 3], lgDash: [8, 3], lgDashDot: [8, 3, 1, 3],
  lgDashDotDot: [8, 3, 1, 3, 1, 3], sysDashDot: [3, 1, 1, 1], sysDashDotDot: [3, 1, 1, 1, 1, 1],
}

/** The drawn stroke width in pixels (hairlines show as one device pixel, like PowerPoint). */
export function strokeWidth(line: Line): number {
  return Math.max(px(line.width ?? 9525), 0.75)
}

function arrowhead(end: LineEnd, color: string, start: boolean, ctx: PaintContext): string | undefined {
  if (end.type === 'none') return undefined
  const id = ctx.id()
  const size = (value?: string) => (value === 'sm' ? 2 : value === 'lg' ? 5 : 3)
  const w = size(end.w)
  const l = size(end.len)
  let shape: VNode = s('path', { d: `M0 0L${l} ${w / 2}L0 ${w}Z`, fill: color })
  if (end.type === 'arrow') shape = s('path', { d: `M0 0L${l} ${w / 2}L0 ${w}`, fill: 'none', stroke: color, 'stroke-width': 0.6 })
  else if (end.type === 'oval') shape = s('ellipse', { cx: l / 2, cy: w / 2, rx: l / 2, ry: w / 2, fill: color })
  else if (end.type === 'diamond') shape = s('path', { d: `M0 ${w / 2}L${l / 2} 0L${l} ${w / 2}L${l / 2} ${w}Z`, fill: color })
  else if (end.type === 'stealth') shape = s('path', { d: `M0 0L${l} ${w / 2}L0 ${w}L${l * 0.3} ${w / 2}Z`, fill: color })
  ctx.defs.push(s('marker', {
    id, viewBox: `0 0 ${l} ${w}`, refX: round(l * 0.6), refY: w / 2, markerWidth: l, markerHeight: w,
    orient: start ? 'auto-start-reverse' : 'auto', markerUnits: 'strokeWidth',
  }, [shape]))
  return `url(#${id})`
}

/** SVG stroke attributes for an outline (`stroke="none"` when there is none). */
export function strokeAttributes(line: Line | undefined, ctx: PaintContext, box: Box, ph?: Color): Record<string, string | number | undefined> {
  if (!line?.fill || line.fill.kind === 'none') return { stroke: 'none' }
  const color = paint(line.fill, ctx, box, ph)
  if (color === 'none') return { stroke: 'none' }
  const width = strokeWidth(line)
  const attrs: Record<string, string | number | undefined> = { stroke: color, 'stroke-width': round(width) }
  if (typeof line.dash === 'string' && DASHES[line.dash]) attrs['stroke-dasharray'] = DASHES[line.dash]!.map((d) => round(d * width)).join(' ')
  else if (Array.isArray(line.dash) && line.dash.length) attrs['stroke-dasharray'] = line.dash.map((d) => round((d / 100) * width)).join(' ')
  attrs['stroke-linecap'] = line.cap === 'rnd' ? 'round' : line.cap === 'sq' ? 'square' : 'butt'
  attrs['stroke-linejoin'] = line.join === 'round' ? 'round' : line.join === 'bevel' ? 'bevel' : 'miter'
  const solid = line.fill.kind === 'solid' ? color : '#000'
  if (line.head) attrs['marker-start'] = arrowhead(line.head, solid, true, ctx)
  if (line.tail) attrs['marker-end'] = arrowhead(line.tail, solid, false, ctx)
  return attrs
}

/** A CSS border for an HTML box (table cells). */
export function cssBorder(line: Line | undefined, ctx: PaintContext): string | undefined {
  if (!line) return undefined
  if (!line.fill || line.fill.kind === 'none') return 'none'
  const color = line.fill.kind === 'solid' ? colorCss(line.fill.color, ctx.colors) : cssBackground(line.fill, ctx)
  if (!color) return 'none'
  const style = typeof line.dash === 'string' && /dot/i.test(line.dash) ? 'dotted' : line.dash && line.dash !== 'solid' ? 'dashed' : line.compound === 'dbl' ? 'double' : 'solid'
  return `${round(Math.max(1, px(line.width ?? 12700)))}px ${style} ${color}`
}
