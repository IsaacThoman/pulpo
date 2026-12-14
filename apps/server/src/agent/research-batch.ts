import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { WebToolsSettings } from '@pulpo/contracts'
import { billedPrice } from './web-tools.js'

/**
 * Pi checks executionMode after the assistant message ends and before preparing any calls.
 * Only a small, independent, web-only turn may run concurrently. In particular, Pi preflights
 * a whole parallel turn up front, so fall back to per-call checks near a cost pause.
 */
export function prepareResearchBatch(
  tools: AgentTool[],
  calls: readonly { name: string }[],
  settings: WebToolsSettings,
  wouldPause: (additionalMicros: number) => boolean,
) {
  const independent = calls.length >= 2 && calls.length <= 3 && calls.every(call => tools.some(tool => tool.name === call.name))
  const parallel = independent && !wouldPause(calls.reduce((total, call) => {
    const capability = call.name === 'web_search' ? 'search' : 'extract'
    return total + Math.max(billedPrice('kagi', capability, settings), billedPrice('firecrawl', capability, settings))
  }, 0))
  for (const tool of tools) tool.executionMode = parallel ? 'parallel' : 'sequential'
}

/** Only provider I/O overlaps. Database snapshots, reservations and settlement keep their order. */
export function serialOperations() {
  let tail = Promise.resolve()
  return (operation: () => Promise<void>) => {
    const current = tail.then(operation)
    tail = current.catch(() => undefined)
    return current
  }
}
