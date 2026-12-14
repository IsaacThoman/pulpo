/**
 * Mounting a drawn slide in the page, scaled to its container with a CSS transform. The drawing
 * keeps its 96 dpi pixel size, so text lays out exactly as it would at 100 %.
 */
import type { Deck, Slide } from '../model.js'
import { renderSlide, type RenderOptions, type RenderedSlide } from './slide.js'
import { toDom } from './vnode.js'

export interface MountOptions extends RenderOptions {
  /** A fixed scale; by default the slide fits the container's width and follows its resizes. */
  scale?: number
}

export interface MountedSlide {
  /** The element that holds the scaled slide (sized to the scaled slide). */
  element: HTMLElement
  /** Redraws, with a new version of the slide or the deck. */
  update: (deck: Deck, slide: Slide) => RenderedSlide
  /** Sets a fixed scale, or `undefined` to fit the container again. */
  setScale: (scale: number | undefined) => void
  destroy: () => void
}

/** Draws a slide into `container`, replacing its contents. */
export function mountSlide(container: HTMLElement, deck: Deck, slide: Slide, options: MountOptions = {}): MountedSlide {
  const doc = container.ownerDocument
  const host = doc.createElement('div')
  host.style.position = 'relative'
  host.style.overflow = 'hidden'
  container.replaceChildren(host)
  let rendered: RenderedSlide | undefined
  let fixed = options.scale
  let inner: HTMLElement | undefined

  const layout = () => {
    if (!rendered || !inner) return
    const available = container.clientWidth
    const scale = fixed ?? (available > 0 ? available / rendered.width : 1)
    inner.style.transform = `scale(${scale})`
    inner.style.transformOrigin = '0 0'
    host.style.width = `${rendered.width * scale}px`
    host.style.height = `${rendered.height * scale}px`
  }

  const update = (nextDeck: Deck, nextSlide: Slide) => {
    rendered = renderSlide(nextDeck, nextSlide, options)
    inner = toDom(rendered.node, doc) as HTMLElement
    host.replaceChildren(inner)
    layout()
    return rendered
  }

  const view = doc.defaultView as (Window & typeof globalThis) | null
  const observer = view?.ResizeObserver ? new view.ResizeObserver(() => layout()) : undefined
  observer?.observe(container)
  update(deck, slide)

  return {
    element: host,
    update,
    setScale: (scale) => {
      fixed = scale
      layout()
    },
    destroy: () => {
      observer?.disconnect()
      host.remove()
    },
  }
}
