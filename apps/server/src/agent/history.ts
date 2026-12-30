import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { AssistantMessage } from '@earendil-works/pi-ai'
import { seedContinuedAgentOutput } from '@pulpo/contracts'
import { responseUserAttachmentIds } from '../messages/input.js'
import { buildAgentUserPrompt, type AgentAttachment } from './policy.js'
import { assistantOutputText } from '../responses/output-text.js'

export type AgentHistoryResponse = {
  id: string
  status: string
  modelId: string
  input: unknown
  output: unknown
  createdAt: Date | string
  completedAt?: Date | string | null
}

export function messagesFromAgentContext(context: unknown): AgentMessage[] {
  if (!context || typeof context !== 'object') return []
  const messages = (context as { messages?: unknown }).messages
  return Array.isArray(messages) ? messages as AgentMessage[] : []
}

/**
 * Display bookkeeping saved with a run: where this run's own messages start in `messages`,
 * the run's messages that compaction removed, and whether `messages` already holds the run's prompt.
 * Absent on runs saved before compaction rework.
 */
export function agentRunDisplayState(context: unknown): { displayStart?: number; archivedMessages: AgentMessage[]; promptRecorded: boolean } {
  if (!context || typeof context !== 'object') return { archivedMessages: [], promptRecorded: false }
  const { displayStart, archivedMessages, promptRecorded } = context as { displayStart?: unknown; archivedMessages?: unknown; promptRecorded?: unknown }
  return {
    ...(typeof displayStart === 'number' && Number.isSafeInteger(displayStart) && displayStart >= 0 ? { displayStart } : {}),
    archivedMessages: Array.isArray(archivedMessages) ? archivedMessages as AgentMessage[] : [],
    promptRecorded: promptRecorded === true,
  }
}

/**
 * A resumed run continues instead of re-sending its prompt once the prompt is in the saved messages.
 * Compaction resets displayStart to the compacted length, so comparing lengths is only a fallback for runs saved by older code.
 */
export function resumedRunContinues(display: { promptRecorded: boolean }, messageCount: number, displayStart: number): boolean {
  return display.promptRecorded || messageCount > displayStart
}

function timestamp(value: Date | string | null | undefined): number {
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value ?? '')
  return Number.isFinite(parsed) ? parsed : Date.now()
}

function replayedTurn(
  response: AgentHistoryResponse,
  attachmentsById: ReadonlyMap<string, AgentAttachment>,
): AgentMessage[] {
  const attachedFiles = responseUserAttachmentIds(response.input).flatMap((id) => {
    const attachment = attachmentsById.get(id)
    return attachment ? [attachment] : []
  })
  const prompt = buildAgentUserPrompt(response.input, attachedFiles) || 'How can I help?'
  const messages: AgentMessage[] = [{
    role: 'user',
    content: prompt,
    timestamp: timestamp(response.createdAt),
  }]
  const text = response.status === 'completed' ? assistantOutputText(response.output) : ''
  if (!text) return messages
  const assistant: AssistantMessage = {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'openai-responses',
    provider: 'pulpo',
    model: response.modelId,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: timestamp(response.completedAt ?? response.createdAt),
  }
  messages.push(assistant)
  return messages
}

/**
 * Resolve the context inherited by a new Agent response. A response without an
 * Agent run (for example, a manually edited assistant branch) is replayed from
 * its stored user input and visible assistant text instead of resetting history.
 */
export function resolveAgentParentMessages(
  lineage: AgentHistoryResponse[],
  contextsByResponseId: ReadonlyMap<string, unknown>,
  attachmentsById: ReadonlyMap<string, AgentAttachment> = new Map(),
): AgentMessage[] {
  let checkpointIndex = -1
  for (let index = lineage.length - 1; index >= 0; index -= 1) {
    if (messagesFromAgentContext(contextsByResponseId.get(lineage[index]!.id)).length > 0) {
      checkpointIndex = index
      break
    }
  }
  const inherited = checkpointIndex >= 0
    ? messagesFromAgentContext(contextsByResponseId.get(lineage[checkpointIndex]!.id))
    : []
  return [
    ...inherited,
    ...lineage.slice(checkpointIndex + 1).flatMap((response) => replayedTurn(response, attachmentsById)),
  ]
}

