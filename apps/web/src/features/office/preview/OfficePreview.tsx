import { lazy, Suspense, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { needsConverter, type FileImportPreview, type FileNode, type OfficeDocKind } from '@pulpo/contracts'
import { Download, Loader2, Pencil } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ui } from '@/i18n/ui'
import { formatBytes } from '@/lib/attachments'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { downloadFile, fetchFileBlob, fetchImportPreview, filesQueryKey, importOfficeFile } from '@/features/files/api'
import { fileKindLabel, filesErrorMessage } from '@/features/files/file-display'
import type { FileViewContext } from '@/features/files/file-view'
import { FileAlert, FileHeader, SuggestionBanner } from '@/features/files/FileView'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import { useOfficeDocKinds } from '@/features/office/kinds'
import { OfficeBodySkeleton } from '../OfficeEditorLoading'
import { OfficeImportDialog } from './OfficeImportDialog'

const SpreadsheetPreview = lazy(() => import('../spreadsheet/SpreadsheetPreview'))

/** Why Edit is unavailable for this upload here, or null when it can be edited. */
function useEditBlocker(node: FileNode, kind: OfficeDocKind): string | null {
  const kinds = useOfficeDocKinds()
  const conversionEnabled = useAuth((state) => state.officeConversionEnabled)
  if (node.trashedAt) return ui("Restore this file from the trash to edit it.")
  if (!kinds.includes(kind)) return ui("Editing this kind of file isn't available on this server.")
  if (needsConverter(node.name) && !conversionEnabled) return ui("Editing this format needs the conversion service, which isn't set up on this server.")
  return null
}

/**
 * Edit: the dry run, then the dialog when the import changes anything, then the import in place
 * (the same file becomes a live document, so links and shortcuts keep working).
 */
function useOfficeImport(node: FileNode) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const [preview, setPreview] = useState<FileImportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const confirm = async () => {
    setBusy(true)
    try {
      await importOfficeFile(node.id, { expectedChecksum: node.contentChecksum ?? undefined })
      // The route re-reads the node, now a live document, and opens its editor.
      await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
      setPreview(null)
    } catch (cause) {
      setNotice(filesErrorMessage(cause))
      setPreview(null)
    } finally {
      setBusy(false)
    }
  }

  const start = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const dryRun = await fetchImportPreview(node.id)
      if (dryRun.warnings.length || dryRun.unsupported.length || dryRun.targetName !== node.name) setPreview(dryRun)
      else await confirm()
    } catch (cause) {
      setNotice(filesErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return { preview, busy, notice, setNotice, start, confirm, cancel: () => setPreview(null) }
}

function EditButton({ blocker, busy, onEdit, size = 'sm', variant }: {
  blocker: string | null
  busy: boolean
  onEdit: () => void
  size?: 'sm' | 'default'
  variant?: 'outline'
}) {
  const button = (
    <Button size={size} variant={variant} disabled={busy || blocker !== null} onClick={onEdit}>
      {busy ? <Loader2 className="animate-spin" /> : <Pencil />} {ui("Edit")}
    </Button>
  )
  if (!blocker) return button
  // A disabled button gets no pointer events; its wrapper shows why.
  return (
    <Tooltip>
      <TooltipTrigger asChild><span tabIndex={0} className="rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">{button}</span></TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64">{blocker}</TooltipContent>
    </Tooltip>
  )
}

/**
 * An uploaded Word, Excel, PowerPoint, OpenDocument, or legacy Office file: read-only, with Edit
 * to turn it into a live document. The body is the file's preview.
 */
export function OfficePreview({ node, ancestors, view, kind }: {
  node: FileNode
  ancestors: FileNode[]
  view: FileViewContext
  kind: OfficeDocKind
}) {
  const edit = useOfficeImport(node)
  const [failedPreview, setFailedPreview] = useState<string | null>(null)
  const previewKey = `${node.id}:${node.revision}`
  const showSheet = kind === 'spreadsheet' && !needsConverter(node.name) && failedPreview !== previewKey
  const blocker = useEditBlocker(node, kind)
  const glyph = DOC_KIND_GLYPHS[kind]
  const Icon = glyph.icon
  const download = () => void downloadFile(node).catch((cause: unknown) => edit.setNotice(filesErrorMessage(cause)))

  return (
    <div data-office-preview={kind} className="flex h-full min-h-0 flex-col">
      <FileHeader node={node} ancestors={ancestors} view={view} onDownload={download}>
        <span className={cn('text-xs text-muted-foreground', view.layout === 'panel' ? 'hidden' : 'hidden sm:inline')}>{ui("Read-only")}</span>
        <EditButton blocker={blocker} busy={edit.busy} onEdit={() => void edit.start()} />
      </FileHeader>
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />
      {edit.notice && <FileAlert tone="error">{edit.notice}</FileAlert>}
      <div className="min-h-0 flex-1 overflow-auto bg-muted/20">
        {showSheet ? (
          <Suspense fallback={<OfficeBodySkeleton kind="spreadsheet" />}>
            <SpreadsheetPreview
              key={previewKey}
              node={node}
              loadFile={async (signal) => new Uint8Array(await (await fetchFileBlob(node, signal)).arrayBuffer())}
              onUnsupported={() => setFailedPreview(previewKey)}
            />
          </Suspense>
        ) : (
          <div className="grid h-full min-h-64 place-items-center p-6">
            <div className="flex max-w-sm flex-col items-center gap-3 text-center">
              <Icon className={cn('size-12', glyph.text)} strokeWidth={1.5} />
              <div>
                <p className="font-medium break-all">{node.name}</p>
                <p className="text-sm text-muted-foreground">{fileKindLabel(node)} · <span className="tabular-nums">{formatBytes(node.sizeBytes)}</span></p>
              </div>
              <p className="text-sm text-muted-foreground">{ui("A preview of this file isn't available yet. Download it, or edit it in Pulpo.")}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" onClick={download}><Download /> {ui("Download")}</Button>
                <EditButton blocker={blocker} busy={edit.busy} onEdit={() => void edit.start()} variant="outline" />
              </div>
            </div>
          </div>
        )}
      </div>
      <OfficeImportDialog kind={kind} preview={edit.preview} busy={edit.busy} onCancel={edit.cancel} onConfirm={() => void edit.confirm()} />
    </div>
  )
}
