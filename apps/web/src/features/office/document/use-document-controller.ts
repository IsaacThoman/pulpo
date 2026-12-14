import { useCallback, useEffect, useRef, useState } from 'react'
import { useEditorState } from '@tiptap/react'
import type { Editor, EditorEvents } from '@tiptap/core'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { ui, uit } from '@/i18n/ui'
import type { OfficeEditMode } from '@/features/office/chrome/modes'
import { isSupportedImage, type DocumentAssets } from './assets'
import { insertImageNode } from './editor/commands'
import { setCommentDraft as setDraftHighlight } from './editor/extensions'
import { formattingState, type CopiedFormat, type FormattingState } from './editor/formatting'
import type { DocumentModelSnapshot } from './editor/model'
import { useDocumentModel, useDocumentRuntime, useUndoState, type DocumentRuntime } from './use-document-runtime'

/** The dialogs of the document editor. */
export type DocumentDialog =
  | { kind: 'page-setup' }
  | { kind: 'word-count' }
  | { kind: 'details' }
  | { kind: 'shortcuts' }
  | { kind: 'link' }
  | { kind: 'image-options'; tab?: 'size' | 'alt' }
  | { kind: 'special-characters' }
  | { kind: 'equation'; pos: number | null; display: boolean }
  | { kind: 'paragraph' }
  | { kind: 'table-insert' | 'table-properties' }
  | { kind: 'preferences' }
  | { kind: 'columns' }
  | { kind: 'table-of-contents' }
  | { kind: 'date' }

/** How the user looks at the document; kept per device, as in Google Docs' View menu. */
export interface DocumentViewPrefs {
  printLayout: boolean
  ruler: boolean
  outline: boolean
  nonPrinting: boolean
  compact: boolean
}

export interface DocumentPrefs {
  smartQuotes: boolean
  autoLists: boolean
}

const VIEW_KEY = 'pulpo:document-view'
const PREFS_KEY = 'pulpo:document-prefs'
const DEFAULT_VIEW: DocumentViewPrefs = { printLayout: true, ruler: true, outline: false, nonPrinting: false, compact: false }
const DEFAULT_PREFS: DocumentPrefs = { smartQuotes: true, autoLists: true }

function readStored<T extends object>(key: string, fallback: T): T {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<T> | null
    return value && typeof value === 'object' ? { ...fallback, ...value } : fallback
  } catch {
    return fallback
  }
}

function useStored<T extends object>(key: string, fallback: T): [T, (patch: Partial<T>) => void] {
  const [value, setValue] = useState<T>(() => readStored(key, fallback))
  const update = useCallback((patch: Partial<T>) => {
    setValue((current) => {
      const next = { ...current, ...patch }
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* The choice still holds for this session. */ }
      return next
    })
  }, [key])
  return [value, update]
}

/** A comment being written on a range of the body. */
export interface CommentDraft {
  from: number
  to: number
}

/** The header, footer, or note being edited in place. */
export type StoryEdit =
  | { kind: 'header' | 'footer'; id: string; page: number }
  | { kind: 'note'; id: string }

export interface DocumentControllerOptions {
  doc: Y.Doc
  awareness: Awareness | null
  assets: DocumentAssets
  user: { name: string; color: string; id: string | null }
  mode: OfficeEditMode
  /** Whether the document can be edited at all (loaded, not trashed…). */
  editable: boolean
  title: string
  onError: (message: string) => void
  dictationEnabled: boolean
  /** The width the editor has, for the narrow layout (the side panel, a phone). */
  narrow: boolean
  /** A read-only file preview: no ruler, outline, or review margin. */
  preview?: boolean
}

