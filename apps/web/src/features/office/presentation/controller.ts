/**
 * The presentation editor's state and commands, outside React: the deck store, the undo history,
 * the workspace state (current slide, selection, text editing, tool, view), and every command the
 * menus, toolbar, shortcuts, stage, and filmstrip run. Components read state with
 * `useWorkspace(selector)` and call commands on the controller.
 */
import type { Editor } from '@tiptap/react'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { createStore, type StoreApi } from 'zustand/vanilla'
import {
  cellKey, initializeDeck, SLIDE_TEXT_MARKS,
  type AssetRef, type Background, type ChartModel, type Color, type Deck, type Fill, type ParaProps, type ParagraphAlign, type PictureElement, type RunProps, type ShapeElement,
  type Slide, type SlideElement, type SlideTextMarkName, type TableElement, type TextBody, type Transition,
} from '@pulpo/office/presentation'
import { rgbaCss, resolveColor, themeFont, partChain } from '@pulpo/office/presentation/render'
import { ui } from '@/i18n/ui'
import type { AssetStore } from './assets'
import { PICTURE_TYPES } from './assets'
import { sameAutofit } from './model/autofit'
import { clipText, copyElements, copySlides, ELEMENTS_MIME, parseClip, placePasted, SLIDES_MIME, type Clip } from './model/clipboard'
import { DeckStore } from './model/deck-store'
import { alignOffsets, bounds, distributeOffsets, EMU_PER_INCH, EMU_PER_PX, type AlignMode, type Box } from './model/geometry'
import {
  addSlide, applyLayout, deleteElements, deleteSlides, deleteTableColumns, deleteTableRows, distributeTableColumns, duplicateElements, duplicateSlides,
  effectiveXfrm, elementBox, flipElements, groupElements, insertElements, insertSlides, insertTableColumn, insertTableRow, moveSlides, newTable,
  reorderElements, rotateElements, setBodyProps, setBoxes, setChartModel, setElementKeys, setFill, setLine, setSlidesBackground, setSlidesHidden,
  setSlidesTransition, setTableCellKeys, setTableFlags, textFragment, transact, translateElements, ungroupElements, type ZOrderMove,
} from './model/ops'
import { clearFragmentFormatting, elementFragments, firstParagraph, formatFragments, fullMark, setFragmentParagraphs, type MarkPatch } from './model/text-format'
import { applyTheme, type ThemeChoice } from './model/themes'
import { createUndoManager } from './model/undo'
import { selectionRunProps, shiftLevel } from './text/editor'
import { fitText } from './text/measure'
import { shapeTextContext, type TextStyleContext } from './text/style-context'

export interface TextTarget {
  slideId: string
  elementId: string
  cell?: { rowId: string; colId: string }
}

export type Tool =
  | { kind: 'select' }
  | { kind: 'textbox' }
  | { kind: 'shape'; name: string }
  | { kind: 'line'; name: 'line' | 'arrow' | 'doubleArrow' | 'elbow' | 'curved' }

export type PanelKind = 'format' | 'theme' | 'transition' | 'background'

export type DialogState =
  | { kind: 'chart'; elementId: string }
  | { kind: 'alt'; elementId: string }
  | { kind: 'link' }
  | { kind: 'table' }
  | { kind: 'shortcuts' }

export interface PresentState {
  /** Index into the shown (not hidden) slides. */
  index: number
  presenterView: boolean
}

/** The text formatting shown by the toolbar: at the caret, or of the selected shapes' first run. */
export interface TextFormat {
  font: string
  /** Points. */
  size: number | null
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  baseline: number
  color: string | null
  highlight: string | null
  align: ParagraphAlign
  /** Percent of single spacing. */
  lineSpacing: number | null
  list: 'none' | 'bullet' | 'number'
  level: number
  anchor: 't' | 'ctr' | 'b'
  link: string | null
}

export interface WorkspaceState {
  slideId: string | null
  /** Slides selected in the filmstrip or grid (the current one included). */
  slideSelection: string[]
  /** Elements selected on the current slide. */
  selection: string[]
  editing: TextTarget | null
  tool: Tool
  zoom: number | 'fit'
  /** What "fit" works out to, measured by the stage. */
  fitScale: number
  view: 'editor' | 'grid'
  notesVisible: boolean
  filmstripVisible: boolean
  panel: PanelKind | null
  presenting: PresentState | null
  textFormat: TextFormat | null
  spellcheck: boolean
  dialog: DialogState | null
  /** Where the keyboard was last: arrows and Delete act on slides in the filmstrip. */
  focus: 'stage' | 'slides' | 'notes'
  /** Themes taken from other presentations in this session (File › Import theme). */
  importedThemes: ThemeChoice[]
}

export interface ControllerOptions {
  doc: Y.Doc
  docId: string
  assets: AssetStore
  awareness?: Awareness | null
  /** Names this session for collaborators. */
  user?: { name: string; color: string }
  onNotice?: (message: string) => void
}

const NUDGE = EMU_PER_INCH / 12
const FINE_NUDGE = EMU_PER_PX
const PASTE_STEP = EMU_PER_INCH / 4

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function hexOf(color: Color | undefined, deck: Deck, slide: Slide | undefined): string | null {
  if (!color) return null
  const chain = partChain(deck, slide ? { slide } : {})
  const rgba = resolveColor(color, chain.colors)
  if (!rgba) return null
  const css = rgbaCss([rgba[0], rgba[1], rgba[2], 1])
  return css.startsWith('#') ? css.toUpperCase() : null
}

const srgb = (hex: string): Color => ({ kind: 'srgb', hex: hex.replace('#', '').toUpperCase() })

export class PresentationController {
  readonly doc: Y.Doc
  readonly docId: string
  readonly store: DeckStore
  readonly state: StoreApi<WorkspaceState>
  readonly undoManager: Y.UndoManager
  readonly assets: AssetStore
  readonly awareness: Awareness | null
  editable = true
  destroyed = false
  /** The text editor being typed in (a shape or a cell), set by the stage. */
  textEditor: Editor | null = null
  textContext: TextStyleContext | null = null
  private clipboard: Clip | null = null
  private readonly notice: (message: string) => void
  private readonly disposers: (() => void)[] = []
  private fitFrame = 0

