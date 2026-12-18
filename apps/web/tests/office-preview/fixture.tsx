import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { importKindForName, OFFICE_SCHEMA_VERSIONS, type FileNode } from '@pulpo/contracts'
import '../../src/index.css'
import '../../src/i18n'
import { TooltipProvider } from '../../src/components/ui/tooltip'
import { AttachmentPreviewDialog } from '../../src/components/chat/AttachmentPreview'
import { FileToasts } from '../../src/features/files/browser/FileToasts'
import { PAGE_VIEW } from '../../src/features/files/file-view'
import { OfficePreview } from '../../src/features/office/preview/OfficePreview'
import { useAuth } from '../../src/stores/auth'

// An uploaded Office file's view on its own, against the API the test stubs with Playwright.
// ?name= is the upload's name, ?size= its size, ?converter turns the conversion service on,
// ?width= sets the width (the side panel is 320 px), ?dark the dark theme.
const params = new URLSearchParams(location.search)
if (params.has('dark')) document.documentElement.classList.add('dark')
const name = params.get('name') ?? 'Report.docx'
const kind = importKindForName(name) ?? 'document'
const width = params.get('width')
useAuth.setState({
  user: { id: 'owner' } as never,
  officeDocKinds: { ...OFFICE_SCHEMA_VERSIONS },
  officeConversionEnabled: params.has('converter'),
})

const node = {
  id: 'upload', name, kind: 'blob', parentId: null, trashedAt: null, sizeBytes: Number(params.get('size') ?? 48_213),
  contentChecksum: 'checksum-1', mimeType: null, revision: 1, updatedAt: '2026-12-14T10:00:00Z', createdAt: '2026-12-14T10:00:00Z',
} as unknown as FileNode
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

export function ChatAttachment() {
  const [file, setFile] = useState<File>()
  return (
    <>
      <input type="file" onChange={(event) => setFile(event.target.files?.[0])} />
      {file && (
        <AttachmentPreviewDialog
          attachment={{ id: 'attachment', name: file.name, mimeType: file.type, type: 'file', size: file.size }}
          sourceFile={file} open onOpenChange={(open) => { if (!open) setFile(undefined) }} onDownload={() => undefined}
        />
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <div className="h-screen bg-background text-foreground" style={{ width: width ? `${width}px` : undefined }}>
            {params.has('chat') ? <ChatAttachment /> : <OfficePreview node={node} ancestors={[]} view={PAGE_VIEW} kind={kind} />}
          </div>
          <FileToasts />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  </StrictMode>,
)
