/**
 * Print layout: real pages (size, margins, header and footer areas, page gaps) drawn around a
 * single flowing ProseMirror document, without changing the document.
 *
 * The technique comes from tiptap-pagination-plus 3.1.0 (https://github.com/RomikMakavana/tiptap-pagination-plus),
 * rewritten and extended here for Pulpo (per-section page setup, headers and footers measured
 * from the document, manual page and section breaks, footnote areas, zoom, and a layout others
 * can read). Its licence:
 *
 *   MIT License
 *
 *   Copyright (c) Romik Makavana
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 *   and associated documentation files (the "Software"), to deal in the Software without
 *   restriction, including without limitation the rights to use, copy, modify, merge, publish,
 *   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 *   Software is furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all copies or
 *   substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
 *   BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 *   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 *   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 *
 * How it works: one widget at the start of the document holds a pair of floats per page. A
 * zero-width float as tall as the page's body is followed by a full-width float as tall as the
 * gap between two bodies (this page's bottom margin and footer, the gap, the next page's header
 * and top margin). Lines of text flow around the floats, so paragraphs split between pages at
 * line boundaries, and the floats never enter the document: nothing here writes to Yjs.
 * Manual breaks are block widgets whose height is set to reach the next page's body.
 */
import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import {
  DEFAULT_SECTION_ID,
  headerFooterFor,
  resolveSections,
  type ResolvedSection,
  type SectionPatch,
} from '@pulpo/office/document'
import { MODEL_CHANGED_META } from './lists'
import type { DocumentModelSnapshot } from './model'

/** CSS pixels per point. */
export const PX_PER_PT = 96 / 72
/** The grey gap between pages, in CSS pixels. */
export const PAGE_GAP = 16

const px = (points: number) => points * PX_PER_PT

/** One page as laid out in the page column (CSS pixels from the column's top). */
export interface LaidOutPage {
  index: number
  sectionId: string
  /** 1-based number within its section, for first-page headers. */
  pageInSection: number
  /** What a page number field shows. */
  number: number
  width: number
  height: number
  top: number
  /** Horizontal offset of the page in the column (pages narrower than the widest are centred). */
  left: number
  bodyTop: number
  bodyBottom: number
  marginLeft: number
  marginRight: number
  marginTop: number
  marginBottom: number
  /** Distance from the page's top/bottom edge to its header/footer. */
  marginHeader: number
  marginFooter: number
  headerId: string | null
  footerId: string | null
  /** Height reserved for this page's footnotes, above the footer. */
  footnotesHeight: number
}

export interface PageLayout {
  pageless: boolean
  pages: LaidOutPage[]
  /** Width of the widest page. */
  columnWidth: number
  /** Height of all pages and gaps. */
  height: number
  /** Inset of the text from the column's sides (the first section's margins). */
  insetLeft: number
  insetRight: number
}

/** What the layout is computed from besides the document. */
export interface PaginationInputs {
  pageless: boolean
  /** Section setup with Word's header/footer inheritance, in document order. */
  sections: ResolvedSection[]
  /** For each page, the section it belongs to (the first page is always the first section). */
  pageSections: string[]
  evenAndOddHeaders: boolean
  /** Measured header/footer content heights by `docHeaders` id, in CSS pixels. */
  slotHeights: ReadonlyMap<string, number>
  /** Measured footnote areas by page index, in CSS pixels. */
  footnoteHeights: ReadonlyMap<number, number>
}

