import { useSyncExternalStore } from 'react'
import { composerReferences } from '@pulpo/client-core/files'
import type { FileReference } from '@pulpo/contracts'
import type { ComposerSelection } from './composerSelection'

const EMPTY_REFERENCES: readonly FileReference[] = []

function sameReferences(left: readonly FileReference[], right: readonly FileReference[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    if (a.id !== b.id || a.name !== b.name || a.folder !== b.folder) return false
  }
  return true
}

export interface ComposerInputStore {
  get: () => string
  set: (next: string) => void
  subscribe: (listener: () => void) => () => void
  getHasText: () => boolean
  getReferences: () => readonly FileReference[]
  getText: () => string
  selectionRef: { current: ComposerSelection }
  pendingSelectionRef: { current: ComposerSelection | null }
  setNativeSelection: (selection: ComposerSelection) => void
  subscribeSelection: (listener: () => void) => () => void
  getSelectionRevision: () => number
}

/**
 * Isolated composer text store so keystrokes only re-render the leaf TextInput (and
 * empty↔non-empty submit/shelf controls), never AppContent, ChatView, or MessageRows.
 */
export function createComposerInputStore(initial = ''): ComposerInputStore {
  let value = initial
  let hasText = initial.trim().length > 0
  let parsed = composerReferences(initial)
  let cachedRefs: readonly FileReference[] = parsed.references.length ? parsed.references : EMPTY_REFERENCES
  let selectionRevision = 0
  const listeners = new Set<() => void>()
  const selectionListeners = new Set<() => void>()
  const selectionRef: { current: ComposerSelection } = { current: { start: parsed.text.length, end: parsed.text.length } }
  const pendingSelectionRef: { current: ComposerSelection | null } = { current: null }

  return {
    get: () => value,
    set: (next: string) => {
      if (next === value) return
      value = next
      hasText = next.trim().length > 0
      parsed = composerReferences(next)
      const nextRefs = parsed.references.length ? parsed.references : EMPTY_REFERENCES
      if (!sameReferences(cachedRefs, nextRefs)) cachedRefs = nextRefs
      for (const listener of listeners) listener()
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getHasText: () => hasText,
    getReferences: () => cachedRefs,
    getText: () => parsed.text,
    selectionRef,
    pendingSelectionRef,
    setNativeSelection: (selection: ComposerSelection) => {
      selectionRef.current = selection
      pendingSelectionRef.current = selection
      selectionRevision += 1
      for (const listener of selectionListeners) listener()
    },
    subscribeSelection: (listener: () => void) => {
      selectionListeners.add(listener)
      return () => { selectionListeners.delete(listener) }
    },
    getSelectionRevision: () => selectionRevision,
  }
}

export function useComposerInputValue(store: ComposerInputStore): string {
  return useSyncExternalStore(store.subscribe, store.get, store.get)
}

export function useComposerInputText(store: ComposerInputStore): string {
  return useSyncExternalStore(store.subscribe, store.getText, store.getText)
}

export function useComposerHasText(store: ComposerInputStore): boolean {
  return useSyncExternalStore(store.subscribe, store.getHasText, store.getHasText)
}

export function useComposerReferences(store: ComposerInputStore): readonly FileReference[] {
  return useSyncExternalStore(store.subscribe, store.getReferences, store.getReferences)
}
