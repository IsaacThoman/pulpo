export interface ReaderAnchor {
  get: () => boolean
  set: (next: boolean) => void
  subscribe: (listener: () => void) => () => void
}

/**
 * Whether the transcript holds the reader's position while rows above it change. Touch and scroll
 * gestures flip it often; only the list subscribes, so a gesture never re-renders the chat screen.
 */
export function createReaderAnchor(): ReaderAnchor {
  let value = false
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next) => {
      if (next === value) return
      value = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
