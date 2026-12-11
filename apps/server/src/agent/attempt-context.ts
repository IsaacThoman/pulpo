import type { AgentMessage, AgentTool } from '@earendil-works/pi-agent-core'
import type { RecallItem } from '@pulpo/contracts'
import { loadGenerationContext, type GenerationContext } from '../responses/generation-context.js'
import { withoutMemoryToolMessages } from './history.js'

/** Filter each side separately so removing inherited calls cannot hide the new answer. */
export function agentAttemptMessages(generation: GenerationContext, messages: AgentMessage[], displayStart: number) {
  if (generation.memory.enabled && generation.episodicEnabled) return { messages, displayStart }
  const options = { preserveProfile: generation.memory.enabled }
  const inherited = withoutMemoryToolMessages(messages.slice(0, displayStart), options)
  const current = withoutMemoryToolMessages(messages.slice(displayStart), options)
  return { messages: [...inherited, ...current], displayStart: inherited.length }
}

/** Rebuild the request from current policy, never a checkpoint's prompt or tool list. */
export async function refreshAgentAttempt(input: {
  response: Parameters<typeof loadGenerationContext>[0]
  apiKeyId?: string | null
  isolatedChat: boolean
  previousRecallOutcome: GenerationContext['memory']['outcome']
  recallItems: RecallItem[]
  messages: AgentMessage[]
  displayStart: number
  prompt: (generation: GenerationContext) => string
  tools: (generation: GenerationContext) => AgentTool[]
}) {
  const generation = await loadGenerationContext(
    { ...input.response, output: input.recallItems },
    // Saving a temporary chat must not grant access to a run that started in isolation.
    input.isolatedChat ? true : undefined,
    input.apiKeyId,
    input.previousRecallOutcome,
  )
  const { messages, displayStart } = agentAttemptMessages(generation, input.messages, input.displayStart)
  return {
    generation, displayStart,
    context: { messages, systemPrompt: input.prompt(generation), tools: input.tools(generation) },
  }
}
