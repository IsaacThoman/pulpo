/**
 * The chart editor: type, data range, title, legend, axis titles, stacking, and series colors.
 * Writes the chart into the model (through the bridge's local origin, so it is undoable and
 * reaches Univer like any other model change).
 */
import { useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ui } from '@/i18n/ui'
import { formatRange, parseRangeReference, quoteSheetName, stableStringify, type CellRange, type ChartSpec, type ChartType } from '@pulpo/office/spreadsheet'
import type { SheetController } from '../univer/controller'
import { CHART_PALETTE, chartSpecFromRange, detectLayout } from './chart-option'
import { findChart, univerValues } from './chart-host'

export interface ChartTarget {
  sheetId: string
  /** Null for a new chart. */
  id: string | null
}

const TYPES: Array<{ value: ChartType; label: () => string }> = [
  { value: 'column', label: () => ui('Column') },
  { value: 'bar', label: () => ui('Bar') },
  { value: 'line', label: () => ui('Line') },
  { value: 'area', label: () => ui('Area') },
  { value: 'pie', label: () => ui('Pie') },
  { value: 'doughnut', label: () => ui('Doughnut') },
  { value: 'bubble', label: () => ui('Bubble') },
  { value: 'scatter', label: () => ui('Scatter') },
  { value: 'radar', label: () => ui('Radar') },
]

const LEGENDS = [
  { value: 'auto', label: () => ui('Automatic') },
  { value: 'top', label: () => ui('Top') },
  { value: 'bottom', label: () => ui('Bottom') },
  { value: 'left', label: () => ui('Left') },
  { value: 'right', label: () => ui('Right') },
  { value: 'none', label: () => ui('None') },
] as const

type Stacking = 'none' | 'stacked' | 'percentStacked'

interface Draft {
  type: ChartType
  range: string
  seriesIn: 'columns' | 'rows'
  headers: boolean
  labels: boolean
  title: string
  legend: (typeof LEGENDS)[number]['value']
  xTitle: string
  yTitle: string
  stacking: Stacking
  colors: string[]
}

function draftFor(controller: SheetController, target: ChartTarget): { draft: Draft; spec: ChartSpec | null } {
  const sheetName = controller.bridge.model.sheet(target.sheetId)?.name ?? ''
  const found = target.id ? findChart(controller.bridge, target.id, target.sheetId) : null
  const spec = found?.drawing.chart ?? null
  if (spec) {
    return {
      spec,
      draft: {
        type: spec.type,
        range: spec.source?.range ?? spec.series[0]?.values ?? '',
        seriesIn: spec.source?.seriesIn ?? 'columns',
        headers: spec.source?.headers ?? false,
        labels: spec.source?.labels ?? false,
        title: spec.title?.text ?? '',
        legend: spec.legend?.position ?? 'auto',
        xTitle: (spec.type === 'bar' ? spec.axes?.value : spec.axes?.category)?.title?.text ?? '',
        yTitle: (spec.type === 'bar' ? spec.axes?.category : spec.axes?.value)?.title?.text ?? '',
        stacking: spec.grouping === 'stacked' || spec.grouping === 'percentStacked' ? spec.grouping : 'none',
        colors: spec.series.map((series, index) => series.color ?? spec.colors?.[index] ?? CHART_PALETTE[index % CHART_PALETTE.length]!),
      },
    }
  }
  const selection = controller.selection()
  const range: CellRange = selection?.range ?? { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }
  const values = univerValues(controller.bridge)(sheetName, range) ?? []
  const layout = detectLayout(values)
  const seriesCount = layout.seriesIn === 'columns' ? range.endColumn - range.startColumn + (layout.labels ? 0 : 1) : range.endRow - range.startRow + (layout.labels ? 0 : 1)
  return {
    spec: null,
    draft: {
      type: 'column',
      range: `${quoteSheetName(sheetName)}!${formatRange(range)}`,
      ...layout,
      title: '',
      legend: 'auto',
      xTitle: '',
      yTitle: '',
      stacking: 'none',
      colors: Array.from({ length: Math.max(1, Math.min(256, seriesCount)) }, (_, index) => CHART_PALETTE[index % CHART_PALETTE.length]!),
    },
  }
}

