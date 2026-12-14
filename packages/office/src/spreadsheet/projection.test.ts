import * as Y from 'yjs'
import { describe, expect, it } from 'vitest'
import { parseRange } from './address.js'
import { createWorkbook } from './initial.js'
import { ProjectionRangeError, projectScalar, projectWorkbook, type ComputedValues } from './projection.js'

function sample() {
  const workbook = createWorkbook(new Y.Doc())
  const sheet = workbook.sheets()[0]!
  sheet.setValues(0, 0, [['Region', 'Sales', 'Double'], ['East', 1250.5, { f: 'B2*2' }], ['42', true, { v: '#N/A', t: 'e' }]])
  sheet.setStyle(1, 1, { numFmt: '$#,##0.00' })
  sheet.setNote(1, 0, { text: 'Check\nwith finance' })
  sheet.setLink(2, 0, { url: 'https://example.com' })
  sheet.addComment(0, 0, { author: 'Ann', text: 'Header?', createdAt: '2026-01-01T00:00:00Z' })
  const other = workbook.addSheet({ name: 'Q1 data' })
  other.setValue(4, 3, 'x')
  other.setState('hidden')
  return { workbook, sheet, other }
}

describe('projectWorkbook', () => {
  it('lists every non-empty cell with its full address, row by row', () => {
    const { workbook, sheet, other } = sample()
    const values: ComputedValues = new Map([[sheet.id, new Map([['1:2', { v: 2501 }], ['3:2', { v: 7 }]])]])
    const format = (value: number, numFmt: string) => numFmt.startsWith('$') ? `$${value.toFixed(2)}` : null
    expect(projectWorkbook(workbook.doc, { values, format })).toBe([
      '## Sheet1 (A1:C4)',
      'Sheet1!A1 = Region',
      'Sheet1!A1 comment (Ann): Header?',
      'Sheet1!B1 = Sales',
      'Sheet1!C1 = Double',
      'Sheet1!A2 = East',
      'Sheet1!A2 note: Check ⏎ with finance',
      'Sheet1!B2 = 1250.5 (shown as $1250.50)',
      'Sheet1!C2 = =B2*2 → 2501',
      'Sheet1!A3 = "42"',
      'Sheet1!A3 link: https://example.com',
      'Sheet1!B3 = TRUE',
      'Sheet1!C3 = #N/A',
      'Sheet1!C4 → 7',
      '',
      "## Q1 data (hidden, D5)",
      "'Q1 data'!D5 = x",
    ].join('\n'))
    expect(other.name).toBe('Q1 data')
  })

  it('shows formulas without values when none were computed', () => {
    const { workbook } = sample()
    expect(projectWorkbook(workbook.doc)).toContain('Sheet1!C2 = =B2*2\n')
  })

  it('selects a sheet or a range', () => {
    const { workbook } = sample()
    expect(projectWorkbook(workbook.doc, { range: 'B2:C3' })).toBe('## Sheet1 (range B2:C3)\nSheet1!B2 = 1250.5\nSheet1!C2 = =B2*2\nSheet1!B3 = TRUE\nSheet1!C3 = #N/A\n\n## Q1 data (hidden, range B2:C3)')
    expect(projectWorkbook(workbook.doc, { range: "'Q1 data'!A1:Z99" })).toBe("## Q1 data (hidden, range A1:Z99)\n'Q1 data'!D5 = x")
    expect(projectWorkbook(workbook.doc, { sheet: 'q1 DATA' })).toBe("## Q1 data (hidden, D5)\n'Q1 data'!D5 = x")
    expect(() => projectWorkbook(workbook.doc, { sheet: 'Nope' })).toThrow(ProjectionRangeError)
    expect(() => projectWorkbook(workbook.doc, { range: 'A1:' })).toThrow(ProjectionRangeError)
  })

  it('describes charts and images where they are anchored', () => {
    const { workbook, sheet } = sample()
    sheet.addDrawing({ kind: 'chart', anchor: sheet.anchorAt({ type: 'oneCell', from: { row: 5, col: 4 } }), chart: { type: 'column', title: { text: 'Sales' }, series: [{ values: 'Sheet1!$B$2:$B$3' }] } })
    sheet.addDrawing({ kind: 'image', alt: 'Logo', anchor: sheet.anchorAt({ type: 'oneCell', from: { row: 6, col: 0 } }), image: { sha256: 'c'.repeat(64), mimeType: 'image/png' } })
    const text = projectWorkbook(workbook.doc, { sheet: 'Sheet1' })
    expect(text).toContain('Sheet1!E6 [chart: Sales] column chart of Sheet1!$B$2:$B$3')
    expect(text).toContain('Sheet1!A7 [image: Logo]')
  })

  it('stops at its bounds and says so', () => {
    const workbook = createWorkbook(new Y.Doc())
    const sheet = workbook.sheets()[0]!
    sheet.setValues(0, 0, Array.from({ length: 50 }, (_, row) => [row, row * 2]))
    const text = projectWorkbook(workbook.doc, { maxCells: 10 })
    expect(text.split('\n').filter((line) => line.startsWith('Sheet1!'))).toHaveLength(10)
    expect(text.endsWith('[truncated: 90 more cells not shown; read a smaller range]')).toBe(true)
    expect(projectWorkbook(workbook.doc, { maxChars: 200 }).length).toBeLessThan(320)
  })

  it('projects an empty workbook as its sheet headings', () => {
    expect(projectWorkbook(createWorkbook(new Y.Doc()).doc)).toBe('## Sheet1')
  })

  it('quotes text that would read as another type', () => {
    expect(['plain', '12', '1e5', 'TRUE', '=x', '#REF!', ' pad', 'a\nb', ''].map((text) => projectScalar(text)))
      .toEqual(['plain', '"12"', '"1e5"', '"TRUE"', '"=x"', '"#REF!"', '" pad"', '"a\\nb"', '""'])
    expect([projectScalar(0.1 + 0.2), projectScalar(false), projectScalar('#REF!', true), projectScalar(null)]).toEqual(['0.3', 'FALSE', '#REF!', '""'])
    expect(parseRange('A1')).not.toBeNull()
  })
})
