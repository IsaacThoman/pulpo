// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import type { FileNode } from '@pulpo/contracts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import PresentationPreview from './PresentationPreview'

// The test runs in apps/web; the decks are the office package's fixtures.
const fixture = (name: string) => new Uint8Array(readFileSync(resolve(process.cwd(), '../../packages/office/fixtures/pptx', name)))
const node = { id: 'deck', name: 'Deck.pptx', kind: 'blob' } as unknown as FileNode

beforeAll(() => {
  // jsdom has no object URLs.
  let next = 0
  Object.assign(URL, { createObjectURL: () => `blob:test/${next++}`, revokeObjectURL: () => undefined })
})
afterEach(() => cleanup())

describe('PresentationPreview', () => {
  it('draws every slide with its text and speaker notes', async () => {
    const onUnsupported = vi.fn()
    const { container } = render(<PresentationPreview node={node} loadFile={async () => fixture('01-layouts-4x3.pptx')} onUnsupported={onUnsupported} />)
    await waitFor(() => expect(container.querySelectorAll('[data-slide-preview]')).toHaveLength(9))
    await waitFor(() => expect(container.querySelector('[data-slide="s256"]')).not.toBeNull())
    expect(screen.getByRole('figure', { name: 'Slide 1' }).textContent).toContain('Quarterly Review')
    expect(screen.getByText(/Welcome everyone/)).toBeTruthy()
    // Pictures load from object URLs made for the deck's assets.
    expect(container.querySelector('image[href^="blob:test/"]')).not.toBeNull()
    expect(onUnsupported).not.toHaveBeenCalled()
  })

  it('falls back when the file is not a readable presentation', async () => {
    const onUnsupported = vi.fn()
    render(<PresentationPreview node={node} loadFile={async () => new TextEncoder().encode('not a deck')} onUnsupported={onUnsupported} />)
    await waitFor(() => expect(onUnsupported).toHaveBeenCalledWith('office_file_unreadable'))
  })
})
