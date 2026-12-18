/**
 * The presentation editing workspace's body: the filmstrip, the stage, speaker notes, the side
 * panel, the slide sorter, dialogs, and the slide show. `usePresentationWorkspace` wires it to a
 * Y.Doc with the toolbar, menus, and shortcuts; `PresentationEditor` puts it in the Office frame.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Play } from 'lucide-react'
import { fontsForDeck } from '@pulpo/office/presentation/render'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { ToolbarSplitButton } from '@/features/office/chrome/Toolbar'
import { officeShortcutLabel } from '@/features/office/chrome/use-office-shortcuts'
import { loadSlideFonts } from './fonts'
import { useController, useDeck, useWorkspace } from './hooks'
import { keyRegion } from './menus'
import { PresentationDialogs } from './panels/Dialogs'
import { SidePanel } from './panels/SidePanel'
import { SlideShow } from './present/SlideShow'
import { Stage } from './stage/Stage'
import type { PresentationWorkspace } from './use-presentation-workspace'
import { NotesPane } from './workspace/NotesPane'
import { SlideList } from './workspace/SlideList'

const NARROW = 576

/** The Slideshow button for the header, with presenting from the start and presenter view. */
export function SlideshowButton() {
  const controller = useController()
  return (
    <ToolbarSplitButton
      label={ui("Slideshow")}
      menuLabel={ui("Slideshow options")}
      shortcut={{ label: officeShortcutLabel({ key: 'Enter', mod: true }) }}
      onClick={() => controller.present(false)}
      menu={<>
        <DropdownMenuItem onSelect={() => controller.present(false)}>{ui("Present from current slide")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => controller.present(true)}>{ui("Present from beginning")}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => controller.present(false, true)}>{ui("Presenter view")}</DropdownMenuItem>
      </>}
    >
      <Play />
    </ToolbarSplitButton>
  )
}

/* ------------------------------------------------------------------ body */

export function WorkspaceBody({ editable }: { editable: boolean }) {
  const controller = useController()
  const deck = useDeck()
  const view = useWorkspace((state) => state.view)
  const notesVisible = useWorkspace((state) => state.notesVisible)
  const filmstripVisible = useWorkspace((state) => state.filmstripVisible)
  const panel = useWorkspace((state) => state.panel)
  const presenting = useWorkspace((state) => Boolean(state.presenting))
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const [notesHeight, setNotesHeight] = useState(120)
  const resize = useRef<{ y: number; height: number } | null>(null)

  useLayoutEffect(() => {
    if (!root) return
    setWidth(root.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(root.clientWidth))
    observer.observe(root)
    return () => observer.disconnect()
  }, [root])
  const narrow = width > 0 && width < NARROW

  // Viewing mode ends text editing and any drawing tool.
  useEffect(() => {
    if (editable) return
    controller.endEditing()
    controller.setTool({ kind: 'select' })
  }, [editable, controller])

  // The deck's fonts (and their metric-compatible stand-ins) load before text is measured.
  const fontKey = JSON.stringify(Object.values(deck.themes).map((theme) => [theme.fonts.major.latin, theme.fonts.minor.latin]))
  useEffect(() => {
    void loadSlideFonts(fontsForDeck(controller.deck).webFonts)
  }, [fontKey, controller])

  // Copy, cut, and paste of slides and objects (text being typed is the editor's own).
  useEffect(() => {
    if (!root) return
    const owner = root.ownerDocument
    const inside = () => root.contains(owner.activeElement) || owner.activeElement === owner.body
    const typing = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('input, textarea, [contenteditable="true"]'))
    const onCopy = (event: ClipboardEvent) => {
      if (!inside() || typing(event.target) || keyRegion(controller) === 'other') return
      if (controller.copy(event.clipboardData, event.type === 'cut')) event.preventDefault()
    }
    const onPaste = (event: ClipboardEvent) => {
      if (!inside() || typing(event.target) || keyRegion(controller) === 'other') return
      if (controller.paste(event.clipboardData)) event.preventDefault()
    }
    owner.addEventListener('copy', onCopy)
    owner.addEventListener('cut', onCopy)
    owner.addEventListener('paste', onPaste)
    return () => {
      owner.removeEventListener('copy', onCopy)
      owner.removeEventListener('cut', onCopy)
      owner.removeEventListener('paste', onPaste)
    }
  }, [root, controller])

  const onResizeDown = (event: PointerEvent<HTMLDivElement>) => {
    resize.current = { y: event.clientY, height: notesHeight }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onResizeMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!resize.current || !root) return
    const next = resize.current.height - (event.clientY - resize.current.y)
    setNotesHeight(Math.max(48, Math.min(root.clientHeight * 0.6, next)))
  }

  return (
    <div ref={setRoot} className="relative flex h-full min-h-0 flex-col" data-presentation-workspace="" data-editable={editable ? 'true' : 'false'}>
      {view === 'grid' ? (
        <div className="min-h-0 flex-1 bg-muted/25" data-slide-sorter="">
          <SlideList variant="grid" editable={editable} />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1">
          {filmstripVisible && !narrow && (
            <div className="w-44 shrink-0 border-r bg-background" data-filmstrip="">
              <SlideList variant="strip" editable={editable} />
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="min-h-0 flex-1">
              <Stage editable={editable} />
            </div>
            {notesVisible && (
              <div className="relative shrink-0 border-t" style={{ height: notesHeight }}>
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label={ui("Resize speaker notes")}
                  className="absolute -top-1 right-0 left-0 z-10 h-2 cursor-row-resize"
                  onPointerDown={onResizeDown}
                  onPointerMove={onResizeMove}
                  onPointerUp={() => { resize.current = null }}
                />
                <NotesPane editable={editable} />
              </div>
            )}
            {filmstripVisible && narrow && (
              <div className="h-24 shrink-0 border-t bg-background" data-filmstrip="">
                <SlideList variant="row" editable={editable} />
              </div>
            )}
          </div>
          {panel && <SidePanel kind={panel} editable={editable} overlay={narrow} />}
        </div>
      )}
      <PresentationDialogs />
      {presenting && <SlideShow />}
    </div>
  )
}

/** A component wrapper for tests and fixtures: the toolbar above the body. */
export function PresentationWorkspaceView({ workspace, className }: { workspace: PresentationWorkspace; className?: string }) {
  return (
    <div className={cn('flex h-full min-h-0 flex-col', className)}>
      <div className="flex shrink-0 items-center gap-2 border-b px-2 py-1">{workspace.toolbar}{workspace.headerActions}</div>
      <div className="min-h-0 flex-1">{workspace.body}</div>
    </div>
  )
}
