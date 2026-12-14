import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { AssetRef, Deck, Slide } from '@pulpo/office/presentation'
import { fontsForDeck, mountSlide, type MountedSlide } from '@pulpo/office/presentation/render'
import { ui } from '@/i18n/ui'
import type { OfficePreviewBodyProps } from '../preview/types'
import { loadSlideFonts } from './fonts'

/** Picture formats a browser can draw. */
const DRAWABLE = /^image\/(png|jpeg|gif|webp|bmp|svg\+xml|avif)$/

interface LoadedDeck {
  deck: Deck
  assetUrl: (asset: AssetRef) => string | undefined
}

function notesText(slide: Slide): string {
  return (slide.notes?.paragraphs ?? [])
    .map((paragraph) => paragraph.runs.map((run) => (run.kind === 'break' ? '\n' : run.text)).join(''))
    .join('\n')
    .trim()
}

/** One slide, drawn when it comes near the viewport. */
function SlideFrame({ deck, slide, number, assetUrl }: { deck: Deck; slide: Slide; number: number; assetUrl: LoadedDeck['assetUrl'] }) {
  const holder = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const element = holder.current
    if (!element) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true)
        observer.disconnect()
      }
    }, { rootMargin: '800px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const element = holder.current
    if (!element || !visible) return
    let mounted: MountedSlide | undefined
    try {
      mounted = mountSlide(element, deck, slide, { assetUrl, slideNumber: number })
    } catch {
      element.replaceChildren()
    }
    return () => mounted?.destroy()
  }, [visible, deck, slide, number, assetUrl])

  const notes = notesText(slide)
  const aspect = `${deck.size.cx} / ${deck.size.cy}`
  return (
    <figure className="m-0 flex flex-col gap-2" aria-label={ui('Slide {{number}}', { number })} data-slide-preview={slide.id}>
      <div className="flex items-baseline gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{number}</span>
        {slide.hidden && <span>{ui('Hidden slide')}</span>}
      </div>
      <div
        ref={holder}
        className="w-full overflow-hidden rounded-md border bg-white shadow-sm"
        style={{ aspectRatio: aspect }}
      />
      {notes && (
        <figcaption className="rounded-md bg-muted/40 px-3 py-2 text-sm whitespace-pre-wrap text-muted-foreground">
          <span className="sr-only">{ui('Speaker notes')}: </span>{notes}
        </figcaption>
      )}
    </figure>
  )
}

/** Read-only client-side preview of an uploaded presentation file: every slide, drawn as PowerPoint would. */
export default function PresentationPreview({ loadFile, onUnsupported }: OfficePreviewBodyProps) {
  const [loaded, setLoaded] = useState<LoadedDeck | null>(null)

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
        const bySha = new Map<string, string>()
        for (const asset of parsed.assets) {
          if (!DRAWABLE.test(asset.mimeType)) continue
          const url = URL.createObjectURL(new Blob([asset.bytes as Uint8Array<ArrayBuffer>], { type: asset.mimeType }))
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

  if (!loaded) {
    return (
      <div className="grid h-full min-h-64 place-items-center" role="status">
        <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label={ui('Loading presentation…')} />
      </div>
    )
  }

  const start = loaded.deck.firstSlideNumber ?? 1
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 sm:p-6" data-presentation-preview="">
      {loaded.deck.slides.map((slide, index) => (
        <SlideFrame key={slide.id} deck={loaded.deck} slide={slide} number={start + index} assetUrl={loaded.assetUrl} />
      ))}
    </div>
  )
}
