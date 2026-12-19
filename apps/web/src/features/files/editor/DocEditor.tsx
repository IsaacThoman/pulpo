import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createEditorExtensions, formattingState, runFormatCommand, sameFormattingState, type FormatCommand } from '@pulpo/client-core/doc-editor'
import { parseBlockSuggestion, SUGGESTION_BLOCK_ATTR, suggestionFromMark } from '@pulpo/client-core/doc-schema'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { EditorContent, Extension, useEditor, useEditorState, type Editor } from '@tiptap/react'
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Mic,
  Minus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  Undo2,
} from 'lucide-react'
import { useTranslation } from '@/i18n/useAppTranslation'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { DictationKeys, dictationShortcut, useDocDictation, type DocDictation } from './doc-dictation'
import { DocDictationBar } from './DocDictationBar'
import { sessionColor, sessionLabel } from './presence'
import { revealSuggestion } from './suggestion-layout'
import { SuggestionReviewKeys, useSuggestionReview } from './suggestion-review'
import { SuggestionBar, SuggestionCard } from './SuggestionReview'
import type { DocSession } from './use-doc-session'
import './doc-editor.css'

function ToolbarButton({ label, shortcut, active, disabled, onClick, children }: {
  label: string
  shortcut?: { label: string; aria: string }
  active?: boolean
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-keyshortcuts={shortcut?.aria}
      title={shortcut ? `${label} (${shortcut.label})` : label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={cn(
        'grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40',
        active && 'bg-accent text-foreground',
      )}
    >
      {children}
    </button>
  )
}

/** Toolbar buttons that turn a format on and off, announced as pressed or not. */
const TOGGLE_COMMANDS = new Set<FormatCommand>([
  'heading1', 'heading2', 'heading3', 'bold', 'italic', 'strike', 'code', 'link',
  'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock',
])

function DocToolbar({ editor }: { editor: Editor }) {
  const state = useEditorState({
    editor,
    selector: ({ editor: current }) => formattingState(current),
    equalityFn: (left, right) => right !== null && sameFormattingState(left, right),
  })
  const run = (command: FormatCommand) => runFormatCommand(editor, command)
  const setLink = () => {
    const href = window.prompt(ui("Link URL"), state.linkHref ?? 'https://')
    if (href !== null) runFormatCommand(editor, 'link', { href })
  }
  const button = (command: FormatCommand, label: string, icon: ReactNode, onClick = () => { run(command) }) => (
    <ToolbarButton
      label={label}
      // Actions (undo, insert a table, …) are not toggles; only formats report being on.
      active={TOGGLE_COMMANDS.has(command) ? state.active.includes(command) : undefined}
      disabled={state.disabled.includes(command)}
      onClick={onClick}
    >
      {icon}
    </ToolbarButton>
  )
  return (
    <div role="toolbar" aria-label={ui("Formatting")} className="flex flex-wrap items-center gap-0.5">
      {button('undo', ui("Undo"), <Undo2 className="size-4" />)}
      {button('redo', ui("Redo"), <Redo2 className="size-4" />)}
      <span className="mx-1 h-5 w-px bg-border" />
      {button('heading1', ui("Heading 1"), <Heading1 className="size-4" />)}
      {button('heading2', ui("Heading 2"), <Heading2 className="size-4" />)}
      {button('heading3', ui("Heading 3"), <Heading3 className="size-4" />)}
      <span className="mx-1 h-5 w-px bg-border" />
      {button('bold', ui("Bold"), <Bold className="size-4" />)}
      {button('italic', ui("Italic"), <Italic className="size-4" />)}
      {button('strike', ui("Strikethrough"), <Strikethrough className="size-4" />)}
      {button('code', ui("Inline code"), <Code className="size-4" />)}
      {button('link', ui("Link"), <Link2 className="size-4" />, setLink)}
      <span className="mx-1 h-5 w-px bg-border" />
      {button('bulletList', ui("Bulleted list"), <List className="size-4" />)}
      {button('orderedList', ui("Numbered list"), <ListOrdered className="size-4" />)}
      {button('taskList', ui("Checklist"), <ListChecks className="size-4" />)}
      {button('blockquote', ui("Quote"), <Quote className="size-4" />)}
      {button('codeBlock', ui("Code block"), <SquareCode className="size-4" />)}
      {button('table', ui("Table"), <Table className="size-4" />)}
      {button('divider', ui("Divider"), <Minus className="size-4" />)}
    </div>
  )
}

/** Pinned after the formatting buttons, where Word keeps Dictate. Red while it is listening; pressing it again finishes. */
function DictateButton({ dictation, editable }: { dictation: DocDictation; editable: boolean }) {
  const { t } = useTranslation()
  const { phase } = dictation.recorder
  return (
    <ToolbarButton
      // A toggle keeps its name; being pressed says it is on.
      label={t('chat.dictate')}
      shortcut={dictationShortcut()}
      active={phase !== 'idle'}
      // Waiting for the microphone or the transcript, the floating bar can still cancel.
      disabled={!editable || (phase !== 'idle' && phase !== 'recording')}
      onClick={dictation.toggle}
    >
      <Mic className={cn('size-4', phase === 'recording' && 'text-red-600 dark:text-red-400')} />
    </ToolbarButton>
  )
}

const activeSuggestionPluginKey = new PluginKey<{ id: string | null; decorations: DecorationSet }>('activeSuggestionHighlight')

function buildActiveSuggestionDecorations(doc: ProseMirrorNode, activeId: string | null): DecorationSet {
  if (!activeId) return DecorationSet.empty
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    const blockRef = parseBlockSuggestion(node.attrs[SUGGESTION_BLOCK_ATTR])
    if (blockRef?.id === activeId) {
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { 'data-active-suggestion': '' }))
    }
    if (node.isInline) {
      for (let i = 0; i < node.marks.length; i += 1) {
        const ref = suggestionFromMark(node.marks[i]!)
        if (ref?.id === activeId) {
          decorations.push(Decoration.inline(pos, pos + node.nodeSize, { 'data-active-suggestion': '' }))
          break
        }
      }
    }
  })
  return decorations.length ? DecorationSet.create(doc, decorations) : DecorationSet.empty
}

