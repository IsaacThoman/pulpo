/**
 * A static SVG drawing of a chart from its cached values: bars and columns (clustered, stacked,
 * percent), lines, areas, pies and doughnuts, and scatter. Thumbnails and previews use it; the
 * editor stage may draw charts with a chart library instead (`RenderOptions.renderChart`).
 */
import type { ChartModel, ChartPlot, ChartSeries, Color } from '../model.js'
import { colorCss, type ColorContext } from './color.js'
import { round } from './paint.js'
import { s, type VNode } from './vnode.js'

export interface ChartDrawContext {
  colors: ColorContext
  fontFamily: string
  /** Text size in pixels. */
  fontSize: number
}

const TEXT = '#595959'
const GRID = '#D9D9D9'

function seriesColor(series: ChartSeries, index: number, ctx: ChartDrawContext, point?: number): string {
  const pointColor = point !== undefined ? series.pointColors?.[point] : undefined
  const color: Color = pointColor ?? series.color ?? { kind: 'scheme', name: `accent${(index % 6) + 1}` }
  return colorCss(color, ctx.colors)
}

function niceStep(range: number): number {
  if (range <= 0 || !Number.isFinite(range)) return 1
  const raw = range / 5
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const residual = raw / magnitude
  return (residual > 5 ? 10 : residual > 2 ? 5 : residual > 1 ? 2 : 1) * magnitude
}

function label(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1e9) return `${round(value / 1e9)}B`
  if (abs >= 1e6) return `${round(value / 1e6)}M`
  if (abs >= 1e4) return `${round(value / 1e3)}K`
  return String(round(value))
}

const text = (x: number, y: number, content: string, ctx: ChartDrawContext, attrs: Record<string, string | number> = {}): VNode =>
  s('text', { x: round(x), y: round(y), 'font-size': round(ctx.fontSize), fill: TEXT, 'font-family': ctx.fontFamily, ...attrs }, [content.slice(0, 80)])

const isPie = (plot: ChartPlot) => plot.type === 'pie' || plot.type === 'doughnut' || plot.type === 'ofPie'

function minOf(values: readonly number[], initial = Infinity): number {
  let out = initial
  for (const value of values) if (value < out) out = value
  return out
}

function maxOf(values: readonly number[], initial = -Infinity): number {
  let out = initial
  for (const value of values) if (value > out) out = value
  return out
}

/** Draws a chart into a `w` × `h` box. */
export function drawChart(chart: ChartModel, w: number, h: number, ctx: ChartDrawContext): VNode[] {
  const nodes: VNode[] = []
  const size = ctx.fontSize
  const plots = chart.plots.filter((plot) => plot.series.length)
  const titleText = chart.autoTitleDeleted ? undefined : chart.title ?? (plots.length === 1 && plots[0]!.series.length === 1 ? plots[0]!.series[0]!.name || undefined : undefined)
  const titleH = titleText ? size * 2 : 0
  if (titleText) nodes.push(text(w / 2, size * 1.5, titleText, ctx, { 'text-anchor': 'middle', 'font-size': round(size * 1.2), 'font-weight': 'bold' }))
  const legendItems: { name: string; color: string }[] = []
  const first = plots[0]
  if (first && (isPie(first) || first.varyColors) && first.series.length === 1) {
    first.series[0]!.categories.forEach((name, i) => legendItems.push({ name, color: seriesColor(first.series[0]!, i, ctx, i) }))
  } else {
    let index = 0
    for (const plot of plots) for (const series of plot.series) legendItems.push({ name: series.name, color: seriesColor(series, index++, ctx) })
  }
  const legend = chart.legend && legendItems.length ? chart.legend.position : undefined
  const side = legend === 'r' || legend === 'l' || legend === 'tr'
  const maxLegendName = legendItems.reduce((longest, item) => Math.max(longest, item.name.length), 0)
  const legendW = side ? Math.min(w * 0.35, maxLegendName * size * 0.6 + size * 2) : 0
  const legendH = legend && !side ? size * 1.8 : 0
  const area = {
    x: 8 + (legend === 'l' ? legendW : 0),
    y: 8 + titleH + (legend === 't' ? legendH : 0),
    w: Math.max(10, w - 16 - legendW),
    h: Math.max(10, h - 16 - titleH - legendH),
  }
  if (!first) return nodes
  if (isPie(first)) drawPie(first, area, ctx, chart, nodes)
  else if (first.type === 'scatter' || first.type === 'bubble') drawScatter(first, area, ctx, nodes)
  else drawCartesian(plots.filter((plot) => !isPie(plot)), area, ctx, chart, nodes)
  if (side) {
    const x = legend === 'l' ? 8 : w - legendW
    const top = h / 2 - (legendItems.length * size * 1.4) / 2
    legendItems.forEach((item, i) => {
      const y = top + i * size * 1.4
      nodes.push(s('rect', { x: round(x), y: round(y + size * 0.2), width: round(size * 0.6), height: round(size * 0.6), fill: item.color }))
      nodes.push(text(x + size, y + size * 0.8, item.name, ctx))
    })
  } else if (legend) {
    const widths = legendItems.map((item) => item.name.length * size * 0.55 + size * 1.6)
    let x = w / 2 - widths.reduce((sum, width) => sum + width, 0) / 2
    const y = legend === 't' ? 8 + titleH : h - legendH
    legendItems.forEach((item, i) => {
      nodes.push(s('rect', { x: round(x), y: round(y + size * 0.35), width: round(size * 0.6), height: round(size * 0.6), fill: item.color }))
      nodes.push(text(x + size, y + size * 0.95, item.name, ctx))
      x += widths[i]!
    })
  }
  return nodes
}

