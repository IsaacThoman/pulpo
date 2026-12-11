import type { AssistantMessage, Message, UserMessage } from '@earendil-works/pi-ai'
import { isSummaryText, renderCompactedHead, summaryMessageText } from './prompt.js'
import { selectRetainedUserMessages, type RetainedUserMessage } from './retained-user-messages.js'
import { estimatePiMessageTokens } from './tokens.js'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** Text of any user message, summaries included; parts joined with '' like Codex, images dropped. */
function piUserContentText(message: unknown): string | undefined {
  if (!isRecord(message) || message.role !== 'user') return undefined
  const { content } = message
  return typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? part.text : '').join('')
      : ''
}

/** Text of a real user message; parts joined with '' like Codex, images dropped. */
export function piUserMessageText(message: unknown): string | undefined {
  const text = piUserContentText(message)
  if (!text?.trim() || isSummaryText(text)) return undefined
  return text
}

export function piUserTextMessage(text: string, timestamp = Date.now()): UserMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp }
}

export function piSummaryMessage(summary: string, timestamp = Date.now()): UserMessage {
  return piUserTextMessage(summaryMessageText(summary), timestamp)
}

/** Codex replacement history: retained user messages followed by the summary. */
export function buildCompactedPiHistory(
  messages: readonly unknown[],
  summary: string,
  retainedUserTokens: number,
): { messages: Message[]; retained: RetainedUserMessage[] } {
  const texts = messages.flatMap((message) => {
    const text = piUserMessageText(message)
    return text === undefined ? [] : [text]
  })
  const retained = selectRetainedUserMessages(texts, retainedUserTokens)
  const timestamp = Date.now()
  return {
    messages: [...retained.map((message) => piUserTextMessage(message.text, timestamp)), piSummaryMessage(summary, timestamp)],
    retained,
  }
}

/** Wire form of a history for models not trained on Codex's bare compacted head; see compactedContextText. */
export function renderCompactedPiHistory(messages: readonly Message[]): Message[] {
  return renderCompactedHead(messages, {
    userText: piUserContentText,
    message: (text, summary) => piUserTextMessage(text, summary.timestamp),
  })
}

const toolCallIds = (message: AssistantMessage) =>
  message.content.flatMap((part) => part.type === 'toolCall' ? [part.id] : [])

/** Remove a tool call whose result was dropped; assistant messages left empty go too. */
function withoutToolCall(messages: Message[], callId: string): Message[] {
  return messages.flatMap((message): Message[] => {
    if (message.role !== 'assistant' || !toolCallIds(message).includes(callId)) return [message]
    const content = message.content.filter((part) => part.type !== 'toolCall' || part.id !== callId)
    return content.length ? [{ ...message, content }] : []
  })
}

function withoutOrphanToolResults(messages: Message[]): Message[] {
  // Plain loops: trimming runs this once per dropped unit over the whole history.
  const callIds = new Set<string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const part of message.content) if (part.type === 'toolCall') callIds.add(part.id)
  }
  return messages.filter((message) => message.role !== 'toolResult' || callIds.has(message.toolCallId))
}

/**
 * Codex remove_first_item for pi messages. A leading user message is kept so the
 * history still opens with the user, and goes last so an oversized one can still
 * be compacted. Undefined only for an empty history.
 */
export function dropOldestPiUnit(messages: readonly Message[]): Message[] | undefined {
  const start = messages[0]?.role === 'user' && messages.length > 1 ? 1 : 0
  const target = messages[start]
  if (!target) return undefined
  let next = messages.filter((_, index) => index !== start)
  const ids = target.role === 'assistant' ? new Set(toolCallIds(target)) : undefined
  if (ids?.size) {
    // Results answering this message follow it, up to the next assistant message.
    const nextAssistant = next.findIndex((message, index) => index >= start && message.role === 'assistant')
    const end = nextAssistant === -1 ? next.length : nextAssistant
    next = next.filter((message, index) => !(index >= start && index < end && message.role === 'toolResult' && ids.has(message.toolCallId)))
  } else if (target.role === 'toolResult') {
    next = withoutToolCall(next, target.toolCallId)
  }
  return withoutOrphanToolResults(next)
}

/**
 * O(N) indexed equivalent of repeatedly applying `dropOldestPiUnit` until
 * `fixedTokens + sum(estimatePiMessageTokens(m)) <= limit`.
 * Preserves leading-user pinning, toolCall/toolResult pairing, empty assistant removal,
 * and orphan toolResult cleanup identically to `trimHistoryToTokenLimit(..., dropOldestPiUnit)`.
 */
