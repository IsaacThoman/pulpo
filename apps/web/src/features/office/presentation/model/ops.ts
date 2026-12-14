/**
 * Edits to the live deck. Every edit is one Yjs transaction with `LOCAL_ORIGIN`, so it is one undo
 * step (the undo manager tracks that origin) and peers receive it as one update.
 *
 * Edits touch the fewest keys they can: a move writes `x` and `y`, a resize also `w` and `h`, a
 * reorder only `order` or `z`. Two people editing different properties of the same element both
 * win, and concurrent reorders never duplicate anything (see `@pulpo/office/presentation` ydeck).
 */
import * as Y from 'yjs'
import {
  cellKey, elementToYMap, isOrderKey, orderKeyBetween, orderKeysBetween, paragraphsToFragment, readSlideMap, slideToYMap, yMapToElement,
  type Background, type ChartModel, type Deck, type Fill, type GroupElement, type Layout, type Line, type PlaceholderRef, type ShapeElement, type Slide,
  type SlideElement, type TableCell, type TableElement, type TextBody, type Transition, type Xfrm,
} from '@pulpo/office/presentation'
import { inherit, partChain, placeholderChain, shapeGeometry } from '@pulpo/office/presentation/render'
import { bounds, center, rotatePoint, type Box, type Point } from './geometry'

/** The origin of this editor's own transactions (tracked by the undo manager). */
export const LOCAL_ORIGIN = Object.freeze({ source: 'pulpo-slides-editor' })

const FOOTER_TYPES = new Set(['dt', 'ftr', 'sldNum', 'hdr'])

export function transact(doc: Y.Doc, run: () => void): void {
  doc.transact(run, LOCAL_ORIGIN)
}

/* ------------------------------------------------------------------ lookups */

export function slidesRoot(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap('slides') as Y.Map<Y.Map<unknown>>
}

export function slideMap(doc: Y.Doc, slideId: string): Y.Map<unknown> | null {
  const map = slidesRoot(doc).get(slideId)
  return map instanceof Y.Map ? map : null
}

export function elementsOf(slide: Y.Map<unknown>): Y.Map<Y.Map<unknown>> {
  let elements = slide.get('elements')
  if (!(elements instanceof Y.Map)) {
    elements = new Y.Map()
    slide.set('elements', elements)
  }
  return elements as Y.Map<Y.Map<unknown>>
}

export function elementMap(doc: Y.Doc, slideId: string, elementId: string): Y.Map<unknown> | null {
  const slide = slideMap(doc, slideId)
  if (!slide) return null
  const element = elementsOf(slide).get(elementId)
  return element instanceof Y.Map ? element : null
}

/** The text fragment of a shape, a table cell, or a slide's notes (created when missing). */
export function textFragment(doc: Y.Doc, target: { slideId: string; elementId?: string; cell?: { rowId: string; colId: string }; notes?: boolean }, options: { create?: boolean } = {}): Y.XmlFragment | null {
  const slide = slideMap(doc, target.slideId)
  if (!slide) return null
  let owner: Y.Map<unknown> | null = slide
  if (!target.notes) {
    owner = target.elementId ? (elementsOf(slide).get(target.elementId) as Y.Map<unknown> | undefined) ?? null : null
    if (owner && target.cell) {
      const cells = owner.get('cells')
      const cell = cells instanceof Y.Map ? cells.get(cellKey(target.cell.rowId, target.cell.colId)) : undefined
      owner = cell instanceof Y.Map ? cell : null
    }
  }
  if (!owner) return null
  const key = target.notes ? 'notes' : 'text'
  const existing = owner.get(key)
  if (existing instanceof Y.XmlFragment) return existing
  if (options.create === false) return null
  const fragment = new Y.XmlFragment()
  // Not an undo step of its own: an empty fragment changes nothing anyone sees.
  doc.transact(() => owner.set(key, fragment), TEXT_INIT_ORIGIN)
  return fragment
}

/** The origin of creating an empty text fragment (kept out of the undo history). */
export const TEXT_INIT_ORIGIN = Object.freeze({ source: 'pulpo-slides-text-init' })

/* ------------------------------------------------------------------ ids and keys */

function randomInt(below: number): number {
  const values = new Uint32Array(1)
  globalThis.crypto.getRandomValues(values)
  return values[0]! % below
}

/**
 * A new element id: a shape id (`cNvPr id`, an unsigned integer) unlikely to collide with one a
 * peer picks at the same moment, which a sequential id would.
 */
export function newElementId(taken: Iterable<string>): string {
  const used = new Set(taken)
  for (;;) {
    const id = String(10_000 + randomInt(2_000_000_000))
    if (!used.has(id)) return id
  }
}

export function newSlideId(): string {
  let id = 'slide-'
  for (let i = 0; i < 12; i += 1) id += 'abcdefghijklmnopqrstuvwxyz0123456789'[randomInt(36)]
  return id
}

function zKeys(elements: Y.Map<Y.Map<unknown>>): string[] {
  const keys: string[] = []
  for (const element of elements.values()) {
    const z = element instanceof Y.Map ? element.get('z') : undefined
    if (isOrderKey(z)) keys.push(z)
  }
  return keys.sort()
}

/** A z key above everything on the slide. */
export function topZ(elements: Y.Map<Y.Map<unknown>>): string {
  const keys = zKeys(elements)
  return orderKeyBetween(keys.at(-1) ?? null, null)
}

function allIds(slide: Pick<Slide, 'elements'>): string[] {
  const ids: string[] = []
  const walk = (elements: readonly SlideElement[]) => {
    for (const element of elements) {
      ids.push(element.id)
      if (element.type === 'group') walk(element.children)
    }
  }
  walk(slide.elements)
  return ids
}

/* ------------------------------------------------------------------ effective geometry */

/** An element's position on its slide, inherited from its layout placeholder when it has none. */
export function effectiveXfrm(deck: Deck, slide: Slide, element: SlideElement): Xfrm | undefined {
  if (element.xfrm) return element.xfrm
  const chain = partChain(deck, { slide })
  return inherit(placeholderChain(element, 'slide', chain.layout, chain.master), (item) => item.xfrm)
}

