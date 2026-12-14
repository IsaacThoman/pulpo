import { Extension, InputRule, type AnyExtension, type Editor, type Node } from '@tiptap/core'
import Collaboration, { isChangeOrigin } from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import FileHandler from '@tiptap/extension-file-handler'
import InvisibleCharacters from '@tiptap/extension-invisible-characters'
import Typography from '@tiptap/extension-typography'
import { Dropcursor, Gapcursor } from '@tiptap/extensions'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { SuggestionTyping } from '@pulpo/client-core/doc-editor'
import {
  BLOCK_ID_TYPES,
  createDocumentExtensions,
  createSection,
  DOCUMENT_ROOTS,
  HEADING_STYLE_IDS,
  readSectionRecords,
} from '@pulpo/office/document'
import { DictationKeys } from '@/features/files/editor/doc-dictation'
import { IMAGE_TYPES, type DocumentAssets } from '../assets'
import { DocumentFind } from './find'
import { changeIndent, setParagraphStyle, setTextAlign } from './formatting'
import { DocumentLists, removeFromList, toggleList, paragraphListKind } from './lists'
import { LOCAL_ORIGIN, newBlockId, newId, transactLocal, type DocumentModelStore } from './model'
import {
  BreakView,
  documentOutline,
  FieldView,
  ImageView,
  MathView,
  PreservedView,
  TableOfContentsView,
  type NodeViewContext,
  type NodeViewFactory,
  type NodeViewLabels,
  type OutlineEntry,
} from './node-views'
import { DocumentPagination, type PageLayoutStore } from './pagination'
import { DocumentSuggesting, type SuggestionAuthor } from './suggesting'

/** Roots the editor's undo covers: the body and the side maps its commands change. */
export function createUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager([
    doc.getXmlFragment(DOCUMENT_ROOTS.body),
    doc.getMap(DOCUMENT_ROOTS.headers),
    doc.getMap(DOCUMENT_ROOTS.lists),
    doc.getMap(DOCUMENT_ROOTS.sections),
    doc.getMap(DOCUMENT_ROOTS.styles),
    doc.getMap(DOCUMENT_ROOTS.meta),
  ], {
    // The sync plugin's origin is added once the editor exists (see `trackSyncOrigin`).
    trackedOrigins: new Set<unknown>([LOCAL_ORIGIN]),
    captureTransaction: (tr) => tr.meta.get('addToHistory') !== false,
  })
}

/** Lets the undo manager track the ProseMirror binding's Yjs transactions too. */
export function trackSyncOrigin(editor: Editor, undoManager: Y.UndoManager): void {
  for (const plugin of editor.state.plugins) {
    const key = (plugin as unknown as { key: string }).key
    if (key.startsWith('y-sync$')) undoManager.addTrackedOrigin(plugin.spec.key)
  }
}

/** The document's headings, recomputed when the body changes; the outline and TOCs read it. */
export class OutlineStore {
  private entries: OutlineEntry[] = []
  private readonly listeners = new Set<() => void>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): OutlineEntry[] => this.entries

  update(entries: OutlineEntry[]): void {
    const same = entries.length === this.entries.length && entries.every((entry, index) => {
      const old = this.entries[index]!
      return old.pos === entry.pos && old.level === entry.level && old.text === entry.text
    })
    if (same) return
    this.entries = entries
    for (const listener of this.listeners) listener()
  }
}

export interface DocumentEditorHooks {
  /** Images dropped or pasted into the document (`pos` null for a paste at the selection). */
  insertImages: (editor: Editor, files: File[], pos: number | null) => void
  /** A comment's highlighted text was clicked. */
  openComment: (threadId: string) => void
  /** A footnote reference was clicked. */
  openNote: (noteId: string) => void
  editEquation: (pos: number) => void
  /** Mod+K. */
  editLink: () => void
}

export interface DocumentEditorConfig {
  doc: Y.Doc
  awareness: Awareness | null
  user: { name: string; color: string }
  undoManager: Y.UndoManager
  model: DocumentModelStore
  layout: PageLayoutStore
  outline: OutlineStore
  assets: DocumentAssets
  labels: NodeViewLabels & { checked: string; unchecked: string }
  suggesting: () => boolean
  author: () => SuggestionAuthor
  pageless: () => boolean
  smartQuotes: () => boolean
  /** Whether "- " or "1. " at a paragraph's start makes a list. */
  autoLists: () => boolean
  hooks: DocumentEditorHooks
}