function drawPie(plot: ChartPlot, area: { x: number; y: number; w: number; h: number }, ctx: ChartDrawContext, chart: ChartModel, nodes: VNode[]): void {
  const series = plot.series[0]!
  const values = series.values.map((value) => Math.max(0, value ?? 0))
  const total = values.reduce((sum, value) => sum + value, 0) || 1
  const cx = area.x + area.w / 2
  const cy = area.y + area.h / 2
  const r = Math.min(area.w, area.h) / 2
  let a0 = (((plot.firstSliceAngle ?? 0) - 90) * Math.PI) / 180
  values.forEach((value, i) => {
    const a1 = a0 + (value / total) * Math.PI * 2
    const large = a1 - a0 > Math.PI ? 1 : 0
    const d = value >= total
      ? `M${round(cx - r)} ${round(cy)}a${round(r)} ${round(r)} 0 1 0 ${round(2 * r)} 0a${round(r)} ${round(r)} 0 1 0 ${round(-2 * r)} 0Z`
      : `M${round(cx)} ${round(cy)}L${round(cx + r * Math.cos(a0))} ${round(cy + r * Math.sin(a0))}A${round(r)} ${round(r)} 0 ${large} 1 ${round(cx + r * Math.cos(a1))} ${round(cy + r * Math.sin(a1))}Z`
    nodes.push(s('path', { d, fill: seriesColor(series, i, ctx, i), stroke: '#FFFFFF', 'stroke-width': 1 }))
    if (chart.dataLabels?.value || chart.dataLabels?.percent) {
      const mid = (a0 + a1) / 2
      const content = chart.dataLabels.percent ? `${Math.round((value / total) * 100)}%` : label(value)
      nodes.push(text(cx + r * 0.65 * Math.cos(mid), cy + r * 0.65 * Math.sin(mid) + ctx.fontSize * 0.35, content, ctx, { 'text-anchor': 'middle' }))
    }
    a0 = a1
  })
  if (plot.type === 'doughnut') nodes.push(s('circle', { cx: round(cx), cy: round(cy), r: round((r * (plot.holeSize ?? 50)) / 100), fill: '#FFFFFF' }))
}

function drawScatter(plot: ChartPlot, area: { x: number; y: number; w: number; h: number }, ctx: ChartDrawContext, nodes: VNode[]): void {
  const xs = plot.series.flatMap((series) => (series.xValues ?? series.values.map((_, i) => i + 1)).filter((v): v is number => v !== null))
  const ys = plot.series.flatMap((series) => series.values.filter((v): v is number => v !== null))
  if (!xs.length || !ys.length) return
  const [xMin, xMax] = [minOf(xs), maxOf(xs)]
  const [yMin, yMax] = [minOf(ys, 0), maxOf(ys)]
  const plotX = area.x + ctx.fontSize * 3
  const plotW = area.w - ctx.fontSize * 3 - 4
  const plotH = area.h - ctx.fontSize * 1.6
  const xOf = (v: number) => plotX + ((v - xMin) / (xMax - xMin || 1)) * plotW
  const yOf = (v: number) => area.y + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH
  nodes.push(s('line', { x1: plotX, x2: round(plotX + plotW), y1: round(yOf(yMin)), y2: round(yOf(yMin)), stroke: GRID }))
  plot.series.forEach((series, si) => {
    const color = seriesColor(series, si, ctx)
    series.values.forEach((value, i) => {
      const x = series.xValues?.[i] ?? i + 1
      if (value === null || x === null) return
      nodes.push(s('circle', { cx: round(xOf(x)), cy: round(yOf(value)), r: 3.5, fill: color }))
    })
  })
}

