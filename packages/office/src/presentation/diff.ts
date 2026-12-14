/**
 * Minimal Yjs diff, structured diff summaries, and 3-way slide/shape-level merge for live
 * presentations (`.pptx`), used by agent push, suggest mode, and undo/redo.
 */
import * as Y from 'yjs'
import { canonicalJson } from './hash.js'
import type { Deck, Paragraph, Slide, SlideElement, TextBody } from './model.js'
import { orderKeyBetween, orderKeysBetween } from './order.js'
import { paragraphText, readParagraphs, writeParagraphs } from './text-yjs.js'
import { deckRoots, elementToYMap, jsonValue, readDeck, slideToYMap } from './ydeck.js'

export interface DeckDiffApplyOptions {
  origin?: unknown
  /**
   * `'merge'` (default, agent push): aligns slides by `sldId` and elements by `cNvPr@id`, updates
   * only changed keys, and preserves `deck.kept` and untouched themes/masters/layouts.
   * `'restore'` (undo/redo): brings the deck into exact agreement with `target`.
   */
  mode?: 'merge' | 'restore'
}

export interface DeckDiffApplyResult {
  changed: boolean
  notes: string[]
}

export interface DeckDiffSummary {
  changed: boolean
  modifiedSlides: number
  addedSlides: number
  deletedSlides: number
  reordered: boolean
  summary: string
}

const MAX_SHAPE_ID = 0x7fff_ffff

