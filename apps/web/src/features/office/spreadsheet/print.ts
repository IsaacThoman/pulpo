/**
 * Prints the active sheet: its used range as a plain table (displayed values, bold and fill),
 * since Univer's open-source build has no print layout of its own.
 */
import { ui } from '@/i18n/ui'
import type { SheetController } from './univer/controller'

const MAX_CELLS = 200_000

export function printActiveSheet(controller: SheetController): void {
  const sheet = controller.api.getActiveWorkbook()?.getActiveSheet()
  const worksheet = controller.workbook()?.getActiveSheet()
  if (!sheet || !worksheet) return
  const range = sheet.getDataRange()
  const startRow = range.getRow()
  const startColumn = range.getColumn()
  const { endColumn, endRow } = range.getRange()
  const cols = endColumn - startColumn + 1
  const rows = Math.min(endRow - startRow + 1, Math.max(1, Math.floor(MAX_CELLS / cols)))
  const values = sheet.getRange(startRow, startColumn, rows, cols).getDisplayValues()
  for (const stale of document.querySelectorAll('.pulpo-sheet-print')) stale.remove()
  const container = document.createElement('div')
  container.className = 'pulpo-sheet-print'
  const style = document.createElement('style')
  style.textContent = '@media screen{.pulpo-sheet-print{display:none}}@media print{body>*:not(.pulpo-sheet-print){display:none!important}.pulpo-sheet-print table{border-collapse:collapse;font:10pt sans-serif}.pulpo-sheet-print td{border:1px solid #ccc;padding:2px 4px;white-space:pre-wrap;vertical-align:bottom}}'
  container.append(style)
  const heading = document.createElement('h1')
  heading.textContent = worksheet.getName()
  heading.style.font = '600 12pt sans-serif'
  container.append(heading)
  const table = document.createElement('table')
  values.forEach((row, r) => {
    if (!worksheet.getRowVisible(startRow + r)) return
    const tr = document.createElement('tr')
    row.forEach((value, c) => {
      if (!worksheet.getColVisible(startColumn + c)) return
      const td = document.createElement('td')
      td.textContent = value
      const cellStyle = worksheet.getComposedCellStyle(startRow + r, startColumn + c)
      if (cellStyle?.bl) td.style.fontWeight = '700'
      if (cellStyle?.it) td.style.fontStyle = 'italic'
      if (cellStyle?.bg?.rgb) td.style.background = cellStyle.bg.rgb
      if (cellStyle?.cl?.rgb) td.style.color = cellStyle.cl.rgb
      if (typeof worksheet.getCell(startRow + r, startColumn + c)?.v === 'number') td.style.textAlign = 'right'
      tr.append(td)
    })
    table.append(tr)
  })
  container.append(table)
  if (rows < endRow - startRow + 1) {
    const note = document.createElement('p')
    note.textContent = ui('Printout limited to the first {{n}} rows.', { n: rows })
    container.append(note)
  }
  document.body.append(container)
  const mediaQuery = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    container.remove()
    window.removeEventListener('afterprint', cleanup)
    mediaQuery?.removeEventListener?.('change', onMediaChange)
  }
  const onMediaChange = (event: MediaQueryListEvent) => {
    if (!event.matches) cleanup()
  }
  window.addEventListener('afterprint', cleanup)
  mediaQuery?.addEventListener?.('change', onMediaChange)
  window.print()
}
