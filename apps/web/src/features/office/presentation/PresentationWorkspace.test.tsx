// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { createInitialDeck, initializeDeck, PULPO_FIRST_SLIDE_ID, readDeck } from '@pulpo/office/presentation'
import { MemoryAssetStore } from './assets'
import { addSlide, insertElements } from './model/ops'
import { printPresentation } from './print'
import { PresentationWorkspaceView } from './PresentationWorkspace'
import { usePresentationWorkspace } from './use-presentation-workspace'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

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

  it('falls back to in-window presenter view when pop-ups are blocked and activates slide links in SlideShow', async () => {
    const doc = deck()
    const secondId = addSlide(doc, readDeck(doc), { afterId: PULPO_FIRST_SLIDE_ID })!
    insertElements(doc, PULPO_FIRST_SLIDE_ID, [
      {
        type: 'shape', id: '', z: '', name: 'LinkShape',
        xfrm: { x: 0, y: 0, w: 1_000_000, h: 500_000 },
        link: { url: 'https://pulpo.ai' },
        text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'External', props: {} }] }] },
      },
      {
        type: 'shape', id: '', z: '', name: 'JumpShape',
        xfrm: { x: 0, y: 600_000, w: 1_000_000, h: 500_000 },
        link: { slide: secondId },
        text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Jump', props: {} }] }] },
      },
    ])
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<Harness doc={doc} />)

    fireEvent.click(screen.getAllByRole('button', { name: 'Slideshow' })[0]!)
    await waitFor(() => expect(document.querySelector('[data-slideshow]')).not.toBeNull())

    // Clicking an external link in SlideShow opens it with noopener,noreferrer and does NOT advance.
    const extEl = document.querySelector('[data-show-slide] [data-link-url]')!
    fireEvent.click(extEl)
    expect(openSpy).toHaveBeenCalledWith('https://pulpo.ai/', '_blank', 'noopener,noreferrer')
    expect(document.querySelector('[data-slideshow]')!.getAttribute('data-show-index')).toBe('0')

    // Clicking a slide link jumps directly to that slide.
    const jumpEl = document.querySelector('[data-show-slide] [data-link-slide]')!
    fireEvent.click(jumpEl)
    await waitFor(() => expect(document.querySelector('[data-slideshow]')!.getAttribute('data-show-index')).toBe('1'))

    // Opening Presenter View when window.open returns null renders the in-window fallback.
    fireEvent.click(screen.getByRole('button', { name: 'Presenter view' }))
    await waitFor(() => expect(document.querySelector('[data-presenter-fallback]')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Close presenter view' }))
    await waitFor(() => expect(document.querySelector('[data-presenter-fallback]')).toBeNull())
  })

  it('prints all slides into a sized @page iframe for PDF fallback', () => {
    const model = createInitialDeck()
    model.slides.push({ ...model.slides[0]!, id: 's2', order: 'a1' })
    const origCreate = document.createElement.bind(document)
    const printMock = vi.fn()
    let capturedFrame: HTMLIFrameElement | null = null
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
      const el = origCreate(tag, options)
      if (tag === 'iframe') {
        capturedFrame = el as HTMLIFrameElement
        Object.defineProperty(el, 'contentWindow', {
          configurable: true,
          get: () => ({ focus: vi.fn(), print: printMock, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
        })
      }
      return el
    }) as typeof document.createElement)

    printPresentation(model, () => undefined, 'Demo.pptx')
    expect(printMock).toHaveBeenCalledOnce()
    const frameDoc = capturedFrame!.contentDocument!
    expect(frameDoc.querySelector('style')!.textContent).toContain('@page { size:')
    expect(frameDoc.querySelectorAll('.pulpo-print-slide')).toHaveLength(2)
    capturedFrame!.remove()
  })
})
