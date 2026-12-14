import type { ResolvedSection } from '@pulpo/office/document'
import { PAGE_GAP, type PageLayout } from './editor/pagination'

/** Keep the measured line breaks, headers, page numbers and footnotes. Remove only the
 * screen gap from each page boundary, including the spacers around explicit breaks. */
function paginatedCopy(source: HTMLElement, layout: PageLayout): HTMLElement {
  const stage = source.cloneNode(true) as HTMLElement
  const height = layout.height - PAGE_GAP * (layout.pages.length - 1)
  stage.removeAttribute('data-story-editing')
  stage.removeAttribute('data-nonprinting')
  stage.dataset.print = 'pages'
  stage.style.height = `${height}px`
  stage.style.minHeight = '0'
  stage.querySelector<HTMLElement>('.pulpo-document-body')!.style.minHeight = '0'
  for (const gap of stage.querySelectorAll<HTMLElement>('.pulpo-page-gap')) {
    gap.style.height = `${Math.max(0, parseFloat(gap.style.height) - PAGE_GAP)}px`
  }
  for (const spacer of stage.querySelectorAll<HTMLElement>('.pulpo-page-spacer')) {
    const size = parseFloat(spacer.style.height)
    if (size > 0) spacer.style.height = `${Math.max(0, size - PAGE_GAP)}px`
  }
  for (const group of stage.querySelectorAll<HTMLElement>('[data-story-page]')) {
    const index = Number(group.dataset.storyPage)
    for (const story of group.querySelectorAll<HTMLElement>('.pulpo-story, .pulpo-notes')) {
      if (story.style.top) story.style.top = `${parseFloat(story.style.top) - index * PAGE_GAP}px`
      if (story.style.bottom) story.style.bottom = `${parseFloat(story.style.bottom) - (layout.pages.length - index - 1) * PAGE_GAP}px`
    }
  }
  return stage
}

/** Pageless documents and text columns need the browser to reflow the body onto paper. */
function flowingCopy(source: HTMLElement, sections: readonly ResolvedSection[]): HTMLElement {
  const stage = source.cloneNode(false) as HTMLElement
  stage.removeAttribute('style')
  stage.removeAttribute('data-story-editing')
  stage.removeAttribute('data-nonprinting')
  stage.dataset.print = 'flow'
  const body = source.querySelector('.pulpo-document-body')!.cloneNode(true) as HTMLElement
  body.removeAttribute('style')
  body.querySelectorAll('.pulpo-pages, .pulpo-page-spacer').forEach((node) => node.remove())
  let sectionIndex = 0
  const addSection = () => {
    const section = sections[sectionIndex++]!
    const container = body.cloneNode(false) as HTMLElement
    if (sectionIndex > 1 && section.start !== 'continuous') container.style.breakBefore = 'page'
    if (section.columns > 1) {
      container.style.columnCount = String(section.columns)
      container.style.columnGap = `${section.columnSpace}pt`
      if (section.columnSeparator) container.style.columnRule = '1px solid currentColor'
    }
    stage.append(container)
    return container
  }
  let container = addSection()
  for (const child of [...body.children]) {
    if (child.classList.contains('pulpo-section-break') && sectionIndex < sections.length) container = addSection()
    else container.append(child)
  }
  for (const area of source.querySelectorAll('.pulpo-notes')) {
    const copy = area.cloneNode(true) as HTMLElement
    copy.style.cssText = 'position:relative;margin-top:1em'
    stage.append(copy)
  }
  return stage
}

let activePrintCleanup: (() => void) | null = null

/** Print just this editor, including the browser's Save as PDF fallback. */
export function printDocument(body: HTMLElement, sections: readonly ResolvedSection[], layout: PageLayout | null, title: string): void {
  const source = body.closest<HTMLElement>('.pulpo-doc-stage')
  const first = sections[0]
  if (!source || !first) return
  activePrintCleanup?.()
  const usePages = layout && !layout.pageless && sections.every((section) =>
    section.columns === 1 && section.pageWidth === first.pageWidth && section.pageHeight === first.pageHeight)
  const stage = usePages ? paginatedCopy(source, layout) : flowingCopy(source, sections)
  stage.querySelectorAll('.pulpo-story-label, .pulpo-story-area, .pulpo-doc-page, .collaboration-carets__caret, .tiptap-invisible-character').forEach((node) => node.remove())
  stage.querySelectorAll('[contenteditable]').forEach((node) => node.removeAttribute('contenteditable'))
  stage.querySelectorAll('[data-editing]').forEach((node) => node.removeAttribute('data-editing'))
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.append(frame)
  const target = frame.contentDocument
  const win = frame.contentWindow
  if (!target || !win) {
    frame.remove()
    return
  }
  target.title = title
  const pending: Promise<unknown>[] = []
  for (const sheet of document.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = sheet.cloneNode(true) as HTMLElement
    if (copy.tagName === 'LINK') pending.push(new Promise<void>((resolve) => { copy.onload = copy.onerror = () => resolve() }))
    target.head.append(copy)
  }
  const margin = usePages ? '0' : [first.marginTop, first.marginRight, first.marginBottom, first.marginLeft].map((value) => `${value}pt`).join(' ')
  const style = target.createElement('style')
  style.textContent = `@page { size: ${first.pageWidth}pt ${first.pageHeight}pt; margin: ${margin}; }
    html, body { margin: 0; padding: 0; background: white; height: auto; overflow: visible; }
    .pulpo-doc-stage { zoom: 1 !important; print-color-adjust: exact; }`
  target.head.append(style)
  target.body.append(stage)
  for (const image of target.images) if (image.src) pending.push(image.decode().catch(() => undefined))
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    win.removeEventListener('afterprint', cleanup)
    window.removeEventListener('afterprint', cleanup)
    window.removeEventListener('pagehide', cleanup)
    if (activePrintCleanup === cleanup) activePrintCleanup = null
    frame.remove()
  }
  activePrintCleanup = cleanup
  window.addEventListener('pagehide', cleanup, { once: true })
  void Promise.all(pending).then(() => target.fonts.ready).then(() => {
    if (cleaned || !frame.isConnected) return
    win.addEventListener('afterprint', cleanup, { once: true })
    window.addEventListener('afterprint', cleanup, { once: true })
    win.focus()
    win.print()
  })
}
