import type { Editor, NodeViewRendererProps } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection } from '@tiptap/pm/state'
import type { NodeView } from '@tiptap/pm/view'
import { paragraphOutlineLevel, type StyleSheet } from '@pulpo/office/document'
import type { DocumentAssets } from '../assets'
import type { PageLayoutStore } from './pagination'

/** Text the node views show (translated by the caller, which may run before `ui` is ready). */
export interface NodeViewLabels {
  pageBreak: string
  sectionBreak: (start: string) => string
  tableOfContents: string
  tableOfContentsEmpty: string
  equation: string
  emptyEquation: string
  preserved: (label: string | null) => string
  uploading: (percent: number) => string
  uploadFailed: string
  imageMissing: string
  resizeImage: string
}

export interface NodeViewContext {
  assets: DocumentAssets
  layout: PageLayoutStore
  labels: NodeViewLabels
  /** Opens the equation editor for the node at `pos`. */
  editEquation: (pos: number) => void
  /** Section start kinds by section id (for break labels). */
  sectionStart: (sectionId: string | null) => string
  /** In a header or footer: the page it is shown on (fields show its number). */
  page?: { number: number; total: number } | (() => { number: number; total: number } | undefined)
  /** Optional listener registration for dynamic `page` updates (avoids recreating StoryEditor). */
  subscribePage?: (listener: () => void) => () => void
}

type GetPos = () => number | undefined

/** KaTeX and its stylesheet, loaded the first time an equation is shown. */
let katexLoad: Promise<typeof import('katex').default> | null = null
export function loadKatex(): Promise<typeof import('katex').default> {
  katexLoad ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([module]) => module.default)
    .catch((error: unknown) => { katexLoad = null; throw error })
  return katexLoad
}

export function renderLatex(element: HTMLElement, latex: string, displayMode: boolean, empty: string): void {
  if (!latex.trim()) {
    element.textContent = empty
    element.classList.add('is-empty')
    return
  }
  element.classList.remove('is-empty')
  element.textContent = latex
  void loadKatex().then((katex) => {
    katex.render(latex, element, { displayMode, throwOnError: false, output: 'htmlAndMathml', strict: 'ignore', trust: false })
  }).catch(() => undefined)
}

/** Sizes an image box from its attributes (CSS pixels), keeping it inside the text column. */
function applyImageSize(element: HTMLElement, node: ProseMirrorNode): void {
  const width = node.attrs.width as number | null
  const height = node.attrs.height as number | null
  element.style.width = width ? `${width}px` : ''
  element.style.aspectRatio = width && height ? `${width} / ${height}` : ''
}

/** Floating side of a wrapped image, from its anchor. */
function floatSide(node: ProseMirrorNode): 'left' | 'right' {
  const anchor = node.attrs.anchor as { horizontal?: { align?: string } } | null
  return anchor?.horizontal?.align === 'right' ? 'right' : 'left'
}

/** An image from the document's assets, with a resize handle and upload progress. */
export class ImageView implements NodeView {
  dom: HTMLElement
  private readonly image: HTMLImageElement
  private readonly status: HTMLElement
  private readonly handle: HTMLElement
  private node: ProseMirrorNode
  private loaded: string | null = null
  private retries = 0
  private retryTimer = 0
  private cleanupResize: (() => void) | null = null
  private readonly unsubscribe: () => void

  private readonly editor: Editor
  private readonly getPos: GetPos
  private readonly context: NodeViewContext

  constructor(node: ProseMirrorNode, editor: Editor, getPos: GetPos, context: NodeViewContext) {
    this.editor = editor
    this.getPos = getPos
    this.context = context
    this.node = node
    this.dom = document.createElement('span')
    this.dom.className = 'pulpo-image'
    this.image = document.createElement('img')
    this.image.draggable = false
    this.image.onerror = () => {
      this.dom.classList.add('is-missing')
      this.renderProgress()
    }
    this.status = document.createElement('span')
    this.status.className = 'pulpo-image-status'
    this.status.setAttribute('role', 'status')
    this.handle = document.createElement('span')
    this.handle.className = 'pulpo-image-handle'
    this.handle.setAttribute('aria-label', context.labels.resizeImage)
    this.handle.addEventListener('pointerdown', this.startResize)
    this.dom.append(this.image, this.status, this.handle)
    this.unsubscribe = context.assets.subscribe(() => this.renderProgress())
    this.render()
  }

