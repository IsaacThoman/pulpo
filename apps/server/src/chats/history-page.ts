import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { z } from 'zod'
import { UNKNOWN_MODEL_ID } from '@pulpo/contracts'
import { db } from '../database/client.js'
import { attachments, responses, usageEvents } from '../database/schema.js'
import { branchMetadataIndex, lineageFromLeaf, type BranchTurn } from '../messages/branching.js'
import { responseAttachmentIds } from '../messages/input.js'
import { AppError } from '../lib/errors.js'
import { toPublicChatResponse, type PublicResponseRow } from './public.js'

export const historyPageQuery = z.object({
  historyLimit: z.coerce.number().int().min(1).max(1000),
  before: z.uuid().optional(),
  maxBytes: z.coerce.number().int().min(1_024).max(50_000_000).optional(),
})

export const publicResponseColumns = {
  id: responses.id,
  parentResponseId: responses.parentResponseId,
  previousResponseId: responses.previousResponseId,
  userMessageId: responses.userMessageId,
  modelId: responses.modelId,
  actualModelId: responses.actualModelId,
  status: responses.status,
  input: responses.input,
  output: responses.output,
  presetSelections: responses.presetSelections,
  usage: responses.usage,
  error: responses.error,
  lastSequence: responses.lastSequence,
  requestReceivedAt: responses.requestReceivedAt,
  firstReplyTextAt: responses.firstReplyTextAt,
  createdAt: responses.createdAt,
  completedAt: responses.completedAt,
  updatedAt: responses.updatedAt,
  agentMode: responses.agentMode,
  computer: responses.computer,
  // Only unknown/imported models read metadata.importedModelId; avoid parsing metadata for normal turns.
  metadata: sql<Record<string, string> | null>`case when ${responses.modelId} = ${UNKNOWN_MODEL_ID} then ${responses.metadata} else null end`,
} as const

export function normalizePublicResponseRow<T extends { metadata: unknown }>(row: T): Omit<T, 'metadata'> & { metadata: Record<string, string> | null } {
  const metadata = typeof row.metadata === 'string'
    ? JSON.parse(row.metadata) as Record<string, string>
    : (row.metadata as Record<string, string> | null)
  return { ...row, metadata }
}

export function selectHistoryPage<T extends BranchTurn>(turns: T[], leafId: string | null, limit: number, before?: string) {
  const lineage = lineageFromLeaf(turns, leafId ?? turns.at(-1)?.id ?? null)
  const end = before ? lineage.findIndex(turn => turn.id === before) : lineage.length
  if (end < 0) throw new AppError(409, 'history_changed', 'The conversation branch changed. Reload its history.')
  const start = Math.max(0, end - limit)
  return {
    turns: lineage.slice(start, end),
    history: { offset: start, hasMore: start > 0, before: lineage[start]?.id ?? null, leafId: lineage.at(-1)?.id ?? null },
  }
}

/** Only topology is read for older turns; response bodies/usage/attachments are bounded by the page. */
export async function loadHistoryPage(chatId: string, userId: string, leafId: string | null, limit: number, before?: string, maxBytes?: number) {
  const topology = await db.select({
    id: responses.id, parentResponseId: responses.parentResponseId, userMessageId: responses.userMessageId,
    // Legacy messages group by their original input; modern turns need no body to identify siblings.
    input: sql<unknown>`case when ${responses.userMessageId} is null then ${responses.input} else '[]' end`,
  }).from(responses).where(and(eq(responses.chatId, chatId), eq(responses.userId, userId), isNull(responses.deletedAt)))
    .orderBy(asc(responses.createdAt), asc(responses.id))
  const graph = topology.map(turn => ({ ...turn, input: typeof turn.input === 'string' ? JSON.parse(turn.input) : turn.input }))
  const page = selectHistoryPage(graph, leafId, limit, before)
  const ids = page.turns.map(turn => turn.id)
  const [rawRows, costs] = ids.length
    ? await Promise.all([
      db.select(publicResponseColumns).from(responses)
        .where(and(inArray(responses.id, ids), eq(responses.chatId, chatId), isNull(responses.deletedAt)))
        .orderBy(asc(responses.createdAt), asc(responses.id)),
      db.select({
        responseId: usageEvents.responseId,
        costMicros: usageEvents.costMicros,
        inferenceReferenceCostMicros: usageEvents.inferenceReferenceCostMicros,
        subscriptionCoveredMicros: sql<number>`${usageEvents.weeklyCostMicros} + ${usageEvents.sharedCostMicros} + ${usageEvents.customCostMicros}`,
      }).from(usageEvents).where(inArray(usageEvents.responseId, ids)),
    ])
    : [[], []]
  const rows: PublicResponseRow[] = rawRows.map(normalizePublicResponseRow)
  // A concurrent deletion must not splice disconnected history into a cached branch.
  if (rows.length !== ids.length) throw new AppError(409, 'history_changed', 'The conversation changed. Reload its history.')
  const byResponse = new Map(costs.map(row => [row.responseId, { costMicros: Number(row.costMicros),
    inferenceReferenceCostMicros: Number(row.inferenceReferenceCostMicros), subscriptionCoveredMicros: Number(row.subscriptionCoveredMicros) }]))
  const metadata = branchMetadataIndex(graph)
  const byId = new Map(rows.map(row => [row.id, row]))
  let selectedIds = ids
  let publicResponses = ids.map(id => {
    const row = byId.get(id)!
    return toPublicChatResponse(row, rows, { compact: true, branches: metadata(row), usageCost: byResponse.get(row.id) })
  })
  let history = page.history
  if (maxBytes !== undefined && publicResponses.length > 1) {
    // Trim from the oldest end until serialized size fits maxBytes, always retaining at least the newest turn.
    let keptBytes = 0
    let startIndex = publicResponses.length - 1
    for (let i = publicResponses.length - 1; i >= 0; i -= 1) {
      const size = Buffer.byteLength(JSON.stringify(publicResponses[i]))
      if (i < publicResponses.length - 1 && keptBytes + size > maxBytes) break
      keptBytes += size
      startIndex = i
    }
    if (startIndex > 0) {
      selectedIds = ids.slice(startIndex)
      publicResponses = publicResponses.slice(startIndex)
      const nextOffset = page.history.offset + startIndex
      history = {
        offset: nextOffset,
        hasMore: nextOffset > 0,
        before: selectedIds[0] ?? null,
        leafId: page.history.leafId,
      }
    }
  }
  const selectedRows = selectedIds.map(id => byId.get(id)!)
  const attachmentIds = [...new Set(selectedRows.flatMap(row => responseAttachmentIds(row.input)))]
  const attachmentRows = attachmentIds.length ? await db.select({ id: attachments.id, originalName: attachments.originalName,
    mimeType: attachments.mimeType, sizeBytes: attachments.sizeBytes,
  }).from(attachments).where(and(eq(attachments.userId, userId), eq(attachments.status, 'ready'), inArray(attachments.id, attachmentIds))) : []
  return { history, attachments: attachmentRows, responses: publicResponses }
}
