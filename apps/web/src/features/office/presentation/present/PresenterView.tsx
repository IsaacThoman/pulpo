import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, X } from 'lucide-react'
import { paragraphText } from '@pulpo/office/presentation'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { useAssetsVersion } from '../hooks'
import { SlideCanvas } from '../stage/SlideCanvas'
import { useShowNavigation } from './navigation'

/** Copies the page's styles into the popup, so it looks like the app (light or dark). */
function adoptStyles(target: Document): void {
  target.head.replaceChildren()
  const meta = target.createElement('meta')
  meta.setAttribute('charset', 'utf-8')
  target.head.appendChild(meta)
  for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) target.head.appendChild(node.cloneNode(true))
  target.documentElement.className = document.documentElement.className
  target.documentElement.lang = document.documentElement.lang
  target.body.className = 'bg-background text-foreground antialiased'
  target.title = ui("Presenter view")
}

function clock(ms: number): string {
  const total = Math.floor(ms / 1000)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const two = (value: number) => String(value).padStart(2, '0')
  return hours ? `${hours}:${two(minutes)}:${two(seconds)}` : `${two(minutes)}:${two(seconds)}`
}

/**
 * The speaker's window: the current and next slides, the notes, and a timer, in a popup beside
 * the show. Keys pressed there drive the show too. Closing it leaves the show running.
 */
export function PresenterView({ onClosed, onKey }: { onClosed: () => void; onKey: (event: KeyboardEvent) => void }) {
  const [popup, setPopup] = useState<Window | null>(null)
  const [blocked, setBlocked] = useState(false)

  const close = useRef(onClosed)
  close.current = onClosed
  useEffect(() => {
    let disposed = false
    let opened: Window | null = null
    const closed = () => close.current()
    // Strict Mode replays mount effects. Only the surviving mount should consume
    // the gesture and open a window.
    queueMicrotask(() => {
      if (disposed) return
      opened = window.open('', 'pulpo-presenter-view', 'popup=yes,width=1100,height=720')
      if (!opened) {
        setBlocked(true)
        return
      }
      adoptStyles(opened.document)
      opened.document.body.replaceChildren()
      opened.addEventListener('pagehide', closed)
      setPopup(opened)
    })
    return () => {
      disposed = true
      opened?.removeEventListener('pagehide', closed)
      opened?.close()
    }
  }, [])

  useEffect(() => {
    if (!popup) return
    popup.addEventListener('keydown', onKey, true)
    return () => popup.removeEventListener('keydown', onKey, true)
  }, [popup, onKey])

  if (blocked) {
    return (
      <div
        className="fixed inset-0 z-[110] bg-background text-foreground antialiased"
        data-presenter-fallback=""
        data-show-controls=""
      >
        <PresenterBody onClose={onClosed} />
      </div>
    )
  }
  if (!popup) return null
  return createPortal(<PresenterBody />, popup.document.body)
}

function PresenterBody({ onClose }: { onClose?: () => void }) {
  const { controller, deck, shown, index, go } = useShowNavigation()
  const version = useAssetsVersion()
  const [started, setStarted] = useState(() => Date.now())
  const [paused, setPaused] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [])
  const elapsed = Math.max(0, (paused ?? now) - started)
  const current = shown[index]
  const next = shown[index + 1]
  const start = deck.firstSlideNumber ?? 1
  const notes = (current?.notes?.paragraphs ?? []).map((paragraph) => paragraphText(paragraph)).join('\n').trim()
  const togglePause = () => {
    if (paused === null) setPaused(Date.now())
    else {
      setStarted(started + (Date.now() - paused))
      setPaused(null)
    }
  }
  return (
    <div className="flex h-screen flex-col gap-3 p-4" data-presenter-view="" data-show-controls="">
      <header className="flex items-center gap-3">
        <div className="flex items-center gap-1">
          <button type="button" aria-label={ui("Previous")} title={ui("Previous")} onClick={() => go(index - 1)} className="grid size-8 place-items-center rounded-md hover:bg-accent [&_svg]:size-4"><ChevronLeft /></button>
          <span className="min-w-20 text-center text-sm tabular-nums" data-presenter-position="">{current ? uit`Slide ${index + 1} of ${shown.length}` : ui("End of slideshow")}</span>
          <button type="button" aria-label={ui("Next")} title={ui("Next")} onClick={() => go(index + 1)} className="grid size-8 place-items-center rounded-md hover:bg-accent [&_svg]:size-4"><ChevronRight /></button>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <span className={cn('font-mono text-xl tabular-nums', paused !== null && 'text-muted-foreground')} data-presenter-timer="" aria-label={ui("Elapsed time")}>{clock(elapsed)}</span>
          <button type="button" aria-label={paused === null ? ui("Pause timer") : ui("Resume timer")} title={paused === null ? ui("Pause timer") : ui("Resume timer")} onClick={togglePause} className="grid size-8 place-items-center rounded-md hover:bg-accent [&_svg]:size-4">{paused === null ? <Pause /> : <Play />}</button>
          <button type="button" aria-label={ui("Reset timer")} title={ui("Reset timer")} onClick={() => { setStarted(Date.now()); setPaused(null) }} className="grid size-8 place-items-center rounded-md hover:bg-accent [&_svg]:size-4"><RotateCcw /></button>
          {onClose && (
            <button type="button" aria-label={ui("Close presenter view")} title={ui("Close presenter view")} onClick={onClose} className="grid size-8 place-items-center rounded-md hover:bg-accent [&_svg]:size-4"><X /></button>
          )}
        </div>
      </header>
      <div className="grid min-h-0 flex-1 grid-cols-[3fr_2fr] gap-4">
        <div className="flex min-h-0 flex-col gap-2">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{ui("Current slide")}</h2>
          {current ? (
            <SlideCanvas deck={deck} slide={current} assetUrl={controller.assets.url} version={version} number={start + deck.slides.indexOf(current)} className="rounded-md ring-1 ring-border" />
          ) : (
            <div className="grid aspect-video place-items-center rounded-md bg-black text-sm text-white/70">{ui("End of slideshow")}</div>
          )}
          <h2 className="pt-2 text-xs font-medium tracking-wide text-muted-foreground uppercase">{ui("Speaker notes")}</h2>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border p-3 text-lg leading-relaxed whitespace-pre-wrap" data-presenter-notes="">
            {notes || <span className="text-muted-foreground">{ui("No speaker notes")}</span>}
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-2">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{ui("Next slide")}</h2>
          {next ? (
            <SlideCanvas deck={deck} slide={next} assetUrl={controller.assets.url} version={version} number={start + deck.slides.indexOf(next)} className="rounded-md opacity-90 ring-1 ring-border" />
          ) : (
            <div className="grid aspect-video place-items-center rounded-md border text-sm text-muted-foreground">{ui("End of slideshow")}</div>
          )}
        </div>
      </div>
    </div>
  )
}
