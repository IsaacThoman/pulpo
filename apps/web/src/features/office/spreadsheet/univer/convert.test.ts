import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { createWorkbook, normalizeStyle, type CellContent } from '@pulpo/office/spreadsheet'
import { contentFromUniver, contentToUniver, linkFromUrl, linkUrl, styleFromUniver, styleToUniver } from './convert'
import { workbookToUniver } from './snapshot'
import { IGNORED_MUTATIONS, SYNCED_MUTATIONS, unclassifiedMutations } from './mutations'
import { __test, pluginForMutation } from './plugins'

describe('workbook to grid conversion', () => {
  it('preserves false, zero, forced text, errors, rich text, and array formula flags', () => {
    const cells: CellContent[] = [
      { v: false }, { v: 0 }, { v: '00012' }, { v: '#N/A', t: 'e' },
      { v: 'A B', r: [{ t: 'A', font: { bold: true } }, { t: ' B' }] },
      { f: 'SUM(A1:A3)', a: { rows: 1, cols: 1 } },
    ]
    for (const cell of cells) {
      const grid = contentToUniver(cell, null)
      expect(contentFromUniver(grid, grid.f, cell).content).toEqual(cell)
    }
    expect(contentFromUniver({ f: '=A1', v: 25 }, '=A1', cells.at(-1)).content).toEqual({ f: 'A1' })
  })

  it('records dynamic-array semantics for newly entered and edited spilling formulas', () => {
    expect(contentFromUniver({ f: '=SEQUENCE(3)' }, '=SEQUENCE(3)', null).content).toEqual({ f: 'SEQUENCE(3)', d: true })
    expect(contentFromUniver({ f: '=SEQUENCE(4)' }, '=SEQUENCE(4)', { f: 'SEQUENCE(3)', d: true }).content).toEqual({ f: 'SEQUENCE(4)', d: true })
    expect(contentFromUniver({ f: '=IFERROR(FILTER(A1:A5,B1:B5>0),"")' }, '=IFERROR(FILTER(A1:A5,B1:B5>0),"")', null).content).toEqual({
      f: 'IFERROR(FILTER(A1:A5,B1:B5>0),"")',
      d: true,
    })
    expect(contentFromUniver({ f: '=A1#*2' }, '=A1#*2', null).content).toEqual({ f: 'A1#*2', d: true })
    expect(contentFromUniver({ f: '=SUM(A1#)' }, '=SUM(A1#)', null).content).toEqual({ f: 'SUM(A1#)' })
    expect(contentFromUniver({ f: '=G1:G3*2' }, '=G1:G3*2', null).content).toEqual({ f: 'G1:G3*2' })
    expect(contentFromUniver({ f: '=A1' }, '=A1', { f: 'SEQUENCE(3)', d: true }).content).toEqual({ f: 'A1' })
  })

  it('round-trips external links and sheet references with escaped characters', () => {
    for (const link of [{ url: 'https://example.org/?a=b', tooltip: 'Go' }, { location: "'Q1 & Q2'!A1" }]) {
      const cell = { v: 'Open report' }
      const grid = contentToUniver(cell, link)
      expect(contentFromUniver(grid, null, cell)).toEqual({ content: cell, link })
    }
  })

  it('restricts external hyperlink schemes to https:, http:, and mailto: (#10)', () => {
    expect(linkUrl({ url: 'https://example.com' })).toBe('https://example.com')
    expect(linkUrl({ url: 'http://example.com/a' })).toBe('http://example.com/a')
    expect(linkUrl({ url: 'mailto:hi@example.com' })).toBe('mailto:hi@example.com')
    expect(linkUrl({ url: '#gid=s1&range=A1' })).toBe('#gid=s1&range=A1')
    expect(linkUrl({ location: 'Sheet2!A1' })).toBe('#location=Sheet2!A1')
    for (const unsafe of ['javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ms-msdt:/id', '\\\\host\\share', '/api/files', '//evil.com']) {
      expect(linkUrl({ url: unsafe }), unsafe).toBeNull()
      expect(linkFromUrl(unsafe), unsafe).toBeNull()
    }
    expect(linkFromUrl('https://example.com', 'Tip')).toEqual({ url: 'https://example.com', tooltip: 'Tip' })
    expect(linkFromUrl('#location=Sheet1!B2')).toEqual({ location: 'Sheet1!B2' })
  })

  it('preserves model-only style details when a visible attribute changes', () => {
    const style = normalizeStyle({
      font: { bold: true, underline: 'doubleAccounting' },
      alignment: { horizontal: 'centerContinuous', wrap: true, indent: 2 },
      border: { top: { style: 'double', color: '#213141' } },
      numFmt: '#,##0.00',
    })
    const grid = styleToUniver(style)
    expect(styleFromUniver(grid, style)).toEqual(style)
    expect(styleFromUniver({ ...grid, it: 1 }, style)).toEqual({ ...style, font: { ...style?.font, italic: true } })
  })

  it('loads sheet metadata, styles and formulas without writing back to Yjs', () => {
    const doc = new Y.Doc()
    const model = createWorkbook(doc)
    const sheet = model.sheets()[0]!
    sheet.setFrozen(1, 2)
    sheet.setFormula(2, 1, 'SUM(A1:A2)')
    sheet.setTabColor('#337755')
    sheet.patchStyle({ startRow: 2, endRow: 2, startColumn: 1, endColumn: 1 }, { font: { bold: true } })
    model.setCalcSettings({ iterate: true, iterateCount: 7, iterateDelta: 0.2 })
    const before = Y.encodeStateVector(doc)
    const data = workbookToUniver(model, 'Budget')
    const grid = data.sheets[sheet.id]!
    expect(grid.freeze).toMatchObject({ ySplit: 1, xSplit: 2 })
    expect(grid.tabColor).toBe('#337755')
    const cell = grid.cellData?.[2]?.[1]
    expect(cell?.f).toBe('=SUM(A1:A2)')
    expect(data.styles[String(cell?.s)]?.bl).toBe(1)
    expect(data.calculationSettings).toEqual({ iterativeCalculation: true, maxIterations: 7, maxChange: 0.2 })
    expect(Y.encodeStateVector(doc)).toEqual(before)
    doc.destroy()
  })
})

