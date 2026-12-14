import { describe, expect, it } from 'vitest'
import { univerValues } from './chart-host'
import type { SheetBridge } from '../univer/bridge'
import { chartOption, chartSpecFromRange, detectLayout, makeResolver } from './chart-option'

const theme = { text: '#111', muted: '#444', grid: '#ccc', background: '#fff', fontFamily: 'Arial' }
const range = { startRow: 0, endRow: 2, startColumn: 0, endColumn: 2 }

describe('spreadsheet charts', () => {
  it('keeps quoted sheet names, headers, category labels and series colors', () => {
    const rows = [['Month', 'Sales', 'Tax'], ['Jan', 100, 5], ['Feb', 80, 4]]
    const spec = chartSpecFromRange("Lee's data", range, { type: 'column', ...detectLayout(rows) })
    expect(spec.series[0]).toEqual({ name: { ref: "'Lee''s data'!B1" }, categories: "'Lee''s data'!A2:A3", values: "'Lee''s data'!B2:B3" })
    spec.series[1]!.color = '#112233'
    const read = makeResolver('Other', (name, cells) => {
      expect(name).toBe("Lee's data")
      return rows.slice(cells.startRow, cells.endRow + 1).map((row) => row.slice(cells.startColumn, cells.endColumn + 1))
    })
    expect(chartOption(spec, read, theme)).toMatchObject({
      xAxis: { data: ['Jan', 'Feb'] },
      series: [{ name: 'Sales', data: [100, 80] }, { name: 'Tax', data: [5, 4], itemStyle: { color: '#112233' } }],
    })
  })

  it('plots numeric currency and percentage cells while keeping formatted date labels', () => {
    const worksheet = {
      getRowCount: () => 1,
      getColumnCount: () => 3,
      getCell: (_row: number, col: number) => ({ v: ['Jan', '$1,200.00', '50%'][col] }),
      getCellRaw: (_row: number, col: number) => ({ v: [45658, 1200, 0.5][col] }),
    }
    const bridge = { workbook: () => ({ getSheetBySheetName: () => worksheet }) } as unknown as SheetBridge
    const spec = chartSpecFromRange('Data', { ...range, endRow: 0 }, { type: 'column', labels: true })
    const option = chartOption(spec, makeResolver('Data', univerValues(bridge)), theme)
    expect(option).toMatchObject({
      grid: { outerBoundsMode: 'same', outerBoundsContain: 'all' },
      xAxis: { data: ['Jan'] },
      series: [{ data: [1200] }, { data: [0.5] }],
    })
  })

  it('interprets row-oriented data and numeric scatter coordinates', () => {
    const layout = detectLayout([['Revenue', 1, 2, 3], ['Returns', 0, 1, 0]])
    expect(layout).toEqual({ seriesIn: 'rows', headers: true, labels: false })
    const spec = chartSpecFromRange('Data', range, { type: 'scatter', headers: true, labels: true })
    expect(spec.series[0]?.xValues).toBe('Data!A2:A3')
    const option = chartOption(spec, (ref) => ref.includes('A2') ? [[4], [7]] : [[10], [20]], theme)
    expect(option).toMatchObject({ series: [{ type: 'scatter', data: [[4, 10], [7, 20]] }, { type: 'scatter' }] })
  })
})
