/**
 * The live deck in a Y.Doc.
 *
 * ```
 * deck        Y.Map   width, height, sizeType, notesSize, firstSlideNumber, rtl, defaultTextStyle,
 *                     tableStyles, defaultTableStyleId, kept, extra, extraRels, presentationAttrs, format
 * deckThemes  Y.Map   id → Y.Map  name, colors, systemColors, majorFont, minorFont, fillStyles, …
 * deckMasters Y.Map   id → Y.Map  order, themeId, clrMap, background, titleStyle, bodyStyle,
 *                                 otherStyle, elements: Y.Map, headerFooter, …
 * deckLayouts Y.Map   id → Y.Map  masterId, order, name, type, background, showMasterShapes,
 *                                 clrMapOverride, elements: Y.Map, …
 * slides      Y.Map   id → Y.Map  order, layoutId, background, hidden, transition, timing,
 *                                 notes: Y.XmlFragment, elements: Y.Map, …
 * ```
 *
 * Elements are `Y.Map`s in their part's `elements` map, keyed by id:
 * - every element: `type`, `name`, `z` (fractional index), `x`, `y`, `w`, `h`, `rot`, `flipH`,
 *   `flipV` (separate keys, so a move and a concurrent resize both apply), `placeholder`, `link`,
 *   `descr`, `title`, `hidden`, `extra`, `extraRels`;
 * - shapes: `geometry`, `fill`, `line`, `style`, `effects`, `textBox`, `connector`, `textXfrm`,
 *   and the text body as `text` (a `Y.XmlFragment` in the slide-text schema), `body`, `autofit`
 *   (separate from `body`: the editor rewrites it after text edits), `listStyle`;
 * - pictures: `fill` (the picture), `geometry`, `line`, `style`, `effects`, `media`;
 * - tables: `columns` and `rows` (`Y.Map` id → `Y.Map{order, w|h}`) and `cells` (`Y.Map`
 *   `rowId/colId` → `Y.Map` with its own `text` fragment), `styleId`, `flags`, `fill`,
 *   `tableExtra`. Rows and columns have stable ids, so inserting a row and a column at once
 *   cannot misalign cells;
 * - groups: `childX`, `childY`, `childW`, `childH`, `children` (`Y.Map` of elements), `fill`, `effects`;
 * - charts: `chart`, `part`, `raw`; graphics: `graphicKind`, `raw`, `fallback`, `children`.
 *
 * Other values are JSON. An absent key means "inherit" (placeholders) or "default".
 */
import * as Y from 'yjs'
import { OFFICE_SCHEMA_VERSIONS } from '@pulpo/contracts/doc-kinds'
import { PRESENTATION_ROOTS } from '../kinds/index.js'
import {
  clampSlideDimension,
  type Background, type ChartElement, type Deck, type GraphicElement, type GroupElement, type Layout, type ListStyle, type Master, type PictureElement, type ShapeElement, type Slide,
  type SlideElement, type TableCell, type TableElement, type TableRow, type TextBody, type Theme, type Xfrm,
} from './model.js'
import { compareOrder } from './order.js'
import { paragraphsToFragment, readParagraphs } from './text-yjs.js'

/** Bumped when the deck layout changes incompatibly (with the schema version). */
export const DECK_FORMAT = 1

export interface DeckRoots {
  deck: Y.Map<unknown>
  themes: Y.Map<Y.Map<unknown>>
  masters: Y.Map<Y.Map<unknown>>
  layouts: Y.Map<Y.Map<unknown>>
  slides: Y.Map<Y.Map<unknown>>
}

export function deckRoots(doc: Y.Doc): DeckRoots {
  return {
    deck: doc.getMap(PRESENTATION_ROOTS.deck),
    themes: doc.getMap(PRESENTATION_ROOTS.themes),
    masters: doc.getMap(PRESENTATION_ROOTS.masters),
    layouts: doc.getMap(PRESENTATION_ROOTS.layouts),
    slides: doc.getMap(PRESENTATION_ROOTS.slides),
  }
}

