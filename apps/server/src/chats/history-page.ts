import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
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

export const publicResponseStubColumns = {
  id: responses.id,
  parentResponseId: responses.parentResponseId,
  previousResponseId: responses.previousResponseId,
  userMessageId: responses.userMessageId,
  modelId: responses.modelId,
  actualModelId: responses.actualModelId,
  status: responses.status,
  lastSequence: responses.lastSequence,
  requestReceivedAt: responses.requestReceivedAt,
  firstReplyTextAt: responses.firstReplyTextAt,
  createdAt: responses.createdAt,
  completedAt: responses.completedAt,
  updatedAt: responses.updatedAt,
  agentMode: responses.agentMode,
  computer: responses.computer,
  metadata: sql<Record<string, string> | null>`case when ${responses.modelId} = ${UNKNOWN_MODEL_ID} then ${responses.metadata} else null end`,
  // Only legacy turns without userMessageId need their input body to compute sibling branch groups.
  legacyInput: sql<unknown>`case when ${responses.userMessageId} is null then ${responses.input} else null end`,
} as const

export function normalizePublicResponseRow<T extends { metadata: unknown }>(row: T): Omit<T, 'metadata'> & { metadata: Record<string, string> | null } {
  const metadata = typeof row.metadata === 'string'
    ? JSON.parse(row.metadata) as Record<string, string>
    : (row.metadata as Record<string, string> | null)
  return { ...row, metadata }
}

/** Decode legacy sibling input only when userMessageId is null; modern turns avoid JSON.parse('[]'). */
export function normalizeSiblingInput(userMessageId: string | null, rawInput: unknown): unknown {
  if (userMessageId !== null) return []
  return typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput
}

/**
 * Load all turns for a chat with full input/output/usage/error fetched ONLY for the active lineage,
 * avoiding TOAST reads and JSON decoding for inactive stub turns.
 */
