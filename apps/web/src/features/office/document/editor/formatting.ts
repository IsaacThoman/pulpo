import type { Editor } from '@tiptap/core'
import type { Mark as ProseMirrorMark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import {
  DEFAULT_PARAGRAPH_STYLE_ID,
  effectiveParagraphProps,
  effectiveRunProps,
  listLevelKind,
  listMembership,
  resolveParagraphStyle,
  styleListLookup,
  updateStyle,
  type LineSpacingRule,
  type ListKind,
  type RunProps,
  type TextAlign,
} from '@pulpo/office/document'
import type * as Y from 'yjs'
import { changeListLevel, selectedParagraphs, type ParagraphAt } from './lists'
import { transactLocal, type DocumentModelSnapshot } from './model'

/** Marks that are formatting (what "Clear formatting" and the format painter touch). */
export const FORMAT_MARKS = ['bold', 'italic', 'underline', 'strike', 'subscript', 'superscript', 'textStyle', 'highlight'] as const

/** Paragraph attributes that are direct formatting (not identity, list membership, or suggestions). */
export const PARAGRAPH_FORMAT_ATTRS = [
  'textAlign', 'indentLeft', 'indentRight', 'indentFirstLine', 'spaceBefore', 'spaceAfter', 'lineSpacing', 'lineSpacingRule',
  'shading', 'borders', 'keepWithNext', 'keepLines', 'pageBreakBefore', 'contextualSpacing', 'dir',
] as const

export interface FormattingState {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  subscript: boolean
  superscript: boolean
  link: string | null
  /** Null when the selection mixes values. */
  fontFamily: string | null
  fontSize: number | null
  color: string | null
  highlight: string | null
  caps: 'all' | 'small' | null
  styleId: string
  align: TextAlign
  lineSpacing: number
  lineSpacingRule: LineSpacingRule
  spaceBefore: number
  spaceAfter: number
  listKind: ListKind | null
  inTable: boolean
  inList: boolean
  imageSelected: boolean
  hasSelection: boolean
  /** Where the cursor is: the body, or not editable text at all. */
  textblock: boolean
}

function marksAt(state: EditorState): readonly ProseMirrorMark[] {
  const { selection, storedMarks } = state
  if (storedMarks) return storedMarks
  if (selection.empty) return selection.$from.marks()
  // The first character of the selection decides, as in Word.
  const after = selection.$from.nodeAfter
  return after?.isText ? after.marks : selection.$from.marks()
}

/** Every distinct value of `read` over the selected text (up to a limit), to detect a mix. */
function distinctOverSelection<T>(state: EditorState, model: DocumentModelSnapshot, read: (run: RunProps) => T): Set<T> {
  const values = new Set<T>()
  const { from, to, empty } = state.selection
  if (empty) return values
  let visited = 0
  state.doc.nodesBetween(from, to, (node, _pos, parent) => {
    if (visited > 400 || values.size > 1) return false
    if (node.isText) {
      visited++
      values.add(read(effectiveRunProps(model.styles, parent?.attrs.styleId as string | null, node.marks)))
    }
    return true
  })
  return values
}

/** The toolbar's view of the selection. */
export function formattingState(editor: Editor, model: DocumentModelSnapshot): FormattingState {
  const { state } = editor
  const { $from } = state.selection
  const paragraph = paragraphAtCursor(state)
  const styleId = typeof paragraph?.attrs.styleId === 'string' && model.styles.styles[paragraph.attrs.styleId] ? paragraph.attrs.styleId : DEFAULT_PARAGRAPH_STYLE_ID
  const marks = marksAt(state)
  const run = effectiveRunProps(model.styles, styleId, marks)
  const props = effectiveParagraphProps(model.styles, paragraph?.attrs ?? {})
  const has = (name: string) => marks.some((mark) => mark.type.name === name)
  const families = distinctOverSelection(state, model, (value) => value.fontFamily ?? null)
  const sizes = distinctOverSelection(state, model, (value) => value.fontSize ?? null)
  const membership = paragraph ? listMembership(paragraph.attrs, styleListLookup(model.styles)) : null
  const link = marks.find((mark) => mark.type.name === 'link')
  let inTable = false
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.spec.tableRole === 'cell' || $from.node(depth).type.spec.tableRole === 'header_cell') inTable = true
  const selectedNode = (state.selection as { node?: ProseMirrorNode }).node
  return {
    bold: run.bold === true,
    italic: run.italic === true,
    underline: Boolean(run.underline) && !has('link'),
    strike: run.strike === true || run.doubleStrike === true,
    subscript: has('subscript'),
    superscript: has('superscript'),
    link: link ? String(link.attrs.href ?? '') : null,
    fontFamily: families.size > 1 ? null : run.fontFamily ?? null,
    fontSize: sizes.size > 1 ? null : run.fontSize ?? null,
    color: run.color ?? null,
    highlight: run.highlight ?? null,
    caps: run.caps ?? null,
    styleId,
    align: props.textAlign ?? 'left',
    lineSpacing: props.lineSpacing ?? 1,
    lineSpacingRule: props.lineSpacingRule ?? 'auto',
    spaceBefore: props.spaceBefore ?? 0,
    spaceAfter: props.spaceAfter ?? 0,
    listKind: membership ? listLevelKind(model.lists[membership.listId], membership.level) : null,
    inTable,
    inList: Boolean(membership),
    imageSelected: selectedNode?.type.name === 'image',
    hasSelection: !state.selection.empty,
    textblock: $from.parent.isTextblock,
  }
}

