import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { AssetRef, Deck, Slide } from '@pulpo/office/presentation'
import { cn } from '@/lib/utils'
import { EMU_PER_PX } from '../model/geometry'
import { ChartHost, drawSlide } from './draw'

/**
 * A slide drawn at the width of its box (thumbnails, the slide sorter, the slide show, the
 * presenter view, the file preview). With `lazy` it is drawn the first time it comes near the
 * view; with `liveCharts` charts are live ECharts drawings instead of the renderer's static ones.
 */
export function SlideCanvas({ deck, slide, assetUrl, version = 0, number, lazy = false, liveCharts = false, interactive = false, className, label }: {
  deck: Deck
  slide: Slide
  assetUrl: (asset: AssetRef) => string | undefined
  /** Bumped when pictures load, to redraw. */
  version?: number
  number?: number
  lazy?: boolean
  liveCharts?: boolean
  /** Allow clicks on `[data-link-url]` / `[data-link-slide]` elements inside the slide. */
  interactive?: boolean
  className?: string
  label?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [visible, setVisible] = useState(!lazy)
  const prefix = useId().replace(/[^a-zA-Z0-9]/g, '')
  const [charts] = useState(() => (liveCharts ? new ChartHost() : null))
  const slideW = deck.size.cx / EMU_PER_PX
  const slideH = deck.size.cy / EMU_PER_PX

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (visible) return
    const element = box.current
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '400px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [visible])

  useEffect(() => () => charts?.destroy(), [charts])

  // Redrawn when this slide, the deck's look, or the pictures change, not for edits on other slides.
  const { themes, masters, layouts, size } = deck
  useLayoutEffect(() => {
    const element = target.current
    if (!element || !visible) return
    try {
      drawSlide(element, deck, slide, { assetUrl, charts, idPrefix: `t${prefix}-`, ...(number !== undefined ? { slideNumber: number } : {}) })
    } catch {
      element.replaceChildren()
    }
    // oxlint-disable-next-line react/exhaustive-deps -- `deck` changes for edits on any slide; its parts this drawing uses are listed
  }, [slide, themes, masters, layouts, size, assetUrl, version, number, visible, charts, prefix])

  const scale = width > 0 ? width / slideW : 0
  return (
    <div
      ref={box}
      role={label ? 'img' : undefined}
      aria-label={label}
      className={cn('relative w-full overflow-hidden bg-white', className)}
      style={{ aspectRatio: `${deck.size.cx} / ${deck.size.cy}` }}
    >
      <div
        ref={target}
        aria-hidden={label ? true : undefined}
        className={cn(
          'pointer-events-none absolute top-0 left-0',
          interactive && '[&_[data-link-slide]]:pointer-events-auto [&_[data-link-slide]]:cursor-pointer [&_[data-link-url]]:pointer-events-auto [&_[data-link-url]]:cursor-pointer',
        )}
        style={{ width: slideW, height: slideH, transform: `scale(${scale})`, transformOrigin: '0 0', visibility: scale ? 'visible' : 'hidden' }}
      />
    </div>
  )
}