/** Highlights the focused/hovered suggestion hunk via ProseMirror decorations (no dynamic `<style>` injection). */
const ActiveSuggestionHighlight = Extension.create({
  name: 'activeSuggestionHighlight',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: activeSuggestionPluginKey,
      state: {
        init: () => ({ id: null as string | null, decorations: DecorationSet.empty }),
        apply(tr, prev, _oldState, newState) {
          const nextId = tr.getMeta(activeSuggestionPluginKey) as string | null | undefined
          if (nextId !== undefined) {
            if (nextId === prev.id && !tr.docChanged) return prev
            return { id: nextId, decorations: buildActiveSuggestionDecorations(newState.doc, nextId) }
          }
          if (tr.docChanged && prev.id) {
            return { id: prev.id, decorations: buildActiveSuggestionDecorations(newState.doc, prev.id) }
          }
          return prev
        },
      },
      props: {
        decorations(state) {
          return activeSuggestionPluginKey.getState(state)?.decorations ?? DecorationSet.empty
        },
      },
    })]
  },
})

function DocEditorView({ editor, editable, dictationEnabled, width, toolbarSlot, onSuggestionsResolved }: {
  editor: Editor
  /** Viewers who cannot edit still see suggestions, without the actions. */
  editable: boolean
  dictationEnabled: boolean
  width: 'narrow' | 'wide' | 'fill'
  toolbarSlot?: ReactNode
  onSuggestionsResolved?: () => void
}) {
  const review = useSuggestionReview(editor, onSuggestionsResolved)
  const dictation = useDocDictation(editor, editable, dictationEnabled)
  const header = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const active = review.active
  const activeId = active?.id ?? null

  useLayoutEffect(() => {
    if (editor.isDestroyed) return
    const current = activeSuggestionPluginKey.getState(editor.state)?.id ?? null
    if (current === activeId) return
    editor.view.dispatch(
      editor.state.tr
        .setMeta(activeSuggestionPluginKey, activeId)
        .setMeta('addToHistory', false),
    )
  }, [activeId, editor])

  const step = (direction: 1 | -1) => {
    const target = review.go(direction)
    if (target) revealSuggestion(editor.view, target, header.current)
  }
  return (
    // At least as tall as the view, so the dictation bar floats at its bottom under a short document.
    <div className="flex min-h-full flex-1 flex-col" onKeyDown={(event) => { review.onKeyDown(event); dictation.onKeyDown(event) }}>
      <div ref={header} className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-1.5 backdrop-blur sm:px-6">
        <div className="min-w-0 flex-1 overflow-x-auto"><DocToolbar editor={editor} /></div>
        {dictation.enabled && <DictateButton dictation={dictation} editable={editable} />}
        {toolbarSlot}
        {review.hunks.length > 0 && (
          <div className="basis-full border-t pt-1.5">
            <SuggestionBar
              hunks={review.hunks}
              active={active}
              editable={editable}
              onStep={step}
              onResolveAll={(action) => review.resolve(() => true, action)}
            />
          </div>
        )}
      </div>
      {/* Match the chat column so documents read at the same width as conversations. */}
      <div className={cn(
        'mx-auto w-full flex-1',
        width === 'fill' ? 'px-5 py-5' : 'px-4 py-8 sm:px-6',
        width === 'wide' && 'max-w-[min(100%,90rem)]',
        width === 'narrow' && 'max-w-5xl',
      )}>
        {/* Its own stacking context, so the suggestion card stays under the sticky toolbar. */}
        <div
          ref={content}
          className="relative isolate [&_.pulpo-doc-editor_[data-active-suggestion]]:rounded-[2px] [&_.pulpo-doc-editor_[data-active-suggestion]]:outline-[1.5px] [&_.pulpo-doc-editor_[data-active-suggestion]]:outline-solid [&_.pulpo-doc-editor_[data-active-suggestion]]:outline-[var(--pulpo-suggestion-focus)] [&_.pulpo-doc-editor_[data-active-suggestion]]:outline-offset-[1px]"
        >
          <EditorContent editor={editor} />
          {active && (
            <SuggestionCard
              key={active.id}
              editor={editor}
              hunk={active}
              anchor={review.anchor}
              editable={editable}
              container={content}
              onResolve={(action) => review.resolve((ref) => ref.id === active.id, action)}
              onPointerEnter={review.keepHover}
              onPointerLeave={review.releaseHover}
            />
          )}
        </div>
      </div>
      {dictation.enabled && <DocDictationBar dictation={dictation} />}
    </div>
  )
}

