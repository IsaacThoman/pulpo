/*
 * The document editor that runs inside the app's web view. It renders a replica of the
 * document the app owns, with the same schema, suggestion rules, and toolbar commands as the
 * web editor, and reports edits, formatting, and suggestions back. It has no network access:
 * everything it knows arrives through the bridge (see src/features/files/editor/protocol.ts).
 */
import { createEditorExtensions, docSuggestions, formattingState, isFormatCommand, runFormatCommand } from '@pulpo/client-core/doc-editor'
import { DOC_SCHEMA_VERSION, resolveSuggestions, ydocToMarkdown } from '@pulpo/client-core/doc-schema'
import { Editor } from '@tiptap/core'
import { root, runPage } from './runtime'
import { suggestionReview } from './review'
import './editor.css'

runPage('markdown', DOC_SCHEMA_VERSION, (replica) => {
  const { doc, awareness, init: message, post } = replica
  const { session } = message
  const editor = new Editor({
    element: root,
    editable: message.editable,
    extensions: createEditorExtensions({ doc, awareness, user: message.user, placeholder: message.placeholder }),
    editorProps: {
      attributes: { class: 'pulpo-doc-editor', 'aria-label': 'Document', autocapitalize: 'sentences' },
      handleClickOn: (_view, _pos, _node, _nodePos, event) => {
        const link = (event.target as Element | null)?.closest?.('a[href]')
        if (!link || editor.isEditable) return false
        post({ type: 'link', session, href: link.getAttribute('href')! })
        event.preventDefault()
        return true
      },
    },
  })
  const suggestions = suggestionReview(replica, editor, () => docSuggestions(editor.state.doc),
    (tr, match, action) => resolveSuggestions(tr, (ref) => match(ref.id), action))
  function report() {
    replica.state({ kind: 'markdown', ...formattingState(editor) }, editor.isFocused)
    suggestions.report()
  }
  editor.on('transaction', report).on('focus', report).on('blur', report)
  report()
  return {
    destroy: () => editor.destroy(),
    receive(event) {
      switch (event.type) {
        case 'editable': editor.setEditable(event.editable); report(); break
        case 'command':
          if (editor.isEditable && isFormatCommand(event.command)) runFormatCommand(editor, event.command, { href: event.args?.value })
          break
        case 'review': suggestions.review(event.action); break
        case 'focus': editor.commands.focus(event.at ?? null, { scrollIntoView: true }); break
        case 'blur': editor.commands.blur(); break
        case 'export':
          post({ type: 'export', session, requestId: event.requestId, data: event.format === 'md' ? ydocToMarkdown(doc, 'base') : editor.getText() })
      }
    },
  }
})
