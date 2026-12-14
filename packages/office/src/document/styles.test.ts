import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { DOCUMENT_ROOTS } from '../kinds/index.js'
import {
  BUILTIN_DOCUMENT_DEFAULTS,
  BUILTIN_STYLES,
  DEFAULT_FONT_FAMILY,
  STYLE_DEFAULTS_KEY,
  deleteStyle,
  effectiveParagraphProps,
  effectiveRunProps,
  normalizeStyle,
  paragraphOutlineLevel,
  paragraphStylesForMenu,
  readStyleSheet,
  resolveCharacterStyle,
  resolveParagraphStyle,
  runPropsFromMarks,
  styleChain,
  styleListLookup,
  updateDocumentDefaults,
  updateStyle,
  writeStyle,
  type StyleSheet,
} from './styles.js'

const sheet = (styles: StyleSheet['styles'] = {}): StyleSheet => ({ defaults: BUILTIN_DOCUMENT_DEFAULTS, styles: { ...BUILTIN_STYLES, ...styles } })

describe('built-in styles', () => {
  it('match Google Docs’ defaults with Word’s ids', () => {
    expect(DEFAULT_FONT_FAMILY).toBe('Arial')
    expect(resolveParagraphStyle(sheet(), null)).toEqual({
      paragraph: { lineSpacing: 1.15, lineSpacingRule: 'auto', spaceBefore: 0, spaceAfter: 0, widowControl: true },
      run: { fontFamily: 'Arial', fontSize: 11, color: '#000000' },
    })
    expect(resolveParagraphStyle(sheet(), 'Heading1')).toMatchObject({ run: { fontFamily: 'Arial', fontSize: 20 }, paragraph: { spaceBefore: 20, spaceAfter: 6, keepWithNext: true, outlineLevel: 0 } })
    expect(resolveParagraphStyle(sheet(), 'Heading6').run).toMatchObject({ italic: true, color: '#666666' })
    expect(paragraphStylesForMenu(sheet()).filter((style) => style.primary).map((style) => style.id))
      .toEqual(['Normal', 'Title', 'Subtitle', 'Heading1', 'Heading2', 'Heading3', 'Heading4', 'Heading5', 'Heading6', 'Quote'])
    for (const [id, style] of Object.entries(BUILTIN_STYLES)) expect(normalizeStyle(id, style), id).toEqual(style)
  })
})

describe('resolution', () => {
  it('follows basedOn chains, stopping at cycles', () => {
    const styles = sheet({
      A: { id: 'A', name: 'A', type: 'paragraph', basedOn: 'B', paragraph: { indentLeft: 10 }, run: { bold: true } },
      B: { id: 'B', name: 'B', type: 'paragraph', basedOn: 'A', paragraph: { indentLeft: 20, spaceAfter: 4 }, run: { color: '#00ff00' } },
    })
    expect(styleChain(styles, 'A').map((style) => style.id)).toEqual(['A', 'B'])
    expect(resolveParagraphStyle(styles, 'A')).toMatchObject({ paragraph: { indentLeft: 10, spaceAfter: 4 }, run: { bold: true, color: '#00ff00', fontFamily: 'Arial' } })
  })

  it('treats unknown and non-paragraph styles as Normal', () => {
    expect(resolveParagraphStyle(sheet(), 'Nope')).toEqual(resolveParagraphStyle(sheet(), 'Normal'))
    expect(resolveParagraphStyle(sheet(), 'Hyperlink')).toEqual(resolveParagraphStyle(sheet(), 'Normal'))
  })

  it('layers paragraph style, character style, and direct formatting', () => {
    const run = effectiveRunProps(sheet(), 'Heading2', [
      { type: 'textStyle', attrs: { styleId: 'Hyperlink', fontSize: 18, color: null } },
      { type: 'italic' },
      { type: 'underline', attrs: { variant: 'double' } },
    ])
    expect(run).toMatchObject({ fontFamily: 'Arial', fontSize: 18, color: '#1155cc', italic: true, underline: 'double' })
    expect(resolveCharacterStyle(sheet(), 'Heading1')).toEqual({})
  })

  it('reads direct formatting from marks', () => {
    expect(runPropsFromMarks([
      { type: 'bold' }, { type: 'strike', attrs: { double: true } }, { type: 'superscript' },
      { type: 'highlight', attrs: { color: null } }, { type: { name: 'underline' }, attrs: {} },
    ])).toEqual({ run: { bold: true, doubleStrike: true, verticalAlign: 'superscript', highlight: '#ffff00', underline: 'single' }, characterStyle: null })
  })

  it('overrides the style with a paragraph’s own attributes', () => {
    expect(effectiveParagraphProps(sheet(), { styleId: 'Heading1', spaceBefore: 0, textAlign: 'center', indentLeft: null }))
      .toMatchObject({ spaceBefore: 0, spaceAfter: 6, textAlign: 'center', keepWithNext: true })
  })

  it('finds outline levels and style lists', () => {
    expect(paragraphOutlineLevel(sheet(), { styleId: 'Heading3' })).toBe(2)
    expect(paragraphOutlineLevel(sheet(), { styleId: 'Normal', outlineLevel: 4 })).toBe(4)
    expect(paragraphOutlineLevel(sheet(), {})).toBeNull()
    const numbered = sheet({ ListNumber: { id: 'ListNumber', name: 'List Number', type: 'paragraph', basedOn: 'Normal', paragraph: { listId: 'L9', listLevel: 1 }, run: {} } })
    expect(styleListLookup(numbered)('ListNumber')).toEqual({ listId: 'L9', listLevel: 1 })
    expect(styleListLookup(numbered)('Normal')).toBeNull()
  })
})