  constructor(options: ControllerOptions) {
    this.doc = options.doc
    this.docId = options.docId
    this.assets = options.assets
    this.awareness = options.awareness ?? null
    this.notice = options.onNotice ?? (() => undefined)
    this.store = new DeckStore(this.doc)
    const first = this.store.getSnapshot().slides[0]?.id ?? null
    this.state = createStore<WorkspaceState>(() => ({
      slideId: first,
      slideSelection: first ? [first] : [],
      selection: [],
      editing: null,
      tool: { kind: 'select' },
      zoom: 'fit',
      fitScale: 1,
      view: 'editor',
      notesVisible: true,
      filmstripVisible: true,
      panel: null,
      presenting: null,
      textFormat: null,
      spellcheck: true,
      dialog: null,
      focus: 'stage',
      importedThemes: [],
    }))
    this.undoManager = createUndoManager(this.doc, () => {
      const { slideId, selection } = this.state.getState()
      return { slideId, selection }
    }, (place) => {
      const deck = this.deck
      if (place.slideId && deck.slides.some((slide) => slide.id === place.slideId)) this.goToSlide(place.slideId, { keepSelection: true })
      const slide = this.slide
      this.state.setState({ selection: slide ? place.selection.filter((id) => slide.elements.some((element) => element.id === id)) : [] })
    })
    this.disposers.push(this.store.subscribe(() => this.onDeckChange()))
    if (this.awareness && options.user) this.awareness.setLocalStateField('user', options.user)
    this.disposers.push(this.state.subscribe((next, previous) => {
      if (next.slideId !== previous.slideId || next.selection !== previous.selection || next.editing !== previous.editing) this.publishPresence()
      if (next.selection !== previous.selection || next.slideId !== previous.slideId) this.refreshTextFormat()
    }))
    this.publishPresence()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (this.fitFrame) cancelAnimationFrame(this.fitFrame)
    for (const dispose of this.disposers) dispose()
    this.undoManager.destroy()
    this.store.destroy()
    this.awareness?.setLocalStateField('slides', null)
  }

  get deck(): Deck {
    return this.store.getSnapshot()
  }

  get slide(): Slide | undefined {
    const { slideId } = this.state.getState()
    return this.deck.slides.find((slide) => slide.id === slideId)
  }

  get selectedElements(): SlideElement[] {
    const slide = this.slide
    const { selection } = this.state.getState()
    return slide ? slide.elements.filter((element) => selection.includes(element.id)) : []
  }

  /** Writes the deck's initial content into an empty document (one made by an older server). */
  initializeIfEmpty(): void {
    if (initializeDeck(this.doc, 'pulpo-initialize')) this.undoManager.clear()
  }

  private onDeckChange(): void {
    const deck = this.deck
    const state = this.state.getState()
    const ids = new Set(deck.slides.map((slide) => slide.id))
    const patch: Partial<WorkspaceState> = {}
    let slideId = state.slideId
    if (!slideId || !ids.has(slideId)) {
      // The current slide went away (deleted here or by a peer): show its neighbour.
      slideId = deck.slides[Math.min(this.lastIndex, deck.slides.length - 1)]?.id ?? null
      patch.slideId = slideId
      patch.selection = []
      patch.editing = null
    }
    const slideSelection = state.slideSelection.filter((id) => ids.has(id))
    if (slideId && !slideSelection.includes(slideId)) slideSelection.push(slideId)
    if (slideSelection.length !== state.slideSelection.length || patch.slideId !== undefined) patch.slideSelection = slideSelection
    const slide = deck.slides.find((item) => item.id === slideId)
    if (slide && !patch.selection) {
      const selection = state.selection.filter((id) => slide.elements.some((element) => element.id === id))
      if (selection.length !== state.selection.length) patch.selection = selection
    }
    if (state.editing && slide && !slide.elements.some((element) => element.id === state.editing!.elementId)) patch.editing = null
    if (Object.keys(patch).length) this.state.setState(patch)
    if (slide) this.lastIndex = deck.slides.indexOf(slide)
    this.refreshTextFormat()
  }

  private lastIndex = 0
  private rangeAnchor: string | null = null

  /* ------------------------------------------------------------------ presence */

  private publishPresence(): void {
    if (!this.awareness) return
    const { slideId, selection, editing } = this.state.getState()
    this.awareness.setLocalStateField('slides', { slide: slideId, selection, editing: editing?.elementId ?? null })
  }

  /* ------------------------------------------------------------------ navigation and selection */

  goToSlide(id: string, options: { keepSelection?: boolean; extend?: 'toggle' | 'range' } = {}): void {
    const deck = this.deck
    if (!deck.slides.some((slide) => slide.id === id)) return
    const state = this.state.getState()
    if (state.editing) this.endEditing()
    if (options.extend !== 'range') this.rangeAnchor = null
    let slideSelection = [id]
    if (options.extend === 'toggle') {
      slideSelection = state.slideSelection.includes(id) ? state.slideSelection.filter((item) => item !== id) : [...state.slideSelection, id]
      if (!slideSelection.length) slideSelection = [id]
    } else if (options.extend === 'range' && state.slideId) {
      if (!this.rangeAnchor || !state.slideSelection.includes(this.rangeAnchor)) this.rangeAnchor = state.slideId
      const from = deck.slides.findIndex((slide) => slide.id === this.rangeAnchor)
      const to = deck.slides.findIndex((slide) => slide.id === id)
      slideSelection = deck.slides.slice(Math.min(from, to), Math.max(from, to) + 1).map((slide) => slide.id)
    }
    const nextSlide = options.extend === 'toggle' && !slideSelection.includes(id) ? slideSelection.at(-1)! : id
    this.state.setState({
      slideId: nextSlide,
      slideSelection,
      selection: options.keepSelection && nextSlide === state.slideId ? state.selection : [],
      editing: null,
    })
  }

  goToIndex(index: number): void {
    const slide = this.deck.slides[clamp(index, 0, this.deck.slides.length - 1)]
    if (slide) this.goToSlide(slide.id)
  }

  stepSlide(delta: number, extend = false): void {
    const deck = this.deck
    const index = deck.slides.findIndex((slide) => slide.id === this.state.getState().slideId)
    const next = deck.slides[clamp(index + delta, 0, deck.slides.length - 1)]
    if (next) this.goToSlide(next.id, extend ? { extend: 'range' } : {})
  }

  select(ids: readonly string[], mode: 'replace' | 'toggle' | 'add' = 'replace'): void {
    const state = this.state.getState()
    if (state.editing) this.endEditing()
    let selection: string[]
    if (mode === 'replace') selection = [...ids]
    else if (mode === 'add') selection = [...new Set([...state.selection, ...ids])]
    else selection = state.selection.filter((id) => !ids.includes(id)).concat(ids.filter((id) => !state.selection.includes(id)))
    this.state.setState({ selection, focus: 'stage' })
  }

  selectAll(): void {
    const slide = this.slide
    if (slide) this.select(slide.elements.filter((element) => !element.hidden).map((element) => element.id))
  }

