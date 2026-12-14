/**
 * Geometry of the editing stage, in slide units (EMU): boxes with rotation, hit testing,
 * transform-handle maths (resize with a fixed opposite edge, aspect locks, from-centre), rotation
 * snapping, smart-guide snapping, and the arithmetic of align and distribute.
 */

export interface Point {
  x: number
  y: number
}

/** An element's box: position and size in EMU, rotation in degrees clockwise about its centre. */
export interface Box {
  x: number
  y: number
  w: number
  h: number
  rot: number
}

export type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'

export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export const EMU_PER_PX = 9525
export const EMU_PER_INCH = 914_400
export const EMU_PER_PT = 12_700
export const EMU_PER_CM = 360_000

export const center = (box: Box): Point => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 })

export function rotatePoint(point: Point, around: Point, degrees: number): Point {
  if (!degrees) return point
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  const dx = point.x - around.x
  const dy = point.y - around.y
  return { x: around.x + dx * cos - dy * sin, y: around.y + dx * sin + dy * cos }
}

/** The four corners in slide space (top-left, top-right, bottom-right, bottom-left before rotation). */
export function corners(box: Box): Point[] {
  const c = center(box)
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ].map((point) => rotatePoint(point, c, box.rot))
}

/** The axis-aligned bounds of boxes (with their rotation), or null for none. */
export function bounds(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const box of boxes) {
    for (const point of corners(box)) {
      left = Math.min(left, point.x)
      top = Math.min(top, point.y)
      right = Math.max(right, point.x)
      bottom = Math.max(bottom, point.y)
    }
  }
  return { x: left, y: top, w: right - left, h: bottom - top, rot: 0 }
}

/** Whether `point` is in the box, widened by `tolerance` on every side (so lines can be hit). */
export function hitBox(point: Point, box: Box, tolerance = 0): boolean {
  const local = rotatePoint(point, center(box), -box.rot)
  return local.x >= box.x - tolerance && local.x <= box.x + box.w + tolerance && local.y >= box.y - tolerance && local.y <= box.y + box.h + tolerance
}

/** Whether two axis-aligned rectangles overlap (for the marquee). */
export function intersects(a: Box, b: Box): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
}

/** A rectangle from two corners in any order. */
export function rectFrom(a: Point, b: Point): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y), rot: 0 }
}

export interface ResizeOptions {
  /** Keep the starting aspect ratio (Shift, or a picture's corner handles). */
  keepAspect?: boolean
  /** Resize about the centre (Alt/Option). */
  fromCenter?: boolean
  /** The smallest width and height, in EMU. */
  min?: number
}

/**
 * The box after dragging `handle` to `pointer`: the opposite edge or corner stays where it was
 * (or the centre, with `fromCenter`), in the box's own rotated frame.
 */
export function resizeBox(start: Box, handle: Handle, pointer: Point, options: ResizeOptions = {}): Box {
  const min = options.min ?? EMU_PER_PX
  const c = center(start)
  const local = rotatePoint(pointer, c, -start.rot)
  let left = start.x
  let right = start.x + start.w
  let top = start.y
  let bottom = start.y + start.h
  const east = handle.includes('e')
  const west = handle.includes('w')
  const north = handle.startsWith('n')
  const south = handle.startsWith('s')
  if (east) right = Math.max(local.x, left + min)
  if (west) left = Math.min(local.x, right - min)
  if (south) bottom = Math.max(local.y, top + min)
  if (north) top = Math.min(local.y, bottom - min)
  if (options.fromCenter) {
    if (east) left = c.x - (right - c.x)
    if (west) right = c.x + (c.x - left)
    if (south) top = c.y - (bottom - c.y)
    if (north) bottom = c.y + (c.y - top)
  }
  if (options.keepAspect && start.w > 0 && start.h > 0) {
    const ratio = start.w / start.h
    const corner = (east || west) && (north || south)
    let w = right - left
    let h = bottom - top
    if (corner) {
      // The larger change wins, as in PowerPoint.
      if (w / start.w > h / start.h) h = w / ratio
      else w = h * ratio
    } else if (east || west) h = w / ratio
    else w = h * ratio
    if (options.fromCenter) {
      left = c.x - w / 2
      right = c.x + w / 2
      top = c.y - h / 2
      bottom = c.y + h / 2
    } else {
      if (west) left = right - w
      else if (east) right = left + w
      else {
        left = c.x - w / 2
        right = c.x + w / 2
      }
      if (north) top = bottom - h
      else if (south) bottom = top + h
      else {
        top = c.y - h / 2
        bottom = c.y + h / 2
      }
    }
  }
  const w = right - left
  const h = bottom - top
  // The new centre, in slide space: the local frame turns about the old centre.
  const nc = rotatePoint({ x: (left + right) / 2, y: (top + bottom) / 2 }, c, start.rot)
  return { x: nc.x - w / 2, y: nc.y - h / 2, w, h, rot: start.rot }
}

