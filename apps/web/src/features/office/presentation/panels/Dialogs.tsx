import { useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { ChartModel, ChartPlot } from '@pulpo/office/presentation'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ui, uit } from '@/i18n/ui'
import { ToolbarSelect } from '@/features/office/chrome/Toolbar'
import { CHART_KINDS, chartLabel, type ChartKind } from '../catalog'
import type { DialogState } from '../controller'
import { useController, useDeck, useWorkspace } from '../hooks'
import { shortcutHelp } from '../menus'
import { TableGrid } from '../workspace/pickers'

/** The editor's dialogs, one at a time, from `state.dialog`. */
export function PresentationDialogs() {
  const controller = useController()
  const dialog = useWorkspace((state) => state.dialog)
  const close = () => controller.openDialog(null)
  if (!dialog) return null
  const onOpenChange = (open: boolean) => { if (!open) close() }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      {dialog.kind === 'chart' && <ChartDialog key={dialog.elementId} elementId={dialog.elementId} onClose={close} />}
      {dialog.kind === 'alt' && <AltTextDialog key={dialog.elementId} elementId={dialog.elementId} onClose={close} />}
      {dialog.kind === 'link' && <LinkDialog onClose={close} />}
      {dialog.kind === 'table' && <TableDialog onClose={close} />}
      {dialog.kind === 'shortcuts' && <ShortcutsDialog />}
    </Dialog>
  )
}

export type { DialogState }

/* ------------------------------------------------------------------ chart data */

function chartKindOf(chart: ChartModel): ChartKind {
  const plot = chart.plots[0]
  if (!plot) return 'column'
  if (plot.type === 'bar') return plot.barDirection === 'bar' ? 'bar' : 'column'
  return (CHART_KINDS as readonly string[]).includes(plot.type) ? plot.type as ChartKind : 'column'
}

interface ChartTable {
  categories: string[]
  series: Array<{ name: string; values: string[] }>
}

function tableOf(chart: ChartModel): ChartTable {
  const series = chart.plots.flatMap((plot) => plot.series)
  const categories = series[0]?.categories.length ? series[0].categories : (series[0]?.values ?? []).map((_, index) => String(index + 1))
  return {
    categories: [...categories],
    series: series.map((item) => ({ name: item.name, values: categories.map((_, index) => (item.values[index] ?? '') === '' || item.values[index] === null ? '' : String(item.values[index])) })),
  }
}

function modelOf(base: ChartModel, kind: ChartKind, table: ChartTable, title: string): ChartModel {
  const parse = (value: string) => {
    const number = Number.parseFloat(value.replace(',', '.'))
    return Number.isFinite(number) ? number : null
  }
  const previous = base.plots.flatMap((plot) => plot.series)
  const series = table.series.map((item, index) => ({
    ...(previous[index] ?? {}),
    name: item.name,
    categories: [...table.categories],
    values: item.values.map(parse),
    ...(kind === 'scatter' ? { xValues: table.categories.map((category, at) => parse(category) ?? at + 1) } : {}),
  }))
  const pie = kind === 'pie' || kind === 'doughnut'
  const plot: ChartPlot = {
    type: kind === 'column' ? 'bar' : kind,
    ...(kind === 'column' || kind === 'bar' ? { barDirection: kind === 'column' ? 'col' as const : 'bar' as const, grouping: 'clustered', gapWidth: 219 } : {}),
    ...(kind === 'line' || kind === 'area' ? { grouping: 'standard' } : {}),
    ...(pie ? { varyColors: true } : {}),
    ...(kind === 'doughnut' ? { holeSize: 50 } : {}),
    series: pie ? series.slice(0, 1) : series,
  }
  const axes = pie ? [] : [
    { kind: kind === 'scatter' ? 'value' as const : 'category' as const, position: kind === 'bar' ? 'l' as const : 'b' as const },
    { kind: 'value' as const, position: kind === 'bar' ? 'b' as const : 'l' as const, majorGridlines: true },
  ]
  const { title: _title, autoTitleDeleted: _deleted, ...rest } = base
  return {
    ...rest,
    plots: [plot],
    axes,
    legend: base.legend ?? { position: pie ? 'r' : 'b' },
    ...(title.trim() ? { title: title.trim() } : { autoTitleDeleted: true }),
  }
}