  private render(): void {
    const { node } = this
    this.image.alt = (node.attrs.alt as string | null) ?? ''
    if (node.attrs.title) this.image.title = node.attrs.title as string
    else this.image.removeAttribute('title')
    this.dom.dataset.wrap = (node.attrs.wrap as string | null) ?? 'inline'
    this.dom.dataset.float = floatSide(node)
    const rotation = node.attrs.rotation as number | null
    this.image.style.transform = rotation ? `rotate(${rotation}deg)` : ''
    const crop = node.attrs.crop as { top?: number; right?: number; bottom?: number; left?: number } | null
    this.image.style.clipPath = crop ? `inset(${(crop.top ?? 0) * 100}% ${(crop.right ?? 0) * 100}% ${(crop.bottom ?? 0) * 100}% ${(crop.left ?? 0) * 100}%)` : ''
    applyImageSize(this.dom, node)
    const asset = node.attrs.asset as string | null
    if (asset !== this.loaded) {
      this.loaded = asset
      this.retries = 0
      this.load()
    }
    this.renderProgress()
  }

  private load(): void {
    const asset = this.loaded
    window.clearTimeout(this.retryTimer)
    if (!asset) {
      this.image.removeAttribute('src')
      this.dom.classList.add('is-missing')
      return
    }
    this.context.assets.url(asset).then((url) => {
      if (this.loaded !== asset) return
      this.dom.classList.remove('is-missing')
      this.renderProgress()
      this.image.src = url
    }).catch(() => {
      if (this.loaded !== asset) return
      this.dom.classList.add('is-missing')
      this.renderProgress()
      // Another collaborator's image may still be uploading: try again a few times.
      if (this.retries++ < 6) this.retryTimer = window.setTimeout(() => this.load(), 1000 * 2 ** Math.min(this.retries, 4))
    })
  }

  private renderProgress(): void {
    const asset = this.node.attrs.asset as string | null
    const progress = asset ? this.context.assets.progress(asset) : null
    this.dom.classList.toggle('is-uploading', Boolean(progress && !progress.error))
    this.dom.classList.toggle('is-failed', Boolean(progress?.error))
    this.status.textContent = progress ? progress.error ? this.context.labels.uploadFailed : this.context.labels.uploading(Math.round(progress.fraction * 100)) : this.dom.classList.contains('is-missing') ? this.context.labels.imageMissing : ''
    this.status.style.setProperty('--progress', progress ? `${Math.round(progress.fraction * 100)}%` : '0%')
  }

