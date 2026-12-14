/**
 * Charts: DrawingML chart parts (`c:chartSpace`) read into the renderer-independent `ChartSpec`,
 * and written back from it.
 *
 * Reading keeps what the model describes: type and grouping, series references, titles, legend,
 * axes (scale, number format, gridlines), data labels, colours, markers, smoothing, trend lines.
 * The imported part itself is kept as an asset (see `ChartOriginal`) and written back while the
 * spec is unchanged, so formatting the model does not describe survives a round trip.
 *
 * Writing follows the schema's element order exactly: Excel refuses (and offers to "repair") a
 * chart whose elements are out of order.
 */
import { escapeXmlAttribute, escapeXmlText, XML_DECLARATION } from '../../ooxml/xml.js'
import { sha256Hex, stableStringify } from '../hash.js'
import type {
  ChartAxis,
  ChartDataLabels,
  ChartSeries,
  ChartSpec,
  ChartText,
  ChartType,
} from '../types.js'
import { drawingColor, safeHexColor, type Theme } from './colors.js'
import { child, children, descendants, numAttr, type XNode } from './xml.js'

export const CHART_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
export const DRAWINGML_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main'
export const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** The hash an imported chart's spec is compared with on export. */
export function chartSpecHash(spec: ChartSpec): string {
  return sha256Hex(stableStringify(spec)).slice(0, 32)
}

export interface ChartRead {
  spec: ChartSpec
  /** The part was a 3-D chart, shown flat. */
  flattened: boolean
  /** The part's kind has no exact model equivalent (stock, surface, bar-of-pie). */
  approximated: boolean
}

const GROUPS: Record<string, { type: ChartType; threeD?: boolean; approximate?: boolean }> = {
  'c:barChart': { type: 'column' },
  'c:bar3DChart': { type: 'column', threeD: true },
  'c:lineChart': { type: 'line' },
  'c:line3DChart': { type: 'line', threeD: true },
  'c:areaChart': { type: 'area' },
  'c:area3DChart': { type: 'area', threeD: true },
  'c:pieChart': { type: 'pie' },
  'c:pie3DChart': { type: 'pie', threeD: true },
  'c:ofPieChart': { type: 'pie', approximate: true },
  'c:doughnutChart': { type: 'doughnut' },
  'c:scatterChart': { type: 'scatter' },
  'c:radarChart': { type: 'radar' },
  'c:bubbleChart': { type: 'bubble' },
  'c:stockChart': { type: 'line', approximate: true },
  'c:surfaceChart': { type: 'area', approximate: true },
  'c:surface3DChart': { type: 'area', threeD: true, approximate: true },
}

const val = (node: XNode | null | undefined) => node?.attrs.val

/** Plain text of a rich text body (`c:rich`): paragraphs joined by line breaks. */
function richText(node: XNode | null): string {
  if (!node) return ''
  return children(node, 'a:p').map((paragraph) => descendants(paragraph, 'a:t').map((item) => item.text).join('')).join('\n')
}

function readText(node: XNode | null): ChartText | undefined {
  if (!node) return undefined
  const tx = child(node, 'c:tx')
  const ref = child(child(tx, 'c:strRef'), 'c:f')?.text.trim()
  // A quoted string is text written as a formula (LibreOffice does this).
  const quoted = ref ? /^"((?:[^"]|"")*)"$/.exec(ref) : null
  if (quoted) return { text: quoted[1]!.replace(/""/g, '"') }
  if (ref) return { ref }
  const rich = child(tx, 'c:rich')
  if (rich) return { text: richText(rich) }
  const literal = child(tx, 'c:v')?.text
  return literal !== undefined ? { text: literal } : undefined
}

/** A data reference's formula (`c:strRef`, `c:numRef`, `c:multiLvlStrRef`); undefined for literals. */
function dataRef(node: XNode | null): string | undefined {
  if (!node) return undefined
  for (const kind of ['c:numRef', 'c:strRef', 'c:multiLvlStrRef']) {
    const formula = child(child(node, kind), 'c:f')?.text.trim()
    if (formula) return formula.replace(/^=/, '')
  }
  return undefined
}

function readLabels(node: XNode | null): ChartDataLabels | undefined {
  if (!node || child(node, 'c:delete') && val(child(node, 'c:delete')) !== '0') return undefined
  const on = (tag: string) => val(child(node, tag)) === '1' || val(child(node, tag)) === 'true'
  const labels: ChartDataLabels = {}
  if (on('c:showVal')) labels.value = true
  if (on('c:showCatName')) labels.category = true
  if (on('c:showSerName')) labels.series = true
  if (on('c:showPercent')) labels.percent = true
  const position = val(child(node, 'c:dLblPos'))
  const positions: Record<string, ChartDataLabels['position']> = { ctr: 'center', inEnd: 'insideEnd', inBase: 'insideBase', outEnd: 'outsideEnd', l: 'left', r: 'right', t: 'top', b: 'bottom', bestFit: 'bestFit' }
  if (position && positions[position]) labels.position = positions[position]
  const format = child(node, 'c:numFmt')
  if (format?.attrs.formatCode && format.attrs.sourceLinked !== '1') labels.numFmt = format.attrs.formatCode
  return Object.keys(labels).length && (labels.value || labels.category || labels.series || labels.percent) ? labels : undefined
}

