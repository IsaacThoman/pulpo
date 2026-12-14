/**
 * Browser-print fallback for PDF export when the server's Office conversion service is not
 * configured: renders every slide into a hidden print iframe with `@page` sized to the deck's
 * aspect ratio and invokes `print()`.
 */
import { clampSlideDimension, type AssetRef, type Deck } from '@pulpo/office/presentation'
import { renderSlide, toDom } from '@pulpo/office/presentation/render'
import { EMU_PER_INCH, EMU_PER_PX } from './model/geometry'

/** Prints all slides of `deck` sized to its page dimensions (one slide per page). */
export function printPresentation(
  deck: Deck,
  assetUrl: (asset: AssetRef) => string | undefined,
  title?: string,
): void {
  if (typeof document === 'undefined') return
  const cx = clampSlideDimension(deck.size.cx, 12_192_000)
  const cy = clampSlideDimension(deck.size.cy, 6_858_000)
  const wIn = (cx / EMU_PER_INCH).toFixed(4)
  const hIn = (cy / EMU_PER_INCH).toFixed(4)
  const wPx = Math.round(cx / EMU_PER_PX)
  const hPx = Math.round(cy / EMU_PER_PX)

  const iframe = document.createElement('iframe')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.setAttribute('data-pulpo-print-frame', '')
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;'
  document.body.appendChild(iframe)

  const frameDoc = iframe.contentDocument
  const frameWin = iframe.contentWindow
  if (!frameDoc || !frameWin) {
    iframe.remove()
    return
  }

  frameDoc.open()
  frameDoc.write('<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>')
  frameDoc.close()
  if (title) frameDoc.title = title

  for (const link of document.head.querySelectorAll('link[rel="stylesheet"]')) {
    frameDoc.head.appendChild(link.cloneNode(true))
  }

  const style = frameDoc.createElement('style')
  style.textContent = [
    `@page { size: ${wIn}in ${hIn}in; margin: 0; }`,
    '* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }',
    'html, body { margin: 0; padding: 0; background: #ffffff; }',
    `.pulpo-print-slide { width: ${wPx}px; height: ${hPx}px; overflow: hidden; page-break-after: always; break-after: page; }`,
    '.pulpo-print-slide:last-child { page-break-after: auto; break-after: auto; }',
  ].join('\n')
  frameDoc.head.appendChild(style)

  const start = deck.firstSlideNumber ?? 1
  deck.slides.forEach((slide, index) => {
    const page = frameDoc.createElement('div')
    page.className = 'pulpo-print-slide'
    const rendered = renderSlide(deck, slide, {
      assetUrl,
      slideNumber: start + index,
      idPrefix: `print-${index}-`,
    })
    page.appendChild(toDom(rendered.node, frameDoc))
    frameDoc.body.appendChild(page)
  })

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    frameWin.removeEventListener('afterprint', cleanup)
    iframe.remove()
  }
  frameWin.addEventListener('afterprint', cleanup)
  window.setTimeout(cleanup, 60_000)

  frameWin.focus()
  frameWin.print()
}
