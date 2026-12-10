import { isSummaryText, renderCompactedHead, summaryMessageText } from './prompt.js'
import { selectRetainedUserMessages, type RetainedUserMessage } from './retained-user-messages.js'
import { estimateResponsesItemTokens } from './tokens.js'

type UserTextItem = { role: 'user'; content: [{ type: 'input_text'; text: string }] }

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const itemType = (item: unknown) => isRecord(item) && typeof item.type === 'string' ? item.type : undefined

const isUserMessage = (item: unknown) =>
  isRecord(item) && item.role === 'user' && (item.type === undefined || item.type === 'message')

/** Text of any user message, summaries included; input_text parts joined with '' like Codex. */
function responsesUserContentText(item: unknown): string | undefined {
  if (!isUserMessage(item)) return undefined
  const { content } = item as Record<string, unknown>
  return typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((part) => isRecord(part) && part.type === 'input_text' && typeof part.text === 'string' ? part.text : '').join('')
      : ''
}

/** Text of a real user message; input_text parts joined with '' like Codex. */
export function responsesUserText(item: unknown): string | undefined {
  const text = responsesUserContentText(item)
  if (!text?.trim() || isSummaryText(text)) return undefined
  return text
}

export function responsesUserTextItem(text: string): UserTextItem {
  return { role: 'user', content: [{ type: 'input_text', text }] }
}

export function responsesSummaryItem(summary: string): UserTextItem {
  return responsesUserTextItem(summaryMessageText(summary))
}

/** Codex replacement history: retained user messages followed by the summary. */
export function buildCompactedResponsesHistory(
  items: readonly unknown[],
  summary: string,
  retainedUserTokens: number,
): { items: unknown[]; retained: RetainedUserMessage[] } {
  const texts = items.flatMap((item) => {
    const text = responsesUserText(item)
    return text === undefined ? [] : [text]
  })
  const retained = selectRetainedUserMessages(texts, retainedUserTokens)
  return {
    items: [...retained.map((message) => responsesUserTextItem(message.text)), responsesSummaryItem(summary)],
    retained,
  }
}

/** Wire form of a history for models not trained on Codex's bare compacted head; see compactedContextText. */
export function renderCompactedResponsesHistory(items: readonly unknown[]): unknown[] {
  return renderCompactedHead(items, {
    userText: responsesUserContentText,
    message: (text) => responsesUserTextItem(text),
  })
}

const CALL_TYPES = new Set(['function_call', 'custom_tool_call'])
const OUTPUT_TYPES = new Set(['function_call_output', 'custom_tool_call_output'])

function callId(item: unknown, types: ReadonlySet<string>): string | undefined {
  const type = itemType(item)
  if (!type || !types.has(type)) return undefined
  const id = (item as Record<string, unknown>).call_id
  return typeof id === 'string' ? id : undefined
}

/**
 * Codex remove_first_item for Responses items. A leading user message is kept
 * until it is the only item left. Undefined only for an empty history.
 */
export function dropOldestResponsesUnit(items: readonly unknown[]): unknown[] | undefined {
  if (!items.length) return undefined
  const start = isUserMessage(items[0]) && items.length > 1 ? 1 : 0
  // Reasoning items belong to the item that follows them.
  let end = start
  while (end < items.length && itemType(items[end]) === 'reasoning') end += 1
  if (end < items.length) end += 1
  const removed = items.slice(start, end)
  const removedCalls = new Set(removed.flatMap((item) => callId(item, CALL_TYPES) ?? []))
  const removedOutputs = new Set(removed.flatMap((item) => callId(item, OUTPUT_TYPES) ?? []))
  const kept = [...items.slice(0, start), ...items.slice(end)].filter((item) => {
    const output = callId(item, OUTPUT_TYPES)
    if (output !== undefined) return !removedCalls.has(output)
    const call = callId(item, CALL_TYPES)
    return call === undefined || !removedOutputs.has(call)
  })
  // Outputs whose call is gone would be rejected by the provider. A plain loop:
  // trimming runs this once per dropped unit over the whole history.
  const calls = new Set<string>()
  for (const item of kept) {
    const call = callId(item, CALL_TYPES)
    if (call !== undefined) calls.add(call)
  }
  return kept.filter((item) => {
    const output = callId(item, OUTPUT_TYPES)
    return output === undefined || calls.has(output)
  })
}

