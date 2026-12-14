/**
 * Copying and pasting slides and elements, within a deck and between decks (in the same browser).
 * Elements travel with their effective boxes, so a pasted placeholder lands where it was drawn.
 */
import type { Deck, Slide, SlideElement } from '@pulpo/office/presentation'
import { paragraphText } from '@pulpo/office/presentation'
import { effectiveXfrm } from './ops'

export const ELEMENTS_MIME = 'application/x-pulpo-slide-elements'
export const SLIDES_MIME = 'application/x-pulpo-slides'

export interface ElementsClip {
  kind: 'elements'
  /** The document they came from (pictures only resolve within it). */
  docId: string
  slideId: string
  elements: SlideElement[]
}

export interface SlidesClip {
  kind: 'slides'
  docId: string
  slides: Slide[]
}

export type Clip = ElementsClip | SlidesClip

export function copyElements(deck: Deck, slide: Slide, ids: readonly string[], docId: string): ElementsClip {
  const elements = slide.elements.filter((element) => ids.includes(element.id)).map((element) => {
    const copy = structuredClone(element) as SlideElement
    const xfrm = effectiveXfrm(deck, slide, element)
    if (xfrm) copy.xfrm = { ...xfrm }
    return copy
  })
  return { kind: 'elements', docId, slideId: slide.id, elements }
}

export function copySlides(deck: Deck, ids: readonly string[], docId: string): SlidesClip {
  return { kind: 'slides', docId, slides: deck.slides.filter((slide) => ids.includes(slide.id)).map((slide) => structuredClone(slide)) }
}

/** The text of copied elements, for pasting into other apps. */
export function clipText(clip: Clip): string {
  const texts: string[] = []
  const visit = (elements: readonly SlideElement[]) => {
    for (const element of elements) {
      if (element.type === 'shape' && element.text) texts.push(element.text.paragraphs.map(paragraphText).join('\n'))
      else if (element.type === 'table') texts.push(element.rows.map((row) => row.cells.map((cell) => cell.text.paragraphs.map(paragraphText).join(' ')).join('\t')).join('\n'))
      else if (element.type === 'group') visit(element.children)
    }
  }
  if (clip.kind === 'elements') visit(clip.elements)
  else for (const slide of clip.slides) visit(slide.elements)
  return texts.filter((text) => text.trim()).join('\n\n')
}

const VALID_ELEMENT_TYPES = new Set(['shape', 'picture', 'table', 'chart', 'group', 'graphic'])
const SHA256_RE = /^[0-9a-f]{64}$/
const MAX_CLIP_ELEMENTS = 500
const MAX_CLIP_SLIDES = 200
const MAX_CLIP_DEPTH = 32

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidXfrm(value: unknown): boolean {
  if (value === undefined) return true
  if (!isRecord(value)) return false
  const { x, y, w, h, rot } = value
  if (typeof x !== 'number' || !Number.isFinite(x)) return false
  if (typeof y !== 'number' || !Number.isFinite(y)) return false
  if (typeof w !== 'number' || !Number.isFinite(w) || w < 0) return false
  if (typeof h !== 'number' || !Number.isFinite(h) || h < 0) return false
  if (rot !== undefined && (typeof rot !== 'number' || !Number.isFinite(rot))) return false
  return true
}

function hasValidAssets(value: unknown, depth = 0): boolean {
  if (depth > MAX_CLIP_DEPTH || value === null || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every((item) => hasValidAssets(item, depth + 1))
  const record = value as Record<string, unknown>
  if ('sha256' in record) {
    if (typeof record.sha256 !== 'string' || !SHA256_RE.test(record.sha256)) return false
  }
  for (const item of Object.values(record)) {
    if (!hasValidAssets(item, depth + 1)) return false
  }
  return true
}

function isValidElement(value: unknown, depth = 0): value is SlideElement {
  if (depth > MAX_CLIP_DEPTH || !isRecord(value)) return false
  if (typeof value.id !== 'string' || typeof value.type !== 'string' || !VALID_ELEMENT_TYPES.has(value.type)) return false
  if (!isValidXfrm(value.xfrm)) return false
  if (!hasValidAssets(value, 0)) return false
  switch (value.type) {
    case 'picture':
      return isRecord(value.fill) && value.fill.kind === 'image'
    case 'table':
      return Array.isArray(value.columns) && Array.isArray(value.rows)
    case 'chart':
      return isRecord(value.chart) && Array.isArray(value.chart.plots)
    case 'graphic':
      return isRecord(value.raw) && typeof value.raw.xml === 'string'
    case 'group':
      return isValidXfrm(value.child) && Array.isArray(value.children) && value.children.length <= MAX_CLIP_ELEMENTS
        && value.children.every((child) => isValidElement(child, depth + 1))
    case 'shape':
      return true
    default:
      return false
  }
}

function isValidSlide(value: unknown): value is Slide {
  if (!isRecord(value)) return false
  if (typeof value.id !== 'string' || typeof value.layoutId !== 'string') return false
  if (!Array.isArray(value.elements) || value.elements.length > MAX_CLIP_ELEMENTS) return false
  if (!hasValidAssets(value.background, 0)) return false
  return value.elements.every((element) => isValidElement(element, 0))
}

export function parseClip(text: string | undefined | null): Clip | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as unknown
    if (!isRecord(value) || typeof value.docId !== 'string') return null
    if (value.kind === 'elements' && typeof value.slideId === 'string' && Array.isArray(value.elements)
      && value.elements.length > 0 && value.elements.length <= MAX_CLIP_ELEMENTS
      && value.elements.every((element) => isValidElement(element, 0))) {
      return value as unknown as ElementsClip
    }
    if (value.kind === 'slides' && Array.isArray(value.slides)
      && value.slides.length > 0 && value.slides.length <= MAX_CLIP_SLIDES
      && value.slides.every((slide) => isValidSlide(slide))) {
      return value as unknown as SlidesClip
    }
  } catch {
    // Not ours.
  }
  return null
}

/**
 * Pasted elements, placed: kept where they were unless the same spot on the target slide is taken
 * (pasting on the slide copied from), then stepped down and right until free. Placeholders stay
 * placeholders only where the target slide has none of the same kind.
 */
export function placePasted(deck: Deck, target: Slide, elements: readonly SlideElement[], step: number): SlideElement[] {
  const occupied = new Set(target.elements.map((element) => {
    const xfrm = effectiveXfrm(deck, target, element)
    return xfrm ? `${xfrm.x}:${xfrm.y}` : ''
  }))
  let offset = 0
  while (elements.some((element) => element.xfrm && occupied.has(`${element.xfrm.x + offset}:${element.xfrm.y + offset}`)) && offset < step * 50) offset += step
  const placeholders = new Set(target.elements.filter((element) => element.placeholder).map((element) => `${element.placeholder!.type}:${element.placeholder!.idx ?? ''}`))
  return elements.map((element) => {
    const copy = structuredClone(element) as SlideElement
    if (copy.xfrm) copy.xfrm = { ...copy.xfrm, x: copy.xfrm.x + offset, y: copy.xfrm.y + offset }
    if (copy.placeholder && placeholders.has(`${copy.placeholder.type}:${copy.placeholder.idx ?? ''}`)) delete copy.placeholder
    return copy
  })
}