export function toBox(xfrm: Xfrm): Box {
  return { x: xfrm.x, y: xfrm.y, w: xfrm.w, h: xfrm.h, rot: xfrm.rot ?? 0 }
}

export function elementBox(deck: Deck, slide: Slide, element: SlideElement): Box | null {
  const xfrm = effectiveXfrm(deck, slide, element)
  return xfrm ? toBox(xfrm) : null
}

/** Whether an element is a line (a connector, or a line preset): it gets end handles, not a box. */
export function isLine(element: SlideElement): boolean {
  if (element.type !== 'shape') return false
  if (element.connector) return true
  const geometry = element.geometry
  return geometry?.kind === 'preset' && /^(line|straightConnector1|bentConnector[2-5]|curvedConnector[2-5])$/.test(geometry.name)
}

/** A line's two ends in slide space. */
export function lineEnds(xfrm: Xfrm): [Point, Point] {
  const box = toBox(xfrm)
  const c = center(box)
  const start = { x: xfrm.flipH ? xfrm.x + xfrm.w : xfrm.x, y: xfrm.flipV ? xfrm.y + xfrm.h : xfrm.y }
  const end = { x: xfrm.flipH ? xfrm.x : xfrm.x + xfrm.w, y: xfrm.flipV ? xfrm.y : xfrm.y + xfrm.h }
  return [rotatePoint(start, c, box.rot), rotatePoint(end, c, box.rot)]
}

/** The box (with flips) of a line between two points. */
export function lineXfrm(start: Point, end: Point): Xfrm {
  return {
    x: Math.round(Math.min(start.x, end.x)),
    y: Math.round(Math.min(start.y, end.y)),
    w: Math.round(Math.abs(end.x - start.x)),
    h: Math.round(Math.abs(end.y - start.y)),
    ...(end.x < start.x ? { flipH: true } : {}),
    ...(end.y < start.y ? { flipV: true } : {}),
  }
}

/* ------------------------------------------------------------------ element writes */

/** Sets (or, for `undefined`, deletes) keys of an element map; JSON values are copied. */
function setKeys(map: Y.Map<unknown>, values: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null) {
      if (map.has(key)) map.delete(key)
    } else if (typeof value === 'object') {
      map.set(key, JSON.parse(JSON.stringify(value)) as unknown)
    } else if (map.get(key) !== value) {
      map.set(key, value)
    }
  }
}

function writeXfrm(map: Y.Map<unknown>, xfrm: Partial<Xfrm>): void {
  for (const key of ['x', 'y', 'w', 'h'] as const) {
    const value = xfrm[key]
    if (value !== undefined && map.get(key) !== Math.round(value)) map.set(key, Math.round(value))
  }
  if (xfrm.rot !== undefined) {
    const rot = Math.round(xfrm.rot * 1000) / 1000
    if (rot) map.set('rot', rot)
    else if (map.has('rot')) map.delete('rot')
  }
  for (const key of ['flipH', 'flipV'] as const) {
    if (xfrm[key] === undefined) continue
    if (xfrm[key]) map.set(key, true)
    else if (map.has(key)) map.delete(key)
  }
}

export interface BoxChange {
  id: string
  box: Box
  flipH?: boolean
  flipV?: boolean
}

function applyTableScale(doc: Y.Doc, slideId: string, table: TableElement, box: Box): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps || !table.xfrm) return
  const sx = table.xfrm.w ? box.w / table.xfrm.w : 1
  const sy = table.xfrm.h ? box.h / table.xfrm.h : 1
  for (const column of table.columns) maps.columns.get(column.id)?.set('w', Math.max(9525, Math.round(column.w * sx)))
  for (const row of table.rows) maps.rows.get(row.id)?.set('h', Math.max(9525, Math.round(row.h * sy)))
  writeXfrm(maps.table, box)
}

/** Moves, resizes, or rotates elements (each written whole, as placeholders may not have their own box yet). */
export function setBoxes(doc: Y.Doc, deck: Deck, slideId: string, changes: readonly BoxChange[], options: { scaleTables?: boolean } = {}): void {
  const slide = slideMap(doc, slideId)
  if (!slide || !changes.length) return
  const modelSlide = options.scaleTables ? deck.slides.find((item) => item.id === slideId) : undefined
  transact(doc, () => {
    const elements = elementsOf(slide)
    for (const change of changes) {
      if (options.scaleTables) {
        const table = modelSlide?.elements.find((item) => item.id === change.id)
        if (table?.type === 'table' && table.xfrm) {
          applyTableScale(doc, slideId, table, change.box)
          continue
        }
      }
      const map = elements.get(change.id)
      if (!(map instanceof Y.Map)) continue
      writeXfrm(map, { ...change.box, ...(change.flipH !== undefined ? { flipH: change.flipH } : {}), ...(change.flipV !== undefined ? { flipV: change.flipV } : {}) })
    }
    rerouteConnectors(doc, deck, slideId, new Set(changes.map((change) => change.id)))
  })
}

/** Sets model keys (`fill`, `line`, `geometry`, `body`, `autofit`, `descr`, …) on elements. */
export function setElementKeys(doc: Y.Doc, slideId: string, ids: readonly string[], values: Record<string, unknown> | ((element: SlideElement) => Record<string, unknown> | undefined)): void {
  const slide = slideMap(doc, slideId)
  if (!slide) return
  transact(doc, () => {
    const elements = elementsOf(slide)
    for (const id of ids) {
      const map = elements.get(id)
      if (!(map instanceof Y.Map)) continue
      const element = typeof values === 'function' ? yMapToElement(id, map) : null
      const next = typeof values === 'function' ? (element ? values(element) : undefined) : values
      if (next) setKeys(map, next)
    }
  })
}

/** Merges body properties (anchor, insets, wrap, …) into elements' `body`. */
export function setBodyProps(doc: Y.Doc, slideId: string, ids: readonly string[], patch: Partial<TextBody['body']>): void {
  setElementKeys(doc, slideId, ids, (element) => {
    if (element.type !== 'shape') return undefined
    const { autofit: _autofit, ...body } = element.text?.body ?? {}
    const next: Record<string, unknown> = { ...body }
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'autofit') continue
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    const out: Record<string, unknown> = { body: Object.keys(next).length ? next : undefined }
    if ('autofit' in patch) out.autofit = patch.autofit
    return out
  })
}

