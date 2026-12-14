import * as Y from 'yjs'
import { afterEach, describe, expect, it } from 'vitest'
import { SPREADSHEET_ROOTS, Workbook } from '@pulpo/office/spreadsheet'
import { assertUpdateRoots, DOC_KIND_ADAPTERS, ydocFromState } from '../../doc-kinds.js'
import { clearSpreadsheetValuesCache, spreadsheetText, spreadsheetTextWithValues } from './spreadsheet.js'

const adapter = DOC_KIND_ADAPTERS.spreadsheet

function workbookWithFormulas(): Y.Doc {
  const doc = ydocFromState(adapter.initialState())
  const sheet = new Workbook(doc).sheets()[0]!
  sheet.setValues(0, 0, [['Item', 'Price', 'Qty', 'Total'], ['Tea', 3.5, 4, { f: 'B2*C2' }]])
  sheet.setStyle(1, 1, { numFmt: '$#,##0.00' })
  return doc
}

afterEach(() => clearSpreadsheetValuesCache())

describe('spreadsheet codec', () => {
  it('starts new workbooks with the full model: one 1000 × 26 sheet with ids', () => {
    const state = adapter.initialState()
    expect(() => assertUpdateRoots('spreadsheet', state)).not.toThrow()
    const doc = ydocFromState(state)
    const [sheet] = new Workbook(doc).sheets()
    expect([sheet!.name, sheet!.rowCount, sheet!.colCount]).toEqual(['Sheet1', 1000, 26])
    expect(doc.getMap(SPREADSHEET_ROOTS.workbook).get('names')).toBeInstanceOf(Y.Map)
    expect(adapter.deriveText(doc)).toBe('## Sheet1')
    expect(adapter.deriveText(new Y.Doc())).toBe('')
  })

  it('projects cells synchronously, with formula values only once computed', async () => {
    const doc = workbookWithFormulas()
    expect(spreadsheetText(doc)).toMatch(/Sheet1!D2 = =B2\*C2$/m)
    const text = await spreadsheetTextWithValues(doc)
    expect(text).toBe([
      '## Sheet1 (A1:D2)',
      'Sheet1!A1 = Item',
      'Sheet1!B1 = Price',
      'Sheet1!C1 = Qty',
      'Sheet1!D1 = Total',
      'Sheet1!A2 = Tea',
      'Sheet1!B2 = 3.5 (shown as $3.50)',
      'Sheet1!C2 = 4',
      'Sheet1!D2 = =B2*C2 → 14',
    ].join('\n'))
    // The same content in this process now projects with values without waiting.
    expect(adapter.deriveText(doc)).toContain('Sheet1!D2 = =B2*C2 → 14')
    expect(await adapter.deriveTextAsync!(doc)).toBe(text)
  })

  it('recomputes when the content changes', async () => {
    const doc = workbookWithFormulas()
    await spreadsheetTextWithValues(doc)
    new Workbook(doc).sheets()[0]!.setValue(1, 2, 10)
    expect(spreadsheetText(doc)).toMatch(/Sheet1!D2 = =B2\*C2$/m)
    expect(await spreadsheetTextWithValues(doc)).toContain('Sheet1!D2 = =B2*C2 → 35')
  })

  it('evaluates concurrent reads one at a time and shares the result', async () => {
    const docs = [workbookWithFormulas(), workbookWithFormulas(), workbookWithFormulas()]
    const texts = await Promise.all(docs.map((doc) => spreadsheetTextWithValues(doc)))
    for (const text of texts) expect(text).toContain('→ 14')
  })
})
