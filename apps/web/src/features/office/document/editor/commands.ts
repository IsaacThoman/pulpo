import type { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import * as Y from 'yjs'
import {
  addComment,
  createHeaderFooter,
  createNote,
  createSection,
  deleteComment,
  DEFAULT_SECTION_ID,
  editComment,
  headerFooterFragment,
  setThreadResolved,
  updateSection,
  type ResolvedSection,
  type SectionPatch,
  type SectionStart,
} from '@pulpo/office/document'
import { LOCAL_ORIGIN, newId, transactLocal, type DocumentModelSnapshot } from './model'
import { SKIP_SUGGESTING_META } from './suggesting'

/** Inserts nodes at the selection and puts the cursor after them. */
function insertBlocks(editor: Editor, content: Record<string, unknown>[]): boolean {
  return editor.chain().focus().insertContent(content).scrollIntoView().run()
}

export function insertPageBreak(editor: Editor): boolean {
  return insertBlocks(editor, [{ type: 'pageBreak' }, { type: 'paragraph' }])
}

/** The section holding a body position (by the section breaks before it). */
export function sectionAt(doc: ProseMirrorNode, pos: number): string {
  let section = DEFAULT_SECTION_ID
  doc.forEach((node, offset) => {
    if (offset >= pos) return
    if (node.type.name === 'sectionBreak' && typeof node.attrs.sectionId === 'string') section = node.attrs.sectionId
  })
  return section
}

/** Ends the section at the cursor: what follows is a new section with the same setup. */
export function insertSectionBreak(editor: Editor, ydoc: Y.Doc, model: DocumentModelSnapshot, start: SectionStart): boolean {
  const current = sectionAt(editor.state.doc, editor.state.selection.from)
  const sectionId = newId()
  transactLocal(ydoc, () => createSection(ydoc, sectionId, model.sections[current] ?? {}, { start }))
  return insertBlocks(editor, [{ type: 'sectionBreak', attrs: { sectionId } }, { type: 'paragraph' }])
}

/** Changes a section's setup, or every section's (`all`). */
export function updateSections(ydoc: Y.Doc, sectionIds: readonly string[], patch: SectionPatch): void {
  transactLocal(ydoc, () => {
    for (const id of sectionIds) updateSection(ydoc, id, patch)
  })
}

export function insertTable(editor: Editor, rows: number, cols: number): boolean {
  return editor.chain().focus().insertTable({ rows, cols, withHeaderRow: false }).scrollIntoView().run()
}

export function insertHorizontalRule(editor: Editor): boolean {
  return editor.chain().focus().setHorizontalRule().scrollIntoView().run()
}

/** Inserts or edits a link: over the selection, or as new text when nothing is selected. */
export function setLink(editor: Editor, href: string, text: string | null): boolean {
  const url = href.trim()
  if (!url) return editor.chain().focus().extendMarkRange('link').unsetLink().run()
  const normalized = /^(https?:|mailto:|tel:|#)/i.test(url) ? url : `https://${url}`
  const { empty } = editor.state.selection
  if (empty && !editor.isActive('link')) {
    const label = text?.trim() || url
    return editor.chain().focus().insertContent({ type: 'text', text: label, marks: [{ type: 'link', attrs: { href: normalized } }] }).run()
  }
  const chain = editor.chain().focus().extendMarkRange('link').setLink({ href: normalized })
  if (text !== null && text.trim() && empty) {
    // Editing an existing link's text: replace the link's range.
    return chain.command(({ tr, state }) => {
      const { from, to } = state.selection
      tr.insertText(text.trim(), from, to)
      return true
    }).run()
  }
  return chain.run()
}

export function removeLink(editor: Editor): boolean {
  return editor.chain().focus().extendMarkRange('link').unsetLink().run()
}

export function insertText(editor: Editor, text: string): boolean {
  return editor.chain().focus().insertContent({ type: 'text', text }).run()
}

export function insertEquation(editor: Editor, latex: string, display: boolean): boolean {
  if (display) return insertBlocks(editor, [{ type: 'blockMath', attrs: { latex } }])
  return editor.chain().focus().insertContent({ type: 'inlineMath', attrs: { latex } }).run()
}

/** Replaces the equation at `pos` (or removes it when empty). */
export function updateEquation(editor: Editor, pos: number, latex: string): boolean {
  const node = editor.state.doc.nodeAt(pos)
  if (!node || (node.type.name !== 'inlineMath' && node.type.name !== 'blockMath')) return false
  const tr = editor.state.tr
  if (!latex.trim()) tr.delete(pos, pos + node.nodeSize)
  else tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex })
  editor.view.dispatch(tr)
  editor.commands.focus()
  return true
}

