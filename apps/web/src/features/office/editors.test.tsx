// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import * as Y from 'yjs'
import { OFFICE_SCHEMA_VERSIONS, type OfficeDocKind } from '@pulpo/contracts'
import { OFFICE_LAYOUTS } from '@pulpo/office/kinds'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useFileToasts } from '@/features/files/browser/toasts'
import { PAGE_VIEW } from '@/features/files/file-view'
import { OfficeEditor } from './routes'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: () => undefined }) })
})
const auth = vi.hoisted(() => ({ user: { id: 'owner' }, filesEnabled: true, officeDocKinds: null as Record<string, number> | null, officeConversionEnabled: false }))
vi.mock('@/stores/auth', () => ({ useAuth: (selector: (state: unknown) => unknown) => selector(auth) }))
vi.mock('@/features/side-panel/agent', () => ({ usePublishFilesView: () => undefined }))
vi.mock('@/features/side-panel/AgentActions', () => ({ SplitViewButton: () => null }))
vi.mock('@/features/side-panel/PanelControls', () => ({ PanelWindowButtons: () => null }))
// Univer's grid needs a real browser (canvas); the spreadsheet browser suite covers it.
vi.mock('./spreadsheet/univer/SheetSurface', () => ({ default: () => <div data-testid="sheet-surface" /> }))
const session = vi.hoisted(() => ({
  layout: null as unknown,
  value: null as { doc: unknown; provider: unknown; hasCachedContent?: boolean } | null,
  status: { state: 'connecting' } as { state: string },
}))
vi.mock('@/features/files/editor/use-doc-session', () => ({
  useDocSession: (_userId: string, _docId: string, layout: unknown) => {
    session.layout = layout
    return { session: session.value, status: session.status, peers: [] }
  },
}))
const api = vi.hoisted(() => ({
  downloadDocExport: vi.fn(async () => undefined),
  createDoc: vi.fn(),
  currentKind: 'document' as string,
  original: null as { name: string } | null,
  downloadOriginalVersion: vi.fn(async () => undefined),
  restoreOriginalVersion: vi.fn(),
}))
vi.mock('@/features/files/api', async (original) => ({
  ...await original<typeof import('@/features/files/api')>(),
  downloadDocExport: api.downloadDocExport,
  createDoc: api.createDoc,
  fetchOriginalVersion: async () => api.original,
  downloadOriginalVersion: api.downloadOriginalVersion,
  restoreOriginalVersion: api.restoreOriginalVersion,
  fetchFileNode: async (id: string) => ({
    node: { id, name: ({ document: 'Report.docx', spreadsheet: 'Budget.xlsx', presentation: 'Deck.pptx' } as Record<string, string>)[api.currentKind], kind: 'doc', docKind: api.currentKind, parentId: 'folder', trashedAt: null, revision: 1 },
    ancestors: [{ id: 'folder', name: 'Work', kind: 'folder', parentId: null }],
  }),
}))

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>
}

function mount(kind: OfficeDocKind) {
  api.currentKind = kind
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/files/d/doc']}><TooltipProvider>
    <Routes><Route path="*" element={<OfficeEditor kind={kind} userId="owner" docId="doc" view={PAGE_VIEW} />} /></Routes>
    <Location />
  </TooltipProvider></MemoryRouter></QueryClientProvider>)
}

// The editors are lazy chunks; load them once up front so a busy test run doesn't time out on them.
beforeAll(async () => {
  await Promise.all([import('./document/DocumentEditor'), import('./spreadsheet/SpreadsheetEditor'), import('./presentation/PresentationEditor')])
}, 30_000)

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  auth.officeDocKinds = { ...OFFICE_SCHEMA_VERSIONS }
  session.value = { doc: new Y.Doc(), provider: {}, hasCachedContent: false }
  session.status = { state: 'synced' }
  api.original = null
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const DOCUMENT_MENUS = ['File', 'Edit', 'View', 'Insert', 'Format', 'Tools', 'Help']
const SPREADSHEET_MENUS = ['File', 'Edit', 'View', 'Insert', 'Format', 'Data', 'Tools', 'Help']
const PRESENTATION_MENUS = ['File', 'Edit', 'View', 'Insert', 'Format', 'Slide', 'Arrange', 'Tools']

