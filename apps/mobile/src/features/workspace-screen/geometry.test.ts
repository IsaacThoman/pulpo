import { describe, expect, it } from 'vitest'
import { clampTransform, fittedSize, keyboardTransform, MAX_ZOOM, pinchTransform, resizedTransform, screenPoint, scrollNotches, SCROLL_NOTCH_PIXELS, SIDE_RAIL_MAX_WIDTH, SIDE_RAIL_MIN_WIDTH, sideRailSuits, sideRailWidth, wheelNotches } from './geometry'

const screen = { width: 1280, height: 800 }
// A phone in portrait: the screen fits the width, 400 points wide and 250 tall.
const viewport = { width: 400, height: 600 }
const fitted = fittedSize(viewport, screen)
const identity = { scale: 1, x: 0, y: 0 }

describe('fittedSize', () => {
  it('fits the width in portrait and the height in landscape', () => {
    expect(fitted).toEqual({ width: 400, height: 250 })
    expect(fittedSize({ width: 900, height: 400 }, screen)).toEqual({ width: 640, height: 400 })
  })

  it('is empty before the viewport is laid out', () => {
    expect(fittedSize({ width: 0, height: 0 }, screen)).toEqual({ width: 0, height: 0 })
  })
})

describe('sideRailWidth', () => {
  it('takes what the picture leaves free at full height', () => {
    expect(sideRailWidth({ width: 860, height: 390 }, screen)).toBe(236)
  })

  it('stays wide enough to use on a short phone and no wider than it needs on a long one', () => {
    expect(sideRailWidth({ width: 640, height: 336 }, screen)).toBe(SIDE_RAIL_MIN_WIDTH)
    expect(sideRailWidth({ width: 1280, height: 720 }, screen)).toBe(SIDE_RAIL_MIN_WIDTH)
    expect(sideRailWidth({ width: 960, height: 400 }, screen)).toBe(SIDE_RAIL_MAX_WIDTH)
  })
})

describe('sideRailSuits', () => {
  it('puts the controls beside the picture on a phone held sideways and on a wide tablet', () => {
    expect(sideRailSuits({ width: 860, height: 390 }, screen)).toBe(true)
    expect(sideRailSuits({ width: 640, height: 336 }, screen)).toBe(true)
    expect(sideRailSuits({ width: 1280, height: 800 }, screen)).toBe(true)
  })

  it('keeps them under the picture in a tall window', () => {
    expect(sideRailSuits({ width: 390, height: 860 }, screen)).toBe(false)
    expect(sideRailSuits({ width: 800, height: 1280 }, screen)).toBe(false)
  })

  it('keeps them under the picture where a rail would cost it more than it gives', () => {
    // An unfolded phone: 400 points of height beside a rail, over 500 without one.
    expect(sideRailSuits({ width: 841, height: 701 }, screen)).toBe(false)
    expect(sideRailSuits({ width: 884, height: 768 }, screen)).toBe(false)
  })
})