/* ------------------------------------------------------------------ JSON values */

/** A JSON copy without `undefined` (Yjs would store it as a distinct value). */
export function jsonValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : jsonValue(item))) as T
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) if (item !== undefined) out[key] = jsonValue(item)
  return out as T
}

function setJson(map: Y.Map<unknown>, key: string, value: unknown): void {
  if (value === undefined) return
  map.set(key, jsonValue(value))
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined)
const obj = <T>(value: unknown): T | undefined => (isRecord(value) ? (value as T) : undefined)
const arr = <T>(value: unknown): T | undefined => (Array.isArray(value) ? (value as T) : undefined)

/** Copies the listed keys that hold defined values into `out`. */
function pick(out: Record<string, unknown>, map: Y.Map<unknown>, keys: readonly string[], read: (value: unknown) => unknown = (v) => v): void {
  for (const key of keys) {
    const value = read(map.get(key))
    if (value !== undefined && value !== null) out[key] = value
  }
}

/* ------------------------------------------------------------------ text bodies */

function writeTextBody(map: Y.Map<unknown>, text: TextBody | undefined, alwaysFragment: boolean): void {
  if (text) {
    const { autofit, ...body } = text.body
    if (Object.keys(body).length) setJson(map, 'body', body)
    if (autofit) setJson(map, 'autofit', autofit)
    if (text.listStyle.some(Boolean)) setJson(map, 'listStyle', text.listStyle)
    map.set('text', paragraphsToFragment(text.paragraphs))
  } else if (alwaysFragment) {
    map.set('text', new Y.XmlFragment())
  }
}

function readTextBody(map: Y.Map<unknown>, required: boolean): TextBody | undefined {
  const fragment = map.get('text')
  const body = obj<TextBody['body']>(map.get('body'))
  const autofit = obj<NonNullable<TextBody['body']['autofit']>>(map.get('autofit'))
  const listStyle = arr<ListStyle>(map.get('listStyle'))
  const paragraphs = fragment instanceof Y.XmlFragment ? readParagraphs(fragment) : []
  if (!required && !paragraphs.length && !body && !autofit && !listStyle) return undefined
  return { body: { ...body, ...(autofit ? { autofit } : {}) }, listStyle: listStyle ?? [], paragraphs }
}

/* ------------------------------------------------------------------ elements */

const COMMON_JSON = ['placeholder', 'link', 'extra', 'extraRels'] as const
const COMMON_SCALARS = ['descr', 'title', 'hidden'] as const

function writeXfrm(map: Y.Map<unknown>, xfrm: Xfrm | undefined): void {
  if (!xfrm) return
  map.set('x', xfrm.x)
  map.set('y', xfrm.y)
  map.set('w', xfrm.w)
  map.set('h', xfrm.h)
  if (xfrm.rot) map.set('rot', xfrm.rot)
  if (xfrm.flipH) map.set('flipH', true)
  if (xfrm.flipV) map.set('flipV', true)
}

function readXfrm(map: Y.Map<unknown>): Xfrm | undefined {
  const x = num(map.get('x'))
  const y = num(map.get('y'))
  const w = num(map.get('w'))
  const h = num(map.get('h'))
  if (x === undefined || y === undefined || w === undefined || h === undefined) return undefined
  const xfrm: Xfrm = { x, y, w: Math.max(0, w), h: Math.max(0, h) }
  const rot = num(map.get('rot'))
  if (rot) xfrm.rot = rot
  if (map.get('flipH') === true) xfrm.flipH = true
  if (map.get('flipV') === true) xfrm.flipV = true
  return xfrm
}

function writeElementsMap(elements: readonly SlideElement[]): Y.Map<Y.Map<unknown>> {
  const map = new Y.Map<Y.Map<unknown>>()
  for (const element of elements) map.set(element.id, elementToYMap(element))
  return map
}

