import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type WheelEvent } from 'react'
import type { Slide, SlideElement, Xfrm } from '@pulpo/office/presentation'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import type { Tool } from '../controller'
import { useAssetsVersion, useController, useDeck, usePeerPlaces, useWorkspace } from '../hooks'
import {
  bounds, center, constrainMove, EMU_PER_INCH, EMU_PER_PX, hitBox, rectFrom, resizeBox, rotationAt, scaleInto, snapMove, snapResize, snapTargets,
  type Box, type Guide, type Handle, type Point, type SnapTargets,
} from '../model/geometry'
import { effectiveXfrm, elementBox, isLine, lineEnds, lineXfrm, nearestSite, scaleTable, toBox } from '../model/ops'
import { cellTextContext, shapeTextContext } from '../text/style-context'
import { refreshTextStyles } from '../text/editor'
import { ContextMenu, type ContextMenuState } from '../ContextMenu'
import { useElementMenu } from '../menus'
import { ChartHost, drawSlide, type TextFrameGeometry } from './draw'
import { SelectionOverlay, type OverlayItem, type PeerOutline } from './SelectionOverlay'
import { TextLayer, type CaretStart } from './TextLayer'

/** Room around the slide, in screen pixels. */
const PAD = 32
const SNAP_PX = 6
const DRAG_THRESHOLD = 3

interface Preview {
  boxes: Map<string, { box: Box; flipH?: boolean; flipV?: boolean }>
}

type Drag =
  | { kind: 'pending'; start: Point; client: Point; id: string; wasSelected: boolean; toggle: boolean }
  | { kind: 'move'; start: Point; ids: string[]; boxes: Map<string, Box>; bounds: Box; targets: SnapTargets }
  | { kind: 'resize'; handle: Handle; ids: string[]; boxes: Map<string, Box>; bounds: Box; targets: SnapTargets; aspect: boolean }
  | { kind: 'rotate'; id: string; box: Box }
  | { kind: 'line-end'; id: string; end: 0 | 1; ends: [Point, Point] }
  | { kind: 'marquee'; start: Point; additive: boolean; base: string[] }
  | { kind: 'create'; tool: Exclude<Tool, { kind: 'select' }>; start: Point }

const TEXT_TYPES = new Set(['shape', 'table'])

function canEditText(element: SlideElement | undefined): boolean {
  if (!element || !TEXT_TYPES.has(element.type)) return false
  return !(element.type === 'shape' && element.connector) && !isLine(element)
}

/** A slide with drag previews applied (tables scale their grid with their box). */
function previewSlide(slide: Slide, preview: Preview | null): Slide {
  if (!preview?.boxes.size) return slide
  return {
    ...slide,
    elements: slide.elements.map((element) => {
      const next = preview.boxes.get(element.id)
      if (!next) return element
      const xfrm: Xfrm = { ...element.xfrm, x: next.box.x, y: next.box.y, w: next.box.w, h: next.box.h, ...(next.box.rot ? { rot: next.box.rot } : { rot: undefined }) }
      if (next.flipH !== undefined) xfrm.flipH = next.flipH || undefined
      if (next.flipV !== undefined) xfrm.flipV = next.flipV || undefined
      if (element.type === 'table' && element.xfrm) {
        const sx = element.xfrm.w ? next.box.w / element.xfrm.w : 1
        const sy = element.xfrm.h ? next.box.h / element.xfrm.h : 1
        return { ...element, xfrm, columns: element.columns.map((column) => ({ ...column, w: column.w * sx })), rows: element.rows.map((row) => ({ ...row, h: row.h * sy })) }
      }
      return { ...element, xfrm } as SlideElement
    }),
  }
}

/**
 * The slide being edited, scaled to fit (or zoomed), with selection, transform handles, smart
 * guides, drawing new shapes and lines, in-place text editing, drag-and-drop pictures, and the
 * context menu.
 */
