import { Download, Loader2 } from 'lucide-react'
import type { DocKind, FileNode } from '@pulpo/contracts'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ui } from '@/i18n/ui'
import { useOfficeDownload } from './downloads'

/**
 * The header's Download button for a live document: its own format first (.docx, .xlsx, .pptx),
 * then PDF and the other formats its kind exports, made by the server from the current state.
 */
export function DownloadMenu({ node, kind, onError, pdfFallback, sheet }: {
  node: FileNode | undefined
  kind: DocKind
  onError: (message: string) => void
  pdfFallback?: () => void
  sheet?: string
}) {
  const { choices, busy, available, download } = useOfficeDownload(node, kind, { onError, pdfFallback, sheet })
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild disabled={!node}>
            <Button variant="ghost" size="icon-sm" aria-label={ui("Download")} aria-busy={busy !== null}>
              {busy ? <Loader2 className="animate-spin" /> : <Download />}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{ui("Download")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{ui("Download as")}</DropdownMenuLabel>
        {choices.map((choice) => {
          const ready = available(choice)
          return (
            <DropdownMenuItem key={choice.format} data-format={choice.format} disabled={!ready || busy !== null} onSelect={() => void download(choice)}>
              <span className="flex min-w-0 flex-1 flex-col">
                <span>{choice.label} <span className="text-muted-foreground">({choice.extension})</span></span>
                {!ready && <span className="text-xs text-muted-foreground">{ui("Not available on this server")}</span>}
              </span>
              {busy === choice.format && <Loader2 className="animate-spin" />}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
