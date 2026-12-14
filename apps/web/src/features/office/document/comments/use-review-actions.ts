import { ui } from '@/i18n/ui'
import type { DocumentComment } from '@pulpo/office/document'
import { SUGGESTION_REVIEW_META } from '@pulpo/client-core/doc-editor'
import { createCommentThread, deleteCommentOrThread, editCommentText, replyToThread, resolveThread } from '../editor/commands'
import { commentDraftRange } from '../editor/extensions'
import { resolveDocumentSuggestions, type DocumentSuggestion } from '../editor/suggesting'
import type { DocumentController } from '../use-document-controller'
import type { ThreadActions } from './ReviewCards'

export interface ReviewActions {
  threadActions: ThreadActions
  /** Posts the comment being written on its (mapped) range. */
  submitDraft: (text: string) => void
  resolveSuggestion: (suggestion: DocumentSuggestion, action: 'accept' | 'reject') => void
}

/** What the cards do: comments write to `docComments`, suggestions resolve in the body. */
export function useReviewActions(controller: DocumentController): ReviewActions {
  const { runtime, options } = controller
  const author = { author: options.user.name, authorId: options.user.id }
  const threadActions: ThreadActions = {
    reply: (threadId, text) => { if (runtime) replyToThread(runtime.doc, threadId, { ...author, text }) },
    edit: (commentId, text) => { if (runtime) editCommentText(runtime.doc, commentId, text) },
    remove: (comment: DocumentComment, isThread: boolean) => {
      if (!runtime) return
      deleteCommentOrThread(runtime.editor, runtime.doc, comment.id, isThread)
      if (isThread && controller.activeThread === comment.id) controller.setActiveThread(null)
    },
    resolve: (threadId, resolved) => {
      if (!runtime) return
      resolveThread(runtime.doc, threadId, resolved, options.user.name)
      if (resolved) controller.setActiveThread(null)
    },
  }
  const submitDraft = (text: string) => {
    if (!runtime) return
    const range = commentDraftRange(runtime.editor.state)
    if (!range) {
      controller.cancelComment()
      options.onError(ui("Select some text to comment on."))
      return
    }
    const threadId = createCommentThread(runtime.editor, runtime.doc, range, { ...author, text })
    controller.cancelComment()
    if (threadId) controller.setActiveThread(threadId)
  }
  const resolveSuggestion = (suggestion: DocumentSuggestion, action: 'accept' | 'reject') => {
    if (!runtime) return
    const { editor } = runtime
    const tr = resolveDocumentSuggestions(editor.state.tr, editor.schema, (id) => id === suggestion.id, action)
    if (tr.docChanged) {
      editor.view.dispatch(tr.setMeta(SUGGESTION_REVIEW_META, true))
      editor.view.focus()
    }
  }
  return { threadActions, submitDraft, resolveSuggestion }
}
