// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { FileNode } from '@pulpo/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ApiError } from '@/lib/api'
import { useFileToasts } from '@/features/files/browser/toasts'
import { DownloadMenu } from './DownloadMenu'
import { ModeSwitch } from './ModeSwitch'
import { OfficeTitle } from './OfficeTitle'

const auth = vi.hoisted(() => ({ user: { id: 'owner' }, officeConversionEnabled: false }))
vi.mock('@/stores/auth', () => ({ useAuth: (selector: (state: unknown) => unknown) => selector(auth) }))
const api = vi.hoisted(() => ({ updateFileNode: vi.fn(), downloadDocExport: vi.fn() }))
vi.mock('@/features/files/api', async (original) => ({ ...await original<typeof import('@/features/files/api')>(), ...api }))

const node = { id: 'doc', name: 'Budget.xlsx', kind: 'doc', docKind: 'spreadsheet', parentId: null, revision: 4, trashedAt: null } as unknown as FileNode

function mount(children: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><TooltipProvider>{children}</TooltipProvider></QueryClientProvider>)
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  auth.officeConversionEnabled = false
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('OfficeTitle', () => {
  const rename = async (value: string) => {
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Document name' })
    fireEvent.change(input, { target: { value } })
    await act(async () => { fireEvent.blur(input) })
    return input
  }

  it('edits the base name and shows the extension beside it', async () => {
    api.updateFileNode.mockResolvedValue({})
    mount(<OfficeTitle node={node} kind="spreadsheet" />)
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Document name' }).value).toBe('Budget')
    expect(screen.getByText('xlsx')).toBeTruthy()
    await rename('Budget 2027')
    expect(api.updateFileNode).toHaveBeenCalledWith('doc', { name: 'Budget 2027.xlsx', expectedRevision: 4 })
  })

  it('forgives a typed extension and ignores unchanged or empty names', async () => {
    api.updateFileNode.mockResolvedValue({})
    mount(<OfficeTitle node={node} kind="spreadsheet" />)
    await rename('Forecast.XLSX')
    expect(api.updateFileNode).toHaveBeenLastCalledWith('doc', { name: 'Forecast.xlsx', expectedRevision: 4 })
    api.updateFileNode.mockClear()
    await rename('  ')
    await rename('Budget')
    expect(api.updateFileNode).not.toHaveBeenCalled()
  })

  it('restores the name on Escape and explains a failed rename', async () => {
    api.updateFileNode.mockRejectedValue(new ApiError(409, 'file_name_conflict', 'taken'))
    mount(<OfficeTitle node={node} kind="spreadsheet" />)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Document name' })
    input.focus()
    fireEvent.change(input, { target: { value: 'Draft' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
    expect(input.value).toBe('Budget')
    expect(api.updateFileNode).not.toHaveBeenCalled()
    await rename('Plans')
    expect(screen.getByText('An item named "Plans.xlsx" already exists here')).toBeTruthy()
    expect(input.value).toBe('Budget')
  })
})

describe('ModeSwitch', () => {
  it('shows the mode and offers only the modes the editor supports', async () => {
    const onChange = vi.fn()
    mount(<ModeSwitch mode="editing" modes={['editing', 'viewing']} onChange={onChange} />)
    const button = screen.getByRole('button', { name: 'Mode, Editing' })
    fireEvent.keyDown(button, { key: 'Enter' })
    const items = await screen.findAllByRole('menuitemradio')
    expect(items.map((item) => item.textContent)).toEqual(['EditingEdit the document directly', 'ViewingRead or print without changing anything'])
    expect(items[0]!.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(items[1]!)
    expect(onChange).toHaveBeenCalledWith('viewing')
  })

  it('is disabled while the document cannot be edited', () => {
    mount(<ModeSwitch mode="viewing" onChange={vi.fn()} disabled />)
    expect(screen.getByRole('button', { name: 'Mode, Viewing' }).hasAttribute('disabled')).toBe(true)
  })
})

describe('DownloadMenu', () => {
  const open = async () => {
    fireEvent.keyDown(screen.getByRole('button', { name: 'Download' }), { key: 'Enter' })
    return screen.findAllByRole('menuitem')
  }

  it('downloads the native format and offers PDF only with a converter or a fallback', async () => {
    api.downloadDocExport.mockResolvedValue(undefined)
    mount(<DownloadMenu node={node} kind="spreadsheet" onError={vi.fn()} sheet="sheet-2" />)
    const items = await open()
    expect(items.map((item) => item.dataset.format)).toEqual(['native', 'pdf', 'csv'])
    expect(items[0]!.textContent).toContain('Microsoft Excel (.xlsx)')
    expect(items[1]!.getAttribute('aria-disabled')).toBe('true')
    expect(items[1]!.textContent).toContain('Not available on this server')
    await act(async () => { fireEvent.click(items[2]!) })
    expect(api.downloadDocExport).toHaveBeenCalledWith(node, 'spreadsheet', 'csv', { sheet: 'sheet-2' })
  })

  it('uses the print fallback for PDF without a converter, and the server with one', async () => {
    const pdfFallback = vi.fn()
    const view = mount(<DownloadMenu node={node} kind="spreadsheet" onError={vi.fn()} pdfFallback={pdfFallback} />)
    fireEvent.click((await open())[1]!)
    expect(pdfFallback).toHaveBeenCalledOnce()
    expect(api.downloadDocExport).not.toHaveBeenCalled()
    view.unmount()

    auth.officeConversionEnabled = true
    api.downloadDocExport.mockResolvedValue(undefined)
    mount(<DownloadMenu node={node} kind="spreadsheet" onError={vi.fn()} pdfFallback={pdfFallback} />)
    await act(async () => { fireEvent.click((await open())[1]!) })
    expect(api.downloadDocExport).toHaveBeenCalledWith(node, 'spreadsheet', 'pdf', { sheet: undefined })
    expect(pdfFallback).toHaveBeenCalledOnce()
  })

  it('says a PDF is being prepared while the server converts it', async () => {
    vi.useFakeTimers()
    try {
      auth.officeConversionEnabled = true
      let finish!: () => void
      api.downloadDocExport.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
      mount(<DownloadMenu node={node} kind="spreadsheet" onError={vi.fn()} />)
      fireEvent.keyDown(screen.getByRole('button', { name: 'Download' }), { key: 'Enter' })
      fireEvent.click(screen.getAllByRole('menuitem')[1]!)
      expect(useFileToasts.getState().toasts).toEqual([])
      await act(async () => { await vi.advanceTimersByTimeAsync(500) })
      expect(useFileToasts.getState().toasts).toMatchObject([{ message: 'Preparing “Budget.pdf”…', pending: true }])
      await act(async () => { finish() })
      expect(useFileToasts.getState().toasts).toEqual([])
    } finally {
      vi.useRealTimers()
      useFileToasts.setState({ toasts: [] })
    }
  })

  it('reports a failed download', async () => {
    const onError = vi.fn()
    api.downloadDocExport.mockRejectedValue(new ApiError(503, 'office_converter_unavailable', 'no'))
    mount(<DownloadMenu node={node} kind="spreadsheet" onError={onError} />)
    await act(async () => { fireEvent.click((await open())[0]!) })
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Converting this format isn't available on this server"))
  })
})