/** Scales a box's position and size from a group's old bounds to its new ones (multi-select resize). */
export function scaleInto(box: Box, from: Box, to: Box): Box {
  const sx = from.w ? to.w / from.w : 1
  const sy = from.h ? to.h / from.h : 1
  return { x: to.x + (box.x - from.x) * sx, y: to.y + (box.y - from.y) * sy, w: box.w * sx, h: box.h * sy, rot: box.rot }
}

/** The rotation (0–360) for a rotate handle dragged to `pointer`; Shift snaps to 15° steps. */
export function rotationAt(c: Point, pointer: Point, snap: boolean): number {
  let degrees = (Math.atan2(pointer.x - c.x, -(pointer.y - c.y)) * 180) / Math.PI
  if (snap) degrees = Math.round(degrees / 15) * 15
  return normalizeAngle(degrees)
}

export function normalizeAngle(degrees: number): number {
  const value = ((degrees % 360) + 360) % 360
  return Math.round(value * 1000) / 1000 === 360 ? 0 : Math.round(value * 1000) / 1000
}

/** Keeps a drag on one axis when Shift is held (the larger movement wins). */
export function constrainMove(dx: number, dy: number): Point {
  return Math.abs(dx) >= Math.abs(dy) ? { x: dx, y: 0 } : { x: 0, y: dy }
}

/* ------------------------------------------------------------------ smart guides */

/** A guide line shown while dragging: vertical (`x`) or horizontal (`y`) at `pos`, from `from` to `to`. */
export interface Guide {
  axis: 'x' | 'y'
  pos: number
  from: number
  to: number
}

export interface SnapTargets {
  /** Candidate vertical lines with the extent of what they belong to. */
  x: { pos: number; from: number; to: number }[]
  y: { pos: number; from: number; to: number }[]
}

/** Lines to snap to: the slide's edges and centre lines, and each other element's edges and centres. */
export function snapTargets(others: readonly Box[], slide: { w: number; h: number }): SnapTargets {
  const targets: SnapTargets = {
    x: [0, slide.w / 2, slide.w].map((pos) => ({ pos, from: 0, to: slide.h })),
    y: [0, slide.h / 2, slide.h].map((pos) => ({ pos, from: 0, to: slide.w })),
  }
  for (const box of others) {
    const b = bounds([box])!
    for (const pos of [b.x, b.x + b.w / 2, b.x + b.w]) targets.x.push({ pos, from: b.y, to: b.y + b.h })
    for (const pos of [b.y, b.y + b.h / 2, b.y + b.h]) targets.y.push({ pos, from: b.x, to: b.x + b.w })
  }
  return targets
}

function snapAxis(lines: readonly number[], candidates: SnapTargets['x'], threshold: number): { delta: number; matches: { line: number; target: SnapTargets['x'][number] }[] } | null {
  let best: number | null = null
  for (const line of lines) {
    for (const target of candidates) {
      const delta = target.pos - line
      if (Math.abs(delta) <= threshold && (best === null || Math.abs(delta) < Math.abs(best))) best = delta
    }
  }
  if (best === null) return null
  const delta = best
  const matches: { line: number; target: SnapTargets['x'][number] }[] = []
  for (const line of lines) {
    for (const target of candidates) if (Math.abs(target.pos - (line + delta)) < 1) matches.push({ line: line + delta, target })
  }
  return { delta, matches }
}

/**
 * Snaps a moving box (its bounds) to the targets within `threshold`: the offset to add and the
 * guides to draw. Each axis snaps on its own.
 */
export function snapMove(moving: Box, targets: SnapTargets, threshold: number, axes: { x: boolean; y: boolean } = { x: true, y: true }): { dx: number; dy: number; guides: Guide[] } {
  const guides: Guide[] = []
  let dx = 0
  let dy = 0
  if (axes.x) {
    const snapped = snapAxis([moving.x, moving.x + moving.w / 2, moving.x + moving.w], targets.x, threshold)
    if (snapped) {
      dx = snapped.delta
      for (const { line, target } of snapped.matches) {
        guides.push({ axis: 'x', pos: line, from: Math.min(target.from, moving.y), to: Math.max(target.to, moving.y + moving.h) })
      }
    }
  }
  if (axes.y) {
    const snapped = snapAxis([moving.y, moving.y + moving.h / 2, moving.y + moving.h], targets.y, threshold)
    if (snapped) {
      dy = snapped.delta
      for (const { line, target } of snapped.matches) {
        guides.push({ axis: 'y', pos: line, from: Math.min(target.from, moving.x + dx), to: Math.max(target.to, moving.x + dx + moving.w) })
      }
    }
  }
  return { dx, dy, guides: dedupeGuides(guides) }
}

