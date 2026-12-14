/**
 * Charts written from `ChartModel`, for charts made or edited in Pulpo (an unedited imported
 * chart keeps its own part). The part draws from cached values, like every Office chart, and
 * carries an embedded workbook with the same data so "Edit Data" works in PowerPoint.
 */
import { writeZip } from '../../ooxml/zip.js'
import { escapeXmlText, XML_DECLARATION } from '../../ooxml/xml.js'
import type { ChartAxis, ChartModel, ChartPlot, ChartSeries, Color } from '../model.js'
import { colorXml } from './write-drawingml.js'
import { el, int, XMLNS } from './xml-out.js'

export const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml'
export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const PACKAGE_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/package'

/** Plot types we can write; others are written as clustered columns. */
const WRITABLE = new Set(['bar', 'line', 'pie', 'doughnut', 'area', 'scatter', 'radar', 'bubble'])
const XY = new Set(['scatter', 'bubble'])
const NO_AXES = new Set(['pie', 'doughnut'])

/* ------------------------------------------------------------------ the data sheet */

function columnName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

const ref = (column: number, from: number, to = from) => `Sheet1!$${columnName(column)}$${from}${to === from ? '' : `:$${columnName(column)}$${to}`}`

interface SheetSeries {
  series: ChartSeries
  plot: ChartPlot
  /** The column of its values (and its name in row 1). */
  column: number
}

/** Where each series' data sits: categories (or X values) in column A, one column of values per series. */
function layoutSheet(model: ChartModel): { series: SheetSeries[]; categories: string[] } {
  const series: SheetSeries[] = []
  for (const plot of model.plots) for (const item of plot.series) series.push({ series: item, plot, column: series.length + 1 })
  const first = series[0]?.series
  const categories = first ? (first.xValues ? first.xValues.map((value) => (value === null ? '' : String(value))) : first.categories) : []
  return { series, categories }
}

function cellXml(reference: string, value: string | number | null): string {
  if (value === null || value === '') return ''
  if (typeof value === 'number') return Number.isFinite(value) ? `<c r="${reference}"><v>${value}</v></c>` : ''
  return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(value)}</t></is></c>`
}

/** A minimal workbook holding the chart's data. */
export function chartWorkbook(model: ChartModel): Uint8Array {
  const { series, categories } = layoutSheet(model)
  const length = series.reduce((longest, item) => Math.max(longest, item.series.values.length), categories.length)
  const rows: string[] = []
  const header = [cellXml('A1', ''), ...series.map((item) => cellXml(`${columnName(item.column)}1`, item.series.name || `Series ${item.column}`))]
  rows.push(`<row r="1">${header.join('')}</row>`)
  for (let i = 0; i < length; i += 1) {
    const r = i + 2
    const category = categories[i] ?? ''
    const numeric = category !== '' && Number.isFinite(Number(category)) && series[0]?.series.xValues ? Number(category) : category
    const cells = [cellXml(`A${r}`, numeric), ...series.map((item) => cellXml(`${columnName(item.column)}${r}`, item.series.values[i] ?? null))]
    rows.push(`<row r="${r}">${cells.join('')}</row>`)
  }
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  return writeZip([
    { path: '[Content_Types].xml', data: `${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>` },
    { path: '_rels/.rels', data: `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { path: 'xl/workbook.xml', data: `${XML_DECLARATION}<workbook xmlns="${ns}" xmlns:r="${XMLNS.r}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>` },
    { path: 'xl/_rels/workbook.xml.rels', data: `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>` },
    { path: 'xl/worksheets/sheet1.xml', data: `${XML_DECLARATION}<worksheet xmlns="${ns}"><sheetData>${rows.join('')}</sheetData></worksheet>` },
  ])
}

/* ------------------------------------------------------------------ chart XML */

const val = (tag: string, value: string | number | boolean) => el(tag, { val: typeof value === 'boolean' ? (value ? 1 : 0) : value })

function strRef(formula: string, values: readonly string[]): string {
  const points = values.map((value, idx) => (value === '' ? '' : `<c:pt idx="${idx}"><c:v>${escapeXmlText(value)}</c:v></c:pt>`)).join('')
  return `<c:strRef><c:f>${formula}</c:f><c:strCache><c:ptCount val="${values.length}"/>${points}</c:strCache></c:strRef>`
}

