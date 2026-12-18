import { useCallback } from 'react'
import type { Deck, Slide } from '@pulpo/office/presentation'
import { useController, useDeck, useWorkspace } from '../hooks'

/** The slides a show plays: all but hidden ones. */
export function shownSlides(deck: Deck): Slide[] {
  return deck.slides.filter((slide) => !slide.hidden)
}

/** Navigation shared by the show and the presenter view. */
export function useShowNavigation() {
  const controller = useController()
  const deck = useDeck()
  const presenting = useWorkspace((state) => state.presenting)
  const shown = shownSlides(deck)
  // One past the last slide is the end screen.
  const index = Math.min(presenting?.index ?? 0, shown.length)
  const go = useCallback((next: number) => {
    const state = controller.state.getState().presenting
    if (!state) return
    const count = shownSlides(controller.deck).length
    controller.state.setState({ presenting: { ...state, index: Math.max(0, Math.min(count, next)) } })
  }, [controller])
  return { controller, deck, shown, index, presenting, go }
}