/** Snaps the edges a resize moves (unrotated boxes only); the others stay put. */
export function snapResize(box: Box, handle: Handle, targets: SnapTargets, threshold: number): { box: Box; guides: Guide[] } {
  if (box.rot) return { box, guides: [] }
  const out = { ...box }
  const guides: Guide[] = []
  const pick = (value: number, candidates: SnapTargets['x']) => {
    let best: SnapTargets['x'][number] | null = null
    for (const target of candidates) if (Math.abs(target.pos - value) <= threshold && (!best || Math.abs(target.pos - value) < Math.abs(best.pos - value))) best = target
    return best
  }
  if (handle.includes('e')) {
    const t = pick(out.x + out.w, targets.x)
    if (t) {
      out.w = t.pos - out.x
      guides.push({ axis: 'x', pos: t.pos, from: Math.min(t.from, out.y), to: Math.max(t.to, out.y + out.h) })
    }
  } else if (handle.includes('w')) {
    const t = pick(out.x, targets.x)
    if (t) {
      out.w += out.x - t.pos
      out.x = t.pos
      guides.push({ axis: 'x', pos: t.pos, from: Math.min(t.from, out.y), to: Math.max(t.to, out.y + out.h) })
    }
  }
  if (handle.startsWith('s')) {
    const t = pick(out.y + out.h, targets.y)
    if (t) {
      out.h = t.pos - out.y
      guides.push({ axis: 'y', pos: t.pos, from: Math.min(t.from, out.x), to: Math.max(t.to, out.x + out.w) })
    }
  } else if (handle.startsWith('n')) {
    const t = pick(out.y, targets.y)
    if (t) {
      out.h += out.y - t.pos
      out.y = t.pos
      guides.push({ axis: 'y', pos: t.pos, from: Math.min(t.from, out.x), to: Math.max(t.to, out.x + out.w) })
    }
  }
  if (out.w < EMU_PER_PX || out.h < EMU_PER_PX) return { box, guides: [] }
  return { box: out, guides }
}

function dedupeGuides(guides: Guide[]): Guide[] {
  const seen = new Map<string, Guide>()
  for (const guide of guides) {
    const key = `${guide.axis}:${Math.round(guide.pos)}`
    const existing = seen.get(key)
    if (existing) {
      existing.from = Math.min(existing.from, guide.from)
      existing.to = Math.max(existing.to, guide.to)
    } else seen.set(key, { ...guide })
  }
  return [...seen.values()]
}

/* ------------------------------------------------------------------ align and distribute */

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

/**
 * Offsets that align boxes to a reference rectangle (the selection's bounds, or the slide for a
 * single element), measured on each box's rotated bounds.
 */
export function alignOffsets(boxes: readonly Box[], mode: AlignMode, reference: Box): Point[] {
  return boxes.map((box) => {
    const b = bounds([box])!
    switch (mode) {
      case 'left': return { x: reference.x - b.x, y: 0 }
      case 'center': return { x: reference.x + reference.w / 2 - (b.x + b.w / 2), y: 0 }
      case 'right': return { x: reference.x + reference.w - (b.x + b.w), y: 0 }
      case 'top': return { x: 0, y: reference.y - b.y }
      case 'middle': return { x: 0, y: reference.y + reference.h / 2 - (b.y + b.h / 2) }
      case 'bottom': return { x: 0, y: reference.y + reference.h - (b.y + b.h) }
    }
  })
}

/**
 * Offsets that space boxes evenly between the outermost two (three or more boxes), or across the
 * reference (the slide) when `reference` is given.
 */
export function distributeOffsets(boxes: readonly Box[], axis: 'x' | 'y', reference?: Box): Point[] {
  const items = boxes.map((box, index) => ({ index, b: bounds([box])! }))
  const offsets: Point[] = boxes.map(() => ({ x: 0, y: 0 }))
  if (items.length < (reference ? 1 : 3)) return offsets
  const start = (b: Box) => (axis === 'x' ? b.x : b.y)
  const size = (b: Box) => (axis === 'x' ? b.w : b.h)
  items.sort((a, b) => start(a.b) - start(b.b))
  const first = reference ? start(reference) : start(items[0]!.b)
  const last = reference ? start(reference) + size(reference) : start(items.at(-1)!.b) + size(items.at(-1)!.b)
  const total = items.reduce((sum, item) => sum + size(item.b), 0)
  const gap = reference ? (last - first - total) / (items.length + 1) : (last - first - total) / (items.length - 1)
  let cursor = reference ? first + gap : first
  for (const item of items) {
    const delta = cursor - start(item.b)
    offsets[item.index] = axis === 'x' ? { x: delta, y: 0 } : { x: 0, y: delta }
    cursor += size(item.b) + gap
  }
  return offsets
}
