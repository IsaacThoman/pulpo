import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { DOC_SCHEMA_VERSION } from '@pulpo/client-core/doc-schema'
import { DOC_KINDS, OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts'
import { updateRootNames } from '@pulpo/office/kinds'
import {
  adapterOf,
  assertUpdateRoots,
  deriveDocText,
  DOC_KIND_ADAPTERS,
  docKindLabel,
  docKindOf,
  hostedOfficeDocKinds,
  MAX_DOC_UPDATE_BYTES_ANY_KIND,
  referencedAssetDigests,
  stateDocKinds,
  storedDocKind,
  xmlFragmentBlocks,
  ydocFromState,
} from './doc-kinds.js'

const digest = (char: string) => char.repeat(64)

function paragraph(text: string) {
  const element = new Y.XmlElement('paragraph')
  element.insert(0, [new Y.XmlText(text)])
  return element
}

describe('document kind adapters', () => {
  it('has one adapter per kind with the schema versions clients join with', () => {
    expect(Object.keys(DOC_KIND_ADAPTERS).sort()).toEqual([...DOC_KINDS].sort())
    for (const kind of DOC_KINDS) expect(DOC_KIND_ADAPTERS[kind].kind).toBe(kind)
    expect(DOC_KIND_ADAPTERS.markdown.schemaVersion).toBe(DOC_SCHEMA_VERSION)
    expect(DOC_KIND_ADAPTERS.document.schemaVersion).toBe(OFFICE_SCHEMA_VERSIONS.document)
    expect(DOC_KIND_ADAPTERS.spreadsheet.schemaVersion).toBe(OFFICE_SCHEMA_VERSIONS.spreadsheet)
    expect(DOC_KIND_ADAPTERS.presentation.schemaVersion).toBe(OFFICE_SCHEMA_VERSIONS.presentation)
    expect(hostedOfficeDocKinds()).toEqual({
      document: OFFICE_SCHEMA_VERSIONS.document,
      spreadsheet: OFFICE_SCHEMA_VERSIONS.spreadsheet,
      presentation: OFFICE_SCHEMA_VERSIONS.presentation,
    })
  })

  it('sizes the largest single update by the most generous kind', () => {
    expect(MAX_DOC_UPDATE_BYTES_ANY_KIND).toBe(DOC_KIND_ADAPTERS.spreadsheet.maxStateBytes)
    expect(DOC_KIND_ADAPTERS.markdown.maxStateBytes).toBeLessThan(DOC_KIND_ADAPTERS.document.maxStateBytes)
  })

  it('starts every kind with a state that writes only its own roots and projects to text', () => {
    for (const kind of DOC_KINDS) {
      const adapter = DOC_KIND_ADAPTERS[kind]
      const state = adapter.initialState()
      expect(() => assertUpdateRoots(kind, state)).not.toThrow()
      for (const root of updateRootNames(state)) expect(adapter.allowedRoots.has(root)).toBe(true)
      expect(typeof adapter.deriveText(ydocFromState(state))).toBe('string')
      // Empty documents never throw, even ones that never initialised a root.
      expect(adapter.deriveText(new Y.Doc())).toBe('')
    }
  })

  it('starts a document with one paragraph and a workbook with one sheet', () => {
    const document = ydocFromState(DOC_KIND_ADAPTERS.document.initialState())
    expect(document.getXmlFragment('body').toArray().map((node) => (node as Y.XmlElement).nodeName)).toEqual(['paragraph'])
    const workbook = ydocFromState(DOC_KIND_ADAPTERS.spreadsheet.initialState())
    const order = workbook.getArray<string>('sheetOrder').toArray()
    expect(order).toHaveLength(1)
    expect(order[0]).toMatch(/^sheet-/)
    expect((workbook.getMap('sheets').get(order[0]!) as Y.Map<unknown>).get('name')).toBe('Sheet1')
    expect(DOC_KIND_ADAPTERS.spreadsheet.deriveText(workbook)).toBe('## Sheet1')
    // Each new workbook gets its own sheet id.
    const other = ydocFromState(DOC_KIND_ADAPTERS.spreadsheet.initialState())
    expect(other.getArray<string>('sheetOrder').get(0)).not.toBe(order[0])
    expect(updateRootNames(DOC_KIND_ADAPTERS.presentation.initialState()).size).toBe(0)
  })

  it('splits a fragment into its blocks, with nested blocks as lines', () => {
    const doc = new Y.Doc()
    const list = new Y.XmlElement('bulletList')
    const item = new Y.XmlElement('listItem')
    list.insert(0, [item])
    const body = doc.getXmlFragment('body')
    body.insert(0, [paragraph('Title'), new Y.XmlElement('paragraph'), list, paragraph('End  ')])
    item.insert(0, [paragraph('one'), paragraph('two')])
    expect(xmlFragmentBlocks(body)).toEqual(['Title', '', 'one\ntwo', 'End  '])
    // The document codec's projection keeps the text of blocks it does not know.
    expect(DOC_KIND_ADAPTERS.document.deriveText(doc)).toBe('Title\n\none\n\ntwo\n\nEnd')
  })

  it('projects a presentation to its slides in order with their text', () => {
    const doc = new Y.Doc()
    const slides = doc.getMap<Y.Map<unknown>>('slides')
    for (const [id, order, text] of [['b', 'a1', 'Second'], ['a', 'a2', 'Third'], ['c', 'a0', 'First']] as const) {
      const slide = new Y.Map<unknown>()
      slides.set(id, slide)
      slide.set('order', order)
      const shapes = new Y.Map<unknown>()
      slide.set('shapes', shapes)
      const fragment = new Y.XmlFragment()
      shapes.set('title', fragment)
      fragment.insert(0, [paragraph(text)])
    }
    slides.set('d', new Y.Map())
    expect(DOC_KIND_ADAPTERS.presentation.deriveText(doc)).toBe(
      '## Slide 1\n\nFirst\n\n## Slide 2\n\nSecond\n\n## Slide 3\n\nThird\n\n## Slide 4',
    )
  })

  it('falls back when a projection throws', () => {
    const adapter = DOC_KIND_ADAPTERS.document
    const original = adapter.deriveText
    adapter.deriveText = () => { throw new Error('broken') }
    try {
      expect(deriveDocText('document', new Y.Doc(), 'stored')).toBe('stored')
    } finally {
      adapter.deriveText = original
    }
  })
})

describe('document kinds of nodes', () => {
  it('reads Markdown from a missing kind and Office kinds from the column', () => {
    expect(docKindOf({ kind: 'doc', docKind: null })).toBe('markdown')
    expect(docKindOf({ kind: 'doc' })).toBe('markdown')
    expect(docKindOf({ kind: 'doc', docKind: 'spreadsheet' })).toBe('spreadsheet')
    expect(docKindOf({ kind: 'blob', docKind: null })).toBeNull()
    expect(docKindOf({ kind: 'folder' })).toBeNull()
    expect(adapterOf({ kind: 'doc', docKind: 'presentation' })).toBe(DOC_KIND_ADAPTERS.presentation)
  })

  it('refuses kinds it does not know rather than treating them as Markdown', () => {
    expect(() => docKindOf({ kind: 'doc', docKind: 'drawing' })).toThrow(expect.objectContaining({ code: 'file_doc_kind_unknown' }))
    expect(() => docKindOf({ kind: 'doc', docKind: 'markdown' })).toThrow(expect.objectContaining({ code: 'file_doc_kind_unknown' }))
    expect(() => adapterOf({ kind: 'blob' })).toThrow(expect.objectContaining({ code: 'file_not_doc' }))
  })

  it('stores Markdown as null', () => {
    expect(storedDocKind('markdown')).toBeNull()
    expect(storedDocKind('document')).toBe('document')
  })

  it('labels kinds for people and agents', () => {
    expect(docKindLabel('markdown')).toBe('Markdown document')
    expect(docKindLabel('spreadsheet')).toBe('live spreadsheet (.xlsx)')
  })
})

describe('update root allowlist', () => {
  function updateWith(write: (doc: Y.Doc) => void) {
    const doc = new Y.Doc()
    write(doc)
    return Y.encodeStateAsUpdate(doc)
  }

  it('accepts updates to the kind’s own roots', () => {
    expect(() => assertUpdateRoots('markdown', updateWith((doc) => doc.getXmlFragment('default').insert(0, [paragraph('x')])))).not.toThrow()
    expect(() => assertUpdateRoots('spreadsheet', updateWith((doc) => doc.getMap('workbook').set('title', 'x')))).not.toThrow()
    expect(() => assertUpdateRoots('document', new Uint8Array([0, 0]))).not.toThrow()
  })

  it('refuses roots of another kind or unknown roots', () => {
    const markdown = updateWith((doc) => doc.getXmlFragment('default').insert(0, [paragraph('x')]))
    const body = updateWith((doc) => doc.getXmlFragment('body').insert(0, [paragraph('x')]))
    const stray = updateWith((doc) => doc.getMap('anything').set('x', 1))
    for (const [kind, update] of [['document', markdown], ['markdown', body], ['presentation', body], ['spreadsheet', stray], ['markdown', stray]] as const) {
      expect(() => assertUpdateRoots(kind, update)).toThrow(expect.objectContaining({ code: 'invalid_update', statusCode: 400 }))
    }
  })

  it('refuses bytes that are not a Yjs update', () => {
    expect(() => assertUpdateRoots('document', new Uint8Array([255, 255, 255, 255]))).toThrow(expect.objectContaining({ code: 'invalid_update' }))
  })
})

describe('kinds a stored state can be', () => {
  const stateWith = (write: (doc: Y.Doc) => void) => {
    const doc = new Y.Doc()
    write(doc)
    return Y.encodeStateAsUpdate(doc)
  }

  it('reads the kind from the roots a state writes', () => {
    expect(stateDocKinds(stateWith((doc) => doc.getXmlFragment('default').insert(0, [paragraph('x')])))).toEqual(['markdown'])
    expect(stateDocKinds(DOC_KIND_ADAPTERS.spreadsheet.initialState())).toEqual(['spreadsheet'])
    expect(stateDocKinds(DOC_KIND_ADAPTERS.document.initialState())).toEqual(['document'])
    // An empty state could be any kind.
    expect(stateDocKinds(DOC_KIND_ADAPTERS.presentation.initialState())).toEqual([...DOC_KINDS])
  })

  it('is no kind for mixed or unknown roots, or bytes that are not a state', () => {
    expect(stateDocKinds(stateWith((doc) => {
      doc.getXmlFragment('default').insert(0, [paragraph('x')])
      doc.getMap('sheets').set('a', 1)
    }))).toEqual([])
    expect(stateDocKinds(stateWith((doc) => doc.getMap('anything').set('x', 1)))).toEqual([])
    expect(stateDocKinds(new Uint8Array([255, 255, 255, 255]))).toEqual([])
  })
})

describe('referenced assets', () => {
  it('finds digests mentioned anywhere in a kind’s roots', () => {
    const doc = new Y.Doc()
    const image = new Y.XmlElement('image')
    image.setAttribute('src', `asset:${digest('a')}`)
    doc.getXmlFragment('body').insert(0, [image])
    doc.getMap('docMeta').set('thumbnail', digest('b'))
    doc.getMap('stray').set('ignored', digest('c'))
    // The fallback, for kinds without their own listing (documents have one).
    const own = DOC_KIND_ADAPTERS.document.referencedAssets
    delete DOC_KIND_ADAPTERS.document.referencedAssets
    try {
      expect(referencedAssetDigests('document', doc, [digest('a'), digest('b'), digest('c'), digest('d')]))
        .toEqual(new Set([digest('a'), digest('b')]))
    } finally {
      DOC_KIND_ADAPTERS.document.referencedAssets = own
    }
  })

  it('uses a kind’s own listing when it has one', () => {
    const adapter = DOC_KIND_ADAPTERS.presentation
    adapter.referencedAssets = () => new Set([digest('e'), digest('f')])
    try {
      expect(referencedAssetDigests('presentation', new Y.Doc(), [digest('e'), digest('a')])).toEqual(new Set([digest('e')]))
    } finally {
      delete adapter.referencedAssets
    }
  })
})