function numRef(formula: string | undefined, values: readonly (number | null)[], literal = false): string {
  const points = values.map((value, idx) => (value === null || !Number.isFinite(value) ? '' : `<c:pt idx="${idx}"><c:v>${value}</c:v></c:pt>`)).join('')
  const cache = `<c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${points}`
  return literal || !formula ? `<c:numLit>${cache}</c:numLit>` : `<c:numRef><c:f>${formula}</c:f><c:numCache>${cache}</c:numCache></c:numRef>`
}

function seriesFill(type: string, color: Color | undefined): string {
  if (!color) return ''
  if (type === 'line' || type === 'scatter' || type === 'radar') return `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill>${colorXml(color)}</a:solidFill><a:round/></a:ln></c:spPr>`
  return `<c:spPr><a:solidFill>${colorXml(color)}</a:solidFill></c:spPr>`
}

function seriesXml(item: SheetSeries, index: number, type: string, rows: number, firstX: readonly (number | null)[] | undefined): string {
  const { series, column } = item
  const name = `<c:tx>${strRef(ref(column, 1), [series.name || `Series ${column}`])}</c:tx>`
  const spPr = seriesFill(type, series.color)
  const marker = series.marker && (type === 'line' || type === 'scatter' || type === 'radar') ? `<c:marker>${val('c:symbol', series.marker)}</c:marker>` : ''
  const points = Object.entries(series.pointColors ?? {}).map(([idx, color]) => `<c:dPt>${val('c:idx', int(Number(idx)))}${type === 'bar' ? val('c:invertIfNegative', false) : ''}${type === 'pie' || type === 'doughnut' || type === 'bubble' ? val('c:bubble3D', false) : ''}${seriesFill(type === 'line' ? 'bar' : type, color)}</c:dPt>`).join('')
  const last = Math.max(2, rows + 1)
  const values = numRef(ref(column, 2, last), series.values)
  const head = `${val('c:idx', index)}${val('c:order', index)}${name}${spPr}`
  if (XY.has(type)) {
    const xs = series.xValues ?? series.categories.map((value) => (value === '' || !Number.isFinite(Number(value)) ? null : Number(value)))
    const sameAsSheet = firstX !== undefined && xs.length === firstX.length && xs.every((value, i) => value === firstX[i])
    const xVal = `<c:xVal>${numRef(ref(0, 2, last), xs, !sameAsSheet)}</c:xVal>`
    const yVal = `<c:yVal>${values}</c:yVal>`
    if (type === 'bubble') {
      const sizes = series.bubbleSizes ?? series.values.map(() => 1)
      return `<c:ser>${head}${val('c:invertIfNegative', false)}${points}${xVal}${yVal}<c:bubbleSize>${numRef(undefined, sizes, true)}</c:bubbleSize>${val('c:bubble3D', false)}</c:ser>`
    }
    return `<c:ser>${head}${marker}${points}${xVal}${yVal}${val('c:smooth', !!series.smooth)}</c:ser>`
  }
  const categories = `<c:cat>${strRef(ref(0, 2, last), series.categories)}</c:cat>`
  switch (type) {
    case 'bar': return `<c:ser>${head}${val('c:invertIfNegative', false)}${points}${categories}<c:val>${values}</c:val></c:ser>`
    case 'line': return `<c:ser>${head}${marker}${points}${categories}<c:val>${values}</c:val>${val('c:smooth', !!series.smooth)}</c:ser>`
    case 'radar': return `<c:ser>${head}${marker}${points}${categories}<c:val>${values}</c:val></c:ser>`
    default: return `<c:ser>${head}${points}${categories}<c:val>${values}</c:val></c:ser>`
  }
}

function dataLabelsXml(model: ChartModel, type: string): string {
  const labels = model.dataLabels
  if (!labels) return ''
  const position = labels.position && (type === 'bar' || type === 'line' || type === 'pie' || type === 'scatter') ? val('c:dLblPos', labels.position) : ''
  return `<c:dLbls>${position}${val('c:showLegendKey', false)}${val('c:showVal', !!labels.value)}${val('c:showCatName', !!labels.category)}${val('c:showSerName', !!labels.series)}${val('c:showPercent', !!labels.percent)}${val('c:showBubbleSize', false)}</c:dLbls>`
}

interface AxisIds {
  category: number
  value: number
}

