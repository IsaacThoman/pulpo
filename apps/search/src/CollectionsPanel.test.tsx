// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readSearchHandoff, type SearchCollection } from '@pulpo/contracts/search'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CollectionsPanel } from './CollectionsPanel'
import { pulpoOrigin } from './auth'
import type { SearchCollections } from './use-collections'

const collection: SearchCollection = {
  id: 'first', name: 'Reading list', items: Array.from({ length: 6 }, (_, index) => ({
    url: `https://example.com/${index}`, title: `Title [${index}]`, snippet: `Preview ${index}`, savedAt: '2026-04-25T09:05:00Z',
  })),
}

function state(overrides?: Partial<SearchCollections>): SearchCollections {
  return {
    collections: [collection], ready: true, loading: false, saving: false, error: null, reload: vi.fn(),
    createCollection: vi.fn().mockResolvedValue(true), renameCollection: vi.fn().mockResolvedValue(true),
    removeItem: vi.fn().mockResolvedValue(true), deleteCollection: vi.fn().mockResolvedValue(true),
    saveItem: vi.fn().mockResolvedValue(true), ...overrides,
  }
}

function openCollection() {
  fireEvent.click(screen.getByText('Reading list'))
  return within(screen.getByText('Reading list').closest('details')!)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('CollectionsPanel', () => {
  it('shows saved pages and sends up to five valid URLs to Pulpo Chat', () => {
    const fixture = state()
    render(<CollectionsPanel state={fixture} userId="user" />)
    const details = openCollection()
    expect(details.getByText('(6 items)')).toBeDefined()
    expect(details.getByText('Preview 0')).toBeDefined()
    expect(details.getByRole('link', { name: 'Title [0]' }).getAttribute('href')).toBe(collection.items[0]?.url)
    const ask = new URL((details.getByRole('link', { name: 'Ask Pulpo with this collection' }) as HTMLAnchorElement).href)
    expect(ask.origin).toBe(pulpoOrigin)
    expect(ask.pathname).toBe('/search/ask')
    expect(readSearchHandoff(ask.hash)).toEqual({
      query: 'Summarize the sources in my “Reading list” collection.',
      sources: collection.items.slice(0, 5).map(item => item.url),
    })
    fireEvent.click(details.getByRole('button', { name: 'Remove Title [0]' }))
    expect(fixture.removeItem).toHaveBeenCalledWith(collection.id, collection.items[0]?.url)
  })

  it('creates and renames collections, and asks before deleting a collection', () => {
    const fixture = state()
    render(<CollectionsPanel state={fixture} userId="user" />)
    fireEvent.change(screen.getByLabelText('New collection name'), { target: { value: ' Later ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create collection' }))
    expect(fixture.createCollection).toHaveBeenCalledWith('Later')
    const details = openCollection()
    fireEvent.click(details.getByRole('button', { name: 'Rename' }))
    fireEvent.change(details.getByLabelText('Collection name'), { target: { value: ' Travel ' } })
    fireEvent.click(details.getByRole('button', { name: 'Save name' }))
    expect(fixture.renameCollection).toHaveBeenCalledWith('first', 'Travel')
    fireEvent.click(details.getByRole('button', { name: 'Delete' }))
    expect(fixture.deleteCollection).not.toHaveBeenCalled()
    fireEvent.click(details.getByRole('button', { name: 'Cancel' }))
    expect(details.queryByRole('button', { name: 'Delete collection' })).toBeNull()
    fireEvent.click(details.getByRole('button', { name: 'Delete' }))
    fireEvent.click(details.getByRole('button', { name: 'Delete collection' }))
    expect(fixture.deleteCollection).toHaveBeenCalledWith('first')
  })

  it('downloads a readable Markdown export and a complete JSON export', async () => {
    const createObjectURL = vi.fn<(blob: Blob) => string>().mockReturnValue('blob:collection')
    const revokeObjectURL = vi.fn()
    class DownloadURL extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    }
    vi.stubGlobal('URL', DownloadURL)
    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
    })
    render(<CollectionsPanel state={state()} userId="user" />)
    const details = openCollection()
    fireEvent.click(details.getByRole('button', { name: 'Export Markdown' }))
    fireEvent.click(details.getByRole('button', { name: 'Export JSON' }))
    const blobs = createObjectURL.mock.calls.map(([blob]) => new Promise<string>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.readAsText(blob)
    }))
    const [md, json] = await Promise.all(blobs)
    expect(downloads).toEqual(['reading-list.md', 'reading-list.json'])
    expect(md).toContain('# Reading list\n\n- [Title \\[0\\]](<https://example.com/0>)\n  Preview 0')
    expect(JSON.parse(json!)).toEqual(collection)
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledTimes(2))
  })

  it('provides sign-in, loading, and sync-error feedback', () => {
    const { rerender } = render(<CollectionsPanel state={state()} userId={undefined} />)
    expect(screen.getByText('Sign in to sync your saved collections.')).toBeDefined()
    rerender(<CollectionsPanel state={state({ collections: [], ready: false, loading: true })} userId="user" />)
    expect(screen.getByRole('status').textContent).toBe('Loading collections…')
    const failed = state({ collections: [], ready: false, error: 'Sync failed.' })
    rerender(<CollectionsPanel state={failed} userId="user" />)
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Reload collections' }))
    expect(failed.reload).toHaveBeenCalledOnce()
  })
})
