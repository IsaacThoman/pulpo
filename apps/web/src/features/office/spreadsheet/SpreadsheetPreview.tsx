import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import type { OfficePreviewBodyProps } from '../preview/types'
import { columnLetters } from './columns'
import { PREVIEW_MAX_COLS, PREVIEW_MAX_ROWS, previewFormat, type PreviewCell, type PreviewSheet, type PreviewStyle, type PreviewWorkbook } from './preview/preview-model'

type WorkerAnswer = { ok: true; workbook: PreviewWorkbook } | { ok: false; code: string; message: string }

const HEADER_HEIGHT = 24
const HEADER_WIDTH = 46

function cellCss(style: PreviewStyle | undefined, cell: PreviewCell): CSSProperties {
  const css: CSSProperties = {}
  if (style?.bold) css.fontWeight = 700
  if (style?.italic) css.fontStyle = 'italic'
  const lines = [style?.underline && 'underline', style?.strike && 'line-through'].filter(Boolean)
  if (lines.length) css.textDecoration = lines.join(' ')
  if (style?.color) css.color = style.color
  if (style?.fill) {
    css.background = style.fill
    // Text without its own color is Excel's automatic black on a fill, in the dark theme too.
    if (!style.color) css.color = '#000000'
  }
  // Points to CSS pixels, as the grid draws them.
  if (style?.size) css.fontSize = `${Math.round(style.size * 4 / 3)}px`
  if (style?.font) css.fontFamily = `"${style.font}", var(--font-sans)`
  css.textAlign = style?.align ?? (cell.numeric || cell.error ? 'right' : 'left')
  if (cell.error && !style?.align) css.textAlign = 'center'
  css.verticalAlign = style?.valign ?? 'bottom'
  if (style?.wrap) css.whiteSpace = 'pre-wrap'
  if (style?.borders?.top) css.borderTop = style.borders.top
  if (style?.borders?.right) css.borderRight = style.borders.right
  if (style?.borders?.bottom) css.borderBottom = style.borders.bottom
  if (style?.borders?.left) css.borderLeft = style.borders.left
  return css
}

