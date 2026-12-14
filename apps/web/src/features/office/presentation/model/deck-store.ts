import * as Y from 'yjs'
import { compareOrder, deckRoots, readDeck, readSlideMap, type Deck, type DeckRoots, type Slide } from '@pulpo/office/presentation'

/**
 * The live deck as plain data, kept up to date from the Y.Doc.
 *
 * Reading a whole deck on every keystroke would cost too much for a large presentation, so a
 * change to one slide re-reads only that slide, and every other `Slide` object keeps its identity
 * (thumbnails and the stage compare by identity to skip redrawing). A change to the deck's
 * themes, masters, layouts, or settings re-reads everything, which is rare.
 */
export class DeckStore {
  readonly doc: Y.Doc
  readonly roots: DeckRoots
  private deck: Deck
  private readonly cache = new Map<string, Slide>()
  private readonly listeners = new Set<() => void>()

  constructor(doc: Y.Doc) {
    this.doc = doc
    this.roots = deckRoots(doc)
    this.deck = readDeck(doc)
    for (const slide of this.deck.slides) this.cache.set(slide.id, slide)
    this.roots.slides.observeDeep(this.onSlides)
    for (const root of [this.roots.deck, this.roots.themes, this.roots.masters, this.roots.layouts]) root.observeDeep(this.onParts)
  }

  /** The current deck (a new object after every change). */
  readonly getSnapshot = (): Deck => this.deck

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  destroy(): void {
    this.roots.slides.unobserveDeep(this.onSlides)
    for (const root of [this.roots.deck, this.roots.themes, this.roots.masters, this.roots.layouts]) root.unobserveDeep(this.onParts)
    this.listeners.clear()
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private readonly onParts = () => {
    this.deck = readDeck(this.doc)
    this.cache.clear()
    for (const slide of this.deck.slides) this.cache.set(slide.id, slide)
    this.emit()
  }

  private readonly onSlides = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    const changed = new Set<string>()
    for (const event of events) {
      if (event.target === this.roots.slides) {
        for (const key of event.changes.keys.keys()) changed.add(key)
        continue
      }
      const id = event.path[0]
      if (typeof id === 'string') changed.add(id)
    }
    for (const id of changed) {
      const map = this.roots.slides.get(id)
      if (map instanceof Y.Map) this.cache.set(id, readSlideMap(id, map))
      else this.cache.delete(id)
    }
    const entries: { id: string; order: string }[] = []
    for (const [id, map] of this.roots.slides.entries()) {
      if (!(map instanceof Y.Map)) continue
      const order = map.get('order')
      entries.push({ id, order: typeof order === 'string' ? order : '' })
    }
    entries.sort(compareOrder)
    const slides: Slide[] = []
    for (const { id } of entries) {
      let slide = this.cache.get(id)
      if (!slide) {
        slide = readSlideMap(id, this.roots.slides.get(id)!)
        this.cache.set(id, slide)
      }
      slides.push(slide)
    }
    this.deck = { ...this.deck, slides }
    this.emit()
  }
}
