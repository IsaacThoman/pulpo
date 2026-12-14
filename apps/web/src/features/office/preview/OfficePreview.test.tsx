// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { OFFICE_SCHEMA_VERSIONS, type FileImportPreview, type FileNode } from '@pulpo/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PAGE_VIEW } from '@/features/files/file-view'
import { ApiError } from '@/lib/api'
import { OfficePreview } from './OfficePreview'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: () => undefined }) })
})
const auth = vi.hoisted(() => ({ user: { id: 'owner' }, filesEnabled: true, officeDocKinds: null as Record<string, number> | null, officeConversionEnabled: false }))
vi.mock('@/stores/auth', () => ({ useAuth: (selector: (state: unknown) => unknown) => selector(auth) }))
vi.mock('@/features/side-panel/agent', () => ({ usePublishFilesView: () => undefined }))
vi.mock('@/features/side-panel/AgentActions', () => ({ SplitViewButton: () => null }))
vi.mock('@/features/side-panel/PanelControls', () => ({ PanelWindowButtons: () => null }))
const api = vi.hoisted(() => ({ fetchImportPreview: vi.fn(), importOfficeFile: vi.fn(), downloadFile: vi.fn() }))
vi.mock('@/features/files/api', async (original) => ({ ...await original<typeof import('@/features/files/api')>(), ...api }))

const upload = (name: string, extra: Partial<FileNode> = {}) => ({
  id: 'upload', name, kind: 'blob', parentId: null, trashedAt: null, sizeBytes: 2048, contentChecksum: 'sha-1', mimeType: null, revision: 1, ...extra,
}) as unknown as FileNode
const preview = (extra: Partial<FileImportPreview> = {}): FileImportPreview => ({
  kind: 'document', targetName: 'Report.docx', needsConverter: false, warnings: [], unsupported: [], summary: '3 pages', ...extra,
})

let client: QueryClient
function mount(node: FileNode, kind: 'document' | 'spreadsheet' = 'document') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter><TooltipProvider>
    <OfficePreview node={node} ancestors={[]} view={PAGE_VIEW} kind={kind} />
  </TooltipProvider></MemoryRouter></QueryClientProvider>)
}
const editButton = () => screen.getAllByRole('button', { name: 'Edit' })[0]!

beforeEach(() => {
  auth.officeDocKinds = { ...OFFICE_SCHEMA_VERSIONS }
  auth.officeConversionEnabled = false
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('OfficePreview', () => {
  it('shows the upload read-only with its kind and size', () => {
    mount(upload('Report.docx'))
    expect(screen.getByText('Read-only')).toBeTruthy()
    expect(screen.getByText(/Word document/).textContent).toBe('Word document · 2.0 KiB')
  })

  it('imports straight away when the dry run changes nothing', async () => {
    api.fetchImportPreview.mockResolvedValue(preview())
    api.importOfficeFile.mockResolvedValue({ node: {}, warnings: [], unsupported: [] })
    mount(upload('Report.docx'))
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    await act(async () => { fireEvent.click(editButton()) })
    expect(api.fetchImportPreview).toHaveBeenCalledWith('upload')
    expect(api.importOfficeFile).toHaveBeenCalledWith('upload', { expectedChecksum: 'sha-1' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['files', 'owner'] })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('explains what changes before importing, and imports on confirmation', async () => {
    api.fetchImportPreview.mockResolvedValue(preview({
      targetName: 'Report.docx',
      warnings: [{ code: 'converted', message: 'converted' }, { code: 'renamed', message: 'renamed' }],
      unsupported: [{ code: 'shown_as_image', message: 'images', count: 2 }, { code: 'future_code' as never, message: 'Something new from the server' }],
    }))
    api.importOfficeFile.mockResolvedValue({ node: {}, warnings: [], unsupported: [] })
    // A .doc goes through the conversion service.
    auth.officeConversionEnabled = true
    mount(upload('Report.doc'))
    await act(async () => { fireEvent.click(editButton()) })
    const dialog = await screen.findByRole('dialog', { name: 'Edit this file in Pulpo?' })
    expect(within(dialog).getByText('Report.docx')).toBeTruthy()
    expect(within(dialog).getByText('3 pages')).toBeTruthy()
    const changes = within(dialog).getByRole('region', { name: 'What changes' })
    expect(within(changes).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'The file is converted from an older or OpenDocument format first. Layout can shift slightly.',
      'The file is renamed with its new file type.',
    ])
    const lost = within(dialog).getByRole('region', { name: "What isn't kept" })
    expect(within(lost).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      "2 items (such as SmartArt, charts, or equations) are kept as pictures you can't edit.",
      'Something new from the server',
    ])
    expect(api.importOfficeFile).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Edit as document' })) })
    expect(api.importOfficeFile).toHaveBeenCalledWith('upload', { expectedChecksum: 'sha-1' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('cancels from the dialog without importing', async () => {
    api.fetchImportPreview.mockResolvedValue(preview({ targetName: 'Report (2).docx' }))
    mount(upload('Report.docx'))
    await act(async () => { fireEvent.click(editButton()) })
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.importOfficeFile).not.toHaveBeenCalled()
  })

  it('reports a failed dry run or import', async () => {
    api.fetchImportPreview.mockRejectedValueOnce(new ApiError(422, 'office_file_encrypted', 'locked'))
    mount(upload('Report.docx'))
    await act(async () => { fireEvent.click(editButton()) })
    expect(screen.getByRole('alert').textContent).toContain('This file is password-protected.')
    api.fetchImportPreview.mockResolvedValue(preview())
    api.importOfficeFile.mockRejectedValue(new ApiError(409, 'file_changed', 'changed'))
    await act(async () => { fireEvent.click(editButton()) })
    expect(screen.getByRole('alert').textContent).toContain('This file changed while it was being opened. Try again.')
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
})