/** The paragraph holding the cursor (the innermost), or null. */
export function paragraphAtCursor(state: EditorState): ProseMirrorNode | null {
  const { $from } = state.selection
  for (let depth = $from.depth; depth >= 0; depth--) {
    const node = $from.node(depth)
    if (node.type.name === 'paragraph') return node
  }
  const after = $from.nodeAfter
  return after?.type.name === 'paragraph' ? after : null
}

function updateParagraphs(editor: Editor, paragraphs: readonly ParagraphAt[], attrs: (node: ProseMirrorNode) => Record<string, unknown> | null): boolean {
  if (!paragraphs.length) return false
  const { tr } = editor.state
  for (const { pos } of paragraphs) {
    const node = tr.doc.nodeAt(pos)
    if (!node) continue
    const next = attrs(node)
    if (next) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...next })
  }
  if (!tr.docChanged) return false
  editor.view.dispatch(tr.scrollIntoView())
  return true
}

/** Applies a paragraph style to the selected paragraphs (Normal is stored as no style). */
export function setParagraphStyle(editor: Editor, styleId: string): boolean {
  return updateParagraphs(editor, selectedParagraphs(editor.state), () => ({ styleId: styleId === DEFAULT_PARAGRAPH_STYLE_ID ? null : styleId, outlineLevel: null }))
}

export function setTextAlign(editor: Editor, align: TextAlign): boolean {
  return updateParagraphs(editor, selectedParagraphs(editor.state), () => ({ textAlign: align }))
}

/** Line spacing as a multiple (`auto`) or in points (`exact`, `atLeast`). */
/** The line spacings the toolbar and Format menu offer, as in Google Docs. */
export const LINE_SPACINGS = [1, 1.15, 1.5, 2] as const

export function setLineSpacing(editor: Editor, value: number, rule: LineSpacingRule = 'auto'): boolean {
  return updateParagraphs(editor, selectedParagraphs(editor.state), () => ({ lineSpacing: value, lineSpacingRule: rule === 'auto' ? null : rule }))
}

export function setParagraphSpacing(editor: Editor, spacing: { before?: number | null; after?: number | null }): boolean {
  return updateParagraphs(editor, selectedParagraphs(editor.state), () => ({
    ...('before' in spacing ? { spaceBefore: spacing.before } : {}),
    ...('after' in spacing ? { spaceAfter: spacing.after } : {}),
  }))
}

/** Sets paragraph attributes on the selected paragraphs (null clears one). */
export function setParagraphAttributes(editor: Editor, attrs: Record<string, unknown>): boolean {
  return updateParagraphs(editor, selectedParagraphs(editor.state), () => attrs)
}

const INDENT_STEP = 36

/** Indent or outdent: list items change level, other paragraphs move by half an inch. */
export function changeIndent(editor: Editor, model: DocumentModelSnapshot, delta: 1 | -1): boolean {
  if (changeListLevel(editor, model, delta)) return true
  return updateParagraphs(editor, selectedParagraphs(editor.state), (node) => {
    const current = effectiveParagraphProps(model.styles, node.attrs).indentLeft ?? 0
    const next = Math.max(0, Math.round((current + delta * INDENT_STEP) / INDENT_STEP) * INDENT_STEP)
    return next === current ? null : { indentLeft: next }
  })
}