/** Lays pages out from their sections; pure, so it can be tested and computed ahead of the DOM. */
export function computePageLayout(inputs: PaginationInputs): PageLayout {
  const byId = new Map(inputs.sections.map((section) => [section.id, section]))
  const first = inputs.sections[0]!
  const pageCount = Math.max(1, inputs.pageSections.length)
  const widths = inputs.pageSections.map((id) => px((byId.get(id) ?? first).pageWidth))
  const columnWidth = Math.max(px(first.pageWidth), ...widths)
  const pages: LaidOutPage[] = []
  let top = 0
  let previousSection = ''
  let pageInSection = 0
  let number = 0
  for (let index = 0; index < pageCount; index++) {
    const sectionId = inputs.pageSections[index] ?? first.id
    const section = byId.get(sectionId) ?? first
    pageInSection = sectionId === previousSection ? pageInSection + 1 : 1
    number = sectionId !== previousSection && section.pageNumberStart !== null ? section.pageNumberStart : number + 1
    previousSection = sectionId
    const headerId = headerFooterFor(section, 'header', pageInSection, number, inputs.evenAndOddHeaders)
    const footerId = headerFooterFor(section, 'footer', pageInSection, number, inputs.evenAndOddHeaders)
    const headerHeight = headerId ? inputs.slotHeights.get(headerId) ?? 0 : 0
    const footerHeight = footerId ? inputs.slotHeights.get(footerId) ?? 0 : 0
    const footnotesHeight = inputs.footnoteHeights.get(index) ?? 0
    const height = px(section.pageHeight)
    const marginTop = px(Math.abs(section.marginTop))
    const marginBottom = px(Math.abs(section.marginBottom))
    // Like Word: a tall header or footer pushes the body away from it.
    const headerArea = Math.max(marginTop, px(section.marginHeader) + headerHeight)
    const footerArea = Math.max(marginBottom, px(section.marginFooter) + footerHeight) + footnotesHeight
    // The body always keeps at least an inch, whatever the margins and headers say.
    const bodyHeight = Math.max(px(72), height - headerArea - footerArea)
    const width = px(section.pageWidth)
    pages.push({
      index,
      sectionId,
      pageInSection,
      number,
      width,
      height,
      top,
      left: (columnWidth - width) / 2,
      bodyTop: top + headerArea,
      bodyBottom: top + headerArea + bodyHeight,
      marginLeft: px(section.marginLeft + section.marginGutter),
      marginRight: px(section.marginRight),
      marginTop,
      marginBottom,
      marginHeader: px(section.marginHeader),
      marginFooter: px(section.marginFooter),
      headerId,
      footerId,
      footnotesHeight,
    })
    top += height + PAGE_GAP
  }
  const firstPage = pages[0]!
  return {
    pageless: inputs.pageless,
    pages,
    columnWidth,
    height: top - PAGE_GAP,
    insetLeft: firstPage.left + firstPage.marginLeft,
    insetRight: columnWidth - firstPage.left - firstPage.width + firstPage.marginRight,
  }
}

/** The page whose body (or the gap before it) holds `y`; pages past the last are extrapolated. */
export function pageIndexAt(layout: PageLayout, y: number): number {
  const { pages } = layout
  for (let index = 0; index < pages.length; index++) if (y < pages[index]!.bodyBottom) return index
  const last = pages[pages.length - 1]!
  const stride = last.height + PAGE_GAP
  return pages.length + Math.floor((y - last.bodyBottom) / stride)
}

/** The top of a page's body, past the last laid-out page too (repeating the last page's geometry). */
export function bodyTopOf(layout: PageLayout, index: number): number {
  const { pages } = layout
  const page = pages[index]
  if (page) return page.bodyTop
  const last = pages[pages.length - 1]!
  return last.bodyTop + (index - pages.length + 1) * (last.height + PAGE_GAP)
}

type ForcedBreak = 'page' | 'section' | 'before'

interface ForcedBreakSpec {
  /** Position of the block that starts on a new page. */
  pos: number
  kind: ForcedBreak
  sectionId?: string
  /** For section breaks: start on an odd or even page. */
  parity?: 'odd' | 'even'
}

/** Where pages must break: after page breaks and section breaks, before "page break before" paragraphs. */
export function forcedBreaks(doc: ProseMirrorNode, sections: Readonly<Record<string, SectionPatch>>): ForcedBreakSpec[] {
  const breaks: ForcedBreakSpec[] = []
  let pending: ForcedBreakSpec | null = null
  doc.forEach((node, offset) => {
    if (pending) {
      breaks.push({ ...pending, pos: offset })
      pending = null
    }
    if (node.type.name === 'pageBreak') pending = { pos: 0, kind: 'page' }
    else if (node.type.name === 'sectionBreak') {
      const sectionId = typeof node.attrs.sectionId === 'string' ? node.attrs.sectionId : null
      const start = sectionId ? sections[sectionId]?.start ?? 'nextPage' : 'nextPage'
      if (start !== 'continuous') pending = { pos: 0, kind: 'section', sectionId: sectionId ?? undefined, parity: start === 'oddPage' ? 'odd' : start === 'evenPage' ? 'even' : undefined }
    } else if (node.type.name === 'paragraph' && node.attrs.pageBreakBefore === true && offset > 0) {
      breaks.push({ pos: offset, kind: 'before' })
    }
  })
  // A break at the very end still starts a (blank) page.
  if (pending) breaks.push({ ...(pending as ForcedBreakSpec), pos: doc.content.size })
  return breaks
}

/** The body's top-level blocks as `resolveSections` wants them. */
export function bodyBlocks(doc: ProseMirrorNode): { type: string; attrs: Record<string, unknown> }[] {
  const blocks: { type: string; attrs: Record<string, unknown> }[] = []
  doc.forEach((node) => blocks.push({ type: node.type.name, attrs: node.attrs }))
  return blocks
}