/** Adds elements on top of a slide. Ids and z keys are assigned; returns the new ids. */
export function insertElements(doc: Y.Doc, slideId: string, elements: readonly SlideElement[], options: { keepIds?: boolean } = {}): string[] {
  const slide = slideMap(doc, slideId)
  if (!slide || !elements.length) return []
  const ids: string[] = []
  transact(doc, () => {
    const map = elementsOf(slide)
    const taken = new Set<string>([...map.keys()])
    let z = topZ(map)
    for (const element of elements) {
      const id = options.keepIds && !taken.has(element.id) ? element.id : newElementId(taken)
      taken.add(id)
      const full = renumberChildren({ ...element, id, z } as SlideElement, taken)
      map.set(id, elementToYMap(full))
      ids.push(id)
      z = orderKeyBetween(z, null)
    }
  })
  return ids
}

function renumberChildren(element: SlideElement, taken: Set<string>): SlideElement {
  if (element.type !== 'group') return element
  const children = element.children.map((child) => {
    const id = taken.has(child.id) ? newElementId(taken) : child.id
    taken.add(id)
    return renumberChildren({ ...child, id } as SlideElement, taken)
  })
  return { ...element, children }
}

export function deleteElements(doc: Y.Doc, slideId: string, ids: readonly string[]): void {
  const slide = slideMap(doc, slideId)
  if (!slide || !ids.length) return
  transact(doc, () => {
    const map = elementsOf(slide)
    for (const id of ids) map.delete(id)
    // Connectors that pointed at deleted shapes stay where they are, unattached.
    for (const element of map.values()) {
      if (!(element instanceof Y.Map)) continue
      const connector = element.get('connector') as ShapeElement['connector'] | undefined
      if (!connector || typeof connector !== 'object') continue
      const next = { ...connector }
      if (next.start && ids.includes(next.start.id)) delete next.start
      if (next.end && ids.includes(next.end.id)) delete next.end
      if (next.start !== connector.start || next.end !== connector.end) setKeys(element, { connector: next })
    }
  })
}

/** Copies elements onto the same slide (or another), offset by `offset` EMU; returns the copies' ids. */
export function duplicateElements(doc: Y.Doc, deck: Deck, slideId: string, ids: readonly string[], offset = 0, targetSlideId = slideId): string[] {
  const slide = deck.slides.find((item) => item.id === slideId)
  if (!slide) return []
  const copies = slide.elements.filter((element) => ids.includes(element.id)).map((element) => {
    const xfrm = effectiveXfrm(deck, slide, element)
    const copy = structuredClone(element) as SlideElement
    if (xfrm) copy.xfrm = { ...xfrm, x: xfrm.x + offset, y: xfrm.y + offset }
    // A copy is no longer the slide's placeholder (PowerPoint does the same).
    if (copy.placeholder && slideId === targetSlideId) delete copy.placeholder
    return copy
  })
  return insertElements(doc, targetSlideId, copies)
}

/* ------------------------------------------------------------------ z-order */

export type ZOrderMove = 'front' | 'back' | 'forward' | 'backward'

/** Moves elements in the stacking order, keeping their order among themselves. */
export function reorderElements(doc: Y.Doc, slide: Slide, ids: readonly string[], move: ZOrderMove): void {
  const map = slideMap(doc, slide.id)
  if (!map || !ids.length) return
  const ordered = slide.elements
  const selected = new Set(ids)
  const others = ordered.filter((element) => !selected.has(element.id))
  const moving = ordered.filter((element) => selected.has(element.id))
  if (!moving.length) return
  let index: number
  if (move === 'front') index = others.length
  else if (move === 'back') index = 0
  else if (move === 'forward') {
    // Just above the first other element that is above the topmost selected one.
    const top = ordered.indexOf(moving.at(-1)!)
    const above = ordered.slice(top + 1).find((element) => !selected.has(element.id))
    index = above ? others.indexOf(above) + 1 : others.length
  } else {
    const bottom = ordered.indexOf(moving[0]!)
    const below = [...ordered.slice(0, bottom)].reverse().find((element) => !selected.has(element.id))
    index = below ? others.indexOf(below) : 0
  }
  const plan = planOrderKeys(others.map((element) => ({ id: element.id, key: element.z })), index, moving.length)
  transact(doc, () => {
    const elements = elementsOf(map)
    for (const fix of plan.rebalanced) elements.get(fix.id)?.set('z', fix.key)
    moving.forEach((element, i) => elements.get(element.id)?.set('z', plan.keys[i]!))
  })
}

interface KeyedItem {
  id: string
  key: string | null
}

/**
 * Allocates `count` fractional-index keys at position `at` in `items`. When adjacent keys are tied
 * (e.g. concurrent inserts at the same spot) or malformed, expands to the minimal contiguous run
 * of tied/out-of-order neighbours and returns their replacement keys so everything lands in exact
 * order inside a single transaction.
 */
