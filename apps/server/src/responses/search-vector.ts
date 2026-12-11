import { sql } from 'drizzle-orm'
import type { CompactionItem } from '@pulpo/contracts'
import { USER_MESSAGES_STRATEGY } from '../compaction/checkpoint.js'
import { responseInputText } from '../messages/input.js'
import { assistantOutputText } from './output-text.js'

/** Bounded so PostgreSQL tsvector never exceeds its 1 MiB hard limit. */
const MAX_SEARCH_TEXT_CHARS = 200_000

function stripNullBytes(value: string): string {
  return value.includes('\u0000') ? value.replaceAll('\u0000', ' ') : value
}

/** Extract plain user + assistant text from response payloads for GIN-indexed full-text search. */
export function extractResponseSearchText(input: unknown, output: unknown): string {
  const parts: string[] = []
  const userText = responseInputText(input).trim()
  if (userText) parts.push(userText)
  const replyText = assistantOutputText(output).trim()
  if (replyText) parts.push(replyText)
  const combined = stripNullBytes(parts.join('\n'))
  return combined.length > MAX_SEARCH_TEXT_CHARS ? combined.slice(0, MAX_SEARCH_TEXT_CHARS) : combined
}

/** SQL expression computing the PostgreSQL tsvector for a response's searchable plain text. */
export function responseSearchVectorSql(input: unknown, output: unknown) {
  return sql<string>`to_tsvector('simple', ${extractResponseSearchText(input, output)})`
}

export type ResponseCompactionStrategy = 'none' | 'user_messages' | 'legacy' | 'agent_user_messages'

/**
 * Lightweight inline metadata summarizing compaction checkpoints in `responses.output`
 * so recursive CTE lineage walks never decompress TOASTed `output` columns.
 */
export function responseCompactionStrategy(output: unknown, agentMode: boolean): ResponseCompactionStrategy {
  if (!Array.isArray(output)) return 'none'
  let hasPreResponseUserMessages = false
  let hasPreResponseLegacy = false
  let hasAnyUserMessages = false
  for (const raw of output) {
    const item = raw as Partial<CompactionItem> | null
    if (item?.type !== 'pulpo_compaction' || item.status !== 'completed') continue
    if (item.strategy === USER_MESSAGES_STRATEGY) hasAnyUserMessages = true
    if (!agentMode && item.phase === 'pre_response' && typeof item.summary === 'string') {
      if (item.strategy === USER_MESSAGES_STRATEGY) hasPreResponseUserMessages = true
      else hasPreResponseLegacy = true
    }
  }
  if (hasPreResponseUserMessages) return 'user_messages'
  if (hasPreResponseLegacy) return 'legacy'
  if (hasAnyUserMessages) return 'agent_user_messages'
  return 'none'
}