/** Character formatting on the `textStyle` mark; null clears one property. */
export function setRunStyle(editor: Editor, attrs: Record<string, unknown>): boolean {
  const { state } = editor
  const type = state.schema.marks.textStyle
  if (!type) return false
  const merge = (mark: ProseMirrorMark | undefined) => {
    const next: Record<string, unknown> = { ...(mark?.attrs ?? {}), ...attrs }
    return Object.values(next).some((value) => value !== null && value !== undefined) ? type.create(next) : null
  }
  const tr = state.tr
  if (state.selection.empty) {
    const marks = state.storedMarks ?? state.selection.$from.marks()
    const mark = merge(type.isInSet(marks))
    const rest = type.removeFromSet(marks)
    tr.setStoredMarks(mark ? mark.addToSet(rest) : rest)
  } else {
    for (const range of state.selection.ranges) {
      const from = range.$from.pos
      const to = range.$to.pos
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isText) return
        const start = Math.max(from, pos)
        const end = Math.min(to, pos + node.nodeSize)
        const mark = merge(type.isInSet(node.marks))
        tr.removeMark(start, end, type)
        if (mark) tr.addMark(start, end, mark)
      })
    }
  }
  editor.view.dispatch(tr)
  editor.view.focus()
  return true
}

/** The highlighter colour, or none. */
export function setHighlight(editor: Editor, color: string | null): boolean {
  const chain = editor.chain().focus()
  return (color ? chain.setMark('highlight', { color }) : chain.unsetMark('highlight')).run()
}

/** Removes character formatting and paragraph direct formatting; styles, lists, and links stay. */
export function clearFormatting(editor: Editor): boolean {
  const { state } = editor
  const tr = state.tr
  const { from, to, empty } = state.selection
  if (!empty) {
    for (const name of FORMAT_MARKS) {
      const type = state.schema.marks[name]
      if (type) tr.removeMark(from, to, type)
    }
  }
  const cleared = Object.fromEntries(PARAGRAPH_FORMAT_ATTRS.map((attr) => [attr, null]))
  for (const { pos } of selectedParagraphs(state)) {
    const node = tr.doc.nodeAt(pos)
    if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...cleared })
  }
  if (empty) tr.setStoredMarks(marksAt(state).filter((mark) => !(FORMAT_MARKS as readonly string[]).includes(mark.type.name)))
  editor.view.dispatch(tr)
  editor.view.focus()
  return true
}

/** Toggles all caps or small caps. */
export function toggleCaps(editor: Editor, caps: 'all' | 'small', current: 'all' | 'small' | null): boolean {
  return setRunStyle(editor, { caps: current === caps ? null : caps })
}