/** The spec a draft describes (null when its range is not a range). */
function specFromDraft(draft: Draft, hostSheet: string, previous: ChartSpec | null): ChartSpec | null {
  const parsed = parseRangeReference(draft.range)
  if (!parsed) return null
  // Imported charts can have non-contiguous series and no rectangular source. Editing
  // presentation alone must preserve every original reference and per-series option.
  const source = previous?.source
  const sameSource = previous && draft.range === (source?.range ?? previous.series[0]?.values) &&
    draft.seriesIn === (source?.seriesIn ?? 'columns') && draft.headers === !!source?.headers && draft.labels === !!source?.labels
  const count = draft.seriesIn === 'rows' ? parsed.range.endRow - parsed.range.startRow : parsed.range.endColumn - parsed.range.startColumn
  if (!sameSource && count >= 256) return null
  const base = sameSource ? { ...previous, type: draft.type } : chartSpecFromRange(parsed.sheet ?? hostSheet, parsed.range, { type: draft.type, seriesIn: draft.seriesIn, headers: draft.headers, labels: draft.labels }, previous ?? undefined)
  if (!base.series.length) return null
  const spec: ChartSpec = { ...base }
  spec.series = base.series.map((series, index) => {
    const next = { ...series, color: draft.colors[index] ?? series.color }
    if (previous && previous.type !== draft.type) {
      // A chart type change applies to every series, including imported combinations.
      delete next.type
      if (draft.type === 'scatter' || draft.type === 'bubble') {
        if (next.categories) next.xValues = next.categories
        delete next.categories
      } else {
        if (next.xValues) next.categories = next.xValues
        delete next.xValues
        delete next.sizes
      }
    }
    return next
  })
  if (draft.title.trim()) spec.title = { text: draft.title.trim() }
  else if (!previous?.title?.ref) delete spec.title
  if (draft.legend === 'auto') delete spec.legend
  else spec.legend = { position: draft.legend }
  const axes: NonNullable<ChartSpec['axes']> = { ...(previous?.axes ?? {}) }
  const horizontal = draft.type === 'bar'
  const category = (horizontal ? draft.yTitle : draft.xTitle).trim()
  const value = (horizontal ? draft.xTitle : draft.yTitle).trim()
  axes.category = { ...axes.category, title: category ? { text: category } : undefined }
  axes.value = { ...axes.value, title: value ? { text: value } : undefined }
  spec.axes = JSON.parse(JSON.stringify(axes)) as NonNullable<ChartSpec['axes']>
  if (draft.stacking === 'none' || !['column', 'bar', 'line', 'area'].includes(draft.type)) delete spec.grouping
  else spec.grouping = draft.stacking
  return spec
}

