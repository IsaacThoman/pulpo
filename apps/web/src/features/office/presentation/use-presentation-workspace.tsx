/**
 * The presentation workspace as an editor frame wants it: the controller for a Y.Doc, the
 * toolbar, menus, shortcuts, the Slideshow button, and the body (`PresentationWorkspace.tsx`).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { ui } from '@/i18n/ui'
import type { OfficeMenu } from '@/features/office/chrome/menu-model'
import { officeShortcutLabel, type OfficeShortcut } from '@/features/office/chrome/use-office-shortcuts'
import type { AssetStore } from './assets'
import { PICTURE_TYPES } from './assets'
import { PresentationController } from './controller'
import { ControllerContext, WorkspaceActionsContext, type WorkspaceActions } from './hooks'
import { presentationShortcuts, usePresentationMenus } from './menus'
import { clipText } from './model/clipboard'
import { deckThemeChoice } from './model/themes'
import { SlideshowButton, WorkspaceBody } from './PresentationWorkspace'
import { PresentationToolbar } from './workspace/PresentationToolbar'

export interface PresentationWorkspaceOptions {
  doc: Y.Doc
  docId: string
  assets: AssetStore
  awareness?: Awareness | null
  user?: { name: string; color: string }
  /** Editing, or viewing only (read-only sessions, Viewing mode). */
  editable: boolean
  onNotice?: (message: string) => void
}

export interface PresentationWorkspace {
  controller: PresentationController
  /** The editor's own menus, for `mergeOfficeMenus(chrome.baseMenus, …)`. */
  menus: OfficeMenu[]
  toolbar: ReactNode
  shortcuts: OfficeShortcut[]
  /** The Slideshow button, for the header. */
  headerActions: ReactNode
  body: ReactNode
}

/** Controllers by document, so a render that runs twice (development) makes one. */
const controllers = new WeakMap<Y.Doc, PresentationController>()

function controllerFor(options: PresentationWorkspaceOptions, onNotice: (message: string) => void): PresentationController {
  const cached = controllers.get(options.doc)
  if (cached && !cached.destroyed) return cached
  const created = new PresentationController({ doc: options.doc, docId: options.docId, assets: options.assets, awareness: options.awareness, user: options.user, onNotice })
  controllers.set(options.doc, created)
  return created
}

/** The controller for a Y.Doc, made once and destroyed with the workspace. */
function useControllerFor(options: PresentationWorkspaceOptions): PresentationController {
  const latest = useRef(options)
  latest.current = options
  const onNotice = useCallback((message: string) => latest.current.onNotice?.(message), [])
  const [controller, setController] = useState(() => controllerFor(options, onNotice))
  useEffect(() => {
    const current = controllerFor(latest.current, onNotice)
    setController(current)
    return () => {
      current.destroy()
      if (controllers.get(current.doc) === current) controllers.delete(current.doc)
    }
  }, [options.doc, onNotice])
  controller.editable = options.editable
  return controller
}

export function usePresentationWorkspace(options: PresentationWorkspaceOptions): PresentationWorkspace {
  const controller = useControllerFor(options)
  const { editable } = options
  const pictures = useRef<HTMLInputElement>(null)
  const replacement = useRef<HTMLInputElement>(null)
  const themeFile = useRef<HTMLInputElement>(null)
  const replacing = useRef<string | null>(null)
  const editableRef = useRef(editable)
  editableRef.current = editable
  const onNotice = useRef(options.onNotice)
  onNotice.current = options.onNotice
  const notice = useCallback((message: string) => onNotice.current?.(message), [])

  const actions: WorkspaceActions = {
    pickPictures: () => pictures.current?.click(),
    pickReplacement: (elementId) => {
      replacing.current = elementId
      replacement.current?.click()
    },
    pickTheme: () => themeFile.current?.click(),
    pasteFromSystem: () => void pasteFromSystem(controller, notice),
  }

  const shortcuts = presentationShortcuts(controller, actions, () => editableRef.current)

  const inputs = (
    <>
      <input ref={pictures} type="file" multiple accept={PICTURE_TYPES.join(',')} hidden data-picture-input="" onChange={(event) => {
        const files = [...(event.target.files ?? [])]
        event.target.value = ''
        if (files.length) void controller.insertPictures(files)
      }} />
      <input ref={replacement} type="file" accept={PICTURE_TYPES.join(',')} hidden onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file && replacing.current) void controller.replacePicture(replacing.current, file)
      }} />
      <input ref={themeFile} type="file" accept=".pptx,.potx,application/vnd.openxmlformats-officedocument.presentationml.presentation" hidden onChange={(event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (file) void importTheme(controller, file, notice)
      }} />
    </>
  )

  const body = (
    <ControllerContext.Provider value={controller}>
      <WorkspaceActionsContext.Provider value={actions}>
        <WorkspaceBody editable={editable} />
        {inputs}
      </WorkspaceActionsContext.Provider>
    </ControllerContext.Provider>
  )

  const toolbar = (
    <ControllerContext.Provider value={controller}>
      <WorkspaceActionsContext.Provider value={actions}>
        <PresentationToolbar editable={editable} />
      </WorkspaceActionsContext.Provider>
    </ControllerContext.Provider>
  )

  const headerActions = (
    <ControllerContext.Provider value={controller}>
      <SlideshowButton />
    </ControllerContext.Provider>
  )

  const menus = usePresentationMenus(editable, controller, actions)
  return { controller, menus, toolbar, shortcuts, headerActions, body }
}

/* ------------------------------------------------------------------ outside the controller */

/** Edit › Paste: the system clipboard's pictures or text, or what was last copied here. */
async function pasteFromSystem(controller: PresentationController, notice: (message: string) => void): Promise<void> {
  if (!controller.editable) return
  try {
    const items = await navigator.clipboard.read()
    for (const item of items) {
      const type = item.types.find((candidate) => (PICTURE_TYPES as readonly string[]).includes(candidate))
      if (type) {
        await controller.insertPictures([await item.getType(type)])
        return
      }
    }
    const textItem = items.find((item) => item.types.includes('text/plain'))
    const text = textItem ? await (await textItem.getType('text/plain')).text() : ''
    const own = controller.lastClip
    if (own && (!text.trim() || text.trim() === clipText(own).trim())) {
      controller.paste(null)
      return
    }
    if (text.trim()) {
      controller.insertTextBox(undefined, text.replace(/\r\n?/g, '\n').trim())
      return
    }
  } catch {
    // Reading the clipboard was refused: use what was copied here.
  }
  if (!controller.paste(null)) notice(ui("Use {{shortcut}} to paste from the clipboard.", { shortcut: officeShortcutLabel({ key: 'v', mod: true }) }))
}

/** File › Import theme: takes the theme of another presentation and applies it. */
async function importTheme(controller: PresentationController, file: File, notice: (message: string) => void): Promise<void> {
  try {
    const [{ parsePptx }, bytes] = await Promise.all([import('@pulpo/office/presentation/pptx'), file.arrayBuffer()])
    const parsed = parsePptx(new Uint8Array(bytes))
    const choice = deckThemeChoice(parsed.deck)
    if (!choice) throw new Error('no theme')
    const named = { ...choice, name: choice.name || file.name.replace(/\.[^.]+$/, '') }
    controller.state.setState((state) => ({ importedThemes: [named, ...state.importedThemes.filter((item) => item.name !== named.name)], panel: 'theme' }))
    controller.applyTheme(named)
  } catch {
    notice(ui("Pulpo couldn't read a theme from that file. Choose a PowerPoint presentation (.pptx)."))
  }
}