export function insertTableOfContents(editor: Editor, options: { pageNumbers: boolean; maxLevel: number }): boolean {
  return insertBlocks(editor, [{ type: 'tableOfContents', attrs: { minLevel: 1, maxLevel: options.maxLevel, pageNumbers: options.pageNumbers, hyperlinks: true, instruction: `TOC \\o "1-${options.maxLevel}" \\h \\z \\u` } }, { type: 'paragraph' }])
}

/** Inserts a footnote reference at the cursor and creates its (empty) body; returns its id. */
export function insertFootnote(editor: Editor, ydoc: Y.Doc, kind: 'footnote' | 'endnote' = 'footnote'): string | null {
  if (!editor.isEditable) return null
  const noteId = newId()
  ydoc.transact(() => { createNote(ydoc, noteId, undefined, kind) }, LOCAL_ORIGIN)
  editor.chain().focus().insertContent({ type: 'noteRef', attrs: { noteId, kind } }).run()
  return noteId
}

/** Inserts an image node at `pos` (or the selection) and selects it. */
export function insertImageNode(editor: Editor, image: { sha256: string; width: number; height: number; alt?: string }, pos: number | null): boolean {
  const column = (editor.view.dom as HTMLElement).clientWidth - parseFloat(getComputedStyle(editor.view.dom).paddingLeft || '0') - parseFloat(getComputedStyle(editor.view.dom).paddingRight || '0')
  const max = column > 50 ? column : 624
  const scale = image.width > max ? max / image.width : 1
  const attrs = { asset: image.sha256, width: Math.round(image.width * scale), height: Math.round(image.height * scale), alt: image.alt ?? null }
  const node = editor.schema.nodes.image!.create(attrs)
  const { state } = editor
  const at = pos ?? state.selection.from
  const tr = pos === null ? state.tr.replaceSelectionWith(node) : state.tr.insert(at, node)
  const inserted = pos === null ? tr.mapping.map(state.selection.from, -1) : at
  if (tr.doc.nodeAt(inserted)?.type.name === 'image') tr.setSelection(NodeSelection.create(tr.doc, inserted))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
  return true
}

/** The image node at the selection, if one is selected. */
export function selectedImage(editor: Editor): { node: ProseMirrorNode; pos: number } | null {
  const { selection } = editor.state
  if (selection instanceof NodeSelection && selection.node.type.name === 'image') return { node: selection.node, pos: selection.from }
  return null
}

export function updateImage(editor: Editor, pos: number, attrs: Record<string, unknown>): boolean {
  const node = editor.state.doc.nodeAt(pos)
  if (!node || node.type.name !== 'image') return false
  const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs })
  tr.setSelection(NodeSelection.create(tr.doc, pos))
  editor.view.dispatch(tr)
  editor.view.focus()
  return true
}

/** The cells of the table at the selection get these attributes. */
export function setCellAttributes(editor: Editor, attrs: Record<string, unknown>): boolean {
  let chain = editor.chain().focus()
  for (const [name, value] of Object.entries(attrs)) chain = chain.setCellAttribute(name, value)
  return chain.run()
}

