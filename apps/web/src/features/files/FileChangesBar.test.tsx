// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { FileChangeConflictBody, FileChangeSummary, FileChangesResponse } from '@pulpo/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import { FileChangesBar } from './FileChangesBar'

vi.hoisted(() => {
  window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as never
})
const api = vi.hoisted(() => ({
  fetchFileChanges: vi.fn(),
  fetchFileChangeDiff: vi.fn(),
  updateFileChanges: vi.fn(),
  resolveFileChange: vi.fn(),
}))
vi.mock('./api', async (actual) => ({ ...await actual<object>(), ...api }))

function change(overrides: Partial<FileChangeSummary>): FileChangeSummary {
  return {
    id: 'c1', nodeId: 'n1', name: 'Plan.md', nodeKind: 'doc', mimeType: 'text/markdown', kind: 'update',
    mode: 'write', status: 'applied', available: true, ...overrides,
  }
}

/** The server answers an action with the new state, which later reads return too. */
function answers(mock: ReturnType<typeof vi.fn>, next: FileChangesResponse) {
  mock.mockImplementation(async () => {
    api.fetchFileChanges.mockResolvedValue(next)
    return next
  })
}

function renderBar() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <TooltipProvider>
          <FileChangesBar responseId="resp-1" />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => useAuth.setState({ user: { id: 'user' } } as never))
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('reply Files changes', () => {
  it('lists Write-mode changes and undoes them together', async () => {
    const applied: FileChangesResponse = {
      changes: [
        change({}),
        change({ id: 'c2', nodeId: 'n2', name: 'Drafts', nodeKind: 'folder', mimeType: null, kind: 'create' }),
        change({ id: 'c3', nodeId: 'n3', name: 'Old.md', kind: 'move', fromPath: 'Notes/Old.md', toPath: 'Archive/Old.md' }),
      ],
      canUndo: true,
      canRedo: false,
    }
    api.fetchFileChanges.mockResolvedValue(applied)
    answers(api.updateFileChanges, {
      ...applied,
      changes: applied.changes.map((item) => ({ ...item, status: 'undone' })),
      canUndo: false,
      canRedo: true,
    })
    renderBar()

    expect(await screen.findByText('Changed 3 items')).toBeTruthy()
    expect(screen.getByText('edited')).toBeTruthy()
    expect(screen.getByText('new folder')).toBeTruthy()
    expect(screen.getByText('moved')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Accept all/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }))

    await screen.findByText('Undid changes to 3 items')
    expect(api.updateFileChanges).toHaveBeenCalledWith('resp-1', 'undo')
    expect(screen.getByRole('button', { name: /Redo/ })).toBeTruthy()
  })

  it('offers accepting and rejecting suggestions, all at once or one by one', async () => {
    const pending: FileChangesResponse = {
      changes: [
        change({ mode: 'suggest', status: 'pending', pendingSuggestions: 3 }),
        change({ id: 'c2', nodeId: 'n2', name: 'Budget.xlsx', nodeKind: 'blob', mimeType: null, mode: 'suggest', status: 'pending' }),
      ],
      canUndo: false,
      canRedo: false,
    }
    api.fetchFileChanges.mockResolvedValue(pending)
    answers(api.resolveFileChange, { ...pending, changes: [pending.changes[0]!, { ...pending.changes[1]!, status: 'rejected' }] })
    answers(api.updateFileChanges, { ...pending, changes: pending.changes.map((item) => ({ ...item, status: 'accepted', pendingSuggestions: 0 })) })
    renderBar()

    expect(await screen.findByText('2 suggested changes to review')).toBeTruthy()
    expect(screen.getByText('3 suggestions')).toBeTruthy()
    expect(screen.getByText('new version')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Reject the change to Budget.xlsx' }))
    await screen.findByText('rejected')
    expect(api.resolveFileChange).toHaveBeenCalledWith('c2', 'reject')
    expect(screen.getByText('1 suggested change to review')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Accept all/ }))
    await screen.findByText('Reviewed 2 suggested changes')
    expect(api.updateFileChanges).toHaveBeenCalledWith('resp-1', 'accept')
  })

  it('explains a refused undo with what changed since', async () => {
    api.fetchFileChanges.mockResolvedValue({ changes: [change({})], canUndo: true, canRedo: false })
    const body: FileChangeConflictBody = { error: {
      code: 'file_changes_conflict',
      message: 'Items changed since this reply',
      conflicts: [{ changeId: 'c1', nodeId: 'n1', name: 'Plan.md', kind: 'update', reason: 'edited', expected: '# Plan\n\nShip it', current: '# Plan\n\nShip it soon' }],
    } }
    api.updateFileChanges.mockRejectedValue(new ApiError(409, 'file_changes_conflict', body.error.message, body))
    renderBar()

    fireEvent.click(await screen.findByRole('button', { name: /Undo/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText("These changes can't be undone")).toBeTruthy()
    expect(within(dialog).getByText("Edited since the agent's reply")).toBeTruthy()
    expect(within(dialog).getByText('Ship it')).toBeTruthy()
    expect(within(dialog).getByText('Ship it soon')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows nothing when the reply changed nothing it can list', async () => {
    api.fetchFileChanges.mockResolvedValue({ changes: [], canUndo: false, canRedo: false })
    const view = renderBar()
    await waitFor(() => expect(api.fetchFileChanges).toHaveBeenCalled())
    expect(view.container.textContent).toBe('')
  })

  it('shows localized structured summaries and opens accessible Review changes dialog with Accept and Reject', async () => {
    const pending: FileChangesResponse = {
      changes: [
        change({
          id: 'c-sheet',
          nodeId: 'n-sheet',
          name: 'Budget.xlsx',
          nodeKind: 'doc',
          docKind: 'spreadsheet',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          mode: 'suggest',
          status: 'pending',
          proposal: {
            kind: 'spreadsheet',
            stats: {
              changedCells: 4,
              changedSheets: 1,
              addedSheets: [],
              deletedSheets: [],
              touchedSheets: ['Summary'],
              structuralChanges: false,
              reorderedSheets: false,
            },
          },
          proposalSummary: '4 cells in Summary',
          proposalCount: 4,
        }),
        change({
          id: 'c-slides',
          nodeId: 'n-slides',
          name: 'Deck.pptx',
          nodeKind: 'doc',
          docKind: 'presentation',
          mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          mode: 'suggest',
          status: 'pending',
          proposal: {
            kind: 'presentation',
            stats: { modifiedSlides: 2, addedSlides: 0, deletedSlides: 0, reordered: false },
          },
          proposalSummary: '2 slides edited',
          proposalCount: 2,
        }),
      ],
      canUndo: false,
      canRedo: false,
    }
    api.fetchFileChanges.mockResolvedValue(pending)
    api.fetchFileChangeDiff.mockResolvedValue({
      kind: 'spreadsheet',
      changeId: 'c-sheet',
      nodeId: 'n-sheet',
      name: 'Budget.xlsx',
      status: 'pending',
      stats: pending.changes[0]!.proposal!.stats,
      cells: [{ sheet: 'Summary', cell: 'B2', before: '10', after: '42' }],
      structural: [{ kind: 'sheet_structure', sheet: 'Summary', detail: 'frozen panes (1 rows, 0 cols)' }],
      totalCells: 1,
      offset: 0,
      limit: 100,
      hasMore: false,
    })
    answers(api.resolveFileChange, {
      ...pending,
      changes: [{ ...pending.changes[0]!, status: 'accepted' }, pending.changes[1]!],
    })
    renderBar()

    expect(await screen.findByText('4 cells in Summary')).toBeTruthy()
    expect(screen.getByText('2 slides edited')).toBeTruthy()

    // Open the accessible Review changes dialog and verify cell diff + Accept action!
    fireEvent.click(screen.getByRole('button', { name: 'Review changes to Budget.xlsx' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Review changes to Budget.xlsx')).toBeTruthy()
    expect(await within(dialog).findByText('B2')).toBeTruthy()
    expect(within(dialog).getByText('10')).toBeTruthy()
    expect(within(dialog).getByText('42')).toBeTruthy()
    expect(api.fetchFileChangeDiff).toHaveBeenCalledWith('c-sheet', { offset: 0, limit: 100 })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await screen.findByText('accepted')
    expect(api.resolveFileChange).toHaveBeenCalledWith('c-sheet', 'accept')
  })
})