export function Stage({ editable }: { editable: boolean }) {
  const controller = useController()
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const selection = useWorkspace((state) => state.selection)
  const editing = useWorkspace((state) => state.editing)
  const tool = useWorkspace((state) => state.tool)
  const zoom = useWorkspace((state) => state.zoom)
  const fitScale = useWorkspace((state) => state.fitScale)
  const assetsVersion = useAssetsVersion()
  const peers = usePeerPlaces()
  const slide = deck.slides.find((item) => item.id === slideId)

  const viewport = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const target = useRef<HTMLDivElement>(null)
  const charts = useMemo(() => new ChartHost(), [])
  useEffect(() => () => charts.destroy(), [charts])
  const caret = useRef<CaretStart | null>(null)
  const drag = useRef<Drag | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [guides, setGuides] = useState<Guide[]>([])
  const [marquee, setMarquee] = useState<Box | null>(null)
  const [ghost, setGhost] = useState<{ box?: Box; line?: [Point, Point] } | null>(null)
  const [geometry, setGeometry] = useState<TextFrameGeometry | null>(null)
  const [viewportSize, setViewportSize] = useState({ w: 0, h: 0 })
  const [menu, setMenu] = useState<ContextMenuState | null>(null)
  const elementMenu = useElementMenu(editable)

  const slideW = deck.size.cx / EMU_PER_PX
  const slideH = deck.size.cy / EMU_PER_PX
  const scale = zoom === 'fit' ? fitScale : zoom

  // Fit the slide to the view, and follow the view's size.
  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => {
      const w = element.clientWidth
      const h = element.clientHeight
      setViewportSize((previous) => (previous.w === w && previous.h === h ? previous : { w, h }))
      if (w > 0 && h > 0) {
        const fit = Math.max(0.05, Math.min((w - PAD * 2) / slideW, (h - PAD * 2) / slideH))
        if (Math.abs(controller.state.getState().fitScale - fit) > 0.0005) controller.state.setState({ fitScale: fit })
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // Rescaling the stage also resizes its scroll area. Wait until the current
    // resize delivery is over before changing layout during a panel drag.
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    })
    observer.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [controller, slideW, slideH])

  const drawn = useMemo(() => (slide ? previewSlide(slide, preview) : undefined), [slide, preview])

  // Draw the slide; while text is edited, its frame is drawn hidden and the editor sits on it.
  const geometryKey = useRef('')
  useLayoutEffect(() => {
    const element = target.current
    if (!element || !drawn) {
      element?.replaceChildren()
      return
    }
    const next = drawSlide(element, deck, drawn, {
      assetUrl: controller.assets.url,
      prompts: editable,
      charts,
      editing: editing && editing.slideId === drawn.id ? editing : null,
      idPrefix: 'stage-',
    })
    const key = JSON.stringify(next)
    if (key !== geometryKey.current) {
      geometryKey.current = key
      setGeometry(next)
    }
    // The text editor styles its text from the same deck.
    if (editing && editing.slideId === drawn.id) {
      const edited = drawn.elements.find((item) => item.id === editing.elementId)
      if (edited?.type === 'table' && editing.cell) controller.textContext = cellTextContext(deck, drawn, edited, editing.cell.rowId, editing.cell.colId, controller.assets.url)
      else if (edited) controller.textContext = shapeTextContext(deck, drawn, edited, controller.assets.url)
      if (controller.textEditor) refreshTextStyles(controller.textEditor)
    } else controller.textContext = null
  }, [deck, drawn, editing, editable, assetsVersion, controller, charts])

  /* ------------------------------------------------------------------ geometry helpers */

  const toSlide = useCallback((event: { clientX: number; clientY: number }): Point => {
    const rect = host.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return { x: ((event.clientX - rect.left) / scale) * EMU_PER_PX, y: ((event.clientY - rect.top) / scale) * EMU_PER_PX }
  }, [scale])

  const boxOf = useCallback((element: SlideElement): Box | null => {
    const previewed = preview?.boxes.get(element.id)
    if (previewed) return previewed.box
    return slide ? elementBox(deck, slide, element) : null
  }, [deck, slide, preview])

  /** The topmost element under a point (lines and thin shapes get a few pixels of slack). */
  const hitTest = useCallback((point: Point): SlideElement | undefined => {
    if (!slide) return undefined
    const tolerance = (4 / scale) * EMU_PER_PX
    for (let i = slide.elements.length - 1; i >= 0; i -= 1) {
      const element = slide.elements[i]!
      if (element.hidden) continue
      const box = boxOf(element)
      if (!box) continue
      const thin = box.w * (scale / EMU_PER_PX) < 8 || box.h * (scale / EMU_PER_PX) < 8
      if (hitBox(point, box, thin || isLine(element) ? tolerance * 1.5 : 0)) return element
    }
    return undefined
  }, [slide, boxOf, scale])

  const others = useCallback((ids: readonly string[]): Box[] => {
    if (!slide) return []
    return slide.elements.filter((element) => !ids.includes(element.id) && !element.hidden).map((element) => elementBox(deck, slide, element)).filter((box): box is Box => box !== null)
  }, [deck, slide])

  /* ------------------------------------------------------------------ text editing */

  const startEditing = useCallback((element: SlideElement, start: CaretStart, cell?: { rowId: string; colId: string }) => {
    if (!slide || !editable) return
    caret.current = start
    controller.beginEditing({ slideId: slide.id, elementId: element.id, ...(cell ? { cell } : {}) })
  }, [controller, editable, slide])

  const cellAt = (event: { clientX: number; clientY: number }): { rowId: string; colId: string } | undefined => {
    const cell = (event as MouseEvent).target instanceof Element ? ((event as MouseEvent).target as Element).ownerDocument.elementsFromPoint(event.clientX, event.clientY).find((item) => item.matches('td[data-cell]')) : undefined
    const value = cell?.getAttribute('data-cell')
    if (!value) return undefined
    const [rowId, colId] = value.split('/')
    return rowId && colId ? { rowId, colId } : undefined
  }

  /* ------------------------------------------------------------------ pointer */

  const finishDrag = useCallback(() => {
    drag.current = null
    setPreview(null)
    setGuides([])
    setMarquee(null)
    setGhost(null)
  }, [])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !slide) return
    const element = event.target as HTMLElement
    // Typing, selecting text, and clicking in the editor belong to the editor.
    if (element.closest('[data-text-layer] .ProseMirror')) return
    viewport.current?.focus({ preventScroll: true })
    controller.state.setState({ focus: 'stage' })
    const point = toSlide(event)
    const handle = element.closest<HTMLElement>('[data-handle]')?.dataset.handle
    const state = controller.state.getState()
    if (handle && editable) {
      event.preventDefault()
      viewport.current?.setPointerCapture(event.pointerId)
      const items = slide.elements.filter((item) => state.selection.includes(item.id))
      if (handle === 'rotate' && items[0]) {
        const box = boxOf(items[0])
        if (box) drag.current = { kind: 'rotate', id: items[0].id, box }
        return
      }
      if ((handle === 'start' || handle === 'end') && items[0]) {
        const xfrm = effectiveXfrm(deck, slide, items[0])
        if (xfrm) drag.current = { kind: 'line-end', id: items[0].id, end: handle === 'start' ? 0 : 1, ends: lineEnds(xfrm) }
        return
      }
      const boxes = new Map(items.map((item) => [item.id, boxOf(item)] as const).filter((entry): entry is [string, Box] => entry[1] !== null))
      const all = [...boxes.values()]
      const box = all.length === 1 ? all[0]! : bounds(all)
      if (!box) return
      if (state.editing) controller.endEditing()
      drag.current = {
        kind: 'resize', handle: handle as Handle, ids: [...boxes.keys()], boxes, bounds: box, targets: snapTargets(others([...boxes.keys()]), { w: deck.size.cx, h: deck.size.cy }),
        aspect: items.length === 1 && (items[0]!.type === 'picture' || items[0]!.type === 'chart'),
      }
      return
    }
    if (tool.kind !== 'select' && editable) {
      event.preventDefault()
      viewport.current?.setPointerCapture(event.pointerId)
      if (state.editing) controller.endEditing()
      drag.current = { kind: 'create', tool, start: point }
      return
    }
    const hit = hitTest(point)
    if (hit) {
      if (state.editing && state.editing.elementId === hit.id && hit.type === 'table') {
        const cell = cellAt(event)
        if (cell) {
          startEditing(hit, { at: { x: event.clientX, y: event.clientY } }, cell)
          return
        }
      }
      const wasSelected = state.selection.includes(hit.id)
      const toggle = event.shiftKey || event.metaKey || event.ctrlKey
      // Wait for pointer-up to distinguish a Shift-click from a constrained drag.
      if (toggle && !editable) controller.select([hit.id], 'toggle')
      if (!toggle && (!wasSelected || state.editing)) controller.select([hit.id])
      if (editable) {
        viewport.current?.setPointerCapture(event.pointerId)
        drag.current = { kind: 'pending', start: point, client: { x: event.clientX, y: event.clientY }, id: hit.id, wasSelected: wasSelected && !state.editing, toggle }
      }
      return
    }
    // Empty space: start a marquee.
    if (state.editing) controller.endEditing()
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    if (!additive) controller.clearSelection()
    viewport.current?.setPointerCapture(event.pointerId)
    drag.current = { kind: 'marquee', start: point, additive, base: additive ? state.selection : [] }
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || !slide) return
    const point = toSlide(event)
    const threshold = (SNAP_PX / scale) * EMU_PER_PX
    const snapping = !event.altKey
    switch (current.kind) {
      case 'pending': {
        if (Math.hypot(event.clientX - current.client.x, event.clientY - current.client.y) < DRAG_THRESHOLD) return
        if (current.toggle && !current.wasSelected) controller.select([current.id])
        const ids = controller.state.getState().selection
        const items = slide.elements.filter((item) => ids.includes(item.id))
        const boxes = new Map(items.map((item) => [item.id, boxOf(item)] as const).filter((entry): entry is [string, Box] => entry[1] !== null))
        const box = bounds([...boxes.values()])
        if (!box) return
        drag.current = { kind: 'move', start: current.start, ids: [...boxes.keys()], boxes, bounds: box, targets: snapTargets(others([...boxes.keys()]), { w: deck.size.cx, h: deck.size.cy }) }
        onPointerMove(event)
        return
      }
      case 'move': {
        let delta = { x: point.x - current.start.x, y: point.y - current.start.y }
        if (event.shiftKey) delta = constrainMove(delta.x, delta.y)
        const moved = { ...current.bounds, x: current.bounds.x + delta.x, y: current.bounds.y + delta.y }
        const snap = snapping ? snapMove(moved, current.targets, threshold, { x: !event.shiftKey || delta.x !== 0, y: !event.shiftKey || delta.y !== 0 }) : { dx: 0, dy: 0, guides: [] }
        const boxes = new Map<string, { box: Box }>()
        for (const [id, box] of current.boxes) boxes.set(id, { box: { ...box, x: box.x + delta.x + snap.dx, y: box.y + delta.y + snap.dy } })
        setPreview({ boxes })
        setGuides(snap.guides)
        return
      }
      case 'resize': {
        const single = current.boxes.size === 1
        const start = current.bounds
        let next = resizeBox(start, current.handle, point, { keepAspect: current.aspect !== event.shiftKey, fromCenter: event.altKey })
        let snapped: Guide[] = []
        if (snapping && !event.shiftKey && !next.rot) {
          const result = snapResize(next, current.handle, current.targets, threshold)
          next = result.box
          snapped = result.guides
        }
        const boxes = new Map<string, { box: Box }>()
        if (single) boxes.set([...current.boxes.keys()][0]!, { box: next })
        else for (const [id, box] of current.boxes) boxes.set(id, { box: scaleInto(box, start, next) })
        setPreview({ boxes })
        setGuides(snapped)
        return
      }
      case 'rotate': {
        const rot = rotationAt(center(current.box), point, event.shiftKey)
        setPreview({ boxes: new Map([[current.id, { box: { ...current.box, rot } }]]) })
        return
      }
      case 'line-end': {
        const ends: [Point, Point] = [...current.ends]
        let end = point
        const site = nearestSite(deck, slide, point, (10 / scale) * EMU_PER_PX, new Set([current.id]))
        if (site) end = site.point
        else if (event.shiftKey) end = snapAngle(current.ends[current.end === 0 ? 1 : 0], point)
        ends[current.end] = end
        const xfrm = lineXfrm(ends[0], ends[1])
        setPreview({ boxes: new Map([[current.id, { box: toBox(xfrm), flipH: Boolean(xfrm.flipH), flipV: Boolean(xfrm.flipV) }]]) })
        return
      }
      case 'marquee':
        setMarquee(rectFrom(current.start, point))
        return
      case 'create': {
        if (current.tool.kind === 'line') {
          let end = point
          const site = nearestSite(deck, slide, point, (10 / scale) * EMU_PER_PX, new Set())
          if (site) end = site.point
          else if (event.shiftKey) end = snapAngle(current.start, point)
          setGhost({ line: [current.start, end] })
        } else {
          let box = rectFrom(current.start, point)
          if (event.shiftKey) {
            const side = Math.max(box.w, box.h)
            box = { ...box, w: side, h: side, x: point.x < current.start.x ? current.start.x - side : current.start.x, y: point.y < current.start.y ? current.start.y - side : current.start.y }
          }
          setGhost({ box })
        }
      }
    }
  }

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current
    if (!current || !slide) {
      finishDrag()
      return
    }
    viewport.current?.releasePointerCapture?.(event.pointerId)
    const point = toSlide(event)
    switch (current.kind) {
      case 'pending': {
        if (current.toggle) {
          controller.select([current.id], 'toggle')
          break
        }
        if (controller.state.getState().selection.length > 1) {
          controller.select([current.id])
          break
        }
        // A click on a selected text shape starts typing there.
        const element = slide.elements.find((item) => item.id === current.id)
        const prompt = element?.type === 'shape' && element.placeholder && !element.text?.paragraphs.some((paragraph) => paragraph.runs.length)
        if (element && (current.wasSelected || prompt) && canEditText(element)) {
          const cell = element.type === 'table' ? cellAt(event) : undefined
          if (element.type !== 'table' || cell) startEditing(element, { at: { x: event.clientX, y: event.clientY } }, cell)
        }
        break
      }
      case 'move':
      case 'resize':
      case 'rotate': {
        if (!preview) break
        const changes = [...preview.boxes].map(([id, value]) => ({ id, box: value.box }))
        if (current.kind === 'resize') {
          const tables = slide.elements.filter((item) => item.type === 'table' && preview.boxes.has(item.id))
          for (const table of tables) if (table.type === 'table') scaleTable(controller.doc, slide.id, table, preview.boxes.get(table.id)!.box)
          controller.setBoxes(changes.filter((change) => !tables.some((table) => table.id === change.id)))
        } else controller.setBoxes(changes)
        break
      }
      case 'line-end': {
        const value = preview?.boxes.get(current.id)
        if (!value) break
        const site = nearestSite(deck, slide, point, (10 / scale) * EMU_PER_PX, new Set([current.id]))
        const element = slide.elements.find((item) => item.id === current.id)
        controller.setBoxes([{ id: current.id, box: value.box, flipH: value.flipH, flipV: value.flipV }])
        if (element?.type === 'shape' && element.connector) {
          const key = current.end === 0 ? 'start' : 'end'
          const connector = { ...element.connector }
          if (site) connector[key] = { id: site.id, idx: site.idx }
          else delete connector[key]
          controller.setElementKeys([current.id], { connector })
        }
        break
      }
      case 'marquee': {
        const area = rectFrom(current.start, point)
        if (area.w > EMU_PER_PX * 2 || area.h > EMU_PER_PX * 2) {
          const inside = slide.elements.filter((element) => {
            if (element.hidden) return false
            const box = elementBox(deck, slide, element)
            const b = box && bounds([box])
            return b && b.x >= area.x && b.y >= area.y && b.x + b.w <= area.x + area.w && b.y + b.h <= area.y + area.h
          }).map((element) => element.id)
          controller.select([...new Set([...current.base, ...inside])])
        }
        break
      }
      case 'create':
        createFromDrag(current.tool, current.start, point, event.shiftKey)
        break
    }
    finishDrag()
  }

  const createFromDrag = (kind: Exclude<Tool, { kind: 'select' }>, start: Point, end: Point, square: boolean) => {
    if (!slide) return
    const small = Math.abs(end.x - start.x) < EMU_PER_PX * 4 && Math.abs(end.y - start.y) < EMU_PER_PX * 4
    if (kind.kind === 'line') {
      const startSite = nearestSite(deck, slide, start, (10 / scale) * EMU_PER_PX, new Set())
      const endSite = nearestSite(deck, slide, end, (10 / scale) * EMU_PER_PX, new Set())
      let to = endSite?.point ?? (square ? snapAngle(start, end) : end)
      const from = startSite?.point ?? start
      if (small) to = { x: from.x + EMU_PER_INCH * 1.5, y: from.y }
      controller.insertLine(kind.name, from, to, { ...(startSite ? { start: { id: startSite.id, idx: startSite.idx } } : {}), ...(endSite && !small ? { end: { id: endSite.id, idx: endSite.idx } } : {}) })
      return
    }
    let box = rectFrom(start, end)
    if (square) {
      const side = Math.max(box.w, box.h)
      box = { ...box, w: side, h: side, x: end.x < start.x ? start.x - side : start.x, y: end.y < start.y ? start.y - side : start.y }
    }
    if (kind.kind === 'textbox') {
      if (small) box = { x: start.x, y: start.y, w: 3 * EMU_PER_INCH, h: 0.5 * EMU_PER_INCH, rot: 0 }
      caret.current = { end: true }
      controller.insertTextBox({ ...box, h: Math.max(box.h, 0.4 * EMU_PER_INCH) })
      return
    }
    if (small) box = { x: start.x, y: start.y, w: EMU_PER_INCH * 1.5, h: EMU_PER_INCH * 1.5, rot: 0 }
    controller.insertShape(kind.name, box)
  }

  const onDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!slide || !editable) return
    if ((event.target as HTMLElement).closest('[data-text-layer] .ProseMirror')) return
    const hit = hitTest(toSlide(event))
    if (!hit) return
    if (hit.type === 'chart') {
      controller.openDialog({ kind: 'chart', elementId: hit.id })
      return
    }
    if (!canEditText(hit)) return
    const cell = hit.type === 'table' ? cellAt(event) : undefined
    startEditing(hit, { at: { x: event.clientX, y: event.clientY } }, cell)
  }

  const onContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('[data-text-layer] .ProseMirror')) return
    event.preventDefault()
    if (!slide) return
    const hit = hitTest(toSlide(event))
    const state = controller.state.getState()
    if (hit && !state.selection.includes(hit.id)) controller.select([hit.id])
    if (!hit && state.selection.length) controller.clearSelection()
    setMenu({ x: event.clientX, y: event.clientY })
  }

  /* ------------------------------------------------------------------ keys, wheel, drop */

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== viewport.current || !editable || !slide) return
    const state = controller.state.getState()
    if (state.editing || event.metaKey || event.ctrlKey || event.altKey) return
    const element = state.selection.length === 1 ? slide.elements.find((item) => item.id === state.selection[0]) : undefined
    if (!canEditText(element)) return
    if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault()
      startEditing(element!, event.key === 'Enter' ? { selectAll: true } : { end: true })
    } else if (event.key.length === 1 && element!.type === 'shape') {
      // Typing over a selected shape replaces its text, as in PowerPoint.
      event.preventDefault()
      startEditing(element!, { type: event.key })
    }
  }

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!(event.ctrlKey || event.metaKey)) return
    event.preventDefault()
    const factor = Math.exp(-event.deltaY / 300)
    controller.setZoom(Math.round(scale * factor * 100) / 100)
  }

  // React's wheel listener is passive; Ctrl+wheel must not zoom the page.
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const block = (event: globalThis.WheelEvent) => { if (event.ctrlKey || event.metaKey) event.preventDefault() }
    element.addEventListener('wheel', block, { passive: false })
    return () => element.removeEventListener('wheel', block)
  }, [])

  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!editable || ![...event.dataTransfer.types].includes('Files')) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!editable) return
    const files = [...event.dataTransfer.files]
    if (!files.length) return
    event.preventDefault()
    void controller.insertPictures(files, toSlide(event))
  }

  /* ------------------------------------------------------------------ overlay */

  const items: OverlayItem[] = useMemo(() => {
    if (!slide) return []
    return slide.elements.filter((element) => selection.includes(element.id)).flatMap((element) => {
      const box = boxOf(element)
      if (!box) return []
      if (isLine(element)) {
        const xfrm = { ...(effectiveXfrm(deck, slide, element) ?? { x: box.x, y: box.y, w: box.w, h: box.h }), ...box }
        const flips = preview?.boxes.get(element.id)
        const ends = lineEnds({ ...xfrm, rot: box.rot, flipH: flips?.flipH ?? element.xfrm?.flipH, flipV: flips?.flipV ?? element.xfrm?.flipV })
        return [{ id: element.id, box, ends }]
      }
      return [{ id: element.id, box }]
    })
  }, [slide, selection, boxOf, deck, preview])

  const single: OverlayItem | null = items.length === 1 ? items[0]! : items.length > 1 ? { id: '', box: bounds(items.map((item) => item.box))! } : null

  const peerOutlines: PeerOutline[] = useMemo(() => {
    if (!slide) return []
    return peers.filter((peer) => peer.slide === slide.id && peer.selection.length).map((peer) => ({
      clientId: peer.clientId,
      name: peer.name,
      color: peer.color,
      boxes: slide.elements.filter((element) => peer.selection.includes(element.id)).map((element) => elementBox(deck, slide, element)).filter((box): box is Box => box !== null),
    }))
  }, [peers, slide, deck])

  const contentW = Math.max(viewportSize.w, slideW * scale + PAD * 2)
  const contentH = Math.max(viewportSize.h, slideH * scale + PAD * 2)
  const left = Math.max(PAD, (contentW - slideW * scale) / 2)
  const top = Math.max(PAD, (contentH - slideH * scale) / 2)

  return (
    <>
    <div
      ref={viewport}
      tabIndex={0}
      role="region"
      aria-label={ui("Slide editor")}
      aria-roledescription={ui("slide")}
      data-stage=""
      data-region="stage"
      className={cn('relative h-full min-h-0 overflow-auto bg-muted/40 outline-none dark:bg-muted/20', tool.kind !== 'select' && 'cursor-crosshair')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={finishDrag}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      onWheel={onWheel}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <div className="relative" style={{ width: contentW, height: contentH }}>
        <div
          ref={host}
          data-slide-host={slideId ?? ''}
          className="absolute bg-white shadow-sm ring-1 ring-black/5 dark:ring-white/10"
          style={{ left, top, width: slideW * scale, height: slideH * scale }}
        >
          <div className="absolute top-0 left-0 overflow-hidden" style={{ width: slideW, height: slideH, transform: `scale(${scale})`, transformOrigin: '0 0' }}>
            <div ref={target} />
            <TextLayer geometry={geometry} target={editing} caret={caret} onExit={() => controller.endEditing()} />
          </div>
          <SelectionOverlay
            scale={scale}
            items={items}
            single={single}
            editing={Boolean(editing)}
            guides={guides}
            marquee={marquee}
            ghost={ghost}
            peers={peerOutlines}
            showHandles={editable && !editing}
          />
        </div>
        {!slide && (
          <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">{ui("This presentation has no slides.")}</div>
        )}
      </div>
    </div>
    {menu && <ContextMenu state={menu} entries={elementMenu} onClose={() => setMenu(null)} returnFocus={() => viewport.current?.focus({ preventScroll: true })} />}
    </>
  )
}

/** Keeps a line at a multiple of 45° from `from` (Shift while drawing). */
function snapAngle(from: Point, to: Point): Point {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length = Math.hypot(dx, dy)
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length }
}

