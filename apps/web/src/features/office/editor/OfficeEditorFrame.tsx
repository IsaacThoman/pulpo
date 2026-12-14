import { useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ui, uit } from '@/i18n/ui'
import type { FileViewContext } from '@/features/files/file-view'
import { DocStatusAlert, FileAlert, SuggestionBanner } from '@/features/files/FileView'
import { MenuBar } from '@/features/office/chrome/MenuBar'
import type { OfficeMenu } from '@/features/office/chrome/menu-model'
import { OfficeHeader } from '@/features/office/chrome/OfficeHeader'
import { useOfficeShortcuts, type OfficeShortcut } from '@/features/office/chrome/use-office-shortcuts'
import type { OfficeEditorChrome } from './use-office-chrome'
import type { OfficeDocumentState } from './use-office-document'

const NO_SHORTCUTS: readonly OfficeShortcut[] = []

/**
 * The frame every Office editor renders in: the header, the suggestion banner and alert rows, the
 * menu bar, an optional toolbar row, then the editor's body filling the rest. Editors pass their
 * menus (`mergeOfficeMenus(chrome.baseMenus, own)`), toolbar, shortcuts, and header actions.
 */
export function OfficeEditorFrame({ document, view, chrome, menus, toolbar, shortcuts = NO_SHORTCUTS, headerActions, children }: {
  document: OfficeDocumentState
  view: FileViewContext
  chrome: OfficeEditorChrome
  /** Defaults to the base menus. */
  menus?: readonly OfficeMenu[]
  toolbar?: ReactNode
  /** Keys handled anywhere in this editor (and only here). */
  shortcuts?: readonly OfficeShortcut[]
  headerActions?: ReactNode
  children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  useOfficeShortcuts(root, shortcuts)
  const { node, ancestors, kind, status, peers } = document
  return (
    <div ref={root} data-office-editor={kind} className="@container/office flex h-full min-h-0 flex-col">
      <OfficeHeader
        node={node}
        ancestors={ancestors}
        view={view}
        kind={kind}
        status={status}
        peers={peers}
        mode={chrome.modes.length ? chrome.mode : undefined}
        modes={chrome.modes}
        onModeChange={chrome.setMode}
        modeDisabled={!document.editable}
        onDownloadError={chrome.setNotice}
        pdfFallback={chrome.pdfFallback}
        sheet={chrome.sheet}
        titleRef={chrome.titleRef}
        actions={headerActions}
      />
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />
      <DocStatusAlert status={status} problem={document.problem} notice={null} parentPath={document.parentPath} />
      {chrome.notice && (
        <FileAlert
          tone="error"
          action={<Button size="icon-sm" variant="ghost" aria-label={ui("Dismiss")} onClick={() => chrome.setNotice(null)}><X /></Button>}
        >
          {chrome.notice}
        </FileAlert>
      )}
      {/* Dense rows of controls: tooltips come quickly, as in the Files selection bar. */}
      <TooltipProvider delayDuration={250}>
        <div className="flex shrink-0 items-center border-b bg-background px-2 py-0.5 sm:px-3">
          <MenuBar menus={menus ?? chrome.baseMenus} />
        </div>
        {toolbar && <div className="flex shrink-0 items-center gap-2 border-b bg-background/95 px-2 py-1 backdrop-blur sm:px-3">{toolbar}</div>}
      </TooltipProvider>
      <div className="relative min-h-0 flex-1">{children}</div>
      <span className="sr-only" aria-live="polite">{peers.length === 1 ? ui("1 other session is editing") : peers.length ? uit`${peers.length} other sessions are editing` : ''}</span>
    </div>
  )
}
