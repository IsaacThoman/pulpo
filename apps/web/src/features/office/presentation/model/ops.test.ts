import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck, PULPO_FIRST_SLIDE_ID, PULPO_LAYOUT_IDS, readDeck, readParagraphs, writeParagraphs, type ShapeElement, type SlideElement, type TableElement } from '@pulpo/office/presentation'
import { EMU_PER_INCH } from './geometry'
import {
  addSlide, applyLayout, deleteElements, deleteSlides, deleteTableColumns, distributeTableColumns, duplicateElements, duplicateSlides, elementBox, groupElements,
  insertElements, insertTableColumn, insertTableRow, LOCAL_ORIGIN, moveSlides, newTable, reorderElements, setBoxes, setSlidesHidden, textFragment,
  translateElements, ungroupElements,
} from './ops'
import { createUndoManager } from './undo'

function fresh() {
  const doc = new Y.Doc()
  initializeDeck(doc)
  return doc
}

const rect = (x: number, y: number, w = EMU_PER_INCH, h = EMU_PER_INCH): ShapeElement => ({
  type: 'shape', id: '', z: '', name: 'Rectangle', xfrm: { x, y, w, h }, geometry: { kind: 'preset', name: 'rect' }, fill: { kind: 'solid', color: { kind: 'srgb', hex: 'FF0000' } },
})

const slideOf = (doc: Y.Doc, id: string) => readDeck(doc).slides.find((slide) => slide.id === id)!

describe('slides', () => {
  it('adds a slide after the current one with the next layout and its placeholders', () => {
    const doc = fresh()
    const id = addSlide(doc, readDeck(doc), { afterId: PULPO_FIRST_SLIDE_ID })!
    const deck = readDeck(doc)
    expect(deck.slides.map((slide) => slide.id)).toEqual([PULPO_FIRST_SLIDE_ID, id])
    const slide = deck.slides[1]!
    expect(slide.layoutId).toBe(PULPO_LAYOUT_IDS.titleAndContent)
    expect(slide.elements.map((element) => element.placeholder?.type).sort()).toEqual(['obj', 'title'])
  })

  it('duplicates, moves, hides, and deletes slides', () => {
    const doc = fresh()
    const second = addSlide(doc, readDeck(doc), { afterId: PULPO_FIRST_SLIDE_ID })!
    const [copy] = duplicateSlides(doc, readDeck(doc), [PULPO_FIRST_SLIDE_ID])
    let deck = readDeck(doc)
    expect(deck.slides.map((slide) => slide.id)).toEqual([PULPO_FIRST_SLIDE_ID, copy, second])
    expect(deck.slides[1]!.elements).toHaveLength(deck.slides[0]!.elements.length)
    // Shape ids are per slide (as in PowerPoint), so a copy keeps them.
    expect(deck.slides[1]!.layoutId).toBe(deck.slides[0]!.layoutId)

    moveSlides(doc, readDeck(doc), [second], 0)
    deck = readDeck(doc)
    expect(deck.slides.map((slide) => slide.id)).toEqual([second, PULPO_FIRST_SLIDE_ID, copy])

    setSlidesHidden(doc, [copy!], true)
    expect(slideOf(doc, copy!).hidden).toBe(true)

    deleteSlides(doc, [second, copy!])
    expect(readDeck(doc).slides.map((slide) => slide.id)).toEqual([PULPO_FIRST_SLIDE_ID])
  })

  it('changes layout: empty placeholders go, ones with text stay, new ones come', () => {
    const doc = fresh()
    const id = addSlide(doc, readDeck(doc), { afterId: PULPO_FIRST_SLIDE_ID })!
    const title = slideOf(doc, id).elements.find((element) => element.placeholder?.type === 'title')!
    writeParagraphs(textFragment(doc, { slideId: id, elementId: title.id })!, [{ props: {}, runs: [{ kind: 'text', text: 'Kept', props: {} }] }])

    applyLayout(doc, readDeck(doc), [id], PULPO_LAYOUT_IDS.titleOnly)
    let slide = slideOf(doc, id)
    expect(slide.layoutId).toBe(PULPO_LAYOUT_IDS.titleOnly)
    expect(slide.elements.map((element) => element.placeholder?.type)).toEqual(['title'])
    expect(slide.elements[0]!.id).toBe(title.id)

    applyLayout(doc, readDeck(doc), [id], PULPO_LAYOUT_IDS.twoContent)
    slide = slideOf(doc, id)
    expect(slide.elements.filter((element) => element.placeholder?.type === 'body' || element.placeholder?.type === 'obj' || element.placeholder?.idx !== undefined).length).toBeGreaterThanOrEqual(2)
    const kept = slide.elements.find((element) => element.id === title.id) as ShapeElement
    expect(readParagraphs(textFragment(doc, { slideId: id, elementId: kept.id })!)[0]!.runs[0]).toMatchObject({ text: 'Kept' })
  })
})

