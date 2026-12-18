// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { OFFICE_SCHEMA_VERSIONS, type FileImportPreview, type FileNode, type FileRenditionStatus } from '@pulpo/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PAGE_VIEW } from '@/features/files/file-view'
import { useFileToasts } from '@/features/files/browser/toasts'
import { ApiError } from '@/lib/api'
import { OfficePreview } from './OfficePreview'
import type { OfficePreviewBodyProps } from './types'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: () => undefined }) })
})
const auth = vi.hoisted(() => ({ user: { id: 'owner' }, filesEnabled: true, officeDocKinds: null as Record<string, number> | null, officeConversionEnabled: false }))
vi.mock('@/stores/auth', () => ({ useAuth: (selector: (state: unknown) => unknown) => selector(auth) }))
vi.mock('@/features/side-panel/agent', () => ({ usePublishFilesView: () => undefined }))
vi.mock('@/features/side-panel/AgentActions', () => ({ SplitViewButton: () => null }))
vi.mock('@/features/side-panel/PanelControls', () => ({ PanelWindowButtons: () => null }))
const api = vi.hoisted(() => ({
  fetchImportPreview: vi.fn(),
  importOfficeFile: vi.fn(),
  downloadFile: vi.fn(),
  downloadOriginalVersion: vi.fn(),
  fetchFileBlob: vi.fn(),
  saveBlob: vi.fn(),
}))
vi.mock('@/features/files/api', async (original) => ({ ...await original<typeof import('@/features/files/api')>(), ...api }))
// Rendition status and content requests.
const server = vi.hoisted(() => ({
  renditions: {} as Record<string, Array<FileRenditionStatus | Error>>,
  requests: [] as string[],
}))
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>()
  return {
    ...actual,
    apiRequest: vi.fn(async (path: string) => {
      server.requests.push(path)
      const format = /format=(\w+)/.exec(path)?.[1] ?? ''
      const queue = server.renditions[format] ?? [{ status: 'unavailable' }]
      const answer = queue.length > 1 ? queue.shift()! : queue[0]!
      if (answer instanceof Error) throw answer
      return answer
    }),
    fetchApiBlob: vi.fn(async (path: string) => {
      server.requests.push(path)
      return new NodeBlob([`content of ${path}`]) as unknown as Blob
    }),
  }
})
// The PDF viewer draws with pdf.js, which jsdom can't run; this one shows what it was given.
const pdfViewer = vi.hoisted(() => ({ loads: 0 }))
vi.mock('./PdfViewer', () => ({
  PdfViewer: ({ load, name }: { load: (signal: AbortSignal) => Promise<Blob>; name: string }) => {
    useEffect(() => {
      pdfViewer.loads += 1
      void load(new AbortController().signal)
    }, [load])
    return <div data-testid="pdf-viewer">{name}</div>
  },
}))
// Each kind's renderer either shows what it loaded or says it can't.
const renderers = vi.hoisted(() => ({ supported: true, loaded: [] as string[] }))
function FakeRenderer({ kind }: { kind: string }) {
  return function Renderer({ node, loadFile, onUnsupported }: OfficePreviewBodyProps) {
    useEffect(() => {
      if (!renderers.supported) {
        onUnsupported('unsupported')
        return
      }
      void loadFile().then((bytes) => { renderers.loaded.push(new TextDecoder().decode(bytes)) })
    }, [loadFile, onUnsupported])
    return renderers.supported ? <div data-testid="client-preview">{kind}: {node.name}</div> : null
  }
}
vi.mock('@/features/office/document/DocumentPreview', () => ({ default: FakeRenderer({ kind: 'document' }) }))
vi.mock('@/features/office/spreadsheet/SpreadsheetPreview', () => ({ default: FakeRenderer({ kind: 'spreadsheet' }) }))
vi.mock('@/features/office/presentation/PresentationPreview', () => ({ default: FakeRenderer({ kind: 'presentation' }) }))

const upload = (name: string, extra: Partial<FileNode> = {}) => ({
  id: 'upload', name, kind: 'blob', parentId: null, trashedAt: null, sizeBytes: 2048, contentChecksum: 'sha-1', mimeType: null, revision: 1, ...extra,
}) as unknown as FileNode
const preview = (extra: Partial<FileImportPreview> = {}): FileImportPreview => ({
  kind: 'document', targetName: 'Report.docx', needsConverter: false, warnings: [], unsupported: [], summary: '3 pages', ...extra,
})