const SYMBOLS = new Set(['none', 'circle', 'square', 'diamond', 'triangle', 'x', 'star', 'dash', 'dot', 'plus'])

function fillColor(spPr: XNode | null, theme: Theme): string | undefined {
  return drawingColor(child(spPr, 'a:solidFill'), theme) ?? drawingColor(child(child(child(spPr, 'a:gradFill'), 'a:gsLst'), 'a:gs'), theme)
}

function readSeries(node: XNode, type: ChartType, theme: Theme): ChartSeries | null {
  const scatter = type === 'scatter' || type === 'bubble'
  const values = dataRef(child(node, scatter ? 'c:yVal' : 'c:val'))
  if (!values) return null
  const series: ChartSeries = { values }
  const name = readText(node)
  if (name) series.name = name
  const categories = scatter ? undefined : dataRef(child(node, 'c:cat'))
  if (categories) series.categories = categories
  if (scatter) {
    const x = dataRef(child(node, 'c:xVal'))
    if (x) series.xValues = x
  }
  if (type === 'bubble') {
    const sizes = dataRef(child(node, 'c:bubbleSize'))
    if (sizes) series.sizes = sizes
  }
  const spPr = child(node, 'c:spPr')
  const line = child(spPr, 'a:ln')
  const lineLike = type === 'line' || type === 'scatter' || type === 'radar'
  const color = lineLike ? drawingColor(child(line, 'a:solidFill'), theme) ?? fillColor(spPr, theme) : fillColor(spPr, theme)
  if (color) series.color = color
  const width = numAttr(line, 'w')
  if (lineLike && width) series.lineWidth = Math.round(width / 12_700 * 100) / 100
  const points: Record<number, string> = {}
  for (const point of children(node, 'c:dPt')) {
    const index = numAttr(child(point, 'c:idx'))
    const pointColor = fillColor(child(point, 'c:spPr'), theme)
    if (index !== undefined && pointColor) points[index] = pointColor
  }
  if (Object.keys(points).length) series.pointColors = points
  const marker = child(node, 'c:marker')
  if (marker) {
    const symbol = val(child(marker, 'c:symbol'))
    const size = numAttr(child(marker, 'c:size'))
    const out: NonNullable<ChartSeries['marker']> = {}
    if (symbol && SYMBOLS.has(symbol)) out.symbol = symbol as NonNullable<ChartSeries['marker']>['symbol']
    if (size) out.size = size
    if (Object.keys(out).length) series.marker = out
  }
  if (val(child(node, 'c:smooth')) === '1') series.smooth = true
  const labels = readLabels(child(node, 'c:dLbls'))
  if (labels) series.dataLabels = labels
  const trend = child(node, 'c:trendline')
  if (trend) {
    const kind = val(child(trend, 'c:trendlineType'))
    const kinds: Record<string, NonNullable<ChartSeries['trendline']>['type']> = { linear: 'linear', exp: 'exponential', log: 'logarithmic', poly: 'polynomial', power: 'power', movingAvg: 'movingAverage' }
    if (kind && kinds[kind]) {
      series.trendline = { type: kinds[kind] }
      const order = numAttr(child(trend, 'c:order'))
      if (order) series.trendline.order = order
      const period = numAttr(child(trend, 'c:period'))
      if (period) series.trendline.period = period
    }
  }
  return series
}

function readAxis(node: XNode | null): ChartAxis | undefined {
  if (!node) return undefined
  const axis: ChartAxis = {}
  const title = readText(child(node, 'c:title'))
  if (title) axis.title = title
  else if (child(node, 'c:title')) axis.title = { text: '' }
  if (val(child(node, 'c:delete')) === '1') axis.visible = false
  const scaling = child(node, 'c:scaling')
  const min = numAttr(child(scaling, 'c:min'))
  if (min !== undefined) axis.min = min
  const max = numAttr(child(scaling, 'c:max'))
  if (max !== undefined) axis.max = max
  const log = numAttr(child(scaling, 'c:logBase'))
  if (log) axis.logBase = log
  if (val(child(scaling, 'c:orientation')) === 'maxMin') axis.reverse = true
  const major = numAttr(child(node, 'c:majorUnit'))
  if (major) axis.majorUnit = major
  const minor = numAttr(child(node, 'c:minorUnit'))
  if (minor) axis.minorUnit = minor
  const format = child(node, 'c:numFmt')
  if (format?.attrs.formatCode && format.attrs.sourceLinked !== '1' && format.attrs.formatCode !== 'General') axis.numFmt = format.attrs.formatCode
  if (child(node, 'c:majorGridlines')) axis.gridlines = true
  if (child(node, 'c:minorGridlines')) axis.minorGridlines = true
  const positions: Record<string, ChartAxis['position']> = { b: 'bottom', t: 'top', l: 'left', r: 'right' }
  const position = positions[val(child(node, 'c:axPos')) ?? '']
  if (position) axis.position = position
  return axis
}