function plotXml(model: ChartModel, plot: ChartPlot, items: SheetSeries[], startIndex: number, rows: number, axes: AxisIds, firstX: readonly (number | null)[] | undefined): string {
  const type = WRITABLE.has(plot.type) ? plot.type : 'bar'
  const series = items.map((item, i) => seriesXml(item, startIndex + i, type, rows, firstX)).join('')
  const labels = dataLabelsXml(model, type)
  const axisIds = `${val('c:axId', axes.category)}${val('c:axId', axes.value)}`
  const grouping = plot.grouping && ['clustered', 'stacked', 'percentStacked', 'standard'].includes(plot.grouping) ? plot.grouping : undefined
  switch (type) {
    case 'bar': {
      const barGrouping = grouping === 'standard' || !grouping ? 'clustered' : grouping
      const overlap = plot.overlap ?? (barGrouping === 'stacked' || barGrouping === 'percentStacked' ? 100 : undefined)
      return `<c:barChart>${val('c:barDir', plot.barDirection ?? 'col')}${val('c:grouping', barGrouping)}${val('c:varyColors', !!plot.varyColors)}${series}${labels}${val('c:gapWidth', int(plot.gapWidth ?? 150))}${overlap === undefined ? '' : val('c:overlap', Math.max(-100, Math.min(100, int(overlap))))}${axisIds}</c:barChart>`
    }
    case 'line': return `<c:lineChart>${val('c:grouping', grouping === 'clustered' || !grouping ? 'standard' : grouping)}${val('c:varyColors', !!plot.varyColors)}${series}${labels}${val('c:marker', true)}${axisIds}</c:lineChart>`
    case 'area': return `<c:areaChart>${val('c:grouping', grouping === 'clustered' || !grouping ? 'standard' : grouping)}${val('c:varyColors', !!plot.varyColors)}${series}${labels}${axisIds}</c:areaChart>`
    case 'pie': return `<c:pieChart>${val('c:varyColors', plot.varyColors ?? true)}${series}${labels}${val('c:firstSliceAng', Math.max(0, Math.min(360, int(plot.firstSliceAngle ?? 0))))}</c:pieChart>`
    case 'doughnut': return `<c:doughnutChart>${val('c:varyColors', plot.varyColors ?? true)}${series}${labels}${val('c:firstSliceAng', Math.max(0, Math.min(360, int(plot.firstSliceAngle ?? 0))))}${val('c:holeSize', Math.max(10, Math.min(90, int(plot.holeSize ?? 50))))}</c:doughnutChart>`
    case 'scatter': return `<c:scatterChart>${val('c:scatterStyle', 'lineMarker')}${val('c:varyColors', !!plot.varyColors)}${series}${labels}${axisIds}</c:scatterChart>`
    case 'radar': return `<c:radarChart>${val('c:radarStyle', 'marker')}${val('c:varyColors', !!plot.varyColors)}${series}${labels}${axisIds}</c:radarChart>`
    case 'bubble': return `<c:bubbleChart>${val('c:varyColors', !!plot.varyColors)}${series}${labels}${val('c:bubbleScale', 100)}${val('c:showNegBubbles', false)}${axisIds}</c:bubbleChart>`
  }
  return ''
}

function richXml(text: string, size?: number): string {
  const paragraphs = text.split('\n').map((line) => `<a:p><a:pPr><a:defRPr${size ? ` sz="${int(size)}"` : ''} b="0"/></a:pPr><a:r><a:rPr lang="en-US"/><a:t>${escapeXmlText(line)}</a:t></a:r></a:p>`).join('')
  return `<c:tx><c:rich><a:bodyPr/><a:lstStyle/>${paragraphs}</c:rich></c:tx>`
}

/** Office's default hairline (15% text colour) for gridlines and category axes; without it PowerPoint draws them black. */
const HAIRLINE = '<c:spPr><a:ln w="9525" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill><a:round/></a:ln></c:spPr>'

function axisXml(kind: 'cat' | 'val', axis: ChartAxis | undefined, id: number, cross: number, position: string, betweenCategories: boolean): string {
  const scaling = `<c:scaling>${val('c:orientation', axis?.reversed ? 'maxMin' : 'minMax')}${axis?.max === undefined ? '' : val('c:max', axis.max)}${axis?.min === undefined ? '' : val('c:min', axis.min)}</c:scaling>`
  const head = `${val('c:axId', id)}${scaling}${val('c:delete', !!axis?.deleted)}${val('c:axPos', axis?.position ?? position)}${axis?.majorGridlines ? `<c:majorGridlines>${HAIRLINE}</c:majorGridlines>` : ''}${axis?.title ? `<c:title>${richXml(axis.title, 1400)}${val('c:overlay', false)}</c:title>` : ''}`
  const format = el('c:numFmt', { formatCode: axis?.numberFormat ?? 'General', sourceLinked: axis?.numberFormat ? 0 : 1 })
  const ticks = `${val('c:majorTickMark', kind === 'cat' ? 'out' : 'none')}${val('c:minorTickMark', 'none')}${val('c:tickLblPos', 'nextTo')}${kind === 'cat' ? HAIRLINE : '<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>'}${val('c:crossAx', cross)}${val('c:crosses', 'autoZero')}`
  if (kind === 'cat') return `<c:catAx>${head}${format}${ticks}${val('c:auto', true)}${val('c:lblAlgn', 'ctr')}${val('c:lblOffset', 100)}${val('c:noMultiLvlLbl', false)}</c:catAx>`
  return `<c:valAx>${head}${format}${ticks}${val('c:crossBetween', betweenCategories ? 'between' : 'midCat')}${axis?.majorUnit && axis.majorUnit > 0 ? val('c:majorUnit', axis.majorUnit) : ''}</c:valAx>`
}