  clearSelection(): void {
    this.state.setState({ selection: [], editing: null })
  }

  /** Tab and Shift+Tab: the next or previous element in stacking order. */
  cycleSelection(delta: 1 | -1): void {
    const slide = this.slide
    if (!slide?.elements.length) return
    const { selection } = this.state.getState()
    const current = selection.length ? slide.elements.findIndex((element) => element.id === selection.at(-1)) : delta > 0 ? -1 : 0
    const next = slide.elements[(current + delta + slide.elements.length) % slide.elements.length]
    if (next) this.select([next.id])
  }

  setTool(tool: Tool): void {
    if (this.state.getState().editing) this.endEditing()
    this.state.setState({ tool })
  }

  /* ------------------------------------------------------------------ history */

  undo(): void {
    if (!this.editable) return
    this.undoManager.undo()
  }

  redo(): void {
    if (!this.editable) return
    this.undoManager.redo()
  }

  /** Ends the current undo step (so the next change is undone separately). */
  checkpoint(): void {
    this.undoManager.stopCapturing()
  }

  /* ------------------------------------------------------------------ slides */

  newSlide(layoutId?: string): void {
    if (!this.editable) return
    const id = addSlide(this.doc, this.deck, { layoutId, afterId: this.state.getState().slideId })
    if (id) this.goToSlide(id)
  }

  private get targetSlides(): string[] {
    const { slideSelection, slideId } = this.state.getState()
    const ids = slideSelection.length ? slideSelection : slideId ? [slideId] : []
    return this.deck.slides.filter((slide) => ids.includes(slide.id)).map((slide) => slide.id)
  }

  duplicateSlides(): void {
    if (!this.editable) return
    const ids = duplicateSlides(this.doc, this.deck, this.targetSlides)
    if (ids.length) this.state.setState({ slideId: ids[0]!, slideSelection: ids, selection: [], editing: null })
  }

  deleteSlides(): void {
    if (!this.editable) return
    const ids = this.targetSlides
    if (!ids.length) return
    const deck = this.deck
    const first = deck.slides.findIndex((slide) => ids.includes(slide.id))
    const remaining = deck.slides.filter((slide) => !ids.includes(slide.id))
    const next = remaining[Math.min(first, remaining.length - 1)]
    this.state.setState({ editing: null, selection: [] })
    deleteSlides(this.doc, ids)
    if (next) this.state.setState({ slideId: next.id, slideSelection: [next.id] })
  }

  toggleSkipSlides(): void {
    if (!this.editable) return
    const ids = this.targetSlides
    const allHidden = ids.every((id) => this.deck.slides.find((slide) => slide.id === id)?.hidden)
    setSlidesHidden(this.doc, ids, !allHidden)
  }

  /** Moves the selected slides up or down by one, or to the start or end. */
  moveSlidesBy(where: -1 | 1 | 'start' | 'end'): void {
    if (!this.editable) return
    const deck = this.deck
    const ids = this.targetSlides
    if (!ids.length) return
    const others = deck.slides.filter((slide) => !ids.includes(slide.id))
    const firstIndex = deck.slides.findIndex((slide) => ids.includes(slide.id))
    let index: number
    if (where === 'start') index = 0
    else if (where === 'end') index = others.length
    else if (where === -1) index = Math.max(0, firstIndex - 1)
    else index = Math.min(others.length, firstIndex + 1)
    moveSlides(this.doc, deck, ids, index)
  }

  moveSlidesTo(ids: readonly string[], index: number): void {
    if (!this.editable) return
    moveSlides(this.doc, this.deck, ids, index)
  }

  applyLayout(layoutId: string): void {
    if (!this.editable) return
    this.endEditing()
    applyLayout(this.doc, this.deck, this.targetSlides, layoutId)
  }

  setBackground(background: Background | undefined, all = false): void {
    if (!this.editable) return
    setSlidesBackground(this.doc, all ? this.deck.slides.map((slide) => slide.id) : this.targetSlides, background)
  }

  setTransition(transition: Transition | undefined, all = false): void {
    if (!this.editable) return
    setSlidesTransition(this.doc, all ? this.deck.slides.map((slide) => slide.id) : this.targetSlides, transition)
  }

  applyTheme(choice: ThemeChoice): void {
    if (!this.editable) return
    applyTheme(this.doc, this.deck, choice)
  }

  /** Changes the slide size; elements keep their positions (as "Don't scale" in PowerPoint). */
  setSlideSize(cx: number, cy: number, type?: string): void {
    if (!this.editable) return
    transact(this.doc, () => {
      const deck = this.store.roots.deck
      deck.set('width', Math.round(cx))
      deck.set('height', Math.round(cy))
      if (type) deck.set('sizeType', type)
      else if (deck.has('sizeType')) deck.delete('sizeType')
    })
  }

  /* ------------------------------------------------------------------ elements */

  private get editableSlide(): Slide | undefined {
    return this.editable ? this.slide : undefined
  }

  deleteSelection(): void {
    const slide = this.editableSlide
    const { selection } = this.state.getState()
    if (!slide || !selection.length) return
    this.state.setState({ editing: null })
    deleteElements(this.doc, slide.id, selection)
    this.state.setState({ selection: [] })
  }

  duplicateSelection(): void {
    const slide = this.editableSlide
    const { selection } = this.state.getState()
    if (!slide || !selection.length) return
    const ids = duplicateElements(this.doc, this.deck, slide.id, selection, PASTE_STEP)
    this.select(ids)
  }

  nudge(dx: number, dy: number, fine: boolean): void {
    const slide = this.editableSlide
    const { selection } = this.state.getState()
    if (!slide || !selection.length) return
    const step = fine ? FINE_NUDGE : NUDGE
    translateElements(this.doc, this.deck, slide, new Map(selection.map((id) => [id, { x: dx * step, y: dy * step }])))
  }

  arrange(move: ZOrderMove): void {
    const slide = this.editableSlide
    if (slide) reorderElements(this.doc, slide, this.state.getState().selection, move)
  }

  private selectedBoxes(): { id: string; box: Box }[] {
    const slide = this.slide
    if (!slide) return []
    return this.selectedElements.map((element) => ({ id: element.id, box: elementBox(this.deck, slide, element) })).filter((item): item is { id: string; box: Box } => item.box !== null)
  }

  /** Aligns the selection to itself (two or more) or to the slide (one). */
  align(mode: AlignMode, toSlide = false): void {
    const slide = this.editableSlide
    const items = this.selectedBoxes()
    if (!slide || !items.length) return
    const reference = toSlide || items.length === 1 ? { x: 0, y: 0, w: this.deck.size.cx, h: this.deck.size.cy, rot: 0 } : bounds(items.map((item) => item.box))!
    const offsets = alignOffsets(items.map((item) => item.box), mode, reference)
    translateElements(this.doc, this.deck, slide, new Map(items.map((item, index) => [item.id, offsets[index]!])))
  }