/**
 * A chart part's spec, or null when it has no series the model can describe (every series uses
 * literal data, or the plot area is empty).
 */
export function readChart(root: XNode, theme: Theme): ChartRead | null {
  const chart = child(root, 'c:chart')
  const plot = child(chart, 'c:plotArea')
  if (!plot) return null
  const groups = plot.children.filter((item) => GROUPS[item.name])
  if (!groups.length) return null
  let flattened = false
  let approximated = false
  const axes = new Map<string, XNode>()
  for (const item of plot.children) {
    if (['c:catAx', 'c:valAx', 'c:dateAx', 'c:serAx'].includes(item.name)) {
      const id = val(child(item, 'c:axId'))
      if (id) axes.set(id, item)
    }
  }
  const typeOf = (group: XNode): ChartType => {
    const info = GROUPS[group.name]!
    if (info.threeD) flattened = true
    if (info.approximate) approximated = true
    if (info.type === 'column' && val(child(group, 'c:barDir')) === 'bar') return 'bar'
    return info.type
  }
  const first = groups[0]!
  const type = typeOf(first)
  const spec: ChartSpec = { type, series: [] }
  const grouping = val(child(first, 'c:grouping'))
  if (grouping === 'stacked' || grouping === 'percentStacked' || grouping === 'clustered' || grouping === 'standard') {
    if (!(grouping === 'clustered' && (type === 'column' || type === 'bar')) && !(grouping === 'standard' && type !== 'column' && type !== 'bar')) spec.grouping = grouping
  }
  // The value axis of the first group decides which axis is primary.
  const axisIds = (group: XNode) => children(group, 'c:axId').map((item) => val(item) ?? '')
  const valueAxisOf = (group: XNode) => axisIds(group).find((id) => axes.get(id)?.name === 'c:valAx' && (type === 'scatter' || type === 'bubble' ? ['l', 'r'].includes(val(child(axes.get(id)!, 'c:axPos')) ?? '') : true))
  const primaryValueAxis = valueAxisOf(first)
  for (const group of groups) {
    const groupType = typeOf(group)
    const secondary = groupType !== 'pie' && groupType !== 'doughnut' && group !== first && valueAxisOf(group) !== primaryValueAxis
    for (const node of children(group, 'c:ser')) {
      const series = readSeries(node, groupType, theme)
      if (!series) continue
      if (groupType !== type) series.type = groupType
      if (secondary) series.secondaryAxis = true
      if (groupType === 'scatter' && !series.marker && val(child(group, 'c:scatterStyle')) === 'lineMarker' && !series.smooth) { /* default markers */ }
      spec.series.push(series)
    }
  }
  if (!spec.series.length) return null

  const title = child(chart, 'c:title')
  const autoDeleted = val(child(chart, 'c:autoTitleDeleted')) === '1'
  if (title) {
    const text = readText(title)
    if (text) spec.title = text
    else if (spec.series.length === 1 && spec.series[0]!.name) spec.title = { ...spec.series[0]!.name }
  } else if (!autoDeleted && spec.series.length === 1 && spec.series[0]!.name && (type === 'pie' || type === 'doughnut')) {
    // Excel titles a single-series pie with the series name unless the title was deleted.
    spec.title = { ...spec.series[0]!.name }
  }
  const legend = child(chart, 'c:legend')
  if (!legend) spec.legend = { position: 'none' }
  else {
    const positions: Record<string, 'top' | 'bottom' | 'left' | 'right'> = { t: 'top', b: 'bottom', l: 'left', r: 'right', tr: 'right' }
    spec.legend = { position: positions[val(child(legend, 'c:legendPos')) ?? 'r'] ?? 'right' }
  }
  if (type !== 'pie' && type !== 'doughnut') {
    const ids = axisIds(first)
    const firstAxes = ids.map((id) => axes.get(id)).filter((node): node is XNode => node !== undefined)
    const scatter = type === 'scatter' || type === 'bubble'
    const category = scatter ? firstAxes.find((node) => node.name === 'c:valAx' && ['b', 't'].includes(val(child(node, 'c:axPos')) ?? '')) : firstAxes.find((node) => node.name !== 'c:valAx')
    const value = firstAxes.find((node) => node !== category && node.name === 'c:valAx')
    const out: NonNullable<ChartSpec['axes']> = {}
    const categoryAxis = readAxis(category ?? null)
    if (categoryAxis && Object.keys(categoryAxis).length) out.category = categoryAxis
    const valueAxis = readAxis(value ?? null)
    if (valueAxis && Object.keys(valueAxis).length) out.value = valueAxis
    const secondaryGroup = groups.find((group) => group !== first && valueAxisOf(group) !== primaryValueAxis)
    const secondaryId = secondaryGroup ? valueAxisOf(secondaryGroup) : undefined
    const secondary = secondaryId ? readAxis(axes.get(secondaryId) ?? null) : undefined
    if (secondary && Object.keys(secondary).length) out.secondaryValue = secondary
    if (Object.keys(out).length) spec.axes = out
  }
  const labels = readLabels(child(first, 'c:dLbls'))
  if (labels) spec.dataLabels = labels
  if (val(child(first, 'c:varyColors')) === '1' && (type === 'pie' || type === 'doughnut')) spec.varyColors = true
  const hole = numAttr(child(first, 'c:holeSize'))
  if (type === 'doughnut' && hole) spec.holeSize = hole
  const angle = numAttr(child(first, 'c:firstSliceAng'))
  if (angle) spec.firstSliceAngle = angle
  const blanks = val(child(chart, 'c:dispBlanksAs'))
  if (blanks === 'zero' || blanks === 'span') spec.blanks = blanks
  const background = fillColor(child(root, 'c:spPr'), theme)
  if (background && background !== '#FFFFFF') spec.background = background
  return { spec, flattened, approximated }
}

