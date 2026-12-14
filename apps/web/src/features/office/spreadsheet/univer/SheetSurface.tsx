/**
 * The spreadsheet surface: Univer mounted on the document's Y.Doc through `SheetBridge`. Loaded
 * lazily (Univer is a large chunk of its own). When the bridge reports that Univer and the model
 * may have diverged, the surface is rebuilt from the Y.Doc, which is the truth.
 */
import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import type { Awareness } from 'y-protocols/awareness'
import { CommandType, LifecycleService, LifecycleStages, UserManagerService, type Univer } from '@univerjs/core'
import type { FUniver } from '@univerjs/presets'
import { IWorkbenchService } from '@univerjs/ui'
import { Workbook } from '@pulpo/office/spreadsheet'
import { ChartFloat } from '../charts/ChartFloat'
import { chartHosts, type ChartHost } from '../charts/chart-host'
import type { ChartTheme } from '../charts/chart-option'
import { SheetBridge } from './bridge'
import { SheetController } from './controller'
import { createSheetsUniver, type SheetLocale } from './create'
import { CHART_COMPONENT, type SheetAssets } from './plugins'
import { PresenceLayer } from './PresenceLayer'
import { publishSelection } from './presence'
import { WORKBOOK_UNIT_ID, workbookToUniver } from './snapshot'
import { cssColorToRgb, pulpoUniverTheme } from './theme'

export interface SheetSurfaceProps {
  doc: Y.Doc
  awareness?: Awareness | null
  user: { id: string; name: string }
  locale: SheetLocale
  readOnly: boolean
  assets?: SheetAssets
  onController: (controller: SheetController | null) => void
  onEditChart: (sheetId: string, id: string) => void
  /** Rebuilding did not help: the surface gave up. */
  onNotice?: (message: string) => void
  onFatal?: (error: unknown) => void
}

const isDark = () => document.documentElement.classList.contains('dark')

/** Rebuilds allowed within a minute before the surface gives up. */
const MAX_REBUILDS = 3

function cssToken(name: string, fallback: string, backdrop?: [number, number, number]): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  const rgb = value ? cssColorToRgb(value, backdrop) : null
  return rgb ? `rgb(${rgb.join(',')})` : fallback
}

function chartTheme(): ChartTheme {
  const background = cssToken('--background', '#fff')
  return {
    text: cssToken('--foreground', '#111'),
    muted: cssToken('--muted-foreground', '#666'),
    grid: cssToken('--border', '#ddd', cssColorToRgb(background) ?? undefined),
    background,
    fontFamily: getComputedStyle(document.body).fontFamily || 'sans-serif',
  }
}

interface Mounted {
  univer: Univer
  api: FUniver
  bridge: SheetBridge
  controller: SheetController
  dispose: () => void
}

