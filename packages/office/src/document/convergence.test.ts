/**
 * Concurrent edits through Yjs, the way editors write them: each replica edits its own
 * ProseMirror document and writes the result into Y as a minimal diff (what y-prosemirror's
 * binding does), then replicas exchange updates.
 */
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, TextSelection, type Transaction } from '@tiptap/pm/state'
import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { DOC_ROOT_TYPES } from '../kinds/index.js'
import { addComment, readCommentThreads, setThreadResolved } from './comments.js'
import { createInitialDocumentState } from './initial.js'
import { ListNumbering, readLists, writeList, defaultListDefinition } from './lists.js'
import { NoteNumbering } from './notes.js'
import { documentSchema } from './schema.js'
import { DEFAULT_SECTION_ID, readSections, updateSection } from './sections.js'
import { readStyleSheet, resolveParagraphStyle, styleListLookup, updateStyle } from './styles.js'
import { doc, node, p, text } from './test.helpers.js'
import { applyDocumentNode, createNote, ydocToDocumentJSON, ydocToDocumentNode, type DocumentJSON } from './ydoc.js'

const schema = documentSchema()

class Replica {
  readonly ydoc = new Y.Doc()

  constructor(state: Uint8Array) {
    Y.applyUpdate(this.ydoc, state)
  }

  get node(): ProseMirrorNode {
    return ydocToDocumentNode(this.ydoc)
  }

  /** One editor transaction, written to Y like the collaboration binding. */
  edit(change: (tr: Transaction, doc: ProseMirrorNode) => void): void {
    const state = EditorState.create({ schema, doc: this.node })
    const tr = state.tr
    change(tr, tr.doc)
    applyDocumentNode(this.ydoc, tr.doc)
  }
}

function replicas(json: DocumentJSON): [Replica, Replica] {
  const seed = new Y.Doc()
  Y.applyUpdate(seed, createInitialDocumentState())
  applyDocumentNode(seed, node(json))
  const state = Y.encodeStateAsUpdate(seed)
  return [new Replica(state), new Replica(state)]
}

function sync(a: Replica, b: Replica): void {
  const toB = Y.encodeStateAsUpdate(a.ydoc, Y.encodeStateVector(b.ydoc))
  const toA = Y.encodeStateAsUpdate(b.ydoc, Y.encodeStateVector(a.ydoc))
  Y.applyUpdate(b.ydoc, toB)
  Y.applyUpdate(a.ydoc, toA)
  expect(a.node.toJSON()).toEqual(b.node.toJSON())
  expect(rootsJSON(a.ydoc)).toEqual(rootsJSON(b.ydoc))
}

/** Every document root as JSON (a Y.Doc's own `toJSON` lists only the roots it has opened). */
const rootsJSON = (ydoc: Y.Doc) => Object.fromEntries(Object.entries(DOC_ROOT_TYPES.document).map(([name, type]) =>
  [name, (type === 'map' ? ydoc.getMap(name) : ydoc.getXmlFragment(name)).toJSON()]))

/** Position just inside the start of top-level block `index`, plus `offset` characters. */
function posIn(docNode: ProseMirrorNode, index: number, offset = 0): number {
  let pos = 0
  for (let child = 0; child < index; child++) pos += docNode.child(child).nodeSize
  return pos + 1 + offset
}

const blockText = (replica: Replica, index: number) => replica.node.child(index).textContent