const BLOCK_ID_SET = new Set(BLOCK_ID_TYPES)

/**
 * Gives blocks without an id (new, or the second half of a split) a fresh one, and pasted copies
 * of blocks (and section breaks) their own, so agent diffs and links can rely on them.
 * Non-paste transactions scan only the modified block ranges; paste/drop runs a full-document
 * deduplication pass.
 */
function blockIdPlugin(doc: Y.Doc): Plugin {
  return new Plugin({
    key: new PluginKey('documentBlockIds'),
    appendTransaction(transactions, _old, state) {
      const local = transactions.filter((tr) => tr.docChanged && !isChangeOrigin(tr))
      if (!local.length) return null
      const pasted = local.some((tr) => tr.getMeta('uiEvent') === 'paste' || tr.getMeta('uiEvent') === 'drop')
      const tr = state.tr
      const seen = new Set<string>()
      const sections = new Set<string>()
      let changed = false
      const sectionCopies: Array<[string, string]> = []
      const visitNode = (node: ProseMirrorNode, pos: number): boolean => {
        if (!BLOCK_ID_SET.has(node.type.name)) return node.type.name !== 'paragraph' && !node.isTextblock
        let attrs: Record<string, unknown> | null = null
        const id = node.attrs.blockId as string | null
        if (!id || seen.has(id)) attrs = { ...node.attrs, blockId: newBlockId() }
        else seen.add(id)
        if (node.type.name === 'sectionBreak' && pasted) {
          const sectionId = node.attrs.sectionId as string | null
          if (sectionId && sections.has(sectionId)) {
            const copy = newId()
            sectionCopies.push([sectionId, copy])
            attrs = { ...(attrs ?? node.attrs), sectionId: copy }
          } else if (sectionId) sections.add(sectionId)
        }
        if (attrs) {
          tr.setNodeMarkup(pos, undefined, attrs)
          changed = true
        }
        return node.type.name !== 'paragraph'
      }

      if (pasted) {
        state.doc.descendants(visitNode)
      } else {
        const ranges: Array<[number, number]> = []
        const docSize = state.doc.content.size
        for (let txIndex = 0; txIndex < transactions.length; txIndex++) {
          const current = transactions[txIndex]!
          if (!current.docChanged || isChangeOrigin(current)) continue
          current.mapping.maps.forEach((stepMap, mapIndex) => {
            stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
              let from = newStart
              let to = newEnd
              for (let nextMap = mapIndex + 1; nextMap < current.mapping.maps.length; nextMap++) {
                from = current.mapping.maps[nextMap]!.map(from, -1)
                to = current.mapping.maps[nextMap]!.map(to, 1)
              }
              for (let nextTx = txIndex + 1; nextTx < transactions.length; nextTx++) {
                from = transactions[nextTx]!.mapping.map(from, -1)
                to = transactions[nextTx]!.mapping.map(to, 1)
              }
              from = Math.max(0, Math.min(docSize, from))
              to = Math.max(from, Math.min(docSize, to))
              // Expand to enclosing top-level block boundaries so split paragraphs are both visited.
              const $from = state.doc.resolve(from)
              const $to = state.doc.resolve(to)
              const start = $from.depth > 0 ? $from.before(1) : 0
              const end = $to.depth > 0 ? $to.after(1) : docSize
              ranges.push([start, end])
            })
          })
        }
        ranges.sort((a, b) => a[0] - b[0])
        const merged: Array<[number, number]> = []
        for (const [start, end] of ranges) {
          const prev = merged.at(-1)
          if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end)
          else merged.push([start, end])
        }
        for (const [start, end] of merged) {
          state.doc.nodesBetween(start, end, visitNode)
        }
      }
      if (sectionCopies.length) {
        const records = readSectionRecords(doc)
        transactLocal(doc, () => { for (const [from, to] of sectionCopies) createSection(doc, to, records[from] ?? {}) })
      }
      if (!changed) return null
      return tr.setMeta('addToHistory', true)
    },
  })
}

/** Keeps the outline store current. */
function outlinePlugin(outline: OutlineStore, model: DocumentModelStore): Plugin {
  let frame = 0
  return new Plugin({
    key: new PluginKey('documentOutline'),
    view: (view) => {
      const run = () => {
        frame = 0
        outline.update(documentOutline(view.state.doc, model.getSnapshot().styles))
      }
      const schedule = () => { if (!frame) frame = requestAnimationFrame(run) }
      const unsubscribe = model.subscribe(schedule)
      run()
      return {
        update: (_view, previous) => { if (!previous.doc.eq(view.state.doc)) schedule() },
        destroy: () => {
          unsubscribe()
          if (frame) cancelAnimationFrame(frame)
        },
      }
    },
  })
}