describe('mutation coverage', () => {
  it('routes every plugin mutation to a handler and flags unknown mutations', () => {
    for (const [id, kind] of Object.entries(SYNCED_MUTATIONS)) {
      expect(IGNORED_MUTATIONS[id], id).toBeUndefined()
      if (kind === 'plugin') expect(pluginForMutation(id), id).toBeDefined()
    }
    expect(unclassifiedMutations([...Object.keys(SYNCED_MUTATIONS), ...Object.keys(IGNORED_MUTATIONS), 'new.mutation'])).toEqual(['new.mutation'])
  })

  it('keeps typed rule values, wildcard filters and multiline comments', () => {
    const rule = { type: 'cellIs', operator: 'between', formulas: ['-1', '5.5'], style: { font: { bold: true } } } as const
    expect(__test.cfRuleFromUniver(__test.cfRuleToUniver({ ...rule, formulas: [...rule.formulas] }, 'A1'))).toEqual(rule)
    const criteria = { conditions: [{ operator: 'contains' as const, value: 'yes' }, { operator: 'endsWith' as const, value: '!' }], and: true }
    expect(__test.criteriaFromUniver(__test.criteriaToUniver(criteria)!)).toEqual(criteria)
    expect(__test.bodyText(__test.textBody('one\ntwo'))).toBe('one\ntwo')
  })

  it('walks anchors over differently sized and hidden rows', () => {
    expect(__test.walk(1, 5, 90, (i) => [10, 30, 0, 50, 40][i]!, 5)).toEqual({ index: 4, offset: 15 })
  })
})
