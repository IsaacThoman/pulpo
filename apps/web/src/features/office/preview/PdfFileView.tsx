import { useCallback, useState } from 'react'
import type { FileNode } from '@pulpo/contracts'
import { ui } from '@/i18n/ui'
import { formatBytes } from '@/lib/attachments'
import { downloadFile, fetchFileBlob } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'
import type { FileViewContext } from '@/features/files/file-view'
import { FileAlert, FileHeader, SuggestionBanner } from '@/features/files/FileView'
import { PdfViewer } from './PdfViewer'

/** Past this a PDF is only offered for download: the whole file is read into memory to show it. */
const MAX_PDF_PREVIEW_BYTES = 200 * 1024 * 1024

/** An uploaded PDF, filling the page or panel, with download. */
export function PdfFileView({ node, ancestors, view }: { node: FileNode; ancestors: FileNode[]; view: FileViewContext }) {
  const [notice, setNotice] = useState<string | null>(null)
  // A new revision reloads the viewer; anything else about the file (its name, its place) doesn't.
  const [source, setSource] = useState(node)
  if (source.id !== node.id || source.revision !== node.revision) setSource(node)
  const load = useCallback((signal: AbortSignal) => fetchFileBlob(source, signal), [source])
  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileHeader
        node={node}
        ancestors={ancestors}
        view={view}
        onDownload={() => void downloadFile(node).catch((cause: unknown) => setNotice(filesErrorMessage(cause)))}
      >
        <span className="hidden text-xs text-muted-foreground tabular-nums @[28rem]/header:inline">{formatBytes(node.sizeBytes)}</span>
      </FileHeader>
      <SuggestionBanner node={node} ancestors={ancestors} view={view} />
      {notice && <FileAlert tone="error">{notice}</FileAlert>}
      <div className="min-h-0 flex-1">
        {node.sizeBytes > MAX_PDF_PREVIEW_BYTES ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{ui("This PDF is too large to show here. Download it to open it.")}</p>
        ) : (
          <PdfViewer load={load} name={node.name} />
        )}
      </div>
    </div>
  )
}