/** A (not yet integrated) `Y.Map` for an element. */
export function elementToYMap(element: SlideElement): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  map.set('type', element.type)
  map.set('name', element.name)
  map.set('z', element.z)
  writeXfrm(map, element.xfrm)
  for (const key of COMMON_SCALARS) if (element[key] !== undefined) map.set(key, element[key])
  for (const key of COMMON_JSON) setJson(map, key, element[key])
  switch (element.type) {
    case 'shape':
      if (element.textBox) map.set('textBox', true)
      for (const key of ['connector', 'geometry', 'fill', 'line', 'style', 'textXfrm'] as const) setJson(map, key, element[key])
      if (element.effects !== undefined) map.set('effects', element.effects)
      writeTextBody(map, element.text, !element.connector)
      break
    case 'picture':
      for (const key of ['fill', 'geometry', 'line', 'style', 'media'] as const) setJson(map, key, element[key])
      if (element.effects !== undefined) map.set('effects', element.effects)
      break
    case 'table': {
      const columns = new Y.Map<Y.Map<unknown>>()
      const rows = new Y.Map<Y.Map<unknown>>()
      const cells = new Y.Map<Y.Map<unknown>>()
      element.columns.forEach((column, index) => {
        const entry = new Y.Map<unknown>()
        entry.set('order', tableOrderKey(index))
        entry.set('w', column.w)
        columns.set(column.id, entry)
      })
      element.rows.forEach((row, index) => {
        const entry = new Y.Map<unknown>()
        entry.set('order', tableOrderKey(index))
        entry.set('h', row.h)
        rows.set(row.id, entry)
        row.cells.forEach((cell, columnIndex) => {
          const column = element.columns[columnIndex]
          if (column) cells.set(cellKey(row.id, column.id), cellToYMap(cell))
        })
      })
      map.set('columns', columns)
      map.set('rows', rows)
      map.set('cells', cells)
      if (element.styleId !== undefined) map.set('styleId', element.styleId)
      setJson(map, 'flags', element.flags)
      setJson(map, 'fill', element.fill)
      if (element.tableExtra !== undefined) map.set('tableExtra', element.tableExtra)
      break
    }
    case 'chart':
      setJson(map, 'chart', element.chart)
      if (element.part !== undefined) map.set('part', element.part)
      setJson(map, 'raw', element.raw)
      break
    case 'group':
      map.set('childX', element.child.x)
      map.set('childY', element.child.y)
      map.set('childW', element.child.w)
      map.set('childH', element.child.h)
      map.set('children', writeElementsMap(element.children))
      setJson(map, 'fill', element.fill)
      if (element.effects !== undefined) map.set('effects', element.effects)
      break
    case 'graphic':
      map.set('graphicKind', element.kind)
      setJson(map, 'raw', element.raw)
      setJson(map, 'fallback', element.fallback)
      if (element.children) map.set('children', writeElementsMap(element.children))
      break
  }
  return map
}

/** Table rows and columns get index-based order keys on import (`a0`, `a1`, …). */
function tableOrderKey(index: number): string {
  // Two-character integer keys cover 62 entries; longer tables use the next integer lengths.
  return orderKeyAt(index)
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

/**
 * The `index`th integer order key counting up from `a0` (`a0`…`az`, `b00`…`bzz`, …): ascending,
 * valid fractional index keys for bulk imports, without generating each from the previous one.
 */
export function orderKeyAt(index: number): string {
  let remaining = Math.max(0, Math.floor(index))
  for (let digits = 1, head = 97; head <= 122; digits += 1, head += 1) {
    const span = 62 ** digits
    if (remaining < span) {
      let body = ''
      for (let i = 0; i < digits; i += 1) {
        body = BASE62[remaining % 62]! + body
        remaining = Math.floor(remaining / 62)
      }
      return String.fromCharCode(head) + body
    }
    remaining -= span
  }
  throw new RangeError('Too many items for an order key')
}

export const cellKey = (rowId: string, columnId: string) => `${rowId}/${columnId}`

function cellToYMap(cell: TableCell): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  for (const key of ['gridSpan', 'rowSpan', 'hMerge', 'vMerge', 'anchor', 'vert', 'extra'] as const) if (cell[key] !== undefined) map.set(key, cell[key])
  for (const key of ['fill', 'borders', 'margins'] as const) setJson(map, key, cell[key])
  writeTextBody(map, cell.text, true)
  return map
}