function planOrderKeys(items: readonly KeyedItem[], at: number, count: number): { keys: string[]; rebalanced: { id: string; key: string }[] } {
  const index = Math.max(0, Math.min(items.length, at))
  const validKey = (k: string | null | undefined): string | null => (k && isOrderKey(k) ? k : null)
  const before = index > 0 ? items[index - 1]!.key : null
  const after = index < items.length ? items[index]!.key : null
  const validBefore = validKey(before)
  const validAfter = validKey(after)
  if ((before === null || validBefore !== null) && (after === null || validAfter !== null) && (!validBefore || !validAfter || validBefore < validAfter)) {
    return { keys: orderKeysBetween(validBefore, validAfter, count), rebalanced: [] }
  }

  let lo = index > 0 ? index - 1 : 0
  let hi = index < items.length ? index + 1 : items.length
  for (;;) {
    let expanded = false
    const left = lo > 0 ? validKey(items[lo - 1]!.key) : null
    const right = hi < items.length ? validKey(items[hi]!.key) : null
    if (lo > 0 && left === null) {
      lo -= 1
      expanded = true
    } else if (hi < items.length && right === null) {
      hi += 1
      expanded = true
    } else if (lo > 0 && left !== null && lo < items.length && validKey(items[lo]!.key) !== null && left >= validKey(items[lo]!.key)!) {
      lo -= 1
      expanded = true
    } else if (hi < items.length && right !== null && hi > 0 && validKey(items[hi - 1]!.key) !== null && validKey(items[hi - 1]!.key)! >= right) {
      hi += 1
      expanded = true
    } else if (left !== null && right !== null && left >= right) {
      if (lo > 0) lo -= 1
      if (hi < items.length) hi += 1
      expanded = true
    }
    if (!expanded) break
  }

  const leftAnchor = lo > 0 ? validKey(items[lo - 1]!.key) : null
  const rightAnchor = hi < items.length ? validKey(items[hi]!.key) : null
  const leftCount = index - lo
  const rightCount = hi - index
  const fresh = orderKeysBetween(leftAnchor, rightAnchor, leftCount + count + rightCount)
  const rebalanced: { id: string; key: string }[] = []
  for (let i = 0; i < leftCount; i += 1) rebalanced.push({ id: items[lo + i]!.id, key: fresh[i]! })
  const keys = fresh.slice(leftCount, leftCount + count)
  for (let i = 0; i < rightCount; i += 1) rebalanced.push({ id: items[index + i]!.id, key: fresh[leftCount + count + i]! })
  return { keys, rebalanced }
}

/* ------------------------------------------------------------------ align, distribute, flip, rotate */

export function translateElements(doc: Y.Doc, deck: Deck, slide: Slide, offsets: ReadonlyMap<string, Point>): void {
  const changes: BoxChange[] = []
  for (const element of slide.elements) {
    const offset = offsets.get(element.id)
    if (!offset || (!offset.x && !offset.y)) continue
    const box = elementBox(deck, slide, element)
    if (box) changes.push({ id: element.id, box: { ...box, x: box.x + offset.x, y: box.y + offset.y } })
  }
  setBoxes(doc, deck, slide.id, changes)
}

export function flipElements(doc: Y.Doc, deck: Deck, slide: Slide, ids: readonly string[], axis: 'h' | 'v'): void {
  const changes: BoxChange[] = []
  for (const element of slide.elements) {
    if (!ids.includes(element.id)) continue
    const xfrm = effectiveXfrm(deck, slide, element)
    if (!xfrm) continue
    changes.push(axis === 'h' ? { id: element.id, box: toBox(xfrm), flipH: !xfrm.flipH } : { id: element.id, box: toBox(xfrm), flipV: !xfrm.flipV })
  }
  setBoxes(doc, deck, slide.id, changes)
}

export function rotateElements(doc: Y.Doc, deck: Deck, slide: Slide, ids: readonly string[], degrees: number): void {
  const changes: BoxChange[] = []
  for (const element of slide.elements) {
    if (!ids.includes(element.id)) continue
    const box = elementBox(deck, slide, element)
    if (box) changes.push({ id: element.id, box: { ...box, rot: (((box.rot + degrees) % 360) + 360) % 360 } })
  }
  setBoxes(doc, deck, slide.id, changes)
}

/* ------------------------------------------------------------------ connectors */

/** A connection site of an element in slide space. */
export function connectionSite(deck: Deck, slide: Slide, element: SlideElement, index: number): Point | null {
  const xfrm = effectiveXfrm(deck, slide, element)
  if (!xfrm) return null
  const geometry = element.type === 'shape' || element.type === 'picture' ? element.geometry : undefined
  const sites = shapeGeometry(geometry, xfrm.w, xfrm.h).connections
  const site = sites[index]
  if (!site) return null
  const box = toBox(xfrm)
  let local = { x: site.x, y: site.y }
  if (xfrm.flipH) local = { x: xfrm.w - local.x, y: local.y }
  if (xfrm.flipV) local = { x: local.x, y: xfrm.h - local.y }
  return rotatePoint({ x: xfrm.x + local.x, y: xfrm.y + local.y }, center(box), box.rot)
}

/** The nearest connection site of any element (but `except`) within `radius`, for snapping a line's end. */
export function nearestSite(deck: Deck, slide: Slide, point: Point, radius: number, except: ReadonlySet<string>): { id: string; idx: number; point: Point } | null {
  let best: { id: string; idx: number; point: Point; distance: number } | null = null
  for (const element of slide.elements) {
    if (except.has(element.id) || isLine(element) || element.type === 'group' || element.type === 'table') continue
    const xfrm = effectiveXfrm(deck, slide, element)
    if (!xfrm) continue
    const geometry = element.type === 'shape' || element.type === 'picture' ? element.geometry : undefined
    const count = shapeGeometry(geometry, xfrm.w, xfrm.h).connections.length
    for (let idx = 0; idx < count; idx += 1) {
      const site = connectionSite(deck, slide, element, idx)
      if (!site) continue
      const distance = Math.hypot(site.x - point.x, site.y - point.y)
      if (distance <= radius && (!best || distance < best.distance)) best = { id: element.id, idx, point: site, distance }
    }
  }
  return best && { id: best.id, idx: best.idx, point: best.point }
}

/** Moves the ends of connectors attached to `moved` elements to their sites (straight re-route). */
function rerouteConnectors(doc: Y.Doc, deck: Deck, slideId: string, moved: ReadonlySet<string>): void {
  const map = slideMap(doc, slideId)
  if (!map) return
  // Read the slide as it is now, with the moves applied.
  const slide = readSlideMap(slideId, map)
  const elements = elementsOf(map)
  for (const element of slide.elements) {
    if (element.type !== 'shape' || !element.connector || !element.xfrm) continue
    const { start, end } = element.connector
    if (!(start && moved.has(start.id)) && !(end && moved.has(end.id))) continue
    if (moved.has(element.id)) continue
    const [from, to] = lineEnds(element.xfrm)
    const startElement = start ? slide.elements.find((item) => item.id === start.id) : undefined
    const endElement = end ? slide.elements.find((item) => item.id === end.id) : undefined
    const a = (startElement && connectionSite(deck, slide, startElement, start!.idx)) ?? from
    const b = (endElement && connectionSite(deck, slide, endElement, end!.idx)) ?? to
    const target = elements.get(element.id)
    if (target instanceof Y.Map) writeXfrm(target, { ...lineXfrm(a, b), flipH: b.x < a.x, flipV: b.y < a.y, rot: 0 })
  }
}

