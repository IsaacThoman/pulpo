import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Loader2,
  LockKeyhole,
  PanelLeft,
  RotateCw,
  Search,
  TriangleAlert,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { filesErrorMessage } from '@/features/files/file-display'
import { hasPrimaryModifier, shortcutLabel } from '@/features/files/browser/shortcuts'
import { Toolbar, ToolbarButton, ToolbarSeparator } from '@/features/office/chrome/Toolbar'
import { ZoomSelect } from '@/features/office/chrome/ZoomSelect'
import { findInPage, highlightMatches, pageText, type PdfMatch, type PdfPageText, type PdfTextItem } from './pdf/find'
import { loadPdfJs, pdfDocumentOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PdfJs, type RenderTask } from './pdf/pdfjs'
import './pdf-viewer.css'

/** Canvas pixels per page at most (16 megapixels): past it a page renders at a lower resolution, not out of memory. */
const MAX_CANVAS_PIXELS = 2 ** 24
const MIN_SCALE = 0.1
const MAX_SCALE = 8
/**
 * "Automatic" zoom fits a portrait page's width, up to this, and a landscape page (a slide) whole,
 * as pdf.js's own viewer does.
 */
const AUTO_MAX_SCALE = 1.25
const ZOOM_LEVELS = [10, 15, 20, 25, 50, 75, 100, 125, 150, 200, 300, 400, 600, 800]
/** Space around and between pages, in CSS pixels. */
const PAGE_GAP = 12
const THUMBNAIL_WIDTH = 112

type Zoom = number | 'auto' | 'page-width' | 'page-fit'
interface PageSize { width: number; height: number }

type LoadState =
  | { status: 'loading' }
  | { status: 'password'; incorrect: boolean }
  | { status: 'error'; message: string; retryable: boolean }
  | { status: 'ready'; pdfjs: PdfJs; doc: PDFDocumentProxy; first: PageSize }

/** Text items, not marked-content markers: the ones the text layer draws a span for, in order. */
const isTextItem = <T extends object>(item: T): item is T & PdfTextItem => 'str' in item

function loadErrorMessage(error: unknown): string {
  const name = error instanceof Error ? error.name : ''
  if (name === 'InvalidPDFException') return ui("This PDF is damaged or isn't a PDF, so it can't be shown.")
  if (name === 'PasswordException') return ui("This PDF is password-protected.")
  return filesErrorMessage(error)
}

/** Fits `width` × `height` pixels into the canvas limit, at the screen's pixel density where possible. */
function outputRatio(width: number, height: number): number {
  const density = window.devicePixelRatio || 1
  return Math.min(density, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, width * height)))
}

function stepZoom(scale: number, direction: 1 | -1): number {
  const percent = Math.round(scale * 100)
  const next = direction > 0 ? ZOOM_LEVELS.find((level) => level > percent) : [...ZOOM_LEVELS].reverse().find((level) => level < percent)
  return next ?? (direction > 0 ? ZOOM_LEVELS.at(-1)! : ZOOM_LEVELS[0]!)
}