function mount(container: HTMLElement, props: SheetSurfaceProps, callbacks: { activeSheet?: string; onBroken: (error: unknown) => void; chartListeners: Set<() => void> }): Mounted {
  const dark = isDark()
  // Each mount gets its own element: a previous Univer may still be tearing down in the old one.
  const host = document.createElement('div')
  host.className = 'size-full'
  container.append(host)
  const disposers: Array<() => void> = []
  const dispose = () => {
    for (const release of disposers.splice(0).reverse()) release()
    host.remove()
  }
  try {
    const { univer, api } = createSheetsUniver(host, { locale: props.locale, dark })
    // Univer tears down React roots of its own, outside React's commit.
    disposers.push(() => setTimeout(() => univer.dispose(), 0))
    const instance = connect(univer, api, props, callbacks, disposers)
    return { ...instance, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

function connect(univer: Univer, api: FUniver, props: SheetSurfaceProps, callbacks: Parameters<typeof mount>[2], disposers: Array<() => void>): Omit<Mounted, 'dispose'> {
  const dark = isDark()
  api.setTheme(pulpoUniverTheme(dark))
  api.registerComponent(CHART_COMPONENT, ChartFloat as never)
  try {
    // Univer's local permission service grants by the id's role prefix: owners edit, readers view.
    univer.__getInjector().get(UserManagerService).setCurrentUser({ userID: `${props.readOnly ? 'Reader' : 'Owner'}_${props.user.id}`, name: props.user.name })
  } catch {
    // Comments then show Univer's default user.
  }
  const model = new Workbook(props.doc)
  const book = api.createWorkbook(workbookToUniver(model, 'Workbook'))
  const active = callbacks.activeSheet ?? model.root.get('activeSheet')
  if (typeof active === 'string' && model.sheet(active)?.state === 'visible') {
    const sheet = book.getSheetBySheetId(active)
    if (sheet) book.setActiveSheet(sheet)
  }

  let controller: SheetController | null = null
  const bridge = new SheetBridge(univer, props.doc, {
    assets: props.assets,
    readOnly: props.readOnly,
    onError: callbacks.onBroken,
    onNotice: props.onNotice,
    onHistory: (history) => controller?.setHistory(history),
    getSelection: () => {
      const selection = controller?.selection()
      return selection ? { sheetId: selection.sheetId, range: selection.range } : null
    },
    onRestoreSelection: (place) => {
      const workbook = api.getActiveWorkbook()
      const sheet = workbook?.getSheetBySheetId(place.sheetId)
      if (!workbook || !sheet) return
      if (workbook.getActiveSheet().getSheetId() !== place.sheetId) workbook.setActiveSheet(sheet)
      sheet.getRange(place.range.startRow, place.range.startColumn, place.range.endRow - place.range.startRow + 1, place.range.endColumn - place.range.startColumn + 1).activate()
    },
  })
  disposers.push(() => bridge.dispose(), () => {
    if (props.awareness) publishSelection(props.awareness, null)
  })
  bridge.pushAll()
  controller = new SheetController(univer, api, bridge)
  const ctl = controller

  if (props.readOnly) api.getActiveWorkbook()?.setEditable(false)

  // Chrome state, presence, and charts follow Univer's changes.
  const notifyCharts = () => {
    for (const listener of callbacks.chartListeners) listener()
  }
  const publish = () => {
    const current = ctl.selection()
    if (props.awareness) publishSelection(props.awareness, current ? { sheetId: current.sheetId, range: { startRow: current.range.startRow, endRow: current.range.endRow, startColumn: current.range.startColumn, endColumn: current.range.endColumn } } : null)
  }
  const command = ctl.onCommand((info) => {
    ctl.refresh()
    if (info.type === CommandType.MUTATION && info.id === 'formula.mutation.set-formula-calculation-result') notifyCharts()
    if (info.id === 'sheet.operation.set-worksheet-active') queueMicrotask(() => bridge.measureRows())
    if (info.id === 'sheet.operation.set-selections' || info.id === 'sheet.operation.set-worksheet-active') publish()
  })
  publish()
  const onDocUpdate = () => notifyCharts()
  props.doc.on('afterTransaction', onDocUpdate)
  disposers.push(() => command.dispose(), () => props.doc.off('afterTransaction', onDocUpdate))

  const chartHost: ChartHost = {
    bridge,
    theme: chartTheme,
    edit: (sheetId, id) => props.onEditChart(sheetId, id),
    subscribe: (listener) => {
      callbacks.chartListeners.add(listener)
      return () => callbacks.chartListeners.delete(listener)
    },
    readOnly: () => props.readOnly,
  }
  chartHosts.set(bridge.hostId, chartHost)
  disposers.push(() => chartHosts.delete(bridge.hostId))

  // Dark mode and color themes: Pulpo switches classes on <html> and swaps theme stylesheets.
  let themeFrame = 0
  let currentTheme = JSON.stringify(pulpoUniverTheme(dark))
  let currentDark = dark
  const retheme = () => {
    if (themeFrame) return
    themeFrame = requestAnimationFrame(() => {
      themeFrame = 0
      const nowDark = isDark()
      const theme = pulpoUniverTheme(nowDark)
      const key = JSON.stringify(theme)
      if (nowDark === currentDark && key === currentTheme) return
      currentTheme = key
      currentDark = nowDark
      api.toggleDarkMode(nowDark)
      api.setTheme(theme)
      notifyCharts()
    })
  }
  const htmlObserver = new MutationObserver(retheme)
  htmlObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
  const headObserver = new MutationObserver(retheme)
  headObserver.observe(document.head, { childList: true, subtree: true, characterData: true })
  disposers.push(() => htmlObserver.disconnect(), () => headObserver.disconnect(), () => cancelAnimationFrame(themeFrame))

  ctl.refresh()
  return { univer, api, bridge, controller: ctl }
}

/**
 * Resolves once the grid takes input: Univer has rendered and removed its loading skeleton (an
 * invisible overlay that swallows clicks for two frames after rendering).
 */
function whenInteractive(univer: Univer, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  const injector = univer.__getInjector()
  return injector.get(LifecycleService).onStage(LifecycleStages.Rendered).catch(() => undefined).then(() => new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let workbench: IWorkbenchService | null = null
    try {
      workbench = injector.get(IWorkbenchService)
    } catch {
      // No workbench: nothing covers the grid.
    }
    if (!workbench) {
      resolve()
      return
    }
    let settled = false
    let rafId = 0
    let subscription: { unsubscribe: () => void } | null = null
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (rafId) cancelAnimationFrame(rafId)
      signal.removeEventListener('abort', finish)
      const sub = subscription
      subscription = null
      if (sub) queueMicrotask(() => sub.unsubscribe())
      resolve()
    }
    const timer = setTimeout(finish, 2000)
    signal.addEventListener('abort', finish, { once: true })
    subscription = workbench.skeletonVisible$.subscribe((visible) => {
      if (visible || settled) return
      clearTimeout(timer)
      const sub = subscription
      subscription = null
      if (sub) queueMicrotask(() => sub.unsubscribe())
      // React removes the overlay on its next render.
      rafId = requestAnimationFrame(() => {
        rafId = 0
        finish()
      })
    })
  }))
}

