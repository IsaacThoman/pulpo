/**
 * Measuring text the way the slide draws it, for autofit: paragraphs are drawn with the renderer's
 * styles into a hidden box of the text area's width, and their height is read back.
 */
import type { Autofit, Deck, Slide, SlideElement } from '@pulpo/office/presentation'
import { mergeBody, partChain, placeholderChain, shapeGeometry, toDom } from '@pulpo/office/presentation/render'
import { autofitValue, chooseAutofitStep } from '../model/autofit'
import { effectiveXfrm } from '../model/ops'
import { shapeTextContext, styledParagraphs } from './style-context'

const EMU_PER_PX = 9525

let host: HTMLDivElement | null = null

function measuringHost(doc: Document): HTMLDivElement {
  if (host?.ownerDocument === doc && host.isConnected) return host
  host = doc.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none;contain:layout style;'
  doc.body.appendChild(host)
  return host
}

export interface TextFit {
  /** The autofit to store for "shrink text on overflow" (unchanged kinds return undefined). */
  autofit?: Autofit
  /** The height (EMU) for "resize shape to fit text". */
  height?: number
}

/**
 * What a shape's autofit setting asks for now: the shrink step that makes its text fit, or the
 * height that fits its text. Undefined when the shape does not autofit (or is drawn vertically).
 */
export function fitText(deck: Deck, slide: Slide, element: SlideElement, doc: Document = document): TextFit | undefined {
  if (element.type !== 'shape' || !element.text) return undefined
  const parts = partChain(deck, { slide })
  const chain = placeholderChain(element, 'slide', parts.layout, parts.master)
  const body = mergeBody(chain)
  const kind = body.autofit?.kind
  if (kind !== 'normal' && kind !== 'shape') return undefined
  if (body.vert && body.vert !== 'horz') return undefined
  const xfrm = effectiveXfrm(deck, slide, element)
  if (!xfrm) return undefined
  const w = xfrm.w / EMU_PER_PX
  const h = xfrm.h / EMU_PER_PX
  const geometry = shapeGeometry(element.geometry ?? (chain.elements.find((item) => item.type === 'shape' && item.geometry) as typeof element | undefined)?.geometry, w, h)
  const insets = { l: (body.insets?.l ?? 91_440) / EMU_PER_PX, t: (body.insets?.t ?? 45_720) / EMU_PER_PX, r: (body.insets?.r ?? 91_440) / EMU_PER_PX, b: (body.insets?.b ?? 45_720) / EMU_PER_PX }
  const textWidth = Math.max(1, geometry.textRect.r - geometry.textRect.l - insets.l - insets.r)
  const available = geometry.textRect.b - geometry.textRect.t - insets.t - insets.b
  const context = shapeTextContext(deck, slide, element)
  const box = measuringHost(doc)
  box.style.width = `${textWidth}px`
  box.style.whiteSpace = body.wrap === 'none' ? 'nowrap' : 'normal'
  const measure = (font: number, spacing: number) => {
    const nodes = styledParagraphs(element.text!.paragraphs, context, { font, spacingReduction: spacing })
    box.replaceChildren(...nodes.map((node) => toDom(node, doc)))
    return box.getBoundingClientRect().height
  }
  try {
    if (kind === 'shape') {
      const needed = measure(1, 0)
      const height = Math.round((needed + insets.t + insets.b + (h - (geometry.textRect.b - geometry.textRect.t))) * EMU_PER_PX)
      return { height: Math.max(EMU_PER_PX * 8, height) }
    }
    const step = chooseAutofitStep(available, (candidate) => measure(candidate.font, candidate.spacing))
    return { autofit: autofitValue(step) }
  } finally {
    box.replaceChildren()
  }
}
