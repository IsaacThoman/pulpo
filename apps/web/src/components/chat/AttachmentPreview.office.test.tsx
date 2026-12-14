// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer'
import { useEffect } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OfficePreviewBodyProps } from '@/features/office/preview/types'
import i18n from '@/i18n'
import { AttachmentPreviewDialog } from './AttachmentPreview'

vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
const seen = vi.hoisted(() => ({ supported: true, loaded: [] as string[], pdf: [] as string[] }))
vi.mock('@/features/office/document/DocumentPreview', () => ({
  default: function DocumentPreview({ node, loadFile, onUnsupported }: OfficePreviewBodyProps) {
    useEffect(() => {
      if (!seen.supported) onUnsupported('unsupported')
      else void loadFile().then((bytes) => { seen.loaded.push(new TextDecoder().decode(bytes)) })
    }, [loadFile, onUnsupported])
    return <div data-testid="document-preview">{node.name}</div>
  },
}))
vi.mock('@/features/office/preview/PdfViewer', () => ({
  PdfViewer: function PdfViewer({ load, name }: { load: () => Promise<Blob>; name: string }) {
    useEffect(() => { void load().then(() => { seen.pdf.push(name) }) }, [load, name])
    return <div data-testid="pdf-viewer">{name}</div>
  },
}))

function renderPreview(name: string, mimeType: string) {
  // jsdom's File can't be read; the preview reads it as a Blob.
  const file = new NodeBlob([`bytes of ${name}`], { type: mimeType }) as unknown as File
  return render(
    <AttachmentPreviewDialog
      attachment={{ id: name, name, mimeType, type: 'file', size: file.size }}
      sourceFile={file}
      open
      onOpenChange={() => undefined}
      onDownload={() => undefined}
    />,
  )
}

afterEach(() => {
  cleanup()
  seen.supported = true
  seen.loaded = []
  seen.pdf = []
})

describe('Office and PDF attachment previews', () => {
  it('shows a Word attachment in the same renderer Files uses', async () => {
    const view = renderPreview('Report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect((await view.findByTestId('document-preview')).textContent).toBe('Report.docx')
    await waitFor(() => expect(seen.loaded).toEqual(['bytes of Report.docx']))
    expect(view.getByText(/^Document preview/)).toBeTruthy()
  })

  it('says when the renderer can’t show it', async () => {
    seen.supported = false
    const view = renderPreview('Report.docx', 'application/octet-stream')
    expect(await view.findByText('Preview unavailable')).toBeTruthy()
    expect(view.getByText(/save it to Files and edit it there/)).toBeTruthy()
  })

  it('explains the attachment size limit in Spanish', async () => {
    await i18n.changeLanguage('es-ES')
    try {
      const view = render(
        <AttachmentPreviewDialog
          attachment={{ id: 'large', name: 'Large.docx', mimeType: 'application/octet-stream', type: 'file', size: 60 * 1024 * 1024 }}
          open onOpenChange={() => undefined} onDownload={() => undefined}
        />,
      )
      expect((await view.findByRole('alert')).textContent).toContain('Este archivo es demasiado grande para la vista previa (60 MiB).')
    } finally {
      await i18n.changeLanguage('en-US')
    }
  })

  it('shows a PDF attachment in the PDF viewer instead of a frame', async () => {
    const view = renderPreview('Paper.pdf', 'application/pdf')
    expect((await view.findByTestId('pdf-viewer')).textContent).toBe('Paper.pdf')
    await waitFor(() => expect(seen.pdf).toEqual(['Paper.pdf']))
    expect(view.container.ownerDocument.querySelector('iframe')).toBeNull()
  })
})
