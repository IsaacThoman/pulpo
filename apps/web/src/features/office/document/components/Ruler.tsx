import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { effectiveParagraphProps } from '@pulpo/office/document'
import { ui, uit } from '@/i18n/ui'
import { lengthUnit } from '../dialogs/units'
import { sectionAt, updateSections } from '../editor/commands'
import { paragraphAtCursor, setParagraphAttributes } from '../editor/formatting'
import { PX_PER_PT, type LaidOutPage } from '../editor/pagination'
import type { DocumentController } from '../use-document-controller'

type Handle = 'marginLeft' | 'marginRight' | 'indentLeft' | 'indentFirstLine' | 'indentRight'

/**
 * The horizontal ruler: the page's margins and the current paragraph's indents, which can be
 * dragged (margins change the section's page setup).
 */
export function Ruler({ controller, page, zoom }: { controller: DocumentController; page: LaidOutPage; zoom: number }) {
  const { editor, model, runtime } = controller
  const [drag, setDrag] = useState<{ handle: Handle; value: number } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const dragCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => { dragCleanup.current?.() }, [])
  const unitInfo = lengthUnit()
  const inches = unitInfo.points === 72
  if (!editor || !model || !runtime) return null
  const paragraph = paragraphAtCursor(editor.state)
  const props = paragraph ? effectiveParagraphProps(model.styles, paragraph.attrs) : {}
  const widthPt = page.width / PX_PER_PT
  const values: Record<Handle, number> = {
    marginLeft: page.marginLeft / PX_PER_PT,
    marginRight: page.marginRight / PX_PER_PT,
    indentLeft: props.indentLeft ?? 0,
    indentFirstLine: props.indentFirstLine ?? 0,
    indentRight: props.indentRight ?? 0,
  }
  if (drag) values[drag.handle] = drag.value
  const scale = PX_PER_PT * zoom
  const x = (points: number) => points * scale
  const left = values.marginLeft
  const right = widthPt - values.marginRight
  const unit = inches ? 72 : 72 / 2.54
  const ticks: { at: number; major: boolean; label: string | null }[] = []
  const step = inches ? unit / 8 : unit / 4
  for (let at = 0, index = 0; at <= widthPt + 0.01; at += step, index++) {
    const major = inches ? index % 8 === 0 : index % 4 === 0
    const value = Math.round((at - left) / unit)
    ticks.push({ at, major, label: major && Math.abs(value) > 0 ? String(Math.abs(value)) : null })
  }

  const limits: Record<Handle, [number, number]> = {
    marginLeft: [0, right - 72],
    marginRight: [0, widthPt - left - 72],
    indentLeft: [-left, right - left - 36],
    indentFirstLine: [-left - values.indentLeft, right - left - values.indentLeft],
    indentRight: [-values.marginRight, right - left - 36],
  }
  const apply = (handle: Handle, value: number) => {
    if (!controller.canEdit || editor.isDestroyed) return
    const [min, max] = limits[handle]
    const next = Math.round(Math.max(min, Math.min(max, value)) * 10) / 10
    if (handle === 'marginLeft' || handle === 'marginRight') {
      updateSections(runtime.doc, [sectionAt(editor.state.doc, editor.state.selection.from)], { [handle]: next })
    } else {
      setParagraphAttributes(editor, { [handle]: next })
    }
  }
  const start = (handle: Handle) => (event: ReactPointerEvent) => {
    if (!controller.canEdit) return
    event.preventDefault()
    dragCleanup.current?.()
    const origin = ref.current!.getBoundingClientRect().left
    const initial = values[handle]
    const snap = (points: number) => Math.round(points / (inches ? 4.5 : unit / 4)) * (inches ? 4.5 : unit / 4)
    const valueAt = (clientX: number) => {
      const at = (clientX - origin) / scale
      switch (handle) {
        case 'marginLeft': return Math.max(0, Math.min(snap(at), right - 72))
        case 'marginRight': return Math.max(0, Math.min(snap(widthPt - at), widthPt - left - 72))
        case 'indentLeft': return Math.max(-left, Math.min(snap(at - left), right - left - 36))
        case 'indentFirstLine': return snap(at - left) - values.indentLeft
        case 'indentRight': return Math.max(-values.marginRight, Math.min(snap(right - at), right - left - 36))
      }
    }
    let latest = initial
    const move = (moveEvent: PointerEvent) => {
      latest = valueAt(moveEvent.clientX)
      setDrag({ handle, value: latest })
    }
    const cleanup = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      if (dragCleanup.current === cleanup) dragCleanup.current = null
    }
    const cancel = () => {
      cleanup()
      setDrag(null)
    }
    const up = () => {
      cleanup()
      setDrag(null)
      if (Math.abs(latest - initial) < 0.1) return
      apply(handle, latest)
    }
    dragCleanup.current = cleanup
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
  }

  const handleTitle: Record<Handle, string> = {
    marginLeft: ui("Left margin"),
    marginRight: ui("Right margin"),
    indentLeft: ui("Left indent"),
    indentFirstLine: ui("First line indent"),
    indentRight: ui("Right indent"),
  }
  const marker = (handle: Handle, at: number, shape: 'down' | 'up' | 'bar') => (
    <span
      key={handle}
      role="slider"
      aria-label={handleTitle[handle]}
      aria-valuenow={Math.round(values[handle] * 10) / 10}
      aria-valuetext={uit`${(values[handle] / unit).toFixed(2)} ${unitInfo.label}`}
      title={handleTitle[handle]}
      aria-valuemin={limits[handle][0]}
      aria-valuemax={limits[handle][1]}
      aria-disabled={!controller.canEdit}
      tabIndex={controller.canEdit ? 0 : -1}
      onKeyDown={(event) => {
        const delta = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key]
        if (!delta) return
        event.preventDefault()
        apply(handle, values[handle] + delta * (inches ? 4.5 : unit / 4))
      }}
      onPointerDown={start(handle)}
      className="absolute cursor-ew-resize touch-none focus-visible:ring-2 focus-visible:ring-ring"
      style={{ left: x(at), top: shape === 'up' ? 15 : 0, transform: 'translateX(-50%)' }}
    >
      {shape === 'bar'
        ? <span className="block h-6 w-1.5" />
        : <svg width="11" height="8" viewBox="0 0 11 8" aria-hidden className="block fill-sky-600 dark:fill-sky-400">{shape === 'down' ? <path d="M0 0h11L5.5 8z" /> : <path d="M0 8h11L5.5 0z" />}</svg>}
    </span>
  )

  return (
    <div ref={ref} className="relative h-6 select-none border-b bg-background text-[9px] text-muted-foreground" style={{ width: x(widthPt) }} aria-label={ui("Ruler")} role="group">
      <div className="absolute inset-y-1 bg-muted" style={{ left: 0, width: x(left) }} />
      <div className="absolute inset-y-1 bg-muted" style={{ left: x(right), right: 0 }} />
      {ticks.map((tick) => (
        <span key={tick.at} className="absolute bottom-1" style={{ left: x(tick.at) }}>
          {tick.label ? <span className="absolute -translate-x-1/2 bottom-0.5">{tick.label}</span> : <span className={tick.major ? 'block h-2 w-px bg-current' : 'block h-1 w-px bg-current opacity-60'} />}
        </span>
      ))}
      {marker('marginLeft', left, 'bar')}
      {marker('marginRight', right, 'bar')}
      {marker('indentFirstLine', left + values.indentLeft + values.indentFirstLine, 'down')}
      {marker('indentLeft', left + values.indentLeft, 'up')}
      {marker('indentRight', right - values.indentRight, 'up')}
    </div>
  )
}