/* ------------------------------------------------------------------ groups */

/** Groups elements (two or more) into a new group on top of the topmost; returns its id. */
export function groupElements(doc: Y.Doc, deck: Deck, slide: Slide, ids: readonly string[]): string | null {
  const map = slideMap(doc, slide.id)
  if (!map) return null
  const members = slide.elements.filter((element) => ids.includes(element.id))
  if (members.length < 2) return null
  const children: SlideElement[] = []
  const boxes: Box[] = []
  for (const element of members) {
    const xfrm = effectiveXfrm(deck, slide, element)
    if (!xfrm) continue
    const child = structuredClone(element) as SlideElement
    child.xfrm = { ...xfrm }
    // Placeholders cannot be grouped in PowerPoint; inside a group they become plain shapes.
    if (child.placeholder) delete child.placeholder
    children.push(child)
    boxes.push(toBox(xfrm))
  }
  const box = bounds(boxes)
  if (!box || children.length < 2) return null
  const taken = new Set(allIds(slide))
  const id = newElementId(taken)
  const group: GroupElement = {
    type: 'group',
    id,
    name: `Group ${id}`,
    z: members.at(-1)!.z,
    xfrm: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) },
    child: { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) },
    children,
  }
  transact(doc, () => {
    const elements = elementsOf(map)
    for (const element of members) elements.delete(element.id)
    elements.set(id, elementToYMap(group))
  })
  return id
}

/** Places a group's children on the slide in its place, with the group's scale and rotation applied. */
export function ungroupElements(doc: Y.Doc, slide: Slide, ids: readonly string[]): string[] {
  const map = slideMap(doc, slide.id)
  if (!map) return []
  const out: string[] = []
  const groups = slide.elements.filter((element): element is GroupElement => element.type === 'group' && ids.includes(element.id))
  if (!groups.length) return []
  transact(doc, () => {
    const elements = elementsOf(map)
    const taken = new Set(allIds(slide))
    const liveItems: KeyedItem[] = slide.elements.map((element) => ({ id: element.id, key: element.z }))
    for (const group of groups) {
      const xfrm = group.xfrm
      if (!xfrm) continue
      const index = liveItems.findIndex((item) => item.id === group.id)
      const withoutGroup = liveItems.filter((item) => item.id !== group.id)
      const plan = planOrderKeys(withoutGroup, index >= 0 ? index : withoutGroup.length, group.children.length)
      for (const fix of plan.rebalanced) {
        elements.get(fix.id)?.set('z', fix.key)
        const entry = liveItems.find((item) => item.id === fix.id)
        if (entry) entry.key = fix.key
      }
      const keys = plan.keys
      const sx = group.child.w ? xfrm.w / group.child.w : 1
      const sy = group.child.h ? xfrm.h / group.child.h : 1
      const groupCenter = { x: xfrm.x + xfrm.w / 2, y: xfrm.y + xfrm.h / 2 }
      const rot = xfrm.rot ?? 0
      elements.delete(group.id)
      const addedItems: KeyedItem[] = []
      group.children.forEach((child, i) => {
        const copy = structuredClone(child) as SlideElement
        if (copy.xfrm) {
          let x = xfrm.x + (copy.xfrm.x - group.child.x) * sx
          let y = xfrm.y + (copy.xfrm.y - group.child.y) * sy
          const w = copy.xfrm.w * sx
          const h = copy.xfrm.h * sy
          let cx = x + w / 2
          let cy = y + h / 2
          if (xfrm.flipH) cx = 2 * groupCenter.x - cx
          if (xfrm.flipV) cy = 2 * groupCenter.y - cy
          const turned = rotatePoint({ x: cx, y: cy }, groupCenter, rot)
          x = turned.x - w / 2
          y = turned.y - h / 2
          copy.xfrm = {
            ...copy.xfrm,
            x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h),
            rot: (((copy.xfrm.rot ?? 0) + rot) % 360 + 360) % 360 || undefined,
            flipH: Boolean(copy.xfrm.flipH) !== Boolean(xfrm.flipH) || undefined,
            flipV: Boolean(copy.xfrm.flipV) !== Boolean(xfrm.flipV) || undefined,
          }
        }
        const id = taken.has(copy.id) && copy.id !== child.id ? newElementId(taken) : copy.id
        taken.add(id)
        copy.id = id
        copy.z = keys[i]!
        elements.set(id, elementToYMap(copy))
        addedItems.push({ id, key: copy.z })
        out.push(id)
      })
      if (index >= 0) liveItems.splice(index, 1, ...addedItems)
      else liveItems.push(...addedItems)
    }
  })
  return out
}

/* ------------------------------------------------------------------ slides */

/** The deck's layouts in their order (the layout picker's order). */
export function sortedLayouts(deck: Deck): Layout[] {
  return Object.values(deck.layouts).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
}

export function layoutPlaceholders(layout: Layout | undefined): ShapeElement[] {
  if (!layout) return []
  const out: ShapeElement[] = []
  let id = 2
  for (const element of layout.elements) {
    const ph = element.placeholder
    if (!ph || FOOTER_TYPES.has(ph.type)) continue
    const placeholder: PlaceholderRef = { type: ph.type }
    if (ph.idx !== undefined) placeholder.idx = ph.idx
    if (ph.orient) placeholder.orient = ph.orient
    if (ph.size) placeholder.size = ph.size
    out.push({
      type: 'shape',
      id: String(id),
      name: element.name || `Placeholder ${id - 1}`,
      z: '',
      placeholder,
      text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [] }] },
    })
    id += 1
  }
  return out
}

