import type { ReactNode, RefObject } from 'react'
import type { FileNode, OfficeDocKind } from '@pulpo/contracts'
import type { DocSyncStatus } from '@pulpo/client-core/doc-sync'
import { cn } from '@/lib/utils'
import type { FileViewContext } from '@/features/files/file-view'
import { FileHeader, Presence, SyncIndicator } from '@/features/files/FileView'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import type { PresencePeer } from '@/features/files/editor/use-doc-session'
import { DownloadMenu } from './DownloadMenu'
import { ModeSwitch } from './ModeSwitch'
import type { OfficeEditMode } from './modes'
import { OfficeTitle } from './OfficeTitle'

/**
 * The title bar of a live Office document, built on the Files header so it lines up with every
 * other file view: the path, the kind's icon and the editable base name with its extension, who
 * else is editing, sync status, the mode switch, `actions` (Present, Share…), Show in folder, the
 * Download menu, and the split-view or panel buttons.
 */
export function OfficeHeader({
  node, ancestors, view, kind, status, peers, mode, modes, onModeChange, modeDisabled, onDownloadError, pdfFallback, sheet, titleRef, actions,
}: {
  node: FileNode | undefined
  ancestors: FileNode[]
  view: FileViewContext
  kind: OfficeDocKind
  status?: DocSyncStatus
  peers?: PresencePeer[]
  /** With `onModeChange`, shows the mode switch. */
  mode?: OfficeEditMode
  modes?: readonly OfficeEditMode[]
  onModeChange?: (mode: OfficeEditMode) => void
  modeDisabled?: boolean
  onDownloadError: (message: string) => void
  /** Print to PDF in the browser, for servers without the conversion service. */
  pdfFallback?: () => void
  /** The sheet a CSV download holds. */
  sheet?: string
  titleRef?: RefObject<HTMLInputElement | null>
  actions?: ReactNode
}) {
  const glyph = DOC_KIND_GLYPHS[kind]
  const Icon = glyph.icon
  return (
    <FileHeader
      node={node}
      ancestors={ancestors}
      view={view}
      title={node && (
        <div className="flex min-w-0 items-center gap-0.5">
          <Icon aria-hidden className={cn('size-5 shrink-0 @max-[20rem]/header:hidden', glyph.text, glyph.fill)} />
          <OfficeTitle node={node} kind={kind} inputRef={titleRef} />
        </div>
      )}
      download={<DownloadMenu node={node} kind={kind} onError={onDownloadError} pdfFallback={pdfFallback} sheet={sheet} />}
    >
      {peers && <Presence peers={peers} />}
      {status && <SyncIndicator status={status} />}
      {mode && onModeChange && <ModeSwitch mode={mode} modes={modes} onChange={onModeChange} disabled={modeDisabled} />}
      {actions}
    </FileHeader>
  )
}
