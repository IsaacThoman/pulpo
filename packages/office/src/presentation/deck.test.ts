import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { presentationHasContent, PRESENTATION_ROOTS, updateRootNames } from '../kinds/index.js'
import { modelHash, partHash, presentationModelHash } from './hash.js'
import { createInitialDeck, initialPresentationUpdate, initializeDeck, PULPO_FIRST_SLIDE_ID, PULPO_LAYOUT_IDS } from './initial.js'
import type { Deck, Slide } from './model.js'
import { compareOrder, orderKeyBetween } from './order.js'
import { deckProjection, presentationText } from './projection.js'
import { parsePptx } from './pptx/parse.js'
import { readParagraphs, writeParagraphs } from './text-yjs.js'
import { deckRoots, readDeck, readSlide, slideIds, slideToYMap, writeDeck } from './ydeck.js'

const FIXTURES = new URL('../../fixtures/pptx/', import.meta.url)
const fixtureNames = readdirSync(FIXTURES).filter((name) => name.endsWith('.pptx'))
const fixture = (name: string) => parsePptx(readFileSync(new URL(name, FIXTURES)))

/** Two replicas of one document, and a way to exchange their changes. */
function replicas(deck: Deck): { a: Y.Doc; b: Y.Doc; sync: () => void } {
  const a = new Y.Doc()
  writeDeck(a, deck)
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  return {
    a,
    b,
    sync: () => {
      const fromA = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b))
      const fromB = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a))
      Y.applyUpdate(b, fromA)
      Y.applyUpdate(a, fromB)
    },
  }
}

const elementMap = (doc: Y.Doc, slideId: string, elementId: string) =>
  ((deckRoots(doc).slides.get(slideId)!.get('elements') as Y.Map<Y.Map<unknown>>).get(elementId))!

describe('the initial deck', () => {
  it('has the Pulpo theme, a master, the seven standard layouts, and a Title slide', () => {
    const deck = createInitialDeck()
    expect(Object.values(deck.themes).map((theme) => theme.name)).toEqual(['Pulpo'])
    expect(Object.keys(deck.masters)).toHaveLength(1)
    const layouts = Object.values(deck.layouts).sort((a, b) => compareOrder(a, b))
    expect(layouts.map((layout) => layout.name)).toEqual([
      'Title Slide', 'Title and Content', 'Section Header', 'Two Content', 'Comparison', 'Title Only', 'Blank',
    ])
    expect(deck.slides).toHaveLength(1)
    expect(deck.slides[0]!.layoutId).toBe(PULPO_LAYOUT_IDS.title)
    expect(deck.slides[0]!.elements.map((element) => element.placeholder?.type)).toEqual(['ctrTitle', 'subTitle'])
    // Every layout placeholder inherits from a master placeholder of its kind.
    const master = Object.values(deck.masters)[0]!
    const masterTypes = new Set(master.elements.map((element) => element.placeholder?.type))
    expect([...masterTypes].sort()).toEqual(['body', 'dt', 'ftr', 'sldNum', 'title'])
  })

  it('writes into an empty document once, and only the presentation roots', () => {
    const doc = new Y.Doc()
    expect(presentationHasContent(doc)).toBe(false)
    expect(initializeDeck(doc)).toBe(true)
    expect(initializeDeck(doc)).toBe(false)
    expect(presentationHasContent(doc)).toBe(true)
    expect([...updateRootNames(Y.encodeStateAsUpdate(doc))].sort()).toEqual(Object.values(PRESENTATION_ROOTS).sort())
    expect(slideIds(doc)).toEqual([PULPO_FIRST_SLIDE_ID])
    expect(readDeck(doc)).toEqual(createInitialDeck())
  })

  it('converges when the server state and an editor’s initialisation meet', () => {
    const server = new Y.Doc()
    Y.applyUpdate(server, initialPresentationUpdate())
    const editor = new Y.Doc()
    initializeDeck(editor)
    Y.applyUpdate(server, Y.encodeStateAsUpdate(editor))
    Y.applyUpdate(editor, Y.encodeStateAsUpdate(server))
    expect(readDeck(server)).toEqual(readDeck(editor))
    expect(slideIds(server)).toEqual([PULPO_FIRST_SLIDE_ID])
  })

  it('projects to text with its placeholders listed', () => {
    const doc = new Y.Doc()
    initializeDeck(doc)
    expect(presentationText(doc)).toBe('## Slide 1\n[2 Title 1]\n[3 Subtitle 2]')
  })
})