  private readonly startResize = (event: PointerEvent) => {
    if (this.editor.isDestroyed || !this.editor.isEditable) return
    event.preventDefault()
    event.stopPropagation()
    this.cleanupResize?.()
    const start = event.clientX
    const rect = this.dom.getBoundingClientRect()
    const scale = this.dom.offsetWidth ? rect.width / this.dom.offsetWidth : 1
    const startWidth = this.dom.offsetWidth
    const ratio = (this.node.attrs.height as number | null) && (this.node.attrs.width as number | null)
      ? (this.node.attrs.height as number) / (this.node.attrs.width as number)
      : this.dom.offsetHeight / Math.max(1, startWidth)
    const column = (this.dom.closest('.ProseMirror') as HTMLElement | null)?.clientWidth ?? 2000
    let width = startWidth
    const move = (moveEvent: PointerEvent) => {
      width = Math.max(16, Math.min(column, startWidth + (moveEvent.clientX - start) / scale))
      this.dom.style.width = `${width}px`
      this.dom.style.aspectRatio = `${width} / ${width * ratio}`
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      if (this.cleanupResize === cleanup) this.cleanupResize = null
    }
    const cancel = () => {
      cleanup()
      applyImageSize(this.dom, this.node)
    }
    const up = () => {
      cleanup()
      if (this.editor.isDestroyed || !this.editor.isEditable) return
      const pos = this.getPos()
      if (pos === undefined || Math.abs(width - startWidth) < 1) return
      const tr = this.editor.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, width: Math.round(width), height: Math.round(width * ratio) })
      tr.setSelection(NodeSelection.create(tr.doc, pos))
      this.editor.view.dispatch(tr)
    }
    this.cleanupResize = cleanup
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  selectNode(): void { this.dom.classList.add('is-selected') }
  deselectNode(): void { this.dom.classList.remove('is-selected') }
  stopEvent(event: Event): boolean { return event.target === this.handle }
  ignoreMutation(): boolean { return true }

  destroy(): void {
    this.cleanupResize?.()
    this.handle.removeEventListener('pointerdown', this.startResize)
    window.clearTimeout(this.retryTimer)
    this.loaded = null
    this.unsubscribe()
  }
}

/** Inline or display TeX rendered with KaTeX; a click opens the equation editor. */
export class MathView implements NodeView {
  dom: HTMLElement
  private node: ProseMirrorNode

  private readonly getPos: GetPos
  private readonly context: NodeViewContext
  private readonly display: boolean

  constructor(node: ProseMirrorNode, getPos: GetPos, context: NodeViewContext, display: boolean) {
    this.getPos = getPos
    this.context = context
    this.display = display
    this.node = node
    this.dom = document.createElement(display ? 'div' : 'span')
    this.dom.className = display ? 'pulpo-math pulpo-math-block' : 'pulpo-math'
    this.dom.setAttribute('role', 'math')
    this.dom.addEventListener('dblclick', this.edit)
    this.render()
  }

  private readonly edit = () => {
    const pos = this.getPos()
    if (pos !== undefined) this.context.editEquation(pos)
  }

  private render(): void {
    const latex = (this.node.attrs.latex as string) ?? ''
    this.dom.setAttribute('aria-label', latex || this.context.labels.emptyEquation)
    renderLatex(this.dom, latex, this.display, this.context.labels.emptyEquation)
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    const changed = node.attrs.latex !== this.node.attrs.latex
    this.node = node
    if (changed) this.render()
    return true
  }

  selectNode(): void { this.dom.classList.add('is-selected') }
  deselectNode(): void { this.dom.classList.remove('is-selected') }
  ignoreMutation(): boolean { return true }
  destroy(): void { this.dom.removeEventListener('dblclick', this.edit) }
}

/** A page number, page count, or other field, computed from the page layout where it can be. */
export class FieldView implements NodeView {
  dom: HTMLElement
  private node: ProseMirrorNode
  private readonly unsubscribe: () => void

  private readonly getPos: GetPos
  private readonly context: NodeViewContext

  constructor(node: ProseMirrorNode, getPos: GetPos, context: NodeViewContext) {
    this.getPos = getPos
    this.context = context
    this.node = node
    this.dom = document.createElement('span')
    this.dom.className = 'pulpo-field'
    const unsubscribeLayout = context.layout.subscribe(() => this.render())
    const unsubscribePage = context.subscribePage?.(() => this.render())
    this.unsubscribe = () => {
      unsubscribeLayout()
      unsubscribePage?.()
    }
    this.render()
  }