describe.each([
  ['document', 'Report', 'docx', 'Mode, Editing', DOCUMENT_MENUS, false],
  ['spreadsheet', 'Budget', 'xlsx', 'Mode, Editing', SPREADSHEET_MENUS, false],
  ['presentation', 'Deck', 'pptx', 'Mode, Editing', PRESENTATION_MENUS, false],
] as const)('the %s editor', (kind, base, extension, mode, menus, placeholder) => {
  it('joins the session with its kind’s layout and shows the shared chrome', async () => {
    mount(kind)
    const root = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(`[data-office-editor="${kind}"]`)
      expect(element).toBeTruthy()
      return element!
    }, { timeout: 5_000 })
    expect(session.layout).toBe(OFFICE_LAYOUTS[kind])
    expect((await within(root).findByRole<HTMLInputElement>('textbox', { name: 'Document name' })).value).toBe(base)
    expect(within(root).getByText(extension)).toBeTruthy()
    expect(within(root).getByRole('button', { name: mode })).toBeTruthy()
    expect([...within(root).getByRole('menubar').querySelectorAll('[data-menu]')].map((element) => element.textContent)).toEqual(menus)
    expect(Boolean(within(root).queryByText(/This version of Pulpo can't show/))).toBe(placeholder)
    if (kind === 'document') expect(await within(root).findByRole('textbox', { name: 'Document body' })).toBeTruthy()
  })
})

describe('Office editor modules', () => {
  it('shows its loading state until the document has synced or has a cached copy', async () => {
    session.status = { state: 'connecting' }
    const view = mount('spreadsheet')
    expect(await view.findByText('Loading spreadsheet…')).toBeTruthy()
    expect(view.getByRole('button', { name: 'Mode, Viewing' }).hasAttribute('disabled')).toBe(true)
  })

  it('offers Suggesting only for documents', async () => {
    const view = mount('document')
    fireEvent.keyDown(await view.findByRole('button', { name: 'Mode, Editing' }), { key: 'Enter' })
    expect((await view.findAllByRole('menuitemradio')).map((item) => item.textContent?.split(/(?=[A-Z])/)[0])).toEqual(['Editing', 'Suggesting', 'Viewing'])
    cleanup()
    const sheet = mount('spreadsheet')
    fireEvent.keyDown(await sheet.findByRole('button', { name: 'Mode, Editing' }), { key: 'Enter' })
    expect(await sheet.findAllByRole('menuitemradio')).toHaveLength(2)
  })

  it('downloads the document in its native format from the File menu', async () => {
    const view = mount('document')
    await view.findByRole('textbox', { name: 'Document body' })
    fireEvent.keyDown(await view.findByRole('menuitem', { name: 'File' }), { key: 'Enter' })
    fireEvent.keyDown(await view.findByRole('menuitem', { name: 'Download' }), { key: 'ArrowRight' })
    await act(async () => { fireEvent.click(await view.findByRole('menuitem', { name: 'Microsoft Word (.docx)' })) })
    expect(api.downloadDocExport).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc' }), 'document', 'native', { sheet: undefined })
  })

  it('offers the upload a document was imported from while the server keeps it', async () => {
    api.original = { name: 'Report.doc' }
    api.restoreOriginalVersion.mockResolvedValue({ id: 'restored', name: 'Report.doc', kind: 'blob', parentId: 'folder' })
    const show = vi.spyOn(useFileToasts.getState(), 'show')
    const view = mount('document')
    const openOriginal = async () => {
      fireEvent.keyDown(await view.findByRole('menuitem', { name: 'File' }), { key: 'Enter' })
      fireEvent.keyDown(await view.findByRole('menuitem', { name: 'Original file' }), { key: 'ArrowRight' })
    }
    await openOriginal()
    await act(async () => { fireEvent.click(await view.findByRole('menuitem', { name: 'Download “Report.doc”' })) })
    expect(api.downloadOriginalVersion).toHaveBeenCalledWith('doc', { name: 'Report.doc' })
    await openOriginal()
    await act(async () => { fireEvent.click(await view.findByRole('menuitem', { name: 'Restore as a copy' })) })
    expect(api.restoreOriginalVersion).toHaveBeenCalledWith('doc')
    await waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Restored “Report.doc” next to this document' })))
  })

  it('has no original file entry for a document made in Pulpo', async () => {
    const view = mount('spreadsheet')
    fireEvent.keyDown(await view.findByRole('menuitem', { name: 'File' }), { key: 'Enter' })
    await view.findByRole('menuitem', { name: 'Rename' })
    expect(view.queryByRole('menuitem', { name: 'Original file' })).toBeNull()
  })

  it('creates a new document beside this one from File › New and opens it', async () => {
    api.createDoc.mockResolvedValue({ id: 'fresh', name: 'Untitled spreadsheet.xlsx', kind: 'doc', docKind: 'spreadsheet', parentId: 'folder' })
    const view = mount('document')
    const file = await view.findByRole('menuitem', { name: 'File' })
    fireEvent.keyDown(file, { key: 'Enter' })
    fireEvent.keyDown(await view.findByRole('menuitem', { name: 'New' }), { key: 'ArrowRight' })
    await act(async () => { fireEvent.click(await view.findByRole('menuitem', { name: 'Spreadsheet' })) })
    expect(api.createDoc).toHaveBeenCalledWith('folder', 'Untitled spreadsheet.xlsx', { docKind: 'spreadsheet' })
    await waitFor(() => expect(view.getByTestId('location').textContent).toBe('/files/d/fresh'))
  })
})
