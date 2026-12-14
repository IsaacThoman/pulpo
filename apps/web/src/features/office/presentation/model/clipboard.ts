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

export function parseClip(text: string | undefined | null): Clip | null {
  if (!text) return null
  try {
    const value = JSON.parse(text) as Partial<Clip>
    if (value.kind === 'elements' && Array.isArray(value.elements) && typeof value.docId === 'string') return value as ElementsClip
    if (value.kind === 'slides' && Array.isArray(value.slides) && typeof value.docId === 'string') return value as SlidesClip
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