export default function SheetSurface(props: SheetSurfaceProps) {
  const container = useRef<HTMLDivElement>(null)
  const [generation, setGeneration] = useState(0)
  const [mounted, setMounted] = useState<Mounted | null>(null)
  const latest = useRef(props)
  latest.current = props
  const lastSheet = useRef<{ doc: Y.Doc; id: string } | null>(null)
  const rebuilds = useRef<number[]>([])
  const { doc, locale, readOnly, assets, awareness, user } = props
  const { id: userId, name: userName } = user

  useEffect(() => {
    const element = container.current
    if (!element) return
    let broken = false
    const chartListeners = new Set<() => void>()
    const abort = new AbortController()
    const onBroken = (error: unknown) => {
      if (broken || disposed) return
      broken = true
      const now = Date.now()
      rebuilds.current = rebuilds.current.filter((time) => now - time < 60_000)
      if (rebuilds.current.length >= MAX_REBUILDS) {
        latest.current.onFatal?.(error)
        return
      }
      rebuilds.current.push(now)
      // Rebuild from the Y.Doc after the current transaction finishes.
      setTimeout(() => setGeneration((value) => value + 1), 0)
    }
    let instance: Mounted | null = null
    let disposed = false
    // Created a task later, so React's StrictMode mount-unmount-mount never makes two Univers
    // (two live instances on one page interfere), and after the previous one's teardown task.
    const timer = setTimeout(() => {
      try {
        instance = mount(element, { ...latest.current, onEditChart: (sheetId, id) => latest.current.onEditChart(sheetId, id) }, { onBroken, chartListeners, activeSheet: lastSheet.current?.doc === doc ? lastSheet.current.id : undefined })
      } catch (error) {
        onBroken(error)
        return
      }
      const current = instance
      // The chrome gets the controller once the grid has rendered: before that, typed keys don't
      // open the cell editor yet.
      void whenInteractive(current.univer, abort.signal).then(() => {
        if (disposed || broken) return
        current.bridge.measureRows()
        setMounted(current)
        latest.current.onController(current.controller)
      })
    }, 0)
    return () => {
      disposed = true
      abort.abort()
      clearTimeout(timer)
      if (!instance) return
      const id = instance.controller.activeSheetId()
      lastSheet.current = id ? { doc, id } : null
      latest.current.onController(null)
      setMounted(null)
      instance.dispose()
    }
  }, [doc, locale, readOnly, assets, awareness, userId, userName, generation])

  return (
    <div className="relative size-full" data-spreadsheet-surface>
      <div ref={container} className="pulpo-univer size-full" data-unit={WORKBOOK_UNIT_ID} />
      {mounted && props.awareness && <PresenceLayer controller={mounted.controller} awareness={props.awareness} container={container} />}
    </div>
  )
}