export function trimPiHistoryToTokenLimit(options: {
  history: Message[]
  fixedTokens: number
  limit: number
}): { history: Message[]; dropped: number; fits: boolean } {
  const { history, fixedTokens, limit } = options
  const n = history.length
  const costs = new Float64Array(n)
  let totalTokens = fixedTokens
  for (let i = 0; i < n; i += 1) {
    const cost = estimatePiMessageTokens(history[i])
    costs[i] = cost
    totalTokens += cost
  }
  if (totalTokens <= limit) return { history, dropped: 0, fits: true }
  if (n === 0) return { history, dropped: 0, fits: false }

  const items: Message[] = history.slice()
  const deleted = new Uint8Array(n)
  const callIdCount = new Map<string, number>()
  const assistantIndicesByCallId = new Map<string, number[]>()
  const resultIndicesByCallId = new Map<string, number[]>()

  for (let i = 0; i < n; i += 1) {
    const message = items[i]!
    if (message.role === 'assistant') {
      const seenInMsg = new Set<string>()
      for (const part of message.content) {
        if (part.type !== 'toolCall') continue
        callIdCount.set(part.id, (callIdCount.get(part.id) ?? 0) + 1)
        if (!seenInMsg.has(part.id)) {
          seenInMsg.add(part.id)
          const list = assistantIndicesByCallId.get(part.id)
          if (list) list.push(i)
          else assistantIndicesByCallId.set(part.id, [i])
        }
      }
    } else if (message.role === 'toolResult') {
      const list = resultIndicesByCallId.get(message.toolCallId)
      if (list) list.push(i)
      else resultIndicesByCallId.set(message.toolCallId, [i])
    }
  }

  // Tool results with no matching toolCall anywhere in the original history are dropped on the first trim step.
  const initialOrphans: number[] = []
  for (const [callId, indices] of resultIndicesByCallId) {
    if (!callIdCount.has(callId)) {
      for (const idx of indices) initialOrphans.push(idx)
    }
  }

  let aliveCount = n
  let firstAlive = 0
  let secondAlive = n > 1 ? 1 : n
  let dropped = 0

  const removeIndex = (index: number) => {
    if (deleted[index]) return
    deleted[index] = 1
    aliveCount -= 1
    totalTokens -= costs[index]!
  }

  const syncPointers = () => {
    while (firstAlive < n && deleted[firstAlive]) firstAlive += 1
    if (secondAlive <= firstAlive) secondAlive = firstAlive + 1
    while (secondAlive < n && deleted[secondAlive]) secondAlive += 1
  }

  const removeResultsForCallId = (callId: string) => {
    const indices = resultIndicesByCallId.get(callId)
    if (!indices) return
    for (const idx of indices) removeIndex(idx)
  }

  while (totalTokens > limit && aliveCount > 0) {
    syncPointers()
    const startIdx = aliveCount > 1 && items[firstAlive]!.role === 'user' ? secondAlive : firstAlive
    if (startIdx >= n) break
    const target = items[startIdx]!
    removeIndex(startIdx)

    if (target.role === 'assistant') {
      const ids = new Set<string>()
      for (const part of target.content) {
        if (part.type !== 'toolCall') continue
        ids.add(part.id)
        const remaining = (callIdCount.get(part.id) ?? 0) - 1
        if (remaining <= 0) callIdCount.delete(part.id)
        else callIdCount.set(part.id, remaining)
      }
      if (ids.size) {
        let nextAssistantIdx: number | undefined
        for (const callId of ids) {
          if (!callIdCount.has(callId)) {
            removeResultsForCallId(callId)
          } else {
            // Rare duplicate callId still exists on another assistant message: only drop results before the next assistant message.
            if (nextAssistantIdx === undefined) {
              nextAssistantIdx = n
              for (let j = startIdx + 1; j < n; j += 1) {
                if (!deleted[j] && items[j]!.role === 'assistant') {
                  nextAssistantIdx = j
                  break
                }
              }
            }
            const indices = resultIndicesByCallId.get(callId)
            if (indices) {
              for (const idx of indices) {
                if (idx > startIdx && idx < nextAssistantIdx) removeIndex(idx)
              }
            }
          }
        }
      }
    } else if (target.role === 'toolResult') {
      const callId = target.toolCallId
      const assistantIndices = assistantIndicesByCallId.get(callId)
      if (assistantIndices) {
        for (const idx of assistantIndices) {
          if (deleted[idx]) continue
          const msg = items[idx] as AssistantMessage
          let removedCount = 0
          for (const part of msg.content) {
            if (part.type === 'toolCall' && part.id === callId) removedCount += 1
          }
          if (removedCount === 0) continue
          const newContent = msg.content.filter((part) => part.type !== 'toolCall' || part.id !== callId)
          if (newContent.length === 0) {
            removeIndex(idx)
          } else {
            const updated: AssistantMessage = { ...msg, content: newContent }
            items[idx] = updated
            const newCost = estimatePiMessageTokens(updated)
            totalTokens += newCost - costs[idx]!
            costs[idx] = newCost
          }
        }
        callIdCount.delete(callId)
        removeResultsForCallId(callId)
      }
    }

    if (dropped === 0 && initialOrphans.length) {
      for (const idx of initialOrphans) removeIndex(idx)
    }
    dropped += 1
  }

  const remaining: Message[] = []
  for (let i = 0; i < n; i += 1) {
    if (!deleted[i]) remaining.push(items[i]!)
  }
  return { history: remaining, dropped, fits: totalTokens <= limit }
}