/** The layout a new slide after `after` gets: like PowerPoint, Title and Content after a title slide, else the same as `after`. */
export function nextLayoutId(deck: Deck, after: Slide | undefined): string | undefined {
  const layouts = Object.values(deck.layouts)
  if (!after) return layouts.find((layout) => layout.type === 'obj')?.id ?? layouts[0]?.id
  const current = deck.layouts[after.layoutId]
  if (current?.type === 'title') {
    const content = layouts.find((layout) => layout.masterId === current.masterId && layout.type === 'obj')
    if (content) return content.id
  }
  return current?.id ?? layouts[0]?.id
}

function planOrderAfter(deck: Deck, afterId: string | null | undefined, count: number) {
  const items: KeyedItem[] = deck.slides.map((slide) => ({ id: slide.id, key: slide.order }))
  const index = afterId ? deck.slides.findIndex((slide) => slide.id === afterId) : deck.slides.length - 1
  return planOrderKeys(items, index >= 0 ? index + 1 : 0, count)
}

/** Adds a slide with `layoutId` after `afterId` (or at the end); returns its id. */
export function addSlide(doc: Y.Doc, deck: Deck, options: { layoutId?: string; afterId?: string | null } = {}): string | null {
  const after = options.afterId ? deck.slides.find((slide) => slide.id === options.afterId) : deck.slides.at(-1)
  const layoutId = options.layoutId ?? nextLayoutId(deck, after)
  if (!layoutId) return null
  const layout = deck.layouts[layoutId]
  const id = newSlideId()
  const plan = planOrderAfter(deck, after?.id ?? null, 1)
  const placeholders = layoutPlaceholders(layout)
  const zs = orderKeysBetween(null, null, placeholders.length)
  const elements = placeholders.map((element, index) => ({ ...element, z: zs[index]! }))
  const slide: Slide = { id, order: plan.keys[0]!, layoutId, elements }
  transact(doc, () => {
    const root = slidesRoot(doc)
    for (const fix of plan.rebalanced) root.get(fix.id)?.set('order', fix.key)
    root.set(id, slideToYMap(slide))
  })
  return id
}

/** Inserts slides (copies, or pasted from elsewhere) after `afterId`; returns their new ids. */
export function insertSlides(doc: Y.Doc, deck: Deck, slides: readonly Slide[], afterId: string | null): string[] {
  if (!slides.length) return []
  const plan = planOrderAfter(deck, afterId, slides.length)
  const fallbackLayout = nextLayoutId(deck, undefined)
  const ids: string[] = []
  transact(doc, () => {
    const root = slidesRoot(doc)
    for (const fix of plan.rebalanced) root.get(fix.id)?.set('order', fix.key)
    slides.forEach((source, index) => {
      const copy = structuredClone(source) as Slide
      copy.id = newSlideId()
      copy.order = plan.keys[index]!
      delete copy.sldId
      if (!deck.layouts[copy.layoutId] && fallbackLayout) copy.layoutId = fallbackLayout
      root.set(copy.id, slideToYMap(copy))
      ids.push(copy.id)
    })
  })
  return ids
}

export function duplicateSlides(doc: Y.Doc, deck: Deck, ids: readonly string[]): string[] {
  const selected = deck.slides.filter((slide) => ids.includes(slide.id))
  if (!selected.length) return []
  return insertSlides(doc, deck, selected, selected.at(-1)!.id)
}

export function deleteSlides(doc: Y.Doc, ids: readonly string[]): void {
  if (!ids.length) return
  transact(doc, () => {
    const root = slidesRoot(doc)
    for (const id of ids) root.delete(id)
  })
}

/** Moves slides so the first lands at `index` of the deck without them, keeping their order. */
export function moveSlides(doc: Y.Doc, deck: Deck, ids: readonly string[], index: number): void {
  const moving = deck.slides.filter((slide) => ids.includes(slide.id))
  const others = deck.slides.filter((slide) => !ids.includes(slide.id))
  if (!moving.length) return
  const at = Math.max(0, Math.min(others.length, index))
  const plan = planOrderKeys(others.map((slide) => ({ id: slide.id, key: slide.order })), at, moving.length)
  transact(doc, () => {
    const root = slidesRoot(doc)
    for (const fix of plan.rebalanced) root.get(fix.id)?.set('order', fix.key)
    moving.forEach((slide, i) => root.get(slide.id)?.set('order', plan.keys[i]!))
  })
}

export function setSlidesHidden(doc: Y.Doc, ids: readonly string[], hidden: boolean): void {
  transact(doc, () => {
    for (const id of ids) {
      const map = slideMap(doc, id)
      if (!map) continue
      if (hidden) map.set('hidden', true)
      else if (map.has('hidden')) map.delete('hidden')
    }
  })
}

export function setSlidesBackground(doc: Y.Doc, ids: readonly string[], background: Background | undefined): void {
  transact(doc, () => {
    for (const id of ids) {
      const map = slideMap(doc, id)
      if (map) setKeys(map, { background })
    }
  })
}

export function setSlidesTransition(doc: Y.Doc, ids: readonly string[], transition: Transition | undefined): void {
  transact(doc, () => {
    for (const id of ids) {
      const map = slideMap(doc, id)
      if (map) setKeys(map, { transition })
    }
  })
}

const TITLE_TYPES = new Set(['title', 'ctrTitle'])
const BODY_TYPES = new Set(['body', 'obj', 'subTitle'])

function placeholderFamily(type: string): string {
  if (TITLE_TYPES.has(type)) return 'title'
  if (BODY_TYPES.has(type)) return 'body'
  return type
}

function hasText(element: SlideElement): boolean {
  if (element.type !== 'shape') return true
  return Boolean(element.text?.paragraphs.some((paragraph) => paragraph.runs.some((run) => run.kind !== 'text' || run.text.trim())))
}

/**
 * Applies a layout to slides, as PowerPoint does: placeholders are matched to the new layout's
 * (by index, then by kind) and lose their own position so they take the layout's; placeholders
 * left without a match keep their content where they were; the new layout's other placeholders
 * are added empty.
 */