/**
 * Table rows laid out as flex rows in print layout, so a table can break between rows across
 * pages. Cells get their column widths here; tables with merged rows keep table layout.
 */
const tableRowsKey = new PluginKey<DecorationSet>('documentTableRows')

function tableRowsPlugin(): Plugin {
  const build = (doc: ProseMirrorNode) => {
    const decorations: Decoration[] = []
    doc.descendants((node, pos) => {
      if (node.type.name !== 'table') return node.isBlock && !node.isTextblock
      let merged = false
      node.descendants((cell) => {
        if ((cell.attrs.rowspan as number | undefined ?? 1) > 1) merged = true
        return !cell.isTextblock && !merged
      })
      if (merged) {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'pulpo-table-merged' }))
        return false
      }
      node.descendants((cell, offset) => {
        if (cell.type.name !== 'tableCell' && cell.type.name !== 'tableHeader') return cell.type.name === 'tableRow'
        const widths = cell.attrs.colwidth as number[] | null
        const width = widths?.every((value) => value > 0) ? widths.reduce((sum, value) => sum + value, 0) : null
        const span = (cell.attrs.colspan as number | undefined) ?? 1
        const style = width ? `flex: 0 0 ${width}px` : `flex: ${span} ${span} 0`
        decorations.push(Decoration.node(pos + 1 + offset, pos + 1 + offset + cell.nodeSize, { style }))
        return false
      })
      return false
    })
    return DecorationSet.create(doc, decorations)
  }
  return new Plugin<DecorationSet>({
    key: tableRowsKey,
    state: {
      init: (_, state) => build(state.doc),
      apply: (tr, value) => tr.docChanged ? build(tr.doc) : value,
    },
    props: { decorations: (state) => tableRowsKey.getState(state) ?? null },
  })
}

const draftKey = new PluginKey<{ from: number; to: number } | null>('documentCommentDraft')

/** Highlights the text a comment is being written on, following edits around it. */
function commentDraftPlugin(): Plugin {
  return new Plugin<{ from: number; to: number } | null>({
    key: draftKey,
    state: {
      init: () => null,
      apply: (tr, value) => {
        const meta = tr.getMeta(draftKey) as { from: number; to: number } | null | undefined
        if (meta !== undefined) return meta
        if (!value || !tr.docChanged) return value
        const from = tr.mapping.map(value.from, 1)
        const to = tr.mapping.map(value.to, -1)
        return to > from ? { from, to } : null
      },
    },
    props: {
      decorations: (state) => {
        const range = draftKey.getState(state)
        return range ? DecorationSet.create(state.doc, [Decoration.inline(range.from, range.to, { class: 'pulpo-comment-draft' })]) : null
      },
    },
  })
}

/** Starts (or with null, ends) the highlight of a comment being written. */
export function setCommentDraft(editor: Editor, range: { from: number; to: number } | null): void {
  editor.view.dispatch(editor.state.tr.setMeta(draftKey, range).setMeta('addToHistory', false))
}

/** The current range of the comment being written. */
export function commentDraftRange(state: EditorState): { from: number; to: number } | null {
  return draftKey.getState(state) ?? null
}

/** Clicks on comments and note references. */
function clickPlugin(hooks: DocumentEditorHooks): Plugin {
  return new Plugin({
    key: new PluginKey('documentClicks'),
    props: {
      handleClickOn: (_view, _pos, node) => {
        if (node.type.name === 'noteRef' && typeof node.attrs.noteId === 'string') {
          hooks.openNote(node.attrs.noteId)
          return false
        }
        return false
      },
      handleClick: (view, pos) => {
        const $pos = view.state.doc.resolve(pos)
        const marks = [...$pos.marks(), ...($pos.nodeAfter?.marks ?? [])]
        const comment = marks.find((mark) => mark.type.name === 'comment' && mark.attrs.threadId)
        if (comment) hooks.openComment(comment.attrs.threadId as string)
        return false
      },
    },
  })
}

const inTable = (state: EditorState) => {
  const { $from } = state.selection
  for (let depth = $from.depth; depth > 0; depth--) if ($from.node(depth).type.name === 'table') return true
  return false
}

