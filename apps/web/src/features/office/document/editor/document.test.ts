// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { Transform } from '@tiptap/pm/transform'
import { SUGGESTION_REVIEW_META } from '@pulpo/client-core/doc-editor'
import { createDocumentExtensions, documentSchema, initializeDocument, readCommentThreads, resolveSections } from '@pulpo/office/document'
import * as Y from 'yjs'
import { reviewItems, stackCards } from '../comments/review-items'
import { commentAnchors, createCommentThread, deleteCommentOrThread, replyToThread, resolveThread } from './commands'
import { DocumentFind, EMPTY_FIND, findMatches, getFindState, replaceAll, setFind, stepFind } from './find'
import { computePageLayout, forcedBreaks, pageIndexAt, PAGE_GAP } from './pagination'
import { textStats, visibleText } from './stats'
import { DocumentSuggesting, documentSuggestions, resolveDocumentSuggestions } from './suggesting'

const schema = documentSchema()
const author = { name: 'Ada', changeId: 'session' }
let editor: Editor
afterEach(() => editor?.destroy())

function mount(text: string, suggesting = false) {
  editor = new Editor({
    extensions: [
      ...createDocumentExtensions(), DocumentFind,
      DocumentSuggesting.configure({ enabled: () => suggesting, author: () => author }),
    ],
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] },
  })
  return editor
}

describe('document search', () => {
  it('matches across marks, respects Unicode boundaries and leaves inline objects intact', () => {
    const body = schema.node('doc', null, schema.node('paragraph', null, [
      schema.text('Caf'), schema.text('é', [schema.mark('bold')]), schema.node('noteRef', { noteId: 'n' }), schema.text('cafés 😀'),
    ]))
    const options = { ...EMPTY_FIND.options, wholeWord: true }
    expect(findMatches(body, 'café', options).matches).toEqual([{ from: 1, to: 5 }])
    const regex = { ...EMPTY_FIND.options, regex: true }
    expect(findMatches(body, '(?=.)', regex).matches).toEqual([])
    expect(findMatches(body, 'é.c', regex).matches).toEqual([])
    expect(findMatches(body, '[', regex).error).toBe(true)
  })

  it('reuses matches when stepping through a search and refreshes them on edit', () => {
    mount('fox fox')
    setFind(editor, 'fox', EMPTY_FIND.options)
    const { matches } = getFindState(editor)
    stepFind(editor, 1)
    expect(getFindState(editor).matches).toBe(matches)
    expect(getFindState(editor).current).toBe(1)
    editor.view.dispatch(editor.state.tr.insertText('dog'))
    expect(getFindState(editor).matches).toHaveLength(1)
  })

  it('expands capture groups and lookarounds in the original paragraph', () => {
    mount('Q1: 32, Q2: 45')
    setFind(editor, '(?<=Q)([12])(?=:)', { ...EMPTY_FIND.options, regex: true })
    expect(getFindState(editor).matches).toHaveLength(2)
    expect(replaceAll(editor, '0$1')).toBe(2)
    expect(editor.state.doc.textContent).toBe('Q01: 32, Q02: 45')
    expect(getFindState(editor).matches).toHaveLength(0)
  })
})

