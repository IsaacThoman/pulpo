import { Editor } from '@tiptap/core'
import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { Placeholder } from '@tiptap/extensions'
import { SuggestionTyping } from '@pulpo/client-core/doc-editor'
import { createDocumentExtensions, DOCUMENT_LAYOUT, DOCUMENT_ROOTS, documentToText } from '@pulpo/office/document'
import * as commands from '../../web/src/features/office/document/editor/commands'
import * as format from '../../web/src/features/office/document/editor/formatting'
import * as find from '../../web/src/features/office/document/editor/find'
import { DocumentLists, MODEL_CHANGED_META, toggleList } from '../../web/src/features/office/document/editor/lists'
import { DocumentModelStore, newId } from '../../web/src/features/office/document/editor/model'
import { DocumentPagination, PageLayoutStore } from '../../web/src/features/office/document/editor/pagination'
import { documentStyleCss } from '../../web/src/features/office/document/editor/style-css'
import { DocumentSuggesting, documentSuggestions, resolveDocumentSuggestions } from '../../web/src/features/office/document/editor/suggesting'
import { root, runPage } from './runtime'
import { suggestionReview } from './review'
import '../../web/src/features/office/document/document-editor.css'
import './document.css'

runPage('document', DOCUMENT_LAYOUT.schemaVersion, (replica) => {
  const { doc, awareness, init, post } = replica
  const model = new DocumentModelStore(doc)
  const pages = new PageLayoutStore()
  const style = document.createElement('style')
  const paper = document.createElement('div')
  const content = document.createElement('div')
  root.className = 'pulpo-doc-stage'
  root.append(style, paper, content)
  let suggesting = false
  let print = false
  const author = { name: init.user.name, changeId: newId() }
  const editor = new Editor({
    element: content,
    editable: init.editable,
    extensions: [
      ...createDocumentExtensions(),
      Collaboration.configure({ document: doc, field: DOCUMENT_ROOTS.body }),
      CollaborationCaret.configure({ provider: { awareness }, user: init.user }),
      SuggestionTyping,
      DocumentSuggesting.configure({ enabled: () => suggesting, author: () => author, newId }),
      DocumentLists.configure({ getModel: model.getSnapshot, labels: () => ({ checked: 'Checked', unchecked: 'Unchecked' }) }),
      DocumentPagination.configure({ getModel: model.getSnapshot, store: pages, pageless: () => !print }),
      find.DocumentFind,
      Placeholder.configure({ placeholder: init.placeholder }),
    ],
    editorProps: {
      attributes: { class: 'pulpo-document-body pulpo-doc-editor', 'aria-label': 'Document', autocapitalize: 'sentences' },
      handleClick(_view, _pos, event) {
        const link = (event.target as Element)?.closest('a[href]')
        if (!link) return false
        event.preventDefault()
        if (!init.editable) post({ type: 'link', session: init.session, href: link.getAttribute('href')! })
        return true
      },
    },
  })
  // TipTap installs extension node views after editorProps. Keep those and
  // resolve only image nodes through the authenticated native bridge.
  editor.view.setProps({
    nodeViews: {
      ...editor.view.props.nodeViews,
      image(node) {
        const img = document.createElement('img')
        img.alt = node.attrs.alt || 'Image'
        if (node.attrs.width) img.width = node.attrs.width
        void replica.asset(node.attrs.asset).then((url) => { img.src = url }).catch(() => { img.alt = 'Image unavailable' })
        img.onload = () => pages.relayout()
        return { dom: img }
      },
    },
  })
  const suggestions = suggestionReview(replica, editor, () => documentSuggestions(editor.state.doc),
    (tr, match, action) => resolveDocumentSuggestions(tr, editor.schema, match, action))
  function layout() {
    const page = pages.layout
    root.toggleAttribute('data-pageless', !print)
    if (!page || !print) {
      paper.replaceChildren()
      root.removeAttribute('style')
      content.removeAttribute('style')
      pages.zoom = 1
      return
    }
    pages.zoom = Math.min(1, (window.innerWidth - 16) / page.columnWidth)
    root.style.cssText = `width:${page.columnWidth}px;min-height:${page.height}px;zoom:${pages.zoom}`
    content.style.cssText = `margin:0 ${page.insetRight}px 0 ${page.insetLeft}px`
    paper.replaceChildren(...page.pages.map((item) => {
      const sheet = document.createElement('div')
      sheet.className = 'pulpo-doc-page'
      sheet.style.cssText = `top:${item.top}px;left:${item.left}px;width:${item.width}px;height:${item.height}px`
      return sheet
    }))
  }
  function report() {
    const snapshot = model.getSnapshot()
    const state = format.formattingState(editor, snapshot)
    const active = ['bold', 'italic', 'strike', 'underline', 'subscript', 'superscript'].filter((key) => editor.isActive(key))
    active.push(state.align)
    if (state.listKind) active.push(state.listKind)
    if (state.link) active.push('link')
    const disabled = [...(editor.can().undo() ? [] : ['undo']), ...(editor.can().redo() ? [] : ['redo'])]
    replica.state({
      kind: 'document', active, disabled, editable: editor.isEditable, linkHref: state.link, suggesting, print,
      comments: [...snapshot.comments], fontFamily: state.fontFamily, fontSize: state.fontSize, styleId: state.styleId,
      matches: find.getFindState(editor).matches.length, wordCount: editor.getText().match(/\S+/g)?.length ?? 0,
    }, editor.isFocused)
    suggestions.report()
  }
  function refresh() {
    style.textContent = documentStyleCss(model.getSnapshot().styles, '.pulpo-document-body')
    editor.view.dispatch(editor.state.tr.setMeta(MODEL_CHANGED_META, true).setMeta('addToHistory', false))
    pages.relayout()
  }
  model.subscribe(refresh)
  const stopLayout = pages.subscribe(layout)
  window.addEventListener('resize', layout)
  editor.on('transaction', report).on('focus', report).on('blur', report)
  layout()
  refresh()
  report()
  return {
    destroy() {
      stopLayout()
      window.removeEventListener('resize', layout)
      editor.destroy()
      model.destroy()
    },
    receive(event) {
      switch (event.type) {
        case 'editable': editor.setEditable(event.editable); report(); return
        case 'review': suggestions.review(event.action); return
        case 'focus': editor.commands.focus(event.at ?? null); return
        case 'blur': editor.commands.blur(); return
        case 'export': post({ type: 'export', session: init.session, requestId: event.requestId, data: documentToText(doc, { plain: event.format === 'txt' }) }); return
        case 'command': break
        default: return
      }
      const { command, args } = event
      const value = args?.value ?? ''
      const id = args?.id ?? ''
      if (command === 'print') { print = !print; layout(); refresh(); return }
      if (command === 'find') { find.setFind(editor, value, find.EMPTY_FIND.options); return }
      if (command === 'next') { find.stepFind(editor, 1); return }
      if (command === 'clearFind') { find.clearFind(editor); return }
      if (command === 'jump') {
        const anchor = commands.commentAnchors(editor.state.doc).get(id)
        if (anchor) commands.selectRange(editor, anchor.from, anchor.to)
        return
      }
      if (!init.editable) return
      const comment = { author: author.name, authorId: null, text: value }
      const snapshot = model.getSnapshot()
      switch (command) {
        case 'undo': editor.commands.undo(); break
        case 'redo': editor.commands.redo(); break
        case 'suggest': suggesting = !suggesting; report(); break
        case 'replace': find.replaceCurrent(editor, value); break
        case 'replaceAll': find.replaceAll(editor, value); break
        case 'bold': case 'italic': case 'strike': case 'underline': case 'superscript': case 'subscript':
          editor.chain().focus().toggleMark(command).run(); break
        case 'fontSize': format.setRunStyle(editor, { fontSize: Number(value) }); break
        case 'fontFamily': case 'color': format.setRunStyle(editor, { [command]: value }); break
        case 'highlight': format.setHighlight(editor, value || null); break
        case 'style': format.setParagraphStyle(editor, value); break
        case 'clear': format.clearFormatting(editor); break
        case 'left': case 'center': case 'right': case 'justify': format.setTextAlign(editor, command); break
        case 'spacing': format.setLineSpacing(editor, Number(value)); break
        case 'paragraphSpace': format.setParagraphSpacing(editor, { after: Number(value) }); break
        case 'bullet': case 'numbered': case 'checklist': toggleList(editor, doc, snapshot, command); break
        case 'indent': case 'outdent': format.changeIndent(editor, snapshot, command === 'indent' ? 1 : -1); break
        case 'image': if (args?.image) commands.insertImageNode(editor, args.image, null); break
        case 'table': commands.insertTable(editor, 3, 3); break
        case 'link': if (value) commands.setLink(editor, value, null); else commands.removeLink(editor); break
        case 'pageBreak': commands.insertPageBreak(editor); break
        case 'comment':
          if (!commands.createCommentThread(editor, doc, editor.state.selection, comment)) replica.notice('Select some text to comment on first.')
          break
        case 'reply': commands.replyToThread(doc, id, comment); break
        case 'resolve': commands.resolveThread(doc, id, value === 'true', author.name); break
      }
    },
  }
})
