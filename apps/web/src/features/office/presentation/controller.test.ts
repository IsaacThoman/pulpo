import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { initializeDeck, PULPO_FIRST_SLIDE_ID, PULPO_LAYOUT_IDS } from '@pulpo/office/presentation'
import { MemoryAssetStore } from './assets'
import { PresentationController } from './controller'
import { EMU_PER_INCH } from './model/geometry'

const controllers: PresentationController[] = []

function make(options: { editable?: boolean } = {}) {
  const doc = new Y.Doc()
  initializeDeck(doc)
  const notices: string[] = []
  const controller = new PresentationController({ doc, docId: 'deck', assets: new MemoryAssetStore(), onNotice: (message) => notices.push(message) })
  controller.editable = options.editable ?? true
  controllers.push(controller)
  return { doc, controller, notices }
}

afterEach(() => {
  for (const controller of controllers.splice(0)) controller.destroy()
})

describe('PresentationController', () => {
  it('keeps the anchor while extending and shrinking a slide range', () => {
    const { controller } = make()
    controller.newSlide()
    controller.newSlide()
    controller.goToIndex(0)
    controller.stepSlide(1, true)
    controller.stepSlide(1, true)
    const ids = controller.deck.slides.map((slide) => slide.id)
    expect(controller.state.getState().slideSelection).toEqual(ids)
    controller.stepSlide(-1, true)
    expect(controller.state.getState().slideSelection).toEqual(ids.slice(0, 2))
  })

  it('adds slides after the current one and moves to them', () => {
    const { controller } = make()
    controller.newSlide()
    const state = controller.state.getState()
    expect(controller.deck.slides).toHaveLength(2)
    expect(state.slideId).toBe(controller.deck.slides[1]!.id)
    expect(controller.slide!.layoutId).toBe(PULPO_LAYOUT_IDS.titleAndContent)
    controller.newSlide(PULPO_LAYOUT_IDS.blank)
    expect(controller.slide!.layoutId).toBe(PULPO_LAYOUT_IDS.blank)
    controller.goToIndex(0)
    expect(controller.state.getState().slideId).toBe(PULPO_FIRST_SLIDE_ID)
  })

  it('inserts, arranges, and deletes shapes, with undo back to where they were', () => {
    const { controller } = make()
    const first = controller.insertShape('ellipse')!
    expect(controller.state.getState().selection).toEqual([first])
    const second = controller.insertShape('rect', { x: 0, y: 0, w: EMU_PER_INCH, h: EMU_PER_INCH, rot: 0 })!
    controller.select([second])
    controller.arrange('back')
    expect(controller.slide!.elements[0]!.id).toBe(second)
    controller.checkpoint()
    controller.nudge(1, 0, false)
    expect(controller.slide!.elements[0]!.xfrm!.x).toBe(EMU_PER_INCH / 12)
    controller.checkpoint()
    controller.deleteSelection()
    expect(controller.slide!.elements.some((element) => element.id === second)).toBe(false)
    controller.undo()
    expect(controller.slide!.elements.some((element) => element.id === second)).toBe(true)
    expect(controller.state.getState().selection).toEqual([second])
  })

  it('copies and pastes elements and slides', () => {
    const { controller } = make()
    const id = controller.insertShape('rect', { x: 100, y: 100, w: EMU_PER_INCH, h: EMU_PER_INCH, rot: 0 })!
    controller.select([id])
    expect(controller.copy(null)).toBe(true)
    controller.paste(null)
    const pasted = controller.state.getState().selection
    expect(pasted).toHaveLength(1)
    expect(pasted[0]).not.toBe(id)
    expect(controller.slide!.elements.find((element) => element.id === pasted[0])!.xfrm).toMatchObject({ x: 100 + EMU_PER_INCH / 4, y: 100 + EMU_PER_INCH / 4 })

    controller.clearSelection()
    controller.state.setState({ focus: 'slides' })
    controller.copy(null)
    controller.paste(null)
    expect(controller.deck.slides).toHaveLength(2)
  })

  it('formats the selected shapes\' text without editing it', () => {
    const { controller } = make()
    const id = controller.insertTextBox(undefined, 'Hello')!
    controller.select([id])
    expect(controller.state.getState().textFormat).toMatchObject({ bold: false })
    controller.toggleMark('bold')
    expect(controller.state.getState().textFormat).toMatchObject({ bold: true })
    controller.setAlign('ctr')
    const shape = controller.slide!.elements.find((element) => element.id === id)
    expect(shape?.type === 'shape' && shape.text?.paragraphs[0]).toMatchObject({ props: { align: 'ctr' }, runs: [{ text: 'Hello', props: { bold: true } }] })
  })

  it('does nothing in viewing mode', () => {
    const { controller } = make({ editable: false })
    controller.newSlide()
    controller.insertShape('rect')
    expect(controller.deck.slides).toHaveLength(1)
    expect(controller.slide!.elements.some((element) => element.name === 'rect shape')).toBe(false)
  })

  it('presents the slides that are not hidden', () => {
    const { controller, notices } = make()
    controller.newSlide()
    controller.toggleSkipSlides()
    controller.goToIndex(0)
    controller.present(true)
    expect(controller.state.getState().presenting).toEqual({ index: 0, presenterView: false })
    controller.stopPresenting()
    controller.goToIndex(0)
    controller.toggleSkipSlides()
    controller.present(false)
    expect(controller.state.getState().presenting).toBeNull()
    expect(notices).toHaveLength(1)
  })

  it('publishes where this session is for collaborators', async () => {
    const { Awareness } = await import('y-protocols/awareness')
    const doc = new Y.Doc()
    initializeDeck(doc)
    const awareness = new Awareness(doc)
    const controller = new PresentationController({ doc, docId: 'deck', assets: new MemoryAssetStore(), awareness, user: { name: 'Ana', color: '#E91E63' } })
    controllers.push(controller)
    const id = controller.insertShape('rect')!
    expect(awareness.getLocalState()).toMatchObject({ user: { name: 'Ana' }, slides: { slide: PULPO_FIRST_SLIDE_ID, selection: [id], editing: null } })
    awareness.destroy()
    vi.restoreAllMocks()
  })
})