  private render(): void {
    this.dom.dataset.field = (this.node.attrs.kind as string | null) ?? 'other'
    const page = typeof this.context.page === 'function' ? this.context.page() : this.context.page
    this.dom.textContent = page ? fieldText(this.node, this.context.layout, undefined, page) : fieldText(this.node, this.context.layout, this.getPos())
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  ignoreMutation(): boolean { return true }
  destroy(): void { this.unsubscribe() }
}

/** What a field shows in the body (headers and footers compute their own per page). */
export function fieldText(node: ProseMirrorNode, layout: PageLayoutStore | null, pos: number | undefined, page?: { number: number; total: number }): string {
  const pages = layout?.layout?.pages
  switch (node.attrs.kind) {
    case 'page': {
      if (page) return String(page.number)
      if (!layout || !pages?.length || pos === undefined || layout.layout?.pageless) return (node.attrs.cached as string | null) || '1'
      return String(pages[layout.pageAt(pos)]?.number ?? 1)
    }
    case 'pages':
      if (page) return String(page.total)
      return pages?.length && !layout?.layout?.pageless ? String(pages.length) : (node.attrs.cached as string | null) || '1'
    default: return (node.attrs.cached as string | null) || '#'
  }
}

/** A page break or section break: a labelled rule (pages make the break itself visible). */
export class BreakView implements NodeView {
  dom: HTMLElement
  private node: ProseMirrorNode

  private readonly context: NodeViewContext

  constructor(node: ProseMirrorNode, context: NodeViewContext) {
    this.context = context
    this.node = node
    this.dom = document.createElement('div')
    this.dom.contentEditable = 'false'
    this.render()
  }

  private render(): void {
    const section = this.node.type.name === 'sectionBreak'
    this.dom.className = section ? 'pulpo-section-break' : 'pulpo-page-break'
    const label = section ? this.context.labels.sectionBreak(this.context.sectionStart(this.node.attrs.sectionId as string | null)) : this.context.labels.pageBreak
    this.dom.dataset.label = label
    this.dom.setAttribute('aria-label', label)
    this.dom.setAttribute('role', 'separator')
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  selectNode(): void { this.dom.classList.add('is-selected') }
  deselectNode(): void { this.dom.classList.remove('is-selected') }
  ignoreMutation(): boolean { return true }
}

/** Imported content Pulpo can't edit: its preview image, or a labelled box. */
export class PreservedView implements NodeView {
  dom: HTMLElement
  private node: ProseMirrorNode

  private readonly context: NodeViewContext

  constructor(node: ProseMirrorNode, context: NodeViewContext, block: boolean) {
    this.context = context
    this.node = node
    this.dom = document.createElement(block ? 'div' : 'span')
    this.dom.className = 'pulpo-preserved'
    this.dom.contentEditable = 'false'
    this.render()
  }

  private render(): void {
    const { node } = this
    const label = this.context.labels.preserved((node.attrs.label as string | null) ?? null)
    this.dom.setAttribute('aria-label', label)
    this.dom.title = label
    this.dom.replaceChildren()
    const width = node.attrs.width as number | null
    const height = node.attrs.height as number | null
    this.dom.style.width = width ? `${width}px` : ''
    this.dom.style.minHeight = height ? `${height}px` : ''
    const preview = node.attrs.preview as string | null
    if (preview) {
      const image = document.createElement('img')
      image.alt = label
      this.dom.append(image)
      const fallback = () => image.replaceWith(label)
      image.onerror = fallback
      void this.context.assets.url(preview).then((url) => {
        // The view may already have been replaced or destroyed while the asset loaded.
        if (image.parentNode === this.dom) image.src = url
      }).catch(fallback)
    } else this.dom.textContent = label
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  selectNode(): void { this.dom.classList.add('is-selected') }
  deselectNode(): void { this.dom.classList.remove('is-selected') }
  ignoreMutation(): boolean { return true }
  destroy(): void { this.dom.replaceChildren() }
}

export interface OutlineEntry {
  pos: number
  level: number
  text: string
  blockId: string | null
}

/** The document's headings: paragraphs with an outline level (from their style or their own). */
export function documentOutline(doc: ProseMirrorNode, sheet: StyleSheet): OutlineEntry[] {
  const entries: OutlineEntry[] = []
  const cache = new Map<string, number | null>()
  doc.descendants((node, pos) => {
    if (node.type.name === 'table') return false
    if (node.type.name !== 'paragraph') return node.isBlock
    const key = `${String(node.attrs.styleId)}|${String(node.attrs.outlineLevel)}`
    let outline = cache.get(key)
    if (outline === undefined) {
      outline = paragraphOutlineLevel(sheet, node.attrs)
      cache.set(key, outline)
    }
    // Word's levels are 0 to 8; 9 is body text.
    if (outline === null || outline > 8) return false
    const text = node.textContent.trim()
    if (text) entries.push({ pos, level: outline + 1, text, blockId: (node.attrs.blockId as string | null) ?? null })
    return false
  })
  return entries
}

/** The table of contents, computed from the headings, with page numbers from the layout. */
export class TableOfContentsView implements NodeView {
  dom: HTMLElement
  private node: ProseMirrorNode
  private readonly unsubscribe: () => void
  private frame = 0

