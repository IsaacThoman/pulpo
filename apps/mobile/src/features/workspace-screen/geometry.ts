/**
 * Where the workspace's screen sits in the viewer and how a touch maps back to it. The picture is
 * fitted into the viewport and centred, then moved by `x`/`y` and zoomed by `scale` about the
 * viewport's centre (React Native transforms a view about its own centre, and the picture is
 * centred in the viewport). These run as worklets during gestures, and in tests as plain functions.
 */

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export interface ViewTransform { scale: number; x: number; y: number }

export const MIN_ZOOM = 1
export const MAX_ZOOM = 5
/** A double tap while watching zooms to this, or back out. */
export const DOUBLE_TAP_ZOOM = 2.5
/** How far a finger drags on the workspace's screen, in its pixels, for one wheel notch. */
export const SCROLL_NOTCH_PIXELS = 48

/** The narrowest and the widest the controls beside the picture get on a phone held sideways. */
export const SIDE_RAIL_MIN_WIDTH = 200
export const SIDE_RAIL_MAX_WIDTH = 280
/** About what the bar, the status and the keys take from the picture's height when they sit above and under it. */
const STACKED_CONTROLS_HEIGHT = 190

export function clampValue(value: number, minimum: number, maximum: number): number {
  'worklet'
  // `|| 0` turns -0 (from a zero range) and NaN into a plain 0.
  return Math.min(maximum, Math.max(minimum, value)) || 0
}

/** The picture's size at zoom 1: as large as fits, keeping the screen's shape. */
export function fittedSize(viewport: Size, screen: Size): Size {
  'worklet'
  const ratio = Math.min(viewport.width / Math.max(1, screen.width), viewport.height / Math.max(1, screen.height))
  const factor = Number.isFinite(ratio) && ratio > 0 ? ratio : 0
  return { width: screen.width * factor, height: screen.height * factor }
}

/**
 * How wide the controls are beside the picture, in `area` (the window without the system's bars):
 * what the picture leaves free at full height, so nothing is taken from it that it could use.
 */
export function sideRailWidth(area: Size, screen: Size): number {
  const free = area.width - area.height * screen.width / Math.max(1, screen.height)
  return clampValue(free, SIDE_RAIL_MIN_WIDTH, SIDE_RAIL_MAX_WIDTH)
}

/**
 * Whether the controls belong beside the picture in a window of `area`: when that leaves the
 * picture taller than it would be with them above and under it. So for a phone on its side, but
 * not for a window that is only a little wider than tall (an unfolded phone, half a split screen),
 * where a rail would take width the picture needs.
 */
export function sideRailSuits(area: Size, screen: Size): boolean {
  const beside = fittedSize({ width: area.width - sideRailWidth(area, screen), height: area.height }, screen)
  const stacked = fittedSize({ width: area.width, height: area.height - STACKED_CONTROLS_HEIGHT }, screen)
  return beside.height > stacked.height
}

/** Keeps the zoomed picture covering the viewport where it can, and centred where it is smaller. */
export function clampTransform(transform: ViewTransform, viewport: Size, fitted: Size): ViewTransform {
  'worklet'
  const scale = clampValue(transform.scale, MIN_ZOOM, MAX_ZOOM)
  const maxX = Math.max(0, (fitted.width * scale - viewport.width) / 2)
  const maxY = Math.max(0, (fitted.height * scale - viewport.height) / 2)
  return { scale, x: clampValue(transform.x, -maxX, maxX), y: clampValue(transform.y, -maxY, maxY) }
}

/**
 * The transform for a two-finger gesture that started at `start` with its fingers' middle at
 * `focalStart`: the point of the picture under that spot follows the fingers' middle (`focal`)
 * while the picture is zoomed by `pinch`.
 */
export function pinchTransform(
  start: ViewTransform,
  focalStart: Point,
  focal: Point,
  pinch: number,
  viewport: Size,
  fitted: Size,
): ViewTransform {
  'worklet'
  const scale = clampValue(start.scale * pinch, MIN_ZOOM, MAX_ZOOM)
  const ratio = scale / start.scale
  const centreX = viewport.width / 2
  const centreY = viewport.height / 2
  return clampTransform({
    scale,
    x: focal.x - centreX - ratio * (focalStart.x - centreX - start.x),
    y: focal.y - centreY - ratio * (focalStart.y - centreY - start.y),
  }, viewport, fitted)
}

