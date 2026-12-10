import { useEffect, useSyncExternalStore } from 'react'
import type { Options } from 'react-markdown'

type RehypeKatexPlugin = NonNullable<Options['rehypePlugins']>[number]

let cachedPlugin: RehypeKatexPlugin | null = null
let pendingLoad: Promise<RehypeKatexPlugin> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function getSnapshot(): RehypeKatexPlugin | null {
  return cachedPlugin
}

/** Lazy-loads `rehype-katex` and its stylesheet on first math encounter so non-math chats never pay KaTeX cost. */
export function loadKatex(): Promise<RehypeKatexPlugin> {
  if (cachedPlugin) return Promise.resolve(cachedPlugin)
  if (pendingLoad) return pendingLoad
  pendingLoad = Promise.all([
    import('rehype-katex'),
    import('katex/dist/katex.min.css'),
  ]).then(([mod]) => {
    cachedPlugin = mod.default
    notify()
    return cachedPlugin
  }).catch((error: unknown) => {
    pendingLoad = null
    throw error
  })
  return pendingLoad
}

export function useKatexPlugin(needed: boolean): RehypeKatexPlugin | null {
  const plugin = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  useEffect(() => {
    if (needed && !cachedPlugin) {
      void loadKatex().catch(() => undefined)
    }
  }, [needed])
  return needed ? plugin : null
}
