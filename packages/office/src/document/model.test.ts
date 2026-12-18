import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import { addComment, deleteComment, editComment, readCommentThreads, readComments, setThreadResolved } from './comments.js'
import { cssLengthToPoints, fontFamilyCss, normalizeColor, normalizeFontFamily } from './css.js'
import { mergeProps, normalizeBorders, normalizeParagraphProps, normalizeRunProps, normalizeTabs } from './format.js'
import { DEFAULT_DOCUMENT_SETTINGS, readDocumentSettings, updateDocumentSettings } from './meta.js'
import { NoteNumbering } from './notes.js'
import {
  DEFAULT_SECTION_ID,
  DEFAULT_SECTION_SETUP,
  PAGE_SIZES,
  createSection,
  headerFooterFor,
  normalizeSectionPatch,
  pageSetupFor,
  pageSizeName,
  readSectionRecords,
  readSections,
  resolveSections,
  textWidth,
  updateSection,
} from './sections.js'

describe('css values', () => {
  it.each([
    ['12pt', 12], ['16px', 12], ['1in', 72], ['2.54cm', 72], ['25.4mm', 72], ['1pc', 12], ['0', 0], ['-0.5in', -36], ['.5pt', 0.5],
    ['12', null], ['auto', null], ['50%', null], ['1em', null], ['', null], [null, null], ['12pt; x', null],
  ] as const)('length %s is %s pt', (value, expected) => {
    expect(cssLengthToPoints(value)).toBe(expected)
  })

  it.each([
    ['#ABC', '#aabbcc'], ['#a1b2c3', '#a1b2c3'], ['a1b2c3', '#a1b2c3'], ['#11223344', '#112233'], ['#11223300', null], ['#1234', '#112233'],
    ['rgb(255, 0, 128)', '#ff0080'], ['rgba(0,0,0,0)', null], ['rgb(0 128 255 / 50%)', '#0080ff'], ['rgb(100%, 0%, 0%)', '#ff0000'],
    ['Red', '#ff0000'], ['darkBlue', '#00008b'], ['transparent', null], ['auto', null], ['url(x)', null], ['red; x', null], [3, null],
  ] as const)('colour %s is %s', (value, expected) => {
    expect(normalizeColor(value)).toBe(expected)
  })

  it('reads one font name and renders it with fallbacks', () => {
    expect(normalizeFontFamily('"Times New Roman", serif')).toBe('Times New Roman')
    expect(normalizeFontFamily("'Open Sans'")).toBe('Open Sans')
    expect(normalizeFontFamily('Evil"; x: url(y)')).toBe('Evil')
    expect(normalizeFontFamily('  ')).toBeNull()
    expect(normalizeFontFamily('x'.repeat(101))).toBeNull()
    expect(fontFamilyCss('Arial')).toBe('"Arial", "Liberation Sans", "Arimo", "Helvetica", sans-serif')
    expect(fontFamilyCss('serif')).toBe('serif')
    expect(fontFamilyCss('Lobster')).toBe('"Lobster"')
  })
})

describe('formatting values', () => {
  it('keeps valid paragraph and run properties and drops the rest', () => {
    expect(normalizeParagraphProps({ textAlign: 'justify', indentLeft: '18', spaceAfter: -2, lineSpacing: 0, outlineLevel: 9, listLevel: 3, keepLines: 'true', extra: 1 }))
      .toEqual({ textAlign: 'justify', indentLeft: 18, listLevel: 3, keepLines: true })
    expect(normalizeRunProps({ fontSize: 0.5, color: 'blue', underline: false, caps: 'small', verticalAlign: 'middle', bold: 1 }))
      .toEqual({ color: '#0000ff', underline: false, caps: 'small' })
  })

  it('validates borders and tab stops', () => {
    expect(normalizeBorders({ top: { style: 'double', width: 1.5, color: 'red', space: 4 }, left: { style: 'nope', width: 1 }, middle: { style: 'single', width: 1 } }))
      .toEqual({ top: { style: 'double', width: 1.5, color: '#ff0000', space: 4 } })
    expect(normalizeBorders({})).toBeNull()
    expect(normalizeTabs([{ position: 300, align: 'right', leader: 'dot' }, { position: 36, align: 'left', leader: 'none' }, { position: 'x', align: 'left' }]))
      .toEqual([{ position: 36, align: 'left' }, { position: 300, align: 'right', leader: 'dot' }])
  })

  it('merges only set properties', () => {
    expect(mergeProps<Record<string, unknown>>({ bold: true, color: '#000000' }, { bold: null, color: '#ffffff', italic: undefined })).toEqual({ bold: true, color: '#ffffff' })
  })
})

