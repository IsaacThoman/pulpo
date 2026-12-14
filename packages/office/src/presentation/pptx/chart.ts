/**
 * Charts (`c:chartSpace` parts) read into `ChartModel`: plot types, series with the values Office
 * cached in the part, axes, title, legend, and data labels. Enough for a chart library to draw
 * the chart; the part itself (with its embedded workbook) is kept for writing back.
 */
import type { ChartAxis, ChartModel, ChartPlot, ChartSeries, Color } from '../model.js'
import { parseColor, type PartContext } from './drawingml.js'
import { at, findDeep, int, kid, kids, num, type XNode } from './xml.js'

const MAX_POINTS = 10_000
const DEFAULT_MAX_CHART_SERIES = 128
const DEFAULT_MAX_CHART_POINTS = 50_000

export interface ChartParseLimits {
  maxChartSeries?: number
  maxChartPointsPerChart?: number
}

interface PointBudget {
  remaining: number
  truncated: boolean
}

function cachedValues(node: XNode | undefined, budget: PointBudget): string[] {
  const cache = node && (findDeep(node, 'c:strCache') ?? findDeep(node, 'c:numCache') ?? findDeep(node, 'c:multiLvlStrCache'))
  if (!cache) {
    // Literal values (c:strLit / c:numLit).
    const literal = node && (findDeep(node, 'c:strLit') ?? findDeep(node, 'c:numLit'))
    if (!literal) return []
    return readPoints(literal, budget)
  }
  if (cache.n === 'c:multiLvlStrCache') {
    // The innermost level holds the category labels.
    const level = kids(cache, 'c:lvl')[0]
    return level ? readPoints({ ...level, c: [...kids(cache, 'c:ptCount'), ...level.c] }, budget) : []
  }
  return readPoints(cache, budget)
}

function readPoints(cache: XNode, budget: PointBudget): string[] {
  const points = kids(cache, 'c:pt')
  if (points.length === 0) return []
  const declared = Math.max(0, int(kid(cache, 'c:ptCount')?.a.val) ?? points.length)
  const wanted = Math.min(MAX_POINTS, declared)
  const count = Math.min(wanted, Math.max(0, budget.remaining))
  if (count < declared) budget.truncated = true
  budget.remaining -= count
  if (count === 0) return []
  const out = new Array<string>(count).fill('')
  for (const point of points) {
    const index = int(point.a.idx) ?? -1
    if (index >= 0 && index < count) out[index] = kid(point, 'c:v')?.t ?? ''
  }
  return out
}

