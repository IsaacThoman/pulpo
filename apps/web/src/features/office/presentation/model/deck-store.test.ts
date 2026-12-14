import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck, PULPO_FIRST_SLIDE_ID, readDeck } from '@pulpo/office/presentation'
import { DeckStore } from './deck-store'
import { addSlide, insertElements } from './ops'

describe('DeckStore', () => {
  it('re-reads only the slides that changed, so other slides keep their identity', () => {
    const doc = new Y.Doc()
    initializeDeck(doc)
    const second = addSlide(doc, readDeck(doc), { afterId: PULPO_FIRST_SLIDE_ID })!
    const store = new DeckStore(doc)
    let notified = 0
    const unsubscribe = store.subscribe(() => { notified += 1 })
    const before = store.getSnapshot()
    insertElements(doc, second, [{ type: 'shape', id: '', z: '', name: 'Box', xfrm: { x: 0, y: 0, w: 10, h: 10 } }])
    const after = store.getSnapshot()
    expect(notified).toBe(1)
    expect(after).not.toBe(before)
    expect(after.slides[0]).toBe(before.slides[0])
    expect(after.slides[1]).not.toBe(before.slides[1])
    expect(after.slides[1]!.elements).toHaveLength(before.slides[1]!.elements.length + 1)
    expect(after.themes).toBe(before.themes)
    unsubscribe()
    store.destroy()
  })
})
