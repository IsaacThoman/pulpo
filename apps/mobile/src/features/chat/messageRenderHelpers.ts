import { useEffect, useState } from 'react'

/**
 * Formats tool call arguments and output ONLY when the row is expanded.
 * Collapsed tool rows skip JSON.stringify and string concatenation completely.
 */
export function formatToolStepDetails(
  open: boolean,
  argumentsValue: unknown,
  output?: string,
): string {
  if (!open) return ''
  const serializedArgs = argumentsValue === undefined
    ? ''
    : typeof argumentsValue === 'string'
      ? argumentsValue
      : JSON.stringify(argumentsValue, null, 2)
  if (!serializedArgs) return output ?? ''
  if (!output) return serializedArgs
  return `${serializedArgs}\n${output}`
}

/**
 * Caches synthetic fallback model objects for unavailable model IDs so
 * React.memo(MessageRow) receives a referentially stable `model` prop.
 */
export function createUnavailableModelCache<T>(factory: (modelId: string) => T): (modelId: string) => T {
  const cache = new Map<string, T>()
  return (modelId: string): T => {
    const existing = cache.get(modelId)
    if (existing !== undefined) return existing
    const created = factory(modelId)
    cache.set(modelId, created)
    return created
  }
}

/**
 * Ticks at 1000ms (matching integer-second display) ONLY while `active` is true.
 * Isolated inside a tiny leaf label so active streaming never re-renders MessageRow.
 */
export function useActiveElapsedMs(startTs: number, active: boolean, finalMs?: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || finalMs !== undefined) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(id)
  }, [active, finalMs, startTs])
  if (finalMs !== undefined) return finalMs
  if (!active) return 0
  return Math.max(0, now - startTs)
}