describe('screenPoint', () => {
  it('maps a touch on the fitted picture to the screen', () => {
    // The picture is centred: its top is at (600 - 250) / 2.
    expect(screenPoint({ x: 0, y: 175 }, identity, viewport, screen)).toEqual({ x: 0, y: 0 })
    expect(screenPoint({ x: 200, y: 300 }, identity, viewport, screen)).toEqual({ x: 640, y: 400 })
    expect(screenPoint({ x: 400, y: 425 }, identity, viewport, screen)).toEqual({ x: 1280, y: 800 })
  })

  it('ignores a touch beside the picture', () => {
    expect(screenPoint({ x: 200, y: 100 }, identity, viewport, screen)).toBeNull()
    expect(screenPoint({ x: 200, y: 500 }, identity, viewport, screen)).toBeNull()
  })

  it('follows the zoom and the pan', () => {
    // Zoomed 2× about the middle: the middle of the viewport is still the middle of the screen.
    expect(screenPoint({ x: 200, y: 300 }, { scale: 2, x: 0, y: 0 }, viewport, screen)).toEqual({ x: 640, y: 400 })
    // The left edge of the viewport now shows a quarter of the way across.
    expect(screenPoint({ x: 0, y: 300 }, { scale: 2, x: 0, y: 0 }, viewport, screen)).toEqual({ x: 320, y: 400 })
    // Moved right by 200 points, the left edge shows the screen's left edge.
    expect(screenPoint({ x: 0, y: 300 }, { scale: 2, x: 200, y: 0 }, viewport, screen)).toEqual({ x: 0, y: 400 })
  })

  it('maps through any transform the inverse of how the picture is drawn', () => {
    const transform = { scale: 3, x: -150, y: 40 }
    const target = { x: 900, y: 120 }
    const factor = fitted.width / screen.width
    // Where React Native draws that screen point: about the viewport's centre, after moving.
    const drawn = {
      x: viewport.width / 2 + transform.x + transform.scale * (target.x * factor - fitted.width / 2),
      y: viewport.height / 2 + transform.y + transform.scale * (target.y * factor - fitted.height / 2),
    }
    expect(screenPoint(drawn, transform, viewport, screen)).toEqual(target)
  })
})

describe('clampTransform', () => {
  it('keeps the picture from leaving the viewport', () => {
    expect(clampTransform({ scale: 1, x: 80, y: -40 }, viewport, fitted)).toEqual({ scale: 1, x: 0, y: 0 })
    // At 4× the picture is 1600 by 1000: it can move 600 sideways and 200 up or down.
    expect(clampTransform({ scale: 4, x: 900, y: -900 }, viewport, fitted)).toEqual({ scale: 4, x: 600, y: -200 })
  })

  it('limits the zoom', () => {
    expect(clampTransform({ scale: 0.4, x: 0, y: 0 }, viewport, fitted).scale).toBe(1)
    expect(clampTransform({ scale: 40, x: 0, y: 0 }, viewport, fitted).scale).toBe(MAX_ZOOM)
  })
})

describe('pinchTransform', () => {
  it('keeps the point between the fingers under them while zooming', () => {
    // On the vertical middle: at 2× the picture is still shorter than the viewport, so it stays centred.
    const focal = { x: 300, y: 300 }
    const before = screenPoint(focal, identity, viewport, screen)
    const after = pinchTransform(identity, focal, focal, 2, viewport, fitted)
    expect(after.scale).toBe(2)
    expect(screenPoint(focal, after, viewport, screen)).toEqual(before)
  })

  it('moves the picture with the fingers', () => {
    const start = { scale: 3, x: 0, y: 0 }
    expect(pinchTransform(start, { x: 200, y: 300 }, { x: 150, y: 330 }, 1, viewport, fitted)).toEqual({ scale: 3, x: -50, y: 30 })
  })
})

describe('keyboardTransform', () => {
  // A phone on its side: the picture is 640 by 400 points until the keyboard leaves 100 of them.
  const wide = { width: 640, height: 400 }
  const covered = { width: 640, height: 100 }

  it('keeps the picture its size and brings the clicked point into what is left', () => {
    const focus = { x: 640, y: 700 }
    const next = keyboardTransform(identity, wide, covered, screen, focus)
    expect(next).toEqual({ scale: 4, x: 0, y: -150 })
    // The clicked point is where it was drawn before the keyboard, moved to the middle of the strip.
    expect(screenPoint({ x: 320, y: 50 }, next, covered, screen)).toEqual(focus)
  })

  it('stops at the edge of the picture for a point near it', () => {
    expect(keyboardTransform(identity, wide, covered, screen, { x: 640, y: 20 })).toEqual({ scale: 4, x: 0, y: 150 })
  })

  it('shows the part it showed before when nothing was clicked', () => {
    const next = keyboardTransform({ scale: 2, x: 30, y: -40 }, viewport, { width: 400, height: 200 }, screen, null)
    expect(next).toEqual({ scale: 2.5, x: 30, y: -40 })
  })

  it('zooms no further than the viewer allows', () => {
    expect(keyboardTransform(identity, viewport, { width: 400, height: 40 }, screen, null).scale).toBe(MAX_ZOOM)
  })

  it('leaves the view alone when there is nothing to fit into', () => {
    expect(keyboardTransform({ scale: 2, x: 0, y: 0 }, viewport, { width: 400, height: 0 }, screen, null)).toEqual({ scale: 2, x: 0, y: 0 })
  })
})