  private readonly editor: Editor
  private readonly context: NodeViewContext
  private readonly outline: () => OutlineEntry[]

  constructor(node: ProseMirrorNode, editor: Editor, context: NodeViewContext, outline: () => OutlineEntry[], subscribe: (listener: () => void) => () => void) {
    this.editor = editor
    this.context = context
    this.outline = outline
    this.node = node
    this.dom = document.createElement('nav')
    this.dom.className = 'pulpo-toc'
    this.dom.contentEditable = 'false'
    this.dom.setAttribute('aria-label', context.labels.tableOfContents)
    const schedule = () => {
      if (!this.frame) this.frame = requestAnimationFrame(() => { this.frame = 0; this.render() })
    }
    const unsubscribeOutline = subscribe(schedule)
    const unsubscribeLayout = context.layout.subscribe(schedule)
    this.unsubscribe = () => { unsubscribeOutline(); unsubscribeLayout() }
    this.render()
  }

  private render(): void {
    const min = (this.node.attrs.minLevel as number | null) ?? 1
    const max = (this.node.attrs.maxLevel as number | null) ?? 3
    const showPages = this.node.attrs.pageNumbers !== false
    const entries = this.outline().filter((entry) => entry.level >= min && entry.level <= max)
    const list = document.createElement('ol')
    list.className = 'pulpo-toc-list'
    if (!entries.length) {
      const empty = document.createElement('p')
      empty.className = 'pulpo-toc-empty'
      empty.textContent = this.context.labels.tableOfContentsEmpty
      this.dom.replaceChildren(empty)
      return
    }
    const layout = this.context.layout.layout
    for (const entry of entries) {
      const item = document.createElement('li')
      item.className = 'pulpo-toc-entry'
      item.dataset.level = String(entry.level)
      const link = document.createElement('a')
      link.href = '#'
      link.textContent = entry.text
      link.addEventListener('click', (event) => {
        event.preventDefault()
        this.editor.chain().focus().setTextSelection(entry.pos + 1).scrollIntoView().run()
      })
      item.append(link)
      if (showPages && layout && !layout.pageless) {
        const page = document.createElement('span')
        page.className = 'pulpo-toc-page'
        page.textContent = String(layout.pages[this.context.layout.pageAt(entry.pos + 1)]?.number ?? '')
        item.append(page)
      }
      list.append(item)
    }
    this.dom.replaceChildren(list)
  }

  update(node: ProseMirrorNode): boolean {
    if (node.type !== this.node.type) return false
    this.node = node
    this.render()
    return true
  }

  selectNode(): void { this.dom.classList.add('is-selected') }
  deselectNode(): void { this.dom.classList.remove('is-selected') }
  stopEvent(event: Event): boolean { return event.type === 'click' && (event.target as HTMLElement).tagName === 'A' }
  ignoreMutation(): boolean { return true }
  destroy(): void {
    if (this.frame) cancelAnimationFrame(this.frame)
    this.unsubscribe()
  }
}

export type NodeViewFactory = (props: NodeViewRendererProps) => NodeView