function readCell(map: Y.Map<unknown>): TableCell {
  const cell: TableCell = { text: readTextBody(map, true)! }
  const out = cell as unknown as Record<string, unknown>
  pick(out, map, ['gridSpan', 'rowSpan'], num)
  pick(out, map, ['hMerge', 'vMerge'], bool)
  pick(out, map, ['anchor', 'vert', 'extra'], str)
  pick(out, map, ['fill', 'borders', 'margins'], obj)
  return cell
}

function orderedEntries(map: unknown, orderKey = 'order'): { id: string; map: Y.Map<unknown> }[] {
  if (!(map instanceof Y.Map)) return []
  const out: { id: string; map: Y.Map<unknown>; order: string }[] = []
  for (const [id, value] of map.entries()) if (value instanceof Y.Map) out.push({ id, map: value, order: str(value.get(orderKey)) ?? '' })
  return out.sort(compareOrder)
}

function readTable(map: Y.Map<unknown>, element: Record<string, unknown>): void {
  const columns = orderedEntries(map.get('columns')).map(({ id, map: column }) => ({ id, w: Math.max(0, num(column.get('w')) ?? 0) }))
  const cells = map.get('cells')
  const rows: TableRow[] = orderedEntries(map.get('rows')).map(({ id, map: row }) => ({
    id,
    h: Math.max(0, num(row.get('h')) ?? 0),
    cells: columns.map((column) => {
      const cell = cells instanceof Y.Map ? cells.get(cellKey(id, column.id)) : undefined
      return cell instanceof Y.Map ? readCell(cell) : { text: { body: {}, listStyle: [], paragraphs: [] } }
    }),
  }))
  element.columns = columns
  element.rows = rows
  element.flags = obj(map.get('flags')) ?? {}
  pick(element, map, ['styleId', 'tableExtra'], str)
  pick(element, map, ['fill'], obj)
}

/** The elements of an `elements`/`children` map, back to front. Malformed entries are skipped. */
export function readElements(map: unknown): SlideElement[] {
  return orderedEntries(map, 'z').map(({ id, map: entry }) => yMapToElement(id, entry)).filter((element): element is SlideElement => element !== null)
}

/** An element from its `Y.Map`, or null when it is not one this version can read. */
export function yMapToElement(id: string, map: Y.Map<unknown>): SlideElement | null {
  const type = map.get('type')
  const base: Record<string, unknown> = { id, name: str(map.get('name')) ?? '', z: str(map.get('z')) ?? '' }
  const xfrm = readXfrm(map)
  if (xfrm) base.xfrm = xfrm
  pick(base, map, ['descr', 'title'], str)
  pick(base, map, ['hidden'], bool)
  pick(base, map, COMMON_JSON, obj)
  switch (type) {
    case 'shape': {
      pick(base, map, ['textBox'], bool)
      pick(base, map, ['connector', 'geometry', 'fill', 'line', 'style', 'textXfrm'], obj)
      pick(base, map, ['effects'], str)
      const text = readTextBody(map, false)
      if (text) base.text = text
      return { ...base, type: 'shape' } as ShapeElement
    }
    case 'picture': {
      pick(base, map, ['geometry', 'line', 'style', 'media'], obj)
      pick(base, map, ['effects'], str)
      const fill = obj<PictureElement['fill']>(map.get('fill'))
      base.fill = fill?.kind === 'image' ? fill : { kind: 'image', image: null }
      return { ...base, type: 'picture' } as PictureElement
    }
    case 'table':
      readTable(map, base)
      return { ...base, type: 'table' } as TableElement
    case 'chart': {
      const chart = obj<ChartElement['chart']>(map.get('chart'))
      base.chart = chart ? { ...chart, plots: arr(chart.plots) ?? [], axes: arr(chart.axes) ?? [] } : { plots: [], axes: [] }
      pick(base, map, ['part'], str)
      pick(base, map, ['raw'], obj)
      return { ...base, type: 'chart' } as ChartElement
    }
    case 'group':
      base.child = {
        x: num(map.get('childX')) ?? 0,
        y: num(map.get('childY')) ?? 0,
        w: num(map.get('childW')) ?? 0,
        h: num(map.get('childH')) ?? 0,
      }
      base.children = readElements(map.get('children'))
      pick(base, map, ['fill'], obj)
      pick(base, map, ['effects'], str)
      return { ...base, type: 'group' } as GroupElement
    case 'graphic': {
      const raw = obj<GraphicElement['raw']>(map.get('raw'))
      base.kind = str(map.get('graphicKind')) ?? 'other'
      base.raw = raw && typeof raw.xml === 'string' ? raw : { xml: '' }
      pick(base, map, ['fallback'], obj)
      if (map.get('children') instanceof Y.Map) base.children = readElements(map.get('children'))
      return { ...base, type: 'graphic' } as GraphicElement
    }
    default:
      return null
  }
}

