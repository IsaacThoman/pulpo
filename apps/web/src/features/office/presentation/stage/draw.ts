/**
 * Drawing a slide into the page for the editor stage, the slide show, and the presenter view:
 * the shared renderer's DOM, live ECharts charts in place of the static chart drawings, prompts in
 * empty placeholders while editing, and the geometry the text editor overlays.
 */
import type { AssetRef, ChartElement, Deck, Slide, SlideElement } from '@pulpo/office/presentation'
import { fontStack, h, partChain, renderSlide, toDom, type VNode } from '@pulpo/office/presentation/render'
import { ui } from '@/i18n/ui'
import { chartOption } from './chart-option'

/** The prompt an empty placeholder shows while editing ("Click to add title"). */
export function placeholderPrompt(type: string): string | undefined {
  switch (type) {
    case 'title':
    case 'ctrTitle':
      return ui("Click to add title")
    case 'subTitle':
      return ui("Click to add subtitle")
    case 'body':
    case 'obj':
    case 'tbl':
    case 'chart':
    case 'dgm':
    case 'media':
    case 'clipArt':
      return ui("Click to add text")
    case 'pic':
      return ui("Click to add text")
    default:
      return undefined
  }
}

type EChartsInstance = { setOption: (option: Record<string, unknown>) => void; dispose: () => void; resize: () => void }

let echartsModule: Promise<{ init: (element: HTMLElement, theme?: string | null, options?: Record<string, unknown>) => EChartsInstance }> | null = null

/** ECharts, with only the charts and parts slides use, loaded the first time a chart is drawn. */
function loadECharts() {
  echartsModule ??= Promise.all([import('echarts/core'), import('echarts/charts'), import('echarts/components'), import('echarts/renderers')]).then(
    ([core, charts, components, renderers]) => {
      core.use([charts.BarChart, charts.LineChart, charts.PieChart, charts.ScatterChart, components.GridComponent, components.LegendComponent, components.TitleComponent, components.TooltipComponent, renderers.SVGRenderer])
      return core as unknown as { init: (element: HTMLElement, theme?: string | null, options?: Record<string, unknown>) => EChartsInstance }
    },
    (error) => {
      echartsModule = null
      throw error
    },
  )
  return echartsModule
}

interface ChartEntry {
  key: string
  node: HTMLDivElement
  chart?: EChartsInstance
  disposed?: boolean
}

/**
 * Live charts of a drawing surface. A chart keeps its DOM across redraws while its data, size, and
 * colours stay the same, so typing elsewhere on the slide does not redraw it.
 */
export class ChartHost {
  private readonly entries = new Map<string, ChartEntry>()

  /** The renderer hook: a holder the chart is mounted into after drawing. */
  readonly placeholder = (element: ChartElement, size: { w: number; h: number }): VNode =>
    h('div', { 'data-echart': element.id }, { position: 'absolute', left: '0', top: '0', width: `${size.w}px`, height: `${size.h}px` })

  attach(root: HTMLElement, deck: Deck, slide: Slide): void {
    const seen = new Set<string>()
    const chain = partChain(deck, { slide })
    for (const holder of root.querySelectorAll<HTMLElement>('[data-echart]')) {
      const id = holder.dataset.echart ?? ''
      const element = findElement(slide.elements, id)
      if (!element || element.type !== 'chart' || seen.has(id)) continue
      seen.add(id)
      const width = Number.parseFloat(holder.style.width) || 1
      const height = Number.parseFloat(holder.style.height) || 1
      const fontSize = ((element.chart.textSize ?? 1800) / 100) * (96 / 72)
      const look = { colors: chain.colors, fontFamily: fontStack(chain.theme.fonts.minor.latin), fontSize }
      const key = JSON.stringify([element.chart, width, height, chain.theme.colors, chain.colors.clrMap, look.fontFamily])
      let entry = this.entries.get(id)
      if (!entry || entry.key !== key) {
        if (entry) this.dispose(entry)
        const node = holder.ownerDocument.createElement('div')
        node.style.cssText = `position:absolute;left:0;top:0;width:${width}px;height:${height}px;`
        node.setAttribute('role', 'img')
        node.setAttribute('aria-label', element.chart.title || element.name || ui("Chart"))
        const created: ChartEntry = { key, node }
        entry = created
        this.entries.set(id, created)
        void loadECharts().then((echarts) => {
          if (created.disposed) return
          created.chart = echarts.init(node, null, { renderer: 'svg', width, height })
          created.chart.setOption(chartOption(element.chart, look))
        }).catch(() => undefined)
      }
      holder.appendChild(entry.node)
    }
    for (const [id, entry] of this.entries) {
      if (seen.has(id)) continue
      this.dispose(entry)
      this.entries.delete(id)
    }
  }

