/**
 * Charts: a `ChartSpec` (the model's, renderer-independent) made from a range, and drawn as an
 * ECharts option from the sheet's computed values.
 */
import { ui } from '@/i18n/ui'
import type { EChartsCoreOption } from 'echarts/core'
import {
  formatRange,
  parseRangeReference,
  quoteSheetName,
  type CellRange,
  type ChartSeries,
  type ChartSpec,
  type ChartText,
  type ChartType,
} from '@pulpo/office/spreadsheet'

export type ChartValue = number | string | boolean | null

/** Reads a reference (`Sheet1!B2:B9`, or a range of the chart's own sheet) as rows of values. */
export type RefResolver = (ref: string, display?: boolean) => ChartValue[][] | null

/** Excel's default series colors, so imported charts look as they did. */
export const CHART_PALETTE = ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#264478', '#9E480E', '#636363', '#997300']

export interface ChartBuildOptions {
  type: ChartType
  seriesIn?: 'columns' | 'rows'
  /** The first row (columns) or column (rows) names the series. */
  headers?: boolean
  /** The first column (columns) or row (rows) holds category labels. */
  labels?: boolean
}

const isNumber = (value: ChartValue) => typeof value === 'number' || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))

/** Guesses headers and labels like Sheets: text in the first row / column. */
export function detectLayout(values: ChartValue[][]): { headers: boolean; labels: boolean; seriesIn: 'columns' | 'rows' } {
  const first = values[0] ?? []
  const headers = first.slice(1).some((value) => value !== null && value !== '' && !isNumber(value)) || (first.length === 1 && values.length > 1 && !isNumber(first[0] ?? null))
  const labels = values.slice(headers ? 1 : 0).some((row) => row[0] !== null && row[0] !== '' && !isNumber(row[0] ?? null))
  const rows = values.length
  const cols = first.length
  return cols > rows && rows <= 3
    ? { headers: labels, labels: headers, seriesIn: 'rows' }
    : { headers, labels, seriesIn: 'columns' }
}

const cellRef = (sheet: string, range: CellRange) => `${quoteSheetName(sheet)}!${formatRange(range)}`

/** A spec plotting `range` of `sheet`. */
export function chartSpecFromRange(sheet: string, range: CellRange, options: ChartBuildOptions, previous?: ChartSpec): ChartSpec {
  const seriesIn = options.seriesIn ?? 'columns'
  const headers = options.headers ?? false
  const labels = options.labels ?? false
  const series: ChartSeries[] = []
  const byColumns = seriesIn === 'columns'
  const firstData = byColumns ? range.startRow + (headers ? 1 : 0) : range.startColumn + (headers ? 1 : 0)
  const lastData = byColumns ? range.endRow : range.endColumn
  const firstSeries = byColumns ? range.startColumn + (labels ? 1 : 0) : range.startRow + (labels ? 1 : 0)
  const lastSeries = byColumns ? range.endColumn : range.endRow
  const categories = labels && firstData <= lastData
    ? cellRef(sheet, byColumns
      ? { startRow: firstData, endRow: lastData, startColumn: range.startColumn, endColumn: range.startColumn }
      : { startRow: range.startRow, endRow: range.startRow, startColumn: firstData, endColumn: lastData })
    : undefined
  const scatter = options.type === 'scatter' || options.type === 'bubble'
  for (let index = firstSeries; index <= lastSeries && firstData <= lastData; index++) {
    const values = cellRef(sheet, byColumns
      ? { startRow: firstData, endRow: lastData, startColumn: index, endColumn: index }
      : { startRow: index, endRow: index, startColumn: firstData, endColumn: lastData })
    const name: ChartText | undefined = headers
      ? { ref: cellRef(sheet, byColumns ? { startRow: range.startRow, endRow: range.startRow, startColumn: index, endColumn: index } : { startRow: index, endRow: index, startColumn: range.startColumn, endColumn: range.startColumn }) }
      : undefined
    const before = previous?.series[series.length]
    const entry: ChartSeries = { values, ...(name ? { name } : {}) }
    if (scatter) {
      if (categories) entry.xValues = categories
    } else if (categories) entry.categories = categories
    if (before?.color) entry.color = before.color
    series.push(entry)
  }
  return {
    ...(previous ?? {}),
    type: options.type,
    series,
    source: { range: cellRef(sheet, range), seriesIn, headers, labels },
  }
}

export interface ChartTheme {
  text: string
  muted: string
  grid: string
  background: string
  fontFamily: string
}

function flat(rows: ChartValue[][] | null): ChartValue[] {
  return rows ? rows.flat() : []
}