  distribute(axis: 'x' | 'y'): void {
    const slide = this.editableSlide
    const items = this.selectedBoxes()
    if (!slide || !items.length) return
    const reference = items.length < 3 ? { x: 0, y: 0, w: this.deck.size.cx, h: this.deck.size.cy, rot: 0 } : undefined
    const offsets = distributeOffsets(items.map((item) => item.box), axis, reference)
    translateElements(this.doc, this.deck, slide, new Map(items.map((item, index) => [item.id, offsets[index]!])))
  }

  flip(axis: 'h' | 'v'): void {
    const slide = this.editableSlide
    if (slide) flipElements(this.doc, this.deck, slide, this.state.getState().selection, axis)
  }

  rotate(degrees: number): void {
    const slide = this.editableSlide
    if (slide) rotateElements(this.doc, this.deck, slide, this.state.getState().selection, degrees)
  }

  group(): void {
    const slide = this.editableSlide
    if (!slide) return
    const id = groupElements(this.doc, this.deck, slide, this.state.getState().selection)
    if (id) this.select([id])
  }

  ungroup(): void {
    const slide = this.editableSlide
    if (!slide) return
    const ids = ungroupElements(this.doc, slide, this.state.getState().selection)
    if (ids.length) this.select(ids)
  }

  setBoxes(changes: Parameters<typeof setBoxes>[3], options?: Parameters<typeof setBoxes>[4]): void {
    const slide = this.editableSlide
    if (!slide) return
    setBoxes(this.doc, this.deck, slide.id, changes, options)
    this.scheduleFit(changes.map((change) => change.id))
  }

  setFill(fill: Fill | undefined): void {
    const slide = this.editableSlide
    if (slide) setFill(this.doc, slide.id, this.state.getState().selection, fill)
  }

  setFillColor(hex: string | null): void {
    this.setFill(hex ? { kind: 'solid', color: srgb(hex) } : { kind: 'none' })
  }

  setLineColor(hex: string | null): void {
    const slide = this.editableSlide
    if (!slide) return
    setLine(this.doc, slide.id, this.state.getState().selection, { fill: hex ? { kind: 'solid', color: srgb(hex) } : { kind: 'none' } })
  }

  setLineWidth(points: number): void {
    const slide = this.editableSlide
    if (slide) setLine(this.doc, slide.id, this.state.getState().selection, (line) => ({ ...line, width: Math.round(points * 12_700), ...(line?.fill?.kind === 'none' ? { fill: undefined } : {}) }))
  }

  setLineDash(dash: string): void {
    const slide = this.editableSlide
    if (slide) setLine(this.doc, slide.id, this.state.getState().selection, { dash })
  }

  setLineEnds(head: string | null, tail: string | null): void {
    const slide = this.editableSlide
    if (!slide) return
    setLine(this.doc, slide.id, this.state.getState().selection, (line) => ({ ...line, head: head ? { type: head } : undefined, tail: tail ? { type: tail } : undefined }))
  }

  setElementKeys(ids: readonly string[], values: Record<string, unknown>): void {
    const slide = this.editableSlide
    if (slide) setElementKeys(this.doc, slide.id, ids, values)
  }

  setAltText(elementId: string, descr: string): void {
    this.setElementKeys([elementId], { descr: descr.trim() || undefined })
  }

  /** Vertical alignment of the text in the selected shapes. */
  setAnchor(anchor: 't' | 'ctr' | 'b'): void {
    const slide = this.editableSlide
    if (!slide) return
    const ids = this.textTargets()
    setBodyProps(this.doc, slide.id, ids, { anchor })
    this.refreshTextFormat()
  }

  setAutofit(kind: 'none' | 'normal' | 'shape'): void {
    const slide = this.editableSlide
    if (!slide) return
    const ids = this.textTargets()
    setBodyProps(this.doc, slide.id, ids, { autofit: { kind } })
    this.scheduleFit(ids)
  }

  setBodyProps(patch: Partial<TextBody['body']>): void {
    const slide = this.editableSlide
    if (slide) setBodyProps(this.doc, slide.id, this.textTargets(), patch)
    this.scheduleFit(this.textTargets())
  }

  private textTargets(): string[] {
    const { editing, selection } = this.state.getState()
    return editing ? [editing.elementId] : selection
  }

  /* ------------------------------------------------------------------ inserting */

  private centredBox(w: number, h: number): Box {
    const { cx, cy } = this.deck.size
    return { x: Math.round((cx - w) / 2), y: Math.round((cy - h) / 2), w: Math.round(w), h: Math.round(h), rot: 0 }
  }

  private insert(elements: SlideElement[], options: { edit?: boolean } = {}): string[] {
    const slide = this.editableSlide
    if (!slide) return []
    this.endEditing()
    const ids = insertElements(this.doc, slide.id, elements)
    this.state.setState({ selection: ids, tool: { kind: 'select' } })
    if (options.edit && ids[0]) this.beginEditing({ slideId: slide.id, elementId: ids[0] })
    return ids
  }

  insertTextBox(box?: Box, text = ''): string | undefined {
    const at = box ?? this.centredBox(3 * EMU_PER_INCH, 0.5 * EMU_PER_INCH)
    const element: ShapeElement = {
      type: 'shape',
      id: '',
      z: '',
      name: 'TextBox',
      textBox: true,
      xfrm: { x: at.x, y: at.y, w: at.w, h: at.h },
      geometry: { kind: 'preset', name: 'rect' },
      fill: { kind: 'none' },
      text: {
        body: { wrap: 'square', insets: { l: 91_440, t: 45_720, r: 91_440, b: 45_720 }, anchor: 't', autofit: { kind: 'shape' } },
        listStyle: [],
        paragraphs: (text ? text.split('\n') : ['']).map((line) => ({ props: {}, runs: line ? [{ kind: 'text' as const, text: line, props: {} }] : [] })),
      },
    }
    const [id] = this.insert([element], { edit: !text })
    if (id) this.scheduleFit([id])
    return id
  }