/* ------------------------------------------------------------------ parts */

function themeToYMap(theme: Theme): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  map.set('name', theme.name)
  setJson(map, 'colors', theme.colors)
  setJson(map, 'systemColors', theme.systemColors)
  setJson(map, 'majorFont', theme.fonts.major)
  setJson(map, 'minorFont', theme.fonts.minor)
  setJson(map, 'fillStyles', theme.fillStyles)
  setJson(map, 'lineStyles', theme.lineStyles)
  setJson(map, 'effectStyles', theme.effectStyles)
  setJson(map, 'bgFillStyles', theme.bgFillStyles)
  for (const key of ['colorSchemeName', 'fontSchemeName', 'formatSchemeName', 'extra'] as const) if (theme[key] !== undefined) map.set(key, theme[key])
  setJson(map, 'source', theme.source)
  return map
}

function readTheme(id: string, map: Y.Map<unknown>): Theme {
  const font = (key: string) => {
    const value = obj<Theme['fonts']['major']>(map.get(key))
    return value && typeof value.latin === 'string' ? value : { latin: 'Arial' }
  }
  const theme: Theme = {
    id,
    name: str(map.get('name')) ?? '',
    colors: obj(map.get('colors')) ?? {},
    fonts: { major: font('majorFont'), minor: font('minorFont') },
    fillStyles: arr(map.get('fillStyles')) ?? [],
    lineStyles: arr(map.get('lineStyles')) ?? [],
    effectStyles: arr(map.get('effectStyles')) ?? [],
    bgFillStyles: arr(map.get('bgFillStyles')) ?? [],
  }
  pick(theme as unknown as Record<string, unknown>, map, ['colorSchemeName', 'fontSchemeName', 'formatSchemeName', 'extra'], str)
  pick(theme as unknown as Record<string, unknown>, map, ['systemColors', 'source'], obj)
  return theme
}

const MASTER_JSON = ['clrMap', 'background', 'headerFooter', 'transition', 'extraRels', 'source'] as const

function masterToYMap(master: Master): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  map.set('order', master.order)
  map.set('themeId', master.themeId)
  if (master.name !== undefined) map.set('name', master.name)
  for (const key of MASTER_JSON) setJson(map, key, master[key])
  setJson(map, 'titleStyle', master.textStyles.title)
  setJson(map, 'bodyStyle', master.textStyles.body)
  setJson(map, 'otherStyle', master.textStyles.other)
  if (master.preserve !== undefined) map.set('preserve', master.preserve)
  if (master.extra !== undefined) map.set('extra', master.extra)
  map.set('elements', writeElementsMap(master.elements))
  return map
}