// Writing ---------------------------------------------------------------------------------------

/** Cached values for a reference (what viewers that do not calculate show). */
export interface ChartData {
  values: Array<string | number | null>
  numeric: boolean
}

export type ChartDataLookup = (ref: string) => ChartData | null

const esc = escapeXmlText
const v = (tag: string, value: string | number | boolean) => `<c:${tag} val="${typeof value === 'boolean' ? (value ? 1 : 0) : escapeXmlAttribute(String(value))}"/>`

function srgb(color: string): string {
  const hex = safeHexColor(color) ?? '000000'
  return `<a:srgbClr val="${hex}"/>`
}

function textBody(text: string, size?: number, bold?: boolean): string {
  const sz = typeof size === 'number' && Number.isFinite(size) && size > 0 ? ` sz="${Math.round(size * 100)}"` : ''
  const b = bold === undefined ? '' : ` b="${bold ? 1 : 0}"`
  const paragraphs = text.split('\n').map((line) => `<a:p><a:pPr><a:defRPr${sz}${b}/></a:pPr><a:r><a:rPr lang="en-US"${sz}${b}/><a:t>${esc(line)}</a:t></a:r></a:p>`)
  return `<c:rich><a:bodyPr/><a:lstStyle/>${paragraphs.join('')}</c:rich>`
}

function cache(tag: 'c:strCache' | 'c:numCache', data: ChartData | null, numFmt = 'General'): string {
  if (!data) return ''
  const points = data.values.map((value, index) => value === null || value === '' ? '' : `<c:pt idx="${index}"><c:v>${esc(String(value))}</c:v></c:pt>`).join('')
  return `<${tag}>${tag === 'c:numCache' ? `<c:formatCode>${esc(numFmt)}</c:formatCode>` : ''}<c:ptCount val="${data.values.length}"/>${points}</${tag}>`
}

function textXml(text: ChartText | undefined, lookup: ChartDataLookup, size?: number, bold?: boolean): string {
  if (!text) return ''
  if (text.ref) {
    const data = lookup(text.ref)
    return `<c:tx><c:strRef><c:f>${esc(text.ref)}</c:f>${data ? cache('c:strCache', { values: data.values.slice(0, 1).map((item) => item === null ? '' : String(item)), numeric: false }) : ''}</c:strRef></c:tx>`
  }
  return `<c:tx>${textBody(text.text ?? '', size, bold)}</c:tx>`
}

function titleXml(text: ChartText | undefined, lookup: ChartDataLookup, size: number): string {
  if (!text) return ''
  return `<c:title>${textXml(text, lookup, size, true)}<c:overlay val="${text.overlay ? 1 : 0}"/></c:title>`
}

function seriesTx(series: ChartSeries, lookup: ChartDataLookup): string {
  if (!series.name) return ''
  if (series.name.ref) return textXml(series.name, lookup)
  return `<c:tx><c:v>${esc(series.name.text ?? '')}</c:v></c:tx>`
}

function dataXml(tag: string, ref: string | undefined, lookup: ChartDataLookup, preferNumbers: boolean): string {
  if (!ref) return ''
  const data = lookup(ref)
  const numeric = data ? data.numeric : preferNumbers
  if (numeric) return `<c:${tag}><c:numRef><c:f>${esc(ref)}</c:f>${cache('c:numCache', data)}</c:numRef></c:${tag}>`
  return `<c:${tag}><c:strRef><c:f>${esc(ref)}</c:f>${cache('c:strCache', data ? { values: data.values.map((item) => item === null ? null : String(item)), numeric: false } : null)}</c:strRef></c:${tag}>`
}

