/**
 * The in-place text editor: TipTap on the slide-text schema, bound to one Y.XmlFragment (a
 * shape's text, a table cell, or the speaker notes) with y-tiptap's sync plugin.
 *
 * Paragraphs and runs are styled by decorations computed with the slide renderer's own text code
 * (`renderParagraphs`), so the text being typed is drawn exactly as the slide draws it: inherited
 * fonts and sizes, autofit scale, bullets and numbering, spacing. Undo is the workspace's single
 * Y.UndoManager (which tracks y-tiptap's origin), not a per-editor history.
 */
import { Editor, Extension, type AnyExtension } from '@tiptap/react'
import type { Node as PmNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { ySyncPlugin } from '@tiptap/y-tiptap'
import type * as Y from 'yjs'
import { createSlideTextExtensions, marksToRunProps, paragraphFromAttrs, SLIDE_TEXT_NODES, type Paragraph, type Run, type RunProps } from '@pulpo/office/presentation'
import { mergeRun, styleText, toDom, type VElement } from '@pulpo/office/presentation/render'
import { styledParagraphs, type TextStyleContext } from './style-context'

const STYLE_KEY = new PluginKey<DecorationSet>('slideTextStyle')

/** The run properties of a text node's marks. */
export function nodeRunProps(node: PmNode): RunProps {
  return marksToRunProps(Object.fromEntries(node.marks.map((mark) => [mark.type.name, mark.attrs as Record<string, unknown>])))
}

/** A ProseMirror paragraph as a model paragraph (one run per inline node). */
export function pmParagraph(node: PmNode): Paragraph {
  const { props, endProps } = paragraphFromAttrs(node.attrs as Record<string, unknown>)
  const runs: Run[] = []
  node.forEach((child) => {
    if (child.isText) runs.push({ kind: 'text', text: child.text ?? '', props: nodeRunProps(child) })
    else if (child.type.name === SLIDE_TEXT_NODES.hardBreak) runs.push({ kind: 'break', props: (child.attrs.props as RunProps | null) ?? {} })
    else if (child.type.name === SLIDE_TEXT_NODES.field) {
      const run: Run = { kind: 'field', fieldType: String(child.attrs.fieldType ?? ''), text: String(child.attrs.text ?? ''), props: (child.attrs.props as RunProps | null) ?? {} }
      if (child.attrs.fieldId) run.id = String(child.attrs.fieldId)
      runs.push(run)
    }
  })
  return endProps ? { props, runs, endProps } : { props, runs }
}

function buildDecorations(doc: PmNode, context: TextStyleContext | null): DecorationSet {
  if (!context) return DecorationSet.empty
  const paragraphs: Paragraph[] = []
  const offsets: number[] = []
  doc.forEach((node, offset) => {
    paragraphs.push(pmParagraph(node))
    offsets.push(offset)
  })
  let styled: VElement[]
  try {
    styled = styledParagraphs(paragraphs, context)
  } catch {
    return DecorationSet.empty
  }
  const decorations: Decoration[] = []
  styled.forEach((p, index) => {
    const offset = offsets[index]!
    const node = doc.child(index)
    decorations.push(Decoration.node(offset, offset + node.nodeSize, { style: styleText(p.style) }))
    const children = (p.children ?? []).filter((child): child is VElement => typeof child !== 'string')
    let cursor = 0
    const first = children[0]
    if (first?.attrs && 'data-bullet' in first.attrs) {
      cursor = 1
      const bullet = first
      decorations.push(Decoration.widget(offset + 1, (view) => {
        const element = toDom(bullet, view.dom.ownerDocument) as HTMLElement
        element.contentEditable = 'false'
        return element
      }, { side: -1, ignoreSelection: true, key: `bullet:${index}:${styleText(bullet.style)}:${JSON.stringify(bullet.children ?? [])}` }))
    }
    node.forEach((child, childOffset) => {
      const rendered = children[cursor]
      cursor += 1
      if (!rendered || child.type.name === SLIDE_TEXT_NODES.hardBreak) return
      const from = offset + 1 + childOffset
      const to = from + child.nodeSize
      const style = styleText(rendered.style)
      if (child.isText) decorations.push(Decoration.inline(from, to, { style }))
      else decorations.push(Decoration.node(from, to, { style }))
    })
  })
  return DecorationSet.create(doc, decorations)
}

/** Re-styles the editor's text (after the slide, theme, or autofit scale changed). */
export function refreshTextStyles(editor: Editor): void {
  if (editor.isDestroyed) return
  editor.view.dispatch(editor.state.tr.setMeta(STYLE_KEY, true))
}

function stylePlugin(getContext: () => TextStyleContext | null): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: STYLE_KEY,
    state: {
      init: (_, state) => buildDecorations(state.doc, getContext()),
      apply: (tr, previous, _old, state) => (tr.docChanged || tr.getMeta(STYLE_KEY) ? buildDecorations(state.doc, getContext()) : previous.map(tr.mapping, tr.doc)),
    },
    props: { decorations: (state) => STYLE_KEY.getState(state) },
  })
}

