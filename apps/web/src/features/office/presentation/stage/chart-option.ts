/**
 * A chart model (the file's cached values, or one made in Pulpo) as an ECharts option, drawn with
 * the deck's theme colours and fonts so a chart looks like it does in PowerPoint.
 */
import type { ChartModel, ChartPlot, Color } from '@pulpo/office/presentation'
import { colorCss, type ColorContext } from '@pulpo/office/presentation/render'

const ACCENTS = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6']

export interface ChartLook {
  colors: ColorContext
  fontFamily: string
  /** CSS px. */
  fontSize: number
}

function accent(index: number, look: ChartLook, own?: Color): string {
  if (own) return colorCss(own, look.colors)
  const base = colorCss({ kind: 'scheme', name: ACCENTS[index % 6]! }, look.colors)
  return base
}

const LEGEND_POSITION: Record<string, Record<string, string | number>> = {
  b: { bottom: 4, left: 'center', orient: 'horizontal' },
  t: { top: 4, left: 'center', orient: 'horizontal' },
  l: { left: 4, top: 'middle', orient: 'vertical' },
  r: { right: 4, top: 'middle', orient: 'vertical' },
  tr: { right: 4, top: 4, orient: 'vertical' },
}

function isPie(plot: ChartPlot): boolean {
  return plot.type === 'pie' || plot.type === 'doughnut' || plot.type === 'ofPie'
}

export function chartOption(model: ChartModel, look: ChartLook): Record<string, unknown> {
  const text = colorCss({ kind: 'scheme', name: 'tx1' }, look.colors)
  const grid = colorCss({ kind: 'scheme', name: 'tx1', mods: [{ kind: 'lumMod', val: 15_000 }, { kind: 'lumOff', val: 85_000 }] }, look.colors)
  const textStyle = { fontFamily: look.fontFamily, fontSize: look.fontSize, color: text }
  const showTitle = Boolean(model.title) && !model.autoTitleDeleted
  const option: Record<string, unknown> = {
    animation: false,
    textStyle,
    title: showTitle ? { text: model.title, left: 'center', top: 6, textStyle: { ...textStyle, fontSize: Math.round(look.fontSize * 1.33), fontWeight: 'normal' } } : undefined,
    legend: model.legend ? { ...LEGEND_POSITION[model.legend.position] ?? LEGEND_POSITION.b, textStyle, itemWidth: 10, itemHeight: 10, icon: 'rect' } : undefined,
    tooltip: { show: false },
  }
  const plots = model.plots.filter((plot) => plot.series.length)
  const pie = plots.find(isPie)
  if (pie) {
    const series = pie.series[0]!
    option.series = [{
      type: 'pie',
      radius: pie.type === 'doughnut' ? [`${pie.holeSize ?? 50}%`, '72%'] : '72%',
      center: ['50%', showTitle ? '55%' : '50%'],
      startAngle: 90 - (pie.firstSliceAngle ?? 0),
      label: { show: Boolean(model.dataLabels?.value || model.dataLabels?.percent || model.dataLabels?.category), formatter: model.dataLabels?.percent ? '{d}%' : '{c}', ...textStyle },
      itemStyle: { borderColor: colorCss({ kind: 'scheme', name: 'bg1' }, look.colors), borderWidth: 1 },
      data: series.values.map((value, index) => ({
        name: series.categories[index] ?? String(index + 1),
        value: value ?? 0,
        itemStyle: { color: accent(index, look, series.pointColors?.[index]) },
      })),
    }]
    return option
  }
  const horizontal = plots.some((plot) => plot.type === 'bar' && plot.barDirection === 'bar')
  const scatter = plots.some((plot) => plot.type === 'scatter' || plot.type === 'bubble')
  const categories = plots[0]?.series[0]?.categories ?? []
  const valueAxis = model.axes.find((axis) => axis.kind === 'value' && !axis.deleted)
  const categoryAxis = model.axes.find((axis) => axis.kind !== 'value' && !axis.deleted)
  const axisCommon = { axisLabel: textStyle, axisLine: { lineStyle: { color: grid } }, axisTick: { show: false } }
  const values = {
    type: 'value',
    ...axisCommon,
    ...(valueAxis?.min !== undefined ? { min: valueAxis.min } : {}),
    ...(valueAxis?.max !== undefined ? { max: valueAxis.max } : {}),
    splitLine: { show: valueAxis?.majorGridlines ?? true, lineStyle: { color: grid } },
    name: valueAxis?.title,
    nameTextStyle: textStyle,
  }
  const cats = scatter
    ? { type: 'value', ...axisCommon, splitLine: { show: false } }
    : { type: 'category', data: categories, ...axisCommon, name: categoryAxis?.title, nameTextStyle: textStyle, inverse: horizontal }
  option.xAxis = horizontal ? values : cats
  option.yAxis = horizontal ? cats : values
  option.grid = { left: 8, right: 16, top: showTitle ? 40 : 16, bottom: model.legend?.position === 'b' ? 36 : 12, containLabel: true }
  let colorIndex = 0
  option.series = plots.flatMap((plot) => plot.series.map((series) => {
    const color = accent(colorIndex++, look, series.color)
    const stacked = plot.grouping === 'stacked' || plot.grouping === 'percentStacked' ? `stack-${model.plots.indexOf(plot)}` : undefined
    const base = { name: series.name, itemStyle: { color }, lineStyle: { color, width: 2.5 }, ...(stacked ? { stack: stacked } : {}) }
    if (plot.type === 'scatter' || plot.type === 'bubble') {
      return { ...base, type: 'scatter', symbolSize: 8, data: series.values.map((value, index) => [series.xValues?.[index] ?? index + 1, value]) }
    }
    if (plot.type === 'line' || plot.type === 'radar') {
      return { ...base, type: 'line', smooth: Boolean(series.smooth), symbol: series.marker === 'none' ? 'none' : 'circle', symbolSize: 6, data: series.values }
    }
    if (plot.type === 'area') return { ...base, type: 'line', areaStyle: { color, opacity: 0.85 }, symbol: 'none', data: series.values }
    return {
      ...base,
      type: 'bar',
      data: series.values,
      barGap: `${-(plot.overlap ?? (stacked ? 100 : 0))}%`,
      barCategoryGap: `${Math.round(((plot.gapWidth ?? 150) / ((plot.gapWidth ?? 150) + 100)) * 100)}%`,
      label: { show: Boolean(model.dataLabels?.value), position: 'top', ...textStyle },
    }
  }))
  return option
}