export function applyLayout(doc: Y.Doc, deck: Deck, slideIds: readonly string[], layoutId: string): void {
  const layout = deck.layouts[layoutId]
  if (!layout) return
  const targets = layout.elements.filter((element) => element.placeholder && !FOOTER_TYPES.has(element.placeholder.type))
  transact(doc, () => {
    for (const slideId of slideIds) {
      const slide = deck.slides.find((item) => item.id === slideId)
      const map = slideMap(doc, slideId)
      if (!slide || !map) continue
      const elements = elementsOf(map)
      const unmatched = [...targets]
      const taken = new Set(allIds(slide))
      for (const element of slide.elements) {
        const ph = element.placeholder
        const entry = elements.get(element.id)
        if (!ph || !(entry instanceof Y.Map)) continue
        if (FOOTER_TYPES.has(ph.type)) continue
        let match = ph.idx !== undefined && !TITLE_TYPES.has(ph.type) ? unmatched.find((target) => target.placeholder!.idx === ph.idx && placeholderFamily(target.placeholder!.type) === placeholderFamily(ph.type)) : undefined
        match ??= unmatched.find((target) => placeholderFamily(target.placeholder!.type) === placeholderFamily(ph.type))
        if (match) {
          unmatched.splice(unmatched.indexOf(match), 1)
          const next: PlaceholderRef = { type: match.placeholder!.type }
          if (match.placeholder!.idx !== undefined) next.idx = match.placeholder!.idx
          if (match.placeholder!.size) next.size = match.placeholder!.size
          if (match.placeholder!.orient) next.orient = match.placeholder!.orient
          setKeys(entry, { placeholder: next, x: undefined, y: undefined, w: undefined, h: undefined, rot: undefined })
        } else if (!hasText(element)) {
          elements.delete(element.id)
        } else {
          // Keep it where it was drawn.
          const xfrm = effectiveXfrm(deck, slide, element)
          if (xfrm && !element.xfrm) writeXfrm(entry, xfrm)
        }
      }
      let z = topZ(elements)
      for (const target of unmatched) {
        const [element] = layoutPlaceholders({ ...layout, elements: [target] })
        if (!element) continue
        const id = newElementId(taken)
        taken.add(id)
        elements.set(id, elementToYMap({ ...element, id, z }))
        z = orderKeyBetween(z, null)
      }
      map.set('layoutId', layoutId)
    }
  })
}

/* ------------------------------------------------------------------ tables */

export const MEDIUM_STYLE_2_ACCENT_1 = '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}'

const emptyCell = (): TableCell => ({ text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [] }] } })

/** A new table of `rows` × `cols` in `box`, with the default style and a header row. */
export function newTable(rows: number, cols: number, box: { x: number; y: number; w: number; rowHeight?: number }): TableElement {
  const rowHeight = box.rowHeight ?? 370_840
  const columns = Array.from({ length: cols }, (_, i) => ({ id: `c${i}`, w: Math.round(box.w / cols) }))
  return {
    type: 'table',
    id: '',
    z: '',
    name: 'Table',
    xfrm: { x: box.x, y: box.y, w: columns.reduce((sum, column) => sum + column.w, 0), h: rowHeight * rows },
    columns,
    rows: Array.from({ length: rows }, (_, i) => ({ id: `r${i}`, h: rowHeight, cells: columns.map(emptyCell) })),
    styleId: MEDIUM_STYLE_2_ACCENT_1,
    flags: { firstRow: true, bandRow: true },
  }
}

function tableMaps(doc: Y.Doc, slideId: string, tableId: string): { table: Y.Map<unknown>; rows: Y.Map<Y.Map<unknown>>; columns: Y.Map<Y.Map<unknown>>; cells: Y.Map<Y.Map<unknown>> } | null {
  const table = elementMap(doc, slideId, tableId)
  if (!table) return null
  const rows = table.get('rows')
  const columns = table.get('columns')
  const cells = table.get('cells')
  if (!(rows instanceof Y.Map) || !(columns instanceof Y.Map) || !(cells instanceof Y.Map)) return null
  return { table, rows: rows as Y.Map<Y.Map<unknown>>, columns: columns as Y.Map<Y.Map<unknown>>, cells: cells as Y.Map<Y.Map<unknown>> }
}

/** A new, empty cell, keeping the look (fill, anchor, margins) of the one it is inserted beside. */
function freshCell(template?: TableCell): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  if (template?.fill) map.set('fill', JSON.parse(JSON.stringify(template.fill)) as unknown)
  if (template?.margins) map.set('margins', JSON.parse(JSON.stringify(template.margins)) as unknown)
  if (template?.anchor) map.set('anchor', template.anchor)
  map.set('text', paragraphsToFragment([{ props: {}, runs: [] }]))
  return map
}

export function insertTableRow(doc: Y.Doc, slideId: string, table: TableElement, rowIndex: number, where: 'above' | 'below'): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps) return
  const index = where === 'above' ? rowIndex : rowIndex + 1
  const items: KeyedItem[] = table.rows.map((row) => ({ id: row.id, key: (maps.rows.get(row.id)?.get('order') as string | undefined) ?? null }))
  const plan = planOrderKeys(items, index, 1)
  const template = table.rows[rowIndex]
  const id = newElementId(table.rows.map((row) => row.id))
  transact(doc, () => {
    for (const fix of plan.rebalanced) maps.rows.get(fix.id)?.set('order', fix.key)
    const row = new Y.Map<unknown>()
    row.set('order', plan.keys[0]!)
    row.set('h', template?.h ?? 370_840)
    maps.rows.set(`r${id}`, row)
    table.columns.forEach((column, c) => maps.cells.set(cellKey(`r${id}`, column.id), freshCell(template?.cells[c])))
    const h = (maps.table.get('h') as number | undefined) ?? 0
    maps.table.set('h', h + (template?.h ?? 370_840))
  })
}

const DEFAULT_TABLE_COLUMN_WIDTH = 914_400

