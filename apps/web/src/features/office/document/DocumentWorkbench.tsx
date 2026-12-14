import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'
import { Button } from '@/components/ui/button'
import { ui, uit } from '@/i18n/ui'
import type { OfficeMenu } from '@/features/office/chrome/menu-model'
import type { OfficeEditMode } from '@/features/office/chrome/modes'
import type { OfficeShortcut } from '@/features/office/chrome/use-office-shortcuts'
import { documentActions } from './actions'
import type { DocumentAssets } from './assets'
import { DocumentCanvas } from './components/DocumentCanvas'
import { DocumentToolbar } from './components/DocumentToolbar'
import { DocumentDialogs } from './dialogs/DocumentDialogs'
import { shortcut } from './shortcuts'
import { useDocumentController, type DocumentController } from './use-document-controller'
import { documentMenus } from './use-document-menus'
import './document-editor.css'

/** Below this width the document flows as one page and comments open as a panel. */
const NARROW_WIDTH = 640

export interface DocumentWorkbenchOptions {
  doc: Y.Doc
  awareness: Awareness | null
  assets: DocumentAssets
  user: { name: string; color: string; id: string | null }
  mode: OfficeEditMode
  editable: boolean
  title: string
  onError: (message: string) => void
  dictationEnabled: boolean
  /** Set in the side panel. */
  panel: boolean
  /** A read-only file preview: no ruler, outline, or review margin. */
  preview?: boolean
}

export interface DocumentWorkbench {
  controller: DocumentController
  menus: OfficeMenu[]
  toolbar: ReactNode
  shortcuts: OfficeShortcut[]
  headerActions: ReactNode
  body: ReactNode
  print: () => void
}

/** Everything the document editor puts in the Office frame: menus, toolbar, shortcuts, and body. */
export function useDocumentWorkbench(options: DocumentWorkbenchOptions): DocumentWorkbench {
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(1024)
  const [fullscreen, setFullscreen] = useState(false)
  useLayoutEffect(() => {
    const element = container.current
    if (!element) return
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!fullscreen) return
    // Menus and dialogs are portalled to document.body, outside the editor itself.
    const root = container.current?.closest<HTMLElement>('[data-office-editor]')
    if (!root) return
    root.dataset.documentFullscreen = ''
    const update = () => { if (!document.fullscreenElement) setFullscreen(false) }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.fullscreenElement) setFullscreen(false)
    }
    document.addEventListener('fullscreenchange', update)
    document.addEventListener('keydown', escape)
    return () => {
      delete root.dataset.documentFullscreen
      document.removeEventListener('fullscreenchange', update)
      document.removeEventListener('keydown', escape)
      if (document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => undefined)
    }
  }, [fullscreen])
  const narrow = options.panel || width < NARROW_WIDTH
  const controller = useDocumentController({ ...options, narrow })
  const actions = documentActions(controller)
  const toggleFullscreen = useCallback(() => {
    if (!fullscreen) void document.documentElement.requestFullscreen?.().catch(() => undefined)
    setFullscreen(!fullscreen)
  }, [fullscreen])

  const menus = documentMenus(controller, { fullscreen: toggleFullscreen, isFullscreen: fullscreen })
  const shortcuts: OfficeShortcut[] = [
    shortcut('find', actions.find),
    shortcut('replace', actions.replace),
    shortcut('comment', actions.comment),
    shortcut('shortcuts', () => controller.openDialog({ kind: 'shortcuts' })),
    shortcut('print', actions.print),
    shortcut('wordCount', () => controller.openDialog({ kind: 'word-count' })),
    shortcut('link', actions.link),
    shortcut('larger', () => actions.stepFontSize(1)),
    shortcut('smaller', () => actions.stepFontSize(-1)),
    shortcut('clearFormatting', actions.clearFormatting),
    shortcut('copyFormat', actions.copyFormat),
    shortcut('pasteFormat', actions.pasteFormat),
    shortcut('outline', () => controller.setView({ outline: !controller.view.outline })),
  ]
  const open = controller.model?.comments.filter((thread) => !thread.resolved).length ?? 0
  const headerActions = (
    <Button
      size="sm"
      variant={controller.commentsPanel ? 'secondary' : 'ghost'}
      className="h-8 gap-1.5 px-2"
      aria-label={open ? uit`Comments (${open} open)` : ui("Comments")}
      title={ui("Open comment history")}
      aria-pressed={controller.commentsPanel}
      onClick={() => controller.setCommentsPanel(!controller.commentsPanel)}
    >
      <MessageSquare />
      {open > 0 && <span className="tabular-nums text-xs">{open}</span>}
    </Button>
  )
  const body = (
    <div ref={container} className="h-full" data-document-editor>
      <DocumentCanvas controller={controller} />
      <DocumentDialogs controller={controller} />
    </div>
  )
  return {
    controller,
    menus,
    toolbar: controller.view.compact ? null : <DocumentToolbar controller={controller} width={width} />,
    shortcuts,
    headerActions,
    body,
    print: actions.print,
  }
}