describe('elements', () => {
  it('inserts with fresh ids on top, restacks, duplicates, and deletes', () => {
    const doc = fresh()
    const [a, b, c] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [rect(0, 0), rect(10, 10), rect(20, 20)])
    expect(new Set([a, b, c]).size).toBe(3)
    let slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    expect(slide.elements.slice(-3).map((element) => element.id)).toEqual([a, b, c])

    reorderElements(doc, slide, [c!], 'back')
    slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    expect(slide.elements[0]!.id).toBe(c)
    reorderElements(doc, slide, [c!], 'front')
    slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    expect(slide.elements.at(-1)!.id).toBe(c)
    reorderElements(doc, slide, [c!], 'backward')
    slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    expect(slide.elements.slice(-2).map((element) => element.id)).toEqual([c, b])

    const [copy] = duplicateElements(doc, readDeck(doc), PULPO_FIRST_SLIDE_ID, [a!], 100)
    slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    expect(slide.elements.find((element) => element.id === copy)!.xfrm).toMatchObject({ x: 100, y: 100 })

    deleteElements(doc, PULPO_FIRST_SLIDE_ID, [a!, copy!])
    expect(slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.some((element) => element.id === a || element.id === copy)).toBe(false)
  })

  it('moves and resizes, keeping rotation', () => {
    const doc = fresh()
    const [id] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [rect(0, 0)])
    setBoxes(doc, readDeck(doc), PULPO_FIRST_SLIDE_ID, [{ id: id!, box: { x: 50, y: 60, w: 200, h: 100, rot: 30 } }])
    expect(slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.find((element) => element.id === id)!.xfrm).toMatchObject({ x: 50, y: 60, w: 200, h: 100, rot: 30 })
    translateElements(doc, readDeck(doc), slideOf(doc, PULPO_FIRST_SLIDE_ID), new Map([[id!, { x: 10, y: -10 }]]))
    expect(slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.find((element) => element.id === id)!.xfrm).toMatchObject({ x: 60, y: 50 })
  })

  it('groups and ungroups without moving anything', () => {
    const doc = fresh()
    const ids = insertElements(doc, PULPO_FIRST_SLIDE_ID, [rect(100, 200, 300, 400), rect(1000, 1200, 500, 600)])
    const before = ids.map((id) => {
      const slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
      return elementBox(readDeck(doc), slide, slide.elements.find((element) => element.id === id)!)
    })
    const group = groupElements(doc, readDeck(doc), slideOf(doc, PULPO_FIRST_SLIDE_ID), ids)!
    let slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    const grouped = slide.elements.find((element) => element.id === group) as Extract<SlideElement, { type: 'group' }>
    expect(grouped.type).toBe('group')
    expect(grouped.children).toHaveLength(2)
    expect(grouped.xfrm).toMatchObject({ x: 100, y: 200, w: 1400, h: 1600 })

    const restored = ungroupElements(doc, slide, [group])
    slide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    expect(restored).toHaveLength(2)
    const after = restored.map((id) => elementBox(readDeck(doc), slide, slide.elements.find((element) => element.id === id)!))
    after.forEach((box, index) => {
      expect(box!.x).toBeCloseTo(before[index]!.x, 0)
      expect(box!.y).toBeCloseTo(before[index]!.y, 0)
      expect(box!.w).toBeCloseTo(before[index]!.w, 0)
      expect(box!.h).toBeCloseTo(before[index]!.h, 0)
    })
  })
})