describe('scrollNotches', () => {
  // At zoom 1 one viewport point is 3.2 screen pixels.
  const notch = SCROLL_NOTCH_PIXELS / 3.2

  it('scrolls down when the finger drags up, one notch per step', () => {
    expect(scrollNotches(-notch * 0.5, 0, identity, viewport, screen)).toBe(0)
    expect(scrollNotches(-notch * 2.5, 0, identity, viewport, screen)).toBe(2)
    expect(scrollNotches(notch * 3, 0, identity, viewport, screen)).toBe(-3)
  })

  it('counts only what earlier updates of the drag did not send', () => {
    expect(scrollNotches(-notch * 3.1, 2, identity, viewport, screen)).toBe(1)
    expect(scrollNotches(-notch * 1.5, 2, identity, viewport, screen)).toBe(-1)
  })

  it('needs a longer drag when zoomed in', () => {
    expect(scrollNotches(-notch * 1.5, 0, { scale: 2, x: 0, y: 0 }, viewport, screen)).toBe(0)
    expect(scrollNotches(-notch * 2, 0, { scale: 2, x: 0, y: 0 }, viewport, screen)).toBe(1)
  })
})

describe('resizedTransform', () => {
  const screen = { width: 1_280, height: 800 }
  const portrait = { width: 400, height: 600 }
  const landscape = { width: 800, height: 360 }

  it('keeps the point in the middle of the view there after a turn of the phone', () => {
    const before = clampTransform({ scale: 2.5, x: 50, y: 10 }, portrait, fittedSize(portrait, screen))
    const middle = screenPoint({ x: portrait.width / 2, y: portrait.height / 2 }, before, portrait, screen)!
    const after = resizedTransform(before, portrait, landscape, screen)
    const moved = screenPoint({ x: landscape.width / 2, y: landscape.height / 2 }, after, landscape, screen)!
    expect(Math.abs(moved.x - middle.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(moved.y - middle.y)).toBeLessThanOrEqual(1)
  })

  it('keeps how large the screen looks, never zooming out past the whole screen', () => {
    const before = { scale: 2.5, x: 0, y: 0 }
    const after = resizedTransform(before, portrait, landscape, screen)
    const pointsPerPixel = (viewport: { width: number; height: number }, scale: number) => fittedSize(viewport, screen).width * scale / screen.width
    expect(pointsPerPixel(landscape, after.scale)).toBeCloseTo(pointsPerPixel(portrait, before.scale))
    expect(resizedTransform({ scale: 1, x: 0, y: 0 }, portrait, landscape, screen).scale).toBe(1)
  })
})

describe('wheelNotches', () => {
  it('sends a notch per wheel step', () => {
    expect(wheelNotches(0, 2)).toEqual({ notches: 2, carry: 0 })
    expect(wheelNotches(0, -1)).toEqual({ notches: -1, carry: 0 })
  })

  it('adds up the small steps of a touchpad', () => {
    const first = wheelNotches(0, 0.5)
    expect(first.notches).toBe(0)
    const second = wheelNotches(first.carry, 0.75)
    expect(second.notches).toBe(1)
    expect(second.carry).toBeCloseTo(0.25)
  })

  it('caps a fast spin and drops what it cut off', () => {
    expect(wheelNotches(0, 35)).toEqual({ notches: 20, carry: 0 })
  })
})

