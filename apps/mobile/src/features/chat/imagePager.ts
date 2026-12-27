/**
 * The Android image viewer's paging and its open/close transition. These run as worklets during
 * gestures and animations, and in tests as plain functions.
 */

import type { AttachmentPreviewFrame } from './attachmentPreviewPolicy'

/** A drag past this share of the width, or a fling faster than `PAGE_FLING_VELOCITY`, turns the page. */
export const PAGE_TURN_FRACTION = 0.3
export const PAGE_FLING_VELOCITY = 500
/** How much of a drag moves the pager past its first or last image. */
export const PAGE_EDGE_RESISTANCE = 0.25

/** Where the pager sits for a horizontal drag of `dx` from page `index`, resisting past the ends. */
export function pagerDragOffset(index: number, count: number, width: number, dx: number): number {
  'worklet'
  const pastEnd = (index <= 0 && dx > 0) || (index >= count - 1 && dx < 0)
  return -index * width + (pastEnd ? dx * PAGE_EDGE_RESISTANCE : dx)
}

/** The page a drag of `dx` released at `velocity` settles on. */
export function settledPage(index: number, count: number, width: number, dx: number, velocity: number): number {
  'worklet'
  if (dx < 0 && (dx < -width * PAGE_TURN_FRACTION || velocity < -PAGE_FLING_VELOCITY)) return Math.min(count - 1, index + 1)
  if (dx > 0 && (dx > width * PAGE_TURN_FRACTION || velocity > PAGE_FLING_VELOCITY)) return Math.max(0, index - 1)
  return index
}

/** The pages worth keeping mounted around `index`: it and its neighbours. */
export function mountedPages(index: number, count: number): number[] {
  const pages: number[] = []
  for (let page = Math.max(0, index - 1); page <= Math.min(count - 1, index + 1); page += 1) pages.push(page)
  return pages
}

/**
 * How far the full-screen image is moved and scaled at the start of its opening (and the end of
 * its closing) so that it covers the thumbnail it was opened from: centred on the thumbnail and
 * fitted inside it. `destination` is where the image sits full screen in `viewport`.
 */
export function originTransform(
  origin: AttachmentPreviewFrame,
  viewport: { width: number; height: number },
  destination: AttachmentPreviewFrame,
): { x: number; y: number; scale: number } | null {
  if (origin.width <= 0 || origin.height <= 0 || destination.width <= 0 || destination.height <= 0) return null
  const scale = Math.min(1, origin.width / destination.width, origin.height / destination.height)
  return {
    x: origin.x + origin.width / 2 - viewport.width / 2,
    y: origin.y + origin.height / 2 - viewport.height / 2,
    scale,
  }
}

/**
 * The image's fitted size inside `viewport`, or `null` when the reported source dimensions are
 * missing or non-positive (so a bad decode measurement never collapses pan bounds to zero).
 */
export function fittedImageSize(
  viewport: { width: number; height: number },
  source: { width?: number; height?: number },
): { width: number; height: number } | null {
  'worklet'
  const sourceWidth = source.width ?? 0
  const sourceHeight = source.height ?? 0
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) return null
  if (viewport.width <= 0 || viewport.height <= 0) return null
  const sourceRatio = sourceWidth / sourceHeight
  const viewportRatio = viewport.width / viewport.height
  if (sourceRatio > viewportRatio) return { width: viewport.width, height: viewport.width / sourceRatio }
  return { width: viewport.height * sourceRatio, height: viewport.height }
}

/**
 * What a single-finger drag in the Android image viewer means once it moves past slop:
 * `0` undecided, `1` pan zoomed image, `2` turn page, `3` drag to dismiss.
 */
export const IMAGE_DRAG_UNDECIDED = 0
export const IMAGE_DRAG_ZOOM_PAN = 1
export const IMAGE_DRAG_PAGE = 2
export const IMAGE_DRAG_DISMISS = 3
export const IMAGE_ZOOM_THRESHOLD = 1.01
export const IMAGE_TAP_MAX_DISTANCE = 10

export function classifyImageDrag(scale: number, dx: number, dy: number): number {
  'worklet'
  if (scale > IMAGE_ZOOM_THRESHOLD) return IMAGE_DRAG_ZOOM_PAN
  const absX = Math.abs(dx)
  const absY = Math.abs(dy)
  if (absY >= 12 && absY > absX) return IMAGE_DRAG_DISMISS
  if (absX >= 10 && absX >= absY) return IMAGE_DRAG_PAGE
  return IMAGE_DRAG_UNDECIDED
}
