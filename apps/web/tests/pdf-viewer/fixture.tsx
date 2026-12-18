import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/index.css'
import '../../src/i18n'
import { TooltipProvider } from '../../src/components/ui/tooltip'
import { PdfViewer } from '../../src/features/office/preview/PdfViewer'

// The PDF viewer with a generated document. ?width= sets its width (the side panel is 320 px),
// ?dark turns on the dark theme, ?desktop makes the app think it runs in the desktop app (no
// WebAssembly there), ?broken loads bytes that aren't a PDF, ?landscape makes 16:9 pages (slides).
const params = new URLSearchParams(location.search)
if (params.has('dark')) document.documentElement.classList.add('dark')
if (params.has('desktop')) (window as { pulpoDesktop?: unknown }).pulpoDesktop = {}
const pages = Number(params.get('pages') ?? 30)
const landscape = params.has('landscape')
const mediaBox = landscape ? '0 0 960 540' : '0 0 612 792'
/** How far the content sits below where it is on a Letter page. */
const drop = landscape ? 792 - 540 : 0

/** A PDF of `count` US Letter (or 16:9) pages, each with a heading, a line of text, and a blue block. */
function buildPdf(count: number): Uint8Array {
  const objects: string[] = []
  const add = (body: string) => objects.push(body)
  const pageIds = Array.from({ length: count }, (_, index) => 4 + index * 2)
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${count} >>`)
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let index = 0; index < count; index++) {
    const content = [
      `BT /F1 28 Tf 72 ${700 - drop} Td`, `(Hello Pulpo page ${index + 1}) Tj`, 'ET',
      `BT /F1 14 Tf 72 ${660 - drop} Td`, `(The quick brown fox jumps over the lazy dog ${index + 1}.) Tj`, 'ET',
      `0.1 0.4 0.9 rg 72 ${420 - drop} 300 160 re f`,
    ].join('\n')
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [${mediaBox}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index]! + 1} 0 R >>`)
    add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(pdf.length)
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(pdf)
}

const bytes = params.has('broken') ? new TextEncoder().encode('not a pdf') : buildPdf(pages)
const load = async () => new Blob([bytes], { type: 'application/pdf' })
const width = params.get('width')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TooltipProvider>
      <div className="h-screen bg-background text-foreground" style={{ width: width ? `${width}px` : undefined }}>
        <PdfViewer load={load} name="Fixture.pdf" />
      </div>
    </TooltipProvider>
  </StrictMode>,
)