/**
 * O(N) indexed equivalent of repeatedly applying `dropOldestResponsesUnit` until
 * `fixedTokens + sum(estimateResponsesItemTokens(item)) <= limit`.
 * Preserves leading-user pinning, reasoning-group spans, call/output pairing,
 * and orphan output cleanup identically to `trimHistoryToTokenLimit(..., dropOldestResponsesUnit)`.
 */
export function trimResponsesHistoryToTokenLimit(options: {
  history: unknown[]
  fixedTokens: number
  limit: number
}): { history: unknown[]; dropped: number; fits: boolean } {
  const { history, fixedTokens, limit } = options
  const n = history.length
  const costs = new Float64Array(n)
  let totalTokens = fixedTokens
  for (let i = 0; i < n; i += 1) {
    const cost = estimateResponsesItemTokens(history[i])
    costs[i] = cost
    totalTokens += cost
  }
  if (totalTokens <= limit) return { history, dropped: 0, fits: true }
  if (n === 0) return { history, dropped: 0, fits: false }

  const deleted = new Uint8Array(n)
  const callIndicesById = new Map<string, number[]>()
  const outputIndicesById = new Map<string, number[]>()
  const itemCallId = new Array<string | undefined>(n)
  const itemOutputId = new Array<string | undefined>(n)
  const isReasoning = new Uint8Array(n)

  for (let i = 0; i < n; i += 1) {
    const item = history[i]
    if (itemType(item) === 'reasoning') isReasoning[i] = 1
    const cId = callId(item, CALL_TYPES)
    if (cId !== undefined) {
      itemCallId[i] = cId
      const list = callIndicesById.get(cId)
      if (list) list.push(i)
      else callIndicesById.set(cId, [i])
    } else {
      const oId = callId(item, OUTPUT_TYPES)
      if (oId !== undefined) {
        itemOutputId[i] = oId
        const list = outputIndicesById.get(oId)
        if (list) list.push(i)
        else outputIndicesById.set(oId, [i])
      }
    }
  }

  const initialOrphans: number[] = []
  for (const [id, indices] of outputIndicesById) {
    if (!callIndicesById.has(id)) {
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

  while (totalTokens > limit && aliveCount > 0) {
    syncPointers()
    const startIdx = aliveCount > 1 && isUserMessage(history[firstAlive]) ? secondAlive : firstAlive
    if (startIdx >= n) break

    // Collect leading reasoning run plus the item that follows it.
    const removedSpan: number[] = []
    let cursor = startIdx
    while (cursor < n) {
      if (deleted[cursor]) {
        cursor += 1
        continue
      }
      removedSpan.push(cursor)
      if (!isReasoning[cursor]) break
      cursor += 1
    }

    for (const idx of removedSpan) removeIndex(idx)
    for (const idx of removedSpan) {
      const cId = itemCallId[idx]
      if (cId !== undefined) {
        const outputs = outputIndicesById.get(cId)
        if (outputs) {
          for (const outIdx of outputs) removeIndex(outIdx)
        }
      }
      const oId = itemOutputId[idx]
      if (oId !== undefined) {
        const calls = callIndicesById.get(oId)
        if (calls) {
          for (const callIdx of calls) removeIndex(callIdx)
        }
        // Any remaining outputs for this call_id are now orphaned and removed.
        const outputs = outputIndicesById.get(oId)
        if (outputs) {
          for (const outIdx of outputs) removeIndex(outIdx)
        }
      }
    }

    if (dropped === 0 && initialOrphans.length) {
      for (const idx of initialOrphans) removeIndex(idx)
    }
    dropped += 1
  }

  const remaining: unknown[] = []
  for (let i = 0; i < n; i += 1) {
    if (!deleted[i]) remaining.push(history[i])
  }
  return { history: remaining, dropped, fits: totalTokens <= limit }
}
