import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, Maximize, MonitorPlay, Pointer, X } from 'lucide-react'
import type { Slide } from '@pulpo/office/presentation'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { useAssetsVersion } from '../hooks'
import { activateSlideLink } from '../links'
import { SlideCanvas } from '../stage/SlideCanvas'
import { useShowNavigation } from './navigation'
import { PresenterView } from './PresenterView'
import { planTransition } from './transitions'

const IDLE_MS = 2500

/**
 * The slide show: full screen, one slide at a time with its transition. Arrow keys, Space, Page
 * Up and Down, clicks, and swipes move through it; a number then Enter jumps; B and W blank the
 * screen; L shows a laser pointer; Esc ends it. With presenter view, the speaker's window (current
 * and next slide, notes, timer) opens beside it.
 */
export function SlideShow() {
  const { controller, deck, shown, index, presenting, go } = useShowNavigation()
  const version = useAssetsVersion()
  const root = useRef<HTMLDivElement>(null)
  const incoming = useRef<HTMLDivElement>(null)
  const outgoingLayer = useRef<HTMLDivElement>(null)
  const [outgoing, setOutgoing] = useState<{ slide: Slide; onTop: boolean } | null>(null)
  const [blank, setBlank] = useState<'black' | 'white' | null>(null)
  const [laser, setLaser] = useState(false)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const [typed, setTyped] = useState('')
  const [fullscreen, setFullscreen] = useState(false)
  const [idle, setIdle] = useState(false)
  const previousIndex = useRef(index)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const current = shown[index]
  const start = deck.firstSlideNumber ?? 1
  const numberOf = (slide: Slide) => start + deck.slides.indexOf(slide)
  const exit = useCallback(() => controller.stopPresenting(), [controller])

  // Full screen while the show runs (browsers may refuse without a gesture: the show still runs in the page).
  useEffect(() => {
    const element = root.current
    let disposed = false
    // A popup consumes the gesture first. In that case leave a fullscreen
    // control available on the audience screen for a second gesture.
    queueMicrotask(() => {
      if (disposed || !element || document.fullscreenElement || navigator.userActivation?.isActive === false) return
      void element.requestFullscreen?.().catch(() => undefined)
    })
    let entered = false
    const onChange = () => {
      if (entered && !document.fullscreenElement) exit()
      entered = document.fullscreenElement === element
      setFullscreen(entered)
    }
    document.addEventListener('fullscreenchange', onChange)
    element?.focus()
    return () => {
      disposed = true
      document.removeEventListener('fullscreenchange', onChange)
      if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(() => undefined)
    }
  }, [exit])

  // Play the incoming slide's transition when moving forwards.
  useLayoutEffect(() => {
    const from = previousIndex.current
    previousIndex.current = index
    if (from === index) return
    const previous = shown[from]
    const plan = index === from + 1 && current ? planTransition(current.transition, matchMedia?.('(prefers-reduced-motion: reduce)').matches) : null
    if (!plan || !previous) {
      setOutgoing(null)
      return
    }
    setOutgoing({ slide: previous, onTop: Boolean(plan.outgoingOnTop) })
    const animations: Animation[] = []
    const run = () => {
      if (incoming.current?.animate) animations.push(incoming.current.animate(plan.incoming, { duration: plan.duration, easing: 'ease-in-out', fill: 'both' }))
      if (plan.outgoing && outgoingLayer.current?.animate) animations.push(outgoingLayer.current.animate(plan.outgoing, { duration: plan.duration, easing: 'ease-in-out', fill: 'both' }))
    }
    const frame = requestAnimationFrame(run)
    const done = window.setTimeout(() => setOutgoing(null), plan.duration + 30)
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(done)
      for (const animation of animations) animation.cancel()
    }
    // oxlint-disable-next-line react/exhaustive-deps -- runs when the slide changes; `shown` is read at that moment
  }, [index])

  // Advance automatically after the slide's time.
  useEffect(() => {
    const after = current?.transition?.advanceAfterMs
    if (after === undefined || blank) return
    const timer = window.setTimeout(() => go(index + 1), Math.max(0, after))
    return () => window.clearTimeout(timer)
  }, [current, index, blank, go])

  // Controls fade out while the pointer rests.
  useEffect(() => {
    if (idle) return
    const timer = window.setTimeout(() => setIdle(true), IDLE_MS)
    return () => window.clearTimeout(timer)
  }, [idle, pointer])

  const onKey = useCallback((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const key = event.key
    let handled = true
    if (key === 'b' || key === 'B' || key === '.') setBlank((value) => value === 'black' ? null : 'black')
    else if (key === 'w' || key === 'W' || key === ',') setBlank((value) => value === 'white' ? null : 'white')
    else if (blank && key !== 'Escape') {
      setBlank(null)
    } else if (/^[0-9]$/.test(key)) {
      setTyped((value) => (value + key).slice(-4))
    } else if (key === 'Enter' && typed) {
      const number = Number.parseInt(typed, 10)
      const target = shown.findIndex((slide) => numberOf(slide) === number)
      if (target >= 0) go(target)
      setTyped('')
    } else if (key === 'ArrowRight' || key === 'ArrowDown' || key === 'PageDown' || key === ' ' || key === 'Enter' || key === 'n' || key === 'N') {
      if (index >= shown.length) exit()
      else go(index + 1)
    } else if (key === 'ArrowLeft' || key === 'ArrowUp' || key === 'PageUp' || key === 'Backspace' || key === 'p' || key === 'P') {
      go(index - 1)
    } else if (key === 'Home') go(0)
    else if (key === 'End') go(shown.length - 1)
    else if (key === 'l' || key === 'L') setLaser((value) => !value)
    else if (key === 'Escape') {
      if (typed) setTyped('')
      else exit()
    } else handled = false
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
    // oxlint-disable-next-line react/exhaustive-deps -- numberOf reads the current deck through `shown`
  }, [blank, typed, shown, index, go, exit])

  useEffect(() => {
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onKey])

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('[data-show-controls], [data-link-url], [data-link-slide]')) return
    if (event.pointerType === 'touch') touch.current = { x: event.clientX, y: event.clientY }
  }
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('[data-show-controls], [data-link-url], [data-link-slide]') || event.button !== 0) return
    if (blank) {
      setBlank(null)
      return
    }
    const startTouch = touch.current
    touch.current = null
    if (startTouch) {
      const dx = event.clientX - startTouch.x
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(event.clientY - startTouch.y)) {
        go(dx < 0 ? index + 1 : index - 1)
        return
      }
    }
    if (index >= shown.length) exit()
    else go(index + 1)
  }

  if (!presenting) return null

  return createPortal(
    <div
      ref={root}
      tabIndex={-1}
      role="region"
      aria-roledescription={ui("slideshow")}
      aria-label={current ? ui('Slide {{number}}', { number: numberOf(current) }) : ui("End of slideshow")}
      data-slideshow=""
      data-show-index={index}
      className={cn('fixed inset-0 z-[100] flex items-center justify-center overflow-hidden bg-black outline-none select-none', laser && 'cursor-none', idle && !laser && 'cursor-none')}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onClick={(event) => {
        if (blank || (event.target as HTMLElement).closest('[data-show-controls]')) return
        activateSlideLink(event.target, (slideId) => {
          const destination = shown.findIndex((slide) => slide.id === slideId)
          if (destination >= 0) go(destination)
        })
      }}
      onContextMenu={(event) => { event.preventDefault(); go(index - 1) }}
      onPointerMove={(event) => { setIdle(false); setPointer({ x: event.clientX, y: event.clientY }) }}
    >
      <div className="relative" style={{ width: `min(100vw, calc(100vh * ${deck.size.cx / deck.size.cy}))`, aspectRatio: `${deck.size.cx} / ${deck.size.cy}` }}>
        {outgoing && !outgoing.onTop && (
          <div ref={outgoingLayer} className="absolute inset-0">
            <SlideCanvas deck={deck} slide={outgoing.slide} assetUrl={controller.assets.url} version={version} number={numberOf(outgoing.slide)} liveCharts />
          </div>
        )}
        {current ? (
          <div ref={incoming} key={current.id} className="absolute inset-0" data-show-slide={current.id}>
            <SlideCanvas deck={deck} slide={current} assetUrl={controller.assets.url} version={version} number={numberOf(current)} liveCharts interactive label={ui('Slide {{number}}', { number: numberOf(current) })} />
          </div>
        ) : (
          <div className="absolute inset-0 grid place-items-center text-sm text-white/70" data-show-end="">{ui("End of slideshow. Click to exit.")}</div>
        )}
        {outgoing?.onTop && (
          <div ref={outgoingLayer} className="absolute inset-0">
            <SlideCanvas deck={deck} slide={outgoing.slide} assetUrl={controller.assets.url} version={version} number={numberOf(outgoing.slide)} />
          </div>
        )}
      </div>
      {blank && <div className={cn('absolute inset-0', blank === 'black' ? 'bg-black' : 'bg-white')} data-show-blank={blank} />}
      {laser && pointer && (
        <span aria-hidden="true" data-laser="" className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500 shadow-[0_0_12px_4px_rgba(239,68,68,0.7)]" style={{ left: pointer.x, top: pointer.y }} />
      )}
      {typed && <div className="absolute top-6 right-6 rounded-md bg-black/70 px-3 py-1.5 font-mono text-lg text-white tabular-nums" aria-live="polite">{typed}</div>}
      <div
        data-show-controls=""
        className={cn('absolute bottom-4 left-4 flex items-center gap-1 rounded-lg bg-neutral-900/85 p-1 text-white shadow-lg transition-opacity duration-300', idle && 'pointer-events-none opacity-0')}
      >
        <ShowButton label={ui("Previous")} onClick={() => go(index - 1)} disabled={index === 0}><ChevronLeft /></ShowButton>
        <span className="min-w-16 px-1 text-center text-sm tabular-nums">{current ? uit`${index + 1} of ${shown.length}` : `${shown.length} / ${shown.length}`}</span>
        <ShowButton label={ui("Next")} onClick={() => (index >= shown.length ? exit() : go(index + 1))}><ChevronRight /></ShowButton>
        <ShowButton label={ui("Laser pointer")} active={laser} onClick={() => setLaser(!laser)}><Pointer /></ShowButton>
        <ShowButton label={ui("Presenter view")} active={presenting.presenterView} onClick={() => controller.state.setState({ presenting: { ...presenting, presenterView: !presenting.presenterView } })}><MonitorPlay /></ShowButton>
        {!fullscreen && document.fullscreenEnabled && <ShowButton label={ui("Enter full screen")} onClick={() => void root.current?.requestFullscreen().catch(() => undefined)}><Maximize /></ShowButton>}
        <ShowButton label={ui("Exit slideshow")} onClick={exit}><X /></ShowButton>
      </div>
      {presenting.presenterView && <PresenterView onClosed={() => controller.state.setState({ presenting: { ...presenting, presenterView: false } })} onKey={onKey} />}
    </div>,
    document.body,
  )
}

function ShowButton({ label, onClick, disabled, active, children }: { label: string; onClick: () => void; disabled?: boolean; active?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn('grid size-8 place-items-center rounded-md hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:outline-none disabled:opacity-40 [&_svg]:size-4', active && 'bg-white/20')}
    >
      {children}
    </button>
  )
}
