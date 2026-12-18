import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  DOC_IMPORT_EXTENSIONS,
  DOC_KIND_DEFAULT_NAMES,
  DOC_KIND_MIME,
  DOC_KINDS,
  docKindForName,
  exportFileName,
  exportFormatsForKind,
  fileExtension,
  importFormatForName,
  importKindForName,
  isDocKind,
  isLiveNameForKind,
  isOfficeDocKind,
  liveExtension,
  liveExtensions,
  liveNameFor,
  nativeExportFormat,
  needsConverter,
  OFFICE_DOC_KINDS,
  OFFICE_SCHEMA_VERSIONS,
} from './doc-kinds.js'
import { isMarkdownName } from './files.js'
import * as contracts from './index.js'

describe('document kinds', () => {
  it('guards kind values', () => {
    expect(DOC_KINDS.every(isDocKind)).toBe(true)
    expect(isDocKind('richtext')).toBe(false)
    expect(isDocKind(undefined)).toBe(false)
    expect(isOfficeDocKind('markdown')).toBe(false)
    expect(OFFICE_DOC_KINDS.every(isOfficeDocKind)).toBe(true)
  })

  it('keeps Office schema versions in disjoint hundreds, away from Markdown', () => {
    expect(OFFICE_SCHEMA_VERSIONS).toEqual({ document: 101, spreadsheet: 201, presentation: 301 })
    const hundreds = Object.values(OFFICE_SCHEMA_VERSIONS).map((version) => Math.floor(version / 100))
    expect(new Set(hundreds).size).toBe(hundreds.length)
    expect(hundreds).not.toContain(0)
    expect(Object.isFrozen(OFFICE_SCHEMA_VERSIONS)).toBe(true)
  })

  it('names, extensions, and MIME types per kind', () => {
    expect(DOC_KINDS.map(liveExtension)).toEqual(['.md', '.docx', '.xlsx', '.pptx'])
    expect(liveExtensions('markdown')).toEqual(['.md', '.markdown'])
    for (const kind of DOC_KINDS) {
      expect(docKindForName(DOC_KIND_DEFAULT_NAMES[kind])).toBe(kind)
      expect(DOC_KIND_MIME[kind]).toMatch(/^(text|application)\//)
    }
    expect(DOC_KIND_DEFAULT_NAMES.spreadsheet).toBe('Untitled spreadsheet.xlsx')
  })

  it('reads extensions case-insensitively, like isMarkdownName', () => {
    expect(fileExtension('Report.DOCX')).toBe('.docx')
    expect(fileExtension('archive.tar.gz')).toBe('.gz')
    expect(fileExtension('README')).toBe('')
    expect(fileExtension('notes.')).toBe('')
    expect(fileExtension('weird.ext with space')).toBe('')
    for (const name of ['a.md', 'B.MARKDOWN', '.md', 'x.markdown', 'a.mdx', 'md', 'a.md.txt']) {
      expect(docKindForName(name) === 'markdown').toBe(isMarkdownName(name))
    }
  })

  it('maps live names to kinds and nothing else', () => {
    expect(docKindForName('Budget.xlsx')).toBe('spreadsheet')
    expect(docKindForName('Deck.PPTX')).toBe('presentation')
    expect(docKindForName('Report.docx')).toBe('document')
    expect(docKindForName('Report.doc')).toBeNull()
    expect(docKindForName('data.csv')).toBeNull()
    expect(docKindForName('photo.png')).toBeNull()
    expect(isLiveNameForKind('Report.docx', 'document')).toBe(true)
    expect(isLiveNameForKind('Report.docx', 'spreadsheet')).toBe(false)
    expect(isLiveNameForKind('notes.markdown', 'markdown')).toBe(true)
  })

  it('knows which uploads Edit imports, and which need the converter', () => {
    expect(importKindForName('Report.docx')).toBe('document')
    expect(importKindForName('Report.DOC')).toBe('document')
    expect(importKindForName('letter.rtf')).toBe('document')
    expect(importKindForName('data.csv')).toBe('spreadsheet')
    expect(importKindForName('data.tsv')).toBe('spreadsheet')
    expect(importKindForName('old.xls')).toBe('spreadsheet')
    expect(importKindForName('Budget.ods')).toBe('spreadsheet')
    expect(importKindForName('Show.ppsx')).toBe('presentation')
    expect(importKindForName('Show.odp')).toBe('presentation')
    // Markdown has its own Edit path; iWork files and everything else stay ordinary files.
    for (const name of ['notes.md', 'Doc.pages', 'Data.numbers', 'Deck.key', 'photo.png', 'paper.pdf', 'Makefile']) {
      expect(importKindForName(name)).toBeNull()
    }
    expect(needsConverter('Report.docx')).toBe(false)
    expect(needsConverter('data.csv')).toBe(false)
    expect(needsConverter('Report.doc')).toBe(true)
    expect(needsConverter('Budget.ods')).toBe(true)
    expect(needsConverter('Deck.ppt')).toBe(true)
    expect(needsConverter('photo.png')).toBe(false)
  })

  it('flags macros, templates, and delimited text', () => {
    expect(importFormatForName('Tool.xlsm')).toMatchObject({ kind: 'spreadsheet', macroEnabled: true, template: false, needsConverter: false })
    expect(importFormatForName('Letter.dotm')).toMatchObject({ macroEnabled: true, template: true })
    expect(importFormatForName('Old.dot')).toMatchObject({ template: true, needsConverter: true })
    expect(importFormatForName('rows.csv')).toMatchObject({ delimited: true })
    expect(importFormatForName('Report.docx')).toEqual({
      extension: '.docx', kind: 'document', needsConverter: false, macroEnabled: false, template: false, delimited: false,
    })
    expect(DOC_IMPORT_EXTENSIONS).toContain('.xlsb')
    expect(new Set(DOC_IMPORT_EXTENSIONS).size).toBe(DOC_IMPORT_EXTENSIONS.length)
    // Every live extension is also importable as itself.
    for (const kind of OFFICE_DOC_KINDS) expect(importKindForName(`x${liveExtension(kind)}`)).toBe(kind)
  })

  it('swaps extensions for the live one', () => {
    expect(liveNameFor('document', 'Report.doc')).toBe('Report.docx')
    expect(liveNameFor('document', 'Report.docm')).toBe('Report.docx')
    expect(liveNameFor('spreadsheet', 'data.csv')).toBe('data.xlsx')
    expect(liveNameFor('presentation', 'Talk.PPT')).toBe('Talk.pptx')
    expect(liveNameFor('document', 'Report.docx')).toBe('Report.docx')
    expect(liveNameFor('markdown', 'notes.markdown')).toBe('notes.markdown')
    expect(liveNameFor('document', 'Report')).toBe('Report.docx')
    // An unknown extension is part of the name, not something to drop.
    expect(liveNameFor('document', 'Q3.2026 plan')).toBe('Q3.2026 plan.docx')
    expect(liveNameFor('document', 'v1.final')).toBe('v1.final.docx')
    // Swapping between live kinds replaces the extension too.
    expect(liveNameFor('spreadsheet', 'Budget.md')).toBe('Budget.xlsx')
  })

  it('keeps swapped names within the length limit', () => {
    const long = `${'😀'.repeat(253)}.doc`
    const swapped = liveNameFor('document', long)
    expect([...swapped].length).toBe(255)
    expect(swapped.endsWith('.docx')).toBe(true)
  })

  it('lists export formats per kind, own format first', () => {
    expect(exportFormatsForKind('document')).toEqual(['native', 'pdf', 'docx', 'md', 'txt', 'html'])
    expect(exportFormatsForKind('spreadsheet')).toContain('csv')
    expect(exportFormatsForKind('markdown')).not.toContain('pdf')
    for (const kind of DOC_KINDS) expect(exportFormatsForKind(kind)[0]).toBe('native')
    expect(nativeExportFormat('presentation')).toBe('pptx')
  })

  it('names exported files', () => {
    expect(exportFileName('Report.docx', 'document', 'native')).toBe('Report.docx')
    expect(exportFileName('Report.docx', 'document', 'docx')).toBe('Report.docx')
    expect(exportFileName('Report.docx', 'document', 'pdf')).toBe('Report.pdf')
    expect(exportFileName('Budget.xlsx', 'spreadsheet', 'csv')).toBe('Budget.csv')
    expect(exportFileName('Notes.markdown', 'markdown', 'txt')).toBe('Notes.txt')
    expect(exportFileName('Notes.markdown', 'markdown', 'native')).toBe('Notes.markdown')
    expect(exportFileName('Untitled', 'document', 'native')).toBe('Untitled.docx')
  })

  it('is re-exported from the package index and stays free of zod', () => {
    expect(contracts.docKindForName).toBe(docKindForName)
    expect(contracts.OFFICE_SCHEMA_VERSIONS).toBe(OFFICE_SCHEMA_VERSIONS)
    const source = readFileSync(new URL('./doc-kinds.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/^import /m)
  })
})