interface PaginationState {
  layout: PageLayout | null
  breaks: ForcedBreakSpec[]
  decorations: DecorationSet
}

export const paginationKey = new PluginKey<PaginationState>('pulpoPagination')
const LAYOUT_META = 'pulpoPaginationLayout'

/** The live page layout: the plugin writes it, the page canvas, rulers, and fields read it. */
export class PageLayoutStore {
  layout: PageLayout | null = null
  /** Page index of positions that show page numbers (fields, note references, TOC entries). */
  private pageOf: (pos: number) => number = () => 0
  private readonly listeners = new Set<() => void>()
  readonly slotHeights = new Map<string, number>()
  readonly footnoteHeights = new Map<number, number>()
  /** Set by the plugin view: lays the document out again. */
  relayout: () => void = () => undefined
  /** The view's current zoom (CSS `zoom` of the page canvas). */
  zoom = 1

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): PageLayout | null => this.layout

  publish(layout: PageLayout | null, pageOf: (pos: number) => number): void {
    this.layout = layout
    this.pageOf = pageOf
    for (const listener of this.listeners) listener()
  }

  /** The 0-based page holding a document position (0 in pageless mode). */
  pageAt(pos: number): number {
    return this.pageOf(pos)
  }

  /** Reports measured header/footer heights; lays out again when one changed. */
  setSlotHeight(id: string, height: number): void {
    if (Math.abs((this.slotHeights.get(id) ?? 0) - height) < 0.5) return
    this.slotHeights.set(id, height)
    this.relayout()
  }

  setFootnoteHeights(heights: ReadonlyMap<number, number>): void {
    let changed = heights.size !== this.footnoteHeights.size
    for (const [page, height] of heights) if (Math.abs((this.footnoteHeights.get(page) ?? -1) - height) >= 0.5) changed = true
    if (!changed) return
    this.footnoteHeights.clear()
    for (const [page, height] of heights) this.footnoteHeights.set(page, height)
    this.relayout()
  }
}

function pagesWidget(layout: PageLayout): HTMLElement {
  const wrapper = document.createElement('div')
  wrapper.className = 'pulpo-pages'
  wrapper.contentEditable = 'false'
  wrapper.setAttribute('aria-hidden', 'true')
  const pages = layout.pages
  pages.forEach((page, index) => {
    const body = document.createElement('div')
    body.className = 'pulpo-page-body'
    body.style.marginTop = `${page.bodyBottom - page.bodyTop}px`
    wrapper.append(body)
    const next = pages[index + 1]
    if (!next) return
    const gap = document.createElement('div')
    gap.className = 'pulpo-page-gap'
    gap.style.height = `${next.bodyTop - page.bodyBottom}px`
    wrapper.append(gap)
  })
  return wrapper
}

function spacerWidget(spec: ForcedBreakSpec): HTMLElement {
  const spacer = document.createElement('div')
  spacer.className = 'pulpo-page-spacer'
  spacer.contentEditable = 'false'
  spacer.dataset.kind = spec.kind
  if (spec.sectionId) spacer.dataset.section = spec.sectionId
  if (spec.parity) spacer.dataset.parity = spec.parity
  return spacer
}

function layoutKey(layout: PageLayout): string {
  return layout.pages.map((page) => `${Math.round(page.bodyTop)}:${Math.round(page.bodyBottom)}`).join(',')
}

function buildDecorations(doc: ProseMirrorNode, layout: PageLayout | null, breaks: readonly ForcedBreakSpec[]): DecorationSet {
  if (!layout || layout.pageless) return DecorationSet.empty
  const decorations = [Decoration.widget(0, () => pagesWidget(layout), { side: -1, key: `pages:${layoutKey(layout)}`, ignoreSelection: true })]
  breaks.forEach((spec, index) => {
    decorations.push(Decoration.widget(spec.pos, () => spacerWidget(spec), { side: -1, key: `spacer:${index}:${spec.kind}:${spec.sectionId ?? ''}:${spec.parity ?? ''}`, ignoreSelection: true }))
  })
  return DecorationSet.create(doc, decorations)
}

function inputsFor(state: EditorState, model: DocumentModelSnapshot, store: PageLayoutStore, pageSections: string[], pageless: boolean): PaginationInputs {
  return {
    pageless,
    sections: resolveSections(model.sections, bodyBlocks(state.doc)),
    pageSections,
    evenAndOddHeaders: model.settings.evenAndOddHeaders,
    slotHeights: store.slotHeights,
    footnoteHeights: store.footnoteHeights,
  }
}