function readMaster(id: string, map: Y.Map<unknown>): Master {
  const master: Master = {
    id,
    order: str(map.get('order')) ?? '',
    themeId: str(map.get('themeId')) ?? '',
    clrMap: obj(map.get('clrMap')) ?? {},
    textStyles: { title: arr(map.get('titleStyle')) ?? [], body: arr(map.get('bodyStyle')) ?? [], other: arr(map.get('otherStyle')) ?? [] },
    elements: readElements(map.get('elements')),
  }
  const out = master as unknown as Record<string, unknown>
  pick(out, map, ['name', 'extra'], str)
  pick(out, map, ['preserve'], bool)
  pick(out, map, MASTER_JSON.filter((key) => key !== 'clrMap'), obj)
  return master
}

const LAYOUT_JSON = ['background', 'clrMapOverride', 'headerFooter', 'transition', 'extraRels', 'source'] as const
const LAYOUT_SCALARS = ['type', 'preserve', 'userDrawn', 'matchingName', 'extra'] as const

function layoutToYMap(layout: Layout): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  map.set('masterId', layout.masterId)
  map.set('order', layout.order)
  map.set('name', layout.name)
  map.set('showMasterShapes', layout.showMasterShapes)
  for (const key of LAYOUT_SCALARS) if (layout[key] !== undefined) map.set(key, layout[key])
  for (const key of LAYOUT_JSON) setJson(map, key, layout[key])
  map.set('elements', writeElementsMap(layout.elements))
  return map
}

function readLayout(id: string, map: Y.Map<unknown>): Layout {
  const layout: Layout = {
    id,
    masterId: str(map.get('masterId')) ?? '',
    order: str(map.get('order')) ?? '',
    name: str(map.get('name')) ?? '',
    showMasterShapes: map.get('showMasterShapes') !== false,
    elements: readElements(map.get('elements')),
  }
  const out = layout as unknown as Record<string, unknown>
  pick(out, map, ['type', 'matchingName', 'extra'], str)
  pick(out, map, ['preserve', 'userDrawn'], bool)
  pick(out, map, LAYOUT_JSON, obj)
  return layout
}

const SLIDE_JSON = ['background', 'clrMapOverride', 'transition', 'timing', 'extraRels'] as const

/** A (not yet integrated) `Y.Map` for a slide. */
export function slideToYMap(slide: Slide): Y.Map<unknown> {
  const map = new Y.Map<unknown>()
  map.set('order', slide.order)
  map.set('layoutId', slide.layoutId)
  if (slide.sldId !== undefined) map.set('sldId', slide.sldId)
  if (slide.hidden) map.set('hidden', true)
  if (slide.showMasterShapes === false) map.set('showMasterShapes', false)
  if (slide.extra !== undefined) map.set('extra', slide.extra)
  for (const key of SLIDE_JSON) setJson(map, key, slide[key])
  map.set('elements', writeElementsMap(slide.elements))
  map.set('notes', paragraphsToFragment(slide.notes?.paragraphs ?? []))
  if (slide.notes && (Object.keys(slide.notes.body).length || slide.notes.listStyle.some(Boolean))) {
    setJson(map, 'notesBody', { body: slide.notes.body, listStyle: slide.notes.listStyle })
  }
  return map
}

/** A slide from its `Y.Map`. */
export function readSlideMap(id: string, map: Y.Map<unknown>): Slide {
  const slide: Slide = {
    id,
    order: str(map.get('order')) ?? '',
    layoutId: str(map.get('layoutId')) ?? '',
    elements: readElements(map.get('elements')),
  }
  const out = slide as unknown as Record<string, unknown>
  pick(out, map, ['sldId'], num)
  if (map.get('hidden') === true) slide.hidden = true
  if (map.get('showMasterShapes') === false) slide.showMasterShapes = false
  pick(out, map, ['extra'], str)
  pick(out, map, SLIDE_JSON, obj)
  const notes = map.get('notes')
  const paragraphs = notes instanceof Y.XmlFragment ? readParagraphs(notes) : []
  const notesBody = obj<{ body?: TextBody['body']; listStyle?: ListStyle }>(map.get('notesBody'))
  if (paragraphs.length || notesBody) slide.notes = { body: notesBody?.body ?? {}, listStyle: notesBody?.listStyle ?? [], paragraphs }
  return slide
}