/** One page: its canvas and text layer while near the view, an empty page of the right size otherwise. */
const PdfPage = memo(function PdfPage({ pdfjs, doc, index, scale, rotation, size, visible, matches, active, reveal, onSize, register }: {
  pdfjs: PdfJs
  doc: PDFDocumentProxy
  index: number
  scale: number
  rotation: number
  /** At 100 %, unrotated, in CSS pixels. */
  size: PageSize
  visible: boolean
  matches: readonly PdfMatch[]
  /** Index into `matches` of the active match, or -1. */
  active: number
  /** Changes when the active match should be scrolled to. */
  reveal: number
  onSize: (index: number, size: PageSize) => void
  register: (index: number, element: HTMLDivElement | null) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const text = useRef<{ divs: HTMLElement[]; strings: string[]; page: PdfPageText } | null>(null)
  const [textVersion, setTextVersion] = useState(0)
  const turned = rotation % 180 !== 0
  const width = Math.floor((turned ? size.height : size.width) * scale)
  const height = Math.floor((turned ? size.width : size.height) * scale)

  useEffect(() => {
    const element = host.current
    if (!element) return
    if (!visible) {
      // Far from the view: free the canvas and text, keep the page's size.
      element.replaceChildren()
      text.current = null
      return
    }
    let cancelled = false
    let renderTask: RenderTask | null = null
    let textLayer: InstanceType<PdfJs['TextLayer']> | null = null
    void (async () => {
      const page = await doc.getPage(index + 1)
      if (cancelled) return
      const base = page.getViewport({ scale: pdfjs.PixelsPerInch.PDF_TO_CSS_UNITS })
      onSize(index, { width: base.width, height: base.height })
      const viewport = page.getViewport({ scale: scale * pdfjs.PixelsPerInch.PDF_TO_CSS_UNITS, rotation: (page.rotate + rotation) % 360 })
      element.style.setProperty('--scale-factor', String(viewport.scale))
      element.style.setProperty('--user-unit', String(viewport.userUnit))
      // A new canvas replaces the old one only once drawn, so zooming never flashes a blank page.
      const canvas = document.createElement('canvas')
      canvas.setAttribute('aria-hidden', 'true')
      const ratio = outputRatio(viewport.width, viewport.height)
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
      renderTask = page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] })
      await renderTask.promise
      if (cancelled) return
      const content = await page.getTextContent()
      if (cancelled) return
      const layer = document.createElement('div')
      layer.className = 'textLayer'
      textLayer = new pdfjs.TextLayer({ textContentSource: content, container: layer, viewport })
      await textLayer.render()
      if (cancelled) return
      // Selections that run past the last line end there instead of jumping to the page's start.
      const end = document.createElement('div')
      end.className = 'endOfContent'
      layer.append(end)
      layer.addEventListener('pointerdown', () => {
        layer.classList.add('selecting')
        document.addEventListener('pointerup', () => layer.classList.remove('selecting'), { once: true })
      })
      element.replaceChildren(canvas, layer)
      text.current = { divs: textLayer.textDivs, strings: textLayer.textContentItemsStr, page: pageText(content.items.filter(isTextItem)) }
      setTextVersion((version) => version + 1)
    })().catch((error: unknown) => {
      // Cancelled renders (zooming on, scrolling away) are expected; anything else leaves the page blank.
      if (!cancelled && !(error instanceof Error && error.name === 'RenderingCancelledException')) console.warn('PDF page failed to render', error)
    })
    return () => {
      cancelled = true
      renderTask?.cancel()
      textLayer?.cancel()
    }
  }, [pdfjs, doc, index, scale, rotation, visible, onSize])

  const revealed = useRef(0)
  useLayoutEffect(() => {
    const current = text.current
    if (!current) return
    const selected = highlightMatches(current.divs, current.strings, current.page, matches, active)
    if (selected && reveal !== revealed.current) {
      revealed.current = reveal
      selected.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [matches, active, reveal, textVersion])

  return (
    <div
      ref={(element) => register(index, element)}
      data-page-index={index}
      role="region"
      aria-label={uit`Page ${index + 1}`}
      className="relative mx-auto shrink-0 bg-white shadow-sm ring-1 ring-black/10 dark:ring-white/10"
      style={{ width, height }}
    >
      <div ref={host} className="pulpo-pdf-page absolute inset-0" />
    </div>
  )
})

/** A small picture of each page, drawn as it scrolls into the sidebar's view. */
const PdfThumbnail = memo(function PdfThumbnail({ pdfjs, doc, index, rotation, size, current, onSelect }: {
  pdfjs: PdfJs
  doc: PDFDocumentProxy
  index: number
  rotation: number
  size: PageSize
  current: boolean
  onSelect: (index: number) => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const host = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  const turned = rotation % 180 !== 0
  const aspect = turned ? size.width / size.height : size.height / size.width

  useEffect(() => {
    const element = button.current
    if (!element) return
    const observer = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { root: element.closest('[data-thumbnails]'), rootMargin: '200px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!visible || !host.current) return
    let cancelled = false
    let task: RenderTask | null = null
    void (async () => {
      const page = await doc.getPage(index + 1)
      if (cancelled) return
      const natural = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 })
      const viewport = page.getViewport({ scale: THUMBNAIL_WIDTH / natural.width, rotation: (page.rotate + rotation) % 360 })
      const canvas = document.createElement('canvas')
      const ratio = outputRatio(viewport.width, viewport.height)
      canvas.width = Math.floor(viewport.width * ratio)
      canvas.height = Math.floor(viewport.height * ratio)
      canvas.className = 'size-full'
      task = page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] })
      await task.promise
      if (!cancelled) host.current?.replaceChildren(canvas)
    })().catch(() => undefined)
    return () => {
      cancelled = true
      task?.cancel()
    }
  }, [pdfjs, doc, index, rotation, visible])

  return (
    <button
      ref={button}
      type="button"
      aria-label={uit`Page ${index + 1}`}
      aria-current={current ? 'page' : undefined}
      onClick={() => onSelect(index)}
      className="group flex w-full cursor-pointer flex-col items-center gap-1 rounded-md p-1.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span
        ref={host}
        className={cn('block w-full overflow-hidden rounded-sm bg-white ring-1 ring-border transition-shadow group-hover:ring-2 group-hover:ring-sky-500/50', current && 'ring-2 ring-sky-500 group-hover:ring-sky-500')}
        style={{ aspectRatio: `1 / ${aspect}` }}
      />
      <span className={cn('text-xs tabular-nums text-muted-foreground', current && 'font-medium text-foreground')}>{index + 1}</span>
    </button>
  )
})