describe('sections', () => {
  const breakBlock = (sectionId?: string) => ({ type: 'sectionBreak', attrs: sectionId ? { sectionId } : {} })
  const para = { type: 'paragraph' }

  it('defaults to US Letter with 1-inch margins', () => {
    expect(resolveSections({}, [para])).toEqual([{ ...DEFAULT_SECTION_SETUP, id: DEFAULT_SECTION_ID, startIndex: 0, endIndex: 1 }])
    expect(textWidth(DEFAULT_SECTION_SETUP)).toBe(468)
  })

  it('splits the body at section breaks and inherits headers and footers like Word', () => {
    const records = {
      [DEFAULT_SECTION_ID]: { headerDefault: 'h1', footerDefault: 'f1', titlePage: true, headerFirst: 'hf' },
      s2: { ...pageSetupFor('a4', 'landscape'), footerDefault: 'f2' },
      s3: { columns: 2 },
    }
    const sections = resolveSections(records, [para, breakBlock('s2'), para, para, breakBlock('s3'), para])
    expect(sections.map(({ id, startIndex, endIndex }) => [id, startIndex, endIndex])).toEqual([[DEFAULT_SECTION_ID, 0, 1], ['s2', 1, 4], ['s3', 4, 6]])
    expect(sections[1]).toMatchObject({ pageWidth: 841.89, pageHeight: 595.28, orientation: 'landscape', headerDefault: 'h1', headerFirst: 'hf', footerDefault: 'f2', titlePage: false })
    expect(sections[2]).toMatchObject({ pageWidth: 612, columns: 2, headerDefault: 'h1', footerDefault: 'f2' })
    expect(resolveSections({}, [para, breakBlock()])[1]!.id).toBe(`${DEFAULT_SECTION_ID}#1`)
  })

  it('picks the header or footer for a page', () => {
    const section = { ...DEFAULT_SECTION_SETUP, titlePage: true, headerFirst: 'first', headerDefault: 'odd', headerEven: 'even' }
    expect(headerFooterFor(section, 'header', 1, 1, true)).toBe('first')
    expect(headerFooterFor(section, 'header', 2, 2, true)).toBe('even')
    expect(headerFooterFor(section, 'header', 3, 3, true)).toBe('odd')
    expect(headerFooterFor(section, 'header', 2, 2, false)).toBe('odd')
    expect(headerFooterFor(section, 'footer', 2, 2, false)).toBeNull()
  })

  it('names page sizes in either orientation', () => {
    expect(pageSizeName(612, 792)).toBe('letter')
    expect(pageSizeName(842, 595)).toBe('a4')
    expect(pageSizeName(500, 500)).toBeNull()
    expect(pageSetupFor('letter')).toEqual({ pageWidth: PAGE_SIZES.letter.width, pageHeight: PAGE_SIZES.letter.height, orientation: 'portrait' })
  })

  it('stores one key per property and validates values', () => {
    const ydoc = new Y.Doc()
    updateSection(ydoc, DEFAULT_SECTION_ID, { marginLeft: 54, pageWidth: 10, columns: 3, start: 'oddPage', columnWidths: [100, 200], headerDefault: 'h' })
    expect(readSectionRecords(ydoc)[DEFAULT_SECTION_ID]).toEqual({ marginLeft: 54, columns: 3, start: 'oddPage', columnWidths: [100, 200], headerDefault: 'h' })
    updateSection(ydoc, DEFAULT_SECTION_ID, { marginLeft: null, headerDefault: null })
    expect(readSectionRecords(ydoc)[DEFAULT_SECTION_ID]).toEqual({ columns: 3, start: 'oddPage', columnWidths: [100, 200] })
    createSection(ydoc, 'next', readSectionRecords(ydoc)[DEFAULT_SECTION_ID], { start: 'continuous' })
    expect(readSections(ydoc, [para, breakBlock('next')])[1]).toMatchObject({ id: 'next', columns: 3, start: 'continuous' })
    expect(normalizeSectionPatch({ bogus: 1, verticalAlign: 'center', pageNumberStart: -1 })).toEqual({ verticalAlign: 'center' })
    expect(ydoc.getMap(DOCUMENT_ROOTS.sections).get(DEFAULT_SECTION_ID)).toBeInstanceOf(Y.Map)
  })
})

