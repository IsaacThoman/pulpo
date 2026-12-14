import { useCallback, useState } from 'react'
import { importKindForName } from '@pulpo/contracts'
import { FileWarning } from 'lucide-react'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { DOC_KIND_GLYPHS } from '@/features/files/kind-glyphs'
import { ClientOfficePreview } from './ClientOfficePreview'
import type { OfficePreviewFile } from './types'

/**
 * A Word, Excel, or PowerPoint file attached to a chat, in the same renderer Files shows uploads
 * with. Attachments have no conversion service behind them, so when the renderer can't show the
 * file, the reader downloads it (the dialog's own Download).
 */
export function OfficeAttachmentPreview({ file, blob }: { file: OfficePreviewFile; blob: Blob }) {
  const kind = importKindForName(file.name)
  const [unsupported, setUnsupported] = useState(false)
  const loadFile = useCallback(async () => new Uint8Array(await blob.arrayBuffer()), [blob])
  const onUnsupported = useCallback(() => setUnsupported(true), [])
  if (!kind || unsupported) {
    const glyph = kind ? DOC_KIND_GLYPHS[kind] : null
    const Icon = glyph?.icon ?? FileWarning
    return (
      <div role="alert" className="flex size-full flex-col items-center justify-center gap-3 p-6 text-center" data-preview-kind="office-unavailable">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-muted">
          <Icon className={cn('size-6', glyph?.text ?? 'text-muted-foreground')} />
        </span>
        <div>
          <p className="text-sm font-medium">{ui("Preview unavailable")}</p>
          <p className="mt-1 max-w-sm text-xs text-muted-foreground">{ui("Pulpo can't show this file here. Download it to open it, or save it to Files and edit it there.")}</p>
        </div>
      </div>
    )
  }
  return (
    <div className="size-full bg-background" data-preview-kind="office">
      <ClientOfficePreview kind={kind} file={file} loadFile={loadFile} onUnsupported={onUnsupported} />
    </div>
  )
}