function PdfDocumentView({ pdfjs, doc, first, name }: { pdfjs: PdfJs; doc: PDFDocumentProxy; first: PageSize; name: string }) {
  const count = doc.numPages
  const scroller = useRef<HTMLDivElement>(null)
  const pages = useRef<Array<HTMLDivElement | null>>([])
  const findInput = useRef<HTMLInputElement>(null)
  const [viewport, setViewport] = useState<PageSize>({ width: 0, height: 0 })
  const [sizes, setSizes] = useState<Array<PageSize | undefined>>([])
  const [zoom, setZoom] = useState<Zoom>('auto')
  const [rotation, setRotation] = useState(0)
  const [current, setCurrent] = useState(0)
  const [pageDraft, setPageDraft] = useState<string | null>(null)
  const [visible, setVisible] = useState<ReadonlySet<number>>(() => new Set())
  const [sidebar, setSidebar] = useState(false)
  const [finding, setFinding] = useState(false)
  const [query, setQuery] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  const [matches, setMatches] = useState<PdfMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [active, setActive] = useState(-1)
  const [reveal, setReveal] = useState(0)

  // The view's size decides the fitted zooms.
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = () => setViewport({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const scale = useMemo(() => {
    if (typeof zoom === 'number') return Math.min(MAX_SCALE, Math.max(MIN_SCALE, zoom / 100))
    const turned = rotation % 180 !== 0
    const pageWidth = turned ? first.height : first.width
    const pageHeight = turned ? first.width : first.height
    const width = Math.max(1, viewport.width - 2 * PAGE_GAP) / pageWidth
    const height = Math.max(1, viewport.height - 2 * PAGE_GAP) / pageHeight
    const landscape = pageWidth > pageHeight
    const fitted = zoom === 'page-fit' || (zoom === 'auto' && landscape) ? Math.min(width, height) : zoom === 'auto' ? Math.min(width, AUTO_MAX_SCALE) : width
    return Math.min(MAX_SCALE, Math.max(MIN_SCALE, fitted))
  }, [zoom, rotation, first, viewport])

  const register = useCallback((index: number, element: HTMLDivElement | null) => { pages.current[index] = element }, [])
  const onSize = useCallback((index: number, size: PageSize) => {
    setSizes((known) => {
      const previous = known[index] ?? first
      if (Math.abs(previous.width - size.width) < 0.5 && Math.abs(previous.height - size.height) < 0.5) return known
      const next = [...known]
      next[index] = size
      return next
    })
  }, [first])

  // Pages within a screen or so of the view render; the rest stay empty.
  useEffect(() => {
    const root = scroller.current
    if (!root) return
    const observer = new IntersectionObserver((entries) => {
      setVisible((shown) => {
        const next = new Set(shown)
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.pageIndex)
          if (entry.isIntersecting) next.add(index)
          else next.delete(index)
        }
        return next
      })
    }, { root, rootMargin: '100% 0px' })
    for (const page of pages.current) if (page) observer.observe(page)
    return () => observer.disconnect()
  }, [count])

  // On short slides, the top third can already be several pages down. Keep the
  // reference line within the first slide and preserve explicit jumps near the end.
  const jump = useRef<number | null>(null)
  const anchor = useRef({ page: 0, fraction: 0 })
  const onScroll = () => {
    const element = scroller.current
    if (!element) return
    if (jump.current === element.scrollTop) return
    jump.current = null
    const line = element.scrollTop + Math.min(element.clientHeight / 3, (pages.current[0]?.offsetHeight ?? 0) / 2)
    let low = 0
    let high = count - 1
    while (low < high) {
      const middle = Math.ceil((low + high) / 2)
      if ((pages.current[middle]?.offsetTop ?? 0) <= line) low = middle
      else high = middle - 1
    }
    if (element.scrollTop > 0 && element.scrollTop + element.clientHeight >= element.scrollHeight - 1) low = count - 1
    setCurrent(low)
    const page = pages.current[low]
    if (page) anchor.current = { page: low, fraction: (element.scrollTop - page.offsetTop) / Math.max(1, page.offsetHeight) }
  }
  useLayoutEffect(() => {
    const element = scroller.current
    const page = pages.current[anchor.current.page]
    if (element && page && jump.current !== null) {
      element.scrollTop = page.offsetTop - PAGE_GAP
      jump.current = element.scrollTop
    } else if (element && page && (anchor.current.page > 0 || anchor.current.fraction > 0)) {
      element.scrollTop = page.offsetTop + anchor.current.fraction * page.offsetHeight
    }
  }, [scale, rotation])

  const goToPage = (index: number) => {
    const target = Math.min(count - 1, Math.max(0, index))
    const page = pages.current[target]
    const element = scroller.current
    if (!page || !element) return
    element.scrollTop = page.offsetTop - PAGE_GAP
    jump.current = element.scrollTop
    anchor.current = { page: target, fraction: 0 }
    setCurrent(target)
  }

  // Ctrl+wheel and trackpad pinches zoom the document, not the app.
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      setZoom(() => Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, scaleRef.current * Math.exp(-event.deltaY * 0.01))) * 100))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  // Find: every page's text, read once, searched as the query changes.
  const texts = useRef<Array<Promise<PdfPageText> | undefined>>([])
  const textOf = useCallback((index: number) => {
    texts.current[index] ??= doc.getPage(index + 1).then((page) => page.getTextContent()).then((content) => pageText(content.items.filter(isTextItem)))
    return texts.current[index]!
  }, [doc])
  const currentRef = useRef(current)
  currentRef.current = current
  useEffect(() => {
    if (!finding) return
    if (!query.trim()) {
      setMatches([])
      setActive(-1)
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        const found: PdfMatch[] = []
        let chosen = -1
        for (let index = 0; index < count; index++) {
          const page = await textOf(index)
          if (cancelled) return
          for (const match of findInPage(page, query, matchCase, index)) {
            if (chosen < 0 && match.page >= currentRef.current) chosen = found.length
            found.push(match)
          }
          // Show what is found so far on long documents.
          if (index % 25 === 24) setMatches([...found])
        }
        setMatches(found)
        setActive(found.length ? Math.max(0, chosen) : -1)
        setReveal((value) => value + 1)
        setSearching(false)
      })().catch(() => { if (!cancelled) setSearching(false) })
    }, 150)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [finding, query, matchCase, count, textOf])

  const step = (direction: 1 | -1) => {
    if (!matches.length) return
    setActive((active + direction + matches.length) % matches.length)
    setReveal((value) => value + 1)
  }
  // A match to show on a page out of view: bring the page into view, and once it is drawn it
  // scrolls to the match itself.
  const revealPage = matches[active]?.page
  useEffect(() => {
    if (revealPage === undefined) return
    const page = pages.current[revealPage]
    const element = scroller.current
    if (page && element && (page.offsetTop > element.scrollTop + element.clientHeight || page.offsetTop + page.offsetHeight < element.scrollTop)) {
      element.scrollTop = page.offsetTop - PAGE_GAP
    }
  }, [revealPage, reveal])
  const byPage = useMemo(() => {
    const grouped = new Map<number, PdfMatch[]>()
    for (const match of matches) grouped.set(match.page, [...grouped.get(match.page) ?? [], match])
    return grouped
  }, [matches])
  const activeMatch = matches[active]

  const openFind = () => {
    setFinding(true)
    window.setTimeout(() => { findInput.current?.focus(); findInput.current?.select() })
  }
  const closeFind = () => {
    // Remove the page marks in the same commit as the search bar.
    setFinding(false)
    setMatches([])
    setActive(-1)
    setSearching(false)
    scroller.current?.focus()
  }
  const zoomBy = (direction: 1 | -1) => setZoom(stepZoom(scale, direction))
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!hasPrimaryModifier(event) || event.altKey) return
    const key = event.key.toLowerCase()
    if (key === 'f') { event.preventDefault(); openFind() }
    else if (key === '=' || key === '+') { event.preventDefault(); zoomBy(1) }
    else if (key === '-') { event.preventDefault(); zoomBy(-1) }
    else if (key === '0') { event.preventDefault(); setZoom('auto') }
  }
  const submitPage = (event: FormEvent) => {
    event.preventDefault()
    const target = Number.parseInt(pageDraft ?? '', 10)
    if (Number.isFinite(target)) goToPage(target - 1)
    setPageDraft(null)
  }

  return (
    <div className="@container/pdf flex h-full min-h-0 flex-col" onKeyDown={onKeyDown}>
      <div className="flex shrink-0 items-center gap-1 border-b bg-background/95 px-2 py-1 backdrop-blur">
        <Toolbar label={ui("PDF")} className="flex-1 @max-[23rem]/pdf:gap-0 @max-[23rem]/pdf:[&>[role=separator]]:hidden">
          <ToolbarButton label={sidebar ? ui("Hide pages") : ui("Show pages")} active={sidebar} onClick={() => setSidebar(!sidebar)} className="@max-[36rem]/pdf:hidden"><PanelLeft /></ToolbarButton>
          <ToolbarSeparator />
          <form onSubmit={submitPage} className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
            <input
              value={pageDraft ?? String(current + 1)}
              onChange={(event) => setPageDraft(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              onBlur={() => setPageDraft(null)}
              inputMode="numeric"
              aria-label={ui("Page number")}
              className="h-7 w-10 rounded-md border bg-transparent text-center tabular-nums text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="whitespace-nowrap tabular-nums">{uit`of ${count}`}</span>
          </form>
          <ToolbarSeparator />
          <ToolbarButton label={ui("Zoom out")} shortcut={{ label: shortcutLabel('-', { mod: true }) }} disabled={scale <= MIN_SCALE} onClick={() => zoomBy(-1)}><ZoomOut /></ToolbarButton>
          <ZoomSelect
            className="@max-[23rem]/pdf:px-1"
            value={zoom}
            percent={scale * 100}
            onChange={(next) => setZoom(next as Zoom)}
            levels={ZOOM_LEVELS}
            fits={[{ value: 'auto', label: ui("Automatic") }, { value: 'page-width', label: ui("Fit width") }, { value: 'page-fit', label: ui("Fit page") }]}
          />
          <ToolbarButton label={ui("Zoom in")} shortcut={{ label: shortcutLabel('+', { mod: true }) }} disabled={scale >= MAX_SCALE} onClick={() => zoomBy(1)}><ZoomIn /></ToolbarButton>
          <ToolbarSeparator />
          <ToolbarButton label={ui("Rotate")} onClick={() => setRotation((value) => (value + 90) % 360)}><RotateCw /></ToolbarButton>
        </Toolbar>
        <ToolbarButton label={ui("Find in document")} shortcut={{ label: shortcutLabel('F', { mod: true }) }} active={finding} onClick={() => finding ? closeFind() : openFind()}><Search /></ToolbarButton>
      </div>
      {finding && (
        <div role="search" data-pdf-find className="flex shrink-0 items-center gap-1 border-b bg-background px-2 py-1">
          <Input
            ref={findInput}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); step(event.shiftKey ? -1 : 1) }
              if (event.key === 'Escape') { event.preventDefault(); closeFind() }
            }}
            placeholder={ui("Find in document")}
            aria-label={ui("Find in document")}
            className="h-8 min-w-0 flex-1 sm:max-w-72"
          />
          <span className="shrink-0 px-1 text-xs whitespace-nowrap tabular-nums text-muted-foreground" aria-live="polite">
            {searching ? <Loader2 className="size-3.5 animate-spin" /> : query.trim() ? (matches.length ? uit`${active + 1} of ${matches.length}` : ui("No results")) : null}
          </span>
          <ToolbarButton label={ui("Previous result")} disabled={!matches.length} onClick={() => step(-1)}><ChevronUp /></ToolbarButton>
          <ToolbarButton label={ui("Next result")} disabled={!matches.length} onClick={() => step(1)}><ChevronDown /></ToolbarButton>
          <ToolbarButton label={ui("Match case")} active={matchCase} onClick={() => setMatchCase(!matchCase)}><CaseSensitive /></ToolbarButton>
          <ToolbarButton label={ui("Close find")} onClick={closeFind}><X /></ToolbarButton>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {sidebar && (
          <nav aria-label={ui("Pages")} data-thumbnails className="w-36 shrink-0 overflow-y-auto border-r bg-muted/20 p-2 @max-[36rem]/pdf:hidden">
            {Array.from({ length: count }, (_, index) => (
              <PdfThumbnail key={index} pdfjs={pdfjs} doc={doc} index={index} rotation={rotation} size={sizes[index] ?? first} current={index === current} onSelect={goToPage} />
            ))}
          </nav>
        )}
        <div
          ref={scroller}
          tabIndex={0}
          role="document"
          aria-label={name}
          onScroll={onScroll}
          className="relative min-w-0 flex-1 overflow-auto bg-muted/25 outline-none"
        >
          <div className="flex w-max min-w-full flex-col items-center" style={{ gap: PAGE_GAP, padding: PAGE_GAP }}>
            {Array.from({ length: count }, (_, index) => (
              <PdfPage
                key={index}
                pdfjs={pdfjs}
                doc={doc}
                index={index}
                scale={scale}
                rotation={rotation}
                size={sizes[index] ?? first}
                visible={visible.has(index)}
                matches={byPage.get(index) ?? EMPTY_MATCHES}
                active={activeMatch?.page === index ? (byPage.get(index) ?? []).indexOf(activeMatch) : -1}
                reveal={activeMatch?.page === index ? reveal : 0}
                onSize={onSize}
                register={register}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

const EMPTY_MATCHES: readonly PdfMatch[] = []

/**
 * A PDF, drawn with pdf.js: pages render as they near the view, sharp on high-density screens and
 * white in dark mode; text can be selected and copied and found (⌘F / Ctrl+F); zoom, fit, rotate,
 * go to a page, and page thumbnails. It works the same in the browser, the desktop app (no
 * WebAssembly, no eval), and a 320-pixel side panel. `load` fetches the file's bytes.
 */
export function PdfViewer({ load, name }: { load: (signal: AbortSignal) => Promise<Blob>; name: string }) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [password, setPassword] = useState('')
  const answer = useRef<((password: string) => void) | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let task: PDFDocumentLoadingTask | null = null
    setState({ status: 'loading' })
    void (async () => {
      const [pdfjs, blob] = await Promise.all([loadPdfJs(), load(controller.signal)])
      if (controller.signal.aborted) return
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (controller.signal.aborted) return
      task = pdfjs.getDocument(pdfDocumentOptions(pdfjs, bytes))
      task.onPassword = (update: (password: string) => void, reason: number) => {
        answer.current = update
        setPassword('')
        setState({ status: 'password', incorrect: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD })
      }
      const doc = await task.promise
      const page = await doc.getPage(1)
      const viewport = page.getViewport({ scale: pdfjs.PixelsPerInch.PDF_TO_CSS_UNITS })
      if (!controller.signal.aborted) setState({ status: 'ready', pdfjs, doc, first: { width: viewport.width, height: viewport.height } })
    })().catch((error: unknown) => {
      // A failed fetch or lazy import can be tried again. Reopening the same
      // invalid bytes after parsing failed won't help.
      if (!controller.signal.aborted) setState({ status: 'error', message: loadErrorMessage(error), retryable: task === null })
    })
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [load, attempt])

  if (state.status === 'ready') return <PdfDocumentView pdfjs={state.pdfjs} doc={state.doc} first={state.first} name={name} />
  return (
    <div className="grid h-full place-items-center bg-muted/25 p-6">
      {state.status === 'loading' && <Loader2 className="size-5 animate-spin text-muted-foreground" aria-label={ui("Loading")} />}
      {state.status === 'error' && (
        <div className="flex max-w-sm flex-col items-center gap-2 text-center text-sm text-muted-foreground">
          <TriangleAlert className="size-6 text-amber-500" />
          <p role="alert">{state.message}</p>
          {state.retryable && <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>{ui("Try again")}</Button>}
        </div>
      )}
      {state.status === 'password' && (
        <form
          className="flex w-full max-w-xs flex-col items-center gap-3 text-center"
          onSubmit={(event) => {
            event.preventDefault()
            if (!password) return
            setState({ status: 'loading' })
            answer.current?.(password)
          }}
        >
          <LockKeyhole className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{ui("This PDF is password-protected. Enter its password to view it.")}</p>
          <Input
            type="password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-label={ui("Password")}
            aria-invalid={state.incorrect}
            placeholder={ui("Password")}
          />
          {state.incorrect && <p className="text-xs text-destructive">{ui("That password isn't right. Try again.")}</p>}
          <Button type="submit" size="sm" disabled={!password}>{ui("Open")}</Button>
        </form>
      )}
    </div>
  )
}