export interface DocumentController {
  runtime: DocumentRuntime | null
  editor: Editor | null
  model: DocumentModelSnapshot | null
  formatting: FormattingState | null
  options: DocumentControllerOptions
  /** Edits allowed now: the document is editable and the mode isn't Viewing. */
  canEdit: boolean
  suggesting: boolean
  /** Pages drawn (print layout) or one flowing page (pageless). */
  pageless: boolean
  undo: { canUndo: boolean; canRedo: boolean }
  zoom: number | 'fit'
  setZoom: (zoom: number | 'fit') => void
  /** What "fit" works out to, set by the canvas. */
  fitZoom: number
  setFitZoom: (zoom: number) => void
  view: DocumentViewPrefs
  setView: (patch: Partial<DocumentViewPrefs>) => void
  prefs: DocumentPrefs
  setPrefs: (patch: Partial<DocumentPrefs>) => void
  dialog: DocumentDialog | null
  openDialog: (dialog: DocumentDialog) => void
  closeDialog: () => void
  find: { open: boolean; replace: boolean }
  openFind: (replace: boolean) => void
  closeFind: () => void
  activeThread: string | null
  setActiveThread: (threadId: string | null) => void
  commentDraft: CommentDraft | null
  startComment: () => void
  cancelComment: () => void
  commentsPanel: boolean
  setCommentsPanel: (open: boolean) => void
  story: StoryEdit | null
  setStory: (story: StoryEdit | null) => void
  paintFormat: CopiedFormat | null
  setPaintFormat: (format: CopiedFormat | null) => void
  pickImage: () => void
  insertImages: (editor: Editor, files: File[], pos: number | null) => void
  /** Starts or finishes voice typing (the canvas registers its dictation). */
  dictation: { toggle: () => void; register: (toggle: (() => void) | null) => void }
  undoAction: () => void
  redoAction: () => void
}

