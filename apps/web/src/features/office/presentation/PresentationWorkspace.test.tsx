// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck } from '@pulpo/office/presentation'
import { MemoryAssetStore } from './assets'
import { PresentationWorkspaceView } from './PresentationWorkspace'
import { usePresentationWorkspace } from './use-presentation-workspace'

afterEach(() => cleanup())

function Harness({ doc, editable = true }: { doc: Y.Doc; editable?: boolean }) {
  const workspace = usePresentationWorkspace({ doc, docId: 'deck', assets: new MemoryAssetStore(), editable })
  return <PresentationWorkspaceView workspace={workspace} />
}

function deck() {
  const doc = new Y.Doc()
  initializeDeck(doc)
  return doc
}

describe('PresentationWorkspace', () => {
  it('shows the filmstrip and the stage, and adds slides from the toolbar', async () => {
    const doc = deck()
    const { container } = render(<Harness doc={doc} />)
    const slides = screen.getByRole('listbox', { name: 'Slides' })
    expect(within(slides).getAllByRole('option')).toHaveLength(1)
    expect(container.querySelector('[data-stage] [data-slide-host]')).not.toBeNull()
    await waitFor(() => expect(container.querySelector('[data-stage] [data-element-id]')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'New slide' }))
    await waitFor(() => expect(within(slides).getAllByRole('option')).toHaveLength(2))
    expect(within(slides).getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true')
    await waitFor(() => expect(container.querySelector('[data-notes-pane] [contenteditable="true"], [data-notes-pane] [role="button"]')).not.toBeNull())
  })

  it('opens the slide sorter and the side panels', async () => {
    const doc = deck()
    const { container } = render(<Harness doc={doc} />)
    fireEvent.click(screen.getByRole('button', { name: 'Theme' }))
    await waitFor(() => expect(container.querySelector('[data-side-panel="theme"]')).not.toBeNull())
    expect(container.querySelectorAll('[data-theme-choice]').length).toBeGreaterThan(3)
  })

  it('offers no editing in viewing mode', () => {
    const doc = deck()
    const { container } = render(<Harness doc={doc} editable={false} />)
    expect((screen.getByRole('button', { name: 'New slide' }) as HTMLButtonElement).disabled).toBe(true)
    expect(container.querySelector('[data-notes-pane] [contenteditable="true"], [data-notes-pane] [role="button"]')).toBeNull()
  })
})
