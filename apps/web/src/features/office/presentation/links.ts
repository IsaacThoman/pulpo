/**
 * Safe activation of slide hyperlinks (`[data-link-url]` and `[data-link-slide]`) in read-only
 * surfaces (PresentationPreview and SlideShow).
 */

/** Validates an external hyperlink URL; only `https:`, `http:`, and `mailto:` may be opened. */
export function safeExternalLinkUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
      return parsed.href
    }
  } catch {
    // Malformed or relative URL.
  }
  return null
}

/**
 * Handles a click on an element inside a rendered slide. Returns true when the click landed on a
 * hyperlink (whether opened, jumped to a slide, or blocked for an unsafe scheme), so callers know
 * not to advance the slide.
 */
export function activateSlideLink(
  target: EventTarget | null,
  onSlideLink: (slideId: string) => void,
): boolean {
  if (!(target instanceof Element)) return false
  const linkEl = target.closest<HTMLElement>('[data-link-url], [data-link-slide]')
  if (!linkEl) return false
  const slideId = linkEl.dataset.linkSlide
  if (slideId) {
    onSlideLink(slideId)
    return true
  }
  const url = safeExternalLinkUrl(linkEl.dataset.linkUrl)
  if (url) {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
  return true
}
