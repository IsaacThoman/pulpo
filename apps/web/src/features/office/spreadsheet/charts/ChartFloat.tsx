/**
 * A chart on the grid. Univer places it (a DOM drawing anchored to cells, moved and resized with
 * Univer's handles); this component draws it with ECharts from the model's spec and the sheet's
 * computed values, and redraws when either changes.
 */
import { useEffect, useRef } from 'react'
import * as echarts from 'echarts/core'
import { BarChart, LineChart, PieChart, RadarChart, ScatterChart } from 'echarts/charts'
import { GridComponent, LegendComponent, RadarComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { LegacyGridContainLabel } from 'echarts/features'
import { CanvasRenderer } from 'echarts/renderers'
import { ui } from '@/i18n/ui'
import { chartOption, makeResolver } from './chart-option'
import { chartHosts, findChart, univerValues } from './chart-host'

echarts.use([LegacyGridContainLabel, BarChart, LineChart, PieChart, RadarChart, ScatterChart, GridComponent, LegendComponent, RadarComponent, TitleComponent, TooltipComponent, CanvasRenderer])

export function ChartFloat({ data }: { data?: { id?: string; host?: string; sheetId?: string } }) {
  const element = useRef<HTMLDivElement>(null)
  const id = data?.id
  const hostId = data?.host
  useEffect(() => {
    const host = hostId ? chartHosts.get(hostId) : undefined
    const node = element.current
    if (!host || !node || !id) return
    const chart = echarts.init(node, null, { renderer: 'canvas' })
    let frame = 0
    const draw = () => {
      frame = 0
      const found = findChart(host.bridge, id, data?.sheetId)
      if (!found) return
      const sheetName = host.bridge.model.sheet(found.sheetId)?.name ?? ''
      try {
        chart.setOption(chartOption(found.drawing.chart, makeResolver(sheetName, univerValues(host.bridge)), host.theme()), true)
      } catch {
        chart.clear()
      }
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw)
    }
    draw()
    const unsubscribe = host.subscribe(schedule)
    const observer = new ResizeObserver(() => chart.resize())
    observer.observe(node)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      unsubscribe()
      observer.disconnect()
      chart.dispose()
    }
  }, [id, hostId, data?.sheetId])
  const host = hostId ? chartHosts.get(hostId) : undefined
  const edit = () => {
    if (!host || !id || host.readOnly()) return
    const found = findChart(host.bridge, id, data?.sheetId)
    if (found) host.edit(found.sheetId, id)
  }
  return (
    <div
      ref={element}
      data-spreadsheet-chart={id}
      className="size-full rounded-md border border-border bg-background shadow-sm focus-visible:ring-2 focus-visible:ring-ring"
      role={host?.readOnly() ? 'img' : 'button'}
      tabIndex={host?.readOnly() ? undefined : 0}
      aria-label={host?.readOnly() ? ui('Chart') : ui('Edit chart')}
      onDoubleClick={edit}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        edit()
      }}
    />
  )
}