/* ------------------------------------------------------------------ the deck */

const DECK_JSON = ['notesSize', 'defaultTextStyle', 'tableStyles', 'kept', 'extraRels', 'presentationAttrs'] as const

/**
 * Writes a whole deck into a document's roots in one transaction (an import or a new deck).
 * Existing entries with the same ids are replaced; others are left alone, so call it on an empty
 * document unless that is what you want.
 */
export function writeDeck(doc: Y.Doc, deck: Deck, origin?: unknown): void {
  const roots = deckRoots(doc)
  doc.transact(() => {
    roots.deck.set('format', DECK_FORMAT)
    roots.deck.set('schemaVersion', OFFICE_SCHEMA_VERSIONS.presentation)
    roots.deck.set('width', deck.size.cx)
    roots.deck.set('height', deck.size.cy)
    if (deck.size.type !== undefined) roots.deck.set('sizeType', deck.size.type)
    if (deck.firstSlideNumber !== undefined) roots.deck.set('firstSlideNumber', deck.firstSlideNumber)
    if (deck.rtl !== undefined) roots.deck.set('rtl', deck.rtl)
    if (deck.defaultTableStyleId !== undefined) roots.deck.set('defaultTableStyleId', deck.defaultTableStyleId)
    if (deck.extra !== undefined) roots.deck.set('extra', deck.extra)
    for (const key of DECK_JSON) setJson(roots.deck, key, deck[key])
    for (const theme of Object.values(deck.themes)) roots.themes.set(theme.id, themeToYMap(theme))
    for (const master of Object.values(deck.masters)) roots.masters.set(master.id, masterToYMap(master))
    for (const layout of Object.values(deck.layouts)) roots.layouts.set(layout.id, layoutToYMap(layout))
    for (const slide of deck.slides) roots.slides.set(slide.id, slideToYMap(slide))
  }, origin)
}

/** The deck held by a document, as plain data (slides in order, elements back to front). */
export function readDeck(doc: Y.Doc): Deck {
  const roots = deckRoots(doc)
  const deck: Deck = {
    size: { cx: clampSlideDimension(num(roots.deck.get('width')), 12_192_000), cy: clampSlideDimension(num(roots.deck.get('height')), 6_858_000) },
    tableStyles: obj(roots.deck.get('tableStyles')) ?? {},
    themes: {},
    masters: {},
    layouts: {},
    slides: [],
  }
  const sizeType = str(roots.deck.get('sizeType'))
  if (sizeType) deck.size.type = sizeType
  const out = deck as unknown as Record<string, unknown>
  pick(out, roots.deck, ['firstSlideNumber'], num)
  pick(out, roots.deck, ['rtl'], bool)
  pick(out, roots.deck, ['defaultTableStyleId', 'extra'], str)
  pick(out, roots.deck, ['notesSize', 'kept', 'extraRels', 'presentationAttrs'], obj)
  pick(out, roots.deck, ['defaultTextStyle'], arr)
  for (const [id, map] of roots.themes.entries()) if (map instanceof Y.Map) deck.themes[id] = readTheme(id, map)
  for (const [id, map] of roots.masters.entries()) if (map instanceof Y.Map) deck.masters[id] = readMaster(id, map)
  for (const [id, map] of roots.layouts.entries()) if (map instanceof Y.Map) deck.layouts[id] = readLayout(id, map)
  deck.slides = orderedEntries(roots.slides).map(({ id, map }) => readSlideMap(id, map))
  return deck
}

/** Slide ids in presentation order. */
export function slideIds(doc: Y.Doc): string[] {
  return orderedEntries(deckRoots(doc).slides).map(({ id }) => id)
}

/** One slide as plain data, or null when the deck has no such slide. */
export function readSlide(doc: Y.Doc, slideId: string): Slide | null {
  const map = deckRoots(doc).slides.get(slideId)
  return map instanceof Y.Map ? readSlideMap(slideId, map) : null
}

export type { Background }