/**
 * The view while the keyboard covers part of the viewer. The viewport got shorter (`viewport`,
 * from `baseViewport`), and a picture fitted into what is left would be a thumbnail. Instead it
 * keeps the size it had with `base`, and moves so that `focus` stays in sight: a point on the
 * workspace's screen, usually the field that was just clicked. Without one it shows the part it
 * showed before, as far as that still fits.
 */
export function keyboardTransform(base: ViewTransform, baseViewport: Size, viewport: Size, screen: Size, focus: Point | null): ViewTransform {
  const baseFitted = fittedSize(baseViewport, screen)
  const fitted = fittedSize(viewport, screen)
  if (baseFitted.width <= 0 || fitted.width <= 0) return clampTransform(base, viewport, fitted)
  const scale = clampValue(base.scale * baseFitted.width / fitted.width, MIN_ZOOM, MAX_ZOOM)
  // How many points of the viewer one pixel of the workspace's screen takes.
  const zoom = fitted.width * scale / Math.max(1, screen.width)
  const baseZoom = baseFitted.width * base.scale / Math.max(1, screen.width)
  return clampTransform({
    scale,
    x: focus ? (screen.width / 2 - focus.x) * zoom : base.x * zoom / baseZoom,
    y: focus ? (screen.height / 2 - focus.y) * zoom : base.y * zoom / baseZoom,
  }, viewport, fitted)
}

/**
 * The view after the viewport changed width (the phone turned, a foldable opened, a split window
 * resized): the point of the workspace's screen that was in the middle stays there, at the zoom it
 * had in points of the viewer per pixel of the screen, as far as the new viewport allows.
 */
export function resizedTransform(transform: ViewTransform, from: Size, to: Size, screen: Size): ViewTransform {
  return keyboardTransform(transform, from, to, screen, null)
}

/**
 * The point on the workspace's screen under a touch at `point` in the viewport, in the screen's
 * pixels, or null when the touch is beside the picture.
 */
export function screenPoint(point: Point, transform: ViewTransform, viewport: Size, screen: Size): Point | null {
  'worklet'
  const fitted = fittedSize(viewport, screen)
  if (fitted.width <= 0 || fitted.height <= 0 || transform.scale <= 0) return null
  const localX = fitted.width / 2 + (point.x - viewport.width / 2 - transform.x) / transform.scale
  const localY = fitted.height / 2 + (point.y - viewport.height / 2 - transform.y) / transform.scale
  if (localX < 0 || localY < 0 || localX > fitted.width || localY > fitted.height) return null
  const factor = screen.width / fitted.width
  return {
    x: Math.round(clampValue(localX * factor, 0, screen.width)),
    y: Math.round(clampValue(localY * factor, 0, screen.height)),
  }
}

/**
 * Whole wheel notches for a drag of `distance` viewport points, on top of what earlier updates of
 * the same drag already sent. The finger moves the page as on a phone, so dragging up scrolls down.
 */
export function scrollNotches(distance: number, sent: number, transform: ViewTransform, viewport: Size, screen: Size): number {
  'worklet'
  const fitted = fittedSize(viewport, screen)
  if (fitted.width <= 0 || transform.scale <= 0) return 0
  const pixels = -distance * (screen.width / fitted.width) / transform.scale
  return Math.trunc(pixels / SCROLL_NOTCH_PIXELS) - sent
}

/** The most notches one scroll event may carry. */
const MAX_WHEEL_NOTCHES = 20

/**
 * Mouse wheel or touchpad steps as whole wheel notches. A touchpad reports many small steps, so
 * what is left over of a notch is carried into the next event rather than lost or rounded up.
 */
export function wheelNotches(carry: number, steps: number): { notches: number; carry: number } {
  const total = carry + steps
  const notches = clampValue(Math.trunc(total), -MAX_WHEEL_NOTCHES, MAX_WHEEL_NOTCHES)
  return { notches, carry: notches === Math.trunc(total) ? total - notches : 0 }
}

