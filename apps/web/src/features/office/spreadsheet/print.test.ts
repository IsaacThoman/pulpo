// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { printActiveSheet } from './print'
import type { SheetController } from './univer/controller'

function stubController(name = 'Sheet1'): SheetController {
  return {
    api: {
      getActiveWorkbook: () => ({
        getActiveSheet: () => ({
          getDataRange: () => ({
            getRow: () => 0,
            getColumn: () => 0,
            getRange: () => ({ startRow: 0, startColumn: 0, endRow: 0, endColumn: 0 }),
          }),
          getRange: () => ({ getDisplayValues: () => [['Hello']] }),
        }),
      }),
    },
    workbook: () => ({
      getActiveSheet: () => ({
        getName: () => name,
        getRowVisible: () => true,
        getColVisible: () => true,
        getComposedCellStyle: () => null,
        getCell: () => ({ v: 'Hello' }),
      }),
    }),
  } as unknown as SheetController
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const el of document.querySelectorAll('.pulpo-sheet-print')) el.remove()
})

describe('printActiveSheet (#13)', () => {
  it('keeps the print container past 1s until afterprint fires and cleans up stale nodes', () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'print').mockImplementation(() => {})
    const stale = document.createElement('div')
    stale.className = 'pulpo-sheet-print'
    document.body.append(stale)

    printActiveSheet(stubController('Budget'))
    const nodes = document.querySelectorAll('.pulpo-sheet-print')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]!.textContent).toContain('Budget')

    // Advancing past 1s must NOT prematurely remove the print DOM while the dialog is still open.
    vi.advanceTimersByTime(5_000)
    expect(document.querySelectorAll('.pulpo-sheet-print')).toHaveLength(1)

    window.dispatchEvent(new Event('afterprint'))
    expect(document.querySelectorAll('.pulpo-sheet-print')).toHaveLength(0)
  })
})