const LABEL_POSITIONS: Record<NonNullable<ChartDataLabels['position']>, string> = {
  center: 'ctr', insideEnd: 'inEnd', insideBase: 'inBase', outsideEnd: 'outEnd', left: 'l', right: 'r', top: 't', bottom: 'b', bestFit: 'bestFit',
}

function labelsXml(labels: ChartDataLabels | undefined, type: ChartType): string {
  if (!labels) return ''
  // Only some positions are valid for each kind of chart; others make Excel repair the file.
  const allowed: Record<string, readonly string[]> = {
    column: ['ctr', 'inEnd', 'inBase', 'outEnd'], bar: ['ctr', 'inEnd', 'inBase', 'outEnd'],
    line: ['ctr', 'l', 'r', 't', 'b'], scatter: ['ctr', 'l', 'r', 't', 'b'], bubble: ['ctr', 'l', 'r', 't', 'b'],
    pie: ['ctr', 'inEnd', 'outEnd', 'bestFit'], area: [], doughnut: [], radar: [],
  }
  const position = labels.position ? LABEL_POSITIONS[labels.position] : undefined
  return '<c:dLbls>'
    + (labels.numFmt ? `<c:numFmt formatCode="${escapeXmlAttribute(labels.numFmt)}" sourceLinked="0"/>` : '')
    + '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>'
    + (position && allowed[type]?.includes(position) ? v('dLblPos', position) : '')
    + v('showLegendKey', false) + v('showVal', labels.value === true) + v('showCatName', labels.category === true)
    + v('showSerName', labels.series === true) + v('showPercent', labels.percent === true) + v('showBubbleSize', false)
    + '</c:dLbls>'
}

function seriesSpPr(series: ChartSeries, type: ChartType): string {
  const lineLike = type === 'line' || type === 'scatter' || type === 'radar'
  const color = safeHexColor(series.color)
  if (lineLike) {
    const lineWidth = typeof series.lineWidth === 'number' && Number.isFinite(series.lineWidth) && series.lineWidth > 0 ? series.lineWidth : undefined
    if (!color && !lineWidth) return ''
    const width = lineWidth ? ` w="${Math.round(lineWidth * 12_700)}"` : ''
    return `<c:spPr><a:ln${width} cap="rnd">${color ? `<a:solidFill>${srgb(color)}</a:solidFill>` : ''}<a:round/></a:ln></c:spPr>`
  }
  return color ? `<c:spPr><a:solidFill>${srgb(color)}</a:solidFill></c:spPr>` : ''
}

function markerXml(series: ChartSeries, type: ChartType): string {
  if (type !== 'line' && type !== 'scatter' && type !== 'radar') return ''
  if (!series.marker) return ''
  const rawSymbol = series.marker.symbol
  const symbolVal = rawSymbol && SYMBOLS.has(rawSymbol) ? rawSymbol : undefined
  const symbol = symbolVal ? v('symbol', symbolVal) : ''
  const markerSize = typeof series.marker.size === 'number' && Number.isFinite(series.marker.size) ? series.marker.size : undefined
  const size = markerSize && symbolVal !== 'none' ? v('size', Math.max(2, Math.min(72, Math.round(markerSize)))) : ''
  const color = safeHexColor(series.color)
  const fill = color && symbolVal !== 'none' ? `<c:spPr><a:solidFill>${srgb(color)}</a:solidFill><a:ln><a:solidFill>${srgb(color)}</a:solidFill></a:ln></c:spPr>` : ''
  return `<c:marker>${symbol}${size}${fill}</c:marker>`
}

function pointsXml(series: ChartSeries, type: ChartType): string {
  if (!series.pointColors) return ''
  return Object.entries(series.pointColors)
    .map(([index, color]) => [Number(index), safeHexColor(color)] as const)
    .filter((entry): entry is readonly [number, string] => Number.isInteger(entry[0]) && entry[0] >= 0 && entry[1] !== null)
    .sort(([a], [b]) => a - b)
    .map(([index, color]) => `<c:dPt><c:idx val="${index}"/>${type === 'column' || type === 'bar' || type === 'bubble' ? v('invertIfNegative', false) : ''}${type === 'pie' || type === 'doughnut' || type === 'column' || type === 'bar' ? v('bubble3D', false) : ''}<c:spPr><a:solidFill>${srgb(color)}</a:solidFill></c:spPr></c:dPt>`)
    .join('')
}

