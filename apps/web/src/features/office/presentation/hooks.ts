import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react'
import { useStore } from 'zustand'
import type { Deck } from '@pulpo/office/presentation'
import type { PresentationController, WorkspaceState } from './controller'

export const ControllerContext = createContext<PresentationController | null>(null)

export function useController(): PresentationController {
  const controller = useContext(ControllerContext)
  if (!controller) throw new Error('No presentation controller')
  return controller
}

/** A slice of the workspace state (re-renders when it changes). */
export function useWorkspace<T>(selector: (state: WorkspaceState) => T): T {
  return useStore(useController().state, selector)
}

export function useWorkspaceOf<T>(controller: PresentationController, selector: (state: WorkspaceState) => T): T {
  return useStore(controller.state, selector)
}

export function useDeck(): Deck {
  return useDeckOf(useController())
}

export function useDeckOf(controller: PresentationController): Deck {
  const { store } = controller
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}

/** Bumped when pictures finish loading, so drawings that were waiting redraw. */
export function useAssetsVersion(): number {
  const { assets } = useController()
  return useSyncExternalStore(assets.subscribe, assets.version)
}

/** A collaborator's place in the deck. */
export interface PeerPlace {
  clientId: number
  name: string
  color: string
  slide: string | null
  selection: string[]
  editing: string | null
}

/** Other sessions in the deck, with the slide they are on and what they selected. */
export function usePeerPlaces(): PeerPlace[] {
  const { awareness, doc } = useController()
  const [peers, setPeers] = useState<PeerPlace[]>([])
  useEffect(() => {
    if (!awareness) return
    const read = () => {
      const next: PeerPlace[] = []
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === doc.clientID) return
        const user = (state as { user?: { name?: unknown; color?: unknown } }).user
        const slides = (state as { slides?: { slide?: unknown; selection?: unknown; editing?: unknown } | null }).slides
        if (typeof user?.name !== 'string' || !slides) return
        next.push({
          clientId,
          name: user.name,
          color: typeof user.color === 'string' ? user.color : '#888888',
          slide: typeof slides.slide === 'string' ? slides.slide : null,
          selection: Array.isArray(slides.selection) ? slides.selection.filter((id): id is string => typeof id === 'string') : [],
          editing: typeof slides.editing === 'string' ? slides.editing : null,
        })
      })
      setPeers((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
    }
    read()
    awareness.on('change', read)
    return () => awareness.off('change', read)
  }, [awareness, doc])
  return peers
}

/** The width of an element, followed as it resizes. */
export function useElementWidth(element: HTMLElement | null): number {
  const [width, setWidth] = useState(0)
  useEffect(() => {
    if (!element) return
    setWidth(element.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return width
}

/** Things the workspace does outside the controller: file pickers. */
export interface WorkspaceActions {
  /** Opens the file picker to insert pictures. */
  pickPictures: () => void
  /** Opens the file picker to replace a picture's image. */
  pickReplacement: (elementId: string) => void
  /** Opens the file picker to take the theme of another presentation. */
  pickTheme: () => void
  /** Pastes from the system clipboard (the menu's Paste, which has no paste event). */
  pasteFromSystem: () => void
}

export const WorkspaceActionsContext = createContext<WorkspaceActions | null>(null)

export function useWorkspaceActions(): WorkspaceActions {
  const actions = useContext(WorkspaceActionsContext)
  if (!actions) throw new Error('No workspace actions')
  return actions
}
