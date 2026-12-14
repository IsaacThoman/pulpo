import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { DOCUMENT_ROOTS, foreignRootNames } from '../kinds/index.js'
import {
  BLOCK_ID_TYPES,
  DOCUMENT_MARKS,
  DOCUMENT_NODES,
  DOCUMENT_SCHEMA_VERSION,
  SUGGESTION_BLOCK_TYPES,
  documentSchema,
  headingLevelOfStyle,
} from './schema.js'
import { ASSET, doc, node, p, richDocument, text, ydocWith } from './test.helpers.js'
import { applyDocumentNode, createHeaderFooter, createNote, documentFragments, fragmentToNode, headerFooterFragment, noteFragment, ydocToDocumentJSON, ydocToDocumentNode } from './ydoc.js'

describe('documentSchema', () => {
  const schema = documentSchema()

  it('has every node and mark it names', () => {
    for (const name of Object.values(DOCUMENT_NODES)) expect(schema.nodes[name], name).toBeDefined()
    for (const name of Object.values(DOCUMENT_MARKS)) expect(schema.marks[name], name).toBeDefined()
    expect(Object.keys(schema.nodes).sort()).toEqual(Object.values(DOCUMENT_NODES).sort())
    expect(Object.keys(schema.marks).sort()).toEqual(Object.values(DOCUMENT_MARKS).sort())
    expect(DOCUMENT_SCHEMA_VERSION).toBe(101)
  })

  it('is Word-shaped: one paragraph type, no nested lists, headings or quotes', () => {
    for (const name of ['heading', 'blockquote', 'bulletList', 'orderedList', 'listItem', 'taskList', 'taskItem']) expect(schema.nodes[name]).toBeUndefined()
    expect(schema.marks.code).toBeUndefined()
    // A new document's default block is a paragraph.
    expect(schema.topNodeType.createAndFill()!.firstChild!.type.name).toBe('paragraph')
  })

  it('keeps page and section breaks and the table of contents out of table cells', () => {
    const inCell = (content: Record<string, unknown>) => () => node(doc({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [content as never] }] }] }))
    expect(inCell({ type: 'pageBreak' })).toThrow()
    expect(inCell({ type: 'sectionBreak' })).toThrow()
    expect(inCell({ type: 'tableOfContents' })).toThrow()
    expect(inCell({ type: 'blockMath', attrs: { latex: 'x' } })).not.toThrow()
  })

  it('lets comment ranges overlap and keeps suggestion marks exclusive', () => {
    const comment = schema.marks.comment!
    const a = comment.create({ threadId: 'a' })
    const b = comment.create({ threadId: 'b' })
    expect(b.addToSet(a.addToSet([]))).toHaveLength(2)
    const insert = schema.marks.suggestionInsert!.create({ id: '1', changeId: 'c' })
    const remove = schema.marks.suggestionDelete!.create({ id: '1', changeId: 'c' })
    expect(remove.addToSet(insert.addToSet([])).map((mark) => mark.type.name)).toEqual(['suggestionDelete'])
    const sup = schema.marks.superscript!.create()
    const sub = schema.marks.subscript!.create()
    expect(sub.addToSet(sup.addToSet([])).map((mark) => mark.type.name)).toEqual(['subscript'])
  })

  it('carries block ids and block suggestions on the right types', () => {
    for (const type of BLOCK_ID_TYPES) expect(schema.nodes[type]!.spec.attrs, type).toHaveProperty('blockId')
    for (const type of SUGGESTION_BLOCK_TYPES) expect(schema.nodes[type]!.spec.attrs, type).toHaveProperty('suggestion')
  })

  it('uses the Markdown schema’s suggestion names and attributes', () => {
    expect(Object.keys(schema.marks.suggestionInsert!.spec.attrs!)).toEqual(expect.arrayContaining(['id', 'changeId', 'author', 'date']))
    expect(schema.marks.suggestionInsert!.spec.inclusive).toBe(false)
  })

  it('maps built-in heading styles to levels', () => {
    expect(headingLevelOfStyle('Heading1')).toBe(1)
    expect(headingLevelOfStyle('Heading6')).toBe(6)
    expect(headingLevelOfStyle('Title')).toBeNull()
    expect(headingLevelOfStyle(null)).toBeNull()
  })
})