/** One sheet as a table with sticky row and column headers; frozen panes stay put too. */
function SheetGrid({ sheet, styles }: { sheet: PreviewSheet; styles: PreviewStyle[] }) {
  const layout = useMemo(() => {
    const cells = new Map(sheet.cells.map((cell) => [`${cell.row}:${cell.col}`, cell]))
    const spans = new Map<string, { rowSpan: number; colSpan: number }>()
    const covered = new Set<string>()
    for (const merge of sheet.merges) {
      const rows = sheet.rows.filter((row) => row >= merge.startRow && row <= merge.endRow)
      const cols = sheet.cols.filter((col) => col >= merge.startCol && col <= merge.endCol)
      if (!rows.length || !cols.length) continue
      spans.set(`${rows[0]}:${cols[0]}`, { rowSpan: rows.length, colSpan: cols.length })
      for (const row of rows) for (const col of cols) if (row !== rows[0] || col !== cols[0]) covered.add(`${row}:${col}`)
    }
    // Sticky offsets for frozen rows and columns, after the headers.
    const top: number[] = []
    let y = HEADER_HEIGHT
    sheet.rows.forEach((row, index) => {
      if (row < sheet.frozenRows) {
        top[index] = y
        y += sheet.rowHeights[index]!
      }
    })
    const left: number[] = []
    let x = HEADER_WIDTH
    sheet.cols.forEach((col, index) => {
      if (col < sheet.frozenCols) {
        left[index] = x
        x += sheet.colWidths[index]!
      }
    })
    return { cells, spans, covered, top, left }
  }, [sheet])
  const width = HEADER_WIDTH + sheet.colWidths.reduce((sum, value) => sum + value, 0)
  const grid = sheet.showGridlines ? 'border-r border-b border-border/80' : ''

  return (
    <table className="border-separate border-spacing-0 text-[13px] leading-tight" style={{ tableLayout: 'fixed', width }} data-preview-sheet={sheet.name}>
      <colgroup>
        <col style={{ width: HEADER_WIDTH }} />
        {sheet.colWidths.map((colWidth, index) => <col key={sheet.cols[index]} style={{ width: colWidth }} />)}
      </colgroup>
      <thead>
        <tr style={{ height: HEADER_HEIGHT }}>
          <th className="sticky top-0 left-0 z-30 border-r border-b bg-muted" />
          {sheet.cols.map((col, index) => (
            <th
              key={col}
              scope="col"
              className="sticky top-0 z-20 border-r border-b bg-muted px-1 text-center text-xs font-normal text-muted-foreground"
              style={layout.left[index] !== undefined ? { left: layout.left[index], zIndex: 25 } : undefined}
            >
              {columnLetters(col)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((row, rowIndex) => {
          const frozenTop = layout.top[rowIndex]
          return (
            <tr key={row} style={{ height: sheet.rowHeights[rowIndex] }}>
              <th
                scope="row"
                className="sticky left-0 z-10 border-r border-b bg-muted px-1 text-center text-xs font-normal text-muted-foreground tabular-nums"
                style={frozenTop !== undefined ? { top: frozenTop, zIndex: 25 } : undefined}
              >
                {row + 1}
              </th>
              {sheet.cols.map((col, colIndex) => {
                const key = `${row}:${col}`
                if (layout.covered.has(key)) return null
                const cell = layout.cells.get(key)
                const span = layout.spans.get(key)
                const frozenLeft = layout.left[colIndex]
                const sticky: CSSProperties = {}
                if (frozenTop !== undefined) Object.assign(sticky, { position: 'sticky', top: frozenTop, zIndex: frozenLeft !== undefined ? 15 : 5 })
                if (frozenLeft !== undefined) Object.assign(sticky, { position: 'sticky', left: frozenLeft, zIndex: frozenTop !== undefined ? 15 : 5 })
                return (
                  <td
                    key={col}
                    rowSpan={span?.rowSpan}
                    colSpan={span?.colSpan}
                    className={cn('overflow-hidden bg-background px-1 whitespace-pre text-ellipsis', grid, cell?.error && 'text-destructive')}
                    style={{ ...(cell ? cellCss(cell.style !== undefined ? styles[cell.style] : undefined, cell) : null), ...sticky }}
                  >
                    {cell?.text}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/**
 * Read-only preview of an uploaded spreadsheet (xlsx and its kin through the converter, or
 * delimited text): parsed by the workbook codec in a worker, drawn as a plain grid with the
 * file's sheets as tabs. Formulas show their results, numbers their formats.
 */
export default function SpreadsheetPreview({ node, loadFile, onUnsupported }: OfficePreviewBodyProps) {
  const [workbook, setWorkbook] = useState<PreviewWorkbook | null>(null)
  const [active, setActive] = useState(0)
  const unsupported = useRef(onUnsupported)
  unsupported.current = onUnsupported
  const load = useRef(loadFile)
  load.current = loadFile

  useEffect(() => {
    let done = false
    setWorkbook(null)
    let worker: Worker
    try {
      worker = new Worker(new URL('./preview/preview.worker.ts', import.meta.url), { type: 'module', name: 'spreadsheet-preview' })
    } catch {
      unsupported.current('worker_failed')
      return
    }
    const fail = (reason: string) => {
      if (done) return
      done = true
      worker.terminate()
      unsupported.current(reason)
    }
    worker.onmessage = (event: MessageEvent<WorkerAnswer>) => {
      if (done) return
      if (!event.data.ok) {
        fail(event.data.code)
        return
      }
      done = true
      worker.terminate()
      setActive(event.data.workbook.active)
      setWorkbook(event.data.workbook)
    }
    worker.onerror = () => fail('worker_failed')
    const abort = new AbortController()
    load.current(abort.signal).then((bytes) => {
      if (done) return
      // The preview host can reuse its bytes for a fallback. Transfer only our own buffer.
      const copy = new Uint8Array(bytes)
      worker.postMessage({ bytes: copy, format: previewFormat(node.name), name: node.name }, [copy.buffer])
    }).catch(() => fail('load_failed'))
    return () => {
      done = true
      abort.abort()
      worker.terminate()
    }
  }, [node.id, node.name, node.sizeBytes])

  if (!workbook) return <OfficeBodySkeleton kind="spreadsheet" />
  const sheet = workbook.sheets[active] ?? workbook.sheets[0]
  if (!sheet) return null
  return (
    <div className="flex h-full min-h-0 flex-col" data-spreadsheet-preview>
      <div className="min-h-0 flex-1 overflow-auto bg-background">
        <SheetGrid key={active} sheet={sheet} styles={workbook.styles} />
      </div>
      <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t bg-sidebar px-2" role="tablist" aria-label={ui('Sheets')}>
        {workbook.sheets.map((entry, index) => (
          <button
            key={`${index}:${entry.name}`}
            type="button"
            role="tab"
            aria-selected={index === active}
            tabIndex={index === active ? 0 : -1}
            onKeyDown={(event) => {
              const total = workbook.sheets.length
              const next = { ArrowLeft: (index + total - 1) % total, ArrowRight: (index + 1) % total, Home: 0, End: total - 1 }[event.key]
              if (next === undefined) return
              event.preventDefault()
              setActive(next)
              event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
            }}
            className={cn(
              'h-6 shrink-0 rounded-lg px-3 text-xs whitespace-nowrap transition-colors',
              index === active ? 'bg-background font-medium text-primary ring-1 ring-border/70' : 'text-muted-foreground hover:bg-background/60',
            )}
            onClick={() => setActive(index)}
          >
            {entry.name}
          </button>
        ))}
        {sheet.truncated && (
          <span className="ml-auto shrink-0 pl-3 text-xs text-muted-foreground">
            {uit`Showing the first ${PREVIEW_MAX_ROWS.toLocaleString()} rows and ${PREVIEW_MAX_COLS} columns`}
          </span>
        )}
      </div>
    </div>
  )
}
