import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import * as Y from 'yjs'
import { paragraphText } from '@pulpo/office/presentation'
import { ui } from '@/i18n/ui'
import { useController, useDeck, useWorkspace } from '../hooks'
import { slideMap, textFragment } from '../model/ops'
import { createSlideTextEditor } from '../text/editor'

/**
 * The current slide's speaker notes, under the stage. Edited as plain text bound to the slide's
 * notes (collaborators type into the same notes); undo is the editor's shared history. Viewers
 * see the notes as text.
 */
export function NotesPane({ editable }: { editable: boolean }) {
  return editable ? <NotesEditor /> : <NotesText />
}

function NotesText() {
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const notes = (deck.slides.find((slide) => slide.id === slideId)?.notes?.paragraphs ?? []).map((paragraph) => paragraphText(paragraph)).join('\n').trim()
  return (
    <div className="h-full min-h-0 overflow-y-auto bg-background px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap" data-region="notes" data-notes-pane="" aria-label={ui("Speaker notes")}>
      {notes || <span className="text-muted-foreground">{ui("No speaker notes")}</span>}
    </div>
  )
}

function NotesEditor() {
  const controller = useController()
  const slideId = useWorkspace((state) => state.slideId)
  const spellcheck = useWorkspace((state) => state.spellcheck)
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<Editor | null>(null)
  const focusWhenReady = useRef(false)
  const [empty, setEmpty] = useState(true)
  const [mounted, setMounted] = useState(false)
  // Bumped when the slide gets notes (here on first click, or from a collaborator).
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    const element = host.current
    const slide = slideId ? slideMap(controller.doc, slideId) : null
    if (!element || !slideId || !slide) return
    const fragment = textFragment(controller.doc, { slideId, notes: true }, { create: false })
    if (!fragment) {
      setEmpty(true)
      const onChange = (event: Y.YMapEvent<unknown>) => { if (event.keysChanged.has('notes')) setGeneration((value) => value + 1) }
      slide.observe(onChange)
      return () => slide.unobserve(onChange)
    }
    const created = createSlideTextEditor({
      element,
      fragment,
      getContext: () => null,
      editable: true,
      spellcheck,
      ariaLabel: ui("Speaker notes"),
      className: 'pulpo-notes min-h-full px-4 py-3 text-sm leading-relaxed outline-none [&_p]:m-0',
      onReady: (ready) => {
        setEmpty(ready.isEmpty)
        if (focusWhenReady.current) {
          focusWhenReady.current = false
          ready.commands.focus('end')
        }
      },
      onUpdate: (current) => setEmpty(current.isEmpty),
    })
    editor.current = created
    setMounted(true)
    const onFocus = () => {
      if (controller.state.getState().editing) controller.endEditing()
      controller.state.setState({ focus: 'notes' })
    }
    created.view.dom.addEventListener('focus', onFocus)
    return () => {
      created.view.dom.removeEventListener('focus', onFocus)
      created.destroy()
      editor.current = null
      setMounted(false)
    }
  }, [controller, slideId, spellcheck, generation])

  const focus = () => {
    if (editor.current) {
      if (!editor.current.isFocused) editor.current.commands.focus()
      return
    }
    if (!slideId) return
    focusWhenReady.current = true
    textFragment(controller.doc, { slideId, notes: true })
  }

  return (
    <div className="relative h-full min-h-0 overflow-y-auto bg-background" data-region="notes" data-notes-pane="">
      {empty && (
        <div aria-hidden="true" className="pointer-events-none absolute top-3 left-4 text-sm text-muted-foreground">
          {ui("Click to add speaker notes")}
        </div>
      )}
      <div
        ref={host}
        className="h-full"
        tabIndex={mounted ? undefined : 0}
        role={mounted ? undefined : 'button'}
        aria-label={mounted ? undefined : ui("Speaker notes")}
        onClick={focus}
        onKeyDown={(event) => { if (!editor.current && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); focus() } }}
      />
    </div>
  )
}
