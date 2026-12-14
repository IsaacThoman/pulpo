// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { Editor } from '@tiptap/core'
import type { FileNode } from '@pulpo/contracts'
import {
  createDocumentExtensions,
  createHeaderFooter,
  DOCUMENT_ROOTS,
  documentSchema,
  headerFooterFragment,
  initializeDocument,
  readSectionRecords,
} from '@pulpo/office/document'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'

vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addEventListener: () => undefined }) })
})
import { MemoryDocumentAssets, sanitizeSvg } from './assets'
import { Ruler } from './components/Ruler'
import { StaticStory, StoryEditor } from './components/stories'
import DocumentPreview, { MAX_DOCUMENT_PREVIEW_BYTES } from './DocumentPreview'
import { insertPageNumber, slotFor } from './editor/commands'
import { createUndoManager } from './editor/extensions'
import { findMatches } from './editor/find'
import { PageLayoutStore } from './editor/pagination'
import { DocumentSuggesting, documentSuggestions } from './editor/suggesting'
import { printDocument } from './print'
import type { DocumentController } from './use-document-controller'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('document editor review regressions', () => {
  it('keeps StoryEditor mounted when page.total changes and catches malformed StaticStory fragments', async () => {
    const doc = new Y.Doc()
    initializeDocument(doc)
    const header = createHeaderFooter(doc, 'h1', 'header')
    const para = header.get(0) as Y.XmlElement
    const field = new Y.XmlElement('field')
    field.setAttribute('kind', 'pages')
    para.push([field])
    const assets = new MemoryDocumentAssets()
    const layout = new PageLayoutStore()

    const { rerender, container, unmount } = render(
      <StoryEditor fragment={header} assets={assets} layout={layout} page={{ number: 1, total: 2 }} label="Header" onExit={() => undefined} editable />,
    )
    const firstPm = container.querySelector('.ProseMirror')
    expect(firstPm).not.toBeNull()
    expect(container.querySelector('.pulpo-field')?.textContent).toBe('2')

    rerender(
      <StoryEditor fragment={header} assets={assets} layout={layout} page={{ number: 1, total: 5 }} label="Header" onExit={() => undefined} editable />,
    )
    // Same ProseMirror editor DOM node — not destroyed/recreated on total page change.
    expect(container.querySelector('.ProseMirror')).toBe(firstPm)
    expect(container.querySelector('.pulpo-field')?.textContent).toBe('5')
    unmount()

    // Malformed fragment in StaticStory does not crash React.
    const broken = doc.getMap<unknown>(DOCUMENT_ROOTS.headers)
    const badFrag = new Y.XmlFragment()
    badFrag.insert(0, [new Y.XmlElement('nonexistentNodeType')])
    broken.set('broken', badFrag)
    expect(() => render(<StaticStory fragment={badFrag} assets={assets} page={{ number: 1, total: 1 }} />)).not.toThrow()

    assets.dispose()
    doc.destroy()
  })

  it('sanitizes SVG uploads to strip scripts, foreignObject, event handlers, and external URLs', () => {
    const hostile = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" width="100" height="50">'
      + '<script>alert(1)</script>'
      + '<foreignObject><div>xss</div></foreignObject>'
      + '<image href="https://evil.example/track.png" onclick="alert(2)"/>'
      + '<rect width="50" height="50" fill="#ff0000"/>'
      + '</svg>'
    const clean = sanitizeSvg(hostile)
    expect(clean).toContain('<rect')
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('foreignObject')
    expect(clean).not.toContain('onload')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('evil.example')
  })

  it('assigns one shared formatId per formatting transaction in Suggesting mode and undoes docHeaders page numbers', () => {
    const author = { name: 'Ada', changeId: 'session' }
    const editor = new Editor({
      extensions: [
        ...createDocumentExtensions(),
        DocumentSuggesting.configure({ enabled: () => true, author: () => author }),
      ],
      content: {
        type: 'doc',
        content: [{
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Alpha ', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'Beta' },
          ],
        }],
      },
    })
    // Apply italic across both runs in one transaction.
    editor.view.dispatch(editor.state.tr.addMark(1, 11, editor.schema.mark('italic')))
    const suggestions = documentSuggestions(editor.state.doc)
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]?.kind).toBe('format')
    editor.destroy()

    // createUndoManager tracks docHeaders so insertPageNumber undoes cleanly.
    const doc = new Y.Doc()
    initializeDocument(doc)
    const undo = createUndoManager(doc)
    const id = insertPageNumber(doc, 'default', 'footerDefault', null, 'right')
    expect(headerFooterFragment(doc, id)).not.toBeNull()
    expect(readSectionRecords(doc).default?.footerDefault).toBe(id)
    expect(undo.canUndo()).toBe(true)
    undo.undo()
    expect(headerFooterFragment(doc, id)).toBeNull()
    expect(readSectionRecords(doc).default?.footerDefault).toBeUndefined()
    undo.destroy()
    doc.destroy()
  })

  it('handles invalid Intl.Locale and cleans up window pointer listeners in Ruler', () => {
    const langSpy = vi.spyOn(navigator, 'language', 'get').mockReturnValue('not_a_valid_locale!!!')
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    const editor = new Editor({
      extensions: createDocumentExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] },
    })
    const doc = new Y.Doc()
    initializeDocument(doc)
    const controller = {
      editor,
      canEdit: true,
      model: { styles: { defaults: { paragraph: {}, run: {} }, styles: {} } },
      runtime: { doc },
    } as unknown as DocumentController
    const page = { index: 0, number: 1, pageInSection: 1, sectionId: 'default', top: 0, left: 0, width: 816, height: 1056, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, marginHeader: 48, marginFooter: 48, bodyTop: 96, bodyBottom: 960, footnotesHeight: 0, headerId: null, footerId: null }

    const { getByRole, unmount } = render(<Ruler controller={controller} page={page} zoom={1} />)
    const slider = getByRole('slider', { name: 'Left margin' })
    fireEvent.pointerDown(slider, { clientX: 96 })
    expect(addSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function))
    fireEvent(window, new Event('pointercancel'))
    expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function))

    // Starting another drag and unmounting cleans up window listeners.
    removeSpy.mockClear()
    fireEvent.pointerDown(slider, { clientX: 96 })
    unmount()
    expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('pointerup', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('pointercancel', expect.any(Function))

    langSpy.mockRestore()
    editor.destroy()
    doc.destroy()
  })

  it('revokes late-resolving object URLs after AssetCache.dispose()', async () => {
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    let resolveLoad!: (url: string) => void
    class DelayedAssets extends MemoryDocumentAssets {
      protected override load(): Promise<string> {
        return new Promise<string>((resolve) => { resolveLoad = resolve })
      }
    }
    const cache = new DelayedAssets()
    const promise = cache.url('a'.repeat(64))
    cache.dispose()
    resolveLoad('blob:late-url')
    await expect(promise).rejects.toThrow('Asset cache disposed')
    expect(revokeSpy).toHaveBeenCalledWith('blob:late-url')
  })

  it('respects evenAndOddHeaders and titlePage in slotFor()', () => {
    expect(slotFor({ titlePage: false }, 'header', { pageInSection: 2, number: 2 }, true)).toBe('headerEven')
    expect(slotFor({ titlePage: false }, 'footer', { pageInSection: 2, number: 2 }, true)).toBe('footerEven')
    expect(slotFor({ titlePage: false }, 'header', { pageInSection: 3, number: 3 }, true)).toBe('headerDefault')
    expect(slotFor({ titlePage: true }, 'header', { pageInSection: 1, number: 2 }, true)).toBe('headerFirst')
    expect(slotFor({ titlePage: false }, 'header', { pageInSection: 2, number: 2 }, false)).toBe('headerDefault')
  })

  it('guards regex find with a per-scan time budget and cleans up print iframe on afterprint/pagehide', async () => {
    const schema = documentSchema()
    const doc = schema.node('doc', null, Array.from({ length: 50 }, () => schema.node('paragraph', null, schema.text('alpha beta gamma'))))
    // With a 0ms / tiny expired budget simulated via performance.now, scanning halts immediately without throwing.
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => { now += 100; return now })
    const result = findMatches(doc, 'alpha', { matchCase: false, wholeWord: false, regex: true }, 10_000, 10)
    expect(result.error).toBe(false)
    expect(result.matches.length).toBeLessThan(50)

    // printDocument removes its hidden iframe on afterprint without relying on a 60s timeout.
    const stage = document.createElement('div')
    stage.className = 'pulpo-doc-stage'
    const body = document.createElement('div')
    body.className = 'pulpo-document-body'
    stage.append(body)
    document.body.append(stage)
    const section = {
      id: 'default', startIndex: 0, endIndex: 1, pageWidth: 612, pageHeight: 792, orientation: 'portrait' as const,
      marginTop: 72, marginRight: 72, marginBottom: 72, marginLeft: 72, marginHeader: 36, marginFooter: 36, marginGutter: 0,
      columns: 1, columnSpace: 36, columnSeparator: false, columnWidths: null, start: 'nextPage' as const, titlePage: false,
      pageNumberStart: null, pageNumberFormat: null, verticalAlign: 'top' as const,
      headerDefault: undefined, headerFirst: undefined, headerEven: undefined, footerDefault: undefined, footerFirst: undefined, footerEven: undefined,
    }
    const beforeFrames = document.querySelectorAll('iframe').length
    printDocument(body, [section], null, 'Test')
    const iframe = document.querySelectorAll('iframe')[beforeFrames]!
    expect(iframe).toBeDefined()
    Object.defineProperty(iframe.contentDocument!, 'fonts', { configurable: true, value: { ready: Promise.resolve() } })
    iframe.contentWindow!.focus = vi.fn()
    iframe.contentWindow!.print = vi.fn()
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    window.dispatchEvent(new Event('pagehide'))
    expect(iframe.isConnected).toBe(false)
    stage.remove()
  })

  it('forwards AbortSignal to loadFile in DocumentPreview and refuses oversized files', () => {
    const onUnsupported = vi.fn()
    const loadFile = vi.fn(() => new Promise<Uint8Array>(() => undefined))
    const smallNode = { id: 'f1', name: 'a.docx', sizeBytes: 1024 } as FileNode

    const { unmount } = render(<DocumentPreview node={smallNode} loadFile={loadFile} onUnsupported={onUnsupported} />)
    expect(loadFile).toHaveBeenCalledWith(expect.any(AbortSignal))
    const signal = (loadFile.mock.calls[0] as unknown as [AbortSignal])[0]
    expect(signal.aborted).toBe(false)
    unmount()
    expect(signal.aborted).toBe(true)

    loadFile.mockClear()
    const hugeNode = { id: 'f2', name: 'big.docx', sizeBytes: MAX_DOCUMENT_PREVIEW_BYTES + 1 } as FileNode
    render(<DocumentPreview node={hugeNode} loadFile={loadFile} onUnsupported={onUnsupported} />)
    expect(loadFile).not.toHaveBeenCalled()
    expect(onUnsupported).toHaveBeenCalledWith('too_large')
  })
})
