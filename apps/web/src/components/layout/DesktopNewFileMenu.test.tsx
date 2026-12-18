// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import { useFileToasts } from '@/features/files/browser/toasts'
import { DesktopNewFileMenu } from './DesktopNewFileMenu'

const auth = vi.hoisted(() => ({ user: { id: 'user' } as { id: string } | null, filesEnabled: true, officeDocKinds: null as Record<string, number> | null }))
vi.mock('@/stores/auth', () => ({ useAuth: (select: (state: unknown) => unknown) => select(auth) }))
const createDoc = vi.hoisted(() => vi.fn())
vi.mock('@/features/files/api', async (original) => ({ ...await original<typeof import('@/features/files/api')>(), createDoc }))

let command: ((name: string) => void) | null = null
const setNewFileMenu = vi.fn(async (kinds: string[]) => { void kinds })

function Location() {
  return <output data-testid="location">{useLocation().pathname}</output>
}

const show = () => render(<MemoryRouter initialEntries={['/']}><DesktopNewFileMenu /><Location /></MemoryRouter>)

beforeEach(() => {
  auth.user = { id: 'user' }
  auth.filesEnabled = true
  auth.officeDocKinds = { ...OFFICE_SCHEMA_VERSIONS }
  ;(window as { pulpoDesktop?: unknown }).pulpoDesktop = {
    setNewFileMenu,
    onCommand: (listener: (name: string) => void) => {
      command = listener
      return () => { command = null }
    },
  }
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  delete (window as { pulpoDesktop?: unknown }).pulpoDesktop
})

describe('DesktopNewFileMenu', () => {
  it('offers the kinds the server hosts and clears them when it unmounts', () => {
    const view = show()
    expect(setNewFileMenu).toHaveBeenLastCalledWith(['document', 'spreadsheet', 'presentation', 'markdown'])
    view.unmount()
    expect(setNewFileMenu).toHaveBeenLastCalledWith([])
    expect(command).toBeNull()
  })

  it('offers only Markdown before the server hosts Office documents, and nothing without Files', () => {
    auth.officeDocKinds = null
    show()
    expect(setNewFileMenu).toHaveBeenLastCalledWith(['markdown'])
    cleanup()
    auth.filesEnabled = false
    show()
    expect(setNewFileMenu).toHaveBeenLastCalledWith([])
    expect(command).toBeNull()
  })

  it('creates the chosen kind in My files and opens it', async () => {
    createDoc.mockResolvedValue({ id: 'sheet' })
    show()
    await act(async () => { command?.('files-new-spreadsheet') })
    expect(createDoc).toHaveBeenCalledWith(null, 'Untitled spreadsheet.xlsx', { docKind: 'spreadsheet' })
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/files/d/sheet'))
  })

  it('ignores other commands and kinds not on offer, and reports failures', async () => {
    auth.officeDocKinds = null
    createDoc.mockRejectedValue(new ApiError(501, 'office_codec_unavailable', 'no'))
    const show_ = vi.spyOn(useFileToasts.getState(), 'show')
    show()
    await act(async () => {
      command?.('files-new-presentation')
      command?.('new-chat')
    })
    expect(createDoc).not.toHaveBeenCalled()
    await act(async () => { command?.('files-new-markdown') })
    await waitFor(() => expect(show_).toHaveBeenCalledWith(expect.objectContaining({ message: "This kind of document isn't available on this server", tone: 'error' })))
  })
})
