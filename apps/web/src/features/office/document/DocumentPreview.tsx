import { useEffect, useMemo, useState } from 'react'
import * as Y from 'yjs'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import type { OfficePreviewBodyProps } from '../preview/types'
import { MemoryDocumentAssets } from './assets'
import { useDocumentWorkbench } from './DocumentWorkbench'

interface ImportedDocument {
  doc: Y.Doc
  assets: MemoryDocumentAssets
}

/** Reads an upload with the Docs codec (loaded only now) into a throwaway Y.Doc. */
async function importForPreview(bytes: Uint8Array): Promise<ImportedDocument> {
  const { importDocx } = await import('@pulpo/office/document/docx')
  const result = await importDocx(bytes)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, result.update)
  const assets = new MemoryDocumentAssets(result.assets.map((asset) => [
    asset.sha256,
    new Blob([asset.bytes.slice().buffer as ArrayBuffer], { type: asset.mimeType }),
  ]))
  return { doc, assets }
}

/** Largest `.docx` parsed in the browser tab for client-side preview (larger files fall back). */
export const MAX_DOCUMENT_PREVIEW_BYTES = 25 * 1024 * 1024

/**
 * Read-only client-side preview of an uploaded `.docx`: the file goes through the codec's
 * import and is shown on real pages (headers, footers, notes, comments) by the editor itself in
 * viewing mode. Anything it cannot read falls back to the next preview.
 */
export default function DocumentPreview({ node, loadFile, onUnsupported }: OfficePreviewBodyProps) {
  const [imported, setImported] = useState<ImportedDocument | null>(null)

  useEffect(() => {
    setImported(null)
    if (node.sizeBytes > MAX_DOCUMENT_PREVIEW_BYTES) {
      onUnsupported('too_large')
      return
    }
    const controller = new AbortController()
    let cancelled = false
    let result: ImportedDocument | null = null
    void (async () => {
      try {
        const bytes = await loadFile(controller.signal)
        if (cancelled || controller.signal.aborted) return
        if (bytes.byteLength > MAX_DOCUMENT_PREVIEW_BYTES) {
          onUnsupported('too_large')
          return
        }
        result = await importForPreview(bytes)
        if (cancelled || controller.signal.aborted) {
          result.doc.destroy()
          result.assets.dispose()
          return
        }
        setImported(result)
      } catch {
        if (!cancelled && !controller.signal.aborted) onUnsupported('unavailable')
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
      result?.doc.destroy()
      result?.assets.dispose()
    }
  }, [node.sizeBytes, loadFile, onUnsupported])

  if (!imported) return <div className="h-full min-h-64" aria-busy><OfficeBodySkeleton kind="document" /></div>
  return <PreviewBody key={imported.doc.guid} imported={imported} />
}

function PreviewBody({ imported }: { imported: ImportedDocument }) {
  const user = useMemo(() => ({ name: '', color: '#5f6368', id: null }), [])
  const workbench = useDocumentWorkbench({
    doc: imported.doc,
    awareness: null,
    assets: imported.assets,
    user,
    mode: 'viewing',
    editable: false,
    title: '',
    onError: () => undefined,
    dictationEnabled: false,
    panel: false,
    preview: true,
  })
  return <div className="h-full min-h-0" data-document-preview>{workbench.body}</div>
}