/** Moves the paragraphs touched by the selection a list level up or down (Tab, Shift+Tab). */
export function shiftLevel(editor: Editor, delta: 1 | -1): boolean {
  const { state } = editor
  const { from, to } = state.selection
  const tr = state.tr
  let changed = false
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== SLIDE_TEXT_NODES.paragraph) return true
    const level = Math.min(8, Math.max(0, Number(node.attrs.level ?? 0) + delta))
    if (level !== node.attrs.level) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, level })
      changed = true
    }
    return false
  })
  if (changed) editor.view.dispatch(tr)
  return changed
}

export interface SlideTextEditorOptions {
  /** Where the editor's contenteditable goes. */
  element: HTMLElement
  fragment: Y.XmlFragment
  getContext: () => TextStyleContext | null
  editable: boolean
  ariaLabel: string
  /** Called once the fragment's content is in the editor. */
  onReady?: (editor: Editor) => void
  onUpdate?: (editor: Editor) => void
  onSelectionUpdate?: (editor: Editor) => void
  /** Extra extensions (placeholder text, keyboard handling). */
  extensions?: AnyExtension[]
  /** Spell checking (Tools › Spelling). */
  spellcheck?: boolean
  className?: string
}

/**
 * Creates the editor in `element`. Enter starts a new paragraph, Shift+Enter a line break, Tab and
 * Shift+Tab change the list level when the selection is in a list or at a paragraph's start.
 */
export function createSlideTextEditor(options: SlideTextEditorOptions): Editor {
  let ready = false
  const binding = Extension.create({
    name: 'slideTextBinding',
    addProseMirrorPlugins: () => [
      ySyncPlugin(options.fragment, {
        onFirstRender: () => {
          ready = true
          queueMicrotask(() => { if (!editor.isDestroyed) options.onReady?.(editor) })
        },
      }),
      stylePlugin(options.getContext),
    ],
    addKeyboardShortcuts() {
      return {
        'Shift-Enter': ({ editor: current }) => current.commands.insertContent({ type: SLIDE_TEXT_NODES.hardBreak }),
        Tab: ({ editor: current }) => {
          const { $from, empty } = current.state.selection
          const paragraph = $from.parent
          const inList = Boolean(paragraph.attrs.bullet && (paragraph.attrs.bullet as { type?: string }).type !== 'none')
          if (!inList && !(empty && $from.parentOffset === 0) && Number(paragraph.attrs.level ?? 0) === 0) return current.commands.insertContent('\t')
          return shiftLevel(current as Editor, 1) || true
        },
        'Shift-Tab': ({ editor: current }) => shiftLevel(current as Editor, -1) || true,
      }
    },
  })
  const editor: Editor = new Editor({
    element: options.element,
    extensions: [...createSlideTextExtensions(), binding, ...(options.extensions ?? [])],
    editable: options.editable,
    enableInputRules: false,
    enablePasteRules: false,
    editorProps: {
      attributes: {
        class: options.className ?? 'pulpo-slide-text',
        'aria-label': options.ariaLabel,
        spellcheck: options.spellcheck === false ? 'false' : 'true',
        role: 'textbox',
        'aria-multiline': 'true',
      },
    },
    onUpdate: ({ editor: current }) => { if (ready) options.onUpdate?.(current as Editor) },
    onSelectionUpdate: ({ editor: current }) => options.onSelectionUpdate?.(current as Editor),
  })
  return editor
}

/** Places the caret at a point on screen (the click that started editing), or at the end. */
export function placeCaret(editor: Editor, point?: { x: number; y: number }, selectAll = false): void {
  if (editor.isDestroyed) return
  const { state, view } = editor
  if (selectAll) {
    editor.commands.selectAll()
    view.focus()
    return
  }
  const found = point ? view.posAtCoords({ left: point.x, top: point.y }) : null
  const pos = found ? found.pos : state.doc.content.size - 1
  const clamped = Math.max(1, Math.min(pos, state.doc.content.size - 1))
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, clamped)))
  view.focus()
}

/** The run properties in effect at the selection: inherited level style, shape defaults, marks. */
export function selectionRunProps(state: EditorState, context: TextStyleContext | null): { props: RunProps; level: number; paragraph: Paragraph } {
  const { $from } = state.selection
  const paragraphNode = $from.parent.type.name === SLIDE_TEXT_NODES.paragraph ? $from.parent : state.doc.firstChild
  const paragraph = paragraphNode ? pmParagraph(paragraphNode) : { props: {}, runs: [] }
  const level = Math.min(8, Math.max(0, paragraph.props.level ?? 0))
  // Select All starts at the document boundary. At a run boundary, marks() also
  // describes the preceding text, not the first character of the selection.
  const first = state.selection.empty ? null : TextSelection.between($from, state.selection.$to).$from.nodeAfter
  const marks = first?.marks ?? state.storedMarks ?? $from.marks()
  const own = marksToRunProps(Object.fromEntries(marks.map((mark) => [mark.type.name, mark.attrs as Record<string, unknown>])))
  const levelStyle = context?.levels[level]
  const base = mergeRun(levelStyle?.defRun, paragraph.props.defRun, context?.defaults.face ? { latin: context.defaults.face } : undefined, context?.defaults.color ? { fill: { kind: 'solid', color: context.defaults.color } } : undefined, context?.forced)
  // An empty paragraph types with its end properties.
  const empty = !paragraphNode || paragraphNode.content.size === 0
  return { props: mergeRun(base, empty ? paragraph.endProps : undefined, own), level, paragraph }
}