describe('reviewing changes', () => {
  it('groups consecutive typing and restores a replacement on reject', () => {
    mount('Old text', true)
    editor.view.dispatch(editor.state.tr.insertText('N', 1, 4))
    const end = editor.state.doc.textContent.indexOf('N') + 2
    editor.view.dispatch(editor.state.tr.insertText('ew', end))
    const changes = documentSuggestions(editor.state.doc)
    expect(changes).toMatchObject([{ kind: 'replace', author: 'Ada', inserted: 'New', deleted: 'Old' }])
    expect(visibleText(editor.state.doc)).toBe('New text')
    const tr = resolveDocumentSuggestions(editor.state.tr, editor.schema, () => true, 'reject')
    editor.view.dispatch(tr.setMeta(SUGGESTION_REVIEW_META, true))
    expect(editor.state.doc.textContent).toBe('Old text')
    expect(documentSuggestions(editor.state.doc)).toEqual([])
  })

  it('restores previous formatting when a style change is rejected', () => {
    mount('A phrase', true)
    editor.view.dispatch(editor.state.tr.addMark(1, 2, editor.schema.mark('bold')))
    expect(documentSuggestions(editor.state.doc)).toMatchObject([{ kind: 'format', author: 'Ada' }])
    const tr = resolveDocumentSuggestions(editor.state.tr, editor.schema, () => true, 'reject')
    expect(tr.doc.firstChild?.firstChild?.marks).toEqual([])
  })

  it('reviews agent changes independently, including a block-only change', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [schema.text('Start'), schema.text(' here', [schema.mark('suggestionInsert', { id: 'one', changeId: 'agent' })])]),
      schema.node('paragraph', { suggestion: 'delete|agent|two' }, schema.text('Obsolete')),
    ])
    expect(documentSuggestions(doc).map((change) => change.id)).toEqual(['one', 'two'])
    const rejected = resolveDocumentSuggestions(new Transform(doc), schema, (id) => id === 'one', 'reject')
    expect(documentSuggestions(rejected.doc).map((change) => change.id)).toEqual(['two'])
    expect(resolveDocumentSuggestions(rejected, schema, () => true, 'accept').doc.textContent).toBe('Start')
  })

  it('keeps overlapping anchors independent through replies, resolution and deletion', () => {
    mount('hello world')
    const doc = new Y.Doc()
    initializeDocument(doc)
    const comment = { author: 'Ada', authorId: 'ada', text: 'Review this' }
    const first = createCommentThread(editor, doc, { from: 1, to: 6 }, comment)!
    const second = createCommentThread(editor, doc, { from: 4, to: 9 }, comment)!
    replyToThread(doc, first, { ...comment, text: 'Done' })
    resolveThread(doc, first, true, 'Ada')
    expect(reviewItems(editor.state.doc, readCommentThreads(doc), null)).toMatchObject([{ from: 4, to: 9 }])
    resolveThread(doc, first, false, 'Ada')
    expect(readCommentThreads(doc).find((thread) => thread.id === first)?.replies[0]?.text).toBe('Done')
    deleteCommentOrThread(editor, doc, first, true)
    expect(commentAnchors(editor.state.doc)).toEqual(new Map([[second, { from: 4, to: 9 }]]))
    expect(readCommentThreads(doc)).toHaveLength(1)
    doc.destroy()
  })

  it('keeps neighboring cards separated without moving the active card off its anchor', () => {
    const tops = stackCards([100, 110, 130].map((top, i) => ({ key: String(i), top, height: 40 })), '1')
    expect([...tops.values()]).toEqual([62, 110, 158])
  })
})

describe('page geometry and counts', () => {
  it('uses section margins, inherited headers, note space and restarted page numbers', () => {
    const sections = resolveSections({ default: { headerDefault: 'header' }, appendix: { pageNumberStart: 7, marginLeft: 36 } }, [
      { type: 'sectionBreak', attrs: { sectionId: 'appendix' } },
    ])
    const layout = computePageLayout({
      pageless: false, sections, pageSections: ['default', 'appendix'], evenAndOddHeaders: false,
      slotHeights: new Map([['header', 80]]), footnoteHeights: new Map([[0, 40]]),
    })
    expect(layout.pages[0]).toMatchObject({ width: 816, height: 1056, bodyTop: 128, bodyBottom: 920 })
    expect(layout.pages[1]).toMatchObject({ number: 7, top: 1056 + PAGE_GAP, marginLeft: 48, headerId: 'header' })
    expect(pageIndexAt(layout, layout.pages[1]!.bodyBottom)).toBe(2)
  })

  it('handles explicit, continuous, odd and trailing page breaks', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph'), schema.node('sectionBreak', { sectionId: 'a' }), schema.node('paragraph'),
      schema.node('sectionBreak', { sectionId: 'b' }), schema.node('paragraph'), schema.node('pageBreak'),
    ])
    expect(forcedBreaks(doc, { a: { start: 'continuous' }, b: { start: 'oddPage' } })).toMatchObject([
      { kind: 'section', sectionId: 'b', parity: 'odd', pos: 6 }, { kind: 'page', pos: doc.content.size },
    ])
  })

  it('counts graphemes and excludes suggested deletions from the visible text', () => {
    const doc = schema.node('doc', null, schema.node('paragraph', null, [
      schema.text('Old ', [schema.mark('suggestionDelete', { id: 'one', changeId: 'agent' })]), schema.text('Cafe\u0301 👩‍💻'),
    ]))
    expect(textStats(visibleText(doc))).toEqual({ words: 1, characters: 6, charactersWithoutSpaces: 5 })
  })
})
