import { Extension, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import {
  createList,
  defaultListDefinition,
  LIST_LEVEL_COUNT,
  LIST_NONE,
  listLevelKind,
  listMembership,
  ListNumbering,
  NoteNumbering,
  styleListLookup,
  writeList,
  type ListDefinition,
  type ListKind,
  type ListLevel,
  type ListMarker,
  type NumberFormat,
} from '@pulpo/office/document'
import * as Y from 'yjs'
import { newId, transactLocal, type DocumentModelSnapshot } from './model'

/** Set on transactions that only ask decorations to be drawn again (the side maps changed). */
export const MODEL_CHANGED_META = 'pulpoDocumentModelChanged'

export interface ParagraphAt {
  pos: number
  node: ProseMirrorNode
}

/** The paragraphs the selection touches, in document order (including in table cells). */
export function selectedParagraphs(state: EditorState): ParagraphAt[] {
  const found: ParagraphAt[] = []
  const seen = new Set<number>()
  for (const range of state.selection.ranges) {
    const from = Math.min(range.$from.pos, range.$to.pos)
    const to = Math.max(range.$from.pos, range.$to.pos)
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === 'paragraph') {
        if (!seen.has(pos)) found.push({ pos, node })
        seen.add(pos)
        return false
      }
      return true
    })
  }
  // A cursor between blocks, or a selected atom: the enclosing paragraph.
  if (!found.length) {
    const { $from } = state.selection
    for (let depth = $from.depth; depth > 0; depth--) {
      const node = $from.node(depth)
      if (node.type.name === 'paragraph') return [{ pos: $from.before(depth), node }]
    }
  }
  return found.sort((left, right) => left.pos - right.pos)
}

/** The list kind of a paragraph, or null when it is not in a list. */
export function paragraphListKind(node: ProseMirrorNode, model: DocumentModelSnapshot): ListKind | null {
  const membership = listMembership(node.attrs, styleListLookup(model.styles))
  if (!membership) return null
  return listLevelKind(model.lists[membership.listId] ?? defaultListDefinition('bullet'), membership.level)
}

/** The nearest list paragraph before `pos` in the same parent, skipping blank paragraphs. */
function listBefore(state: EditorState, pos: number, model: DocumentModelSnapshot): ProseMirrorNode | null {
  const $pos = state.doc.resolve(pos)
  const parent = $pos.parent
  for (let index = $pos.index() - 1; index >= 0; index--) {
    const node = parent.child(index)
    if (node.type.name !== 'paragraph') return null
    if (listMembership(node.attrs, styleListLookup(model.styles))) return node
    if (node.content.size) return null
  }
  return null
}

function setParagraphAttrs(tr: Transaction, paragraphs: readonly ParagraphAt[], attrs: (node: ProseMirrorNode, index: number) => Record<string, unknown> | null): Transaction {
  for (const [index, { pos }] of paragraphs.entries()) {
    const node = tr.doc.nodeAt(pos)
    if (!node || node.type.name !== 'paragraph') continue
    const next = attrs(node, index)
    if (next) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...next })
  }
  return tr
}

/**
 * Turns the selected paragraphs into a list of `kind`, or takes them out of it when they all are
 * one already. A new list continues the list right above it when that is the same kind.
 */
export function toggleList(editor: Editor, doc: Y.Doc, model: DocumentModelSnapshot, kind: ListKind): boolean {
  const { state } = editor
  const paragraphs = selectedParagraphs(state)
  if (!paragraphs.length) return false
  const kinds = paragraphs.map(({ node }) => paragraphListKind(node, model))
  if (kinds.every((current) => current === kind)) {
    // Out of the list; a style that would apply a list is overridden.
    editor.view.dispatch(setParagraphAttrs(state.tr, paragraphs, (node) => ({
      listId: styleListLookup(model.styles)(String(node.attrs.styleId ?? ''))?.listId ? LIST_NONE : null,
      listLevel: null,
      checked: null,
    })))
    return true
  }
  const before = listBefore(state, paragraphs[0]!.pos, model)
  const sameKindInSelection = paragraphs.find((_, index) => kinds[index] === kind)?.node
  let listId = typeof before?.attrs.listId === 'string' && paragraphListKind(before, model) === kind ? before.attrs.listId : null
  listId ??= typeof sameKindInSelection?.attrs.listId === 'string' ? sameKindInSelection.attrs.listId : null
  if (!listId) transactLocal(doc, () => { listId = createList(doc, newId, kind) })
  editor.view.dispatch(setParagraphAttrs(state.tr, paragraphs, (node, index) => ({
    listId,
    listLevel: kinds[index] ? node.attrs.listLevel ?? 0 : 0,
    checked: kind === 'checklist' ? node.attrs.checked === true : null,
  })))
  return true
}

