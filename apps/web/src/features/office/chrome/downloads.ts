import { useState } from 'react'
import { EXPORT_FORMAT_FILES, exportFileName, exportFormatsForKind, nativeExportFormat, type DocKind, type FileExportFormat, type FileNode } from '@pulpo/contracts'
import { ui, uit } from '@/i18n/ui'
import { useAuth } from '@/stores/auth'
import { downloadDocExport } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'
import { withPendingToast } from '@/features/office/preview/download-progress'

/** One way to download a live document. */
export interface DownloadChoice {
  format: FileExportFormat
  label: string
  /** With its dot: ".docx". */
  extension: string
  /** Made by the conversion service, so only offered while the server has one (or a fallback). */
  needsConversion: boolean
}

function formatLabel(format: Exclude<FileExportFormat, 'native'>): string {
  switch (format) {
    case 'docx': return ui("Microsoft Word")
    case 'xlsx': return ui("Microsoft Excel")
    case 'pptx': return ui("Microsoft PowerPoint")
    case 'pdf': return ui("PDF document")
    case 'csv': return ui("Comma-separated values")
    case 'md': return ui("Markdown")
    case 'txt': return ui("Plain text")
    case 'html': return ui("Web page")
  }
}

/** The formats a kind downloads as, its own first; the native format is not repeated under its own name. */
export function downloadChoices(kind: DocKind): DownloadChoice[] {
  const native = nativeExportFormat(kind)
  return exportFormatsForKind(kind).flatMap((format): DownloadChoice[] => {
    if (format === native) return []
    const concrete = format === 'native' ? native : format
    return [{ format, label: formatLabel(concrete), extension: EXPORT_FORMAT_FILES[concrete].extension, needsConversion: concrete === 'pdf' }]
  })
}

/**
 * Downloads for a live document's menus: the choices, which one is being prepared, and the
 * download itself. PDF is made by the server's conversion service; without one, `pdfFallback`
 * (the browser's print to PDF) stands in when the editor offers it.
 */
export function useOfficeDownload(node: Pick<FileNode, 'id' | 'name'> | undefined, kind: DocKind, options: {
  onError: (message: string) => void
  pdfFallback?: () => void
  /** For a spreadsheet's CSV: the sheet to export (default the first). */
  sheet?: string
}) {
  const conversionEnabled = useAuth((state) => state.officeConversionEnabled)
  const [busy, setBusy] = useState<FileExportFormat | null>(null)
  const available = (choice: DownloadChoice) => !choice.needsConversion || conversionEnabled || Boolean(options.pdfFallback)
  const download = async (choice: DownloadChoice) => {
    if (!node || busy || !available(choice)) return
    if (choice.needsConversion && !conversionEnabled) {
      options.pdfFallback?.()
      return
    }
    setBusy(choice.format)
    try {
      const run = () => downloadDocExport(node, kind, choice.format, { sheet: choice.format === 'csv' ? options.sheet : undefined })
      // The conversion service can take a few seconds; say so where the reader is looking.
      if (choice.needsConversion) await withPendingToast(uit`Preparing “${exportFileName(node.name, kind, choice.format)}”…`, run)
      else await run()
    } catch (cause) {
      options.onError(filesErrorMessage(cause))
    } finally {
      setBusy(null)
    }
  }
  return { choices: downloadChoices(kind), busy, available, download }
}