let client: QueryClient
function mount(node: FileNode, kind: 'document' | 'spreadsheet' | 'presentation' = 'document') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = (upload: FileNode) => <QueryClientProvider client={client}><MemoryRouter><TooltipProvider>
    <OfficePreview node={upload} ancestors={[]} view={PAGE_VIEW} kind={kind} />
  </TooltipProvider></MemoryRouter></QueryClientProvider>
  const view = render(tree(node))
  return { ...view, refresh: (latest: FileNode) => view.rerender(tree(latest)) }
}
const editButton = () => screen.getAllByRole('button', { name: 'Edit' })[0]!

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  auth.officeDocKinds = { ...OFFICE_SCHEMA_VERSIONS }
  auth.officeConversionEnabled = false
  pdfViewer.loads = 0
  renderers.supported = true
  renderers.loaded = []
  server.renditions = {}
  server.requests = []
  // jsdom's Blob can't be read; Node's can.
  api.fetchFileBlob.mockImplementation(async (node: FileNode) => new NodeBlob([`upload ${node.name}`]))
  api.downloadOriginalVersion.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  useFileToasts.setState({ toasts: [] })
})

describe('OfficePreview body', () => {
  it('shows an upload in its kind’s renderer, fed the upload itself', async () => {
    mount(upload('Deck.pptx'), 'presentation')
    expect((await screen.findByTestId('client-preview')).textContent).toBe('presentation: Deck.pptx')
    await waitFor(() => expect(renderers.loaded).toEqual(['upload Deck.pptx']))
    expect(screen.getByText('Read-only')).toBeTruthy()
    // Without a converter nothing asks for a rendition.
    expect(server.requests).toEqual([])
  })

  it('shows a document’s PDF from the conversion service, with a progress state while it is made', async () => {
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'pending' }, { status: 'ready', url: '/api/files/upload/rendition/pdf/content' }]
    mount(upload('Report.doc'))
    expect((await screen.findByText('Preparing preview…')).closest('[data-preview-state]')?.getAttribute('data-preview-state')).toBe('preparing')
    expect(screen.getByText('Converting the DOC file for the preview')).toBeTruthy()
    expect((await screen.findByTestId('pdf-viewer', {}, { timeout: 3_000 })).textContent).toBe('Report.doc')
    await waitFor(() => expect(server.requests).toContain('/api/files/upload/rendition/pdf/content'))
    expect(server.requests.filter((path) => path.includes('rendition?format=pdf')).length).toBe(2)
    expect(screen.queryByTestId('client-preview')).toBeNull()
  })

  it('falls back from the PDF to the browser renderer, then to a card with Try again', async () => {
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'failed', code: 'office_converter_busy', error: 'busy' }]
    mount(upload('Report.docx'))
    // The service was busy: the browser renderer stands in.
    expect(await screen.findByTestId('client-preview')).toBeTruthy()
    cleanup()

    renderers.supported = false
    mount(upload('Report.docx'))
    const card = await screen.findByText(/The converter is busy right now\./)
    expect(card.textContent).toBe('The converter is busy right now. Download the file to open it.')
    expect(card.closest('[data-preview-state="unavailable"]')?.textContent).toContain('Word document · 2.0 KiB')
    const before = server.requests.length
    server.renditions.pdf = [{ status: 'pending' }]
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Preparing preview…')).toBeTruthy()
    await waitFor(() => expect(server.requests.length).toBeGreaterThan(before))
    expect(server.requests[before]).toBe('/api/files/upload/rendition?format=pdf&retry=1')
  })

  it('shows retry cooldown feedback when the server throttles an explicit retry', async () => {
    auth.officeConversionEnabled = true
    renderers.supported = false
    server.renditions.pdf = [{ status: 'failed', code: 'office_converter_busy', error: 'busy', retryAfterSeconds: 4 }]
    mount(upload('Report.docx'))
    const button = await screen.findByRole('button', { name: 'Try again in 4 s' })
    expect(button.hasAttribute('disabled')).toBe(true)
  })

  it('keeps PdfViewer and client renderers stable across background node refetches', async () => {
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'ready', url: '/api/files/upload/rendition/pdf/content' }]
    const pdfView = mount(upload('Report.doc'))
    expect(await screen.findByTestId('pdf-viewer')).toBeTruthy()
    expect(pdfViewer.loads).toBe(1)
    pdfView.refresh(upload('Report.doc'))
    expect(pdfViewer.loads).toBe(1)
    pdfView.unmount()

    const clientView = mount(upload('Deck.pptx'), 'presentation')
    expect(await screen.findByTestId('client-preview')).toBeTruthy()
    await waitFor(() => expect(renderers.loaded).toEqual(['upload Deck.pptx']))
    clientView.refresh(upload('Deck.pptx'))
    await waitFor(() => expect(renderers.loaded).toEqual(['upload Deck.pptx']))
    expect(api.fetchFileBlob).toHaveBeenCalledTimes(1)
  })

  it('short-circuits unreadable files without trying fallback stages, and skips remaining converter stages when converter is down', async () => {
    auth.officeConversionEnabled = true
    // Even with a working client renderer, an encrypted .docx stops immediately instead of trying the client stage.
    renderers.supported = true
    server.renditions.pdf = [{ status: 'failed', code: 'office_file_encrypted', error: 'locked' }]
    const encrypted = mount(upload('Report.docx'))
    expect(await screen.findByText("This file is password-protected, so Pulpo can't show a preview. Download the file to open it.")).toBeTruthy()
    expect(screen.queryByTestId('client-preview')).toBeNull()
    expect(api.fetchFileBlob).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1)
    encrypted.unmount()

    // Legacy spreadsheet: when xlsx rendition fails with office_converter_unavailable, pdf stage is skipped too.
    server.requests = []
    server.renditions = {
      xlsx: [{ status: 'failed', code: 'office_converter_unavailable', error: 'down' }],
      pdf: [{ status: 'ready', url: '/should-not-be-called' }],
    }
    const legacy = mount(upload('Budget.xls'), 'spreadsheet')
    expect(await screen.findByText("The converter isn't available right now. Download the file to open it.")).toBeTruthy()
    expect(server.requests.filter((path) => path.includes('format=pdf'))).toEqual([])
    legacy.unmount()

    // Modern .docx: when converter is unavailable, it still falls back to the client renderer.
    server.requests = []
    server.renditions = { pdf: [{ status: 'failed', code: 'office_converter_unavailable', error: 'down' }] }
    mount(upload('Report.docx'))
    expect(await screen.findByTestId('client-preview')).toBeTruthy()
  })

  it('resets preview stages when conversionEnabled or file extension changes', async () => {
    auth.officeConversionEnabled = false
    const view = mount(upload('Report.doc'))
    expect(await screen.findByText(/Previews of DOC files need the conversion service/)).toBeTruthy()

    // Turning on conversion resets attempt so the PDF stage runs instead of staying stuck on unavailable.
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'ready', url: '/api/files/upload/rendition/pdf/content' }]
    view.refresh(upload('Report.doc'))
    expect(await screen.findByTestId('pdf-viewer')).toBeTruthy()

    // Renaming extension from .doc to .docx while keeping the same checksum resets attempt to the new plan.
    auth.officeConversionEnabled = false
    view.refresh(upload('Report.docx'))
    expect(await screen.findByTestId('client-preview')).toBeTruthy()
  })

  it('explains that legacy files need the conversion service when the server has none', async () => {
    mount(upload('Report.doc'))
    expect(await screen.findByText("Previews of DOC files need the conversion service, which isn't set up on this server. Download the file to open it.")).toBeTruthy()
    expect(editButton().hasAttribute('disabled')).toBe(true)
    expect(server.requests).toEqual([])
  })

  it('feeds a legacy spreadsheet’s .xlsx copy to the spreadsheet renderer', async () => {
    auth.officeConversionEnabled = true
    server.renditions.xlsx = [{ status: 'ready', url: '/api/files/upload/rendition/xlsx/content' }]
    mount(upload('Budget.xls'), 'spreadsheet')
    expect((await screen.findByTestId('client-preview')).textContent).toBe('spreadsheet: Budget.xls')
    await waitFor(() => expect(renderers.loaded).toEqual(['content of /api/files/upload/rendition/xlsx/content']))
  })

  it('shows a spreadsheet’s bounded PDF when its renderer can’t, and says it is cut short', async () => {
    auth.officeConversionEnabled = true
    renderers.supported = false
    server.renditions.pdf = [{ status: 'ready', url: '/api/files/upload/rendition/pdf/content', truncated: true }]
    mount(upload('Budget.xlsx'), 'spreadsheet')
    expect(await screen.findByTestId('pdf-viewer')).toBeTruthy()
    expect(screen.getByRole('note').textContent).toContain('only the first pages of the spreadsheet')
  })

  it('shows a CSV as a table when the spreadsheet renderer can’t', async () => {
    renderers.supported = false
    api.fetchFileBlob.mockResolvedValue(new NodeBlob(['Name,Amount\nPulpo,3\nOcto,8']))
    mount(upload('data.csv', { mimeType: 'text/csv' }), 'spreadsheet')
    expect(await screen.findByRole('columnheader', { name: 'Amount' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: 'Octo' })).toBeTruthy()
  })
})