/** The table holding the selection. */
export function tableAtSelection(editor: Editor): { node: ProseMirrorNode; pos: number } | null {
  const { $from } = editor.state.selection
  for (let depth = $from.depth; depth > 0; depth--) {
    const node = $from.node(depth)
    if (node.type.name === 'table') return { node, pos: $from.before(depth) }
  }
  return null
}

export function setTableAttributes(editor: Editor, attrs: Record<string, unknown>): boolean {
  const table = tableAtSelection(editor)
  if (!table) return false
  editor.view.dispatch(editor.state.tr.setNodeMarkup(table.pos, undefined, { ...table.node.attrs, ...attrs }))
  return true
}

/** Gives every column of the table at the selection the same width (`total` px over all). */
export function distributeColumns(editor: Editor, total: number): boolean {
  const table = tableAtSelection(editor)
  if (!table) return false
  let columns = 0
  table.node.firstChild?.forEach((cell) => { columns += Number(cell.attrs.colspan) || 1 })
  if (!columns) return false
  const width = Math.max(24, Math.floor(total / columns))
  const tr = editor.state.tr
  table.node.descendants((cell, offset) => {
    if (cell.type.name !== 'tableCell' && cell.type.name !== 'tableHeader') return true
    const span = (cell.attrs.colspan as number) ?? 1
    tr.setNodeMarkup(table.pos + 1 + offset, undefined, { ...cell.attrs, colwidth: Array.from({ length: span }, () => width) })
    return false
  })
  editor.view.dispatch(tr)
  return true
}

/** Starts a comment thread on `from`–`to`: the thread in `docComments`, the mark on the text. */
export function createCommentThread(editor: Editor, ydoc: Y.Doc, range: { from: number; to: number }, comment: { author: string; authorId: string | null; text: string }): string | null {
  if (range.to <= range.from) return null
  const threadId = newId()
  const quote = editor.state.doc.textBetween(range.from, range.to, ' ', ' ').slice(0, 500)
  ydoc.transact(() => addComment(ydoc, { id: threadId, author: comment.author, authorId: comment.authorId, text: comment.text, createdAt: new Date().toISOString(), quote }))
  const mark = editor.schema.marks.comment!.create({ threadId })
  // Not undone with the typing around it, and never a suggestion.
  editor.view.dispatch(editor.state.tr.addMark(range.from, range.to, mark).setMeta('addToHistory', false).setMeta(SKIP_SUGGESTING_META, true))
  return threadId
}

export function replyToThread(ydoc: Y.Doc, threadId: string, comment: { author: string; authorId: string | null; text: string }): void {
  ydoc.transact(() => addComment(ydoc, { id: newId(), parentId: threadId, author: comment.author, authorId: comment.authorId, text: comment.text, createdAt: new Date().toISOString() }))
}

export function editCommentText(ydoc: Y.Doc, id: string, text: string): void {
  ydoc.transact(() => { editComment(ydoc, id, text, new Date().toISOString()) })
}

export function resolveThread(ydoc: Y.Doc, threadId: string, resolved: boolean, by: string): void {
  ydoc.transact(() => { setThreadResolved(ydoc, threadId, resolved, resolved ? by : null, resolved ? new Date().toISOString() : null) })
}

/** Deletes a comment; deleting a thread's first comment deletes the thread and its highlight. */
export function deleteCommentOrThread(editor: Editor | null, ydoc: Y.Doc, id: string, isThread: boolean): void {
  ydoc.transact(() => deleteComment(ydoc, id))
  if (!isThread || !editor) return
  const type = editor.schema.marks.comment!
  const tr = editor.state.tr
  editor.state.doc.descendants((node, pos) => {
    const mark = node.marks.find((candidate) => candidate.type === type && candidate.attrs.threadId === id)
    if (mark) tr.removeMark(pos, pos + node.nodeSize, mark)
  })
  if (tr.docChanged) editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta(SKIP_SUGGESTING_META, true))
}