/** Moves the selected list paragraphs a level in (+1) or out (-1). False outside lists. */
export function changeListLevel(editor: Editor, model: DocumentModelSnapshot, delta: 1 | -1): boolean {
  const paragraphs = selectedParagraphs(editor.state).filter(({ node }) => paragraphListKind(node, model))
  if (!paragraphs.length) return false
  const lookup = styleListLookup(model.styles)
  editor.view.dispatch(setParagraphAttrs(editor.state.tr, paragraphs, (node) => {
    const level = listMembership(node.attrs, lookup)?.level ?? 0
    const next = Math.max(0, Math.min(LIST_LEVEL_COUNT - 1, level + delta))
    if (next === level) return null
    const listId = typeof node.attrs.listId === 'string' && node.attrs.listId ? node.attrs.listId : lookup(String(node.attrs.styleId ?? ''))?.listId ?? null
    return { listId, listLevel: next }
  }))
  return true
}

/** Takes the paragraph at the cursor out of its list, keeping its text. */
export function removeFromList(editor: Editor, model: DocumentModelSnapshot): boolean {
  const paragraphs = selectedParagraphs(editor.state).filter(({ node }) => paragraphListKind(node, model))
  if (!paragraphs.length) return false
  const lookup = styleListLookup(model.styles)
  editor.view.dispatch(setParagraphAttrs(editor.state.tr, paragraphs, (node) => ({
    listId: lookup(String(node.attrs.styleId ?? ''))?.listId ? LIST_NONE : null,
    listLevel: null,
    checked: null,
  })))
  return true
}

/** The paragraphs of the cursor's story that belong to `listId`, from `pos` on. */
function listParagraphsFrom(state: EditorState, pos: number, listId: string): ParagraphAt[] {
  const found: ParagraphAt[] = []
  state.doc.descendants((node, at) => {
    if (node.type.name !== 'paragraph') return true
    if (at >= pos && node.attrs.listId === listId) found.push({ pos: at, node })
    return false
  })
  return found
}

/**
 * Word's "Restart numbering": the paragraph at the cursor and the rest of its list become a new
 * list with the same look, starting again at its first number.
 */
export function restartNumbering(editor: Editor, doc: Y.Doc, model: DocumentModelSnapshot): boolean {
  const [paragraph] = selectedParagraphs(editor.state)
  const listId = paragraph?.node.attrs.listId
  if (!paragraph || typeof listId !== 'string' || listId === LIST_NONE) return false
  let next = ''
  transactLocal(doc, () => { next = createList(doc, newId, model.lists[listId] ?? defaultListDefinition('numbered')) })
  editor.view.dispatch(setParagraphAttrs(editor.state.tr, listParagraphsFrom(editor.state, paragraph.pos, listId), () => ({ listId: next })))
  return true
}

/** Joins the list at the cursor onto the previous list of the same kind, so numbering continues. */
export function continueNumbering(editor: Editor, model: DocumentModelSnapshot): boolean {
  const [paragraph] = selectedParagraphs(editor.state)
  const listId = paragraph?.node.attrs.listId
  if (!paragraph || typeof listId !== 'string') return false
  const kind = paragraphListKind(paragraph.node, model)
  let previous: string | null = null
  editor.state.doc.descendants((node, pos) => {
    if (pos >= paragraph.pos) return false
    if (node.type.name !== 'paragraph') return true
    if (typeof node.attrs.listId === 'string' && node.attrs.listId !== listId && node.attrs.listId !== LIST_NONE && paragraphListKind(node, model) === kind) previous = node.attrs.listId
    return false
  })
  if (!previous) return false
  editor.view.dispatch(setParagraphAttrs(editor.state.tr, listParagraphsFrom(editor.state, paragraph.pos, listId), () => ({ listId: previous })))
  return true
}

/** A list look offered in the bullet and numbering menus. */
export interface ListPreset {
  id: string
  kind: ListKind
  /** What the first three levels show, for the menu. */
  sample: [string, string, string]
  levels: (level: number) => Pick<ListLevel, 'format' | 'text'> & Partial<ListLevel>
}

const cycle = <T,>(values: readonly T[], level: number): T => values[level % values.length]!