  insertShape(name: string, box?: Box): string | undefined {
    const at = box ?? this.centredBox(2 * EMU_PER_INCH, 2 * EMU_PER_INCH)
    const element: ShapeElement = {
      type: 'shape',
      id: '',
      z: '',
      name: `${name} shape`,
      xfrm: { x: at.x, y: at.y, w: at.w, h: at.h, ...(at.rot ? { rot: at.rot } : {}) },
      geometry: { kind: 'preset', name },
      // The look PowerPoint gives a new shape: the theme's first accent, a darker outline, light text.
      style: {
        line: { idx: 2, color: { kind: 'scheme', name: 'accent1', mods: [{ kind: 'shade', val: 50_000 }] } },
        fill: { idx: 1, color: { kind: 'scheme', name: 'accent1' } },
        effect: { idx: 0, color: { kind: 'scheme', name: 'accent1' } },
        font: { idx: 'minor', color: { kind: 'scheme', name: 'lt1' } },
      },
      text: { body: { anchor: 'ctr', rtlCol: false }, listStyle: [], paragraphs: [{ props: { align: 'ctr' }, runs: [] }] },
    }
    return this.insert([element])[0]
  }

  insertLine(name: Extract<Tool, { kind: 'line' }>['name'], start: { x: number; y: number }, end: { x: number; y: number }, connections: { start?: { id: string; idx: number }; end?: { id: string; idx: number } } = {}): string | undefined {
    const preset = name === 'elbow' ? 'bentConnector3' : name === 'curved' ? 'curvedConnector3' : name === 'line' ? 'line' : 'straightConnector1'
    const element: ShapeElement = {
      type: 'shape',
      id: '',
      z: '',
      name: name === 'line' ? 'Straight Connector' : 'Straight Arrow Connector',
      connector: { ...(connections.start ? { start: connections.start } : {}), ...(connections.end ? { end: connections.end } : {}) },
      xfrm: {
        x: Math.round(Math.min(start.x, end.x)), y: Math.round(Math.min(start.y, end.y)),
        w: Math.round(Math.abs(end.x - start.x)), h: Math.round(Math.abs(end.y - start.y)),
        ...(end.x < start.x ? { flipH: true } : {}), ...(end.y < start.y ? { flipV: true } : {}),
      },
      geometry: { kind: 'preset', name: preset },
      style: {
        line: { idx: 1, color: { kind: 'scheme', name: 'accent1' } },
        fill: { idx: 0, color: { kind: 'scheme', name: 'accent1' } },
        effect: { idx: 0, color: { kind: 'scheme', name: 'accent1' } },
        font: { idx: 'minor', color: { kind: 'scheme', name: 'tx1' } },
      },
      line: {
        width: 19_050,
        ...(name === 'arrow' || name === 'elbow' || name === 'curved' ? { tail: { type: 'triangle' } } : {}),
        ...(name === 'doubleArrow' ? { head: { type: 'triangle' }, tail: { type: 'triangle' } } : {}),
      },
    }
    return this.insert([element])[0]
  }

  insertTable(rows: number, cols: number): string | undefined {
    const width = Math.min(this.deck.size.cx * 0.8, cols * 1.6 * EMU_PER_INCH)
    const rowHeight = 370_840
    const box = this.centredBox(width, rows * rowHeight)
    const table = newTable(rows, cols, { x: box.x, y: box.y, w: box.w, rowHeight })
    return this.insert([table])[0]
  }

  insertChart(kind: 'column' | 'bar' | 'line' | 'pie' | 'area' | 'scatter' | 'doughnut'): string | undefined {
    const box = this.centredBox(6 * EMU_PER_INCH, 4 * EMU_PER_INCH)
    const chart = defaultChart(kind)
    const id = this.insert([{ type: 'chart', id: '', z: '', name: 'Chart', xfrm: { x: box.x, y: box.y, w: box.w, h: box.h }, chart }])[0]
    return id
  }

  setChart(elementId: string, chart: ChartModel): void {
    const slide = this.editableSlide
    if (slide) setChartModel(this.doc, slide.id, elementId, chart)
  }

  /** Uploads pictures and places them (centred, or at `point`), each fitting the slide. */
  async insertPictures(files: readonly Blob[], point?: { x: number; y: number }): Promise<void> {
    const slide = this.editableSlide
    if (!slide) return
    const pictures = files.filter((file) => (PICTURE_TYPES as readonly string[]).includes(file.type))
    if (!pictures.length) {
      if (files.length) this.notice(ui("Pulpo can insert PNG, JPEG, GIF, WebP, BMP, and SVG pictures."))
      return
    }
    const elements: PictureElement[] = []
    for (const file of pictures) {
      let asset: AssetRef
      try {
        asset = await this.assets.upload(file)
      } catch {
        this.notice(ui("The picture couldn't be uploaded. Check your connection and try again."))
        continue
      }
      const { cx, cy } = this.deck.size
      const naturalW = (asset.width ?? 640) * EMU_PER_PX
      const naturalH = (asset.height ?? 480) * EMU_PER_PX
      const scale = Math.min(1, (cx * 0.6) / naturalW, (cy * 0.6) / naturalH)
      const w = Math.round(naturalW * scale)
      const h = Math.round(naturalH * scale)
      const offset = elements.length * PASTE_STEP
      const x = point ? Math.round(point.x - w / 2) : Math.round((cx - w) / 2)
      const y = point ? Math.round(point.y - h / 2) : Math.round((cy - h) / 2)
      const name = file instanceof File ? file.name : 'Picture'
      elements.push({
        type: 'picture',
        id: '',
        z: '',
        name: `Picture ${elements.length + 1}`,
        descr: name.replace(/\.[^.]+$/, ''),
        xfrm: { x: x + offset, y: y + offset, w, h },
        fill: { kind: 'image', image: asset, stretch: { l: 0, t: 0, r: 0, b: 0 } },
      })
    }
    if (elements.length && this.slide?.id === slide.id) this.insert(elements)
  }

  /** Replaces a picture's image, keeping its box. */
  async replacePicture(elementId: string, file: Blob): Promise<void> {
    const slide = this.editableSlide
    if (!slide) return
    try {
      const asset = await this.assets.upload(file)
      setElementKeys(this.doc, slide.id, [elementId], (element) => element.type === 'picture' ? { fill: { ...element.fill, image: asset, svg: undefined, crop: undefined } } : undefined)
    } catch {
      this.notice(ui("The picture couldn't be uploaded. Check your connection and try again."))
    }
  }

  /* ------------------------------------------------------------------ tables */

  get editingTable(): { table: TableElement; rowIndex: number; colIndex: number } | null {
    const { editing, selection } = this.state.getState()
    const slide = this.slide
    const id = editing?.elementId ?? (selection.length === 1 ? selection[0] : undefined)
    const table = slide?.elements.find((element): element is TableElement => element.id === id && element.type === 'table')
    if (!table) return null
    const rowIndex = editing?.cell ? table.rows.findIndex((row) => row.id === editing.cell!.rowId) : 0
    const colIndex = editing?.cell ? table.columns.findIndex((column) => column.id === editing.cell!.colId) : 0
    return { table, rowIndex: Math.max(0, rowIndex), colIndex: Math.max(0, colIndex) }
  }

