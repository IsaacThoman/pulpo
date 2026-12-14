// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { FileNode } from '@pulpo/contracts'
import { createInitialDeck } from '@pulpo/office/presentation'
import { writePptx } from '@pulpo/office/presentation/pptx'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import PresentationPreview from './PresentationPreview'

// The test runs in apps/web; the decks are the office package's fixtures.
const fixture = (name: string) => new Uint8Array(readFileSync(resolve(process.cwd(), '../../packages/office/fixtures/pptx', name)))
const node = { id: 'deck', name: 'Deck.pptx', kind: 'blob' } as unknown as FileNode

const createdBlobTypes: string[] = []

beforeAll(() => {
  // jsdom has no object URLs.
  let next = 0
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      createdBlobTypes.push(blob.type)
      return `blob:test/${next++}`
    },
    revokeObjectURL: () => undefined,
  })
})
afterEach(() => {
  createdBlobTypes.length = 0
  cleanup()
})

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

  it('never creates executable image/svg+xml blob URLs and opens safe links on click', async () => {
    const deck = createInitialDeck()
    const second = { ...deck.slides[0]!, id: 'slide-2', order: 'a1', elements: [] }
    deck.slides.push(second)
    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="10" height="10"/></svg>')
    const svgSha = 'f'.repeat(64)
    deck.slides[0]!.elements.push(
      { type: 'picture', id: 'p1', name: 'SvgPic', z: 'z0', xfrm: { x: 0, y: 0, w: 914_400, h: 914_400 }, fill: { kind: 'image', image: { sha256: svgSha, mime: 'image/svg+xml' } } },
      { type: 'shape', id: 'l1', name: 'ExtLink', z: 'z1', xfrm: { x: 0, y: 0, w: 914_400, h: 914_400 }, link: { url: 'https://pulpo.ai' }, text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Visit Pulpo', props: {} }] }] } },
      { type: 'shape', id: 'l2', name: 'JumpLink', z: 'z2', xfrm: { x: 0, y: 914_400, w: 914_400, h: 914_400 }, link: { slide: 'slide-2' }, text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Go slide 2', props: {} }] }] } },
    )
    const pptx = writePptx(deck, { assets: new Map([[svgSha, svgBytes]]), now: new Date(0) }).bytes
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    const { container } = render(<PresentationPreview node={node} loadFile={async () => pptx} onUnsupported={vi.fn()} />)
    await waitFor(() => expect(container.querySelector('[data-preview-current] [data-link-url]')).not.toBeNull())
    expect(createdBlobTypes).not.toContain('image/svg+xml')

    fireEvent.click(container.querySelector('[data-preview-current] [data-link-url]')!)
    expect(openSpy).toHaveBeenCalledWith('https://pulpo.ai/', '_blank', 'noopener,noreferrer')

    fireEvent.click(container.querySelector('[data-preview-current] [data-link-slide]')!)
    await waitFor(() => expect(screen.getByText('2 of 2')).toBeTruthy())
    openSpy.mockRestore()
  })

  it('falls back when the file is not a readable presentation', async () => {
    const onUnsupported = vi.fn()
    render(<PresentationPreview node={node} loadFile={async () => new TextEncoder().encode('not a deck')} onUnsupported={onUnsupported} />)
    await waitFor(() => expect(onUnsupported).toHaveBeenCalledWith('office_file_unreadable'))
  })
})