describe('concurrent edits converge without losing work', () => {
  it('keeps both people’s typing in one paragraph', () => {
    const [a, b] = replicas(doc(p('Hello world')))
    a.edit((tr, d) => tr.insertText(' big', posIn(d, 0, 5)))
    b.edit((tr, d) => tr.insertText('!', posIn(d, 0, 11)))
    sync(a, b)
    expect(blockText(a, 0)).toBe('Hello big world!')
  })

  it('keeps typing in a list item that is indented at the same time (flat lists)', () => {
    const [a, b] = replicas(doc(p('one', { listId: 'L', listLevel: 0 }), p('two', { listId: 'L', listLevel: 0 }), p('three', { listId: 'L', listLevel: 0 })))
    a.edit((tr, d) => tr.setNodeMarkup(posIn(d, 1) - 1, undefined, { ...d.child(1).attrs, listLevel: 1 }))
    b.edit((tr, d) => tr.insertText(' (edited)', posIn(d, 1, 3)))
    sync(a, b)
    expect(a.node.child(1).attrs.listLevel).toBe(1)
    expect(blockText(a, 1)).toBe('two (edited)')
    expect(a.node.textContent).toBe('onetwo (edited)three')
  })

  it('keeps typing in a paragraph whose style changes at the same time', () => {
    const [a, b] = replicas(doc(p('Intro')))
    a.edit((tr, d) => tr.setNodeMarkup(0, undefined, { ...d.child(0).attrs, styleId: 'Heading1' }))
    b.edit((tr, d) => tr.insertText('duction', posIn(d, 0, 5)))
    sync(a, b)
    expect(a.node.child(0).attrs.styleId).toBe('Heading1')
    expect(blockText(a, 0)).toBe('Introduction')
  })

  it('keeps typing in a paragraph that becomes a list item at the same time', () => {
    const [a, b] = replicas(doc(p('Milk')))
    a.edit((tr, d) => tr.setNodeMarkup(0, undefined, { ...d.child(0).attrs, listId: 'L', listLevel: 0 }))
    b.edit((tr, d) => tr.insertText(' and eggs', posIn(d, 0, 4)))
    sync(a, b)
    expect(a.node.child(0).attrs).toMatchObject({ listId: 'L', listLevel: 0 })
    expect(blockText(a, 0)).toBe('Milk and eggs')
  })

  it('merges different paragraph properties changed at the same time', () => {
    const [a, b] = replicas(doc(p('Text')))
    a.edit((tr, d) => tr.setNodeMarkup(0, undefined, { ...d.child(0).attrs, spaceAfter: 12 }))
    b.edit((tr, d) => tr.setNodeMarkup(0, undefined, { ...d.child(0).attrs, textAlign: 'center', indentLeft: 36 }))
    sync(a, b)
    expect(a.node.child(0).attrs).toMatchObject({ spaceAfter: 12, textAlign: 'center', indentLeft: 36 })
  })

  it('keeps formatting and typing in the same range', () => {
    const [a, b] = replicas(doc(p('make this bold')))
    a.edit((tr, d) => tr.addMark(posIn(d, 0, 10), posIn(d, 0, 14), schema.marks.bold!.create()))
    b.edit((tr, d) => tr.insertText('really ', posIn(d, 0, 10)))
    sync(a, b)
    expect(blockText(a, 0)).toBe('make this really bold')
    const bold: string[] = []
    a.node.child(0).forEach((child) => {
      if (child.marks.some((mark) => mark.type.name === 'bold')) bold.push(child.text!)
    })
    expect(bold.join('')).toContain('bold')
  })

  it('keeps comments added at the same time on overlapping text', () => {
    const [a, b] = replicas(doc(p('one two three')))
    a.edit((tr, d) => tr.addMark(posIn(d, 0, 0), posIn(d, 0, 7), schema.marks.comment!.create({ threadId: 'ca' })))
    b.edit((tr, d) => tr.addMark(posIn(d, 0, 4), posIn(d, 0, 13), schema.marks.comment!.create({ threadId: 'cb' })))
    addComment(a.ydoc, { id: 'ca', author: 'A', text: 'first', createdAt: '2026-12-14T10:00:00Z', quote: 'one two' })
    addComment(b.ydoc, { id: 'cb', author: 'B', text: 'second', createdAt: '2026-12-14T10:00:01Z', quote: 'two three' })
    sync(a, b)
    const threadsOf = (offset: number) => {
      let found: string[] = []
      a.node.child(0).forEach((child, start) => {
        if (start <= offset && offset < start + child.nodeSize) found = child.marks.map((mark) => mark.attrs.threadId as string).sort()
      })
      return found
    }
    expect(threadsOf(1)).toEqual(['ca'])
    expect(threadsOf(5)).toEqual(['ca', 'cb'])
    expect(threadsOf(10)).toEqual(['cb'])
    expect(readCommentThreads(a.ydoc).map((thread) => thread.id)).toEqual(['ca', 'cb'])
  })

  it('keeps replies written at the same time, and a reply written while the thread is resolved', () => {
    const [a, b] = replicas(doc(p('x')))
    addComment(a.ydoc, { id: 't', author: 'A', text: 'Thoughts?', createdAt: '2026-12-14T10:00:00Z' })
    sync(a, b)
    addComment(a.ydoc, { id: 'r1', parentId: 't', author: 'A', text: 'Me first', createdAt: '2026-12-14T10:01:00Z' })
    addComment(b.ydoc, { id: 'r2', parentId: 't', author: 'B', text: 'Me too', createdAt: '2026-12-14T10:01:01Z' })
    setThreadResolved(a.ydoc, 't', true, 'A', '2026-12-14T10:02:00Z')
    sync(a, b)
    const [thread] = readCommentThreads(b.ydoc)
    expect(thread!.replies.map((reply) => reply.text)).toEqual(['Me first', 'Me too'])
    expect(thread!.resolved).toBe(true)
  })

  it('merges changes to different properties of one style', () => {
    const [a, b] = replicas(doc(p('x', { styleId: 'Heading1' })))
    updateStyle(a.ydoc, 'Heading1', { run: { color: '#1155cc' } })
    updateStyle(b.ydoc, 'Heading1', { run: { fontSize: 24 }, paragraph: { spaceBefore: 30 } })
    sync(a, b)
    const heading = resolveParagraphStyle(readStyleSheet(a.ydoc), 'Heading1')
    expect(heading.run).toMatchObject({ color: '#1155cc', fontSize: 24 })
    expect(heading.paragraph.spaceBefore).toBe(30)
  })

  it('merges changes to different page setup properties', () => {
    const [a, b] = replicas(doc(p('x')))
    updateSection(a.ydoc, DEFAULT_SECTION_ID, { marginLeft: 54, marginRight: 54 })
    updateSection(b.ydoc, DEFAULT_SECTION_ID, { pageWidth: 792, pageHeight: 612, orientation: 'landscape' })
    sync(a, b)
    const [section] = readSections(a.ydoc, ydocToDocumentJSON(a.ydoc).content!)
    expect(section).toMatchObject({ marginLeft: 54, marginRight: 54, pageWidth: 792, orientation: 'landscape' })
  })

  it('numbers footnotes inserted at the same time in document order', () => {
    const [a, b] = replicas(doc(p('First.'), p('Second.')))
    a.ydoc.transact(() => {
      a.edit((tr, d) => tr.insert(posIn(d, 1, 7), schema.nodes.noteRef!.create({ noteId: 'na', kind: 'footnote' })))
      createNote(a.ydoc, 'na')
    })
    b.ydoc.transact(() => {
      b.edit((tr, d) => tr.insert(posIn(d, 0, 6), schema.nodes.noteRef!.create({ noteId: 'nb', kind: 'footnote' })))
      createNote(b.ydoc, 'nb')
    })
    sync(a, b)
    const numbering = new NoteNumbering()
    const labels: string[] = []
    a.node.descendants((child) => {
      if (child.type.name === 'noteRef') labels.push(`${child.attrs.noteId as string}=${numbering.next(child.attrs)!.label}`)
    })
    expect(labels).toEqual(['nb=1', 'na=2'])
  })

  it('renumbers a list correctly after concurrent insertion and indentation', () => {
    const [a, b] = replicas(doc(p('one', { listId: 'L', listLevel: 0 }), p('two', { listId: 'L', listLevel: 0 }), p('three', { listId: 'L', listLevel: 0 })))
    writeList(a.ydoc, 'L', defaultListDefinition('numbered'))
    a.edit((tr, d) => {
      tr.insert(posIn(d, 1) - 1, schema.nodes.paragraph!.create({ listId: 'L', listLevel: 0 }, schema.text('one and a half')))
    })
    b.edit((tr, d) => tr.setNodeMarkup(posIn(d, 2) - 1, undefined, { ...d.child(2).attrs, listLevel: 1 }))
    sync(a, b)
    const numbering = new ListNumbering(readLists(a.ydoc), styleListLookup(readStyleSheet(a.ydoc)))
    const labels: string[] = []
    a.node.forEach((child) => labels.push(`${numbering.next(child.attrs)?.label} ${child.textContent}`))
    expect(labels).toEqual(['1. one', '2. one and a half', '3. two', 'a. three'])
  })

  it('keeps a checklist item’s typing and its ticking', () => {
    const [a, b] = replicas(doc(p('Buy milk', { listId: 'C', listLevel: 0 })))
    a.edit((tr, d) => tr.setNodeMarkup(0, undefined, { ...d.child(0).attrs, checked: true }))
    b.edit((tr, d) => tr.insertText(' today', posIn(d, 0, 8)))
    sync(a, b)
    expect(a.node.child(0).attrs.checked).toBe(true)
    expect(blockText(a, 0)).toBe('Buy milk today')
  })

  it('converges when one person deletes a paragraph another is typing in', () => {
    const [a, b] = replicas(doc(p('keep'), p('doomed'), p('also keep')))
    a.edit((tr, d) => tr.delete(posIn(d, 1) - 1, posIn(d, 2) - 1))
    b.edit((tr, d) => tr.insertText('!', posIn(d, 1, 6)))
    sync(a, b)
    expect(a.node.child(0).textContent).toBe('keep')
    expect(a.node.lastChild!.textContent).toBe('also keep')
  })

  it('does not lose text typed in the half of a paragraph someone splits off', () => {
    // y-prosemirror moves the second half by deleting and re-inserting it, so the concurrent
    // character lands at the split point instead of the end: kept, but not where it was typed.
    // Flat lists exist because the same effect would lose a whole item's typing when indenting.
    const [a, b] = replicas(doc(p('first second')))
    a.edit((tr, d) => {
      tr.setSelection(TextSelection.create(d, posIn(d, 0, 6)))
      tr.split(posIn(d, 0, 6))
    })
    b.edit((tr, d) => tr.insertText('!', posIn(d, 0, 12)))
    sync(a, b)
    expect(a.node.childCount).toBe(2)
    expect(a.node.textContent.replace('!', '')).toBe('first second')
    expect(a.node.textContent).toContain('!')
  })

  it('keeps a typed paragraph when the initial content is written by two editors (server initialises)', () => {
    // The server writes the initial state once, so two editors opening a new document never
    // race to create the first paragraph or the styles.
    const state = createInitialDocumentState()
    const a = new Replica(state)
    const b = new Replica(state)
    a.edit((tr, d) => tr.insertText('From A', posIn(d, 0)))
    b.edit((tr, d) => tr.insertText('From B', posIn(d, 0)))
    sync(a, b)
    expect(a.node.childCount).toBe(1)
    expect(['From AFrom B', 'From BFrom A']).toContain(blockText(a, 0))
    expect(Object.keys(readStyleSheet(a.ydoc).styles)).toContain('Heading1')
    void text
  })
})