describe('stored styles', () => {
  it('writes, reads, updates and deletes styles', () => {
    const ydoc = new Y.Doc()
    writeStyle(ydoc, { id: 'Fancy', name: 'Fancy', type: 'paragraph', basedOn: 'Normal', paragraph: { spaceAfter: 8 }, run: { fontFamily: 'Georgia, serif', color: 'red' } })
    expect(readStyleSheet(ydoc).styles.Fancy).toEqual({ id: 'Fancy', name: 'Fancy', type: 'paragraph', basedOn: 'Normal', paragraph: { spaceAfter: 8 }, run: { fontFamily: 'Georgia', color: '#ff0000' } })
    updateStyle(ydoc, 'Fancy', { name: 'Fancier', run: { color: null, bold: true }, paragraph: { spaceAfter: 'x' as never } })
    expect(readStyleSheet(ydoc).styles.Fancy).toMatchObject({ name: 'Fancier', paragraph: {}, run: { fontFamily: 'Georgia', bold: true } })
    deleteStyle(ydoc, 'Fancy')
    expect(readStyleSheet(ydoc).styles.Fancy).toBeUndefined()
  })

  it('writes a built-in style the first time it is changed and keeps the others built in', () => {
    const ydoc = new Y.Doc()
    updateStyle(ydoc, 'Heading2', { run: { color: '#0000ff' } })
    const stored = ydoc.getMap(DOCUMENT_ROOTS.styles).get('Heading2') as Y.Map<unknown>
    expect((stored.get('run') as Y.Map<unknown>).toJSON()).toEqual({ fontSize: 16, color: '#0000ff' })
    const styles = readStyleSheet(ydoc)
    expect(styles.styles.Heading2!.run).toEqual({ fontSize: 16, color: '#0000ff' })
    expect(styles.styles.Heading3).toBe(BUILTIN_STYLES.Heading3)
  })

  it('refuses to base a style on itself or replace the defaults through a style', () => {
    const ydoc = new Y.Doc()
    updateStyle(ydoc, 'Mine', { basedOn: 'Mine' })
    expect(readStyleSheet(ydoc).styles.Mine!.basedOn).toBe('Normal')
    expect(() => updateStyle(ydoc, STYLE_DEFAULTS_KEY, {})).toThrow()
    expect(() => writeStyle(ydoc, { ...BUILTIN_STYLES.Normal!, id: STYLE_DEFAULTS_KEY })).toThrow()
  })

  it('stores document defaults per property', () => {
    const ydoc = new Y.Doc()
    expect(readStyleSheet(ydoc).defaults).toBe(BUILTIN_DOCUMENT_DEFAULTS)
    updateDocumentDefaults(ydoc, { run: { fontFamily: 'Georgia', fontSize: null } })
    expect(readStyleSheet(ydoc).defaults).toEqual({ paragraph: BUILTIN_DOCUMENT_DEFAULTS.paragraph, run: { fontFamily: 'Georgia', color: '#000000' } })
  })

  it('ignores invalid stored styles', () => {
    const ydoc = new Y.Doc()
    ydoc.getMap(DOCUMENT_ROOTS.styles).set('Broken', 42)
    ydoc.getMap(DOCUMENT_ROOTS.styles).set('Plain', { name: 'Plain', type: 'weird', run: { fontSize: -3, bold: 'yes' } })
    const styles = readStyleSheet(ydoc).styles
    expect(styles.Broken).toBeUndefined()
    expect(styles.Plain).toEqual({ id: 'Plain', name: 'Plain', type: 'paragraph', paragraph: {}, run: {} })
  })
})
