import { Fragment, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { FileNode } from '@pulpo/contracts'
import { Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ui, uit } from '@/i18n/ui'
import { useAuth } from '@/stores/auth'
import { downloadFile, saveBlob } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'
import { withPendingToast } from './download-progress'
import { waitForRendition } from './renditions'
import { convertedFileName, uploadDownloadChoices, type UploadDownloadChoice } from './upload-downloads'

export interface DownloadNotice {
  message: string
  tone: 'warning' | 'error'
}

/**
 * The header's Download button for an uploaded Office file: the original, the PDF, and (legacy
 * files) the current Office format. Copies are made by the server; a toast says so while it works.
 */
export function UploadDownloadMenu({ node, onNotice }: { node: FileNode; onNotice: (notice: DownloadNotice | null) => void }) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const conversionEnabled = useAuth((state) => state.officeConversionEnabled)
  const [busy, setBusy] = useState<UploadDownloadChoice['id'] | null>(null)
  const choices = uploadDownloadChoices(node, conversionEnabled)

  const download = async (choice: UploadDownloadChoice) => {
    if (busy || choice.unavailable) return
    onNotice(null)
    setBusy(choice.id)
    try {
      if (choice.id === 'original') {
        await downloadFile(node)
        return
      }
      const name = convertedFileName(node.name, choice.extension)
      const format = choice.id
      const { blob, truncated } = await withPendingToast(uit`Preparing “${name}”…`, () => waitForRendition(queryClient, userId, node, format))
      if (format === 'pdf' && truncated) {
        // Sheets can have thousands of printed pages. Keep the bounded PDF
        // distinguishable from a complete export, even after leaving Files.
        const base = name.slice(0, -choice.extension.length)
        saveBlob(blob, uit`${base} (preview).pdf`)
        onNotice({ tone: 'warning', message: ui("The downloaded PDF contains only the first pages. Download the original file for the complete spreadsheet.") })
      } else saveBlob(blob, name)
    } catch (cause) {
      onNotice({ tone: 'error', message: filesErrorMessage(cause, node.name) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={ui("Download")} aria-busy={busy !== null}>
              {busy ? <Loader2 className="animate-spin" /> : <Download />}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{ui("Download")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{ui("Download as")}</DropdownMenuLabel>
        {choices.map((choice, index) => (
          <Fragment key={choice.id}>
            {index === 1 && <DropdownMenuSeparator />}
            <DropdownMenuItem data-format={choice.id} disabled={choice.unavailable !== null || busy !== null} onSelect={() => void download(choice)}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{choice.label} {choice.extension && <span className="text-muted-foreground">({choice.extension})</span>}</span>
                {choice.unavailable && <span className="text-xs text-muted-foreground">{choice.unavailable}</span>}
              </span>
              {busy === choice.id && <Loader2 className="animate-spin" />}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