/** When only history is disabled, keep profile writes and their receipts together. */
export function withoutMemoryToolMessages(messages: AgentMessage[], { preserveProfile = false } = {}): AgentMessage[] {
  const remove = (name: string) => name === 'search_chats' || name === 'read_chat' || (!preserveProfile && name === 'update_memory')
  return messages.flatMap((message): AgentMessage[] => {
    if (message.role === 'toolResult' && remove(message.toolName)) return []
    if (message.role !== 'assistant') return [message]
    if (!message.content.some(part => part.type === 'toolCall' && remove(part.name))) return [message]
    // Commentary and reasoning may quote the removed request. Leaving either by itself
    // also creates an assistant tail that pi refuses to continue after a provider error.
    const content = message.content.filter((part) => part.type === 'toolCall' && !remove(part.name))
    return content.length ? [{ ...message, content }] : []
  })
}

export const INTERRUPTED_TOOL_RESULT_TEXT = 'This tool call was interrupted before it returned (the server restarted). Its effects are unknown; check the current state before retrying it.'

/**
 * Prepare a resumed run's saved messages for agent.continue(), which rejects a transcript ending in an
 * assistant message. A crash during tool execution leaves the tool-call message last with no results, so
 * each unanswered call gets an error result. Any other assistant tail is a finished or failed model turn
 * that the caller's completion and retry handling resolves without continuing.
 */
export function resumableAgentMessages(
  messages: AgentMessage[],
  now = Date.now(),
  toolItems?: ReadonlyMap<string, { tool: string; status: string; output: string }>,
): {
  messages: AgentMessage[]
  interruptedToolCalls: Array<{ id: string; name: string }>
  continues: boolean
} {
  // Pi emits completion events as calls finish, then appends receipts in request order. A
  // restart can leave no receipts or a prefix, even when a later web call has already been billed.
  let end = messages.length
  while (messages[end - 1]?.role === 'toolResult') end--
  const last = messages[end - 1]
  if (last?.role !== 'assistant') return { messages, interruptedToolCalls: [], continues: true }
  const calls = last.stopReason === 'error' || last.stopReason === 'aborted'
    ? []
    : last.content.flatMap((part) => part.type === 'toolCall' ? [{ id: part.id, name: part.name }] : [])
  if (!calls.length) return { messages, interruptedToolCalls: [], continues: false }
  const returned = new Map(messages.slice(end).flatMap(message =>
    message.role === 'toolResult' ? [[message.toolCallId, message] as const] : []))
  if (calls.every(call => returned.has(call.id))) return { messages, interruptedToolCalls: [], continues: true }
  const interruptedToolCalls: typeof calls = []
  const results = calls.map((call): AgentMessage => {
    const receipt = returned.get(call.id)
    if (receipt) return receipt
    const recorded = toolItems?.get(call.id)
    const completed = (call.name === 'web_search' || call.name === 'web_fetch') && recorded?.tool === call.name
      && (recorded.status === 'completed' || recorded.status === 'failed')
    if (!completed) interruptedToolCalls.push(call)
    return {
      role: 'toolResult', toolCallId: call.id, toolName: call.name,
      content: [{ type: 'text', text: completed ? recorded.output : INTERRUPTED_TOOL_RESULT_TEXT }],
      isError: !completed || recorded.status === 'failed', timestamp: now,
    }
  })
  return { messages: [...messages.slice(0, end), ...results], interruptedToolCalls, continues: true }
}

const TOOL_BALANCE_ERROR_PATTERN = /insufficient balance|daily usage limit/i
const CONTINUED_AFTER_LIMIT_NOTE = 'The account’s usage/credits have since been updated and the user chose to continue this response. You may retry this tool call if still needed.'