export async function loadActiveScopedChatTurns(chatId: string, activeLeafId: string | null): Promise<{
  allTurns: PublicResponseRow[]
  activeIds: string[]
  usageCostsByResponseId: Map<string, { costMicros: number; inferenceReferenceCostMicros: number; subscriptionCoveredMicros: number }>
}> {
  const stubRows = await db.select(publicResponseStubColumns)
    .from(responses)
    .where(and(eq(responses.chatId, chatId), isNull(responses.deletedAt)))
    .orderBy(asc(responses.createdAt), asc(responses.id))
  if (!stubRows.length) return { allTurns: [], activeIds: [], usageCostsByResponseId: new Map() }
  const effectiveLeafId = activeLeafId ?? stubRows.at(-1)?.id ?? null
  const activeIds = lineageFromLeaf(
    stubRows.map((row) => ({ id: row.id, parentResponseId: row.parentResponseId, input: [] })),
    effectiveLeafId,
  ).map((row) => row.id)
  const [activePayloads, costRows] = activeIds.length
    ? await Promise.all([
      db.select({
        id: responses.id,
        input: responses.input,
        output: responses.output,
        presetSelections: responses.presetSelections,
        usage: responses.usage,
        error: responses.error,
      }).from(responses)
        .where(and(eq(responses.chatId, chatId), inArray(responses.id, activeIds), isNull(responses.deletedAt))),
      db.select({
        responseId: usageEvents.responseId,
        costMicros: usageEvents.costMicros,
        inferenceReferenceCostMicros: usageEvents.inferenceReferenceCostMicros,
        subscriptionCoveredMicros: sql<number>`${usageEvents.weeklyCostMicros} + ${usageEvents.sharedCostMicros} + ${usageEvents.customCostMicros}`,
      }).from(usageEvents).where(inArray(usageEvents.responseId, activeIds)),
    ])
    : [[], []]
  const payloadById = new Map(activePayloads.map((row) => [row.id, row]))
  const allTurns: PublicResponseRow[] = stubRows.map((row) => {
    const { legacyInput, ...rest } = normalizePublicResponseRow(row)
    const active = payloadById.get(row.id)
    if (active) {
      return {
        ...rest,
        input: active.input,
        output: active.output,
        presetSelections: active.presetSelections,
        usage: active.usage,
        error: active.error,
      }
    }
    return {
      ...rest,
      input: normalizeSiblingInput(row.userMessageId, legacyInput),
      output: [],
      presetSelections: {},
      usage: null,
      error: null,
    }
  })
  const usageCostsByResponseId = new Map(costRows.flatMap((row) => (
    row.responseId ? [[row.responseId, {
      costMicros: Number(row.costMicros),
      inferenceReferenceCostMicros: Number(row.inferenceReferenceCostMicros),
      subscriptionCoveredMicros: Number(row.subscriptionCoveredMicros),
    }] as const] : []
  )))
  return { allTurns, activeIds, usageCostsByResponseId }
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

/**
 * Read lightweight `(id, parentResponseId)` topology via covering `responses_chat_lineage_active_idx`
 * (pure Index Only Scan in PostgreSQL), walk the active lineage in O(N) without quadratic SQL path
 * arrays, then fetch bodies and siblings only for the requested page slice.
 */
export async function loadHistoryPage(chatId: string, userId: string, leafId: string | null, limit: number, before?: string, maxBytes?: number) {
  const [topologyRows, newestLeaf] = await Promise.all([
    db.select({ id: responses.id, parentResponseId: responses.parentResponseId })
      .from(responses)
      .where(and(eq(responses.chatId, chatId), eq(responses.userId, userId), isNull(responses.deletedAt))),
    leafId === null
      ? db.select({ id: responses.id })
        .from(responses)
        .where(and(eq(responses.chatId, chatId), eq(responses.userId, userId), isNull(responses.deletedAt)))
        .orderBy(desc(responses.createdAt), desc(responses.id))
        .limit(1)
      : Promise.resolve([]),
  ])

  const effectiveLeafId = leafId ?? newestLeaf[0]?.id ?? null
  const lineage = lineageFromLeaf(
    topologyRows.map((row) => ({ id: row.id, parentResponseId: row.parentResponseId, input: [] })),
    effectiveLeafId,
  )
  const end = before ? lineage.findIndex((turn) => turn.id === before) : lineage.length
  if (end < 0) throw new AppError(409, 'history_changed', 'The conversation branch changed. Reload its history.')
  const start = Math.max(0, end - limit)
  const pageTurns = lineage.slice(start, end)
  const baseHistory = {
    offset: start,
    hasMore: start > 0,
    before: lineage[start]?.id ?? null,
    leafId: lineage.at(-1)?.id ?? null,
  }
  const ids = pageTurns.map((turn) => turn.id)
  if (!ids.length) {
    return { history: baseHistory, attachments: [], responses: [] }
  }

  const nonNullParentIds = [...new Set(pageTurns.map((turn) => turn.parentResponseId).filter((pid): pid is string => pid !== null))]
  const hasRootTurn = pageTurns.some((turn) => turn.parentResponseId === null)
  const parentFilter = hasRootTurn && nonNullParentIds.length
    ? or(isNull(responses.parentResponseId), inArray(responses.parentResponseId, nonNullParentIds))
    : hasRootTurn
      ? isNull(responses.parentResponseId)
      : inArray(responses.parentResponseId, nonNullParentIds)

  const [rawRows, costs, rawSiblings] = await Promise.all([
    db.select(publicResponseColumns).from(responses)
      .where(and(inArray(responses.id, ids), eq(responses.chatId, chatId), isNull(responses.deletedAt)))
      .orderBy(asc(responses.createdAt), asc(responses.id)),
    db.select({
      responseId: usageEvents.responseId,
      costMicros: usageEvents.costMicros,
      inferenceReferenceCostMicros: usageEvents.inferenceReferenceCostMicros,
      subscriptionCoveredMicros: sql<number>`${usageEvents.weeklyCostMicros} + ${usageEvents.sharedCostMicros} + ${usageEvents.customCostMicros}`,
    }).from(usageEvents).where(inArray(usageEvents.responseId, ids)),
    // Uses responses_chat_parent_active_idx to read siblings only for the page's distinct parentResponseIds.
    db.select({
      id: responses.id,
      parentResponseId: responses.parentResponseId,
      userMessageId: responses.userMessageId,
      input: sql<unknown>`case when ${responses.userMessageId} is null then ${responses.input} else null end`,
    }).from(responses).where(and(
      eq(responses.chatId, chatId),
      eq(responses.userId, userId),
      isNull(responses.deletedAt),
      parentFilter,
    )).orderBy(asc(responses.createdAt), asc(responses.id)),
  ])
  const rows: PublicResponseRow[] = rawRows.map(normalizePublicResponseRow)
  // A concurrent deletion must not splice disconnected history into a cached branch.
  if (rows.length !== ids.length) throw new AppError(409, 'history_changed', 'The conversation changed. Reload its history.')
  const byResponse = new Map(costs.map(row => [row.responseId, { costMicros: Number(row.costMicros),
    inferenceReferenceCostMicros: Number(row.inferenceReferenceCostMicros), subscriptionCoveredMicros: Number(row.subscriptionCoveredMicros) }]))
  const siblings: BranchTurn[] = rawSiblings.map((turn) => ({
    id: turn.id,
    parentResponseId: turn.parentResponseId,
    userMessageId: turn.userMessageId,
    input: normalizeSiblingInput(turn.userMessageId, turn.input),
  }))
  const metadata = branchMetadataIndex(siblings)
  const byId = new Map(rows.map(row => [row.id, row]))
  let selectedIds = ids
  let publicResponses = ids.map(id => {
    const row = byId.get(id)!
    return toPublicChatResponse(row, rows, { compact: true, branches: metadata(row), usageCost: byResponse.get(row.id) })
  })
  let history = baseHistory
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
      const nextOffset = baseHistory.offset + startIndex
      history = {
        offset: nextOffset,
        hasMore: nextOffset > 0,
        before: selectedIds[0] ?? null,
        leafId: baseHistory.leafId,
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