export const LIST_PRESETS: readonly ListPreset[] = [
  { id: 'bullet-disc', kind: 'bullet', sample: ['•', '◦', '▪'], levels: (level) => ({ format: 'bullet', text: cycle(['•', '◦', '▪'], level) }) },
  { id: 'bullet-diamond', kind: 'bullet', sample: ['❖', '➢', '▪'], levels: (level) => ({ format: 'bullet', text: cycle(['❖', '➢', '▪'], level) }) },
  { id: 'bullet-arrow', kind: 'bullet', sample: ['➔', '◆', '▪'], levels: (level) => ({ format: 'bullet', text: cycle(['➔', '◆', '▪'], level) }) },
  { id: 'bullet-check', kind: 'bullet', sample: ['✓', '•', '◦'], levels: (level) => ({ format: 'bullet', text: cycle(['✓', '•', '◦'], level) }) },
  { id: 'bullet-dash', kind: 'bullet', sample: ['–', '◦', '▪'], levels: (level) => ({ format: 'bullet', text: cycle(['–', '◦', '▪'], level) }) },
  { id: 'number-decimal', kind: 'numbered', sample: ['1.', 'a.', 'i.'], levels: (level) => ({ format: cycle<NumberFormat>(['decimal', 'lowerLetter', 'lowerRoman'], level), text: `%${level + 1}.` }) },
  { id: 'number-paren', kind: 'numbered', sample: ['1)', 'a)', 'i)'], levels: (level) => ({ format: cycle<NumberFormat>(['decimal', 'lowerLetter', 'lowerRoman'], level), text: `%${level + 1})` }) },
  { id: 'number-legal', kind: 'numbered', sample: ['1.', '1.1.', '1.1.1.'], levels: (level) => ({ format: 'decimal', text: Array.from({ length: level + 1 }, (_, index) => `%${index + 1}.`).join(''), legal: true }) },
  { id: 'number-upper', kind: 'numbered', sample: ['A.', 'B.', 'C.'], levels: (level) => ({ format: cycle<NumberFormat>(['upperLetter', 'decimal', 'lowerLetter'], level), text: `%${level + 1}.` }) },
  { id: 'number-outline', kind: 'numbered', sample: ['I.', 'A.', '1.'], levels: (level) => ({ format: cycle<NumberFormat>(['upperRoman', 'upperLetter', 'decimal', 'lowerLetter', 'lowerRoman'], level), text: `%${level + 1}.` }) },
  { id: 'number-zero', kind: 'numbered', sample: ['01.', 'a.', 'i.'], levels: (level) => ({ format: cycle<NumberFormat>(['decimalZero', 'lowerLetter', 'lowerRoman'], level), text: `%${level + 1}.` }) },
]

/** A full list definition from a preset (Google Docs' indents). */
export function presetDefinition(preset: ListPreset): ListDefinition {
  return {
    levels: Array.from({ length: LIST_LEVEL_COUNT }, (_, level) => ({ start: 1, indentLeft: 36 * (level + 1), hanging: 18, ...preset.levels(level) })),
  }
}

/**
 * Applies a preset: the list at the cursor takes its look (all of its paragraphs, as in Google
 * Docs); paragraphs not in a list become a new list with it.
 */
export function applyListPreset(editor: Editor, doc: Y.Doc, model: DocumentModelSnapshot, preset: ListPreset): boolean {
  const paragraphs = selectedParagraphs(editor.state)
  if (!paragraphs.length) return false
  const listed = paragraphs.find(({ node }) => typeof node.attrs.listId === 'string' && node.attrs.listId !== LIST_NONE)
  const definition = presetDefinition(preset)
  if (listed && paragraphListKind(listed.node, model) === preset.kind) {
    const listId = listed.node.attrs.listId as string
    const existing = model.lists[listId]
    transactLocal(doc, () => writeList(doc, listId, { ...existing, levels: definition.levels }))
    const outside = paragraphs.filter(({ node }) => node.attrs.listId !== listId)
    if (outside.length) editor.view.dispatch(setParagraphAttrs(editor.state.tr, outside, () => ({ listId, listLevel: 0 })))
    return true
  }
  let listId = ''
  transactLocal(doc, () => { listId = createList(doc, newId, definition) })
  editor.view.dispatch(setParagraphAttrs(editor.state.tr, paragraphs, (node) => ({ listId, listLevel: node.attrs.listLevel ?? 0, checked: null })))
  return true
}

/** Ticks or unticks a checklist paragraph. */
export function toggleChecked(view: EditorView, pos: number): void {
  const node = view.state.doc.nodeAt(pos)
  if (!node || node.type.name !== 'paragraph') return
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked: node.attrs.checked !== true }))
}