/** How much the page canvas is zoomed: rendered size over layout size. */
function zoomOf(element: HTMLElement): number {
  const width = element.offsetWidth
  return width ? element.getBoundingClientRect().width / width || 1 : 1
}

/**
 * Measures the flowing document against the rendered pages and returns what the pages should
 * be: how many, and which section each belongs to. Sets the manual break spacers' heights.
 */
function measure(view: EditorView, layout: PageLayout): { pageSections: string[]; overflow: number } {
  const dom = view.dom as HTMLElement
  const scale = zoomOf(dom)
  const top = dom.getBoundingClientRect().top
  const yOf = (rect: DOMRect) => (rect.top - top) / scale
  // Rebuild from the breaks so deleting or moving one cannot leave a stale section.
  const pageSections = layout.pages.map(() => DEFAULT_SECTION_ID as string)
  const assign = (from: number, sectionId: string) => {
    for (let index = from; index < Math.max(pageSections.length, from + 1); index++) pageSections[index] = sectionId
  }
  let lastForced = 0
  for (const spacer of dom.querySelectorAll<HTMLElement>(':scope > .pulpo-page-spacer')) {
    const y = yOf(spacer.getBoundingClientRect())
    const page = pageIndexAt(layout, y)
    const pageTop = bodyTopOf(layout, page)
    let target: number
    if (spacer.dataset.kind === 'before') target = y <= pageTop + 0.5 ? page : page + 1
    else target = y < pageTop - 0.5 ? page : page + 1
    if (spacer.dataset.parity) {
      const odd = (target + 1) % 2 === 1
      if ((spacer.dataset.parity === 'odd') !== odd) target++
    }
    const height = Math.max(0, bodyTopOf(layout, target) - y)
    if (Math.abs((parseFloat(spacer.style.height) || 0) - height) > 0.5) spacer.style.height = `${height}px`
    if (spacer.dataset.kind === 'section') assign(target, spacer.dataset.section || DEFAULT_SECTION_ID)
    lastForced = Math.max(lastForced, target)
  }
  let bottom = 0
  for (let child = dom.lastElementChild as HTMLElement | null; child; child = child.previousElementSibling as HTMLElement | null) {
    if (child.classList.contains('pulpo-pages')) continue
    bottom = (child.getBoundingClientRect().bottom - top) / scale
    break
  }
  const needed = Math.max(lastForced, pageIndexAt(layout, Math.max(0, bottom - 1))) + 1
  pageSections.length = Math.max(1, needed)
  for (let index = 1; index < pageSections.length; index++) pageSections[index] ??= pageSections[index - 1]!
  const last = layout.pages[layout.pages.length - 1]!
  return { pageSections, overflow: bottom - last.bodyBottom }
}

/** The page index of document positions, from where they render. */
function pageLookup(view: EditorView, layout: PageLayout): (pos: number) => number {
  const dom = view.dom as HTMLElement
  const cache = new Map<number, number>()
  return (pos) => {
    const cached = cache.get(pos)
    if (cached !== undefined) return cached
    let page = 0
    try {
      const scale = zoomOf(dom)
      const y = (view.coordsAtPos(Math.min(pos, view.state.doc.content.size)).top - dom.getBoundingClientRect().top) / scale
      page = Math.min(layout.pages.length - 1, Math.max(0, pageIndexAt(layout, y)))
    } catch {
      page = 0
    }
    cache.set(pos, page)
    return page
  }
}

/**
 * The print layout plugin. `pageless()` turns pages off (Google Docs' Pageless format, or a view
 * too narrow for pages); the store publishes the layout for the page canvas.
 */