describe('the deck in Yjs', () => {
  it.each(fixtureNames)('round-trips %s through a Y.Doc without loss', (name) => {
    const { deck } = fixture(name)
    const doc = new Y.Doc()
    writeDeck(doc, deck)
    expect(readDeck(doc)).toEqual(JSON.parse(JSON.stringify(deck)))
    // A second document from the same model hashes the same.
    const again = new Y.Doc()
    writeDeck(again, deck)
    expect(presentationModelHash(again)).toBe(presentationModelHash(doc))
  })

  it('reads one slide, and skips malformed entries instead of failing', () => {
    const { deck } = fixture('02-shapes-16x9.pptx')
    const doc = new Y.Doc()
    writeDeck(doc, deck)
    expect(readSlide(doc, deck.slides[1]!.id)).toEqual(JSON.parse(JSON.stringify(deck.slides[1])))
    expect(readSlide(doc, 'missing')).toBeNull()
    const elements = deckRoots(doc).slides.get(deck.slides[0]!.id)!.get('elements') as Y.Map<unknown>
    elements.set('junk', 'not a map')
    const bogus = new Y.Map<unknown>()
    elements.set('bogus', bogus)
    bogus.set('type', 'hologram')
    expect(readSlide(doc, deck.slides[0]!.id)!.elements.map((element) => element.id)).toEqual(deck.slides[0]!.elements.map((element) => element.id))
  })

  it('hashes the model, not the Yjs history', () => {
    const { deck } = fixture('02-shapes-16x9.pptx')
    const doc = new Y.Doc()
    writeDeck(doc, deck)
    const before = presentationModelHash(doc)
    const shape = deck.slides[0]!.elements.find((element) => element.xfrm)!
    const x = elementMap(doc, deck.slides[0]!.id, shape.id)
    const original = x.get('x')
    x.set('x', 1)
    expect(presentationModelHash(doc)).not.toBe(before)
    x.set('x', original)
    expect(presentationModelHash(doc)).toBe(before)
    // Part hashes ignore ids and order, so an unchanged part can be written back verbatim.
    const layout = Object.values(deck.layouts)[0]!
    expect(partHash({ ...layout, id: 'other', order: 'zz' })).toBe(partHash(layout))
    expect(modelHash({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe(modelHash({ a: [1, { c: 3, d: 2 }], b: 1 }))
  })

  it('projects decks to text in slide order with notes, tables, and pictures', () => {
    const layouts = deckProjection(fixture('01-layouts-4x3.pptx').deck)
    expect(layouts).toContain('## Slide 1\n[2 Title 1] Quarterly Review\n[3 Subtitle 2] Default theme, 4:3, title slide layout\n\nNotes:\nWelcome everyone.')
    expect(layouts).toContain('[3 Content Placeholder 2]\nFirst level bullet\n  Second level bullet\n    Third level')
    expect(layouts).toContain('[image: image.png]')
    const shapes = deckProjection(fixture('02-shapes-16x9.pptx').deck)
    expect(shapes).toMatch(/\| Region \| Q1 \| Q2 \| Q3 \|/)
    expect(shapes).toMatch(/\[chart: [^\]]*series/)
  })
})

describe('concurrent editing', () => {
  const base = () => fixture('02-shapes-16x9.pptx').deck

  it('merges a move on one replica with a resize on the other', () => {
    const deck = base()
    const slideId = deck.slides[0]!.id
    const element = deck.slides[0]!.elements.find((item) => item.type === 'shape' && !item.placeholder)!
    const { a, b, sync } = replicas(deck)
    a.transact(() => {
      elementMap(a, slideId, element.id).set('x', 111_111)
      elementMap(a, slideId, element.id).set('y', 222_222)
    })
    b.transact(() => {
      elementMap(b, slideId, element.id).set('w', 333_333)
      elementMap(b, slideId, element.id).set('h', 444_444)
    })
    sync()
    for (const doc of [a, b]) {
      const merged = readSlide(doc, slideId)!.elements.find((item) => item.id === element.id)!
      expect(merged.xfrm).toMatchObject({ x: 111_111, y: 222_222, w: 333_333, h: 444_444 })
    }
    expect(presentationModelHash(a)).toBe(presentationModelHash(b))
  })

  it('merges concurrent text edits in one shape and in its notes', () => {
    const deck = createInitialDeck()
    const { a, b, sync } = replicas(deck)
    const title = (doc: Y.Doc) => elementMap(doc, PULPO_FIRST_SLIDE_ID, '2').get('text') as Y.XmlFragment
    writeParagraphs(title(a), [{ props: {}, runs: [{ kind: 'text', text: 'Quarterly review', props: {} }] }])
    sync()
    const textOf = (doc: Y.Doc) => (title(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText
    textOf(a).insert(0, 'Q3 ')
    textOf(b).insert(textOf(b).length, ' 2026')
    textOf(b).format(0, 9, { bold: { value: true } })
    const notes = (doc: Y.Doc) => deckRoots(doc).slides.get(PULPO_FIRST_SLIDE_ID)!.get('notes') as Y.XmlFragment
    writeParagraphs(notes(a), [{ props: {}, runs: [{ kind: 'text', text: 'From A', props: {} }] }])
    writeParagraphs(notes(b), [{ props: {}, runs: [{ kind: 'text', text: 'From B', props: {} }] }])
    sync()
    const paragraphsA = readParagraphs(title(a))
    expect(paragraphsA).toEqual(readParagraphs(title(b)))
    expect(paragraphsA[0]!.runs.map((run) => (run.kind === 'text' ? run.text : '')).join('')).toBe('Q3 Quarterly review 2026')
    expect(paragraphsA[0]!.runs.some((run) => run.props.bold)).toBe(true)
    // Both note paragraphs survive, in the same order on both sides.
    expect(readParagraphs(notes(a))).toEqual(readParagraphs(notes(b)))
    expect(readParagraphs(notes(a))).toHaveLength(2)
    expect(presentationText(a)).toBe(presentationText(b))
  })

  it('converges when two replicas reorder slides at once', () => {
    const deck = base()
    const ids = deck.slides.map((slide) => slide.id)
    const { a, b, sync } = replicas(deck)
    const orderOf = (doc: Y.Doc, id: string) => deckRoots(doc).slides.get(id)!.get('order') as string
    const sorted = (doc: Y.Doc) => slideIds(doc)
    // A moves the last slide to the front; B moves the first slide to the end.
    deckRoots(a).slides.get(ids.at(-1)!)!.set('order', orderKeyBetween(null, orderOf(a, ids[0]!)))
    deckRoots(b).slides.get(ids[0]!)!.set('order', orderKeyBetween(orderOf(b, ids.at(-1)!), null))
    sync()
    expect(sorted(a)).toEqual(sorted(b))
    expect(sorted(a)).toEqual([ids.at(-1), ...ids.slice(1, -1), ids[0]])
    expect(readDeck(a).slides.map((slide: Slide) => slide.id)).toEqual(sorted(a))
  })

  it('keeps both slides when two replicas insert at the same position', () => {
    const deck = createInitialDeck()
    const { a, b, sync } = replicas(deck)
    const insert = (doc: Y.Doc, id: string) => {
      const after = deckRoots(doc).slides.get(PULPO_FIRST_SLIDE_ID)!.get('order') as string
      const slide: Slide = { id, order: orderKeyBetween(after, null), layoutId: PULPO_LAYOUT_IDS.blank, elements: [] }
      deckRoots(doc).slides.set(id, slideToYMap(slide))
    }
    insert(a, 'slide-a')
    insert(b, 'slide-b')
    sync()
    expect(slideIds(a)).toEqual(slideIds(b))
    expect(slideIds(a)).toEqual([PULPO_FIRST_SLIDE_ID, 'slide-a', 'slide-b'])
  })

  it('clamps extreme slide dimensions when reading from Y.Doc', () => {
    const doc = new Y.Doc()
    const roots = deckRoots(doc)
    roots.deck.set('width', 50)
    roots.deck.set('height', 900_000_000)
    expect(readDeck(doc).size).toEqual({ cx: 914_400, cy: 51_206_400 })
  })
})