function textOf(text: ChartText | undefined, resolve: RefResolver): string | undefined {
  if (!text) return undefined
  if (text.text !== undefined) return text.text
  if (text.ref) {
    const value = flat(resolve(text.ref, true))[0]
    return value === null || value === undefined ? undefined : String(value)
  }
  return undefined
}

const asNumber = (value: ChartValue | undefined): number | null => {
  if (typeof value === 'number') return value
  if (typeof value === 'boolean') return value ? 1 : 0
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value)
  return null
}

/** The ECharts option for a spec, with the sheet's current values. */
export function chartOption(spec: ChartSpec, resolve: RefResolver, theme: ChartTheme): EChartsCoreOption {
  const palette = spec.colors?.length ? spec.colors : CHART_PALETTE
  const textStyle = { color: theme.text, fontFamily: theme.fontFamily }
  const title = textOf(spec.title, resolve)
  const legendPosition = spec.legend?.position ?? (spec.series.length > 1 || spec.type === 'pie' || spec.type === 'doughnut' ? 'bottom' : 'none')
  const legend = legendPosition === 'none'
    ? { show: false }
    : { show: true, type: 'scroll', textStyle, ...(legendPosition === 'top' ? { top: title ? 28 : 4 } : legendPosition === 'bottom' ? { bottom: 4 } : legendPosition === 'left' ? { left: 4, orient: 'vertical', top: 'middle' } : { right: 4, orient: 'vertical', top: 'middle' }) }
  const base: Record<string, unknown> = {
    backgroundColor: spec.background ?? theme.background,
    color: palette,
    textStyle,
    animation: false,
    title: title ? { text: title, left: 'center', top: 4, textStyle: { ...textStyle, fontSize: 14, fontWeight: 600 } } : { show: false },
    legend,
    tooltip: { renderMode: 'richText', trigger: spec.type === 'pie' || spec.type === 'doughnut' || spec.type === 'scatter' || spec.type === 'bubble' ? 'item' : 'axis', confine: true },
  }
  const names = spec.series.map((series, index) => textOf(series.name, resolve) ?? ui('Series {{n}}', { n: index + 1 }))
  const first = spec.series[0]
  const categories = first?.categories ? flat(resolve(first.categories, true)).map((value) => (value === null ? '' : String(value))) : undefined
  const labelShow = (series: ChartSeries) => Boolean((series.dataLabels ?? spec.dataLabels)?.value)

  if (spec.type === 'pie' || spec.type === 'doughnut') {
    const values = first ? flat(resolve(first.values)) : []
    const hole = spec.type === 'doughnut' ? spec.holeSize ?? 50 : 0
    return {
      ...base,
      series: [{
        type: 'pie',
        name: names[0],
        radius: hole ? [`${hole * 0.7}%`, '70%'] : '70%',
        center: ['50%', legendPosition === 'bottom' ? '48%' : '55%'],
        startAngle: 90 - (spec.firstSliceAngle ?? 0),
        label: { show: Boolean(spec.dataLabels?.value || spec.dataLabels?.percent || spec.dataLabels?.category), color: theme.text, formatter: spec.dataLabels?.percent ? '{d}%' : spec.dataLabels?.category ? '{b}' : '{c}' },
        data: values.map((value, index) => ({
          name: categories?.[index] ?? String(index + 1),
          value: asNumber(value) ?? 0,
          itemStyle: first?.pointColors?.[index] ? { color: first.pointColors[index] } : undefined,
        })),
      }],
    }
  }

  if (spec.type === 'radar') {
    const indicators = (categories ?? flat(resolve(first?.values ?? '')).map((_, i) => String(i + 1))).map((name) => ({ name }))
    const all = spec.series.map((series) => flat(resolve(series.values)).map((value) => asNumber(value) ?? 0))
    const max = all.reduce((max, values) => values.reduce((n, value) => Math.max(n, value), max), 1)
    return {
      ...base,
      radar: { indicator: indicators.map((indicator) => ({ ...indicator, max })), axisName: { color: theme.muted }, splitLine: { lineStyle: { color: theme.grid } }, axisLine: { lineStyle: { color: theme.grid } }, splitArea: { show: false } },
      series: [{ type: 'radar', data: all.map((value, index) => ({ name: names[index], value, itemStyle: spec.series[index]?.color ? { color: spec.series[index]!.color } : undefined })) }],
    }
  }

  const horizontal = spec.type === 'bar'
  const scatter = spec.type === 'scatter' || spec.type === 'bubble'
  const stacked = spec.grouping === 'stacked' || spec.grouping === 'percentStacked'
  const percent = spec.grouping === 'percentStacked'
  const seriesValues = spec.series.map((series) => flat(resolve(series.values)).map(asNumber))
  const totals = percent ? seriesValues[0]?.map((_, i) => seriesValues.reduce((sum, values) => sum + Math.abs(values[i] ?? 0), 0)) ?? [] : []
  const axis = (which: 'category' | 'value') => {
    const config = spec.axes?.[which]
    const name = textOf(config?.title, resolve)
    return {
      show: config?.visible !== false,
      name,
      nameLocation: 'middle',
      nameGap: 28,
      nameMoveOverlap: true,
      nameTextStyle: { color: theme.muted },
      axisLabel: { color: theme.muted, hideOverlap: true },
      axisLine: { lineStyle: { color: theme.grid } },
      splitLine: { show: config?.gridlines ?? which === 'value', lineStyle: { color: theme.grid } },
      inverse: config?.reverse ?? false,
      ...(config?.min !== undefined ? { min: config.min } : {}),
      ...(config?.max !== undefined ? { max: config.max } : percent && which === 'value' ? { max: 100 } : {}),
      ...(config?.majorUnit !== undefined ? { interval: config.majorUnit } : {}),
    }
  }
  const categoryAxis = scatter
    ? { ...axis('category'), type: spec.axes?.category?.logBase ? 'log' : 'value', scale: true }
    : { ...axis('category'), type: 'category', data: categories ?? seriesValues[0]?.map((_, i) => String(i + 1)) ?? [], boundaryGap: spec.type !== 'line' && spec.type !== 'area' }
  const valueAxis = { ...axis('value'), type: spec.axes?.value?.logBase ? 'log' : 'value', scale: scatter }
  const series = spec.series.map((entry, index) => {
    const color = entry.color ?? palette[index % palette.length]
    const values = seriesValues[index] ?? []
    const kind = entry.type ?? spec.type
    const common = { name: names[index], itemStyle: { color }, label: { show: labelShow(entry), color: theme.text, position: horizontal ? 'right' : 'top' } }
    if (scatter) {
      const xs = entry.xValues ? flat(resolve(entry.xValues)).map(asNumber) : values.map((_, i) => i + 1)
      const sizes = entry.sizes ? flat(resolve(entry.sizes)).map(asNumber) : null
      return {
        ...common,
        type: 'scatter',
        data: values.map((value, i) => sizes ? [xs[i] ?? i + 1, value, sizes[i] ?? 1] : [xs[i] ?? i + 1, value]),
        ...(sizes ? { symbolSize: (point: number[]) => Math.max(4, Math.sqrt(Math.abs(point[2] ?? 1)) * 6) } : { symbolSize: entry.marker?.size ?? 8 }),
      }
    }
    const data = percent ? values.map((value, i) => (value === null || !totals[i] ? null : (value / totals[i]!) * 100)) : values
    const line = kind === 'line' || kind === 'area'
    return {
      ...common,
      type: line ? 'line' : 'bar',
      data,
      ...(stacked ? { stack: 'total' } : {}),
      ...(line ? { smooth: Boolean(entry.smooth), showSymbol: entry.marker?.symbol !== 'none', connectNulls: spec.blanks === 'span', lineStyle: { color, width: entry.lineWidth ?? 2 } } : {}),
      ...(kind === 'area' ? { areaStyle: { opacity: stacked ? 0.85 : 0.35 } } : {}),
      ...(entry.secondaryAxis ? { [horizontal ? 'xAxisIndex' : 'yAxisIndex']: 1 } : {}),
    }
  })
  const secondary = spec.series.some((entry) => entry.secondaryAxis)
  const valueAxes = secondary ? [valueAxis, { ...axis('value'), type: 'value', splitLine: { show: false } }] : valueAxis
  const top = (title ? 36 : 12) + (legendPosition === 'top' ? 24 : 0)
  return {
    ...base,
    grid: { left: legendPosition === 'left' ? 110 : 16, right: legendPosition === 'right' ? 110 : 20, top, bottom: legendPosition === 'bottom' ? 36 : 12, outerBoundsMode: 'same', outerBoundsContain: 'all' },
    xAxis: horizontal ? valueAxes : categoryAxis,
    yAxis: horizontal ? categoryAxis : valueAxes,
    series,
  }
}

/** The values of `ref` on `sheets` (by name), via a cell reader; `host` is the chart's sheet. */
export function makeResolver(host: string, read: (sheet: string, range: CellRange, display?: boolean) => ChartValue[][] | null): RefResolver {
  return (ref, display) => {
    const parsed = parseRangeReference(ref)
    if (!parsed) return null
    return read(parsed.sheet ?? host, parsed.range, display)
  }
}
