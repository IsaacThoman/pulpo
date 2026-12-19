import { useLayoutEffect, useState, type RefObject } from 'react'
import type { SuggestionAction, SuggestionHunk } from '@pulpo/client-core/doc-schema'
import type { Editor } from '@tiptap/react'
import { Check, ChevronDown, ChevronUp, MessageSquareDiff, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ui, uit } from '@/i18n/ui'
import { isAppleShortcut, shortcutLabel } from '../browser/shortcuts'
import { cardSpot } from './suggestion-layout'
import { describeHunk } from './suggestion-review'

/**
 * Shown while the document has suggestions: how many, stepping through them, and resolving all
 * of them at once (for whoever can edit).
 */
export function SuggestionBar({ hunks, active, editable, onStep, onResolveAll }: {
  hunks: readonly SuggestionHunk[]
  active: SuggestionHunk | null
  editable: boolean
  onStep: (direction: 1 | -1) => void
  onResolveAll: (action: SuggestionAction) => void
}) {
  if (!hunks.length) return null
  const index = active ? hunks.findIndex((hunk) => hunk.id === active.id) : -1
  const total = hunks.length === 1 ? ui("1 suggestion") : uit`${hunks.length} suggestions`
  return (
    <div role="toolbar" aria-label={ui("Suggestions")} data-suggestion-bar className="flex w-full flex-wrap items-center gap-1 text-xs text-muted-foreground">
      <MessageSquareDiff className="mr-1 size-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
      {/* Before the count, whose width changes as it goes from "3 suggestions" to "Suggestion 1 of 3". */}
      <Button variant="ghost" size="icon-sm" className="size-6" aria-label={ui("Previous suggestion")} title={ui("Previous suggestion")} onMouseDown={(event) => event.preventDefault()} onClick={() => onStep(-1)}><ChevronUp /></Button>
      <Button variant="ghost" size="icon-sm" className="size-6" aria-label={ui("Next suggestion")} title={ui("Next suggestion")} onMouseDown={(event) => event.preventDefault()} onClick={() => onStep(1)}><ChevronDown /></Button>
      {/* As wide as the longest the count gets, so the bar doesn't rewrap as it changes. */}
      <span
        className="ml-1 grid tabular-nums before:invisible before:col-start-1 before:row-start-1 before:content-[attr(data-longest)] after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-total)]"
        data-longest={uit`Suggestion ${hunks.length} of ${hunks.length}`}
        data-total={total}
      >
        <span className="col-start-1 row-start-1" aria-live="polite">
          {index >= 0 ? uit`Suggestion ${index + 1} of ${hunks.length}` : total}
        </span>
      </span>
      {editable && (
        <span className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onResolveAll('accept')}>
            <Check className="text-emerald-600 dark:text-emerald-400" /> {ui("Accept all")}
          </Button>
          <Button variant="ghost" size="sm" className="h-6 gap-1 px-2 text-xs" onMouseDown={(event) => event.preventDefault()} onClick={() => onResolveAll('reject')}>
            <X className="text-red-600 dark:text-red-400" /> {ui("Reject all")}
          </Button>
        </span>
      )}
    </div>
  )
}

const CARD_WIDTH = 288
/** The shortcuts `suggestionShortcut` handles, for tooltips and assistive technology. */
const ACCEPT_KEYS = { label: shortcutLabel(isAppleShortcut() ? '↵' : 'Enter', { mod: true, alt: true }), aria: `${isAppleShortcut() ? 'Meta' : 'Control'}+Alt+Enter` }
const REJECT_KEYS = { label: shortcutLabel(isAppleShortcut() ? '⌫' : 'Backspace', { mod: true, alt: true }), aria: `${isAppleShortcut() ? 'Meta' : 'Control'}+Alt+Backspace` }

/**
 * A small card under the suggestion being looked at: what it changes, and Accept / Reject for
 * whoever can edit. Positioned inside `container`, which wraps the editor and scrolls with it.
 */
export function SuggestionCard({ editor, hunk, anchor, editable, container, onResolve, onPointerEnter, onPointerLeave }: {
  editor: Editor
  hunk: SuggestionHunk
  /** Where in the hunk the pointer or cursor is. */
  anchor: number | null
  editable: boolean
  container: RefObject<HTMLElement | null>
  onResolve: (action: SuggestionAction) => void
  onPointerEnter: () => void
  onPointerLeave: () => void
}) {
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    let frame: number | null = null
    const place = () => {
      const box = container.current?.getBoundingClientRect()
      if (!box) return
      try {
        const spot = cardSpot(editor.view, hunk, anchor)
        const left = Math.max(0, Math.min(spot.left - box.left, box.width - CARD_WIDTH))
        setPosition({ top: spot.top - box.top, left })
      } catch {
        // The hunk is gone from the view while the document updates.
        setPosition(null)
      }
    }
    const schedulePlace = () => {
      if (frame !== null) return
      if (typeof requestAnimationFrame !== 'function') {
        place()
        return
      }
      frame = requestAnimationFrame(() => {
        frame = null
        place()
      })
    }
    place()
    editor.on('update', schedulePlace)
    // The side panel can change width without the window resizing.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedulePlace)
    if (container.current) observer?.observe(container.current)
    return () => {
      if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      editor.off('update', schedulePlace)
      observer?.disconnect()
    }
  }, [anchor, container, editor, hunk])

  if (!position) return null
  return (
    <div
      role="dialog"
      aria-label={ui("Suggestion")}
      data-suggestion-card={hunk.id}
      className="absolute z-20 flex items-center gap-2 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
      style={{ top: position.top, left: position.left, maxWidth: CARD_WIDTH }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onMouseDown={(event) => event.preventDefault()}
    >
      <span className="min-w-0 flex-1 break-words">{describeHunk(hunk)}</span>
      {editable && (
        <span className="flex shrink-0 items-center gap-0.5">
          <Button variant="ghost" size="icon-sm" className="size-7 text-emerald-600 hover:text-emerald-700 dark:text-emerald-400" aria-label={ui("Accept suggestion")} aria-keyshortcuts={ACCEPT_KEYS.aria} title={`${ui("Accept suggestion")} (${ACCEPT_KEYS.label})`} onClick={() => onResolve('accept')}><Check /></Button>
          <Button variant="ghost" size="icon-sm" className="size-7 text-red-600 hover:text-red-700 dark:text-red-400" aria-label={ui("Reject suggestion")} aria-keyshortcuts={REJECT_KEYS.aria} title={`${ui("Reject suggestion")} (${REJECT_KEYS.label})`} onClick={() => onResolve('reject')}><X /></Button>
        </span>
      )}
    </div>
  )
}