  tableInsertRow(where: 'above' | 'below'): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (slide && target) insertTableRow(this.doc, slide.id, target.table, target.rowIndex, where)
  }

  tableInsertColumn(where: 'left' | 'right'): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (slide && target) insertTableColumn(this.doc, slide.id, target.table, target.colIndex, where)
  }

  tableDeleteRow(): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (!slide || !target) return
    this.endEditing()
    deleteTableRows(this.doc, slide.id, target.table, [target.table.rows[target.rowIndex]!.id])
  }

  tableDeleteColumn(): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (!slide || !target) return
    this.endEditing()
    deleteTableColumns(this.doc, slide.id, target.table, [target.table.columns[target.colIndex]!.id])
  }

  tableDistributeColumns(): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (slide && target) distributeTableColumns(this.doc, slide.id, target.table)
  }

  tableToggleFlag(flag: keyof TableElement['flags']): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (slide && target) setTableFlags(this.doc, slide.id, target.table, { [flag]: !target.table.flags[flag] })
  }

  /** Fills the cell being edited, or every cell of a selected table. */
  setCellFill(hex: string | null): void {
    const slide = this.editableSlide
    const target = this.editingTable
    if (!slide || !target) return
    const { editing } = this.state.getState()
    const keys = editing?.cell ? [cellKey(editing.cell.rowId, editing.cell.colId)] : target.table.rows.flatMap((row) => target.table.columns.map((column) => cellKey(row.id, column.id)))
    setTableCellKeys(this.doc, slide.id, target.table.id, keys, { fill: hex ? { kind: 'solid', color: srgb(hex) } : undefined })
  }

  /* ------------------------------------------------------------------ clipboard */

  /** What was last copied in this editor. */
  get lastClip(): Clip | null {
    return this.clipboard
  }

  /** Fills a copy event (or the in-memory clipboard): the selected elements, or the selected slides. */
  copy(data?: DataTransfer | null, cut = false): boolean {
    const { selection, focus, editing } = this.state.getState()
    if (editing) return false
    const slide = this.slide
    let clip: Clip | null = null
    if (focus === 'slides' || (!selection.length && focus !== 'notes')) {
      const ids = this.targetSlides
      if (ids.length) clip = copySlides(this.deck, ids, this.docId)
    } else if (slide && selection.length) {
      clip = copyElements(this.deck, slide, selection, this.docId)
    }
    if (!clip) return false
    this.clipboard = clip
    if (data) {
      data.setData(clip.kind === 'slides' ? SLIDES_MIME : ELEMENTS_MIME, JSON.stringify(clip))
      data.setData('text/plain', clipText(clip) || ' ')
    }
    if (cut && this.editable) {
      if (clip.kind === 'slides') this.deleteSlides()
      else this.deleteSelection()
    }
    return true
  }

  /** Pastes from a paste event, or from the in-memory clipboard when there is none. */
  paste(data?: DataTransfer | null): boolean {
    if (!this.editable) return false
    const clip = data ? parseClip(data.getData(ELEMENTS_MIME) || data.getData(SLIDES_MIME)) : this.clipboard
    if (clip) {
      this.pasteClip(clip)
      return true
    }
    if (data) {
      const files = [...data.files].filter((file) => file.type.startsWith('image/'))
      if (files.length) {
        void this.insertPictures(files)
        return true
      }
      const text = data.getData('text/plain')
      if (text.trim()) {
        this.insertTextBox(undefined, text.replace(/\r\n?/g, '\n').trim())
        return true
      }
    }
    return false
  }

  private pasteClip(clip: Clip): void {
    if (!this.editable) return
    const deck = this.deck
    if (clip.kind === 'slides') {
      if (!clip.slides.length) return
      const ids = insertSlides(this.doc, deck, clip.slides, this.state.getState().slideId)
      if (ids.length) this.state.setState({ slideId: ids[0]!, slideSelection: ids, selection: [], editing: null })
      return
    }
    const slide = this.slide
    if (!slide || !clip.elements.length) return
    if (clip.docId !== this.docId && clip.elements.some((element) => element.type === 'picture')) {
      this.notice(ui("Pictures copied from another presentation may not show until they are inserted again."))
    }
    const ids = insertElements(this.doc, slide.id, placePasted(deck, slide, clip.elements, PASTE_STEP))
    this.select(ids)
  }

  /* ------------------------------------------------------------------ text */

  /** Starts typing in a shape or table cell. */
  beginEditing(target: TextTarget): void {
    if (!this.editable) return
    const slide = this.slide
    const element = slide?.elements.find((item) => item.id === target.elementId)
    if (!slide || !element) return
    if (element.type !== 'shape' && element.type !== 'table') return
    if (element.type === 'shape' && element.connector) return
    if (element.type === 'table' && !target.cell) {
      const row = element.rows[0]
      const column = element.columns[0]
      if (!row || !column) return
      target = { ...target, cell: { rowId: row.id, colId: column.id } }
    }
    // Make sure the fragment exists before the editor binds to it.
    textFragment(this.doc, target)
    this.checkpoint()
    this.state.setState({ editing: target, selection: [target.elementId], tool: { kind: 'select' }, focus: 'stage' })
  }

  endEditing(): void {
    const { editing } = this.state.getState()
    if (!editing) return
    this.checkpoint()
    this.textEditor = null
    this.state.setState({ editing: null })
    this.scheduleFit([editing.elementId])
  }

  /** Called by the stage when the text being edited changed: autofit, and the toolbar's state. */
  textChanged(): void {
    const { editing } = this.state.getState()
    if (editing) this.scheduleFit([editing.elementId])
    this.refreshTextFormat()
  }

  private pendingFit = new Set<string>()

  /** Recomputes autofit (shrink on overflow, resize shape) for elements, on the next frame. */
  scheduleFit(ids: readonly string[]): void {
    if (!this.editable || typeof document === 'undefined' || typeof requestAnimationFrame === 'undefined') return
    for (const id of ids) this.pendingFit.add(id)
    cancelAnimationFrame(this.fitFrame)
    this.fitFrame = requestAnimationFrame(() => this.runFit())
  }

  private runFit(): void {
    const slide = this.slide
    if (!slide || !this.editable) return
    const ids = [...this.pendingFit]
    this.pendingFit.clear()
    const deck = this.deck
    for (const id of ids) {
      const element = slide.elements.find((item) => item.id === id)
      if (!element || element.type !== 'shape') continue
      const fit = fitText(deck, slide, element)
      if (!fit) continue
      if (fit.autofit && !sameAutofit(fit.autofit, element.text?.body.autofit)) {
        // Placeholders inherit "shrink on overflow"; storing the computed scale on the slide is what PowerPoint does.
        setElementKeys(this.doc, slide.id, [id], { autofit: fit.autofit })
      }
      if (fit.height !== undefined) {
        const xfrm = effectiveXfrm(deck, slide, element)
        if (xfrm && Math.abs(xfrm.h - fit.height) > EMU_PER_PX) {
          setBoxes(this.doc, deck, slide.id, [{ id, box: { x: xfrm.x, y: xfrm.y, w: xfrm.w, h: fit.height, rot: xfrm.rot ?? 0 } }])
        }
      }
    }
  }

  /** Recomputes what the toolbar shows for text. */
  refreshTextFormat(): void {
    const next = this.computeTextFormat()
    const previous = this.state.getState().textFormat
    if (JSON.stringify(next) !== JSON.stringify(previous)) this.state.setState({ textFormat: next })
  }

  private computeTextFormat(): TextFormat | null {
    const deck = this.deck
    const slide = this.slide
    if (!slide) return null
    const { editing, selection } = this.state.getState()
    let props: RunProps
    let para: ParaProps
    let level = 0
    let element: SlideElement | undefined
    if (editing && this.textEditor && !this.textEditor.isDestroyed) {
      element = slide.elements.find((item) => item.id === editing.elementId)
      const at = selectionRunProps(this.textEditor.state, this.textContext)
      props = at.props
      level = at.level
      para = { ...this.textContext?.levels[level], ...at.paragraph.props }
    } else {
      element = slide.elements.find((item) => selection.includes(item.id) && (item.type === 'shape' ? !item.connector : item.type === 'table'))
      if (!element) return null
      const paragraph = firstParagraph(element)
      const context = element.type === 'shape' ? shapeTextContext(deck, slide, element) : null
      level = paragraph?.props.level ?? 0
      const levelStyle = context?.levels[level]
      const firstRun = paragraph?.runs.find((run) => run.kind !== 'break')?.props ?? paragraph?.endProps
      props = { ...levelStyle?.defRun, ...(context?.defaults.face ? { latin: context.defaults.face } : {}), ...(context?.defaults.color ? { fill: { kind: 'solid' as const, color: context.defaults.color } } : {}), ...firstRun }
      para = { ...levelStyle, ...paragraph?.props }
    }
    const theme = partChain(deck, { slide }).theme
    const face = themeFont(props.latin, theme) ?? theme.fonts.minor.latin
    const bullet = para.bullet
    const fill = props.fill
    const body = element?.type === 'shape' ? element.text?.body : undefined
    return {
      font: face,
      size: props.size ? Math.round((props.size / 100) * 10) / 10 : 18,
      bold: Boolean(props.bold),
      italic: Boolean(props.italic),
      underline: Boolean(props.underline && props.underline !== 'none'),
      strike: Boolean(props.strike && props.strike !== 'noStrike'),
      baseline: props.baseline ?? 0,
      color: fill?.kind === 'solid' ? hexOf(fill.color, deck, slide) : null,
      highlight: props.highlight ? hexOf(props.highlight, deck, slide) : null,
      align: para.align ?? 'l',
      lineSpacing: para.lineSpacing && 'pct' in para.lineSpacing ? para.lineSpacing.pct : para.lineSpacing ? null : 100,
      list: !bullet || bullet.type === 'none' || !bullet.type ? 'none' : bullet.type === 'autonum' ? 'number' : 'bullet',
      level,
      anchor: body?.anchor === 'ctr' || body?.anchor === 'b' ? body.anchor : (element?.type === 'shape' && element.placeholder?.type?.includes('itle') && !body?.anchor ? 'ctr' : 't'),
      link: props.link?.url ?? null,
    }
  }

  /** Marks in the editor (at the selection), or on all the text of the selected shapes. */
  private applyMarks(patch: MarkPatch): void {
    if (!this.editable) return
    const editor = this.textEditor
    if (this.state.getState().editing && editor && !editor.isDestroyed) {
      let chain = editor.chain().focus()
      for (const [name, value] of Object.entries(patch)) {
        chain = value === null ? chain.unsetMark(name) : chain.setMark(name, fullMark(name as SlideTextMarkName, value!))
      }
      chain.run()
    } else {
      const slide = this.slide
      if (!slide) return
      formatFragments(this.doc, elementFragments(this.doc, slide.id, this.state.getState().selection), patch)
      this.scheduleFit(this.state.getState().selection)
    }
    this.refreshTextFormat()
  }

  toggleMark(name: 'bold' | 'italic' | 'underline' | 'strike'): void {
    const format = this.state.getState().textFormat
    if (!format) return
    const on = !format[name]
    if (name === 'bold' || name === 'italic') this.applyMarks({ [name]: { value: on } })
    else if (name === 'underline') this.applyMarks({ underline: { style: on ? 'sng' : 'none' } })
    else this.applyMarks({ strike: { style: on ? 'sngStrike' : 'noStrike' } })
  }

  setBaseline(value: number): void {
    const format = this.state.getState().textFormat
    this.applyMarks({ baseline: format?.baseline === value ? null : { value } })
  }

  setFont(family: string): void {
    this.applyMarks({ font: { latin: family } })
  }

  setFontSize(points: number): void {
    this.applyMarks({ size: { value: Math.round(points * 100) } })
  }

  setTextColor(hex: string | null): void {
    this.applyMarks({ color: hex ? { fill: { kind: 'solid', color: srgb(hex) } } : null })
  }

  setHighlight(hex: string | null): void {
    this.applyMarks({ highlight: hex ? { color: srgb(hex) } : null })
  }

  setLink(url: string | null): void {
    this.applyMarks({ link: url ? { url } : null })
  }

  clearFormatting(): void {
    if (!this.editable) return
    const editor = this.textEditor
    if (this.state.getState().editing && editor && !editor.isDestroyed) {
      let chain = editor.chain().focus()
      for (const name of Object.keys(SLIDE_TEXT_MARKS)) if (name !== 'link' && name !== 'lang' && name !== 'extra') chain = chain.unsetMark(name)
      chain.run()
    } else {
      const slide = this.slide
      if (slide) clearFragmentFormatting(this.doc, elementFragments(this.doc, slide.id, this.state.getState().selection))
    }
    this.refreshTextFormat()
  }

  /** Paragraph properties: in the editor, the paragraphs the selection touches; else every paragraph of the selected shapes. */
  private applyParagraphs(patch: Partial<ParaProps> | ((props: ParaProps) => Partial<ParaProps>)): void {
    if (!this.editable) return
    const editor = this.textEditor
    if (this.state.getState().editing && editor && !editor.isDestroyed) {
      const { state } = editor
      const tr = state.tr
      state.doc.nodesBetween(state.selection.from, state.selection.to, (node, pos) => {
        if (node.type.name !== 'paragraph') return true
        const current = node.attrs as Record<string, unknown>
        const values = typeof patch === 'function' ? patch(current as ParaProps) : patch
        const attrs = { ...current }
        for (const [key, value] of Object.entries(values)) attrs[key] = value ?? null
        tr.setNodeMarkup(pos, undefined, attrs)
        return false
      })
      editor.view.dispatch(tr)
      editor.view.focus()
    } else {
      const slide = this.slide
      if (!slide) return
      setFragmentParagraphs(this.doc, elementFragments(this.doc, slide.id, this.state.getState().selection), patch)
      this.scheduleFit(this.state.getState().selection)
    }
    this.refreshTextFormat()
  }

  setAlign(align: ParagraphAlign): void {
    this.applyParagraphs({ align })
  }

  setLineSpacing(percent: number): void {
    this.applyParagraphs({ lineSpacing: { pct: percent } })
  }

  setParagraphSpacing(before: number | null, after: number | null): void {
    this.applyParagraphs({ spaceBefore: before === null ? undefined : { pts: before }, spaceAfter: after === null ? undefined : { pts: after } })
  }

  /** Bullets or numbering on or off; text boxes get a hanging indent so the marker has room. */
  toggleList(kind: 'bullet' | 'number', scheme = 'arabicPeriod', char = '•'): void {
    const format = this.state.getState().textFormat
    const off = format?.list === kind
    const levels = this.textContext?.levels
    this.applyParagraphs((props) => {
      if (off) return { bullet: { type: 'none' }, ...(props.marL !== undefined && props.indent !== undefined && props.indent < 0 ? { marL: undefined, indent: undefined } : {}) }
      const level = props.level ?? 0
      const inherited = levels?.[level]
      const needsIndent = !(inherited?.indent && inherited.indent < 0) && !(props.indent && props.indent < 0)
      return {
        bullet: kind === 'number' ? { type: 'autonum', scheme } : { type: 'char', char, font: 'Arial' },
        ...(needsIndent ? { marL: 342_900 + level * 457_200, indent: -342_900 } : {}),
      }
    })
  }

  indent(delta: 1 | -1): void {
    const editor = this.textEditor
    if (this.state.getState().editing && editor && !editor.isDestroyed) {
      shiftLevel(editor, delta)
      editor.view.focus()
      return
    }
    this.applyParagraphs((props) => ({ level: Math.min(8, Math.max(0, (props.level ?? 0) + delta)) }))
  }

  /* ------------------------------------------------------------------ view */

  setZoom(zoom: number | 'fit'): void {
    this.state.setState({ zoom: zoom === 'fit' ? 'fit' : clamp(zoom, 0.1, 4) })
  }

  zoomBy(direction: 1 | -1): void {
    const { zoom, fitScale } = this.state.getState()
    const current = zoom === 'fit' ? fitScale : zoom
    const steps = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4]
    const next = direction > 0 ? steps.find((step) => step > current + 0.001) : [...steps].reverse().find((step) => step < current - 0.001)
    this.setZoom(next ?? current)
  }

  toggle(key: 'notesVisible' | 'filmstripVisible' | 'spellcheck'): void {
    this.state.setState((state) => ({ [key]: !state[key] }) as Partial<WorkspaceState>)
  }

  setView(view: 'editor' | 'grid'): void {
    if (this.state.getState().editing) this.endEditing()
    this.state.setState({ view })
  }

  setPanel(panel: PanelKind | null): void {
    this.state.setState((state) => ({ panel: state.panel === panel ? null : panel }))
  }

  openDialog(dialog: DialogState | null): void {
    this.state.setState({ dialog })
  }

  /** Starts the slide show at the current slide (or the first shown one). */
  present(fromStart: boolean, presenterView = false): void {
    const deck = this.deck
    const shown = deck.slides.filter((slide) => !slide.hidden)
    if (!shown.length) {
      this.notice(ui("There are no slides to present. Hidden slides are skipped."))
      return
    }
    this.endEditing()
    const current = this.state.getState().slideId
    const index = fromStart ? 0 : Math.max(0, shown.findIndex((slide) => slide.id === current))
    this.state.setState({ presenting: { index, presenterView } })
  }

  stopPresenting(): void {
    const presenting = this.state.getState().presenting
    if (!presenting) return
    const shown = this.deck.slides.filter((slide) => !slide.hidden)
    const slide = shown[presenting.index]
    this.state.setState({ presenting: null })
    if (slide) this.goToSlide(slide.id)
  }
}