/** A chart part (`c:chartSpace`) for the model; `workbookRelId` names its embedded workbook. */
export function chartPartXml(model: ChartModel, workbookRelId: string | undefined): string {
  const { series, categories } = layoutSheet(model)
  const rows = series.reduce((longest, item) => Math.max(longest, item.series.values.length), Math.max(categories.length, 1))
  const firstX = series[0]?.series.xValues
  const plots = model.plots.length ? model.plots : [{ type: 'bar', series: [] }]
  const primary: AxisIds = { category: 500_000_001, value: 500_000_002 }
  const secondary: AxisIds = { category: 500_000_003, value: 500_000_004 }
  let index = 0
  let usesSecondary = false
  const plotXmls = plots.map((plot) => {
    const items = series.filter((item) => item.plot === plot)
    const axes = plot.secondaryAxis && !NO_AXES.has(plot.type) ? secondary : primary
    if (axes === secondary) usesSecondary = true
    const xml = plotXml(model, plot, items, index, rows, axes, firstX)
    index += items.length
    return xml
  })
  const hasAxes = plots.some((plot) => !NO_AXES.has(WRITABLE.has(plot.type) ? plot.type : 'bar'))
  const xy = plots.some((plot) => XY.has(plot.type))
  const categoryAxis = model.axes.find((axis) => axis.kind === 'category' || axis.kind === 'date') ?? (xy ? model.axes.find((axis) => axis.kind === 'value') : undefined)
  const valueAxis = model.axes.find((axis) => axis.kind === 'value' && axis !== categoryAxis)
  const horizontal = plots.some((plot) => plot.type === 'bar' && plot.barDirection === 'bar')
  const between = plots.some((plot) => plot.type === 'bar')
  let axes = ''
  if (hasAxes) {
    axes += axisXml(xy ? 'val' : 'cat', categoryAxis, primary.category, primary.value, horizontal ? 'l' : 'b', between)
    axes += axisXml('val', valueAxis, primary.value, primary.category, horizontal ? 'b' : 'l', between)
    if (usesSecondary) {
      axes += axisXml(xy ? 'val' : 'cat', { kind: 'category', deleted: true }, secondary.category, secondary.value, 'b', between)
      axes += axisXml('val', { kind: 'value', position: 'r' }, secondary.value, secondary.category, 'r', between)
    }
  }
  const title = model.title && !model.autoTitleDeleted ? `<c:title>${richXml(model.title, 1800)}${val('c:overlay', false)}</c:title>` : ''
  const legend = model.legend ? `<c:legend>${val('c:legendPos', model.legend.position)}${val('c:overlay', !!model.legend.overlay)}</c:legend>` : ''
  const chart = `<c:chart>${title}${val('c:autoTitleDeleted', !title)}<c:plotArea><c:layout/>${plotXmls.join('')}${axes}</c:plotArea>${legend}${val('c:plotVisOnly', true)}${val('c:dispBlanksAs', 'gap')}</c:chart>`
  const style = model.style !== undefined && model.style >= 1 && model.style <= 48 ? val('c:style', int(model.style)) : ''
  const text = model.textSize ? `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${int(model.textSize)}"/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>` : ''
  const external = workbookRelId ? el('c:externalData', { 'r:id': workbookRelId }, val('c:autoUpdate', false)) : ''
  return `${XML_DECLARATION}<c:chartSpace xmlns:c="${XMLNS.c}" xmlns:a="${XMLNS.a}" xmlns:r="${XMLNS.r}">${val('c:date1904', false)}${val('c:lang', 'en-US')}${val('c:roundedCorners', false)}${style}${chart}${text}${external}</c:chartSpace>`
}