/** Where each comment thread starts in the body. */
export function commentAnchors(doc: ProseMirrorNode): Map<string, { from: number; to: number }> {
  const anchors = new Map<string, { from: number; to: number }>()
  doc.descendants((node, pos) => {
    for (const mark of node.marks) {
      if (mark.type.name !== 'comment' || typeof mark.attrs.threadId !== 'string') continue
      const existing = anchors.get(mark.attrs.threadId)
      if (existing) existing.to = pos + node.nodeSize
      else anchors.set(mark.attrs.threadId, { from: pos, to: pos + node.nodeSize })
    }
    return true
  })
  return anchors
}

/** Selects a range and scrolls it into view. */
export function selectRange(editor: Editor, from: number, to: number = from): void {
  const { doc, tr } = editor.state
  const resolve = (pos: number) => doc.resolve(Math.max(0, Math.min(pos, doc.content.size)))
  tr.setSelection(TextSelection.between(resolve(from), resolve(to)))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
}

export type HeaderFooterSlot = 'headerDefault' | 'headerFirst' | 'headerEven' | 'footerDefault' | 'footerFirst' | 'footerEven'

/** Which slot of its section a page's header or footer comes from (respecting first-page and even/odd). */
export function slotFor(
  section: Pick<ResolvedSection, 'titlePage'> | null | undefined,
  kind: 'header' | 'footer',
  page: { pageInSection: number; number: number } | null | undefined,
  evenAndOdd: boolean,
): HeaderFooterSlot {
  if (section?.titlePage && (page?.pageInSection ?? 1) === 1) return `${kind}First`
  if (evenAndOdd && (page?.number ?? 1) % 2 === 0) return `${kind}Even`
  return `${kind}Default`
}

/**
 * Makes sure the page's header or footer exists for editing: an existing one, or a new body set
 * on the section (as its first-page, even, or default slot). Returns its `docHeaders` id.
 */
export function ensureHeaderFooter(ydoc: Y.Doc, sectionId: string, slot: HeaderFooterSlot, existing: string | null): string {
  if (existing && headerFooterFragment(ydoc, existing)) return existing
  const id = newId()
  transactLocal(ydoc, () => {
    createHeaderFooter(ydoc, id, slot.startsWith('header') ? 'header' : 'footer')
    updateSection(ydoc, sectionId, { [slot]: id })
  })
  return id
}

/**
 * Adds a page number field to a header or footer: into its paragraph when that is empty, else
 * as a new paragraph, aligned as asked.
 */
export function addPageNumber(ydoc: Y.Doc, storyId: string, align: 'left' | 'center' | 'right'): void {
  const fragment = headerFooterFragment(ydoc, storyId)
  if (!fragment) return
  transactLocal(ydoc, () => {
    const first = fragment.get(0)
    const empty = fragment.length === 1 && first instanceof Y.XmlElement && first.nodeName === 'paragraph' && first.length === 0
    const paragraph = empty ? first as Y.XmlElement : new Y.XmlElement('paragraph')
    if (!empty) fragment.push([paragraph])
    if (align !== 'left') paragraph.setAttribute('textAlign', align)
    const field = new Y.XmlElement('field')
    field.setAttribute('kind', 'page')
    paragraph.push([field])
  })
}

/** Ensures a header/footer slot exists and appends a page number field in one undoable local transaction. */
export function insertPageNumber(
  ydoc: Y.Doc,
  sectionId: string,
  slot: HeaderFooterSlot,
  existing: string | null,
  align: 'left' | 'center' | 'right',
): string {
  let id = existing && headerFooterFragment(ydoc, existing) ? existing : null
  transactLocal(ydoc, () => {
    if (!id) {
      id = newId()
      createHeaderFooter(ydoc, id, slot.startsWith('header') ? 'header' : 'footer')
      updateSection(ydoc, sectionId, { [slot]: id })
    }
    addPageNumber(ydoc, id, align)
  })
  return id!
}