describe('comments', () => {
  it('keeps threads, replies, edits, and resolution', () => {
    const ydoc = new Y.Doc()
    addComment(ydoc, { id: 't2', author: 'Bea', text: 'Later thread', createdAt: '2026-12-14T11:00:00Z' })
    addComment(ydoc, { id: 't1', author: 'Ana', authorId: 'u1', initials: 'A', text: 'Is this right?', createdAt: '2026-12-14T10:00:00Z', quote: 'the text' })
    addComment(ydoc, { id: 'r2', parentId: 't1', author: 'Bea', text: 'Second', createdAt: '2026-12-14T10:05:00Z' })
    addComment(ydoc, { id: 'r1', parentId: 't1', author: 'Ana', text: 'First', createdAt: '2026-12-14T10:01:00Z' })
    addComment(ydoc, { id: 'r3', parentId: 'r1', author: 'Cid', text: 'Reply to a reply', createdAt: '2026-12-14T10:06:00Z' })
    addComment(ydoc, { id: 'orphan', parentId: 'gone', author: 'X', text: 'lost', createdAt: '2026-12-14T10:07:00Z' })
    expect(() => addComment(ydoc, { id: 't1', author: 'A', text: 'dupe', createdAt: '2026-12-14T10:00:00Z' })).toThrow()
    editComment(ydoc, 'r1', 'First (edited)', '2026-12-14T10:02:00Z')
    setThreadResolved(ydoc, 't1', true, 'Bea', '2026-12-14T12:00:00Z')

    const threads = readCommentThreads(ydoc)
    expect(threads.map((thread) => thread.id)).toEqual(['t1', 't2'])
    expect(threads[0]).toMatchObject({ author: 'Ana', authorId: 'u1', initials: 'A', quote: 'the text', resolved: true, resolvedBy: 'Bea', resolvedAt: '2026-12-14T12:00:00Z' })
    expect(threads[0]!.replies.map((reply) => [reply.id, reply.text, reply.editedAt])).toEqual([
      ['r1', 'First (edited)', '2026-12-14T10:02:00Z'], ['r2', 'Second', null], ['r3', 'Reply to a reply', null],
    ])
    setThreadResolved(ydoc, 't1', false)
    expect(readCommentThreads(ydoc)[0]).toMatchObject({ resolved: false, resolvedBy: null, resolvedAt: null })

    deleteComment(ydoc, 't1')
    expect([...readComments(ydoc).keys()].sort()).toEqual(['orphan', 't2'])
    expect(editComment(ydoc, 't1', 'x', 'y')).toBe(false)
    expect(setThreadResolved(ydoc, 't1', true)).toBe(false)
  })

  it('ignores malformed entries', () => {
    const ydoc = new Y.Doc()
    ydoc.getMap(DOCUMENT_ROOTS.comments).set('plain', { text: 'x', createdAt: 'y' })
    const map = new Y.Map<unknown>()
    ydoc.getMap(DOCUMENT_ROOTS.comments).set('missing', map)
    map.set('text', 'no date')
    expect(readCommentThreads(ydoc)).toEqual([])
  })
})

describe('settings and notes', () => {
  it('reads defaults and stores valid settings', () => {
    const ydoc = new Y.Doc()
    expect(readDocumentSettings(ydoc)).toEqual(DEFAULT_DOCUMENT_SETTINGS)
    updateDocumentSettings(ydoc, { pageless: true, defaultTabStop: -1, footnoteFormat: 'lowerLetter', endnoteFormat: 'bullet', language: 'es-ES', title: 'Plan' })
    expect(readDocumentSettings(ydoc)).toMatchObject({ pageless: true, defaultTabStop: 36, footnoteFormat: 'lowerLetter', endnoteFormat: 'lowerRoman', language: 'es-ES', title: 'Plan' })
    updateDocumentSettings(ydoc, { pageless: null, language: 'not a tag!' })
    expect(readDocumentSettings(ydoc)).toMatchObject({ pageless: false, language: 'es-ES' })
  })

  it('numbers footnotes and endnotes separately, skipping custom marks', () => {
    const numbering = new NoteNumbering({ footnoteFormat: 'decimal', endnoteFormat: 'lowerRoman' })
    expect([
      { noteId: 'a' }, { noteId: 'b', kind: 'endnote' }, { noteId: 'c', customMark: '*' }, { noteId: 'd' }, { noteId: 'e', kind: 'endnote' }, { noteId: '' },
    ].map((attrs) => numbering.next(attrs)?.label ?? null)).toEqual(['1', 'i', '*', '2', 'ii', null])
  })
})