describe('tables', () => {
  it('adds and removes rows and columns, and distributes columns', () => {
    const doc = fresh()
    const [id] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [newTable(2, 3, { x: 0, y: 0, w: 3000 })])
    const table = () => slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.find((element) => element.id === id) as TableElement
    expect(table().rows).toHaveLength(2)
    expect(table().columns).toHaveLength(3)
    expect(table().flags.firstRow).toBe(true)

    insertTableRow(doc, PULPO_FIRST_SLIDE_ID, table(), 0, 'below')
    expect(table().rows).toHaveLength(3)
    insertTableColumn(doc, PULPO_FIRST_SLIDE_ID, table(), 2, 'right')
    expect(table().columns).toHaveLength(4)
    expect(table().rows.every((row) => row.cells.length === 4)).toBe(true)

    deleteTableColumns(doc, PULPO_FIRST_SLIDE_ID, table(), [table().columns[0]!.id])
    expect(table().columns).toHaveLength(3)

    distributeTableColumns(doc, PULPO_FIRST_SLIDE_ID, table())
    const widths = table().columns.map((column) => column.w)
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1)
  })

  it('rebalances tied fractional-index keys so inserts between concurrent slides keep exact order', () => {
    const a = fresh()
    const b = new Y.Doc()
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))

    // Both replicas concurrently insert a slide right after the first slide -> identical order key!
    const idA = addSlide(a, readDeck(a), { afterId: PULPO_FIRST_SLIDE_ID })!
    const idB = addSlide(b, readDeck(b), { afterId: PULPO_FIRST_SLIDE_ID })!
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a))

    const beforeIds = readDeck(a).slides.map((s) => s.id)
    expect(beforeIds).toHaveLength(3)
    const firstTied = beforeIds[1]!
    const secondTied = beforeIds[2]!
    expect(readDeck(a).slides[1]!.order).toBe(readDeck(a).slides[2]!.order)

    // Now insert a new slide strictly between the two tied slides.
    const idMid = addSlide(a, readDeck(a), { afterId: firstTied })!
    const afterIds = readDeck(a).slides.map((s) => s.id)
    expect(afterIds).toEqual([PULPO_FIRST_SLIDE_ID, firstTied, idMid, secondTied])
    // All resulting order keys are strictly ascending.
    const orders = readDeck(a).slides.map((s) => s.order)
    expect(orders[0]! < orders[1]! && orders[1]! < orders[2]! && orders[2]! < orders[3]!).toBe(true)
    expect([idA, idB]).toContain(firstTied)
  })

  it('handles zero-width table column insertion without NaN', () => {
    const doc = fresh()
    const zeroTable = newTable(2, 2, { x: 0, y: 0, w: 0, rowHeight: 500_000 })
    zeroTable.columns.forEach((col) => { col.w = 0 })
    const [tableId] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [zeroTable])
    const current = slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.find((e) => e.id === tableId) as TableElement
    insertTableColumn(doc, PULPO_FIRST_SLIDE_ID, current, 0, 'right')
    const updated = slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.find((e) => e.id === tableId) as TableElement
    expect(updated.columns).toHaveLength(3)
    for (const col of updated.columns) expect(Number.isFinite(col.w)).toBe(true)
    expect(updated.columns[1]!.w).toBe(914_400)
  })

  it('scales tables and reroutes attached connectors in a single transaction on multi-element resize', () => {
    const doc = fresh()
    const tbl = newTable(2, 2, { x: 100_000, y: 100_000, w: 1_000_000, rowHeight: 250_000 })
    const box = rect(1_500_000, 100_000)
    const [tableId, boxId] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [tbl, box])
    const connector: ShapeElement = {
      type: 'shape',
      id: '',
      z: '',
      name: 'Conn',
      xfrm: { x: 1_100_000, y: 350_000, w: 400_000, h: 100 },
      geometry: { kind: 'preset', name: 'straightConnector1' },
      connector: { start: { id: tableId!, idx: 3 }, end: { id: boxId!, idx: 1 } },
    }
    const [connId] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [connector])
    const beforeConn = slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.find((e) => e.id === connId)!.xfrm!

    let txCount = 0
    const onAfter = () => { txCount += 1 }
    doc.on('afterTransaction', onAfter)
    setBoxes(
      doc,
      readDeck(doc),
      PULPO_FIRST_SLIDE_ID,
      [
        { id: tableId!, box: { x: 100_000, y: 100_000, w: 2_000_000, h: 1_000_000, rot: 0 } },
        { id: boxId!, box: { x: 2_500_000, y: 100_000, w: 400_000, h: 200_000, rot: 0 } },
      ],
      { scaleTables: true },
    )
    doc.off('afterTransaction', onAfter)

    expect(txCount).toBe(1)
    const afterSlide = slideOf(doc, PULPO_FIRST_SLIDE_ID)
    const afterTable = afterSlide.elements.find((e) => e.id === tableId) as TableElement
    expect(afterTable.columns.reduce((sum, c) => sum + c.w, 0)).toBe(2_000_000)
    expect(afterTable.rows.reduce((sum, r) => sum + r.h, 0)).toBe(1_000_000)
    const afterConn = afterSlide.elements.find((e) => e.id === connId)!.xfrm!
    expect(afterConn.x).not.toBe(beforeConn.x)
  })
})

describe('undo', () => {
  it('undoes and redoes local changes, and leaves a peer\'s alone', () => {
    const doc = fresh()
    const places: unknown[] = []
    const undo = createUndoManager(doc, () => ({ slideId: PULPO_FIRST_SLIDE_ID, selection: [] }), (place) => places.push(place))
    const count = () => slideOf(doc, PULPO_FIRST_SLIDE_ID).elements.length
    const start = count()
    insertElements(doc, PULPO_FIRST_SLIDE_ID, [rect(0, 0)])
    undo.stopCapturing()
    // A peer's change (another origin) is not ours to undo.
    const peer = new Y.Doc()
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
    peer.transact(() => undefined)
    insertElements(peer, PULPO_FIRST_SLIDE_ID, [rect(5, 5)])
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'remote')
    expect(count()).toBe(start + 2)
    undo.undo()
    expect(count()).toBe(start + 1)
    expect(places).toHaveLength(1)
    undo.redo()
    expect(count()).toBe(start + 2)
    expect(LOCAL_ORIGIN).toBeTruthy()
  })
})
