import { useEffect, useLayoutEffect, useRef } from 'react'
import { ui } from '@/i18n/ui'
import { useController, useWorkspace } from '../hooks'
import type { TextTarget } from '../controller'
import { textFragment } from '../model/ops'
import { createSlideTextEditor, placeCaret } from '../text/editor'
import type { TextFrameGeometry } from './draw'

/** How the caret starts when editing begins: at a point, at the end, all selected, or replacing with typed text. */
export type CaretStart = { at: { x: number; y: number } } | { selectAll: true } | { type: string } | { end: true }

/**
 * The text editor over the slide: placed exactly on the drawn (and hidden) text frame of the shape
 * or cell being edited, inside the stage's scaled layer, so text lays out at the slide's own size.
 */
export function TextLayer({ geometry, target, caret, onExit }: {
  geometry: TextFrameGeometry | null
  target: TextTarget | null
  /** Read once when the editor is ready. */
  caret: { current: CaretStart | null }
  onExit: () => void
}) {
  const controller = useController()
  const spellcheck = useWorkspace((state) => state.spellcheck)
  const box = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const targetKey = target ? `${target.slideId}/${target.elementId}/${target.cell?.rowId ?? ''}/${target.cell?.colId ?? ''}` : ''
  const exit = useRef(onExit)
  exit.current = onExit

  useLayoutEffect(() => {
    const outer = box.current
    const text = frame.current
    const content = inner.current
    if (!outer || !text || !content) return
    if (!geometry) {
      outer.style.cssText = 'display:none'
      return
    }
    if (geometry.kind === 'shape') {
      outer.style.cssText = `${geometry.box};pointer-events:none;`
      text.style.cssText = `${geometry.frame};visibility:visible;pointer-events:auto;`
      content.style.cssText = geometry.inner
    } else {
      outer.style.cssText = `position:absolute;left:${geometry.left}px;top:${geometry.top}px;width:${geometry.width}px;min-height:${geometry.height}px;pointer-events:none;`
      const justify = geometry.align === 'middle' ? 'center' : geometry.align === 'bottom' ? 'flex-end' : 'flex-start'
      text.style.cssText = `position:absolute;inset:0;box-sizing:border-box;padding:${geometry.padding};display:flex;flex-direction:column;justify-content:${justify};pointer-events:auto;font-family:${geometry.font};`
      content.style.cssText = ''
    }
  }, [geometry])

  useEffect(() => {
    if (!target || !inner.current) return
    const fragment = textFragment(controller.doc, target)
    if (!fragment) return
    const editor = createSlideTextEditor({
      element: inner.current,
      fragment,
      getContext: () => controller.textContext,
      editable: controller.editable,
      spellcheck,
      ariaLabel: target.cell ? ui("Table cell text") : ui("Shape text"),
      className: 'pulpo-slide-text outline-none',
      onReady: (ready) => {
        const start = caret.current
        caret.current = null
        if (start && 'type' in start) {
          placeCaret(ready, undefined, true)
          ready.commands.insertContent(start.type)
        } else if (start && 'at' in start) placeCaret(ready, start.at)
        else placeCaret(ready, undefined, Boolean(start && 'selectAll' in start))
        controller.refreshTextFormat()
      },
      onUpdate: () => controller.textChanged(),
      onSelectionUpdate: () => controller.refreshTextFormat(),
    })
    controller.textEditor = editor
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        exit.current()
      }
    }
    editor.view.dom.addEventListener('keydown', onKeyDown)
    return () => {
      editor.view.dom.removeEventListener('keydown', onKeyDown)
      if (controller.textEditor === editor) controller.textEditor = null
      editor.destroy()
    }
    // oxlint-disable-next-line react/exhaustive-deps -- the editor lives as long as its target; spelling changes re-create it
  }, [targetKey, spellcheck])

  return (
    <div ref={box} style={{ display: 'none' }} data-text-layer="">
      <div ref={frame}>
        <div ref={inner} />
      </div>
    </div>
  )
}