export const DocumentPagination = Extension.create<{
  getModel: () => DocumentModelSnapshot
  store: PageLayoutStore
  pageless: () => boolean
}>({
  name: 'documentPagination',
  addOptions() {
    return { getModel: () => { throw new Error('getModel is required') }, store: new PageLayoutStore(), pageless: () => false }
  },
  addProseMirrorPlugins() {
    const { getModel, store, pageless } = this.options
    const initialLayout = (state: EditorState, pageSections: string[]) => computePageLayout(inputsFor(state, getModel(), store, pageSections, pageless()))
    return [new Plugin<PaginationState>({
      key: paginationKey,
      state: {
        init: (_, state) => {
          const layout = initialLayout(state, [DEFAULT_SECTION_ID])
          const breaks = forcedBreaks(state.doc, getModel().sections)
          return { layout, breaks, decorations: buildDecorations(state.doc, layout, breaks) }
        },
        apply: (tr, value, _old, state) => {
          const next = tr.getMeta(LAYOUT_META) as PageLayout | undefined
          const modelChanged = Boolean(tr.getMeta(MODEL_CHANGED_META))
          if (!next && !tr.docChanged && !modelChanged) return value
          const layout = next ?? value.layout
          const breaks = tr.docChanged || modelChanged ? forcedBreaks(tr.doc, getModel().sections) : value.breaks
          if (!next && breaks.length === value.breaks.length && breaks.every((spec, index) => spec.kind === value.breaks[index]!.kind && spec.sectionId === value.breaks[index]!.sectionId && spec.parity === value.breaks[index]!.parity)) {
            // Same breaks: keep the spacers' DOM (and their measured heights) by mapping them,
            // unless the mapping lost or moved one (a replace over its position).
            const decorations = value.decorations.map(tr.mapping, tr.doc)
            const spacers = decorations.find(undefined, undefined, (spec) => typeof spec.key === 'string' && spec.key.startsWith('spacer:')).map((decoration) => decoration.from).sort((a, b) => a - b)
            if (spacers.length === breaks.length && spacers.every((pos, index) => pos === breaks[index]!.pos)) return { layout, breaks, decorations }
          }
          return { layout, breaks, decorations: buildDecorations(state.doc, layout, breaks) }
        },
      },
      props: {
        decorations: (state) => paginationKey.getState(state)?.decorations ?? DecorationSet.empty,
      },
      view: (view) => {
        let frame = 0
        let passes = 0
        let lastOverflow = Infinity
        let destroyed = false
        const run = () => {
          frame = 0
          if (destroyed) return
          const state = paginationKey.getState(view.state)
          const model = getModel()
          const isPageless = pageless()
          if (!state?.layout) return
          if (isPageless) {
            const layout = initialLayout(view.state, [DEFAULT_SECTION_ID])
            const pagelessLayout = { ...layout, pageless: true }
            if (!state.layout.pageless) view.dispatch(view.state.tr.setMeta(LAYOUT_META, pagelessLayout).setMeta('addToHistory', false))
            store.publish(pagelessLayout, () => 0)
            return
          }
          let layout = state.layout
          if (!store.layout || layout.pageless) {
            // Publish before the first measurement too. A table taller than the page is
            // indivisible in pageless CSS and would keep moving to the end of the floats.
            // Show one page now so the canvas switches to print styles, then
            // measure in the next frame against those styles.
            if (layout.pageless) {
              layout = initialLayout(view.state, [DEFAULT_SECTION_ID])
              view.dispatch(view.state.tr.setMeta(LAYOUT_META, layout).setMeta('addToHistory', false))
            }
            store.publish(layout, () => 0)
            passes = 0
            lastOverflow = Infinity
            schedule()
            return
          }
          const { pageSections, overflow } = measure(view, layout)
          // A block taller than a page (a huge table row or image) never fits between two
          // breaks; adding pages would push it down forever, so stop growing once that's clear.
          if (pageSections.length > layout.pages.length) {
            if (overflow >= lastOverflow - 1) pageSections.length = layout.pages.length
            lastOverflow = overflow
          } else lastOverflow = Infinity
          const desired = computePageLayout(inputsFor(view.state, model, store, pageSections, false))
          // Horizontal changes (including a ruler drag) may leave both body heights unchanged.
          const changed = desired.pages.length !== layout.pages.length || desired.pages.some((page, index) => {
            const previous = layout.pages[index]!
            return (Object.keys(page) as (keyof LaidOutPage)[]).some((key) => page[key] !== previous[key])
          })
          if (changed && passes < 12) {
            passes++
            view.dispatch(view.state.tr.setMeta(LAYOUT_META, desired).setMeta('addToHistory', false))
            schedule()
            return
          }
          passes = 0
          store.publish(layout, pageLookup(view, layout))
        }
        const schedule = () => {
          if (!frame && !destroyed) frame = requestAnimationFrame(run)
        }
        store.relayout = () => {
          passes = 0
          lastOverflow = Infinity
          schedule()
        }
        // Resizing is also a consequence of adding floats. Never reset the loop guard here.
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
        resize?.observe(view.dom)
        void document.fonts?.ready.then(() => store.relayout())
        schedule()
        return {
          update: (_view, previous) => {
            if (!view.state.doc.eq(previous.doc) || paginationKey.getState(view.state) !== paginationKey.getState(previous)) {
              if (!view.state.doc.eq(previous.doc)) lastOverflow = Infinity
              schedule()
            }
          },
          destroy: () => {
            destroyed = true
            if (frame) cancelAnimationFrame(frame)
            resize?.disconnect()
            store.relayout = () => undefined
          },
        }
      },
    })]
  },
})