/** A starting chart for Insert › Chart, with sample data to edit. */
export function defaultChart(kind: 'column' | 'bar' | 'line' | 'pie' | 'area' | 'scatter' | 'doughnut'): ChartModel {
  const categories = [ui('Category 1'), ui('Category 2'), ui('Category 3'), ui('Category 4')]
  const series = (name: string, values: number[]) => ({ name, categories, values })
  if (kind === 'pie' || kind === 'doughnut') {
    return {
      plots: [{ type: kind, varyColors: true, ...(kind === 'doughnut' ? { holeSize: 50 } : {}), series: [series(ui('Sales'), [8.2, 3.2, 1.4, 1.2])] }],
      title: ui('Sales'),
      legend: { position: 'r' },
      axes: [],
    }
  }
  const data = [series(ui('Series 1'), [4.3, 2.5, 3.5, 4.5]), series(ui('Series 2'), [2.4, 4.4, 1.8, 2.8]), series(ui('Series 3'), [2, 2, 3, 5])]
  const type = kind === 'column' ? 'bar' : kind
  return {
    plots: [{ type, ...(kind === 'column' || kind === 'bar' ? { barDirection: kind === 'column' ? 'col' as const : 'bar' as const, grouping: 'clustered', gapWidth: 219 } : { grouping: 'standard' }), series: kind === 'scatter' ? data.map((item) => ({ ...item, xValues: [1, 2, 3, 4] })) : data }],
    legend: { position: 'b' },
    axes: [
      { kind: kind === 'scatter' ? 'value' : 'category', position: kind === 'bar' ? 'l' : 'b' },
      { kind: 'value', position: kind === 'bar' ? 'b' : 'l', majorGridlines: true },
    ],
  }
}

export type { Color }