function drawCartesian(plots: ChartPlot[], area: { x: number; y: number; w: number; h: number }, ctx: ChartDrawContext, chart: ChartModel, nodes: VNode[]): void {
  const categories = plots[0]?.series[0]?.categories ?? []
  let count = Math.max(1, categories.length)
  for (const plot of plots) for (const series of plot.series) if (series.values.length > count) count = series.values.length
  const stackedTotals = (plot: ChartPlot) => Array.from({ length: count }, (_, i) => plot.series.reduce((sum, series) => sum + Math.max(0, series.values[i] ?? 0), 0))
  const values: number[] = [0]
  for (const plot of plots) {
    if (plot.grouping === 'percentStacked') values.push(100)
    else if (plot.grouping === 'stacked') values.push(...stackedTotals(plot))
    else for (const series of plot.series) for (const value of series.values) if (value !== null && Number.isFinite(value)) values.push(value)
  }
  const valueAxis = chart.axes.find((axis) => axis.kind === 'value')
  let min = valueAxis?.min ?? minOf(values)
  let max = valueAxis?.max ?? maxOf(values)
  const step = valueAxis?.majorUnit !== undefined && Number.isFinite(valueAxis.majorUnit) && valueAxis.majorUnit > 0
    ? valueAxis.majorUnit
    : niceStep(max - min)
  if (valueAxis?.min === undefined) min = Math.floor(min / step) * step
  // Like Office, leave a step of headroom when the largest value sits on a gridline.
  if (valueAxis?.max === undefined) max = (Math.floor(max / step) + 1) * step
  const horizontal = plots[0]?.type === 'bar' && plots[0].barDirection === 'bar'
  const size = ctx.fontSize
  const labelW = horizontal ? Math.min(size * 8, area.w * 0.3) : Math.max(...[min, max].map((v) => label(v).length)) * size * 0.6 + size * 0.6
  const plotX = area.x + labelW
  const plotW = area.w - labelW - 4
  const plotH = area.h - size * 1.6
  const scale = (v: number) => (v - min) / (max - min || 1)
  const valuePos = (v: number) => (horizontal ? plotX + scale(v) * plotW : area.y + plotH - scale(v) * plotH)
  for (let v = min, n = 0; v <= max + step / 2 && n < 50; v += step, n += 1) {
    const p = valuePos(v)
    if (horizontal) {
      nodes.push(s('line', { x1: round(p), x2: round(p), y1: area.y, y2: round(area.y + plotH), stroke: GRID }))
      nodes.push(text(p, area.y + plotH + size * 1.2, label(v), ctx, { 'text-anchor': 'middle' }))
    } else {
      nodes.push(s('line', { x1: round(plotX), x2: round(plotX + plotW), y1: round(p), y2: round(p), stroke: GRID }))
      nodes.push(text(plotX - size * 0.4, p + size * 0.35, label(v), ctx, { 'text-anchor': 'end' }))
    }
  }
  const band = (horizontal ? plotH : plotW) / count
  const bandStart = (i: number) => (horizontal ? area.y + band * i : plotX + band * i)
  categories.forEach((category, i) => {
    if (horizontal) nodes.push(text(plotX - size * 0.4, bandStart(i) + band / 2 + size * 0.35, category, ctx, { 'text-anchor': 'end' }))
    else nodes.push(text(bandStart(i) + band / 2, area.y + plotH + size * 1.2, category, ctx, { 'text-anchor': 'middle' }))
  })
  let seriesIndex = 0
  for (const plot of plots) {
    const offset = seriesIndex
    seriesIndex += plot.series.length
    if (plot.type === 'bar') {
      const stacked = plot.grouping === 'stacked' || plot.grouping === 'percentStacked'
      const gap = (plot.gapWidth ?? 150) / 100
      const groupW = band / (1 + gap)
      const barW = stacked ? groupW : groupW / plot.series.length
      const totals = stackedTotals(plot)
      const base = Array.from({ length: count }, () => 0)
      plot.series.forEach((series, si) => {
        series.values.forEach((raw, i) => {
          if (raw === null) return
          let value = raw
          if (plot.grouping === 'percentStacked') value = totals[i] ? (Math.max(0, raw) / totals[i]!) * 100 : 0
          const from = stacked ? base[i]! : Math.max(min, Math.min(0, max))
          const to = stacked ? from + value : value
          if (stacked) base[i] = to
          const a = valuePos(from)
          const b = valuePos(to)
          const along = bandStart(i) + (band - groupW) / 2 + (stacked ? 0 : barW * si)
          const color = seriesColor(series, offset + si, ctx, plot.varyColors ? i : undefined)
          nodes.push(horizontal
            ? s('rect', { x: round(Math.min(a, b)), y: round(along), width: round(Math.abs(b - a)), height: round(barW), fill: color })
            : s('rect', { x: round(along), y: round(Math.min(a, b)), width: round(barW), height: round(Math.abs(b - a)), fill: color }))
        })
      })
    } else if (plot.type === 'line' || plot.type === 'area' || plot.type === 'radar') {
      const base = Array.from({ length: count }, () => 0)
      plot.series.forEach((series, si) => {
        const color = seriesColor(series, offset + si, ctx)
        const points: [number, number][] = []
        series.values.forEach((value, i) => {
          if (value === null) return
          const stacked = plot.grouping === 'stacked' ? (base[i] = base[i]! + value) : value
          points.push([bandStart(i) + band / 2, valuePos(stacked)])
        })
        if (!points.length) return
        const list = points.map(([x, y]) => `${round(x)},${round(y)}`).join(' ')
        if (plot.type === 'area') {
          const zero = valuePos(Math.max(min, 0))
          nodes.push(s('polygon', { points: `${round(points[0]![0])},${round(zero)} ${list} ${round(points[points.length - 1]![0])},${round(zero)}`, fill: color, 'fill-opacity': 0.85 }))
        } else {
          nodes.push(s('polyline', { points: list, fill: 'none', stroke: color, 'stroke-width': 2.25, 'stroke-linejoin': 'round' }))
        }
      })
    }
  }
}
