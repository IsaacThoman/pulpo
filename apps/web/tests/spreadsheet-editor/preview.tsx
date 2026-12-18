import { createRoot } from 'react-dom/client'
import type { FileNode } from '@pulpo/contracts'
import '../../src/index.css'
import '../../src/i18n'
import SpreadsheetPreview from '../../src/features/office/spreadsheet/SpreadsheetPreview'

// The read-only preview of an upload named ?name=…; its bytes come from /__fixture/file, which the
// test serves. `window.__preview.unsupported` records a fallback.
const params = new URLSearchParams(location.search)
const name = params.get('name') ?? 'Book.xlsx'
if (params.has('dark')) document.documentElement.classList.add('dark')

declare global {
  interface Window {
    __preview?: { unsupported: string | null }
  }
}
window.__preview = { unsupported: null }

const node = { id: 'upload', name, kind: 'blob', parentId: null, trashedAt: null, revision: 1 } as unknown as FileNode

createRoot(document.getElementById('root')!).render(
  <div className="h-screen bg-background text-foreground">
    <SpreadsheetPreview
      node={node}
      loadFile={async () => new Uint8Array(await (await fetch('/__fixture/file')).arrayBuffer())}
      onUnsupported={(reason) => {
        window.__preview!.unsupported = reason
      }}
    />
  </div>,
)
