import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react'
import { EyeOff } from 'lucide-react'
import type { Slide } from '@pulpo/office/presentation'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { ContextMenu, type ContextMenuState } from '../ContextMenu'
import { useAssetsVersion, useController, useDeck, usePeerPlaces, useWorkspace, type PeerPlace } from '../hooks'
import { useSlideMenu } from '../menus'
import { SlideCanvas } from '../stage/SlideCanvas'

const DRAG_THRESHOLD = 4

interface DragState {
  ids: string[]
  start: { x: number; y: number }
  active: boolean
  /** Where the slides go, counted among the slides not being moved. */
  index: number | null
}

/**
 * The slides as a list of thumbnails: the filmstrip beside the stage (`strip`), a row under it in
 * a narrow view (`row`), or the slide sorter (`grid`). Click to go to a slide, Shift or ⌘/Ctrl to
 * select several, drag to reorder, right-click for slide commands. Collaborators show as dots on
 * the slide they are on.
 */
export function SlideList({ variant, editable }: { variant: 'strip' | 'row' | 'grid'; editable: boolean }) {
  const controller = useController()
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const slideSelection = useWorkspace((state) => state.slideSelection)
  const version = useAssetsVersion()
  const peers = usePeerPlaces()
  const list = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const [dragging, setDragging] = useState<string[]>([])
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const slideMenu = useSlideMenu(editable)
  const start = deck.firstSlideNumber ?? 1

  // Keep the current slide in view, and keyboard focus on it while the list has focus.
  useEffect(() => {
    const element = [...(list.current?.querySelectorAll<HTMLElement>('[data-slide-id]') ?? [])].find((item) => item.dataset.slideId === slideId)
    if (!element) return
    element.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    if (list.current?.contains(document.activeElement) && document.activeElement !== element) element.focus({ preventScroll: true })
  }, [slideId])

  const peersBySlide = new Map<string, PeerPlace[]>()
  for (const peer of peers) {
    if (!peer.slide) continue
    peersBySlide.set(peer.slide, [...(peersBySlide.get(peer.slide) ?? []), peer])
  }

  const dropTarget = (x: number, y: number, moving: readonly string[]): number => {
    const items = [...(list.current?.querySelectorAll<HTMLElement>('[data-slide-id]') ?? [])].filter((item) => !moving.includes(item.dataset.slideId ?? ''))
    let index = 0
    for (const item of items) {
      const rect = item.getBoundingClientRect()
      const sameRow = y >= rect.top && y <= rect.bottom
      const before = variant === 'strip' ? rect.top + rect.height / 2 < y : rect.bottom < y || (sameRow && rect.left + rect.width / 2 < x)
      if (before) index += 1
    }
    return index
  }

  const onPointerDown = (slide: Slide) => (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    controller.state.setState({ focus: 'slides' })
    if (event.shiftKey) controller.goToSlide(slide.id, { extend: 'range' })
    else if (event.metaKey || event.ctrlKey) controller.goToSlide(slide.id, { extend: 'toggle' })
    else if (!editable || !slideSelection.includes(slide.id) || slideId !== slide.id) {
      if (editable && slideSelection.includes(slide.id) && slideSelection.length > 1) controller.state.setState({ slideId: slide.id, selection: [], editing: null })
      else controller.goToSlide(slide.id)
    }
    if (!editable || event.shiftKey || event.metaKey || event.ctrlKey) return
    const selected = controller.state.getState().slideSelection
    drag.current = { ids: deck.slides.filter((item) => selected.includes(item.id)).map((item) => item.id), start: { x: event.clientX, y: event.clientY }, active: false, index: null }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current) return
    if (!current.active) {
      if (Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) < DRAG_THRESHOLD) return
      current.active = true
      setDragging(current.ids)
    }
    current.index = dropTarget(event.clientX, event.clientY, current.ids)
    setDropIndex(current.index)
    // Scroll the list when dragging near its edges.
    const box = list.current?.getBoundingClientRect()
    if (box && list.current) {
      if (variant === 'row') {
        if (event.clientX < box.left + 24) list.current.scrollLeft -= 12
        else if (event.clientX > box.right - 24) list.current.scrollLeft += 12
      } else if (event.clientY < box.top + 24) list.current.scrollTop -= 12
      else if (event.clientY > box.bottom - 24) list.current.scrollTop += 12
    }
  }

  const finishDrag = (cancelled: boolean) => {
    const current = drag.current
    drag.current = null
    setDragging([])
    setDropIndex(null)
    if (!current || cancelled) return
    if (!current.active) {
      // Keep the whole selection for dragging, collapse it only on a plain click.
      if (current.ids.length > 1 && slideId) controller.goToSlide(slideId)
      return
    }
    if (current.index === null) return
    const others = deck.slides.filter((slide) => !current.ids.includes(slide.id))
    const before = deck.slides.findIndex((slide) => current.ids.includes(slide.id))
    const unchanged = current.index === before && current.ids.every((id, offset) => deck.slides[before + offset]?.id === id)
    if (!unchanged && others.length) controller.moveSlidesTo(current.ids, current.index)
  }

  const onContextMenu = (slide: Slide) => (event: MouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (!slideSelection.includes(slide.id)) controller.goToSlide(slide.id)
    controller.state.setState({ focus: 'slides' })
    setMenu({ x: event.clientX, y: event.clientY })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The menu key and Shift+F10 open the slide menu, as a right-click does.
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const rect = (event.target as HTMLElement).getBoundingClientRect()
      setMenu({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
    }
  }

  // Where the drop marker goes: before the slide at that place among the others, or after the last.
  const others = deck.slides.filter((slide) => !dragging.includes(slide.id))
  const markerBefore = dropIndex !== null ? others[dropIndex]?.id ?? null : undefined

  return (
    <>
      <div
        ref={list}
        role="listbox"
        aria-label={ui("Slides")}
        aria-multiselectable="true"
        aria-orientation={variant === 'row' ? 'horizontal' : 'vertical'}
        data-region="slides"
        data-slide-list={variant}
        onKeyDown={onKeyDown}
        className={cn(
          'min-h-0 outline-none',
          variant === 'strip' && 'flex h-full flex-col gap-1 overflow-y-auto px-2 py-3',
          variant === 'row' && 'flex h-full gap-2 overflow-x-auto px-3 py-2',
          variant === 'grid' && 'grid h-full auto-rows-min grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-4 gap-y-5 overflow-y-auto p-6',
        )}
      >
        {deck.slides.map((slide, index) => {
          const current = slide.id === slideId
          const selected = slideSelection.includes(slide.id)
          const here = peersBySlide.get(slide.id) ?? []
          const number = start + index
          return (
            <div
              key={slide.id}
              role="option"
              aria-selected={selected}
              aria-current={current ? 'true' : undefined}
              aria-label={[ui('Slide {{number}}', { number }), slide.hidden ? ui('Hidden slide') : '', ...here.map((peer) => peer.name)].filter(Boolean).join(', ')}
              tabIndex={current ? 0 : -1}
              data-slide-id={slide.id}
              onPointerDown={onPointerDown(slide)}
              onPointerMove={onPointerMove}
              onPointerUp={() => finishDrag(false)}
              onPointerCancel={() => finishDrag(true)}
              onDoubleClick={() => { if (variant === 'grid') controller.setView('editor') }}
              onContextMenu={onContextMenu(slide)}
              onFocus={() => controller.state.setState({ focus: 'slides' })}
              className={cn(
                'group relative flex shrink-0 cursor-default gap-1.5 rounded-md outline-none select-none focus-visible:ring-2 focus-visible:ring-ring',
                variant === 'strip' && 'items-start py-1 pr-1',
                variant === 'row' && 'w-28 flex-col',
                variant === 'grid' && 'flex-col',
                dragging.includes(slide.id) && 'opacity-40',
              )}
            >
              {markerBefore === slide.id && <DropMarker variant={variant} />}
              <div className={cn('flex shrink-0 flex-col items-end gap-1 pt-0.5 text-xs text-muted-foreground tabular-nums', variant === 'strip' ? 'w-5' : 'hidden')}>
                <span className={cn(current && 'font-medium text-foreground')}>{number}</span>
                {slide.hidden && <EyeOff className="size-3" aria-hidden="true" />}
              </div>
              <div className="relative min-w-0 flex-1">
                <SlideCanvas
                  deck={deck}
                  slide={slide}
                  assetUrl={controller.assets.url}
                  version={version}
                  number={number}
                  lazy
                  className={cn(
                    'rounded-[3px] ring-1 ring-border transition-shadow',
                    selected && 'ring-2 ring-sky-500/50',
                    current && 'ring-2 ring-sky-500',
                    slide.hidden && 'opacity-50',
                  )}
                />
                {here.length > 0 && (
                  <div className="absolute top-1 right-1 flex -space-x-1" aria-hidden="true">
                    {here.slice(0, 4).map((peer) => (
                      <span key={peer.clientId} title={peer.name} className="size-2.5 rounded-full ring-2 ring-background" style={{ background: peer.color }} />
                    ))}
                  </div>
                )}
              </div>
              {variant !== 'strip' && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                  <span className={cn(current && 'font-medium text-foreground')}>{number}</span>
                  {slide.hidden && <EyeOff className="size-3" aria-label={ui('Hidden slide')} />}
                </div>
              )}
            </div>
          )
        })}
        {markerBefore === null && <div className="relative h-2 shrink-0"><DropMarker variant={variant} /></div>}
      </div>
      <span className="sr-only" aria-live="polite">{dragging.length > 1 ? uit`Moving ${dragging.length} slides` : ''}</span>
      {menu && <ContextMenu state={menu} entries={slideMenu} onClose={() => setMenu(null)} returnFocus={() => list.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true })} />}
    </>
  )
}

function DropMarker({ variant }: { variant: 'strip' | 'row' | 'grid' }) {
  return (
    <span
      aria-hidden="true"
      data-drop-marker=""
      className={cn(
        'pointer-events-none absolute z-10 rounded-full bg-sky-500',
        variant === 'strip' ? '-top-1 right-1 left-7 h-0.5' : '-left-1.5 top-0 bottom-5 w-0.5',
      )}
    />
  )
}
