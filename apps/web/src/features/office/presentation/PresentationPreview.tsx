import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronLeft, ChevronRight, EyeOff, Loader2 } from 'lucide-react'
import { paragraphText, type AssetRef, type Deck, type Slide } from '@pulpo/office/presentation'
import { fontsForDeck } from '@pulpo/office/presentation/render'
import { Button } from '@/components/ui/button'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import type { OfficePreviewBodyProps } from '../preview/types'
import { loadSlideFonts } from './fonts'
import { activateSlideLink } from './links'
import { needsConversion } from './preview-support'
import { SlideCanvas } from './stage/SlideCanvas'
import { toRenderableImageBlob } from './svg-sanitize'

/** Picture formats a browser can draw. */
const DRAWABLE = /^image\/(png|jpeg|gif|webp|bmp|svg\+xml|avif)$/

interface LoadedDeck {
  deck: Deck
  assetUrl: (asset: AssetRef) => string | undefined
}

function notesText(slide: Slide): string {
  return (slide.notes?.paragraphs ?? []).map((paragraph) => paragraphText(paragraph)).join('\n').trim()
}

/**
 * Read-only client-side preview of an uploaded presentation: the slides as a list beside the slide
 * being shown, with its speaker notes, drawn as PowerPoint would. The file is parsed lazily (the
 * parser is its own chunk). Decks this preview can't draw well (mostly EMF, WMF, or OLE pictures)
 * fall back to the converter's rendition.
 */
export default function PresentationPreview({ loadFile, onUnsupported }: OfficePreviewBodyProps) {
  const [loaded, setLoaded] = useState<LoadedDeck | null>(null)
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    const urls: string[] = []
    void (async () => {
      try {
        const [bytes, { parsePptx }] = await Promise.all([loadFile(), import('@pulpo/office/presentation/pptx')])
        const parsed = parsePptx(bytes)
        if (cancelled) return
        if (!parsed.deck.slides.length) {
          onUnsupported('empty')
          return
        }
        if (needsConversion(parsed)) {
          onUnsupported('needs_conversion')
          return
        }
        const bySha = new Map<string, string>()
        for (const asset of parsed.assets) {
          if (!DRAWABLE.test(asset.mimeType)) continue
          const rawBlob = new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.mimeType })
          const renderable = await toRenderableImageBlob(rawBlob, asset.mimeType)
          if (cancelled) return
          if (!renderable) continue
          const url = URL.createObjectURL(renderable)
          urls.push(url)
          bySha.set(asset.sha256, url)
        }
        await loadSlideFonts(fontsForDeck(parsed.deck).webFonts)
        if (cancelled) return
        setLoaded({ deck: parsed.deck, assetUrl: (asset) => bySha.get(asset.sha256) })
      } catch (cause) {
        if (cancelled) return
        const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : 'office_file_unreadable'
        onUnsupported(code)
      }
    })()
    return () => {
      cancelled = true
      for (const url of urls) URL.revokeObjectURL(url)
    }
  }, [loadFile, onUnsupported])

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-preview-index="${index}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [index])

  if (!loaded) {
    return (
      <div className="grid h-full min-h-64 place-items-center" role="status">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label={ui('Loading presentation…')} />
      </div>
    )
  }

  const { deck, assetUrl } = loaded
  const count = deck.slides.length
  const current = deck.slides[Math.min(index, count - 1)]!
  const start = deck.firstSlideNumber ?? 1
  const notes = notesText(current)
  const go = (next: number) => setIndex(Math.max(0, Math.min(count - 1, next)))
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('button')) return
    const step = { ArrowDown: 1, ArrowRight: 1, PageDown: 1, ' ': 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1 }[event.key]
    if (step) {
      event.preventDefault()
      go(index + step)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      go(event.key === 'Home' ? 0 : count - 1)
    }
  }

  return (
    <div className="@container/preview h-full min-h-0" data-presentation-preview="" onKeyDown={onKeyDown}>
      <div className="flex h-full min-h-0 flex-col @[40rem]/preview:flex-row">
        <div
          ref={list}
          role="listbox"
          aria-label={ui("Slides")}
          tabIndex={0}
          aria-activedescendant={`preview-slide-${index}`}
          className="flex max-h-[35%] shrink-0 gap-2 overflow-auto @[40rem]/preview:max-h-full border-b bg-muted/20 p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @[40rem]/preview:w-44 @[40rem]/preview:flex-col @[40rem]/preview:border-r @[40rem]/preview:border-b-0"
        >
          {deck.slides.map((slide, at) => (
            <div
              key={slide.id}
              id={`preview-slide-${at}`}
              role="option"
              aria-selected={at === index}
              aria-label={[ui('Slide {{number}}', { number: start + at }), slide.hidden ? ui('Hidden slide') : ''].filter(Boolean).join(', ')}
              data-preview-index={at}
              data-slide-preview={slide.id}
              onClick={() => setIndex(at)}
              className="flex w-28 shrink-0 cursor-pointer items-start gap-1.5 @[40rem]/preview:w-auto"
            >
              <span className="flex w-4 shrink-0 flex-col items-end gap-1 pt-0.5 text-xs text-muted-foreground tabular-nums">
                {start + at}
                {slide.hidden && <EyeOff className="size-3" aria-hidden="true" />}
              </span>
              <SlideCanvas deck={deck} slide={slide} assetUrl={assetUrl} number={start + at} lazy className={cn('rounded-[3px] ring-1 ring-border', at === index && 'ring-2 ring-sky-500', slide.hidden && 'opacity-50')} />
            </div>
          ))}
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="grid min-h-0 flex-1 place-items-center bg-muted/25 p-4 [container-type:size] @[40rem]/preview:p-6">
            <figure
              className="m-0 w-full max-w-5xl [[data-link-url]]:cursor-pointer [[data-link-slide]]:cursor-pointer [&_[data-link-url]]:cursor-pointer [&_[data-link-slide]]:cursor-pointer"
              style={{ width: `min(100%, ${100 * deck.size.cx / deck.size.cy}cqh)` }}
              aria-label={ui('Slide {{number}}', { number: start + index })}
              data-preview-current={current.id}
              onClick={(event) => {
                activateSlideLink(event.target, (slideId) => {
                  const target = deck.slides.findIndex((slide) => slide.id === slideId)
                  if (target >= 0) setIndex(target)
                })
              }}
            >
              <SlideCanvas key={current.id} deck={deck} slide={current} assetUrl={assetUrl} number={start + index} liveCharts interactive className="rounded-sm shadow-sm ring-1 ring-black/5" />
            </figure>
          </div>
          <div className="flex shrink-0 items-center gap-2 border-t px-3 py-1.5">
            <Button size="icon-sm" variant="ghost" aria-label={ui("Previous slide")} disabled={index === 0} onClick={() => go(index - 1)}><ChevronLeft /></Button>
            <span className="text-sm text-muted-foreground tabular-nums">{uit`${index + 1} of ${count}`}</span>
            <Button size="icon-sm" variant="ghost" aria-label={ui("Next slide")} disabled={index >= count - 1} onClick={() => go(index + 1)}><ChevronRight /></Button>
          </div>
          {notes && (
            <div className="max-h-40 shrink-0 overflow-y-auto border-t px-4 py-3 text-sm whitespace-pre-wrap text-muted-foreground" data-preview-notes="">
              <span className="sr-only">{ui('Speaker notes')}: </span>{notes}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
