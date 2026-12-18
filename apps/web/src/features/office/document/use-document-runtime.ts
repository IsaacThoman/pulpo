import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Editor } from '@tiptap/react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { ui, uit } from '@/i18n/ui'
import type { DocumentAssets } from './assets'
import { createDocumentEditorExtensions, createUndoManager, OutlineStore, trackSyncOrigin, type DocumentEditorHooks } from './editor/extensions'
import { MODEL_CHANGED_META } from './editor/lists'
import { DocumentModelStore, newId, type DocumentModelSnapshot } from './editor/model'
import { PageLayoutStore } from './editor/pagination'
import type { SuggestionAuthor } from './editor/suggesting'

/** One open document's editor and the stores around it. */
export interface DocumentRuntime {
  editor: Editor
  doc: Y.Doc
  undoManager: Y.UndoManager
  model: DocumentModelStore
  layout: PageLayoutStore
  outline: OutlineStore
  assets: DocumentAssets
  /** This editing session's change set, for suggestions made in Suggesting mode. */
  changeId: string
}

export interface DocumentRuntimeOptions {
  doc: Y.Doc
  awareness: Awareness | null
  assets: DocumentAssets
  user: { name: string; color: string }
  /** Whether edits may be made now (the document's state and the mode). */
  editable: boolean
  suggesting: boolean
  pageless: boolean
  smartQuotes: boolean
  autoLists: boolean
  hooks: DocumentEditorHooks
}

/**
 * Creates the editor once the document is ready (it must not mount on an unloaded Y.Doc) and
 * keeps its live options current. Null until created.
 */
export function useDocumentRuntime(options: DocumentRuntimeOptions): DocumentRuntime | null {
  const [runtime, setRuntime] = useState<DocumentRuntime | null>(null)
  const live = useRef(options)
  live.current = options
  const { doc, awareness, assets } = options

  useEffect(() => {
    const model = new DocumentModelStore(doc)
    const layout = new PageLayoutStore()
    const outline = new OutlineStore()
    const undoManager = createUndoManager(doc)
    const changeId = newId()
    const author = (): SuggestionAuthor => ({ name: live.current.user.name, changeId })
    const editor = new Editor({
      extensions: createDocumentEditorExtensions({
        doc,
        awareness,
        user: live.current.user,
        undoManager,
        model,
        layout,
        outline,
        assets,
        labels: {
          pageBreak: ui("Page break"),
          sectionBreak: (start) => start === 'continuous' ? ui("Section break (continuous)") : start === 'oddPage' ? ui("Section break (odd page)") : start === 'evenPage' ? ui("Section break (even page)") : ui("Section break (next page)"),
          tableOfContents: ui("Table of contents"),
          tableOfContentsEmpty: ui("Add headings (Format › Paragraph styles) and they will appear in your table of contents."),
          equation: ui("Equation"),
          emptyEquation: ui("Empty equation"),
          preserved: (label) => label ? uit`${label} (kept from the original file)` : ui("Content kept from the original file"),
          uploading: (percent) => uit`Uploading image, ${percent}%`,
          uploadFailed: ui("Upload failed"),
          imageMissing: ui("Image unavailable"),
          resizeImage: ui("Resize image"),
          checked: ui("Checked"),
          unchecked: ui("Not checked"),
        },
        suggesting: () => live.current.suggesting,
        author,
        pageless: () => live.current.pageless,
        smartQuotes: () => live.current.smartQuotes,
        autoLists: () => live.current.autoLists,
        hooks: {
          insertImages: (...args) => live.current.hooks.insertImages(...args),
          openComment: (threadId) => live.current.hooks.openComment(threadId),
          openNote: (noteId) => { if (live.current.editable) live.current.hooks.openNote(noteId) },
          editEquation: (pos) => { if (live.current.editable) live.current.hooks.editEquation(pos) },
          editLink: () => { if (live.current.editable) live.current.hooks.editLink() },
        },
      }),
      editable: live.current.editable,
      editorProps: {
        attributes: {
          class: 'pulpo-document-body',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': ui("Document body"),
          spellcheck: 'true',
        },
      },
    })
    trackSyncOrigin(editor, undoManager)
    // Styles, lists, and sections live outside the body: redraw what depends on them.
    const unsubscribe = model.subscribe(() => {
      if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(MODEL_CHANGED_META, true).setMeta('addToHistory', false))
    })
    setRuntime({ editor, doc, undoManager, model, layout, outline, assets, changeId })
    return () => {
      unsubscribe()
      setRuntime(null)
      editor.destroy()
      undoManager.destroy()
      model.destroy()
    }
  }, [doc, awareness, assets])

  useEffect(() => {
    if (runtime && runtime.editor.isEditable !== options.editable) runtime.editor.setEditable(options.editable)
  }, [runtime, options.editable])

  // Pages on or off: lay out again.
  useEffect(() => {
    runtime?.layout.relayout()
    if (runtime && !runtime.editor.isDestroyed) runtime.editor.view.dispatch(runtime.editor.state.tr.setMeta(MODEL_CHANGED_META, true).setMeta('addToHistory', false))
  }, [runtime, options.pageless])

  // Carets show the user's name.
  useEffect(() => {
    if (runtime && awareness) awareness.setLocalStateField('user', { name: options.user.name, color: options.user.color })
  }, [runtime, awareness, options.user.name, options.user.color])

  return runtime
}

const EMPTY_SUBSCRIBE = () => () => undefined

/** The document's side maps as React state. */
export function useDocumentModel(runtime: DocumentRuntime | null): DocumentModelSnapshot | null {
  return useSyncExternalStore(runtime?.model.subscribe ?? EMPTY_SUBSCRIBE, runtime ? runtime.model.getSnapshot : () => null)
}

/** Whether the undo manager can undo or redo, as React state. */
export function useUndoState(runtime: DocumentRuntime | null): { canUndo: boolean; canRedo: boolean } {
  const [state, setState] = useState({ canUndo: false, canRedo: false })
  useEffect(() => {
    if (!runtime) return
    const { undoManager } = runtime
    const update = () => setState((current) => {
      const next = { canUndo: undoManager.undoStack.length > 0, canRedo: undoManager.redoStack.length > 0 }
      return next.canUndo === current.canUndo && next.canRedo === current.canRedo ? current : next
    })
    update()
    undoManager.on('stack-item-added', update)
    undoManager.on('stack-item-popped', update)
    undoManager.on('stack-cleared', update)
    return () => {
      undoManager.off('stack-item-added', update)
      undoManager.off('stack-item-popped', update)
      undoManager.off('stack-cleared', update)
    }
  }, [runtime])
  return state
}