function trendlineXml(series: ChartSeries): string {
  const trend = series.trendline
  if (!trend) return ''
  const types: Record<NonNullable<ChartSeries['trendline']>['type'], string> = { linear: 'linear', exponential: 'exp', logarithmic: 'log', polynomial: 'poly', power: 'power', movingAverage: 'movingAvg' }
  const mapped = types[trend.type]
  if (!mapped) return ''
  const order = typeof trend.order === 'number' && Number.isFinite(trend.order) ? trend.order : 2
  const period = typeof trend.period === 'number' && Number.isFinite(trend.period) ? trend.period : 2
  return `<c:trendline>${v('trendlineType', mapped)}`
    + (trend.type === 'polynomial' ? v('order', Math.max(2, Math.min(6, Math.round(order)))) : '')
    + (trend.type === 'movingAverage' ? v('period', Math.max(2, Math.round(period))) : '')
    + `${v('dispRSqr', false)}${v('dispEq', false)}</c:trendline>`
}

function seriesXml(series: ChartSeries, index: number, type: ChartType, lookup: ChartDataLookup): string {
  const head = `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>${seriesTx(series, lookup)}${seriesSpPr(series, type)}`
  const labels = labelsXml(series.dataLabels, type)
  switch (type) {
    case 'column':
    case 'bar':
      return `${head}${v('invertIfNegative', false)}${pointsXml(series, type)}${labels}${trendlineXml(series)}${dataXml('cat', series.categories, lookup, false)}${dataXml('val', series.values, lookup, true)}</c:ser>`
    case 'line':
      return `${head}${markerXml(series, type)}${pointsXml(series, type)}${labels}${trendlineXml(series)}${dataXml('cat', series.categories, lookup, false)}${dataXml('val', series.values, lookup, true)}${v('smooth', series.smooth === true)}</c:ser>`
    case 'area':
      return `${head}${pointsXml(series, type)}${labels}${trendlineXml(series)}${dataXml('cat', series.categories, lookup, false)}${dataXml('val', series.values, lookup, true)}</c:ser>`
    case 'pie':
    case 'doughnut':
      return `${head}${pointsXml(series, type)}${labels}${dataXml('cat', series.categories, lookup, false)}${dataXml('val', series.values, lookup, true)}</c:ser>`
    case 'radar':
      return `${head}${markerXml(series, type)}${pointsXml(series, type)}${labels}${dataXml('cat', series.categories, lookup, false)}${dataXml('val', series.values, lookup, true)}</c:ser>`
    case 'scatter':
      return `${head}${markerXml(series, type)}${pointsXml(series, type)}${labels}${trendlineXml(series)}${dataXml('xVal', series.xValues ?? series.categories, lookup, true)}${dataXml('yVal', series.values, lookup, true)}${v('smooth', series.smooth === true)}</c:ser>`
    case 'bubble':
      return `${head}${v('invertIfNegative', false)}${pointsXml(series, type)}${labels}${trendlineXml(series)}${dataXml('xVal', series.xValues ?? series.categories, lookup, true)}${dataXml('yVal', series.values, lookup, true)}${dataXml('bubbleSize', series.sizes ?? series.values, lookup, true)}${v('bubble3D', false)}</c:ser>`
  }
}

/** One chart group (`c:barChart`, …) with its series. */
function groupXml(type: ChartType, spec: ChartSpec, series: Array<{ series: ChartSeries; index: number }>, axisIds: [number, number] | null, lookup: ChartDataLookup): string {
  const grouping = spec.grouping
  const sers = series.map((item) => seriesXml(item.series, item.index, type, lookup)).join('')
  const labels = labelsXml(spec.dataLabels, type)
  const ids = axisIds ? `<c:axId val="${axisIds[0]}"/><c:axId val="${axisIds[1]}"/>` : ''
  const vary = v('varyColors', (type === 'pie' || type === 'doughnut') && spec.varyColors !== false)
  switch (type) {
    case 'column':
    case 'bar': {
      const barGrouping = grouping === 'stacked' || grouping === 'percentStacked' ? grouping : 'clustered'
      return `<c:barChart>${v('barDir', type === 'bar' ? 'bar' : 'col')}${v('grouping', barGrouping)}${vary}${sers}${labels}${v('gapWidth', 150)}${barGrouping === 'clustered' ? '' : v('overlap', 100)}${ids}</c:barChart>`
    }
    case 'line': {
      const lineGrouping = grouping === 'stacked' || grouping === 'percentStacked' ? grouping : 'standard'
      return `<c:lineChart>${v('grouping', lineGrouping)}${vary}${sers}${labels}${v('marker', true)}${ids}</c:lineChart>`
    }
    case 'area': {
      const areaGrouping = grouping === 'stacked' || grouping === 'percentStacked' ? grouping : 'standard'
      return `<c:areaChart>${v('grouping', areaGrouping)}${vary}${sers}${labels}${ids}</c:areaChart>`
    }
    case 'pie': {
      const angle = typeof spec.firstSliceAngle === 'number' && Number.isFinite(spec.firstSliceAngle) ? Math.round(spec.firstSliceAngle) % 360 : 0
      return `<c:pieChart>${vary}${sers}${labels}${v('firstSliceAng', angle < 0 ? angle + 360 : angle)}</c:pieChart>`
    }
    case 'doughnut': {
      const angle = typeof spec.firstSliceAngle === 'number' && Number.isFinite(spec.firstSliceAngle) ? Math.round(spec.firstSliceAngle) % 360 : 0
      const hole = typeof spec.holeSize === 'number' && Number.isFinite(spec.holeSize) ? Math.max(10, Math.min(90, Math.round(spec.holeSize))) : 50
      return `<c:doughnutChart>${vary}${sers}${labels}${v('firstSliceAng', angle < 0 ? angle + 360 : angle)}${v('holeSize', hole)}</c:doughnutChart>`
    }
    case 'scatter': {
      const style = series.some((item) => item.series.smooth) ? 'smoothMarker' : 'lineMarker'
      return `<c:scatterChart>${v('scatterStyle', style)}${vary}${sers}${labels}${ids}</c:scatterChart>`
    }
    case 'radar':
      return `<c:radarChart>${v('radarStyle', 'marker')}${vary}${sers}${labels}${ids}</c:radarChart>`
    case 'bubble':
      return `<c:bubbleChart>${vary}${sers}${labels}${v('bubbleScale', 100)}${v('showNegBubbles', false)}${ids}</c:bubbleChart>`
  }
}

