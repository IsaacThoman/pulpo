import { useEffect, useRef, useState, type RefObject } from 'react'
import { needsConverter, type FileNode, type OfficeDocKind } from '@pulpo/contracts'
import { Loader2, Pencil, RotateCcw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { downloadFile } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'
import type { FileViewContext } from '@/features/files/file-view'
import { FileAlert, FileHeader, SuggestionBanner } from '@/features/files/FileView'
import { useOfficeDocKinds } from '@/features/office/kinds'
import { OfficeImportDialog } from './OfficeImportDialog'
import { OfficePreviewBody } from './OfficePreviewBody'
import { UploadDownloadMenu, type DownloadNotice } from './UploadDownloadMenu'
import { useOfficeImport } from './use-office-import'

/** Why Edit is unavailable for this upload here, or null when it can be edited. */
function useEditBlocker(node: FileNode, kind: OfficeDocKind): string | null {
  const kinds = useOfficeDocKinds()
  const conversionEnabled = useAuth((state) => state.officeConversionEnabled)
  if (node.trashedAt) return ui("Restore this file from the trash to edit it.")
  if (!kinds.includes(kind)) return ui("Editing this kind of file isn't available on this server.")
  if (needsConverter(node.name) && !conversionEnabled) return ui("Editing this format needs the conversion service, which isn't set up on this server.")
  return null
}

function EditButton({ blocker, busy, onEdit, focusRef, size = 'sm', variant }: {
  blocker: string | null
  busy: boolean
  onEdit: () => void
  focusRef?: RefObject<HTMLElement | null>
  size?: 'sm' | 'default'
  variant?: 'outline'
}) {
  const button = (
    <Button
      ref={blocker ? undefined : (focusRef as RefObject<HTMLButtonElement | null>)}
      size={size}
      variant={variant}
      disabled={busy || blocker !== null}
      aria-keyshortcuts="E"
      onClick={onEdit}
    >
      {busy ? <Loader2 className="animate-spin" /> : <Pencil />} {ui("Edit")}
    </Button>
  )
  if (!blocker) return button
  // A disabled button gets no pointer events or keyboard focus; its wrapper shows why.
  return (
    <Tooltip>
      <TooltipTrigger asChild><span ref={focusRef} tabIndex={0} className="rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">{button}</span></TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64">{blocker}</TooltipContent>
    </Tooltip>
  )
}

/** Whether a key press went to something that takes typing (the PDF viewer's find box, a field). */
function typingTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
}

/**
 * An uploaded Word, Excel, PowerPoint, OpenDocument, or legacy Office file: read-only, with Edit
 * to turn it into a live document, and Download (the file, its PDF, and legacy files in the
 * current format). The body is the best preview this server and browser can make.
 */
export function OfficePreview({ node, ancestors, view, kind }: {
  node: FileNode
  ancestors: FileNode[]
  view: FileViewContext
  kind: OfficeDocKind
}) {
  const edit = useOfficeImport(node)
  const blocker = useEditBlocker(node, kind)
  const [notice, setNotice] = useState<DownloadNotice | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const editTarget = useRef<HTMLElement>(null)
  const download = () => {
    setNotice(null)
    void downloadFile(node).catch((cause: unknown) => setNotice({ tone: 'error', message: filesErrorMessage(cause) }))
  }
  const startEdit = () => {
    setNotice(null)
    edit.start()
  }

  // E moves to Edit, as in Office's viewers; Enter or Space then edits.
  useEffect(() => {
    const element = root.current
    if (!element) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key.toLowerCase() !== 'e' || event.metaKey || event.ctrlKey || event.altKey || typingTarget(event.target)) return
      event.preventDefault()
      editTarget.current?.focus()
    }
    element.addEventListener('keydown', onKey)
    return () => element.removeEventListener('keydown', onKey)
  }, [])

  const message = notice?.message ?? edit.notice
  return (
    <div ref={root} data-office-preview={kind} className="flex h-full min-h-0 flex-col">
      <FileHeader node={node} ancestors={ancestors} view={view} download={<UploadDownloadMenu node={node} onNotice={setNotice} />}>
        <span className={cn('text-xs text-muted-foreground', view.layout === 'panel' ? 'hidden' : 'hidden @[30rem]/header:inline')}>{ui("Read-only")}</span>
        <EditButton blocker={blocker} busy={edit.busy} onEdit={startEdit} focusRef={editTarget} />
      </FileHeader>
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />
      {message && (
        <FileAlert
          tone={notice?.tone ?? 'error'}
          action={<>
            {!notice && edit.retry && <Button size="sm" variant="outline" onClick={edit.retry}><RotateCcw /> {ui("Try again")}</Button>}
            <Button size="icon-sm" variant="ghost" aria-label={ui("Dismiss")} onClick={() => { setNotice(null); edit.dismiss() }}><X /></Button>
          </>}
        >
          {message}
        </FileAlert>
      )}
      <div className="min-h-0 flex-1 overflow-hidden">
        <OfficePreviewBody
          // A new upload in its place starts over (its renditions are of other bytes).
          key={node.contentChecksum ?? node.revision}
          node={node}
          kind={kind}
          onDownload={download}
          actions={!blocker && <EditButton blocker={null} busy={edit.busy} onEdit={startEdit} variant="outline" />}
        />
      </div>
      <OfficeImportDialog
        kind={kind}
        name={node.name}
        open={edit.dialog}
        state={edit.state}
        converted={edit.converted}
        onCancel={edit.cancel}
        onConfirm={edit.confirm}
        onRetry={edit.retry}
      />
    </div>
  )
}
