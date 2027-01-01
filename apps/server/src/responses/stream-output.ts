import { applyResponseEventToSnapshot, type ResponseEvent } from '@pulpo/contracts'
import { assistantOutputText, generationOutputHasStarted } from './output-text.js'

/** Some providers end a failed stream with an empty response after sending real deltas. */
export function outputFromProviderSnapshot(
  previous: unknown[],
  contextItems: unknown[],
  output: unknown[],
  status?: string,
): unknown[] {
  if (status === 'failed' || status === 'cancelled' || status === 'incomplete') {
    if (!generationOutputHasStarted(output) && generationOutputHasStarted(previous)) return previous
    if (!assistantOutputText(output).trim() && assistantOutputText(previous).trim()) return previous
  }
  return [...contextItems, ...output]
}

export function accumulateStreamOutput(output: unknown[], event: ResponseEvent, contextItems: unknown[]): unknown[] {
  const { response } = event.payload as { response?: { status?: string; output?: unknown[] } }
  if (Array.isArray(response?.output)) {
    return outputFromProviderSnapshot(output, contextItems, response.output, response.status)
  }
  return applyResponseEventToSnapshot({
    responseId: event.responseId,
    status: 'in_progress',
    sequence: event.sequence - 1,
    output,
    usage: null,
    error: null,
    updatedAt: event.emittedAt,
  }, event).output
}