export function ChartDialog({ controller, target, onClose }: { controller: SheetController; target: ChartTarget | null; onClose: () => void }) {
  const initial = useMemo(() => (target ? draftFor(controller, target) : null), [controller, target])
  const [draft, setDraft] = useState<Draft | null>(initial?.draft ?? null)
  useEffect(() => setDraft(initial?.draft ?? null), [initial])
  if (!target || !draft || !initial) return null
  const hostSheet = controller.bridge.model.sheet(target.sheetId)?.name ?? ''
  const sourceSheet = parseRangeReference(draft.range)?.sheet
  const spec = sourceSheet && !controller.bridge.model.sheetByName(sourceSheet) ? null : specFromDraft(draft, hostSheet, initial.spec)
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft({ ...draft, [key]: value })
  const stackable = draft.type === 'column' || draft.type === 'bar' || draft.type === 'line' || draft.type === 'area'
  const seriesCount = spec?.series.length ?? 0

  const save = () => {
    if (!spec) return
    const model = controller.bridge.localModel
    const sheet = model.sheet(target.sheetId)
    if (!sheet) return
    controller.bridge.cutUndoStep()
    if (target.id) {
      const changed = stableStringify(spec) !== stableStringify(initial.spec)
      sheet.updateDrawing(target.id, changed ? { chart: spec, original: undefined } : { chart: spec })
    } else {
      const selection = controller.selection()
      const range = selection?.range ?? { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }
      const axes = sheet.axes()
      // A selection can be just part of a table. Keep nearby values visible, but don't
      // chase a wide table offscreen or scan an entire column selection.
      const width = 480
      const height = 288
      let col = Math.min(range.endColumn + 1, axes.colCount - 1)
      const lastRow = Math.min(axes.rowCount, range.startRow + Math.ceil(height / Math.max(8, sheet.defaultRowHeight)))
      const lastCol = Math.min(axes.colCount - 1, col + Math.ceil(width / Math.max(40, sheet.defaultColWidth)))
      while (col < lastCol) {
        let row = range.startRow
        while (row < lastRow && !sheet.getCell(row, col, axes)) row++
        if (row === lastRow) break
        col++
      }
      // Stagger repeated inserts so the previous chart's title and drag area stay accessible.
      const occupied = new Set<number>()
      for (const [, drawing] of sheet.drawings()) {
        if (drawing.hidden) continue
        const from = sheet.drawingPosition(drawing, axes)?.from
        if (from?.col === col) occupied.add(from.row)
      }
      let row = range.startRow
      while (occupied.has(row) && row + 2 < axes.rowCount) row += 2
      const anchor = sheet.anchorAt({ type: 'oneCell', from: { row, col, dx: 12, dy: 0 }, width, height })
      sheet.addDrawing({ kind: 'chart', anchor, chart: spec, name: spec.title?.text ?? ui('Chart') })
    }
    controller.bridge.cutUndoStep()
    onClose()
  }

  const remove = () => {
    if (!target.id) return
    controller.bridge.cutUndoStep()
    controller.bridge.localModel.sheet(target.sheetId)?.removeDrawing(target.id)
    controller.bridge.cutUndoStep()
    onClose()
  }

  const field = 'grid gap-1.5'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="chart-dialog"
        onCloseAutoFocus={(event) => {
          // This dialog has no Radix trigger. Return keyboard shortcuts to this grid.
          event.preventDefault()
          controller.focusGrid()
        }}
      >
        <DialogHeader>
          <DialogTitle>{target.id ? ui('Edit chart') : ui('Insert chart')}</DialogTitle>
          <DialogDescription>{ui('Choose the chart type, the data it plots, and how it looks.')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <div className={field}>
              <Label htmlFor="chart-type">{ui('Chart type')}</Label>
              <Select value={draft.type} onValueChange={(value) => {
                const type = value as ChartType
                // For a numeric X/Y selection, use the first column for X by default.
                const range = parseRangeReference(draft.range)?.range
                const hasAxis = range && (draft.seriesIn === 'columns' ? range.endColumn > range.startColumn : range.endRow > range.startRow)
                const labels = !target.id && hasAxis && (type === 'scatter' || type === 'bubble') ? true : draft.labels
                setDraft({ ...draft, type, labels })
              }}>
                <SelectTrigger id="chart-type" aria-label={ui('Chart type')}><SelectValue /></SelectTrigger>
                <SelectContent>{TYPES.map((type) => <SelectItem key={type.value} value={type.value}>{type.label()}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className={field}>
              <Label htmlFor="chart-range">{ui('Data range')}</Label>
              <Input id="chart-range" value={draft.range} onChange={(event) => set('range', event.target.value)} aria-invalid={!spec} spellCheck={false} />
            </div>
          </div>
          {!spec && <p role="alert" className="text-xs text-destructive">{ui('Choose a range with data to plot.')}</p>}
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            <label className="flex items-center gap-2"><Switch checked={draft.seriesIn === 'rows'} onCheckedChange={(rows) => set('seriesIn', rows ? 'rows' : 'columns')} />{ui('Series in rows')}</label>
            <label className="flex items-center gap-2"><Switch checked={draft.headers} onCheckedChange={(value) => set('headers', value)} />{draft.seriesIn === 'columns' ? ui('Use first row as headers') : ui('Use first column as headers')}</label>
            <label className="flex items-center gap-2"><Switch checked={draft.labels} onCheckedChange={(value) => set('labels', value)} />{draft.type === 'scatter' || draft.type === 'bubble'
              ? draft.seriesIn === 'columns' ? ui('Use first column as X values') : ui('Use first row as X values')
              : draft.seriesIn === 'columns' ? ui('Use first column as labels') : ui('Use first row as labels')}</label>
          </div>
          <div className={field}>
            <Label htmlFor="chart-title">{ui('Chart title')}</Label>
            <Input id="chart-title" value={draft.title} onChange={(event) => set('title', event.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className={field}>
              <Label htmlFor="chart-legend">{ui('Legend')}</Label>
              <Select value={draft.legend} onValueChange={(value) => set('legend', value as Draft['legend'])}>
                <SelectTrigger id="chart-legend" aria-label={ui('Legend')}><SelectValue /></SelectTrigger>
                <SelectContent>{LEGENDS.map((legend) => <SelectItem key={legend.value} value={legend.value}>{legend.label()}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {stackable && (
              <div className={field}>
                <Label htmlFor="chart-stacking">{ui('Stacking')}</Label>
                <Select value={draft.stacking} onValueChange={(value) => set('stacking', value as Stacking)}>
                  <SelectTrigger id="chart-stacking" aria-label={ui('Stacking')}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{ui('None')}</SelectItem>
                    <SelectItem value="stacked">{ui('Stacked')}</SelectItem>
                    <SelectItem value="percentStacked">{ui('100% stacked')}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          {draft.type !== 'pie' && draft.type !== 'doughnut' && draft.type !== 'radar' && (
            <div className="grid grid-cols-2 gap-3">
              <div className={field}>
                <Label htmlFor="chart-x-title">{ui('Horizontal axis title')}</Label>
                <Input id="chart-x-title" value={draft.xTitle} onChange={(event) => set('xTitle', event.target.value)} />
              </div>
              <div className={field}>
                <Label htmlFor="chart-y-title">{ui('Vertical axis title')}</Label>
                <Input id="chart-y-title" value={draft.yTitle} onChange={(event) => set('yTitle', event.target.value)} />
              </div>
            </div>
          )}
          {seriesCount > 0 && (
            <div className={field}>
              <span className="text-sm font-medium">{ui('Series colors')}</span>
              <div className="flex max-h-28 flex-wrap gap-2 overflow-auto">
                {Array.from({ length: Math.min(seriesCount, 256) }, (_, index) => {
                  const color = draft.colors[index] ?? CHART_PALETTE[index % CHART_PALETTE.length]!
                  return (
                    <input
                      key={index}
                      type="color"
                      aria-label={ui('Color of series {{n}}', { n: index + 1 })}
                      value={color.length === 7 ? color : '#4472c4'}
                      onChange={(event) => {
                        const colors = [...draft.colors]
                        while (colors.length <= index) colors.push(CHART_PALETTE[colors.length % CHART_PALETTE.length]!)
                        colors[index] = event.target.value.toUpperCase()
                        set('colors', colors)
                      }}
                      className="size-8 cursor-pointer rounded border bg-transparent p-0.5"
                    />
                  )
                })}
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {target.id ? <Button variant="ghost" className="text-destructive" onClick={remove}>{ui('Delete chart')}</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>{ui('Cancel')}</Button>
            <Button onClick={save} disabled={!spec}>{target.id ? ui('Save') : ui('Insert')}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