function markerElement(view: EditorView, getPos: () => number | undefined, marker: ListMarker, labels: { checked: string; unchecked: string }): HTMLElement {
  const element = document.createElement('span')
  element.className = 'pulpo-list-marker'
  element.contentEditable = 'false'
  element.dataset.format = marker.format
  // At least the hanging indent; a wider number still keeps a gap before the text.
  element.style.minWidth = `${marker.hanging}pt`
  element.style.boxSizing = 'border-box'
  if (marker.format !== 'check') element.style.paddingRight = '0.3em'
  element.style.textAlign = marker.align
  const run = marker.marker
  if (run?.fontSize) element.style.fontSize = `${run.fontSize}pt`
  if (run?.color) element.style.color = run.color
  if (run?.bold) element.style.fontWeight = '700'
  if (marker.format === 'check') {
    const box = document.createElement('span')
    box.className = 'pulpo-checkbox'
    box.setAttribute('role', 'checkbox')
    box.setAttribute('aria-checked', String(Boolean(marker.checked)))
    box.setAttribute('aria-label', marker.checked ? labels.checked : labels.unchecked)
    box.dataset.checked = String(Boolean(marker.checked))
    box.tabIndex = 0
    const toggle = (event: Event) => {
      event.preventDefault()
      if (!view.editable) return
      const pos = getPos()
      if (pos === undefined) return
      // The widget sits at the paragraph's start, one past the paragraph's own position.
      toggleChecked(view, view.state.doc.resolve(pos).before())
      view.focus()
    }
    box.addEventListener('mousedown', (event) => event.preventDefault())
    box.addEventListener('click', toggle)
    box.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.stopPropagation()
        toggle(event)
      }
    })
    element.append(box)
  } else {
    element.textContent = marker.label
  }
  return element
}

interface ListPluginState {
  decorations: DecorationSet
}

const listPluginKey = new PluginKey<ListPluginState>('pulpoDocumentLists')

function hasDirectIndent(node: ProseMirrorNode): boolean {
  return node.attrs.indentLeft !== null || node.attrs.indentFirstLine !== null
}

/** Builds the list markers, list indents, and note reference numbers of a document. */
export function buildListDecorations(doc: ProseMirrorNode, model: DocumentModelSnapshot, labels: { checked: string; unchecked: string }): DecorationSet {
  const decorations: Decoration[] = []
  const numbering = new ListNumbering(model.lists, styleListLookup(model.styles))
  const notes = new NoteNumbering({ footnoteFormat: model.settings.footnoteFormat, endnoteFormat: model.settings.endnoteFormat })
  doc.descendants((node, pos) => {
    if (node.type.name === 'noteRef') {
      const reference = notes.next(node.attrs)
      if (reference && !node.attrs.customMark) decorations.push(Decoration.node(pos, pos + node.nodeSize, { 'data-label': reference.label }))
      return false
    }
    if (node.type.name !== 'paragraph') return true
    const marker = numbering.next(node.attrs)
    if (marker) {
      const style = hasDirectIndent(node) ? '' : `margin-left: ${marker.indentLeft}pt; text-indent: -${marker.hanging}pt;`
      decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'pulpo-list-item', 'data-list-format': marker.format, 'data-list-level': String(marker.level), style }))
      const key = `marker:${marker.format}:${marker.label}:${marker.checked ? 1 : 0}:${marker.hanging}:${JSON.stringify(marker.marker ?? null)}`
      decorations.push(Decoration.widget(pos + 1, (view, getPos) => markerElement(view, getPos, marker, labels), { side: -1, key, ignoreSelection: true, marks: [] }))
    }
    // Paragraphs hold no paragraphs; inline atoms (notes) still need their numbers.
    return true
  })
  return DecorationSet.create(doc, decorations)
}

/**
 * Draws list markers (numbers computed with Word's rules, never stored), list indents, checkboxes,
 * and footnote numbers as decorations, so no client ever writes them into the shared document.
 */
export const DocumentLists = Extension.create<{
  getModel: () => DocumentModelSnapshot
  labels: () => { checked: string; unchecked: string }
}>({
  name: 'documentLists',
  addOptions() {
    return { getModel: () => { throw new Error('getModel is required') }, labels: () => ({ checked: 'Checked', unchecked: 'Not checked' }) }
  },
  addProseMirrorPlugins() {
    const { getModel, labels } = this.options
    return [new Plugin<ListPluginState>({
      key: listPluginKey,
      state: {
        init: (_, state) => ({ decorations: buildListDecorations(state.doc, getModel(), labels()) }),
        apply: (tr, value) => {
          if (!tr.docChanged && !tr.getMeta(MODEL_CHANGED_META)) return value
          return { decorations: buildListDecorations(tr.doc, getModel(), labels()) }
        },
      },
      props: {
        decorations: (state) => listPluginKey.getState(state)?.decorations ?? DecorationSet.empty,
      },
    })]
  },
})