/** Changes the case of the selected text itself (Google Docs' Capitalization), keeping its formatting. */
export function changeCase(editor: Editor, to: 'upper' | 'lower' | 'title'): boolean {
  const { state } = editor
  const { from, to: end, empty } = state.selection
  if (empty) return false
  const tr = state.tr
  const segments: Array<{ from: number; to: number; text: string; marks: readonly ProseMirrorMark[] }> = []
  let atWordStart = true
  state.doc.nodesBetween(from, end, (node, pos) => {
    if (!node.isText) {
      if (node.isBlock) atWordStart = true
      return true
    }
    const start = Math.max(from, pos)
    const stop = Math.min(end, pos + node.nodeSize)
    const text = node.text!.slice(start - pos, stop - pos)
    let changed = ''
    for (const char of text) {
      if (to === 'upper') changed += char.toUpperCase()
      else if (to === 'lower') changed += char.toLowerCase()
      else changed += atWordStart ? char.toUpperCase() : char.toLowerCase()
      atWordStart = /\s|[-–—/(]/.test(char)
    }
    if (changed !== text) segments.push({ from: start, to: stop, text: changed, marks: node.marks })
    return false
  })
  for (const segment of segments.reverse()) tr.replaceWith(segment.from, segment.to, state.schema.text(segment.text, segment.marks))
  if (!tr.docChanged) return false
  editor.view.dispatch(tr)
  return true
}

/**
 * Word's "Update Heading 1 to match selection": the paragraph style takes the look of the
 * paragraph at the cursor (its direct paragraph formatting, and its text's), and that paragraph's
 * direct formatting goes, since the style now says it.
 */
export function updateStyleToMatch(editor: Editor, doc: Y.Doc, model: DocumentModelSnapshot, styleId: string): boolean {
  const { state } = editor
  const [paragraph] = selectedParagraphs(state)
  if (!paragraph) return false
  // Read the source before applying the target style. Otherwise updating a heading
  // from a normal paragraph would sample the heading's font and spacing instead.
  const sourceId = paragraph.node.attrs.styleId as string | null
  const style = resolveParagraphStyle(model.styles, styleId)
  const source = effectiveParagraphProps(model.styles, paragraph.node.attrs)
  const paragraphPatch: Record<string, unknown> = {}
  for (const attr of PARAGRAPH_FORMAT_ATTRS) {
    if (source[attr] !== style.paragraph[attr]) paragraphPatch[attr] = source[attr] ?? null
  }
  const marks = marksAt(state)
  const effective = effectiveRunProps(model.styles, sourceId, marks)
  const runPatch: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(effective) as [keyof RunProps, unknown][]) {
    // Highlights and baseline shifts belong to individual words. Applying them to the
    // paragraph would paint its entire width or shrink every run of the style.
    if (key === 'highlight' || key === 'verticalAlign') continue
    if (JSON.stringify(style.run[key] ?? null) !== JSON.stringify(value ?? null)) runPatch[key] = value
  }
  if ((sourceId ?? DEFAULT_PARAGRAPH_STYLE_ID) !== styleId) {
    for (const prop of ['bold', 'italic', 'strike', 'underline'] as const) {
      if (style.run[prop] && !effective[prop]) runPatch[prop] = false
    }
  }
  if (!Object.keys(paragraphPatch).length && !Object.keys(runPatch).length) return setParagraphStyle(editor, styleId)
  transactLocal(doc, () => updateStyle(doc, styleId, { paragraph: paragraphPatch, run: runPatch }))
  const tr: Transaction = editor.state.tr
  const node = tr.doc.nodeAt(paragraph.pos)
  if (node) {
    tr.setNodeMarkup(paragraph.pos, undefined, { ...node.attrs, styleId: styleId === DEFAULT_PARAGRAPH_STYLE_ID ? null : styleId, outlineLevel: null, ...Object.fromEntries(PARAGRAPH_FORMAT_ATTRS.map((attr) => [attr, null])) })
    for (const name of FORMAT_MARKS) {
      const type = state.schema.marks[name]
      // Preserve other runs' emphasis and colours when sampling a mixed paragraph.
      const mark = type?.isInSet(marks)
      if (mark && name !== 'highlight' && name !== 'subscript' && name !== 'superscript') tr.removeMark(paragraph.pos, paragraph.pos + node.nodeSize, mark)
    }
  }
  editor.view.dispatch(tr)
  return true
}

/** What the format painter copies: the text's marks and the paragraph's direct formatting. */
export interface CopiedFormat {
  marks: readonly ProseMirrorMark[]
  paragraph: Record<string, unknown>
}

export function copyFormat(state: EditorState): CopiedFormat {
  const paragraph = paragraphAtCursor(state)
  return {
    marks: marksAt(state).filter((mark) => (FORMAT_MARKS as readonly string[]).includes(mark.type.name)),
    paragraph: Object.fromEntries([...PARAGRAPH_FORMAT_ATTRS, 'styleId'].map((attr) => [attr, paragraph?.attrs[attr] ?? null])),
  }
}

/** Applies copied formatting to the selection (and its paragraphs when whole paragraphs are selected). */
export function pasteFormat(editor: Editor, format: CopiedFormat): boolean {
  const { state } = editor
  const { from, to, empty } = state.selection
  const tr = state.tr
  if (!empty) {
    for (const name of FORMAT_MARKS) {
      const type = state.schema.marks[name]
      if (type) tr.removeMark(from, to, type)
    }
    for (const mark of format.marks) tr.addMark(from, to, mark)
  }
  for (const { pos } of selectedParagraphs(state)) {
    const node = tr.doc.nodeAt(pos)
    if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...format.paragraph })
  }
  editor.view.dispatch(tr)
  return true
}