describe('OfficePreview Edit', () => {
  it('imports straight away when the dry run changes nothing', async () => {
    api.fetchImportPreview.mockResolvedValue(preview())
    api.importOfficeFile.mockResolvedValue({ node: upload('Report.docx'), warnings: [], unsupported: [] })
    mount(upload('Report.docx'))
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await act(async () => { fireEvent.click(editButton()) })
    expect(api.fetchImportPreview).toHaveBeenCalledWith('upload', expect.any(AbortSignal))
    expect(api.importOfficeFile).toHaveBeenCalledWith('upload', { expectedChecksum: 'sha-1' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', 'owner'] })
    expect(screen.queryByRole('dialog')).toBeNull()
    // Nothing was renamed or converted: no toast either.
    expect(useFileToasts.getState().toasts).toEqual([])
  })

  it('shows the fidelity report, imports on confirmation, and says where the original is', async () => {
    api.fetchImportPreview.mockResolvedValue(preview({
      targetName: 'Report.docx',
      needsConverter: true,
      warnings: [{ code: 'converted', message: 'converted' }, { code: 'renamed', message: 'renamed' }],
      unsupported: [{ code: 'shown_as_image', message: 'images', count: 2 }, { code: 'future_code' as never, message: 'Something new from the server' }],
    }))
    let finish!: (value: unknown) => void
    api.importOfficeFile.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    auth.officeConversionEnabled = true
    mount(upload('Report.doc'))
    await act(async () => { fireEvent.click(editButton()) })
    const dialog = await screen.findByRole('dialog', { name: 'Edit “Report.doc” in Pulpo?' })
    expect(within(dialog).getByRole('group', { name: 'Renamed from Report.doc to Report.docx' })).toBeTruthy()
    expect(within(dialog).getByText('3 pages')).toBeTruthy()
    const changes = within(dialog).getByRole('region', { name: 'What changes' })
    // The rename is its own row, so its line isn't repeated.
    expect(within(changes).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'The file is converted from an older or OpenDocument format first. Layout can shift slightly.',
    ])
    const lost = within(dialog).getByRole('region', { name: "What isn't kept" })
    expect(within(lost).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      "2 items (such as SmartArt, charts, or equations) are kept as pictures you can't edit.",
      'Something new from the server',
    ])
    expect(within(dialog).getByText(/The original “Report.doc” is kept for 30 days/)).toBeTruthy()
    expect(api.importOfficeFile).not.toHaveBeenCalled()

    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Edit as document' })) })
    expect(api.importOfficeFile).toHaveBeenCalledWith('upload', { expectedChecksum: 'sha-1' })
    // The import's progress, which can't be cancelled midway.
    expect(dialog.getAttribute('data-import-phase')).toBe('importing')
    expect(within(dialog).getByRole('progressbar', { name: 'Turning “Report.doc” into “Report.docx”…' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { finish({ node: upload('Report.docx'), warnings: [], unsupported: [] }) })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const [toast] = useFileToasts.getState().toasts
    expect(toast?.message).toBe('Converted to “Report.docx”')
    toast?.action?.run()
    expect(api.downloadOriginalVersion).toHaveBeenCalledWith('upload', { name: 'Report.doc' })
  })

  it('opens the dialog at once for converted files, with the dry run’s progress', async () => {
    let answer!: (value: FileImportPreview) => void
    api.fetchImportPreview.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    auth.officeConversionEnabled = true
    mount(upload('Budget.ods'), 'spreadsheet')
    await act(async () => { fireEvent.click(editButton()) })
    const dialog = screen.getByRole('dialog')
    expect(dialog.getAttribute('data-import-phase')).toBe('checking')
    expect(within(dialog).getByText('Converting “Budget.ods” to check what changes…')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: 'Edit as spreadsheet' }).hasAttribute('disabled')).toBe(true)
    await act(async () => { answer(preview({ kind: 'spreadsheet', targetName: 'Budget.xlsx', needsConverter: true, warnings: [{ code: 'converted', message: 'c' }] })) })
    expect(dialog.getAttribute('data-import-phase')).toBe('review')
    expect(within(dialog).getByRole('button', { name: 'Edit as spreadsheet' }).hasAttribute('disabled')).toBe(false)
  })

  it('shows a failed step in the dialog with Try again', async () => {
    auth.officeConversionEnabled = true
    api.fetchImportPreview.mockRejectedValueOnce(new ApiError(503, 'office_converter_busy', 'busy'))
    const view = mount(upload('Report.doc'))
    await act(async () => { fireEvent.click(editButton()) })
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('alert').textContent).toBe('The converter is busy. Try again in a moment.')
    api.fetchImportPreview.mockResolvedValue(preview({ needsConverter: true, warnings: [{ code: 'converted', message: 'c' }] }))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' })) })
    expect(dialog.getAttribute('data-import-phase')).toBe('review')

    // A background refresh while reviewing must not authorize the replacement.
    view.refresh(upload('Report.doc', { contentChecksum: 'sha-2' }))
    api.importOfficeFile.mockRejectedValueOnce(new ApiError(409, 'file_changed', 'changed'))
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Edit as document' })) })
    expect(api.importOfficeFile).toHaveBeenCalledWith('upload', { expectedChecksum: 'sha-1' })
    expect(within(dialog).getByRole('alert').textContent).toBe('This file changed while it was being opened. Try again.')
    api.importOfficeFile.mockResolvedValue({ node: upload('Report.docx'), warnings: [], unsupported: [] })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' })) })
    // A changed upload must be checked and reviewed again before importing.
    expect(api.fetchImportPreview).toHaveBeenCalledTimes(3)
    expect(api.importOfficeFile).toHaveBeenCalledTimes(1)
    expect(dialog.getAttribute('data-import-phase')).toBe('review')
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Edit as document' })) })
    expect(api.importOfficeFile).toHaveBeenCalledTimes(2)
    expect(api.importOfficeFile).toHaveBeenLastCalledWith('upload', { expectedChecksum: 'sha-2' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('cancels from the dialog without importing and aborts an in-flight dry run on cancel or unmount', async () => {
    let firstSignal: AbortSignal | undefined
    api.fetchImportPreview.mockImplementationOnce((_id: string, signal?: AbortSignal) => {
      firstSignal = signal
      return new Promise(() => undefined)
    })
    auth.officeConversionEnabled = true
    const firstView = mount(upload('Report.doc'))
    await act(async () => { fireEvent.click(editButton()) })
    expect(firstSignal?.aborted).toBe(false)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(firstSignal?.aborted).toBe(true)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    firstView.unmount()

    let unmountSignal: AbortSignal | undefined
    api.fetchImportPreview.mockImplementationOnce((_id: string, signal?: AbortSignal) => {
      unmountSignal = signal
      return new Promise(() => undefined)
    })
    const secondView = mount(upload('Report.doc'))
    await act(async () => { fireEvent.click(editButton()) })
    expect(unmountSignal?.aborted).toBe(false)
    secondView.unmount()
    expect(unmountSignal?.aborted).toBe(true)

    api.fetchImportPreview.mockResolvedValue(preview({ targetName: 'Report (2).docx' }))
    mount(upload('Report.docx'))
    await act(async () => { fireEvent.click(editButton()) })
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.importOfficeFile).not.toHaveBeenCalled()
  })

  it.each(['office_file_encrypted', 'office_codec_unavailable'])('does not offer a futile retry for %s', async (code) => {
    api.fetchImportPreview.mockRejectedValueOnce(new ApiError(code === 'office_file_encrypted' ? 422 : 501, code, 'unavailable'))
    mount(upload('Report.docx'))
    await act(async () => { fireEvent.click(editButton()) })
    expect(screen.getByRole('alert').textContent).toMatch(/password-protected|isn't available on this server/)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('reports a failed dry run of a modern file under the header, with Try again', async () => {
    api.fetchImportPreview.mockRejectedValueOnce(new ApiError(503, 'office_converter_busy', 'busy'))
    mount(upload('Report.docx'))
    await act(async () => { fireEvent.click(editButton()) })
    expect(screen.queryByRole('dialog')).toBeNull()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('The converter is busy.')
    api.fetchImportPreview.mockResolvedValue(preview())
    api.importOfficeFile.mockResolvedValue({ node: upload('Report.docx'), warnings: [], unsupported: [] })
    await act(async () => { fireEvent.click(within(alert).getByRole('button', { name: 'Try again' })) })
    expect(api.importOfficeFile).toHaveBeenCalledOnce()
  })

  it('disables Edit, saying why, when the file cannot be edited here', () => {
    auth.officeDocKinds = null
    const view = mount(upload('Report.docx'))
    expect(editButton().hasAttribute('disabled')).toBe(true)
    view.unmount()

    auth.officeDocKinds = { ...OFFICE_SCHEMA_VERSIONS }
    const legacy = mount(upload('Budget.xls'), 'spreadsheet')
    expect(editButton().hasAttribute('disabled')).toBe(true)
    legacy.unmount()

    mount(upload('Report.docx', { trashedAt: '2026-10-06T00:00:00Z' }))
    expect(editButton().hasAttribute('disabled')).toBe(true)
  })

  it('moves to Edit with E, focuses the tooltip wrapper when blocked, and ignores E while typing', () => {
    const view = mount(upload('Report.docx'))
    const root = document.querySelector('[data-office-preview]')!
    fireEvent.keyDown(root, { key: 'e' })
    expect(document.activeElement).toBe(editButton())
    const field = document.createElement('input')
    root.appendChild(field)
    field.focus()
    fireEvent.keyDown(field, { key: 'e' })
    expect(document.activeElement).toBe(field)
    view.unmount()

    // When Edit is blocked, the disabled button can't take focus; E focuses its tabbable tooltip wrapper.
    auth.officeDocKinds = null
    mount(upload('Report.docx'))
    const blockedRoot = document.querySelector('[data-office-preview]')!
    fireEvent.keyDown(blockedRoot, { key: 'e' })
    expect(document.activeElement?.tagName).toBe('SPAN')
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0')
    expect(document.activeElement?.contains(editButton())).toBe(true)
  })
})

describe('OfficePreview Download', () => {
  const open = async () => {
    fireEvent.keyDown(screen.getByRole('button', { name: 'Download' }), { key: 'Enter' })
    return screen.findAllByRole('menuitem')
  }

  it('offers the original, its PDF, and a legacy file in the current format', async () => {
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'pending' }, { status: 'ready', url: '/api/files/upload/rendition/pdf/content' }]
    server.renditions.docx = [{ status: 'ready', url: '/api/files/upload/rendition/docx/content' }]
    mount(upload('Report.doc'))
    const items = await open()
    expect(items.map((item) => item.dataset.format)).toEqual(['original', 'pdf', 'docx'])
    expect(items.map((item) => item.textContent)).toEqual(['Original file (.doc)', 'PDF document (.pdf)', 'Microsoft Word (.docx)'])
    await act(async () => { fireEvent.click(items[2]!) })
    await waitFor(() => expect(api.saveBlob).toHaveBeenCalledWith(expect.anything(), 'Report.docx'))
    await act(async () => { fireEvent.click((await open())[0]!) })
    expect(api.downloadFile).toHaveBeenCalledOnce()
  })

  it('offers only the original without a converter, and nothing more for CSV', async () => {
    mount(upload('Report.docx'))
    const items = await open()
    expect(items[1]!.getAttribute('aria-disabled')).toBe('true')
    expect(items[1]!.textContent).toContain('Not available on this server')
    cleanup()
    auth.officeConversionEnabled = true
    mount(upload('data.csv'), 'spreadsheet')
    expect((await open()).map((item) => item.dataset.format)).toEqual(['original'])
  })

  it('labels a truncated PDF as a preview and clears the warning on the next download', async () => {
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'ready', url: '/pdf', truncated: true }]
    mount(upload('Budget.xlsx'), 'spreadsheet')
    await act(async () => { fireEvent.click((await open())[1]!) })
    expect(api.saveBlob).toHaveBeenCalledWith(expect.anything(), 'Budget (preview).pdf')
    expect(await screen.findByText(/The downloaded PDF contains only the first pages/)).toBeTruthy()
    await act(async () => { fireEvent.click((await open())[0]!) })
    expect(screen.queryByText(/The downloaded PDF/)).toBeNull()
  })

  it('reports a PDF the server can’t make', async () => {
    auth.officeConversionEnabled = true
    server.renditions.pdf = [{ status: 'failed', code: 'office_conversion_failed', error: 'damaged' }]
    mount(upload('Report.docx'))
    await act(async () => { fireEvent.click((await open())[1]!) })
    // Worded for the download, under the header (the card below speaks of the preview).
    expect((await screen.findByText(/couldn't be converted/)).textContent).toBe("This file couldn't be converted. It may be damaged.")
    expect(api.saveBlob).not.toHaveBeenCalled()
  })
})