/** The document editor's state and actions, shared by the body, toolbar, menus, and shortcuts. */
export function useDocumentController(options: DocumentControllerOptions): DocumentController {
  const [view, setView] = useStored(VIEW_KEY, DEFAULT_VIEW)
  const [prefs, setPrefs] = useStored(PREFS_KEY, DEFAULT_PREFS)
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [fitZoom, setFitZoom] = useState(100)
  const [dialog, setDialog] = useState<DocumentDialog | null>(null)
  const [find, setFind] = useState({ open: false, replace: false })
  const [activeThread, setActiveThread] = useState<string | null>(null)
  const [commentDraft, setCommentDraft] = useState<CommentDraft | null>(null)
  const [commentsPanel, setCommentsPanel] = useState(false)
  const [story, setStory] = useState<StoryEdit | null>(null)
  const [paintFormat, setPaintFormat] = useState<CopiedFormat | null>(null)
  const dictationToggle = useRef<(() => void) | null>(null)
  const canEdit = options.editable && options.mode !== 'viewing'
  const suggesting = canEdit && options.mode === 'suggesting'
  const [settingsPageless, setSettingsPageless] = useState(false)
  const pageless = !options.preview && (settingsPageless || !view.printLayout || options.narrow)
  const onError = useRef(options.onError)
  onError.current = options.onError

  const insertImages = useCallback((editor: Editor, files: File[], pos: number | null) => {
    if (!editor.isEditable) return
    // Preserve picker order and map the drop location through edits while images decode.
    // In particular, the second image must not replace the first image's node selection.
    let at = pos ?? editor.state.selection.from
    const map = ({ transaction }: EditorEvents['transaction']) => { at = transaction.mapping.map(at, 1) }
    editor.on('transaction', map)
    const insert = async () => {
      for (const file of files) {
        if (editor.isDestroyed || !editor.isEditable) return
        if (!isSupportedImage(file)) {
          onError.current(uit`“${file.name}” isn't an image that can go in a document.`)
          continue
        }
        try {
          await options.assets.upload(file, {
            onPrepared: (image) => {
              if (editor.isDestroyed || !editor.isEditable) return
              const replace = pos === null && at === editor.state.selection.from && !editor.state.selection.empty
              insertImageNode(editor, image, replace ? null : at)
            },
          })
        } catch (error) {
          if (!editor.isDestroyed) onError.current(error instanceof Error ? error.message : ui("The image couldn't be uploaded."))
        }
      }
    }
    void insert().finally(() => editor.off('transaction', map))
  }, [options.assets])

  const pickImage = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/bmp'
    input.multiple = true
    input.onchange = () => {
      const editor = runtimeRef.current?.editor
      if (editor && input.files?.length) insertImages(editor, [...input.files], null)
    }
    input.click()
  }, [insertImages])

  const hooksRef = useRef({
    insertImages,
    openComment: (threadId: string) => { setActiveThread(threadId) },
    openNote: (noteId: string) => { setStory({ kind: 'note', id: noteId }) },
    editEquation: (pos: number) => { setDialog({ kind: 'equation', pos, display: false }) },
    editLink: () => { setDialog({ kind: 'link' }) },
  })
  hooksRef.current.insertImages = insertImages
  hooksRef.current.openComment = (id) => {
    setActiveThread(id)
    if (options.narrow && !options.preview) setCommentsPanel(true)
  }

  const runtime = useDocumentRuntime({
    doc: options.doc,
    awareness: options.awareness,
    assets: options.assets,
    user: { name: options.user.name, color: options.user.color },
    editable: canEdit,
    suggesting,
    pageless,
    smartQuotes: prefs.smartQuotes,
    autoLists: prefs.autoLists,
    hooks: hooksRef.current,
  })
  const runtimeRef = useRef(runtime)
  runtimeRef.current = runtime
  const model = useDocumentModel(runtime)
  useEffect(() => { setSettingsPageless(Boolean(model?.settings.pageless)) }, [model?.settings.pageless])
  const undo = useUndoState(runtime)
  const editor = runtime?.editor ?? null

  const formatting = useEditorState({
    editor,
    selector: ({ editor: current }) => current && model ? formattingState(current, model) : null,
  })

  // Non-printing characters on or off.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (view.nonPrinting && !options.preview) editor.commands.showInvisibleCharacters(true)
    else editor.commands.hideInvisibleCharacters()
  }, [editor, view.nonPrinting, options.preview])

  useEffect(() => {
    if (canEdit) return
    setStory(null)
    setPaintFormat(null)
    setCommentDraft(null)
    if (editor && !editor.isDestroyed) setDraftHighlight(editor, null)
  }, [canEdit, editor])

  const startComment = useCallback(() => {
    const current = runtimeRef.current?.editor
    if (!current?.isEditable) return
    const { from, to, empty } = current.state.selection
    if (empty) {
      // Like Google Docs: the word at the cursor.
      const $pos = current.state.selection.$from
      const text = $pos.parent.textBetween(0, $pos.parent.content.size, '', ' ')
      const offset = $pos.parentOffset
      const start = text.slice(0, offset).search(/[\p{L}\p{N}_]*$/u)
      const endMatch = /^[\p{L}\p{N}_]*/u.exec(text.slice(offset))
      const end = offset + (endMatch?.[0].length ?? 0)
      if (end > start && start >= 0) {
        const range = { from: $pos.start() + start, to: $pos.start() + end }
        setDraftHighlight(current, range)
        setCommentDraft(range)
        setActiveThread(null)
        setCommentsPanel(options.narrow)
        return
      }
      onError.current(ui("Select some text to comment on."))
      return
    }
    setDraftHighlight(current, { from, to })
    setCommentDraft({ from, to })
    setActiveThread(null)
    setCommentsPanel(options.narrow)
  }, [options.narrow])

  return {
    runtime,
    editor,
    model,
    formatting,
    options,
    canEdit,
    suggesting,
    pageless,
    undo,
    zoom,
    setZoom,
    fitZoom,
    setFitZoom,
    view,
    setView,
    prefs,
    setPrefs,
    dialog,
    openDialog: setDialog,
    closeDialog: useCallback(() => {
      setDialog(null)
      const editor = runtimeRef.current?.editor
      requestAnimationFrame(() => {
        if (editor && !editor.isDestroyed) editor.view.focus()
      })
    }, []),
    find,
    openFind: useCallback((replace: boolean) => setFind({ open: true, replace }), []),
    closeFind: useCallback(() => {
      setFind({ open: false, replace: false })
      runtimeRef.current?.editor.commands.focus()
    }, []),
    activeThread,
    setActiveThread,
    commentDraft,
    startComment,
    cancelComment: useCallback(() => {
      const current = runtimeRef.current?.editor
      if (current && !current.isDestroyed) setDraftHighlight(current, null)
      setCommentDraft(null)
    }, []),
    commentsPanel,
    setCommentsPanel,
    story,
    setStory,
    paintFormat,
    setPaintFormat,
    pickImage,
    insertImages,
    dictation: { toggle: () => dictationToggle.current?.(), register: (toggle) => { dictationToggle.current = toggle } },
    undoAction: () => {
      runtimeRef.current?.editor.commands.undo()
    },
    redoAction: () => {
      runtimeRef.current?.editor.commands.redo()
    },
  }
}