const AXIS_POSITIONS: Record<NonNullable<ChartAxis['position']>, string> = { bottom: 'b', top: 't', left: 'l', right: 'r' }

function scalingXml(axis: ChartAxis | undefined): string {
  const logBase = typeof axis?.logBase === 'number' && Number.isFinite(axis.logBase) && axis.logBase > 1 ? axis.logBase : undefined
  const max = typeof axis?.max === 'number' && Number.isFinite(axis.max) ? axis.max : undefined
  const min = typeof axis?.min === 'number' && Number.isFinite(axis.min) ? axis.min : undefined
  return `<c:scaling>${logBase ? v('logBase', logBase) : ''}${v('orientation', axis?.reverse ? 'maxMin' : 'minMax')}${max !== undefined ? v('max', max) : ''}${min !== undefined ? v('min', min) : ''}</c:scaling>`
}

function axisTitleXml(axis: ChartAxis | undefined, lookup: ChartDataLookup): string {
  if (!axis?.title || (!axis.title.ref && !axis.title.text)) return ''
  return `<c:title>${textXml(axis.title, lookup, 10, true)}<c:overlay val="0"/></c:title>`
}

interface AxisWrite {
  kind: 'cat' | 'val'
  id: number
  crossId: number
  position: string
  axis: ChartAxis | undefined
  deleted: boolean
  /** Secondary value axes cross at the maximum. */
  crossesMax?: boolean
  /** The value axis between (bars, areas) or on (lines) categories. */
  between?: boolean
  /** Default gridlines when the axis does not say. */
  gridlines?: boolean
}

function axisXml(item: AxisWrite, lookup: ChartDataLookup): string {
  const { axis } = item
  const tag = item.kind === 'cat' ? 'c:catAx' : 'c:valAx'
  const gridlines = axis?.gridlines ?? item.gridlines ?? false
  const numFmt = axis?.numFmt ? `<c:numFmt formatCode="${escapeXmlAttribute(axis.numFmt)}" sourceLinked="0"/>` : item.kind === 'val' ? '<c:numFmt formatCode="General" sourceLinked="1"/>' : ''
  const position = (axis?.position && AXIS_POSITIONS[axis.position]) || item.position
  let xml = `<${tag}>${v('axId', item.id)}${scalingXml(axis)}${v('delete', item.deleted || axis?.visible === false)}${v('axPos', position)}`
    + (gridlines ? '<c:majorGridlines/>' : '') + (axis?.minorGridlines ? '<c:minorGridlines/>' : '')
    + axisTitleXml(axis, lookup) + numFmt
    + `${v('majorTickMark', 'none')}${v('minorTickMark', 'none')}${v('tickLblPos', 'nextTo')}`
    + v('crossAx', item.crossId) + (item.crossesMax ? v('crosses', 'max') : v('crosses', 'autoZero'))
  const majorUnit = typeof axis?.majorUnit === 'number' && Number.isFinite(axis.majorUnit) && axis.majorUnit > 0 ? axis.majorUnit : undefined
  const minorUnit = typeof axis?.minorUnit === 'number' && Number.isFinite(axis.minorUnit) && axis.minorUnit > 0 ? axis.minorUnit : undefined
  if (item.kind === 'cat') xml += `${v('auto', true)}${v('lblAlgn', 'ctr')}${v('lblOffset', 100)}${v('noMultiLvlLbl', false)}`
  else xml += v('crossBetween', item.between ? 'between' : 'midCat') + (majorUnit ? v('majorUnit', majorUnit) : '') + (minorUnit ? v('minorUnit', minorUnit) : '')
  return `${xml}</${tag}>`
}

