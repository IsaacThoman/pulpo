import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyDeckDiff, diffDecks, mergeDecksThreeWay } from './diff.js'
import { modelHash } from './hash.js'
import { initialPresentationUpdate } from './initial.js'
import type { GraphicElement, GroupElement, ShapeElement, TableElement } from './model.js'
import { parsePptx, writePptx } from './pptx/index.js'
import { deckRoots, elementToYMap, readDeck, slideToYMap } from './ydeck.js'

function createDeck(): Y.Doc {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, initialPresentationUpdate())
  return doc
}

describe('presentation diff and 3-way merge', () => {
  it('aligns slides by sldId and shapes by cNvPr@id across pptx round-trip and reports unchanged', () => {
    const doc = createDeck()
    const deck = readDeck(doc)
    const { bytes } = writePptx(deck, { assets: new Map() })
    const parsed = parsePptx(bytes).deck

    // Unedited round-trip reports unchanged!
    const result = applyDeckDiff(doc, parsed, { origin: 'agent' })
    expect(result.changed).toBe(false)
  })

  it('applies minimal shape text edits and preserves concurrent edits on 3-way merge', () => {
    const doc = createDeck()
    const base = readDeck(doc)

    // Export and re-parse so slide/shape ids match pptx export ids.
    const { bytes } = writePptx(base, { assets: new Map() })
    const proposed = parsePptx(bytes).deck
    const firstShape = proposed.slides[0]!.elements[0]!
    if (firstShape.type === 'shape') {
      firstShape.text = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Q4 Strategy', props: {} }] }] }
    }

    const summary = diffDecks(base, proposed)
    expect(summary.changed).toBe(true)
    expect(summary.modifiedSlides).toBe(1)
    expect(summary.summary).toBe('1 slide edited')

    // Meanwhile the user edits the second shape (subtitle) on the same slide!
    const current = structuredClone(base)
    const secondShape = current.slides[0]!.elements[1]!
    if (secondShape.type === 'shape') {
      secondShape.text = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'User subtitle', props: {} }] }] }
    }

    const merged = mergeDecksThreeWay(base, proposed, current)
    const s0 = merged.slides[0]!
    expect(s0.elements[0]!.type === 'shape' && s0.elements[0]!.text?.paragraphs[0]?.runs[0]).toMatchObject({ text: 'Q4 Strategy' })
    expect(s0.elements[1]!.type === 'shape' && s0.elements[1]!.text?.paragraphs[0]?.runs[0]).toMatchObject({ text: 'User subtitle' })

    const applied = applyDeckDiff(doc, merged, { origin: 'client' })
    expect(applied.changed).toBe(true)
    const after = readDeck(doc)
    expect(after.slides[0]!.elements[0]!.type === 'shape' && after.slides[0]!.elements[0]!.text?.paragraphs[0]?.runs[0]).toMatchObject({ text: 'Q4 Strategy' })
    expect(after.slides[0]!.elements[1]!.type === 'shape' && after.slides[0]!.elements[1]!.text?.paragraphs[0]?.runs[0]).toMatchObject({ text: 'User subtitle' })
  })

  it('#2: editing a PowerPoint table, group, or graphic updates it in place without deleting it', () => {
    const doc = createDeck()
    const base = readDeck(doc)
    const table: TableElement = {
      type: 'table',
      id: 'tbl-1',
      name: 'Table 1',
      z: 'a5',
      xfrm: { x: 100, y: 100, w: 4000, h: 2000 },
      columns: [{ id: 'c1', w: 2000 }, { id: 'c2', w: 2000 }],
      rows: [{
        id: 'r1',
        h: 1000,
        cells: [
          { text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Old A1', props: {} }] }] } },
          { text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Old B1', props: {} }] }] } },
        ],
      }],
      flags: {},
    }
    const childShape: ShapeElement = {
      type: 'shape',
      id: 'g-child-1',
      name: 'Inner Shape',
      z: 'a0',
      xfrm: { x: 0, y: 0, w: 1000, h: 500 },
      text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Group old', props: {} }] }] },
    }
    const group: GroupElement = {
      type: 'group',
      id: 'grp-1',
      name: 'Group 1',
      z: 'a6',
      xfrm: { x: 200, y: 200, w: 3000, h: 1500 },
      child: { x: 0, y: 0, w: 3000, h: 1500 },
      children: [childShape],
    }
    const graphic: GraphicElement = {
      type: 'graphic',
      id: 'gfx-1',
      name: 'SmartArt 1',
      z: 'a7',
      xfrm: { x: 300, y: 300, w: 2000, h: 1000 },
      kind: 'smartart',
      raw: { xml: '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="99" name="SmartArt 1"/></p:nvGraphicFramePr></p:graphicFrame>' },
    }

    const slideElements = deckRoots(doc).slides.get(base.slides[0]!.id)!.get('elements') as Y.Map<Y.Map<unknown>>
    doc.transact(() => {
      slideElements.set(table.id, elementToYMap(table))
      slideElements.set(group.id, elementToYMap(group))
      slideElements.set(graphic.id, elementToYMap(graphic))
    })

    const target = structuredClone(readDeck(doc))
    const tTable = target.slides[0]!.elements.find((e): e is TableElement => e.type === 'table')!
    tTable.rows[0]!.cells[0]!.text.paragraphs[0]!.runs[0] = { kind: 'text', text: 'New A1', props: {} }

    const tGroup = target.slides[0]!.elements.find((e): e is GroupElement => e.type === 'group')!
    const tInner = tGroup.children[0] as ShapeElement
    tInner.text!.paragraphs[0]!.runs[0] = { kind: 'text', text: 'Group updated', props: {} }

    const tGraphic = target.slides[0]!.elements.find((e): e is GraphicElement => e.type === 'graphic')!
    tGraphic.xfrm = { x: 500, y: 600, w: 2200, h: 1200 }

    const res = applyDeckDiff(doc, target, { origin: 'agent', mode: 'merge' })
    expect(res.changed).toBe(true)

    const after = readDeck(doc)
    const afterTable = after.slides[0]!.elements.find((e): e is TableElement => e.type === 'table')
    expect(afterTable).toBeDefined()
    expect(afterTable!.rows[0]!.cells[0]!.text.paragraphs[0]!.runs[0]).toMatchObject({ text: 'New A1' })

    const afterGroup = after.slides[0]!.elements.find((e): e is GroupElement => e.type === 'group')
    expect(afterGroup).toBeDefined()
    expect((afterGroup!.children[0] as ShapeElement).text!.paragraphs[0]!.runs[0]).toMatchObject({ text: 'Group updated' })

    const afterGraphic = after.slides[0]!.elements.find((e): e is GraphicElement => e.type === 'graphic')
    expect(afterGraphic).toBeDefined()
    expect(afterGraphic!.xfrm).toEqual({ x: 500, y: 600, w: 2200, h: 1200 })
  })

  it('#13: merges proposed slide and element reordering in 3-way merge while keeping concurrent additions', () => {
    const doc = createDeck()
    const initial = readDeck(doc)
    const s1 = initial.slides[0]!
    const s2 = structuredClone(s1)
    s2.id = 'slide-2'
    s2.sldId = 257
    s2.order = 'a1'
    if (s2.elements[0]?.type === 'shape') {
      s2.elements[0].text = { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Slide 2 title', props: {} }] }] }
    }
    doc.transact(() => {
      deckRoots(doc).slides.set(s2.id, slideToYMap(s2))
    })

    const base = readDeck(doc)
    const proposed = structuredClone(base)
    // Reorder slides: [s2, s1] and reverse elements on s1.
    proposed.slides = [proposed.slides[1]!, proposed.slides[0]!]
    proposed.slides[1]!.elements = [...proposed.slides[1]!.elements].reverse()

    expect(diffDecks(base, proposed).reordered).toBe(true)

    // Concurrently user adds slide-3 at the end.
    const current = structuredClone(base)
    const s3 = structuredClone(s1)
    s3.id = 'slide-3'
    s3.sldId = 258
    s3.order = 'a2'
    current.slides.push(s3)

    const merged = mergeDecksThreeWay(base, proposed, current)
    expect(merged.slides.map((s) => s.id)).toEqual(['slide-2', 'slide-3', base.slides[0]!.id])
    const mergedS1 = merged.slides.find((s) => s.id === base.slides[0]!.id)!
    expect(mergedS1.elements.map((e) => e.id)).toEqual([...base.slides[0]!.elements.map((e) => e.id)].reverse())
  })

  it('#18: restore mode restores exact slide order and element z keys so modelHash matches for Redo', () => {
    const doc = createDeck()
    const initial = readDeck(doc)
    const s2 = structuredClone(initial.slides[0]!)
    s2.id = 'slide-2'
    s2.sldId = 257
    s2.order = 'a1'
    doc.transact(() => {
      deckRoots(doc).slides.set(s2.id, slideToYMap(s2))
    })

    const before = readDeck(doc)
    const beforeHash = modelHash(before)

    // Reorder slides and elements in merge mode.
    const reordered = structuredClone(before)
    reordered.slides = [reordered.slides[1]!, reordered.slides[0]!]
    reordered.slides[0]!.elements = [...reordered.slides[0]!.elements].reverse()
    expect(applyDeckDiff(doc, reordered, { origin: 'agent', mode: 'merge' }).changed).toBe(true)
    expect(modelHash(readDeck(doc))).not.toBe(beforeHash)

    // Restore back to `before`: must match `beforeHash` identically!
    expect(applyDeckDiff(doc, before, { origin: 'restore', mode: 'restore' }).changed).toBe(true)
    expect(modelHash(readDeck(doc))).toBe(beforeHash)
  })
})