const numbers = (values: string[]): (number | null)[] => values.map((value) => {
  if (value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
})

function richText(node: XNode | undefined, budget: PointBudget): string | undefined {
  if (!node) return undefined
  const paragraphs = kids(findDeep(node, 'c:rich'), 'a:p')
  if (paragraphs.length) return paragraphs.map((p) => kids(p, 'a:r').map((r) => kid(r, 'a:t')?.t ?? '').join('')).join('\n')
  const cached = cachedValues(kid(node, 'c:tx'), budget)
  return cached.length ? cached.join(' ') : undefined
}

function seriesColor(series: XNode, plotType: string): Color | undefined {
  const spPr = kid(series, 'c:spPr')
  // Lines and scatter series take their colour from the outline.
  if (plotType === 'line' || plotType === 'scatter' || plotType === 'radar') return parseColor(kid(kid(spPr, 'a:ln'), 'a:solidFill')) ?? parseColor(kid(spPr, 'a:solidFill'))
  return parseColor(kid(spPr, 'a:solidFill')) ?? parseColor(kid(kid(spPr, 'a:ln'), 'a:solidFill'))
}

function parseSeries(node: XNode, plotType: string, budget: PointBudget): ChartSeries {
  const catNode = kid(node, 'c:cat')
  const xValNode = kid(node, 'c:xVal')
  const categories = cachedValues(catNode ?? xValNode, budget)
  const series: ChartSeries = {
    name: cachedValues(kid(node, 'c:tx'), budget)[0] ?? '',
    categories,
    values: numbers(cachedValues(kid(node, 'c:val') ?? kid(node, 'c:yVal'), budget)),
  }
  if (xValNode) series.xValues = numbers(catNode ? cachedValues(xValNode, budget) : categories)
  if (kid(node, 'c:bubbleSize')) series.bubbleSizes = numbers(cachedValues(kid(node, 'c:bubbleSize'), budget))
  const color = seriesColor(node, plotType)
  if (color) series.color = color
  for (const point of kids(node, 'c:dPt')) {
    const index = int(kid(point, 'c:idx')?.a.val)
    const pointColor = parseColor(kid(kid(point, 'c:spPr'), 'a:solidFill'))
    if (index !== undefined && pointColor) (series.pointColors ??= {})[index] = pointColor
  }
  const marker = kid(kid(node, 'c:marker'), 'c:symbol')?.a.val
  if (marker) series.marker = marker
  if (kid(node, 'c:smooth')?.a.val === '1') series.smooth = true
  return series
}

const PLOT_TYPES: Record<string, { type: string; threeD?: boolean }> = {
  'c:barChart': { type: 'bar' }, 'c:bar3DChart': { type: 'bar', threeD: true },
  'c:lineChart': { type: 'line' }, 'c:line3DChart': { type: 'line', threeD: true },
  'c:pieChart': { type: 'pie' }, 'c:pie3DChart': { type: 'pie', threeD: true }, 'c:doughnutChart': { type: 'doughnut' }, 'c:ofPieChart': { type: 'ofPie' },
  'c:areaChart': { type: 'area' }, 'c:area3DChart': { type: 'area', threeD: true },
  'c:scatterChart': { type: 'scatter' }, 'c:radarChart': { type: 'radar' }, 'c:bubbleChart': { type: 'bubble' },
  'c:stockChart': { type: 'stock' }, 'c:surfaceChart': { type: 'surface' }, 'c:surface3DChart': { type: 'surface', threeD: true },
}

function parseAxis(node: XNode, budget: PointBudget): ChartAxis {
  const kind = node.n === 'c:catAx' ? 'category' : node.n === 'c:dateAx' ? 'date' : node.n === 'c:serAx' ? 'series' : 'value'
  const axis: ChartAxis = { kind }
  const position = kid(node, 'c:axPos')?.a.val
  if (position === 'b' || position === 'l' || position === 'r' || position === 't') axis.position = position
  const title = richText(kid(node, 'c:title'), budget)
  if (title) axis.title = title
  const scaling = kid(node, 'c:scaling')
  const min = num(kid(scaling, 'c:min')?.a.val)
  const max = num(kid(scaling, 'c:max')?.a.val)
  if (min !== undefined) axis.min = min
  if (max !== undefined) axis.max = max
  if (kid(scaling, 'c:orientation')?.a.val === 'maxMin') axis.reversed = true
  const majorUnit = num(kid(node, 'c:majorUnit')?.a.val)
  if (majorUnit !== undefined) axis.majorUnit = majorUnit
  const format = kid(node, 'c:numFmt')?.a.formatCode
  if (format) axis.numberFormat = format
  if (kid(node, 'c:majorGridlines')) axis.majorGridlines = true
  if (kid(node, 'c:delete')?.a.val === '1') axis.deleted = true
  return axis
}

/** The chart in a chart part, or an empty chart when the part is unreadable. */
export function parseChartPart(root: XNode | null, ctx?: PartContext, limits?: ChartParseLimits): ChartModel {
  const maxSeries = Math.max(0, limits?.maxChartSeries ?? DEFAULT_MAX_CHART_SERIES)
  const budget: PointBudget = { remaining: Math.max(0, limits?.maxChartPointsPerChart ?? DEFAULT_MAX_CHART_POINTS), truncated: false }
  const chart = at(root ?? undefined, 'c:chart')
  const plotArea = kid(chart, 'c:plotArea')
  const plots: ChartPlot[] = []
  let seriesTotal = 0
  let seriesTruncated = false
  for (const node of plotArea?.c ?? []) {
    const kind = PLOT_TYPES[node.n]
    if (!kind) continue
    const rawSeries = kids(node, 'c:ser')
    const allowed = Math.max(0, maxSeries - seriesTotal)
    if (rawSeries.length > allowed) seriesTruncated = true
    const taken = rawSeries.slice(0, allowed)
    seriesTotal += taken.length
    const plot: ChartPlot = { type: kind.type, series: taken.map((series) => parseSeries(series, kind.type, budget)) }
    if (kind.threeD) plot.threeD = true
    const direction = kid(node, 'c:barDir')?.a.val
    if (direction === 'col' || direction === 'bar') plot.barDirection = direction
    const grouping = kid(node, 'c:grouping')?.a.val
    if (grouping) plot.grouping = grouping
    if (kid(node, 'c:varyColors')?.a.val === '1') plot.varyColors = true
    const gap = num(kid(node, 'c:gapWidth')?.a.val)
    if (gap !== undefined) plot.gapWidth = gap
    const overlap = num(kid(node, 'c:overlap')?.a.val)
    if (overlap !== undefined) plot.overlap = overlap
    const hole = num(kid(node, 'c:holeSize')?.a.val)
    if (hole !== undefined) plot.holeSize = hole
    const angle = num(kid(node, 'c:firstSliceAng')?.a.val)
    if (angle !== undefined) plot.firstSliceAngle = angle
    plots.push(plot)
  }
  if (seriesTruncated || budget.truncated) ctx?.report.add('truncated', 1, 'chart')
  const axisNodes = (plotArea?.c ?? []).filter((node) => node.n === 'c:catAx' || node.n === 'c:valAx' || node.n === 'c:dateAx' || node.n === 'c:serAx')
  const model: ChartModel = { plots, axes: axisNodes.map((axis) => parseAxis(axis, budget)) }
  // A plot drawn against a second pair of axes (its axis ids are not the first plot's).
  const firstAxisIds = new Set(kids(plotArea?.c.find((node) => PLOT_TYPES[node.n]), 'c:axId').map((id) => id.a.val))
  let plotIndex = 0
  for (const node of plotArea?.c ?? []) {
    if (!PLOT_TYPES[node.n]) continue
    const ids = kids(node, 'c:axId').map((id) => id.a.val)
    if (plotIndex > 0 && ids.length && ids.some((id) => !firstAxisIds.has(id))) plots[plotIndex]!.secondaryAxis = true
    plotIndex += 1
  }
  const titleNode = kid(chart, 'c:title')
  const title = richText(titleNode, budget)
  if (title) model.title = title
  else if (titleNode && plots.length === 1 && plots[0]!.series.length === 1) model.title = plots[0]!.series[0]!.name || undefined
  if (kid(chart, 'c:autoTitleDeleted')?.a.val === '1') model.autoTitleDeleted = true
  const legend = kid(chart, 'c:legend')
  if (legend) {
    const position = kid(legend, 'c:legendPos')?.a.val
    model.legend = { position: position === 't' || position === 'l' || position === 'r' || position === 'tr' ? position : position === 'b' ? 'b' : 'r' }
    if (kid(legend, 'c:overlay')?.a.val === '1') model.legend.overlay = true
  }
  const labels = (plotArea?.c ?? []).map((node) => kid(node, 'c:dLbls')).find(Boolean)
  if (labels) {
    const on = (tag: string) => kid(labels, tag)?.a.val === '1'
    const dataLabels: NonNullable<ChartModel['dataLabels']> = {}
    if (on('c:showVal')) dataLabels.value = true
    if (on('c:showPercent')) dataLabels.percent = true
    if (on('c:showCatName')) dataLabels.category = true
    if (on('c:showSerName')) dataLabels.series = true
    const position = kid(labels, 'c:dLblPos')?.a.val
    if (position) dataLabels.position = position
    if (Object.keys(dataLabels).length) model.dataLabels = dataLabels
  }
  const style = int(kid(root ?? undefined, 'c:style')?.a.val) ?? int(findDeep(root ?? undefined, 'c14:style')?.a.val)
  if (style !== undefined) model.style = style
  const textSize = int(at(root ?? undefined, 'c:txPr/a:p/a:pPr/a:defRPr')?.a.sz)
  if (textSize !== undefined && textSize > 0) model.textSize = textSize
  return model
}