/** Exact match for `pptx/write.ts:derivedSlideId` so live slides align to their exported `p:sldId`. */
function derivedSlideId(slideId: string): number {
  let hash = 2166136261
  for (let i = 0; i < slideId.length; i += 1) {
    hash ^= slideId.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return 256 + ((hash >>> 0) % 0x7fff_feff)
}

/** Exact match for `pptx/write-elements.ts:assignShapeIds` so live elements align to `p:cNvPr@id`. */
function exportedShapeIds(elements: readonly SlideElement[]): Map<string, string> {
  const ids = new Map<string, number>()
  const used = new Set<number>([1])
  const pending: SlideElement[] = []
  const rawShapeId = (xml: string): number | undefined => {
    const match = /<[\w.-]*:?cNvPr\b[^>]*?\sid="(\d+)"/.exec(xml)
    return match ? Number(match[1]) : undefined
  }
  const walk = (list: readonly SlideElement[]) => {
    for (const element of list) {
      const raw = element.type === 'graphic' ? element.raw.xml : element.type === 'chart' ? element.raw?.xml ?? '' : ''
      const own = /^\d+$/.test(element.id) ? Number(element.id) : raw ? rawShapeId(raw) : undefined
      if (own !== undefined && own > 1 && own <= MAX_SHAPE_ID && !used.has(own) && !ids.has(element.id)) {
        ids.set(element.id, own)
        used.add(own)
      } else if (!ids.has(element.id)) {
        pending.push(element)
      }
      if (element.type === 'group') walk(element.children)
      else if (element.type === 'graphic' && element.children) walk(element.children)
    }
  }
  walk(elements)
  let next = 2
  for (const element of pending) {
    if (ids.has(element.id)) continue
    while (used.has(next)) next += 1
    ids.set(element.id, next)
    used.add(next)
  }
  return new Map([...ids.entries()].map(([id, num]) => [id, String(num)]))
}

function slideSldId(slide: Slide, used: Set<number>): number {
  if (slide.sldId !== undefined && slide.sldId >= 256 && !used.has(slide.sldId)) {
    used.add(slide.sldId)
    return slide.sldId
  }
  let id = derivedSlideId(slide.id)
  while (used.has(id)) id += 1
  used.add(id)
  return id
}

function slideSignatureText(slide: Slide): string {
  const parts: string[] = []
  const visit = (el: SlideElement) => {
    if (el.type === 'shape' && el.text) {
      for (const p of el.text.paragraphs) parts.push(paragraphText(p).trim())
    } else if (el.type === 'group') {
      el.children.forEach(visit)
    }
  }
  slide.elements.forEach(visit)
  return parts.filter(Boolean).join(' ').toLowerCase()
}

function wordSimilarity(a: string, b: string): number {
  const wordsA = new Set(a.split(/\s+/).filter(Boolean))
  const wordsB = new Set(b.split(/\s+/).filter(Boolean))
  if (!wordsA.size && !wordsB.size) return 1
  if (!wordsA.size || !wordsB.size) return 0
  let shared = 0
  for (const w of wordsA) if (wordsB.has(w)) shared++
  return (2 * shared) / (wordsA.size + wordsB.size)
}

/** Matches target slides to live slides by `sldId`, direct `id`, then text similarity. */
function matchSlides(liveSlides: readonly Slide[], targetSlides: readonly Slide[]): Map<number, number> {
  const targetToLive = new Map<number, number>()
  const usedLive = new Set<number>()

  const usedIds = new Set<number>()
  const liveSldIds = liveSlides.map((slide) => slideSldId(slide, usedIds))
  const liveBySldId = new Map<number, number>()
  liveSldIds.forEach((sldId, index) => liveBySldId.set(sldId, index))
  const liveById = new Map<string, number>()
  liveSlides.forEach((slide, index) => liveById.set(slide.id, index))

  // Pass 1: exact sldId match
  for (let ti = 0; ti < targetSlides.length; ti++) {
    const tSldId = targetSlides[ti]!.sldId
    if (tSldId !== undefined) {
      const li = liveBySldId.get(tSldId)
      if (li !== undefined && !usedLive.has(li)) {
        targetToLive.set(ti, li)
        usedLive.add(li)
      }
    }
  }
  // Pass 2: direct slide id match
  for (let ti = 0; ti < targetSlides.length; ti++) {
    if (targetToLive.has(ti)) continue
    const li = liveById.get(targetSlides[ti]!.id)
    if (li !== undefined && !usedLive.has(li)) {
      targetToLive.set(ti, li)
      usedLive.add(li)
    }
  }
  // Pass 3: content similarity for remaining unmatched slides (handles recreated slides without sldId)
  const remainingTarget = targetSlides.map((_, i) => i).filter((i) => !targetToLive.has(i))
  const remainingLive = liveSlides.map((_, i) => i).filter((i) => !usedLive.has(i))
  if (remainingTarget.length && remainingLive.length) {
    const liveTexts = new Map(remainingLive.map((li) => [li, slideSignatureText(liveSlides[li]!)]))
    for (const ti of remainingTarget) {
      const tText = slideSignatureText(targetSlides[ti]!)
      let best: { li: number; score: number } | undefined
      for (const li of remainingLive) {
        if (usedLive.has(li)) continue
        const score = wordSimilarity(tText, liveTexts.get(li)!)
        if (score >= 0.5 && (!best || score > best.score)) best = { li, score }
      }
      if (best) {
        targetToLive.set(ti, best.li)
        usedLive.add(best.li)
      }
    }
  }
  return targetToLive
}

/** Matches target elements to live elements by direct id or exported `cNvPr@id`. */
function matchElements(liveElements: readonly SlideElement[], targetElements: readonly SlideElement[]): Map<number, number> {
  const targetToLive = new Map<number, number>()
  const usedLive = new Set<number>()
  const liveById = new Map<string, number>()
  const exported = exportedShapeIds(liveElements)
  const liveByExportedId = new Map<string, number>()
  liveElements.forEach((el, index) => {
    liveById.set(el.id, index)
    const expId = exported.get(el.id)
    if (expId !== undefined && !liveByExportedId.has(expId)) liveByExportedId.set(expId, index)
  })

  for (let ti = 0; ti < targetElements.length; ti++) {
    const tEl = targetElements[ti]!
    const li = liveById.get(tEl.id) ?? liveByExportedId.get(tEl.id)
    if (li !== undefined && !usedLive.has(li) && liveElements[li]!.type === tEl.type) {
      targetToLive.set(ti, li)
      usedLive.add(li)
    }
  }
  return targetToLive
}

function normalizeElementForCompare(el: SlideElement): Record<string, unknown> {
  const { id: _id, z: _z, extra: _extra, extraRels: _extraRels, ...rest } = el
  if (rest.type === 'shape' && rest.text) {
    return { ...rest, text: normalizeTextBody(rest.text) }
  }
  return rest as Record<string, unknown>
}

function normalizeTextBody(text: TextBody | undefined): TextBody | undefined {
  if (!text) return undefined
  const paragraphs = text.paragraphs.map((p) => ({
    props: p.props,
    runs: p.runs,
  }))
  return { body: text.body, listStyle: text.listStyle, paragraphs }
}

function canonicalElement(el: SlideElement): string {
  return canonicalJson(normalizeElementForCompare(el))
}

function canonicalParagraphs(paragraphs: readonly Paragraph[] | undefined): string {
  return canonicalJson(paragraphs ?? [])
}

function syncKey(map: Y.Map<unknown>, key: string, next: unknown): boolean {
  const prev = map.get(key)
  if (next === undefined) {
    if (map.has(key)) { map.delete(key); return true }
    return false
  }
  const clean = jsonValue(next)
  if (canonicalJson(prev) === canonicalJson(clean)) return false
  map.set(key, clean)
  return true
}

function syncTextBody(map: Y.Map<unknown>, live: TextBody | undefined, target: TextBody | undefined): boolean {
  let changed = false
  if (!target) {
    for (const key of ['body', 'autofit', 'listStyle'] as const) {
      if (map.has(key)) { map.delete(key); changed = true }
    }
    const existing = map.get('text')
    if (existing instanceof Y.XmlFragment && existing.length) {
      writeParagraphs(existing, [])
      changed = true
    }
    return changed
  }
  const { autofit, ...body } = target.body
  if (syncKey(map, 'body', Object.keys(body).length ? body : undefined)) changed = true
  if (syncKey(map, 'autofit', autofit)) changed = true
  if (syncKey(map, 'listStyle', target.listStyle.some(Boolean) ? target.listStyle : undefined)) changed = true
  const existing = map.get('text')
  if (existing instanceof Y.XmlFragment) {
    const liveParas = live?.paragraphs ?? readParagraphs(existing)
    if (canonicalParagraphs(liveParas) !== canonicalParagraphs(target.paragraphs)) {
      writeParagraphs(existing, target.paragraphs)
      changed = true
    }
  } else {
    const fragment = new Y.XmlFragment()
    map.set('text', fragment)
    writeParagraphs(fragment, target.paragraphs)
    changed = true
  }
  return changed
}

/** Updates a single existing element Y.Map minimally in place; returns whether any key changed. */
function syncElementMap(map: Y.Map<unknown>, live: SlideElement, target: SlideElement, desiredZ: string, mode: 'merge' | 'restore'): boolean {
  if (live.type !== target.type) return false
  let changed = false

  if (syncKey(map, 'name', target.name)) changed = true
  if (live.z !== desiredZ) { map.set('z', desiredZ); changed = true }

  // Transform coordinates (individual keys so concurrent move + resize merge).
  if (target.xfrm) {
    if (syncKey(map, 'x', target.xfrm.x)) changed = true
    if (syncKey(map, 'y', target.xfrm.y)) changed = true
    if (syncKey(map, 'w', target.xfrm.w)) changed = true
    if (syncKey(map, 'h', target.xfrm.h)) changed = true
    if (syncKey(map, 'rot', target.xfrm.rot || undefined)) changed = true
    if (syncKey(map, 'flipH', target.xfrm.flipH ? true : undefined)) changed = true
    if (syncKey(map, 'flipV', target.xfrm.flipV ? true : undefined)) changed = true
  } else if (live.xfrm) {
    for (const key of ['x', 'y', 'w', 'h', 'rot', 'flipH', 'flipV'] as const) {
      if (map.has(key)) { map.delete(key); changed = true }
    }
  }

  for (const key of ['descr', 'title', 'hidden', 'placeholder', 'link'] as const) {
    if (syncKey(map, key, target[key])) changed = true
  }
  if (mode === 'restore') {
    for (const key of ['extra', 'extraRels'] as const) {
      if (syncKey(map, key, target[key])) changed = true
    }
  }

  switch (target.type) {
    case 'shape': {
      const liveShape = live as typeof target
      if (syncKey(map, 'textBox', target.textBox ? true : undefined)) changed = true
      for (const key of ['connector', 'geometry', 'fill', 'line', 'style', 'textXfrm', 'effects'] as const) {
        if (syncKey(map, key, target[key])) changed = true
      }
      if (syncTextBody(map, liveShape.text, target.text)) changed = true
      break
    }
    case 'picture': {
      for (const key of ['fill', 'geometry', 'line', 'style', 'media', 'effects'] as const) {
        if (syncKey(map, key, target[key])) changed = true
      }
      break
    }
    case 'chart': {
      const liveChart = live as typeof target
      if (canonicalJson(liveChart.chart) !== canonicalJson(target.chart)) {
        map.set('chart', jsonValue(target.chart))
        changed = true
      }
      if (mode === 'restore') {
        if (syncKey(map, 'part', target.part)) changed = true
        if (syncKey(map, 'raw', target.raw)) changed = true
      }
      break
    }
    case 'group': {
      const liveGroup = live as typeof target
      if (syncKey(map, 'childX', target.child.x)) changed = true
      if (syncKey(map, 'childY', target.child.y)) changed = true
      if (syncKey(map, 'childW', target.child.w)) changed = true
      if (syncKey(map, 'childH', target.child.h)) changed = true
      if (syncKey(map, 'fill', target.fill)) changed = true
      if (syncKey(map, 'effects', target.effects)) changed = true
      let childrenMap = map.get('children')
      if (!(childrenMap instanceof Y.Map)) {
        childrenMap = new Y.Map<Y.Map<unknown>>()
        map.set('children', childrenMap)
        changed = true
      }
      if (syncElementsMap(childrenMap as Y.Map<Y.Map<unknown>>, liveGroup.children, target.children, mode)) changed = true
      break
    }
    case 'table':
    case 'graphic': {
      // Handled by caller (`syncElementsMap`) when content changes, by installing a fresh
      // integrated `Y.Map` directly via `elementsMap.set(id, elementToYMap(...))` — never reading
      // `.has()` / `.entries()` on an unintegrated `Y.Map`.
      break
    }
  }
  return changed
}

function syncElementsMap(
  elementsMap: Y.Map<Y.Map<unknown>>,
  liveElements: readonly SlideElement[],
  targetElements: readonly SlideElement[],
  mode: 'merge' | 'restore',
): boolean {
  let changed = false
  const targetToLive = matchElements(liveElements, targetElements)
  const matchedLiveIndices = new Set(targetToLive.values())

  // Delete elements removed in target.
  for (let li = 0; li < liveElements.length; li++) {
    if (matchedLiveIndices.has(li)) continue
    elementsMap.delete(liveElements[li]!.id)
    changed = true
  }

  // Compute desired z-order keys preserving matched elements' z when order did not change.
  const matchedOrderUnchanged = (() => {
    let lastLive = -1
    for (let ti = 0; ti < targetElements.length; ti++) {
      const li = targetToLive.get(ti)
      if (li === undefined) continue
      if (li < lastLive) return false
      lastLive = li
    }
    return true
  })()

  const zKeys: string[] = new Array(targetElements.length)
  if (mode === 'restore' && targetElements.every((el) => Boolean(el.z))) {
    for (let ti = 0; ti < targetElements.length; ti++) zKeys[ti] = targetElements[ti]!.z
  } else if (matchedOrderUnchanged) {
    // Keep existing matched elements' z-keys and generate fractional keys only for inserted elements.
    for (let ti = 0; ti < targetElements.length; ti++) {
      const li = targetToLive.get(ti)
      if (li !== undefined) zKeys[ti] = liveElements[li]!.z
    }
    let idx = 0
    while (idx < targetElements.length) {
      if (zKeys[idx] !== undefined) { idx++; continue }
      const prev = idx > 0 ? zKeys[idx - 1]! : null
      let end = idx
      while (end < targetElements.length && zKeys[end] === undefined) end++
      const next = end < targetElements.length ? zKeys[end]! : null
      const generated = orderKeysBetween(prev, next, end - idx)
      for (let k = 0; k < generated.length; k++) zKeys[idx + k] = generated[k]!
      idx = end
    }
  } else {
    const generated = orderKeysBetween(null, null, targetElements.length)
    for (let ti = 0; ti < targetElements.length; ti++) zKeys[ti] = generated[ti]!
  }

  const usedIds = new Set<string>([...elementsMap.keys()])
  for (let ti = 0; ti < targetElements.length; ti++) {
    const tEl = targetElements[ti]!
    const li = targetToLive.get(ti)
    const z = zKeys[ti]!
    if (li !== undefined) {
      const liveEl = liveElements[li]!
      const elMap = elementsMap.get(liveEl.id)
      if ((tEl.type === 'table' || tEl.type === 'graphic') && (
        canonicalElement(liveEl) !== canonicalElement(tEl)
        || (mode === 'restore' && (canonicalJson(liveEl.extra) !== canonicalJson(tEl.extra) || canonicalJson(liveEl.extraRels) !== canonicalJson(tEl.extraRels)))
      )) {
        const replacement: SlideElement = {
          ...tEl,
          id: liveEl.id,
          z,
          ...(mode === 'merge' ? {
            ...(liveEl.extra !== undefined ? { extra: liveEl.extra } : {}),
            ...(liveEl.extraRels !== undefined ? { extraRels: liveEl.extraRels } : {}),
          } : {}),
        }
        elementsMap.set(liveEl.id, elementToYMap(replacement))
        changed = true
      } else if (elMap instanceof Y.Map) {
        if (syncElementMap(elMap, liveEl, tEl, z, mode)) changed = true
      }
    } else {
      let id = tEl.id
      let suffix = 2
      while (usedIds.has(id)) id = `${tEl.id}_${suffix++}`
      usedIds.add(id)
      elementsMap.set(id, elementToYMap({ ...tEl, id, z }))
      changed = true
    }
  }
  return changed
}

/** Resolves a target layout id back to the live deck's corresponding layout id by name/type. */
function mapLayoutId(liveDeck: Deck, targetDeck: Deck, targetLayoutId: string, fallback: string): string {
  if (liveDeck.layouts[targetLayoutId]) return targetLayoutId
  const targetLayout = targetDeck.layouts[targetLayoutId]
  if (targetLayout) {
    const byName = Object.values(liveDeck.layouts).find((l) => l.name && l.name === targetLayout.name)
    if (byName) return byName.id
    if (targetLayout.type) {
      const byType = Object.values(liveDeck.layouts).find((l) => l.type === targetLayout.type)
      if (byType) return byType.id
    }
  }
  return fallback || Object.keys(liveDeck.layouts)[0] || targetLayoutId
}

function syncSlideMap(
  slideMap: Y.Map<unknown>,
  liveSlide: Slide,
  targetSlide: Slide,
  desiredOrder: string,
  liveDeck: Deck,
  targetDeck: Deck,
  mode: 'merge' | 'restore',
): boolean {
  let changed = false
  if (liveSlide.order !== desiredOrder) {
    slideMap.set('order', desiredOrder)
    changed = true
  }
  const resolvedLayout = mapLayoutId(liveDeck, targetDeck, targetSlide.layoutId, liveSlide.layoutId)
  if (liveSlide.layoutId !== resolvedLayout) {
    slideMap.set('layoutId', resolvedLayout)
    changed = true
  }
  if (syncKey(slideMap, 'hidden', targetSlide.hidden ? true : undefined)) changed = true
  if (syncKey(slideMap, 'showMasterShapes', targetSlide.showMasterShapes === false ? false : undefined)) changed = true
  if (syncKey(slideMap, 'background', targetSlide.background)) changed = true
  if (syncKey(slideMap, 'clrMapOverride', targetSlide.clrMapOverride)) changed = true
  if (syncKey(slideMap, 'transition', targetSlide.transition)) changed = true
  if (mode === 'restore') {
    if (syncKey(slideMap, 'sldId', targetSlide.sldId)) changed = true
    if (syncKey(slideMap, 'timing', targetSlide.timing)) changed = true
    if (syncKey(slideMap, 'extra', targetSlide.extra)) changed = true
    if (syncKey(slideMap, 'extraRels', targetSlide.extraRels)) changed = true
  }

  let elementsMap = slideMap.get('elements')
  if (!(elementsMap instanceof Y.Map)) {
    elementsMap = new Y.Map<Y.Map<unknown>>()
    slideMap.set('elements', elementsMap)
    changed = true
  }
  if (syncElementsMap(elementsMap as Y.Map<Y.Map<unknown>>, liveSlide.elements, targetSlide.elements, mode)) changed = true

  // Speaker notes.
  const targetNotesParas = targetSlide.notes?.paragraphs ?? []
  const liveNotesParas = liveSlide.notes?.paragraphs ?? []
  const notesFragment = slideMap.get('notes')
  if (canonicalParagraphs(liveNotesParas) !== canonicalParagraphs(targetNotesParas)) {
    if (notesFragment instanceof Y.XmlFragment) {
      writeParagraphs(notesFragment, targetNotesParas)
    } else {
      const fresh = new Y.XmlFragment()
      slideMap.set('notes', fresh)
      writeParagraphs(fresh, targetNotesParas)
    }
    changed = true
  }
  const targetNotesBody = targetSlide.notes && (Object.keys(targetSlide.notes.body).length || targetSlide.notes.listStyle.some(Boolean))
    ? { body: targetSlide.notes.body, listStyle: targetSlide.notes.listStyle }
    : undefined
  if (mode === 'restore' && syncKey(slideMap, 'notesBody', targetNotesBody)) changed = true

  return changed
}

/**
 * Applies `target` to `doc` as a minimal Yjs diff in a single transaction, aligning slides by
 * `sldId` and elements by `cNvPr@id` and preserving kept/opaque package parts.
 */
export function applyDeckDiff(
  doc: Y.Doc,
  target: Deck,
  options: DeckDiffApplyOptions = {},
): DeckDiffApplyResult {
  const mode = options.mode ?? 'merge'
  const live = readDeck(doc)
  const roots = deckRoots(doc)
  const notes: string[] = []
  let changed = false

  doc.transact(() => {
    if (live.size.cx !== target.size.cx) { roots.deck.set('width', target.size.cx); changed = true }
    if (live.size.cy !== target.size.cy) { roots.deck.set('height', target.size.cy); changed = true }
    if (syncKey(roots.deck, 'sizeType', target.size.type)) changed = true
    if (syncKey(roots.deck, 'firstSlideNumber', target.firstSlideNumber)) changed = true
    if (syncKey(roots.deck, 'rtl', target.rtl)) changed = true
    if (mode === 'restore') {
      if (syncKey(roots.deck, 'notesSize', target.notesSize)) changed = true
      if (syncKey(roots.deck, 'defaultTextStyle', target.defaultTextStyle)) changed = true
      if (syncKey(roots.deck, 'tableStyles', target.tableStyles)) changed = true
      if (syncKey(roots.deck, 'defaultTableStyleId', target.defaultTableStyleId)) changed = true
      if (syncKey(roots.deck, 'kept', target.kept)) changed = true
      if (syncKey(roots.deck, 'extra', target.extra)) changed = true
      if (syncKey(roots.deck, 'extraRels', target.extraRels)) changed = true
      if (syncKey(roots.deck, 'presentationAttrs', target.presentationAttrs)) changed = true
    }

    const targetToLive = matchSlides(live.slides, target.slides)
    const matchedLiveIndices = new Set(targetToLive.values())

    // Remove deleted slides.
    for (let li = 0; li < live.slides.length; li++) {
      if (matchedLiveIndices.has(li)) continue
      roots.slides.delete(live.slides[li]!.id)
      changed = true
    }

    // Compute fractional order keys preserving untouched matched slides' order keys.
    const matchedOrderUnchanged = (() => {
      let lastLive = -1
      for (let ti = 0; ti < target.slides.length; ti++) {
        const li = targetToLive.get(ti)
        if (li === undefined) continue
        if (li < lastLive) return false
        lastLive = li
      }
      return true
    })()

    const orderKeys: string[] = new Array(target.slides.length)
    if (mode === 'restore' && target.slides.every((slide) => Boolean(slide.order))) {
      for (let ti = 0; ti < target.slides.length; ti++) orderKeys[ti] = target.slides[ti]!.order
    } else if (matchedOrderUnchanged) {
      for (let ti = 0; ti < target.slides.length; ti++) {
        const li = targetToLive.get(ti)
        if (li !== undefined) orderKeys[ti] = live.slides[li]!.order
      }
      let idx = 0
      while (idx < target.slides.length) {
        if (orderKeys[idx] !== undefined) { idx++; continue }
        const prev = idx > 0 ? orderKeys[idx - 1]! : null
        let end = idx
        while (end < target.slides.length && orderKeys[end] === undefined) end++
        const next = end < target.slides.length ? orderKeys[end]! : null
        const generated = orderKeysBetween(prev, next, end - idx)
        for (let k = 0; k < generated.length; k++) orderKeys[idx + k] = generated[k]!
        idx = end
      }
    } else {
      const generated = orderKeysBetween(null, null, target.slides.length)
      for (let ti = 0; ti < target.slides.length; ti++) orderKeys[ti] = generated[ti]!
    }

    const usedSlideIds = new Set<string>([...roots.slides.keys()])
    for (let ti = 0; ti < target.slides.length; ti++) {
      const tSlide = target.slides[ti]!
      const li = targetToLive.get(ti)
      const order = orderKeys[ti]!
      if (li !== undefined) {
        const liveSlide = live.slides[li]!
        const slideMap = roots.slides.get(liveSlide.id)
        if (slideMap instanceof Y.Map) {
          if (syncSlideMap(slideMap, liveSlide, tSlide, order, live, target, mode)) changed = true
        }
      } else {
        let id = tSlide.id
        let suffix = 2
        while (usedSlideIds.has(id)) id = `${tSlide.id}_${suffix++}`
        usedSlideIds.add(id)
        const layoutId = mapLayoutId(live, target, tSlide.layoutId, '')
        roots.slides.set(id, slideToYMap({ ...tSlide, id, order, layoutId }))
        changed = true
      }
    }
  }, options.origin)

  return { changed, notes }
}

function slideContentSignature(slide: Slide): string {
  return canonicalJson({
    hidden: slide.hidden ?? false,
    showMasterShapes: slide.showMasterShapes ?? true,
    background: slide.background ?? null,
    transition: slide.transition ?? null,
    elements: slide.elements.map((el) => normalizeElementForCompare(el)),
    notes: slide.notes?.paragraphs ?? [],
  })
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}

/** Computes a human-readable structured diff summary between two decks (for Suggest review). */
export function diffDecks(base: Deck, proposed: Deck): DeckDiffSummary {
  const matched = matchSlides(base.slides, proposed.slides)
  const matchedBaseIndices = new Set(matched.values())
  let addedSlides = 0
  let deletedSlides = 0
  let modifiedSlides = 0
  let lastBase = -1
  let reordered = false

  for (let bi = 0; bi < base.slides.length; bi++) {
    if (!matchedBaseIndices.has(bi)) deletedSlides++
  }
  for (let pi = 0; pi < proposed.slides.length; pi++) {
    const bi = matched.get(pi)
    if (bi === undefined) {
      addedSlides++
      continue
    }
    if (bi < lastBase) reordered = true
    lastBase = bi
    if (slideContentSignature(base.slides[bi]!) !== slideContentSignature(proposed.slides[pi]!)) {
      modifiedSlides++
    }
  }

  const changed = modifiedSlides > 0 || addedSlides > 0 || deletedSlides > 0 || reordered
  const parts: string[] = []
  if (modifiedSlides) parts.push(`${plural(modifiedSlides, 'slide')} edited`)
  if (addedSlides) parts.push(`${plural(addedSlides, 'slide')} added`)
  if (deletedSlides) parts.push(`${plural(deletedSlides, 'slide')} removed`)
  if (reordered && !parts.length) parts.push('slides reordered')
  const summary = parts.length ? parts.join(', ') : (changed ? 'presentation updated' : 'no changes')
  return { changed, modifiedSlides, addedSlides, deletedSlides, reordered, summary }
}

function hasReorderedMatches(length: number, toBase: ReadonlyMap<number, number>): boolean {
  let lastBase = -1
  for (let i = 0; i < length; i++) {
    const bi = toBase.get(i)
    if (bi === undefined) continue
    if (bi < lastBase) return true
    lastBase = bi
  }
  return false
}

function mergeSlideThreeWay(base: Slide, proposed: Slide, current: Slide): Slide {
  const propToBase = matchElements(base.elements, proposed.elements)
  const currToBase = matchElements(base.elements, current.elements)
  const baseToProp = new Map<number, number>()
  for (const [pi, bi] of propToBase) baseToProp.set(bi, pi)
  const baseToCurr = new Map<number, number>()
  for (const [ci, bi] of currToBase) baseToCurr.set(bi, ci)

  const usedIds = new Set<string>()
  const uniqueId = (preferred: string): string => {
    let id = preferred
    let suffix = 2
    while (usedIds.has(id)) id = `${preferred}_${suffix++}`
    usedIds.add(id)
    return id
  }

  // Group concurrently added user elements by the preceding surviving base index (or -1 if first).
  const userAddedAfter = new Map<number, SlideElement[]>()
  let lastSurvivingBase = -1
  for (let ci = 0; ci < current.elements.length; ci++) {
    const currEl = current.elements[ci]!
    const bi = currToBase.get(ci)
    if (bi === undefined) {
      const bucket = userAddedAfter.get(lastSurvivingBase) ?? []
      bucket.push(currEl)
      userAddedAfter.set(lastSurvivingBase, bucket)
    } else if (baseToProp.has(bi)) {
      lastSurvivingBase = bi
    }
  }

  const propReordered = hasReorderedMatches(proposed.elements.length, propToBase)
  let mergedElements: SlideElement[] = []

  if (propReordered) {
    // Follow proposed element order while keeping concurrently added user elements anchored near their neighbors.
    for (const added of userAddedAfter.get(-1) ?? []) {
      mergedElements.push(added)
      usedIds.add(added.id)
    }
    for (let pi = 0; pi < proposed.elements.length; pi++) {
      const propEl = proposed.elements[pi]!
      const bi = propToBase.get(pi)
      if (bi === undefined) {
        mergedElements.push({ ...propEl, id: uniqueId(propEl.id) })
        continue
      }
      const ci = baseToCurr.get(bi)
      if (ci === undefined) continue
      const currEl = current.elements[ci]!
      const baseEl = base.elements[bi]!
      const chosen = canonicalElement(baseEl) !== canonicalElement(propEl)
        ? { ...propEl, id: currEl.id, z: currEl.z }
        : currEl
      mergedElements.push(chosen)
      usedIds.add(chosen.id)
      for (const added of userAddedAfter.get(bi) ?? []) {
        mergedElements.push(added)
        usedIds.add(added.id)
      }
    }
    const zKeys = orderKeysBetween(null, null, mergedElements.length)
    mergedElements = mergedElements.map((el, index) => ({ ...el, z: zKeys[index]! }))
  } else {
    for (let ci = 0; ci < current.elements.length; ci++) {
      const currEl = current.elements[ci]!
      const bi = currToBase.get(ci)
      if (bi === undefined) {
        mergedElements.push(currEl)
        usedIds.add(currEl.id)
        continue
      }
      const pi = baseToProp.get(bi)
      if (pi === undefined) continue
      const baseEl = base.elements[bi]!
      const propEl = proposed.elements[pi]!
      const chosen = canonicalElement(baseEl) !== canonicalElement(propEl)
        ? { ...propEl, id: currEl.id, z: currEl.z }
        : currEl
      mergedElements.push(chosen)
      usedIds.add(chosen.id)
    }
    let lastZ = mergedElements.at(-1)?.z ?? null
    for (let pi = 0; pi < proposed.elements.length; pi++) {
      if (propToBase.has(pi)) continue
      const propEl = proposed.elements[pi]!
      const id = uniqueId(propEl.id)
      lastZ = orderKeyBetween(lastZ, null)
      mergedElements.push({ ...propEl, id, z: lastZ })
    }
  }

  const notesChanged = canonicalParagraphs(base.notes?.paragraphs) !== canonicalParagraphs(proposed.notes?.paragraphs)
  const bgChanged = canonicalJson(base.background) !== canonicalJson(proposed.background)
  const hiddenChanged = Boolean(base.hidden) !== Boolean(proposed.hidden)
  const showMasterChanged = (base.showMasterShapes ?? true) !== (proposed.showMasterShapes ?? true)
  const clrMapChanged = canonicalJson(base.clrMapOverride) !== canonicalJson(proposed.clrMapOverride)
  const transitionChanged = canonicalJson(base.transition) !== canonicalJson(proposed.transition)

  return {
    ...current,
    hidden: hiddenChanged ? proposed.hidden : current.hidden,
    showMasterShapes: showMasterChanged ? proposed.showMasterShapes : current.showMasterShapes,
    background: bgChanged ? proposed.background : current.background,
    clrMapOverride: clrMapChanged ? proposed.clrMapOverride : current.clrMapOverride,
    transition: transitionChanged ? proposed.transition : current.transition,
    notes: notesChanged ? proposed.notes : current.notes,
    elements: mergedElements,
  }
}

/**
 * 3-way slide- and shape-level merge for accepting a presentation suggestion: applies only what
 * changed between `base` and `proposed` onto `current`, preserving concurrent user edits to
 * unrelated slides and shapes as well as proposed slide/element reordering.
 */
export function mergeDecksThreeWay(base: Deck, proposed: Deck, current: Deck): Deck {
  const propToBase = matchSlides(base.slides, proposed.slides)
  const currToBase = matchSlides(base.slides, current.slides)
  const baseToProp = new Map<number, number>()
  for (const [pi, bi] of propToBase) baseToProp.set(bi, pi)
  const baseToCurr = new Map<number, number>()
  for (const [ci, bi] of currToBase) baseToCurr.set(bi, ci)

  const usedIds = new Set<string>()
  const uniqueId = (preferred: string): string => {
    let id = preferred
    let suffix = 2
    while (usedIds.has(id)) id = `${preferred}_${suffix++}`
    usedIds.add(id)
    return id
  }

  const userAddedAfter = new Map<number, Slide[]>()
  let lastSurvivingBase = -1
  for (let ci = 0; ci < current.slides.length; ci++) {
    const currSlide = current.slides[ci]!
    const bi = currToBase.get(ci)
    if (bi === undefined) {
      const bucket = userAddedAfter.get(lastSurvivingBase) ?? []
      bucket.push(currSlide)
      userAddedAfter.set(lastSurvivingBase, bucket)
    } else if (baseToProp.has(bi)) {
      lastSurvivingBase = bi
    }
  }

  const propReordered = hasReorderedMatches(proposed.slides.length, propToBase)
  let mergedSlides: Slide[] = []

  if (propReordered) {
    for (const added of userAddedAfter.get(-1) ?? []) {
      mergedSlides.push(added)
      usedIds.add(added.id)
    }
    for (let pi = 0; pi < proposed.slides.length; pi++) {
      const propSlide = proposed.slides[pi]!
      const bi = propToBase.get(pi)
      if (bi === undefined) {
        const id = uniqueId(propSlide.id)
        const layoutId = mapLayoutId(current, proposed, propSlide.layoutId, '')
        mergedSlides.push({ ...propSlide, id, layoutId })
        continue
      }
      const ci = baseToCurr.get(bi)
      if (ci === undefined) continue
      const currSlide = current.slides[ci]!
      const baseSlide = base.slides[bi]!
      if (slideContentSignature(baseSlide) !== slideContentSignature(propSlide)) {
        mergedSlides.push(mergeSlideThreeWay(baseSlide, propSlide, currSlide))
      } else {
        mergedSlides.push(currSlide)
      }
      usedIds.add(currSlide.id)
      for (const added of userAddedAfter.get(bi) ?? []) {
        mergedSlides.push(added)
        usedIds.add(added.id)
      }
    }
    const orderKeys = orderKeysBetween(null, null, mergedSlides.length)
    mergedSlides = mergedSlides.map((slide, index) => ({ ...slide, order: orderKeys[index]! }))
  } else {
    for (let ci = 0; ci < current.slides.length; ci++) {
      const currSlide = current.slides[ci]!
      const bi = currToBase.get(ci)
      if (bi === undefined) {
        mergedSlides.push(currSlide)
        usedIds.add(currSlide.id)
        continue
      }
      const pi = baseToProp.get(bi)
      if (pi === undefined) continue
      const baseSlide = base.slides[bi]!
      const propSlide = proposed.slides[pi]!
      if (slideContentSignature(baseSlide) !== slideContentSignature(propSlide)) {
        mergedSlides.push(mergeSlideThreeWay(baseSlide, propSlide, currSlide))
      } else {
        mergedSlides.push(currSlide)
      }
      usedIds.add(currSlide.id)
    }

    let lastOrder = mergedSlides.at(-1)?.order ?? null
    for (let pi = 0; pi < proposed.slides.length; pi++) {
      if (propToBase.has(pi)) continue
      const propSlide = proposed.slides[pi]!
      const id = uniqueId(propSlide.id)
      lastOrder = orderKeyBetween(lastOrder, null)
      const layoutId = mapLayoutId(current, proposed, propSlide.layoutId, '')
      mergedSlides.push({ ...propSlide, id, order: lastOrder, layoutId })
    }
  }

  const sizeChanged = canonicalJson(base.size) !== canonicalJson(proposed.size)
  const firstNumChanged = base.firstSlideNumber !== proposed.firstSlideNumber
  const rtlChanged = base.rtl !== proposed.rtl

  return {
    ...current,
    size: sizeChanged ? proposed.size : current.size,
    firstSlideNumber: firstNumChanged ? proposed.firstSlideNumber : current.firstSlideNumber,
    rtl: rtlChanged ? proposed.rtl : current.rtl,
    slides: mergedSlides,
  }
}