function annotateLimitFailedToolResults(messages: AgentMessage[]): AgentMessage[] {
  let start = messages.length
  while (start > 0 && messages[start - 1]?.role === 'toolResult') start -= 1
  if (start === messages.length) return messages
  let changed = false
  const updated = messages.map((message, index): AgentMessage => {
    if (index < start || message.role !== 'toolResult' || !message.isError) return message
    const content = Array.isArray(message.content) ? message.content : []
    const text = content.flatMap((part) => part.type === 'text' ? [part.text ?? ''] : []).join('\n')
    if (!TOOL_BALANCE_ERROR_PATTERN.test(text) || text.includes(CONTINUED_AFTER_LIMIT_NOTE)) return message
    changed = true
    return {
      ...message,
      content: [...content, { type: 'text', text: CONTINUED_AFTER_LIMIT_NOTE }],
    }
  })
  return changed ? updated : messages
}

export interface PreparedContinuedAgentRun {
  output: unknown[]
  context: {
    messages: AgentMessage[]
    displayStart: number
    archivedMessages: AgentMessage[]
    promptRecorded: true
    continuedFromResponseId: string
    initialModelTurns: number
    initialToolCalls: number
  }
  modelTurns: number
  toolCalls: number
}

/**
 * Builds the checkpoint and seeded output for continuing a failed or stopped agent response.
 * Returns null when the response has no completed agent-loop progress to resume from.
 */
export function prepareContinuedAgentRun(input: {
  sourceResponseId: string
  context: unknown
  output: readonly unknown[]
  now?: number
}): PreparedContinuedAgentRun | null {
  const messages = messagesFromAgentContext(input.context)
  if (!messages.length) return null
  const display = agentRunDisplayState(input.context)
  const displayStart = Math.min(display.displayStart ?? 0, messages.length)
  const trimmed = [...messages]
  while (trimmed.length > 0) {
    const tail = trimmed.at(-1)
    if (tail?.role === 'assistant' && (tail.stopReason === 'error' || tail.stopReason === 'aborted')) {
      trimmed.pop()
      continue
    }
    break
  }
  if (!resumedRunContinues({ promptRecorded: display.promptRecorded }, trimmed.length, displayStart)) return null
  const hasProgress = display.archivedMessages.some((message) => message.role === 'assistant')
    || trimmed.slice(displayStart).some((message) => (
      message.role === 'assistant' && message.stopReason !== 'error' && message.stopReason !== 'aborted'
    ))
  if (!hasProgress) return null

  const toolItems = new Map<string, { tool: string; status: string; output: string }>(
    input.output.flatMap((raw) => {
      const item = raw as { id?: unknown; type?: unknown; tool?: unknown; status?: unknown; output?: unknown } | null
      if (item?.type !== 'pulpo_tool' || typeof item.id !== 'string' || typeof item.tool !== 'string') return []
      return [[item.id, { tool: item.tool, status: String(item.status ?? ''), output: String(item.output ?? '') }] as const]
    }),
  )
  const resumable = resumableAgentMessages(trimmed, input.now ?? Date.now(), toolItems)
  if (!resumable.continues) return null

  const preparedMessages = annotateLimitFailedToolResults(resumable.messages)
  const interruptedIds = new Set(resumable.interruptedToolCalls.map((call) => call.id))
  const seededOutput = seedContinuedAgentOutput(input.output).map((raw) => {
    if (!raw || typeof raw !== 'object') return raw
    const item = raw as { type?: unknown; id?: unknown }
    if (item.type === 'pulpo_tool' && typeof item.id === 'string' && interruptedIds.has(item.id)) {
      return { ...item, status: 'failed', isError: true, output: INTERRUPTED_TOOL_RESULT_TEXT }
    }
    return raw
  })

  const priorModelTurns = [...display.archivedMessages, ...preparedMessages.slice(displayStart)]
    .filter((message) => message.role === 'assistant').length
  const priorToolCalls = seededOutput.filter((raw) => Boolean(raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'pulpo_tool')).length

  return {
    output: seededOutput,
    context: {
      messages: preparedMessages,
      displayStart,
      archivedMessages: display.archivedMessages,
      promptRecorded: true,
      continuedFromResponseId: input.sourceResponseId,
      initialModelTurns: priorModelTurns,
      initialToolCalls: priorToolCalls,
    },
    modelTurns: priorModelTurns,
    toolCalls: priorToolCalls,
  }
}