function listItemAtCursor(state: EditorState): ProseMirrorNode | null {
  const { $from, empty } = state.selection
  if (!empty || $from.parent.type.name !== 'paragraph') return null
  return $from.parent
}

/** Turns `- `, `* `, `1. ` and `[] ` at a paragraph's start into lists. */
function listInputRules(config: DocumentEditorConfig, editor: () => Editor): InputRule[] {
  const rule = (find: RegExp, kind: 'bullet' | 'numbered' | 'checklist') => new InputRule({
    find,
    handler: ({ state, range }) => {
      if (!config.autoLists() || state.selection.$from.parent.type.name !== 'paragraph') return null
      if (state.selection.$from.parent.attrs.listId && state.selection.$from.parent.attrs.listId !== 'none') return null
      state.tr.delete(range.from, range.to)
      queueMicrotask(() => toggleList(editor(), config.doc, config.model.getSnapshot(), kind))
    },
  })
  return [rule(/^\s*([-*•])\s$/, 'bullet'), rule(/^(1[.)])\s$/, 'numbered'), rule(/^\[( ?)\]\s$/, 'checklist')]
}

function documentKeymap(config: DocumentEditorConfig) {
  return Extension.create({
    name: 'documentKeymap',
    priority: 900,
    addInputRules() {
      return listInputRules(config, () => this.editor)
    },
    addKeyboardShortcuts() {
      const model = () => config.model.getSnapshot()
      const shortcuts: Record<string, (props: { editor: Editor }) => boolean> = {
        'Mod-Alt-0': ({ editor }) => setParagraphStyle(editor, 'Normal'),
        'Mod-Shift-7': ({ editor }) => toggleList(editor, config.doc, model(), 'numbered'),
        'Mod-Shift-8': ({ editor }) => toggleList(editor, config.doc, model(), 'bullet'),
        'Mod-Shift-9': ({ editor }) => toggleList(editor, config.doc, model(), 'checklist'),
        'Mod-Shift-l': ({ editor }) => setTextAlign(editor, 'left'),
        'Mod-Shift-e': ({ editor }) => setTextAlign(editor, 'center'),
        'Mod-Shift-r': ({ editor }) => setTextAlign(editor, 'right'),
        'Mod-Shift-j': ({ editor }) => setTextAlign(editor, 'justify'),
        'Mod-]': ({ editor }) => changeIndent(editor, model(), 1),
        'Mod-[': ({ editor }) => changeIndent(editor, model(), -1),
        'Mod-.': ({ editor }) => editor.chain().focus().toggleMark('superscript').run(),
        'Mod-,': ({ editor }) => editor.chain().focus().toggleMark('subscript').run(),
        'Mod-Shift-x': ({ editor }) => editor.chain().focus().toggleMark('strike').run(),
        'Mod-Enter': ({ editor }) => editor.chain().focus().insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }]).run(),
        'Mod-k': () => { config.hooks.editLink(); return true },
        Tab: ({ editor }) => {
          if (inTable(editor.state)) return false
          const item = listItemAtCursor(editor.state)
          if (item && paragraphListKind(item, model())) return changeIndent(editor, model(), 1)
          if (!editor.state.selection.empty) return changeIndent(editor, model(), 1)
          return editor.chain().insertContent('\t').run()
        },
        'Shift-Tab': ({ editor }) => {
          if (inTable(editor.state)) return false
          return changeIndent(editor, model(), -1) || true
        },
        Enter: ({ editor }) => {
          const item = listItemAtCursor(editor.state)
          // Enter on an empty list item leaves the list, as in Docs and Word.
          if (item && item.content.size === 0 && paragraphListKind(item, model())) return removeFromList(editor, model())
          // At the end of a heading, the next paragraph takes the style's "next" style (Normal).
          const { $from, empty } = editor.state.selection
          const styleId = item?.attrs.styleId as string | null | undefined
          if (!empty || !item || !styleId || $from.parentOffset !== item.content.size) return false
          const next = model().styles.styles[styleId]?.next ?? null
          if (!next || next === styleId) return false
          return editor.chain().splitBlock().command(({ tr }) => {
            const pos = tr.selection.$from.before()
            const node = tr.doc.nodeAt(pos)
            if (node) tr.setNodeMarkup(pos, undefined, { ...node.attrs, styleId: next === 'Normal' ? null : next, outlineLevel: null })
            return true
          }).scrollIntoView().run()
        },
        Backspace: ({ editor }) => {
          const item = listItemAtCursor(editor.state)
          if (!item || editor.state.selection.$from.parentOffset !== 0) return false
          if (paragraphListKind(item, model())) return removeFromList(editor, model())
          return false
        },
      }
      HEADING_STYLE_IDS.forEach((styleId, index) => {
        shortcuts[`Mod-Alt-${index + 1}`] = ({ editor }) => setParagraphStyle(editor, styleId)
      })
      return shortcuts
    },
  })
}