function ChartDialog({ elementId, onClose }: { elementId: string; onClose: () => void }) {
  const controller = useController()
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const element = deck.slides.find((slide) => slide.id === slideId)?.elements.find((item) => item.id === elementId)
  const chart = element?.type === 'chart' ? element.chart : null
  const [kind, setKind] = useState<ChartKind>(() => (chart ? chartKindOf(chart) : 'column'))
  const [title, setTitle] = useState(chart?.title ?? '')
  const [table, setTable] = useState<ChartTable>(() => (chart ? tableOf(chart) : { categories: [], series: [] }))
  if (!chart) return null
  const setCell = (row: number, column: number, value: string) => {
    setTable((current) => ({ ...current, series: current.series.map((item, index) => (index === column ? { ...item, values: item.values.map((cell, at) => (at === row ? value : cell)) } : item)) }))
  }
  const addRow = () => setTable((current) => ({ categories: [...current.categories, uit`Category ${current.categories.length + 1}`], series: current.series.map((item) => ({ ...item, values: [...item.values, ''] })) }))
  const removeRow = () => setTable((current) => current.categories.length <= 1 ? current : ({ categories: current.categories.slice(0, -1), series: current.series.map((item) => ({ ...item, values: item.values.slice(0, -1) })) }))
  const addSeries = () => setTable((current) => ({ ...current, series: [...current.series, { name: uit`Series ${current.series.length + 1}`, values: current.categories.map(() => '') }] }))
  const removeSeries = () => setTable((current) => current.series.length <= 1 ? current : ({ ...current, series: current.series.slice(0, -1) }))
  const save = () => {
    controller.setChart(elementId, modelOf(chart, kind, table, title))
    onClose()
  }
  return (
    <DialogContent className="max-w-2xl" data-chart-dialog="">
      <DialogHeader>
        <DialogTitle>{ui("Edit chart data")}</DialogTitle>
        <DialogDescription>{ui("Change the chart's type, title, and the numbers it shows.")}</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1">
          <Label className="text-xs text-muted-foreground">{ui("Chart type")}</Label>
          <ToolbarSelect label={ui("Chart type")} value={kind} options={CHART_KINDS.map((value) => ({ value, label: chartLabel(value) }))} onChange={(value) => setKind(value as ChartKind)} className="w-full border-input" />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="chart-title" className="text-xs text-muted-foreground">{ui("Title")}</Label>
          <Input id="chart-title" value={title} onChange={(event) => setTitle(event.target.value)} className="h-8" />
        </div>
      </div>
      <div className="max-h-80 overflow-auto rounded-md border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th className="sticky top-0 bg-muted px-1 py-1" />
              {table.series.map((item, column) => (
                <th key={column} className="sticky top-0 bg-muted px-1 py-1">
                  <Input
                    aria-label={uit`Series ${column + 1} name`}
                    value={item.name}
                    onChange={(event) => setTable((current) => ({ ...current, series: current.series.map((entry, index) => (index === column ? { ...entry, name: event.target.value } : entry)) }))}
                    className="h-7 font-medium"
                  />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.categories.map((category, row) => (
              <tr key={row}>
                <td className="px-1 py-0.5">
                  <Input
                    aria-label={uit`Category ${row + 1}`}
                    value={category}
                    onChange={(event) => setTable((current) => ({ ...current, categories: current.categories.map((entry, index) => (index === row ? event.target.value : entry)) }))}
                    className="h-7"
                  />
                </td>
                {table.series.map((item, column) => (
                  <td key={column} className="px-1 py-0.5">
                    <Input aria-label={`${item.name}, ${category}`} inputMode="decimal" value={item.values[row] ?? ''} onChange={(event) => setCell(row, column, event.target.value)} className="h-7 text-right tabular-nums" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={addRow}><Plus />{ui("Category")}</Button>
        <Button size="sm" variant="outline" onClick={removeRow} disabled={table.categories.length <= 1}><Minus />{ui("Category")}</Button>
        <Button size="sm" variant="outline" onClick={addSeries}><Plus />{ui("Series")}</Button>
        <Button size="sm" variant="outline" onClick={removeSeries} disabled={table.series.length <= 1}><Minus />{ui("Series")}</Button>
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{ui("Cancel")}</Button>
        <Button onClick={save} data-chart-save="">{ui("Update chart")}</Button>
      </DialogFooter>
    </DialogContent>
  )
}

/* ------------------------------------------------------------------ alt text */

function AltTextDialog({ elementId, onClose }: { elementId: string; onClose: () => void }) {
  const controller = useController()
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const element = deck.slides.find((slide) => slide.id === slideId)?.elements.find((item) => item.id === elementId)
  const [value, setValue] = useState(element?.descr ?? '')
  const save = () => {
    controller.setAltText(elementId, value)
    onClose()
  }
  return (
    <DialogContent className="max-w-md">
      <DialogHeader>
        <DialogTitle>{ui("Alt text")}</DialogTitle>
        <DialogDescription>{ui("Describe the object for people who use screen readers.")}</DialogDescription>
      </DialogHeader>
      <Textarea aria-label={ui("Description")} value={value} onChange={(event) => setValue(event.target.value)} rows={4} autoFocus />
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{ui("Cancel")}</Button>
        <Button onClick={save}>{ui("Save")}</Button>
      </DialogFooter>
    </DialogContent>
  )
}

/* ------------------------------------------------------------------ link */

function LinkDialog({ onClose }: { onClose: () => void }) {
  const controller = useController()
  const current = useWorkspace((state) => state.textFormat?.link ?? '')
  const [value, setValue] = useState(current)
  const normalized = value.trim() && !/^[a-z][a-z0-9+.-]*:/i.test(value.trim()) ? `https://${value.trim()}` : value.trim()
  const valid = /^(https?:|mailto:)/i.test(normalized)
  const apply = () => {
    if (!valid) return
    controller.setLink(normalized)
    onClose()
  }
  return (
    <DialogContent className="max-w-md">
      <DialogHeader>
        <DialogTitle>{ui("Link")}</DialogTitle>
        <DialogDescription>{ui("Link the selected text to a web page or an email address.")}</DialogDescription>
      </DialogHeader>
      <Input aria-label={ui("Link address")} placeholder="https://" value={value} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') apply() }} autoFocus />
      <DialogFooter>
        {current && <Button variant="ghost" onClick={() => { controller.setLink(null); onClose() }}>{ui("Remove link")}</Button>}
        <Button variant="ghost" onClick={onClose}>{ui("Cancel")}</Button>
        <Button onClick={apply} disabled={!valid}>{ui("Apply")}</Button>
      </DialogFooter>
    </DialogContent>
  )
}

/* ------------------------------------------------------------------ table */

function TableDialog({ onClose }: { onClose: () => void }) {
  const controller = useController()
  return (
    <DialogContent className="w-auto max-w-fit">
      <DialogHeader>
        <DialogTitle>{ui("Insert table")}</DialogTitle>
        <DialogDescription>{ui("Point at the number of rows and columns.")}</DialogDescription>
      </DialogHeader>
      <TableGrid asMenu={false} onPick={(rows, cols) => { onClose(); controller.insertTable(rows, cols) }} />
    </DialogContent>
  )
}

/* ------------------------------------------------------------------ shortcuts */

function ShortcutsDialog() {
  return (
    <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
      <DialogHeader>
        <DialogTitle>{ui("Keyboard shortcuts")}</DialogTitle>
        <DialogDescription>{ui("Keys that work in the presentation editor.")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-6 sm:grid-cols-2">
        {shortcutHelp().map((group) => (
          <section key={group.group} className="flex flex-col gap-1.5">
            <h3 className="text-sm font-medium">{group.group}</h3>
            <dl className="flex flex-col gap-1 text-sm">
              {group.items.map((entry) => (
                <div key={entry.label} className="flex items-baseline justify-between gap-4">
                  <dt className="text-muted-foreground">{entry.label}</dt>
                  <dd className="m-0 shrink-0 font-mono text-xs">{entry.keys}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </DialogContent>
  )
}