const LEGEND_POSITIONS = { top: 't', bottom: 'b', left: 'l', right: 'r' } as const

/** A chart part for a spec. `lookup` supplies cached values for references (may answer null). */
export function writeChart(spec: ChartSpec, lookup: ChartDataLookup = () => null): string {
  const primary = spec.type
  const radial = primary === 'pie' || primary === 'doughnut'
  // Group series by their own type and axis; pie and doughnut charts hold a single group.
  const groups = new Map<string, { type: ChartType; secondary: boolean; series: Array<{ series: ChartSeries; index: number }> }>()
  spec.series.forEach((series, index) => {
    const type = radial ? primary : series.type && series.type !== 'pie' && series.type !== 'doughnut' ? series.type : primary
    const secondary = !radial && series.secondaryAxis === true
    const key = `${type}:${secondary}`
    const group = groups.get(key) ?? { type, secondary, series: [] }
    group.series.push({ series, index })
    groups.set(key, group)
  })
  // Scatter and bubble groups use value axes for x; other kinds use a category axis.
  const xy = (type: ChartType) => type === 'scatter' || type === 'bubble'
  const plotGroups: string[] = []
  const axes: AxisWrite[] = []
  const primaryIds: [number, number] = [500_000_001, 500_000_002]
  const secondaryIds: [number, number] = [500_000_003, 500_000_004]
  let hasPrimary = false
  let hasSecondary = false
  for (const group of groups.values()) {
    const ids = radial ? null : group.secondary ? secondaryIds : primaryIds
    if (group.secondary) hasSecondary = true
    else hasPrimary = true
    plotGroups.push(groupXml(group.type, spec, group.series, ids, lookup))
  }
  if (!radial) {
    const horizontal = primary === 'bar'
    const categoryKind = xy(primary) ? 'val' : 'cat'
    const between = primary === 'column' || primary === 'bar' || primary === 'area' || primary === 'bubble'
    if (hasPrimary || hasSecondary) {
      axes.push({ kind: categoryKind, id: primaryIds[0], crossId: primaryIds[1], position: horizontal ? 'l' : 'b', axis: spec.axes?.category, deleted: false, gridlines: false })
      axes.push({ kind: 'val', id: primaryIds[1], crossId: primaryIds[0], position: horizontal ? 'b' : 'l', axis: spec.axes?.value, deleted: false, between: !xy(primary) && between, gridlines: true })
    }
    if (hasSecondary) {
      axes.push({ kind: 'val', id: secondaryIds[1], crossId: secondaryIds[0], position: horizontal ? 't' : 'r', axis: spec.axes?.secondaryValue, deleted: false, crossesMax: true, between: !xy(primary) && between, gridlines: false })
      axes.push({ kind: categoryKind, id: secondaryIds[0], crossId: secondaryIds[1], position: horizontal ? 'l' : 'b', axis: undefined, deleted: true, gridlines: false })
    }
    if (!hasPrimary && hasSecondary) {
      // Every series is on the secondary axis: give the primary axes an empty group's ids anyway.
      plotGroups.unshift(groupXml(primary, spec, [], primaryIds, lookup))
    }
  }
  const legendPos = (spec.legend?.position && spec.legend.position !== 'none' ? LEGEND_POSITIONS[spec.legend.position] : undefined) ?? (radial ? 'r' : 'b')
  const legend = spec.legend?.position === 'none'
    ? ''
    : `<c:legend>${v('legendPos', legendPos)}<c:overlay val="0"/></c:legend>`
  const bg = safeHexColor(spec.background)
  const background = bg ? `<c:spPr><a:solidFill>${srgb(bg)}</a:solidFill></c:spPr>` : '<c:spPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill><a:ln><a:noFill/></a:ln></c:spPr>'
  const blanks = spec.blanks === 'zero' || spec.blanks === 'span' ? spec.blanks : 'gap'
  return `${XML_DECLARATION}<c:chartSpace xmlns:c="${CHART_NS}" xmlns:a="${DRAWINGML_NS}" xmlns:r="${RELATIONSHIPS_NS}">`
    + '<c:roundedCorners val="0"/>'
    + '<c:chart>'
    + titleXml(spec.title, lookup, 14)
    + v('autoTitleDeleted', !spec.title)
    + `<c:plotArea><c:layout/>${plotGroups.join('')}${axes.map((item) => axisXml(item, lookup)).join('')}</c:plotArea>`
    + legend
    + v('plotVisOnly', true)
    + v('dispBlanksAs', blanks)
    + '</c:chart>'
    + background
    + '</c:chartSpace>'
}
