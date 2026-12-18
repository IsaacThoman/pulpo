import { describe, expect, it } from 'vitest'
import {
  alignOffsets, bounds, constrainMove, distributeOffsets, hitBox, resizeBox, rotationAt, scaleInto, snapMove, snapResize, snapTargets, type Box,
} from './geometry'

const box = (x: number, y: number, w: number, h: number, rot = 0): Box => ({ x, y, w, h, rot })

describe('resizing', () => {
  it('keeps the opposite corner, or the centre, and the aspect ratio when asked', () => {
    expect(resizeBox(box(0, 0, 100, 50), 'se', { x: 200, y: 80 }, { min: 1 })).toEqual(box(0, 0, 200, 80))
    expect(resizeBox(box(0, 0, 100, 50), 'nw', { x: -100, y: -50 }, { min: 1 })).toEqual(box(-100, -50, 200, 100))
    expect(resizeBox(box(0, 0, 100, 50), 'se', { x: 300, y: 60 }, { keepAspect: true, min: 1 })).toEqual(box(0, 0, 300, 150))
    expect(resizeBox(box(0, 0, 100, 100), 'e', { x: 150, y: 0 }, { fromCenter: true, min: 1 })).toEqual(box(-50, 0, 200, 100))
    // The default minimum is a pixel (9525 EMU).
    expect(resizeBox(box(0, 0, 100_000, 100_000), 'se', { x: 0, y: 0 }).w).toBe(9525)
  })

  it('never turns a box inside out', () => {
    const out = resizeBox(box(0, 0, 100, 100), 'e', { x: -500, y: 0 }, { min: 10 })
    expect(out.w).toBe(10)
    expect(out.x).toBe(0)
  })

  it('resizes a rotated box in its own frame', () => {
    // A box turned 90°: its east handle points down on the slide.
    const start = box(0, 0, 100, 50, 90)
    const out = resizeBox(start, 'e', { x: 50, y: 25 + 100 }, { min: 1 })
    expect(out.w).toBeCloseTo(150)
    expect(out.h).toBeCloseTo(50)
    expect(out.rot).toBe(90)
  })

  it('scales members of a selection with its bounds', () => {
    expect(scaleInto(box(10, 10, 10, 10), box(0, 0, 100, 100), box(0, 0, 200, 50))).toEqual(box(20, 5, 20, 5))
  })
})

describe('rotation, hit testing, and constraints', () => {
  it('measures rotation from straight up, snapping to 15° with Shift', () => {
    expect(rotationAt({ x: 0, y: 0 }, { x: 10, y: 0 }, false)).toBe(90)
    expect(rotationAt({ x: 0, y: 0 }, { x: 10, y: -9 }, true)).toBe(45)
    expect(rotationAt({ x: 0, y: 0 }, { x: -10, y: 0 }, false)).toBe(270)
  })

  it('hits rotated boxes by their shape, not their bounds', () => {
    const diamond = box(0, 0, 100, 100, 45)
    expect(hitBox({ x: 50, y: 50 }, diamond)).toBe(true)
    expect(hitBox({ x: 2, y: 2 }, diamond)).toBe(false)
    expect(bounds([diamond])!.w).toBeCloseTo(141.42, 1)
  })

  it('keeps Shift-drags on the larger axis', () => {
    expect(constrainMove(10, 3)).toEqual({ x: 10, y: 0 })
    expect(constrainMove(-2, -9)).toEqual({ x: 0, y: -9 })
  })
})

describe('smart guides', () => {
  // In EMU, as on a slide (10 000 EMU is about a pixel).
  const K = 10_000
  const targets = snapTargets([box(500 * K, 500 * K, 100 * K, 100 * K)], { w: 1000 * K, h: 800 * K })

  it('snaps a moving box to the slide centre and to other boxes, with guides', () => {
    const snap = snapMove(box(447 * K, 10 * K, 100 * K, 50 * K), targets, 5 * K)
    expect(snap.dx).toBe(3 * K)
    expect(snap.guides.some((guide) => guide.axis === 'x' && guide.pos === 500 * K)).toBe(true)
    const none = snapMove(box(300 * K, 300 * K, 40 * K, 40 * K), targets, 5 * K)
    expect(none).toEqual({ dx: 0, dy: 0, guides: [] })
  })

  it('snaps only the edges a resize moves', () => {
    const { box: out, guides } = snapResize(box(100 * K, 100 * K, 397 * K, 50 * K), 'e', targets, 5 * K)
    expect(out.w).toBe(400 * K)
    expect(out.x).toBe(100 * K)
    expect(guides).toHaveLength(1)
  })
})

describe('align and distribute', () => {
  const boxes = [box(0, 0, 10, 10), box(50, 20, 20, 20), box(200, 5, 10, 30)]

  it('aligns to a reference', () => {
    const reference = bounds(boxes)!
    expect(alignOffsets(boxes, 'left', reference).map((point) => point.x)).toEqual([0, -50, -200])
    expect(alignOffsets(boxes, 'bottom', reference).map((point) => point.y)).toEqual([30, 0, 5])
  })

  it('spaces boxes evenly between the outer two', () => {
    const offsets = distributeOffsets(boxes, 'x')
    const moved = boxes.map((item, index) => item.x + offsets[index]!.x)
    // Gaps: (210 - 40) / 2 = 85 between each.
    expect(moved).toEqual([0, 95, 200])
  })
})
