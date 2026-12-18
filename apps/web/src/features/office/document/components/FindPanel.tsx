import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useEditorState } from '@tiptap/react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ui, uit } from '@/i18n/ui'
import { clearFind, EMPTY_FIND, getFindState, replaceAll, replaceCurrent, setFind, stepFind, type FindOptions } from '../editor/find'
import type { DocumentController } from '../use-document-controller'

/** Find (⌘F) and replace (⌘⇧H): matches highlighted in the text, stepped through in order. */
export function FindPanel({ controller }: { controller: DocumentController }) {
  const { editor, find } = controller
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [options, setOptions] = useState<FindOptions>({ matchCase: false, wholeWord: false, regex: false })
  const [showReplace, setShowReplace] = useState(find.replace)
  const [replaced, setReplaced] = useState<number | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const state = useEditorState({ editor, selector: ({ editor: current }) => current ? getFindState(current) : EMPTY_FIND }) ?? EMPTY_FIND

  useLayoutEffect(() => {
    if (!find.open) return
    setShowReplace(find.replace)
    setReplaced(null)
    // The browser can update a keyboard selection a frame before ProseMirror.
    if (editor) {
      const { from, to } = editor.state.selection
      const selection = window.getSelection()
      const selected = selection?.anchorNode && editor.view.dom.contains(selection.anchorNode)
        ? selection.toString()
        : editor.state.doc.textBetween(from, to, ' ')
      if (selected && selected.length < 200 && !selected.includes('\n')) setQuery(selected)
    }
    const input = field.current
    input?.focus()
    // Wait for React to commit the selected text before selecting the input value.
    queueMicrotask(() => { if (input && document.activeElement === input) input.select() })
  }, [find.open, find.replace]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (!find.open) return
    const run = () => {
      if (editor.isDestroyed) return
      setFind(editor, query, options)
      editor.view.dom.querySelector('.pulpo-find-current')?.scrollIntoView({ block: 'center' })
    }
    if (options.regex && query) {
      const timer = window.setTimeout(run, 150)
      return () => window.clearTimeout(timer)
    }
    run()
  }, [editor, find.open, query, options])

  useEffect(() => () => { if (editor && !editor.isDestroyed) clearFind(editor) }, [editor])

  if (!find.open || !editor) return null
  const close = () => {
    clearFind(editor)
    controller.closeFind()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (event.key === 'Enter' && (event.target as HTMLElement).dataset.field === 'find') {
      event.preventDefault()
      stepFind(editor, event.shiftKey ? -1 : 1)
    } else if (event.key === 'Enter' && (event.target as HTMLElement).dataset.field === 'replace') {
      event.preventDefault()
      if (controller.canEdit) replaceCurrent(editor, replacement)
    }
  }
  const count = state.error
    ? ui("Invalid expression")
    : !query ? '' : state.matches.length ? uit`${state.current + 1} of ${state.matches.length}` : ui("No results")
  const toggle = (key: keyof FindOptions) => {
    setReplaced(null)
    setOptions((current) => ({ ...current, [key]: !current[key] }))
  }
  return (
    <div
      role="search"
      aria-label={ui("Find and replace")}
      onKeyDown={onKeyDown}
      className="absolute top-2 right-4 z-30 w-[min(24rem,calc(100%-2rem))] rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg"
    >
      <div className="flex items-center gap-1">
        <Input
          ref={field}
          data-field="find"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setReplaced(null) }}
          placeholder={ui("Find in document")}
          aria-label={ui("Find in document")}
          aria-invalid={state.error || undefined}
          className="h-8 flex-1 text-sm"
        />
        <span className="text-center text-xs text-muted-foreground tabular-nums" aria-live="polite">{count}</span>
        <Button size="icon-sm" variant="ghost" className="size-7" aria-label={ui("Previous match")} title={ui("Previous match")} disabled={!state.matches.length} onClick={() => stepFind(editor, -1)}><ChevronUp /></Button>
        <Button size="icon-sm" variant="ghost" className="size-7" aria-label={ui("Next match")} title={ui("Next match")} disabled={!state.matches.length} onClick={() => stepFind(editor, 1)}><ChevronDown /></Button>
        <Button size="icon-sm" variant="ghost" className="size-7" aria-label={ui("Close find")} title={ui("Close find")} onClick={close}><X /></Button>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-muted-foreground">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={options.matchCase} onChange={() => toggle('matchCase')} />{ui("Match case")}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={options.wholeWord} onChange={() => toggle('wholeWord')} />{ui("Whole words")}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={options.regex} onChange={() => toggle('regex')} />{ui("Regular expressions")}</label>
        {controller.canEdit && !showReplace && (
          <button type="button" className="ml-auto text-primary hover:underline" onClick={() => setShowReplace(true)}>{ui("Replace")}</button>
        )}
      </div>
      {showReplace && controller.canEdit && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-1">
          <Input
            data-field="replace"
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
            placeholder={ui("Replace with")}
            aria-label={ui("Replace with")}
            className="h-8 flex-[1_0_8rem] text-sm"
          />
          <div className="flex gap-1">
            <Button size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!state.matches.length} onClick={() => replaceCurrent(editor, replacement)}>{ui("Replace")}</Button>
            <Button size="sm" variant="outline" className="h-8 px-2 text-xs" disabled={!state.matches.length} onClick={() => setReplaced(replaceAll(editor, replacement))}>{ui("Replace all")}</Button>
          </div>
        </div>
      )}
      {replaced !== null && <p className="mt-1.5 px-1 text-xs text-muted-foreground" aria-live="polite">{replaced === 1 ? ui("Replaced 1 match.") : uit`Replaced ${replaced} matches.`}</p>}
    </div>
  )
}