describe('Yjs round trip', () => {
  it('survives ProseMirror → Y.XmlFragment → ProseMirror unchanged', () => {
    const original = node(richDocument())
    const ydoc = ydocWith(richDocument())
    const read = ydocToDocumentNode(ydoc)
    expect(read.toJSON()).toEqual(original.toJSON())
    expect(read.eq(original)).toBe(true)
  })

  it('writes nothing when the same document is applied again', () => {
    const ydoc = ydocWith(richDocument())
    let updates = 0
    ydoc.on('update', () => updates++)
    applyDocumentNode(ydoc, node(richDocument()))
    expect(updates).toBe(0)
  })

  it('writes a small diff for a small change', () => {
    const ydoc = ydocWith(richDocument())
    const before = Y.encodeStateAsUpdate(ydoc).length
    const changed = richDocument()
    changed.content![0] = p('Quarterly report (draft)', { styleId: 'Title', blockId: 'b-title' })
    const vector = Y.encodeStateVector(ydoc)
    applyDocumentNode(ydoc, node(changed))
    const diff = Y.encodeStateAsUpdate(ydoc, vector).length
    expect(diff).toBeLessThan(before / 10)
    expect(ydocToDocumentNode(ydoc).firstChild!.textContent).toBe('Quarterly report (draft)')
  })

  it('keeps overlapping comment threads apart', () => {
    const json = doc(p([
      text('one ', [{ type: 'comment', attrs: { threadId: 'c1' } }]),
      text('both', [{ type: 'comment', attrs: { threadId: 'c1' } }, { type: 'comment', attrs: { threadId: 'c2' } }]),
      text(' two', [{ type: 'comment', attrs: { threadId: 'c2' } }]),
    ]))
    const read = ydocToDocumentNode(ydocWith(json))
    expect(read.eq(node(json))).toBe(true)
    const threads = (index: number) => read.firstChild!.child(index).marks.map((mark) => mark.attrs.threadId as string).sort()
    expect([threads(0), threads(1), threads(2)]).toEqual([['c1'], ['c1', 'c2'], ['c2']])
  })

  it('stores only non-null attributes', () => {
    const ydoc = ydocWith(doc(p('x', { styleId: 'Heading2' })))
    const element = ydoc.getXmlFragment(DOCUMENT_ROOTS.body).get(0) as Y.XmlElement
    expect(element.getAttributes()).toEqual({ styleId: 'Heading2' })
  })

  it('refuses to write invalid content', () => {
    const ydoc = new Y.Doc()
    const invalid = documentSchema().nodes.doc!.create(null, [documentSchema().nodes.table!.create(null, [])])
    expect(() => applyDocumentNode(ydoc, invalid)).toThrow(/invalid document/)
    expect(ydoc.getXmlFragment(DOCUMENT_ROOTS.body).length).toBe(0)
  })

  it('reads an empty body as one empty paragraph', () => {
    const read = fragmentToNode(new Y.Doc().getXmlFragment(DOCUMENT_ROOTS.body))
    expect(read.toJSON()).toEqual({ type: 'doc', content: [{ type: 'paragraph', attrs: expect.any(Object) }] })
  })

  it('keeps notes and headers in nested fragments of the document’s own roots', () => {
    const ydoc = new Y.Doc()
    const vector = Y.encodeStateVector(ydoc)
    ydoc.transact(() => {
      applyDocumentNode(ydoc, node(doc(p([text('See'), { type: 'noteRef', attrs: { noteId: 'n1', kind: 'footnote' } }]))))
      createNote(ydoc, 'n1', node(doc(p('A note', { styleId: 'FootnoteText' }))))
      createHeaderFooter(ydoc, 'h1', 'header')
    })
    expect(fragmentToNode(noteFragment(ydoc, 'n1')!).textContent).toBe('A note')
    expect(fragmentToNode(headerFooterFragment(ydoc, 'h1')!).firstChild!.attrs.styleId).toBe('Header')
    expect(() => createNote(ydoc, 'n1')).toThrow(/already exists/)
    expect(documentFragments(ydoc).map((fragment) => `${fragment.story}:${fragment.id}`)).toEqual(['body:body', 'header:h1', 'note:n1'])
    expect(foreignRootNames('document', Y.encodeStateAsUpdate(ydoc, vector))).toEqual([])
    expect(ydocToDocumentJSON(ydoc).content![0]!.content![1]).toEqual({ type: 'noteRef', attrs: { noteId: 'n1', kind: 'footnote' } })
  })

  it('keeps image assets as digests', () => {
    const ydoc = ydocWith(doc(p([{ type: 'image', attrs: { asset: ASSET, width: 10, height: 10 } }])))
    expect(JSON.stringify(ydocToDocumentJSON(ydoc))).toContain(ASSET)
  })
})
