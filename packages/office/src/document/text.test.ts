import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { foreignRootNames, documentHasContent } from '../kinds/index.js'
import { addComment, setThreadResolved } from './comments.js'
import { createInitialDocumentState, defaultPageSizeForLocale, initializeDocument } from './initial.js'
import { defaultListDefinition, writeList } from './lists.js'
import { readDocumentSettings, updateDocumentSettings } from './meta.js'
import { DEFAULT_SECTION_ID, readSections, updateSection } from './sections.js'
import { BUILTIN_STYLES, readStyleSheet, updateStyle } from './styles.js'
import { ASSET, cell, doc, node, p, richDocument, text } from './test.helpers.js'
import { documentIsEmpty, documentToText } from './text.js'
import { applyDocumentNode, createHeaderFooter, createNote, ydocToDocumentJSON, ydocToDocumentNode, type DocumentJSON } from './ydoc.js'

function documentWith(json: DocumentJSON, setup?: (ydoc: Y.Doc) => void): Y.Doc {
  const ydoc = new Y.Doc()
  Y.applyUpdate(ydoc, createInitialDocumentState())
  ydoc.transact(() => {
    applyDocumentNode(ydoc, node(json))
    setup?.(ydoc)
  })
  return ydoc
}

describe('documentToText', () => {
  it('writes headings, emphasis, links, and quotes as Markdown', () => {
    const ydoc = documentWith(doc(
      p('Plan', { styleId: 'Title' }),
      p('Goals', { styleId: 'Heading2' }),
      p([text('We '), text('must', [{ type: 'bold' }, { type: 'italic' }]), text(' ship '), text('the thing ', [{ type: 'bold' }]), text('soon', [{ type: 'strike' }]), text('.')]),
      p([text('See '), text('the docs', [{ type: 'link', attrs: { href: 'https://example.com/docs' } }]), text(' or '), text('this', [{ type: 'link', attrs: { href: 'https://x.dev' } }, { type: 'bold' }])]),
      p('Be brief.', { styleId: 'Quote' }),
      p(''),
      p('Outline item', { outlineLevel: 3 }),
    ))
    expect(documentToText(ydoc)).toBe([
      '# Plan',
      '## Goals',
      'We ***must*** ship **the thing** ~~soon~~.',
      'See [the docs](https://example.com/docs) or [**this**](https://x.dev)',
      '> Be brief.',
      '#### Outline item',
    ].join('\n\n'))
  })

  it('writes lists with computed numbers and checklists, tight', () => {
    const ydoc = documentWith(doc(
      p('Intro'),
      p('First', { listId: 'N', listLevel: 0 }),
      p('Sub', { listId: 'N', listLevel: 1 }),
      p('Second', { listId: 'N', listLevel: 0 }),
      p('Bullet', { listId: 'B', listLevel: 0 }),
      p([text('Two'), { type: 'hardBreak' }, text('lines')], { listId: 'B', listLevel: 1 }),
      p('Done', { listId: 'C', checked: true }),
      p('Todo', { listId: 'C' }),
      p('After'),
    ), (ydoc) => {
      writeList(ydoc, 'N', defaultListDefinition('numbered'))
      writeList(ydoc, 'B', defaultListDefinition('bullet'))
      writeList(ydoc, 'C', defaultListDefinition('checklist'))
    })
    expect(documentToText(ydoc)).toBe([
      'Intro',
      ['1. First', '  a. Sub', '2. Second', '- Bullet', '  - Two', '    lines', '- [x] Done', '- [ ] Todo'].join('\n'),
      'After',
    ].join('\n\n'))
  })

  it('numbers headings that take a list from their style', () => {
    const ydoc = documentWith(doc(p('Scope', { styleId: 'Heading1' }), p('Body'), p('Terms', { styleId: 'Heading1' })), (ydoc) => {
      writeList(ydoc, 'H', { levels: [{ format: 'decimal', text: '%1.' }] })
      updateStyle(ydoc, 'Heading1', { paragraph: { listId: 'H', listLevel: 0 } })
    })
    expect(documentToText(ydoc)).toBe('1. Scope\n\nBody\n\n2. Terms')
  })

  it('writes tables as pipe tables, spreading merged cells', () => {
    const ydoc = documentWith(doc({
      type: 'table',
      content: [
        { type: 'tableRow', content: [cell('Name', undefined, 'tableHeader'), cell('Q1', undefined, 'tableHeader'), cell('Q2', undefined, 'tableHeader')] },
        { type: 'tableRow', content: [cell('Sales', { rowspan: 2 }), cell('10 | 12', { colspan: 2 })] },
        { type: 'tableRow', content: [cell('3'), { type: 'tableCell', content: [p('a'), p('b')] }] },
      ],
    }))
    expect(documentToText(ydoc)).toBe([
      '| Name | Q1 | Q2 |',
      '| --- | --- | --- |',
      '| Sales | 10 \\| 12 |  |',
      '|  | 3 | a<br>b |',
    ].join('\n'))
  })

  it('shows placeholders for what text cannot hold', () => {
    const ydoc = documentWith(doc(
      p([text('A '), { type: 'image', attrs: { asset: ASSET, alt: 'Logo' } }, text(' '), { type: 'image', attrs: { asset: ASSET } }, text(' page '), { type: 'field', attrs: { kind: 'page' } }, text(' of '), { type: 'field', attrs: { kind: 'pages', cached: '9' } }]),
      p([text('Euler: '), { type: 'inlineMath', attrs: { latex: 'e^{i\\pi}' } }, text(' '), { type: 'preservedInline', attrs: { kind: 'shape', label: 'Arrow' } }]),
      { type: 'blockMath', attrs: { latex: 'x^2' } },
      { type: 'codeBlock', attrs: { language: 'py' }, content: [text('print(1)')] },
      { type: 'horizontalRule' },
      { type: 'tableOfContents' },
      { type: 'pageBreak' },
      { type: 'preservedBlock', attrs: { kind: 'chart' } },
      { type: 'sectionBreak', attrs: { sectionId: 's2' } },
      p('End'),
    ))
    expect(documentToText(ydoc)).toBe([
      'A [image: Logo] [image] page [page] of 9',
      'Euler: $e^{i\\pi}$ [shape: Arrow]',
      '$$\nx^2\n$$',
      '```py\nprint(1)\n```',
      '---',
      '[table of contents]',
      '[page break]',
      '[chart]',
      '[section break]',
      'End',
    ].join('\n\n'))
  })

  it('numbers notes and writes their text at the end', () => {
    const ydoc = documentWith(doc(
      p([text('Claim'), { type: 'noteRef', attrs: { noteId: 'f1', kind: 'footnote' } }, text(' and more'), { type: 'noteRef', attrs: { noteId: 'e1', kind: 'endnote' } }, text('.'), { type: 'noteRef', attrs: { noteId: 'f2', kind: 'footnote', customMark: '*' } }]),
      p([text('Again'), { type: 'noteRef', attrs: { noteId: 'f3', kind: 'footnote' } }]),
    ), (ydoc) => {
      createNote(ydoc, 'f1', node(doc(p('Source A.'), p('Second paragraph.'))))
      createNote(ydoc, 'e1', node(doc(p('An endnote.'))), 'endnote')
      createNote(ydoc, 'f2', node(doc(p('Starred.'))))
      // f3 has no body (deleted elsewhere): still numbered, with an empty definition.
    })
    expect(documentToText(ydoc)).toBe([
      'Claim[^1] and more[^i].[^*]',
      'Again[^2]',
      '[^1]: Source A.\n\n    Second paragraph.\n[^i]: An endnote.\n[^*]: Starred.\n[^2]:',
    ].join('\n\n'))
    expect(documentToText(ydoc, { notes: false })).toBe('Claim[^1] and more[^i].[^*]\n\nAgain[^2]')
  })

  it('shows the base or the proposed view of suggestions', () => {
    const suggestion = (kind: string) => ({ type: kind === 'insert' ? 'suggestionInsert' : 'suggestionDelete', attrs: { id: 's', changeId: 'c' } })
    const ydoc = documentWith(doc(
      p([text('The '), text('quick', [suggestion('delete')]), text('slow', [suggestion('insert')]), text(' fox')]),
      p('New paragraph', { suggestion: 'insert|c|s2' }),
      p('Old paragraph', { suggestion: 'delete|c|s3' }),
      p('Old item', { listId: 'N', suggestion: 'delete|c|s4' }),
      p('Kept item', { listId: 'N' }),
    ), (ydoc) => writeList(ydoc, 'N', defaultListDefinition('numbered')))
    expect(documentToText(ydoc)).toBe('The quick fox\n\nOld paragraph\n\n1. Old item\n2. Kept item')
    expect(documentToText(ydoc, { view: 'proposed' })).toBe('The slow fox\n\nNew paragraph\n\n1. Kept item')
  })

  it('adds headers, footers, and open comments on request', () => {
    const ydoc = documentWith(doc(p('Body text')), (ydoc) => {
      createHeaderFooter(ydoc, 'h', 'header', node(doc(p('ACME Confidential'))))
      createHeaderFooter(ydoc, 'f', 'footer', node(doc(p([text('Page '), { type: 'field', attrs: { kind: 'page', cached: '1' } }]))))
      updateSection(ydoc, DEFAULT_SECTION_ID, { headerDefault: 'h', footerDefault: 'f' })
      addComment(ydoc, { id: 't', author: 'Ana', text: 'Tighten this', createdAt: '2026-12-14T10:00:00Z', quote: 'Body' })
      addComment(ydoc, { id: 'r', parentId: 't', author: 'Bo', text: 'Done', createdAt: '2026-12-14T10:01:00Z' })
      addComment(ydoc, { id: 'old', author: 'Cy', text: 'Resolved one', createdAt: '2026-12-14T09:00:00Z' })
      setThreadResolved(ydoc, 'old', true)
    })
    expect(documentToText(ydoc)).toBe('Body text')
    expect(documentToText(ydoc, { headersFooters: true, comments: true })).toBe([
      '[header: ACME Confidential]',
      'Body text',
      '[footer: Page 1]',
      '## Comments\n\n> Body\n- Ana: Tighten this\n  - Bo: Done',
    ].join('\n\n'))
  })

  it('keeps the text of nodes from a newer schema', () => {
    const ydoc = new Y.Doc()
    const element = new Y.XmlElement('futureBlock')
    const inner = new Y.XmlElement('paragraph')
    inner.insert(0, [new Y.XmlText('from the future')])
    element.insert(0, [inner])
    ydoc.getXmlFragment('body').insert(0, [element])
    expect(documentToText(ydoc)).toBe('from the future')
  })

  it('reads the whole rich document without throwing', () => {
    const ydoc = documentWith(richDocument(), (ydoc) => {
      writeList(ydoc, 'L1', defaultListDefinition('numbered'))
      writeList(ydoc, 'C1', defaultListDefinition('checklist'))
    })
    const projection = documentToText(ydoc, { view: 'proposed', comments: true, headersFooters: true })
    expect(projection).toContain('# Quarterly report')
    expect(projection).toContain('1. First\n  a. Nested\n- [x] Done')
    expect(projection).toContain('| Name | Value |')
  })
})

