import { chatAllowsMemory } from '../chats/memory-policy.js'
import { recalledChatContext, recallItemFromOutput, retrieveAutomaticRecall, type RecallOutcome } from '../episodic-memory/automatic-recall.js'
import { memoryDocumentContext, readMemoryDocument } from '../memory-document/service.js'

const MEMORY_GUIDANCE = `Use relevant user-confirmed facts only. Current corrections override prior context. Distinguish durable preferences from dated events, assistant guesses and current estimates. Preserve units and distinguish scheduled activity from completed work. Never save assumptions as facts. Honor requests to ignore prior context. Keep private details and excerpts out of public web queries.`

/** Sent only when both private history tools are available. The model can now see the attachment. */
export const HISTORY_LOOKUP_GUIDANCE = `For an underspecified request, first interpret any attachment. Only if a missing personal fact could change the answer and the conversation and profile do not supply it, use search_chats with distinctive terms such as the equipment model or business. Verify a relevant match with read_chat using its chat and response IDs. Check the speaker and date before relying on it. Skip speculative searches and respect requests to ignore history.`

/** Resolve fresh and persisted memory through the same policy for every generation path. */
export async function loadGenerationMemory(input: {
  chat: { temporary: boolean } | null | undefined
  memoryEnabled: unknown
  episodicEnabled: boolean
  publicApi?: boolean
  userId: string
  responseId: string
  currentChatId: string
  query: string
  output: unknown
  previousRecallOutcome?: RecallOutcome
}) {
  const enabled = chatAllowsMemory(input.chat) && input.memoryEnabled === true && !input.publicApi
  if (!enabled) return {
    enabled: false, memoryContext: '', recallContext: '', recallItem: null, reusedRecall: false,
    outcome: 'disabled' as const,
  }
  const existing = input.episodicEnabled ? recallItemFromOutput(input.output, input.responseId) : null
  // An agent may need several policy checks for the same input, even when search timed out.
  const previous = input.previousRecallOutcome
  const miss = previous && previous !== 'disabled' && previous !== 'recalled' && previous !== 'reused' ? previous : null
  const [memoryDoc, recall] = await Promise.all([
    readMemoryDocument(input.userId),
    !input.episodicEnabled ? { item: null, outcome: 'disabled' as const }
      : existing ? { item: existing, outcome: 'reused' as const }
        : miss ? { item: null, outcome: miss } : retrieveAutomaticRecall(input),
  ])
  const memoryContext = memoryDocumentContext(memoryDoc)
  let { item: recallItem, outcome } = recall
  // Only drop exact, complete matches. Similar wording alone cannot establish equivalence.
  if (memoryContext && recallItem && !existing) {
    const profile = new Set(memoryDoc.content.split('\n').map(line => line.trim().replace(/^[-*] +/, '')))
    const sources = recallItem.sources.filter(source => !profile.has(source.excerpt.replace(/^User: /, '')))
    recallItem = sources.length ? { ...recallItem, sources } : null
    if (!recallItem) outcome = 'covered_by_profile'
  }
  const recallContext = [MEMORY_GUIDANCE, recalledChatContext(recallItem)].filter(Boolean).join('\n\n')
  return { enabled: true, memoryContext, recallContext, recallItem, reusedRecall: existing !== null, outcome }
}

/** A closed set of values for local provider diagnostics. Never include a search term, source or profile. */
export function recallDiagnostics(
  memory: { outcome: RecallOutcome; memoryContext: string; recallItem: { sources: unknown[] } | null },
  effort: unknown,
) {
  return {
    version: 1,
    outcome: memory.outcome,
    profilePresent: Boolean(memory.memoryContext),
    sourceCount: memory.recallItem?.sources.length ?? 0,
    effort: typeof effort === 'string' && ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)
      ? effort : 'default',
  }
}
