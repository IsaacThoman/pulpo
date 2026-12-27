import { describe, expect, it } from 'vitest'
import {
  classifyImageDrag,
  fittedImageSize,
  IMAGE_DRAG_DISMISS,
  IMAGE_DRAG_PAGE,
  IMAGE_DRAG_UNDECIDED,
  IMAGE_DRAG_ZOOM_PAN,
  mountedPages,
  originTransform,
  PAGE_EDGE_RESISTANCE,
  pagerDragOffset,
  settledPage,
} from './imagePager'

describe('image pager', () => {
  it('follows a drag between pages and resists past the first and last image', () => {
    expect(pagerDragOffset(1, 3, 400, -100)).toBe(-500)
    expect(pagerDragOffset(1, 3, 400, 100)).toBe(-300)
    expect(pagerDragOffset(0, 3, 400, 100)).toBe(100 * PAGE_EDGE_RESISTANCE)
    expect(pagerDragOffset(2, 3, 400, -100)).toBe(-800 - 100 * PAGE_EDGE_RESISTANCE)
  })

  it('turns the page after a long drag or a fling, and stays otherwise', () => {
    expect(settledPage(1, 3, 400, -50, 0)).toBe(1)
    expect(settledPage(1, 3, 400, -150, 0)).toBe(2)
    expect(settledPage(1, 3, 400, -20, -900)).toBe(2)
    expect(settledPage(1, 3, 400, 150, 0)).toBe(0)
    expect(settledPage(1, 3, 400, 20, 900)).toBe(0)
    expect(settledPage(1, 3, 400, 20, -900)).toBe(1)
  })

  it('never turns past the first or last image', () => {
    expect(settledPage(0, 3, 400, 300, 2000)).toBe(0)
    expect(settledPage(2, 3, 400, -300, -2000)).toBe(2)
  })

  it('keeps the current image and its neighbours mounted', () => {
    expect(mountedPages(0, 1)).toEqual([0])
    expect(mountedPages(0, 4)).toEqual([0, 1])
    expect(mountedPages(2, 4)).toEqual([1, 2, 3])
    expect(mountedPages(3, 4)).toEqual([2, 3])
  })

  it('starts the opening image over the thumbnail it was opened from', () => {
    const viewport = { width: 400, height: 800 }
    expect(originTransform({ x: 20, y: 100, width: 100, height: 100 }, viewport, { x: 0, y: 200, width: 400, height: 400 })).toEqual({ x: -130, y: -250, scale: 0.25 })
    expect(originTransform({ x: 0, y: 0, width: 800, height: 800 }, viewport, { x: 0, y: 200, width: 400, height: 400 })?.scale).toBe(1)
    expect(originTransform({ x: 0, y: 0, width: 0, height: 100 }, viewport, { x: 0, y: 200, width: 400, height: 400 })).toBeNull()
  })

  it('computes fitted image dimensions and rejects invalid source sizes', () => {
    const viewport = { width: 400, height: 800 }
    expect(fittedImageSize(viewport, { width: 1600, height: 800 })).toEqual({ width: 400, height: 200 })
    expect(fittedImageSize(viewport, { width: 400, height: 1600 })).toEqual({ width: 200, height: 800 })
    expect(fittedImageSize(viewport, { width: 0, height: 800 })).toBeNull()
    expect(fittedImageSize(viewport, { width: 800, height: 0 })).toBeNull()
    expect(fittedImageSize(viewport, { width: Number.NaN, height: 800 })).toBeNull()
  })

  it('classifies single-finger drags by zoom level and direction', () => {
    expect(classifyImageDrag(2, 3, 2)).toBe(IMAGE_DRAG_ZOOM_PAN)
    expect(classifyImageDrag(1.05, 0, 15)).toBe(IMAGE_DRAG_ZOOM_PAN)
    expect(classifyImageDrag(1, 5, 5)).toBe(IMAGE_DRAG_UNDECIDED)
    expect(classifyImageDrag(1, -12, 4)).toBe(IMAGE_DRAG_PAGE)
    expect(classifyImageDrag(1, 4, 15)).toBe(IMAGE_DRAG_DISMISS)
    expect(classifyImageDrag(1, 12, -12)).toBe(IMAGE_DRAG_PAGE)
  })
})