function view(extension: AnyExtension, factory: NodeViewFactory): AnyExtension {
  return (extension as Node).extend({ addNodeView: () => factory })
}

/** The node views the Docs schema needs in the editor (same schema, editor-only rendering). */
export function withNodeViews(extensions: AnyExtension[], context: NodeViewContext, outline: OutlineStore): AnyExtension[] {
  return extensions.map((extension) => {
    switch (extension.name) {
      case 'image': return view(extension, ({ node, editor, getPos }) => new ImageView(node, editor, getPos, context))
      case 'inlineMath': return view(extension, ({ node, getPos }) => new MathView(node, getPos, context, false))
      case 'blockMath': return view(extension, ({ node, getPos }) => new MathView(node, getPos, context, true))
      case 'field': return view(extension, ({ node, getPos }) => new FieldView(node, getPos, context))
      case 'pageBreak':
      case 'sectionBreak': return view(extension, ({ node }) => new BreakView(node, context))
      case 'preservedInline': return view(extension, ({ node }) => new PreservedView(node, context, false))
      case 'preservedBlock': return view(extension, ({ node }) => new PreservedView(node, context, true))
      case 'tableOfContents': return view(extension, ({ node, editor }) => new TableOfContentsView(node, editor, context, outline.getSnapshot, outline.subscribe))
      default: return extension
    }
  })
}

/** Everything the document editor runs: the schema, collaboration, and the editing features. */
export function createDocumentEditorExtensions(config: DocumentEditorConfig): AnyExtension[] {
  const context: NodeViewContext = {
    assets: config.assets,
    layout: config.layout,
    labels: config.labels,
    editEquation: (pos) => config.hooks.editEquation(pos),
    sectionStart: (sectionId) => (sectionId ? config.model.getSnapshot().sections[sectionId]?.start : null) ?? 'nextPage',
  }
  const extensions: AnyExtension[] = [
    ...withNodeViews(createDocumentExtensions(), context, config.outline),
    Collaboration.configure({ document: config.doc, field: DOCUMENT_ROOTS.body, yUndoOptions: { undoManager: config.undoManager } }),
    SuggestionTyping,
    DocumentSuggesting.configure({ enabled: config.suggesting, author: config.author, newId }),
    DocumentLists.configure({ getModel: config.model.getSnapshot, labels: () => ({ checked: config.labels.checked, unchecked: config.labels.unchecked }) }),
    DocumentFind,
    DocumentPagination.configure({ getModel: config.model.getSnapshot, store: config.layout, pageless: config.pageless }),
    InvisibleCharacters.configure({ visible: false }),
    Dropcursor.configure({ color: 'var(--pulpo-doc-accent, #1a73e8)', width: 2 }),
    Gapcursor,
    FileHandler.configure({
      allowedMimeTypes: [...IMAGE_TYPES],
      onPaste: (editor, files) => config.hooks.insertImages(editor, files, null),
      onDrop: (editor, files, pos) => config.hooks.insertImages(editor, files, pos),
    }),
    documentKeymap(config),
    DictationKeys,
    Extension.create({
      name: 'documentPlugins',
      addProseMirrorPlugins: () => [blockIdPlugin(config.doc), outlinePlugin(config.outline, config.model), tableRowsPlugin(), clickPlugin(config.hooks), commentDraftPlugin()],
    }),
  ]
  if (config.awareness) extensions.push(CollaborationCaret.configure({ provider: { awareness: config.awareness }, user: config.user }))
  // Updating a preference must not replace the editor, its selection or its undo history.
  extensions.push(Typography.extend({
    addInputRules() {
      return (this.parent?.() ?? []).map((rule) => new InputRule({
        find: rule.find,
        undoable: rule.undoable,
        handler: (props) => config.smartQuotes() ? rule.handler(props) : null,
      }))
    },
  }).configure({ oneHalf: false, oneQuarter: false, threeQuarters: false, plusMinus: false, notEqual: false, laquo: false, raquo: false, multiplication: false, superscriptTwo: false, superscriptThree: false }))
  return extensions
}