export function insertTableColumn(doc: Y.Doc, slideId: string, table: TableElement, colIndex: number, where: 'left' | 'right'): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps) return
  const index = where === 'left' ? colIndex : colIndex + 1
  const items: KeyedItem[] = table.columns.map((column) => ({ id: column.id, key: (maps.columns.get(column.id)?.get('order') as string | undefined) ?? null }))
  const plan = planOrderKeys(items, index, 1)
  const total = table.columns.reduce((sum, column) => sum + (Number.isFinite(column.w) && column.w > 0 ? column.w : 0), 0)
  const width = total > 0 ? Math.max(9525, Math.round(total / (table.columns.length + 1))) : DEFAULT_TABLE_COLUMN_WIDTH
  const id = `c${newElementId(table.columns.map((column) => column.id))}`
  transact(doc, () => {
    for (const fix of plan.rebalanced) maps.columns.get(fix.id)?.set('order', fix.key)
    if (total > 0) {
      // Keep the table's width: the others shrink to make room.
      const scale = (total - width) / total
      for (const column of table.columns) maps.columns.get(column.id)?.set('w', Math.max(9525, Math.round(column.w * scale)))
    } else {
      const currentW = (maps.table.get('w') as number | undefined) ?? 0
      maps.table.set('w', Math.max(0, currentW) + width)
    }
    const column = new Y.Map<unknown>()
    column.set('order', plan.keys[0]!)
    column.set('w', width)
    maps.columns.set(id, column)
    table.rows.forEach((row) => maps.cells.set(cellKey(row.id, id), freshCell(row.cells[colIndex])))
  })
}

export function deleteTableRows(doc: Y.Doc, slideId: string, table: TableElement, rowIds: readonly string[]): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps) return
  if (rowIds.length >= table.rows.length) {
    deleteElements(doc, slideId, [table.id])
    return
  }
  transact(doc, () => {
    let removed = 0
    for (const rowId of rowIds) {
      const row = table.rows.find((item) => item.id === rowId)
      if (!row) continue
      removed += row.h
      maps.rows.delete(rowId)
      for (const column of table.columns) maps.cells.delete(cellKey(rowId, column.id))
    }
    const h = (maps.table.get('h') as number | undefined) ?? 0
    maps.table.set('h', Math.max(0, h - removed))
  })
}

export function deleteTableColumns(doc: Y.Doc, slideId: string, table: TableElement, colIds: readonly string[]): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps) return
  if (colIds.length >= table.columns.length) {
    deleteElements(doc, slideId, [table.id])
    return
  }
  transact(doc, () => {
    let removed = 0
    for (const colId of colIds) {
      const column = table.columns.find((item) => item.id === colId)
      if (!column) continue
      removed += column.w
      maps.columns.delete(colId)
      for (const row of table.rows) maps.cells.delete(cellKey(row.id, colId))
    }
    const w = (maps.table.get('w') as number | undefined) ?? 0
    maps.table.set('w', Math.max(0, w - removed))
  })
}

/** Gives every column the same width (the table keeps its width). */
export function distributeTableColumns(doc: Y.Doc, slideId: string, table: TableElement): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps || !table.columns.length) return
  const total = table.columns.reduce((sum, column) => sum + column.w, 0)
  const width = Math.round(total / table.columns.length)
  transact(doc, () => { for (const column of table.columns) maps.columns.get(column.id)?.set('w', width) })
}

/** Scales a table's columns and rows to a new box (resizing the table). */
export function scaleTable(doc: Y.Doc, slideId: string, table: TableElement, box: Box): void {
  if (!table.xfrm) return
  transact(doc, () => applyTableScale(doc, slideId, table, box))
}

/** Records a row's laid-out height (text grows rows) and the table's total. */
export function setTableRowHeights(doc: Y.Doc, slideId: string, table: TableElement, heights: ReadonlyMap<string, number>): void {
  const maps = tableMaps(doc, slideId, table.id)
  if (!maps) return
  let changed = false
  for (const row of table.rows) {
    const h = heights.get(row.id)
    if (h !== undefined && Math.abs(h - row.h) > 9525 / 2) changed = true
  }
  if (!changed) return
  transact(doc, () => {
    let total = 0
    for (const row of table.rows) {
      const h = Math.round(heights.get(row.id) ?? row.h)
      if (Math.abs(h - row.h) > 9525 / 2) maps.rows.get(row.id)?.set('h', h)
      total += Math.abs(h - row.h) > 9525 / 2 ? h : row.h
    }
    maps.table.set('h', total)
  })
}

export function setTableCellKeys(doc: Y.Doc, slideId: string, tableId: string, keys: readonly string[], values: Partial<Pick<TableCell, 'fill' | 'anchor' | 'borders' | 'margins'>>): void {
  const maps = tableMaps(doc, slideId, tableId)
  if (!maps) return
  transact(doc, () => {
    for (const key of keys) {
      const cell = maps.cells.get(key)
      if (cell instanceof Y.Map) setKeys(cell, values as Record<string, unknown>)
    }
  })
}

export function setTableFlags(doc: Y.Doc, slideId: string, table: TableElement, flags: TableElement['flags']): void {
  setElementKeys(doc, slideId, [table.id], { flags: { ...table.flags, ...flags } })
}

/* ------------------------------------------------------------------ charts and pictures */

/**
 * Replaces a chart's data or type. The chart's kept XML (`raw`) and package part are dropped: the
 * export writes a new chart part from the model once a chart has been edited.
 */
export function setChartModel(doc: Y.Doc, slideId: string, chartId: string, chart: ChartModel): void {
  setElementKeys(doc, slideId, [chartId], { chart, raw: undefined, part: undefined })
}

export function setFill(doc: Y.Doc, slideId: string, ids: readonly string[], fill: Fill | undefined): void {
  setElementKeys(doc, slideId, ids, (element) => (element.type === 'shape' || element.type === 'group' || element.type === 'table' ? { fill } : undefined))
}

export function setLine(doc: Y.Doc, slideId: string, ids: readonly string[], patch: Partial<Line> | ((line: Line | undefined) => Line | undefined)): void {
  setElementKeys(doc, slideId, ids, (element) => {
    if (element.type !== 'shape' && element.type !== 'picture') return undefined
    const next = typeof patch === 'function' ? patch(element.line) : { ...element.line, ...patch }
    return { line: next }
  })
}