describe('new documents', () => {
  it('start with one empty Normal paragraph, Letter pages, and the built-in styles', () => {
    const ydoc = new Y.Doc()
    const state = createInitialDocumentState()
    Y.applyUpdate(ydoc, state)
    expect(foreignRootNames('document', state)).toEqual([])
    expect(documentHasContent(ydoc)).toBe(true)
    expect(documentIsEmpty(ydoc)).toBe(true)
    expect(documentToText(ydoc)).toBe('')
    expect(ydocToDocumentJSON(ydoc)).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] })
    expect(ydocToDocumentNode(ydoc).firstChild!.attrs.styleId).toBeNull()
    const [section] = readSections(ydoc, ydocToDocumentJSON(ydoc).content!)
    expect(section).toMatchObject({ id: DEFAULT_SECTION_ID, pageWidth: 612, pageHeight: 792, marginLeft: 72, marginTop: 72 })
    const styles = readStyleSheet(ydoc)
    expect(Object.keys(styles.styles).sort()).toEqual(Object.keys(BUILTIN_STYLES).sort())
    expect(styles.styles.Heading1).toEqual(BUILTIN_STYLES.Heading1)
    expect(styles.defaults.run).toEqual({ fontFamily: 'Arial', fontSize: 11, color: '#000000' })
    expect(readDocumentSettings(ydoc).pageless).toBe(false)
    expect(state.length).toBeLessThan(8000)
  })

  it('can start on A4', () => {
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, createInitialDocumentState({ pageSize: 'a4' }))
    expect(readSections(ydoc, [])[0]).toMatchObject({ pageWidth: 595.28, pageHeight: 841.89 })
  })

  it('initialising twice changes nothing', () => {
    const ydoc = new Y.Doc()
    initializeDocument(ydoc)
    const vector = Y.encodeStateVector(ydoc)
    initializeDocument(ydoc, { pageSize: 'a4' })
    expect(Y.encodeStateAsUpdate(ydoc, vector).length).toBeLessThanOrEqual(2)
  })

  it.each([
    ['en-US', 'letter'], ['en', 'letter'], ['es-MX', 'letter'], ['fr-CA', 'letter'], ['es-ES', 'a4'], ['es', 'a4'], ['en-GB', 'a4'], ['de', 'a4'], [null, 'letter'], ['not a locale!', 'letter'],
  ] as const)('expects %s paper for %s', (locale, size) => {
    expect(defaultPageSizeForLocale(locale)).toBe(size)
  })

  it('is no longer empty once it has text, a list item, or an image', () => {
    expect(documentIsEmpty(documentWith(doc(p('Hi'))))).toBe(false)
    expect(documentIsEmpty(documentWith(doc(p('', { listId: 'L' }))))).toBe(false)
    expect(documentIsEmpty(documentWith(doc(p([{ type: 'image', attrs: { asset: ASSET } }]))))).toBe(false)
    expect(documentIsEmpty(documentWith(doc(p(' '), p(''))))).toBe(true)
    updateDocumentSettings(new Y.Doc(), {})
  })
})