  private dispose(entry: ChartEntry): void {
    entry.disposed = true
    entry.chart?.dispose()
  }

  destroy(): void {
    for (const entry of this.entries.values()) this.dispose(entry)
    this.entries.clear()
  }
}

function findElement(elements: readonly SlideElement[], id: string): SlideElement | undefined {
  for (const element of elements) {
    if (element.id === id) return element
    if (element.type === 'group') {
      const found = findElement(element.children, id)
      if (found) return found
    }
  }
  return undefined
}

/** Where the text editor goes: the drawn text frame of a shape, or a table cell's content box. */
export type TextFrameGeometry =
  | { kind: 'shape'; box: string; frame: string; inner: string }
  | { kind: 'cell'; left: number; top: number; width: number; height: number; padding: string; align: string; font: string }

export interface DrawOptions {
  assetUrl: (asset: AssetRef) => string | undefined
  /** Prompts in empty placeholders (edit mode). */
  prompts?: boolean
  charts?: ChartHost | null
  /** The text being edited: drawn hidden, and its geometry returned for the editor. */
  editing?: { elementId: string; cell?: { rowId: string; colId: string } } | null
  slideNumber?: number
  idPrefix?: string
}

/** A slide with the edited shape given a character, so an empty shape still draws its text frame. */
function withFrame(slide: Slide, elementId: string): Slide {
  const index = slide.elements.findIndex((element) => element.id === elementId)
  const element = slide.elements[index]
  if (!element || element.type !== 'shape') return slide
  const paragraphs = element.text?.paragraphs ?? []
  if (paragraphs.some((paragraph) => paragraph.runs.length)) return slide
  const first = paragraphs[0] ?? { props: {}, runs: [] }
  const text = { body: element.text?.body ?? {}, listStyle: element.text?.listStyle ?? [], paragraphs: [{ ...first, runs: [{ kind: 'text' as const, text: '\u200b', props: first.endProps ?? {} }] }] }
  const elements = [...slide.elements]
  elements[index] = { ...element, text }
  return { ...slide, elements }
}

/** Draws `slide` into `target` (replacing its content); returns the edited text's geometry. */
export function drawSlide(target: HTMLElement, deck: Deck, slide: Slide, options: DrawOptions): TextFrameGeometry | null {
  const editing = options.editing
  const drawn = editing && !editing.cell ? withFrame(slide, editing.elementId) : slide
  const rendered = renderSlide(deck, drawn, {
    assetUrl: options.assetUrl,
    ...(options.prompts ? { placeholderPrompt: placeholderPrompt } : {}),
    ...(options.charts ? { renderChart: options.charts.placeholder } : {}),
    ...(options.slideNumber !== undefined ? { slideNumber: options.slideNumber } : {}),
    ...(options.idPrefix ? { idPrefix: options.idPrefix } : {}),
  })
  const node = toDom(rendered.node, target.ownerDocument) as HTMLElement
  target.replaceChildren(node)
  options.charts?.attach(node, deck, slide)
  if (!editing) return null
  // Slide elements are drawn after the master's and layout's, so the last match is the slide's own.
  const boxes = node.querySelectorAll<HTMLElement>(`[data-element-id="${cssEscape(editing.elementId)}"]`)
  const box = boxes[boxes.length - 1]
  if (!box) return null
  if (editing.cell) {
    const cell = box.querySelector<HTMLElement>(`td[data-cell="${cssEscape(`${editing.cell.rowId}/${editing.cell.colId}`)}"]`)
    const table = cell?.closest('table')
    if (!cell || !table) return null
    for (const child of cell.children) (child as HTMLElement).style.visibility = 'hidden'
    return {
      kind: 'cell',
      left: box.offsetLeft + table.offsetLeft + cell.offsetLeft,
      top: box.offsetTop + table.offsetTop + cell.offsetTop,
      width: cell.offsetWidth,
      height: cell.offsetHeight,
      padding: cell.style.padding,
      align: cell.style.verticalAlign,
      font: cell.style.fontFamily,
    }
  }
  const frame = box.querySelector<HTMLElement>(`[data-text-for="${cssEscape(editing.elementId)}"]`)
  if (!frame) return null
  frame.style.visibility = 'hidden'
  return {
    kind: 'shape',
    box: box.style.cssText,
    frame: frame.style.cssText,
    inner: (frame.firstElementChild as HTMLElement | null)?.style.cssText ?? '',
  }
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(value) : value.replace(/["\\]/g, '\\$&')
}
