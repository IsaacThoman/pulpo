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

/**
 * Read-only client-side preview of an uploaded `.docx`: the file goes through the codec's
 * import and is shown on real pages (headers, footers, notes, comments) by the editor itself in
 * viewing mode. Anything it cannot read falls back to the next preview.
 */
export default function DocumentPreview({ loadFile, onUnsupported }: OfficePreviewBodyProps) {
  const [imported, setImported] = useState<ImportedDocument | null>(null)

  useEffect(() => {
    setImported(null)
    let cancelled = false
    let result: ImportedDocument | null = null
    void (async () => {
      try {
        const bytes = await loadFile()
        if (cancelled) return
        result = await importForPreview(bytes)
        if (cancelled) {
          result.doc.destroy()
          result.assets.dispose()
          return
        }
        setImported(result)
      } catch {
        if (!cancelled) onUnsupported('unavailable')
      }
    })()
    return () => {
      cancelled = true
      result?.doc.destroy()
      result?.assets.dispose()
    }
  }, [loadFile, onUnsupported])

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
