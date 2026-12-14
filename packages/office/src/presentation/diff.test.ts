import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { applyDeckDiff, diffDecks, mergeDecksThreeWay } from './diff.js'
import { initialPresentationUpdate } from './initial.js'
import { parsePptx, writePptx } from './pptx/index.js'
import { readDeck } from './ydeck.js'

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
})
