import { adjacentHunk, hunkAt, summarizeHunk, SUGGESTION_REVIEW_META } from '@pulpo/client-core/doc-editor'
import type { SuggestionAction, SuggestionHunk } from '@pulpo/client-core/doc-schema'
import type { Editor } from '@tiptap/core'
import { Selection, type Transaction } from '@tiptap/pm/state'
import type { EditorMessage, ReviewAction } from '../src/features/files/editor/protocol'
import type { Replica } from './runtime'

interface Open {
  editor: Editor
  stepped: { id: string; pos: number } | null
}
/** The hunk the cursor is in: the one last stepped to while the cursor stays there, else the innermost. */
function cursorHunk(current: Open, hunks: readonly SuggestionHunk[]): SuggestionHunk | null {
  const pos = current.editor.state.selection.from
  const stepped = current.stepped
  if (stepped && stepped.pos === pos) {
    const hunk = hunks.find((item) => item.id === stepped.id)
    if (hunk) return hunk
  }
  return hunkAt(hunks, pos)
}

function scrollToSelection(editor: Editor): void {
  const { node } = editor.view.domAtPos(editor.state.selection.from)
  const element = node instanceof Element ? node : node.parentElement
  element?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

export function suggestionReview({ init: { session }, post }: Replica, editor: Editor, list: () => SuggestionHunk[], resolveHunks: (tr: Transaction, match: (id: string) => boolean, action: SuggestionAction) => Transaction) {
  const current = { editor, stepped: null, suggestions: '', hunkIds: list().map((item) => item.id).join(',') } as Open & { suggestions: string; hunkIds: string }
  const activeStyle = document.getElementById('active-suggestion')!
  function report() {
    const hunks = list()
    const active = cursorHunk(current, hunks)
    activeStyle.textContent = active
      ? `.pulpo-doc-editor [data-suggestion-id="${active.id.replace(/[^\w-]/g, '')}"] { outline: 1.5px solid var(--pulpo-suggestion-focus); outline-offset: 1px; border-radius: 2px; }`
      : ''
    const message: EditorMessage = {
      type: 'suggestions',
      session,
      count: hunks.length,
      index: active ? hunks.indexOf(active) : null,
      active: active ? { id: active.id, changeId: active.changeId, summary: summarizeHunk(active) } : null,
    }
    const key = JSON.stringify(message)
    if (key !== current.suggestions) {
      current.suggestions = key
      post(message)
    }
    // Undo, redo, and typing can also resolve suggestions without a review button.
    const ids = hunks.map((hunk) => hunk.id).join(',')
    if (ids !== current.hunkIds) {
      current.hunkIds = ids
      post({ type: 'resolved', session })
    }
  }

  function review(action: ReviewAction): void {
    const hunks = list()
    const active = cursorHunk(current, hunks)
    if (action === 'next' || action === 'previous') {
      const target = adjacentHunk(hunks, editor.state.selection.from, active?.id ?? null, action === 'next' ? 1 : -1)
      if (!target) return
      const { tr } = editor.state
      const selection = Selection.near(tr.doc.resolve(target.from))
      current.stepped = { id: target.id, pos: selection.from }
      editor.view.dispatch(tr.setSelection(selection))
      scrollToSelection(editor)
      return
    }
    if (!editor.isEditable) return
    const resolve: SuggestionAction = action === 'accept' || action === 'acceptAll' ? 'accept' : 'reject'
    const all = action === 'acceptAll' || action === 'rejectAll'
    if (!all && !active) return
    // Through the editor's own transaction, so its undo covers the review.
    const tr = resolveHunks(editor.state.tr.setMeta(SUGGESTION_REVIEW_META, true), (id) => all || id === active!.id, resolve)
    if (tr.docChanged) editor.view.dispatch(tr)
  }

  return { report, review }
}
