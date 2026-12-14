import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck, PULPO_FIRST_SLIDE_ID, readDeck, type ShapeElement } from '@pulpo/office/presentation'
import { clipText, copyElements, copySlides, parseClip, placePasted } from './clipboard'
import { insertElements } from './ops'

function deckWithBox() {
  const doc = new Y.Doc()
  initializeDeck(doc)
  const shape: ShapeElement = {
    type: 'shape', id: '', z: '', name: 'Box', xfrm: { x: 100, y: 100, w: 500, h: 500 }, geometry: { kind: 'preset', name: 'rect' },
    text: { body: {}, listStyle: [], paragraphs: [{ props: {}, runs: [{ kind: 'text', text: 'Hello', props: {} }] }] },
  }
  const [id] = insertElements(doc, PULPO_FIRST_SLIDE_ID, [shape])
  return { deck: readDeck(doc), id: id! }
}

describe('clipboard', () => {
  it('round-trips elements and slides through text, with their text for other apps', () => {
    const { deck, id } = deckWithBox()
    const slide = deck.slides[0]!
    const clip = copyElements(deck, slide, [id], 'doc-1')
    expect(clip.elements).toHaveLength(1)
    expect(clipText(clip)).toBe('Hello')
    expect(parseClip(JSON.stringify(clip))).toEqual(clip)
    expect(parseClip('plain words')).toBeNull()
    expect(parseClip(JSON.stringify({ kind: 'elements' }))).toBeNull()
    const slides = copySlides(deck, [slide.id], 'doc-1')
    expect(slides.slides[0]!.id).toBe(slide.id)
  })

  it('places a paste on the same slide down and to the right, and drops duplicate placeholder roles', () => {
    const { deck, id } = deckWithBox()
    const slide = deck.slides[0]!
    const clip = copyElements(deck, slide, slide.elements.map((element) => element.id), 'doc-1')
    const placed = placePasted(deck, slide, clip.elements, 50)
    const box = placed.find((element) => element.name === 'Box')!
    expect(box.xfrm).toMatchObject({ x: 150, y: 150 })
    expect(placed.every((element) => !element.placeholder)).toBe(true)
    const elsewhere = placePasted(deck, { ...slide, elements: [] }, clip.elements.filter((element) => element.id === id), 50)
    expect(elsewhere[0]!.xfrm).toMatchObject({ x: 100, y: 100 })
  })

  it('rejects hostile or malformed clipboard JSON payloads', () => {
    // Unknown element type
    expect(parseClip(JSON.stringify({ kind: 'elements', docId: 'd', slideId: 's', elements: [{ id: '1', type: 'script' }] }))).toBeNull()
    // Non-finite or negative xfrm
    expect(parseClip(JSON.stringify({ kind: 'elements', docId: 'd', slideId: 's', elements: [{ id: '1', type: 'shape', xfrm: { x: 0, y: 0, w: -10, h: 10 } }] }))).toBeNull()
    expect(parseClip(JSON.stringify({ kind: 'elements', docId: 'd', slideId: 's', elements: [{ id: '1', type: 'shape', xfrm: { x: null, y: 0, w: 10, h: 10 } }] }))).toBeNull()
    // Traversal / invalid sha256
    expect(parseClip(JSON.stringify({
      kind: 'elements', docId: 'd', slideId: 's',
      elements: [{ id: '1', type: 'picture', fill: { kind: 'image', image: { sha256: '../etc/passwd', mime: 'image/png' } } }],
    }))).toBeNull()
    // Empty elements array
    expect(parseClip(JSON.stringify({ kind: 'elements', docId: 'd', slideId: 's', elements: [] }))).toBeNull()
    // Malformed slide
    expect(parseClip(JSON.stringify({ kind: 'slides', docId: 'd', slides: [{ id: 's1', layoutId: 'l1', elements: [{ id: '1', type: 'bogus' }] }] }))).toBeNull()
  })
})