export function DocEditor({ session, editable, dictation = false, width = 'narrow', toolbarSlot, onSuggestionsResolved }: {
  session: DocSession
  editable: boolean
  /** Offers Pulpo dictation, when the administrator has enabled it. */
  dictation?: boolean
  /** `narrow` and `wide` follow the chat width preference (64rem or 90rem); `fill` uses the side panel's width. */
  width?: 'narrow' | 'wide' | 'fill'
  /** Rendered next to the toolbar, e.g. presence and sync status. */
  toolbarSlot?: ReactNode
  /** Called after this editor accepted or rejected suggestions, e.g. to refresh replies' change lists. */
  onSuggestionsResolved?: () => void
}) {
  const editor = useEditor({
    extensions: [
      ...createEditorExtensions({
        doc: session.doc,
        awareness: session.provider.awareness,
        user: { name: sessionLabel(), color: sessionColor(session.doc.clientID) },
        placeholder: ui("Start writing…"),
      }),
      SuggestionReviewKeys,
      ActiveSuggestionHighlight,
      DictationKeys,
    ],
    editable,
    editorProps: {
      attributes: { class: 'pulpo-doc-editor', 'aria-label': ui("Document") },
    },
  }, [session])

  useEffect(() => {
    if (editor && editor.isEditable !== editable) editor.setEditable(editable)
  }, [editor, editable])

  if (!editor) return null
  return <DocEditorView editor={editor} editable={editable} dictationEnabled={dictation} width={width} toolbarSlot={toolbarSlot} onSuggestionsResolved={onSuggestionsResolved} />
}
