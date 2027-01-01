import { setTimeout as delay } from 'node:timers/promises'
import { diagnosticFetch } from '../logging/diagnostic-fetch.js'
import { diagnosticContext, withDiagnosticContext, recordReconstructedDiagnostic } from '../logging/provider-diagnostics.js'
import { safeErrorMessage } from '../database/errors.js'
import { toFile } from 'openai'
import { isContextOverflow, type AssistantMessage, type Context, type Message } from '@earendil-works/pi-ai'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { CompactionItem, RecallItem, ResponseEvent, ResponseSnapshot, ResponseUsage } from '@pulpo/contracts'
import { db } from '../database/client.js'
import {
  chats,
  attachments,
  budgetReservations,
  models,
  providerConnections,
  responseContentParts,
  responseItems,
  responses,
  requestLogs,
  generationAttempts,
} from '../database/schema.js'
import { createUpstreamTextClient, type UpstreamTextClient } from '../upstream/client.js'
import { getConfig } from '../config.js'
import { newId } from '../lib/ids.js'
import { watchCancellation } from '../lib/cancellation.js'
import { accumulateStreamOutput, outputFromProviderSnapshot } from './stream-output.js'
import { isCancellationRequested, createResponseEventPublisher, publishSnapshot } from './events.js'
import { getActivePricing, releaseBudget, resizeBudgetReservation, retainBudgetReservation, settleBudget, type ActivePricing } from '../accounting/service.js'
import { lineageFromLeaf } from '../messages/branching.js'
import { toSnapshot } from './service.js'
import { parseResponseUsage } from './usage.js'
import { getBlobStore } from '../storage/index.js'
import { publishAdminUsage } from '../admin/usage-events.js'
import { redis } from '../redis.js'
import { processAgentGeneration } from '../agent/runner.js'
import { runPostResponseTasks, type PostResponseTaskResult } from './post-tasks.js'
import { EMPTY_USAGE, providerReportedCostMicros, trackBilledInternalModelCall } from './model-calls.js'
import { providerCacheRequestOptions, providerPromptCacheParameters } from './provider-cache.js'
import { createModelImageInterceptor, interceptOpenAIInputImages, type ModelImageInterceptor } from './image-ocr.js'
import { modelImageRendition, type ProviderImageOptions } from './model-image.js'
import { sanitizeOutputForClient } from './public-output.js'
import {
  canRetryOverflowWithCompaction,
  codexConversation,
  compactCodexConversation,
  compactResponsesConversation,
  preResponseCompactionItem,
  responsesConversation,
  summaryRequestParameters,
} from './compaction.js'
import { piUserTextMessage } from '../compaction/pi-history.js'
import { summaryMaxOutputTokens } from '../compaction/policy.js'
import { SUMMARIZATION_PROMPT } from '../compaction/prompt.js'
import { renderCompactedResponsesHistory, responsesUserTextItem } from '../compaction/responses-history.js'
import { hasUserMessagesCompaction, findLatestCheckpoint, isUserMessagesCheckpoint } from '../compaction/checkpoint.js'
import { responseCompactionStrategy, responseSearchVectorSql } from './search-vector.js'
import { CompactionError, CompactionOverflowError } from '../compaction/summarize.js'
import { temporaryChatIsExpired } from '../chats/temporary.js'
import { normalChatIsExpired } from '../chats/expiration.js'
import { resolveModelParameters } from './model-parameters.js'
import { backgroundRequestParameter, promptCacheKeyParameter, publicOutputTokenLimit, responseIncludeParameter, strippableUpstreamParameter, upstreamErrorDetails } from './upstream-request.js'
import { browserChatOutputError, generationOutputHasStarted } from './output-text.js'
import { firstTokenTimeout } from './first-token-timeout.js'
import { responseAttachmentIds, responseInputText } from '../messages/input.js'
import { recallDiagnostics } from './memory-context.js'
import { loadGenerationContext, responsePromptParts, type GenerationContext } from './generation-context.js'
import {
  ContextOverflowError,
  GenerationAttemptError,
  MAX_MODEL_CHAIN_LENGTH,
  canFallbackAfterGenerationError,
  classifyGenerationError,
  isContextOverflowError,
  completionTokensPerSecond,
  fallbackModelAttemptLimit,
  incompleteStreamAttemptLimit,
  isModelSticky,
  isSlowCompletion,
  markModelSticky,
  primaryModelAttemptLimit,
} from './fallback-policy.js'
import { codexEnabled, codexDisabledError } from '../codex/policy.js'
import { startCodexGeneration } from '../codex/generation-policy.js'
import { CODEX_PROVIDER_ID } from '../codex/constants.js'
import { codexErrorRequiresReauthentication, createCodexModels, markCodexReauthenticationRequired, redactedCodexError, safeCodexErrorMessage } from '../codex/credential-store.js'
import { codexInferenceReferenceCostMicros } from '../codex/reference-cost.js'
import { agentThinkingLevel } from '../agent/model-parameters.js'
import { calculateCostMicros, calculateRollingReservationMicros } from '../accounting/pricing.js'

type UpstreamEvent = { type: string; [key: string]: unknown }

function watchGenerationCancellation(responseId: string) {
  return watchCancellation(() => isCancellationRequested(responseId), 'Generation cancelled')
}

function normalizeUsage(usage: unknown): ResponseUsage {
  const value = (usage ?? {}) as {
    input_tokens?: number
    output_tokens?: number
    total_tokens?: number
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
    output_tokens_details?: { reasoning_tokens?: number }
  }
  return {
    inputTokens: value.input_tokens ?? 0,
    cachedInputTokens: value.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: value.input_tokens_details?.cache_write_tokens ?? 0,
    outputTokens: value.output_tokens ?? 0,
    reasoningTokens: value.output_tokens_details?.reasoning_tokens ?? 0,
    totalTokens: value.total_tokens ?? (value.input_tokens ?? 0) + (value.output_tokens ?? 0),
  }
}

async function settleWithSidecars(input: {
  responseId: string
  usage: ResponseUsage | null | undefined
  latencyMs: number
  providerCostMicros?: number
  additionalCostMicros: number
  inferenceReferenceCostMicros?: number
}): Promise<number> {
  const hasGeneration = Boolean(input.usage && input.usage.totalTokens > 0)
  if (!hasGeneration && input.additionalCostMicros <= 0) {
    await releaseBudget(input.responseId)
    return 0
  }
  return settleBudget({
    responseId: input.responseId,
    usage: input.usage ?? EMPTY_USAGE,
    latencyMs: input.latencyMs,
    costMicrosOverride: hasGeneration ? input.providerCostMicros : 0,
    additionalCostMicros: input.additionalCostMicros,
    inferenceReferenceCostMicros: input.inferenceReferenceCostMicros,
  })
}

/**
 * A completed answer stays completed: billing problems after that point are
 * logged for reconciliation instead of failing the response.
 */
async function settleCompletedResponse(input: Parameters<typeof settleWithSidecars>[0]): Promise<void> {
  try {
    await settleWithSidecars(input)
  } catch (error) {
    console.error(JSON.stringify({ level: 'error', service: 'pulpo-worker', event: 'billing.settlement_failed', responseId: input.responseId, additionalCostMicros: input.additionalCostMicros, error: safeErrorMessage(error) }))
  }
}

async function persistItems(responseId: string, output: unknown[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(responseItems).where(eq(responseItems.responseId, responseId))
    if (!output.length) return
    const itemRows: Array<typeof responseItems.$inferInsert> = []
    const partRows: Array<typeof responseContentParts.$inferInsert> = []
    for (const [position, raw] of output.entries()) {
      const item = raw as { id?: string; type?: string; role?: string; status?: string; content?: unknown[] }
      const itemId = newId()
      itemRows.push({
        id: itemId,
        responseId,
        upstreamItemId: item.id,
        type: item.type ?? 'unknown',
        role: item.role,
        status: item.status,
        position,
        payload: raw,
      })
      if (Array.isArray(item.content)) {
        for (const [partPosition, part] of item.content.entries()) {
          const typedPart = part as { type?: string }
          partRows.push({
            id: newId(),
            responseItemId: itemId,
            type: typedPart.type ?? 'unknown',
            position: partPosition,
            payload: part,
          })
        }
      }
    }
    if (itemRows.length) await tx.insert(responseItems).values(itemRows)
    if (partRows.length) await tx.insert(responseContentParts).values(partRows)
  })
}

async function prepareInputFiles(client: UpstreamTextClient, userId: string, input: unknown[], model: typeof models.$inferSelect, interceptor: ModelImageInterceptor, provider: ProviderImageOptions): Promise<unknown[]> {
  const normalizedInput = await interceptOpenAIInputImages(input, model, interceptor, provider)
  const attachmentIds = new Set<string>()
  for (const item of normalizedInput) {
    const typed = item as { content?: unknown[] }
    if (!Array.isArray(typed.content)) continue
    for (const part of typed.content) {
      const filePart = part as { type?: string; attachment_id?: string }
      if (filePart.type === 'input_file' && filePart.attachment_id) attachmentIds.add(filePart.attachment_id)
    }
  }
  if (!attachmentIds.size) return normalizedInput
  const ids = [...attachmentIds]
  const attachmentRows = await db.select().from(attachments).where(and(
    inArray(attachments.id, ids),
    eq(attachments.userId, userId),
  ))
  const attachmentById = new Map(attachmentRows.map((row) => [row.id, row]))
  for (const id of ids) {
    const row = attachmentById.get(id)
    if (!row || row.status !== 'ready') throw new Error('Attachment is unavailable')
  }
  // Only fetch blobs for attachments that actually need bytes (images, inline non-Responses files, or unuploaded OpenAI files).
  const blobStore = getBlobStore()
  const blobsToFetch = attachmentRows.filter((row) => row.mimeType.startsWith('image/') || !client.openai || !row.openaiFileId)
  const bytesByAttachmentId = new Map(await Promise.all(
    blobsToFetch.map(async (row) => [row.id, await blobStore.get(row.objectKey)] as const),
  ))
  const prepared: unknown[] = []
  for (const item of normalizedInput) {
    const typed = item as { content?: unknown[] }
    if (!Array.isArray(typed.content)) {
      prepared.push(item)
      continue
    }
    const content: unknown[] = []
    for (const part of typed.content) {
      const filePart = part as { type?: string; attachment_id?: string }
      if (filePart.type !== 'input_file' || !filePart.attachment_id) {
        content.push(part)
        continue
      }
      const attachment = attachmentById.get(filePart.attachment_id)!
      if (attachment.mimeType.startsWith('image/')) {
        const bytes = bytesByAttachmentId.get(attachment.id)!
        const rendition = await modelImageRendition(bytes, attachment.mimeType, attachment.checksum)
        const text = await interceptor.intercept(model, { data: rendition.data, mimeType: rendition.mimeType, label: attachment.originalName, attachmentId: attachment.id, sourceChecksum: attachment.checksum })
        const outgoing = text === null ? await modelImageRendition(bytes, attachment.mimeType, attachment.checksum, provider) : rendition
        const dataUrl = `data:${outgoing.mimeType};base64,${outgoing.data.toString('base64')}`
        content.push(text === null ? { type: 'input_image', image_url: dataUrl } : { type: 'input_text', text })
        continue
      }
      // Only Responses providers host uploaded files; other protocols take the bytes inline.
      if (!client.openai) {
        const bytes = bytesByAttachmentId.get(attachment.id)!
        content.push({ type: 'input_file', filename: attachment.originalName, file_data: `data:${attachment.mimeType};base64,${Buffer.from(bytes).toString('base64')}` })
        continue
      }
      let fileId = attachment.openaiFileId
      if (!fileId) {
        const bytes = bytesByAttachmentId.get(attachment.id)!
        const uploaded = await client.openai.files.create({
          file: await toFile(bytes, attachment.originalName, { type: attachment.mimeType }),
          purpose: 'user_data',
        })
        fileId = uploaded.id
        attachment.openaiFileId = fileId
        await db.update(attachments).set({ openaiFileId: fileId, updatedAt: new Date() }).where(and(
          eq(attachments.id, attachment.id),
          eq(attachments.userId, userId),
        ))
      }
      content.push({ type: 'input_file', file_id: fileId })
    }
    prepared.push({ ...typed, content })
  }
  return prepared
}

/** Collapse inlined `file_data` to a reference so budget estimates match Responses file ids. */
function inlineFilesAsReferences(input: unknown[]): unknown[] {
  return input.map((item) => {
    const content = (item as { content?: unknown }).content
    if (!Array.isArray(content)) return item
    return { ...(item as object), content: content.map((part) => {
      const value = part as { type?: string; file_data?: string; filename?: string }
      return value.type === 'input_file' && typeof value.file_data === 'string' ? { type: 'input_file', filename: value.filename } : part
    }) }
  })
}

function buildSnapshotFromState(input: {
  response: Pick<typeof responses.$inferSelect, 'id' | 'requestReceivedAt' | 'firstReplyTextAt'>
  firstReplyTextAt?: string | null
  status: typeof responses.$inferSelect.status
  sequence: number
  output: unknown[]
  usage: unknown
  error: unknown
  updatedAt: Date
}): ResponseSnapshot {
  return {
    responseId: input.response.id,
    requestReceivedAt: input.response.requestReceivedAt?.toISOString() ?? null,
    firstReplyTextAt: input.firstReplyTextAt ?? input.response.firstReplyTextAt?.toISOString() ?? null,
    status: input.status,
    sequence: input.sequence,
    output: sanitizeOutputForClient(input.output),
    usage: parseResponseUsage(input.usage),
    error: input.error,
    updatedAt: input.updatedAt.toISOString(),
  }
}

type ContextCompaction = {
  /** Compact even below the limit: the provider rejected this context as too long. */
  force: boolean
  /** Request parameters the main request sends (tools, instructions, cache identity). */
  requestParameters: Record<string, unknown>
  headers?: Record<string, string>
  prepareInput: (input: unknown[]) => Promise<unknown[]>
  onUpdate: (item: CompactionItem) => Promise<void>
  onBilledCost: (costMicros: number) => void
  beforeSummarize?: () => Promise<void>
}

async function contextualInput(
  client: UpstreamTextClient,
  record: { response: typeof responses.$inferSelect; model: typeof models.$inferSelect },
  history: Array<typeof responses.$inferSelect>,
  priorUserMessagesCompaction: boolean,
  requestLogId: string,
  generation: GenerationContext,
  startedAt: number,
  compaction: ContextCompaction,
): Promise<{ input: unknown[]; compactionItems: CompactionItem[] }> {
  const { recallItem } = generation.memory
  const context = responsePromptParts(record.response, record.model.systemPrompt, generation, startedAt)
    .map(content => ({ role: 'developer', content }))
  const existingItem = preResponseCompactionItem(record.response.output)
  // Only a head Pulpo built is folded; public API input reaches the model as the client sent it.
  const priorHead = priorUserMessagesCompaction || hasUserMessagesCompaction(history.map((turn) => turn.output))
  const renderHead = (items: unknown[], compactedNow = false) => priorHead || compactedNow ? renderCompactedResponsesHistory(items) : items
  const summaryParameters = summaryRequestParameters(compaction.requestParameters)
  const compacted = await compactResponsesConversation({
    responseId: record.response.id,
    model: record.model,
    parent: history.at(-1),
    conversation: responsesConversation(history),
    existingItem,
    force: compaction.force,
    fixedContext: context,
    tools: Array.isArray(summaryParameters.tools) ? summaryParameters.tools : undefined,
    instructions: typeof summaryParameters.instructions === 'string' ? summaryParameters.instructions : undefined,
    summarize: async (conversation) => {
      await compaction.beforeSummarize?.()
      // The real request with the summary prompt appended, so its prefix matches the cached main request.
      const input = await compaction.prepareInput([...context, ...renderHead(conversation), responsesUserTextItem(SUMMARIZATION_PROMPT)])
      const maxOutputTokens = summaryMaxOutputTokens(record.model.maxOutputTokens)
      const billed = await trackBilledInternalModelCall({
        responseId: record.response.id,
        requestLogId,
        modelId: record.model.id,
        upstreamModelId: record.model.upstreamModelId,
        purpose: 'compaction',
        requestInput: { input: client.openai ? input : inlineFilesAsReferences(input), parameters: summaryParameters },
        maxOutputTokens,
        required: true,
        invoke: () => createSummaryResponse(client, {
          ...summaryParameters,
          model: record.model.upstreamModelId,
          input,
          store: false,
          max_output_tokens: maxOutputTokens,
        }, compaction.headers, record.response.id),
      })
      if ('skipped' in billed) throw new Error('Insufficient balance for conversation compaction')
      compaction.onBilledCost(billed.costMicros)
      return billed.result.output_text
    },
    onUpdate: compaction.onUpdate,
  })
  if (!compacted.item && existingItem) {
    const updatedAt = new Date()
    const nextOutput = recallItem ? [recallItem] : []
    const [updated] = await db.update(responses).set({ output: nextOutput, updatedAt }).where(eq(responses.id, record.response.id))
      .returning({ firstReplyTextAt: responses.firstReplyTextAt })
    if (updated) {
      await publishSnapshot(buildSnapshotFromState({
        response: record.response,
        firstReplyTextAt: updated.firstReplyTextAt?.toISOString() ?? null,
        status: record.response.status,
        sequence: record.response.lastSequence,
        output: nextOutput,
        usage: record.response.usage,
        error: record.response.error,
        updatedAt,
      }), { userId: record.response.userId, chatId: record.response.chatId })
    }
  }
  // The current input follows the head, so every retained message reads as already handled.
  return { input: [...context, ...renderHead([...compacted.conversation, ...(record.response.input as unknown[])], Boolean(compacted.item))], compactionItems: compacted.item ? [compacted.item] : [] }
}

/** Non-streaming summarizer call; a provider context overflow drops the oldest history and retries. */
async function createSummaryResponse(client: UpstreamTextClient, body: Record<string, unknown> & { model: string }, headers: Record<string, string> | undefined, responseId: string) {
  try {
    return await withStrippedParameters(body, responseId, (payload) => client.responses.create({ ...payload, stream: false }, { headers }))
  } catch (error) {
    if (!isContextOverflowError(error)) throw error
    throw new CompactionOverflowError(`Context compaction request exceeded the model context window: ${safeErrorMessage(error)}`, { cause: error })
  }
}

/** Persist and publish a compaction item ahead of the response output; returns the new sequence. */
async function publishCompactionUpdate(
  response: typeof responses.$inferSelect,
  publishResponseEvent: ReturnType<typeof createResponseEventPublisher>,
  sequence: number,
  item: CompactionItem,
  leadingItems: unknown[],
): Promise<number> {
  const next = sequence + 1
  const emittedAt = new Date().toISOString()
  const publicItem = sanitizeOutputForClient([item])[0]
  await publishResponseEvent({ responseId: response.id, sequence: next, type: 'pulpo.compaction.updated', payload: publicItem, emittedAt })
  await publishResponseEvent.flush?.()
  const updatedAt = new Date(emittedAt)
  const nextOutput = [...leadingItems, item]
  await db.update(responses).set({
    status: 'in_progress',
    output: nextOutput,
    lastSequence: next,
    startedAt: response.startedAt ?? updatedAt,
    updatedAt,
  }).where(eq(responses.id, response.id))
  await publishSnapshot(buildSnapshotFromState({
    response,
    firstReplyTextAt: publishResponseEvent.firstReplyTextAt(),
    status: 'in_progress',
    sequence: next,
    output: nextOutput,
    usage: response.usage,
    error: response.error,
    updatedAt,
  }), { userId: response.userId, chatId: response.chatId })
  return next
}

/**
 * Active ancestors of a response, oldest first, stopping at a deleted or missing turn.
 * Walks only active ancestors via a cycle-guarded recursive CTE and stops full body
 * materialization at the latest completed pre_response compaction checkpoint.
 */
async function responseLineage(
  response: typeof responses.$inferSelect,
  options: { codexLegacyCovered?: boolean } = {},
): Promise<{ history: Array<typeof responses.$inferSelect>; priorUserMessagesCompaction: boolean }> {
  if (!response.parentResponseId) return { history: [], priorUserMessagesCompaction: false }
  const rows = await db.execute<{
    id: string
    parent_response_id: string | null
    compaction_strategy: string | null
    maybe_checkpoint: boolean
    maybe_user_messages_compaction: boolean
  }>(sql`
    with recursive lineage as (
      select
        r.id,
        r.parent_response_id,
        r.compaction_strategy,
        case
          when r.compaction_strategy is not null then (r.status = 'completed' and not r.agent_mode and r.compaction_strategy in ('user_messages', 'legacy'))
          else (r.status = 'completed' and not r.agent_mode and r.output like '%"pulpo_compaction"%' and r.output like '%"pre_response"%' and r.output like '%"completed"%')
        end as maybe_checkpoint,
        case
          when r.compaction_strategy is not null then (r.compaction_strategy in ('user_messages', 'agent_user_messages'))
          else (r.output like '%"pulpo_compaction"%' and r.output like '%"user_messages"%' and r.output like '%"completed"%')
        end as maybe_user_messages_compaction
      from responses r
      where r.id = ${response.parentResponseId}::uuid
        and r.chat_id = ${response.chatId}::uuid
        and r.deleted_at is null
      union
      select
        p.id,
        p.parent_response_id,
        p.compaction_strategy,
        case
          when p.compaction_strategy is not null then (p.status = 'completed' and not p.agent_mode and p.compaction_strategy in ('user_messages', 'legacy'))
          else (p.status = 'completed' and not p.agent_mode and p.output like '%"pulpo_compaction"%' and p.output like '%"pre_response"%' and p.output like '%"completed"%')
        end as maybe_checkpoint,
        case
          when p.compaction_strategy is not null then (p.compaction_strategy in ('user_messages', 'agent_user_messages'))
          else (p.output like '%"pulpo_compaction"%' and p.output like '%"user_messages"%' and p.output like '%"completed"%')
        end as maybe_user_messages_compaction
      from lineage l
      join responses p on p.id = l.parent_response_id
      where p.chat_id = ${response.chatId}::uuid
        and p.deleted_at is null
    )
    select id, parent_response_id, compaction_strategy, maybe_checkpoint, maybe_user_messages_compaction
    from lineage
  `)
  const meta = lineageFromLeaf(
    [...rows].map((row) => ({ ...row, parentResponseId: row.parent_response_id, input: [] })),
    response.parentResponseId,
  )
  if (!meta.length) return { history: [], priorUserMessagesCompaction: false }

  const loadRange = async (startIdx: number): Promise<Array<typeof responses.$inferSelect>> => {
    const ids = meta.slice(startIdx).map((row) => row.id)
    if (!ids.length) return []
    const loaded = await db.select().from(responses).where(inArray(responses.id, ids))
    const byId = new Map(loaded.map((row) => [row.id, row]))
    return ids.flatMap((id) => {
      const row = byId.get(id)
      return row ? [row] : []
    })
  }

  let startIdx = 0
  let history: Array<typeof responses.$inferSelect> = []
  let searchFrom = meta.length - 1
  for (;;) {
    let candidateIdx = -1
    for (let i = searchFrom; i >= 0; i -= 1) {
      if (meta[i]!.maybe_checkpoint) {
        candidateIdx = i
        break
      }
    }
    if (candidateIdx < 0) {
      startIdx = 0
      history = await loadRange(0)
      break
    }
    const candidateHistory = await loadRange(candidateIdx)
    const checkpoint = findLatestCheckpoint(candidateHistory)
    if (checkpoint) {
      if (
        options.codexLegacyCovered
        && !isUserMessagesCheckpoint(checkpoint.item)
        && checkpoint.item.covered_through_response_id
        && !candidateHistory.some((turn) => turn.id === checkpoint.item.covered_through_response_id)
      ) {
        // Legacy Codex checkpoint covers an earlier response not in the suffix; load from that ancestor onward.
        const coveredIdx = meta.findIndex((row) => row.id === checkpoint.item.covered_through_response_id)
        startIdx = coveredIdx >= 0 ? coveredIdx : 0
        history = await loadRange(startIdx)
        break
      }
      startIdx = candidateIdx
      history = candidateHistory
      break
    }
    // False positive on unmigrated LIKE check: search earlier ancestors.
    searchFrom = candidateIdx - 1
  }

  let priorUserMessagesCompaction = hasUserMessagesCompaction(history.map((turn) => turn.output))
  if (!priorUserMessagesCompaction && startIdx > 0) {
    const earlier = meta.slice(0, startIdx)
    if (earlier.some((row) => row.compaction_strategy === 'user_messages' || row.compaction_strategy === 'agent_user_messages')) {
      priorUserMessagesCompaction = true
    } else {
      const unverifiedIds = earlier
        .filter((row) => row.compaction_strategy === null && row.maybe_user_messages_compaction)
        .map((row) => row.id)
      if (unverifiedIds.length) {
        const outputs = await db.select({ output: responses.output }).from(responses).where(inArray(responses.id, unverifiedIds))
        priorUserMessagesCompaction = hasUserMessagesCompaction(outputs.map((row) => row.output))
      }
    }
  }
  return { history, priorUserMessagesCompaction }
}

function codexUsage(message: AssistantMessage): ResponseUsage {
  return {
    inputTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite,
    cachedInputTokens: message.usage.cacheRead,
    cacheWriteTokens: message.usage.cacheWrite,
    outputTokens: message.usage.output,
    reasoningTokens: message.usage.reasoning ?? 0,
    totalTokens: message.usage.totalTokens,
  }
}

async function codexCurrentUserMessage(response: typeof responses.$inferSelect): Promise<Message> {
  const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = []
  const text = responseInputText(response.input)
  if (text) content.push({ type: 'text', text })
  const attachmentIds = responseAttachmentIds(response.input)
  if (attachmentIds.length) {
    const rows = await db.select().from(attachments).where(and(
      eq(attachments.userId, response.userId), inArray(attachments.id, attachmentIds), eq(attachments.status, 'ready'),
    ))
    const imageRows = rows.filter((attachment) => attachment.mimeType.startsWith('image/'))
    const blobStore = getBlobStore()
    const renditions = await Promise.all(imageRows.map(async (attachment) => {
      const bytes = await blobStore.get(attachment.objectKey)
      return modelImageRendition(bytes, attachment.mimeType, attachment.checksum)
    }))
    for (const rendition of renditions) {
      content.push({ type: 'image', data: rendition.data.toString('base64'), mimeType: rendition.mimeType })
    }
  }
  return { role: 'user', content: content.length === 1 && content[0]?.type === 'text' ? content[0].text : content, timestamp: response.createdAt.getTime() }
}

/** Codex rejected the request as too long; the provider text is withheld like other Codex errors. */
const CODEX_CONTEXT_OVERFLOW_MESSAGE = 'Codex rejected the request because the conversation exceeds the model context window.'

type GenerationAttemptResult = {
  status: typeof responses.$inferSelect.status
  output: unknown[]
  usage: ResponseUsage | null
  openaiResponseId: string | null
}

type GenerationAttemptPreloaded = {
  response?: typeof responses.$inferSelect
  model: typeof models.$inferSelect
  provider?: typeof providerConnections.$inferSelect
  requestLog: Pick<typeof requestLogs.$inferSelect, 'id' | 'apiKeyId' | 'captureDetailedPayloads' | 'payloadExpiresAt'>
  chatTemporary: boolean
  pricing: ActivePricing
  isFirstAttempt: boolean
}

async function publishGenerationRecall(
  response: typeof responses.$inferSelect,
  publishResponseEvent: ReturnType<typeof createResponseEventPublisher>,
  memory: GenerationContext['memory'],
  effort: unknown,
) {
  // Diagnostic context already identifies the effective provider and model for this attempt.
  const metadata = diagnosticContext.getStore()?.metadata
  if (metadata) metadata.recall = recallDiagnostics(memory, effort)
  const { recallItem } = memory
  const recallItems: RecallItem[] = recallItem ? [recallItem] : []
  let sequence = response.lastSequence
  if (recallItem && !memory.reusedRecall) {
    sequence += 1
    const emittedAt = new Date().toISOString()
    await publishResponseEvent({ responseId: response.id, sequence, type: 'pulpo.recall.completed', payload: recallItem, emittedAt })
    await publishResponseEvent.flush?.()
    const checkpoint = preResponseCompactionItem(response.output)
    await db.update(responses).set({
      status: 'in_progress',
      output: checkpoint ? [...recallItems, checkpoint] : recallItems,
      lastSequence: sequence,
      startedAt: response.startedAt ?? new Date(emittedAt),
      updatedAt: new Date(emittedAt),
    }).where(eq(responses.id, response.id))
  }
  return { sequence, recallItems }
}

async function processCodexGenerationAttempt(
  record: { response: typeof responses.$inferSelect; model: typeof models.$inferSelect; provider: typeof providerConnections.$inferSelect },
  startedAt: number,
  options: {
    forceCompaction?: boolean
    requestLog?: Pick<GenerationAttemptPreloaded['requestLog'], 'id' | 'apiKeyId'>
    chatTemporary?: boolean
    pricing?: ActivePricing
    isFirstAttempt?: boolean
  } = {},
): Promise<GenerationAttemptResult | undefined> {
  const responseId = record.response.id
  const routing = { userId: record.response.userId, chatId: record.response.chatId }
  const snapshotIntervalMs = getConfig().RESPONSE_SNAPSHOT_INTERVAL_MS
  const publishResponseEvent = createResponseEventPublisher(record.response)
  const requestLog = options.requestLog ?? (await db.select({ id: requestLogs.id, apiKeyId: requestLogs.apiKeyId })
    .from(requestLogs).where(eq(requestLogs.responseId, responseId)).limit(1))[0]
  if (!requestLog) throw new Error('Request log is missing')
  const [generation, lineageResult, currentMessage] = await Promise.all([
    loadGenerationContext(record.response, options.chatTemporary, requestLog.apiKeyId),
    responseLineage(record.response, { codexLegacyCovered: true }),
    codexCurrentUserMessage(record.response),
  ])
  const lineage = lineageResult.history
  const systemPrompt = responsePromptParts(record.response, record.model.systemPrompt, generation, startedAt).join('\n\n') || undefined
  const codex = createCodexModels(record.response.userId)
  const piModel = codex.getModel('openai-codex', record.model.upstreamModelId)
  if (!piModel) throw new Error('The pinned Pi Codex catalog no longer contains this model')
  // The summarizer shares the main stream's session so both reuse one prompt cache.
  const sessionId = `pulpo:${record.response.userId}:${record.response.chatId}`
  const effort = agentThinkingLevel(record.response.parameters as Record<string, unknown>)
  const recall = await publishGenerationRecall(record.response, publishResponseEvent, generation.memory, effort)
  let sequence = recall.sequence
  // Compaction billed by an earlier attempt is reused, not re-billed, so carry its cost forward.
  const [priorSidecars] = !options.isFirstAttempt
    ? await db.select({ total: sql<number>`coalesce(sum(${generationAttempts.costMicros}), 0)::bigint` })
      .from(generationAttempts).where(and(eq(generationAttempts.requestLogId, requestLog.id), eq(generationAttempts.source, 'tool')))
    : []
  let sidecarCostMicros = Number(priorSidecars?.total ?? 0)
  const conversation = codexConversation(lineage)
  // Runs before the try below so compaction errors never reach the reauthentication check.
  const compacted = await compactCodexConversation({
    responseId,
    model: record.model,
    parent: lineage.at(-1),
    conversation,
    existingItem: preResponseCompactionItem(record.response.output),
    force: options.forceCompaction,
    systemPrompt,
    summarize: async (messages) => {
      const summaryContext: Context = { systemPrompt, messages: [...messages, piUserTextMessage(SUMMARIZATION_PROMPT)] }
      const maxOutputTokens = summaryMaxOutputTokens(record.model.maxOutputTokens)
      const billed = await trackBilledInternalModelCall({
        responseId, requestLogId: requestLog.id, modelId: record.model.id, upstreamModelId: record.model.upstreamModelId,
        purpose: 'compaction', requestInput: summaryContext, maxOutputTokens, required: true,
        invoke: async () => {
          // completeSimple resolves provider failures as error messages instead of rejecting.
          const result = await codex.completeSimple(piModel, summaryContext, {
            reasoning: 'low', maxTokens: maxOutputTokens, maxRetries: 0, timeoutMs: record.provider.requestTimeoutMs, transport: 'auto', sessionId,
          })
          if (result.stopReason === 'error' || result.stopReason === 'aborted') {
            if (isContextOverflow(result, piModel.contextWindow)) throw new CompactionOverflowError()
            const error = new Error(result.errorMessage ?? 'Codex request failed')
            if (codexErrorRequiresReauthentication(error)) await markCodexReauthenticationRequired(record.response.userId, 'Your Codex connection needs to be renewed.')
            throw new CompactionError(`Context compaction failed: ${safeCodexErrorMessage(error)}`)
          }
          return {
            id: result.responseId,
            usage: codexUsage(result),
            output_text: result.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n'),
          }
        },
      })
      if ('skipped' in billed) throw new Error('Insufficient balance for conversation compaction')
      sidecarCostMicros += billed.costMicros
      return billed.result.output_text
    },
    onUpdate: async (item) => {
      sequence = await publishCompactionUpdate(record.response, publishResponseEvent, sequence, item, recall.recallItems)
    },
  })
  const context: Context = { systemPrompt, messages: [...compacted.conversation, currentMessage] }
  const contextItems: unknown[] = [...recall.recallItems, ...(compacted.item ? [compacted.item] : [])]
  const messageId = `msg_${responseId}`
  let text = ''
  let reasoning = ''
  const output = () => [
    ...contextItems,
    ...(reasoning ? [{ id: `reasoning_${responseId}`, type: 'reasoning', summary: [{ type: 'summary_text', text: reasoning }] }] : []),
    { id: messageId, type: 'message', role: 'assistant', status: 'in_progress', content: [{ type: 'output_text', text, annotations: [] }] },
  ]
  await db.update(responses).set({ status: 'in_progress', startedAt: record.response.startedAt ?? new Date(), output: output(), updatedAt: new Date() })
    .where(eq(responses.id, responseId))
  const cancellation = watchGenerationCancellation(responseId)
  try {
    const pricing = options.pricing ?? await getActivePricing(record.model.id)
    const reservation = await resizeBudgetReservation({
      responseId, accruedCostMicros: sidecarCostMicros, accruedExtraCostMicros: sidecarCostMicros, requestInput: context,
      maxOutputTokens: publicOutputTokenLimit(record.model.maxOutputTokens, record.response.parameters as Record<string, unknown>).max_output_tokens,
      minimumOutputReservationTokens: record.model.minimumOutputReservationTokens,
      pricing,
    })
    const stream = codex.streamSimple(piModel, context, {
      reasoning: effort,
      maxTokens: reservation.maxOutputTokens,
      maxRetries: 0,
      timeoutMs: record.provider.requestTimeoutMs,
      transport: 'auto',
      sessionId,
      signal: cancellation.signal,
    })
    let finalMessage: AssistantMessage | undefined
    let lastSnapshot = Date.now()
    for await (const event of stream) {
      if (event.type === 'text_delta') {
        text += event.delta
        sequence += 1
        await publishResponseEvent({ responseId, sequence, type: 'response.output_text.delta', payload: {
          type: 'response.output_text.delta', item_id: messageId, output_index: reasoning ? 1 : 0, content_index: 0, delta: event.delta,
        }, emittedAt: new Date().toISOString() })
      } else if (event.type === 'thinking_delta') {
        reasoning += event.delta
        sequence += 1
        await publishResponseEvent({ responseId, sequence, type: 'response.reasoning_summary_text.delta', payload: {
          type: 'response.reasoning_summary_text.delta', item_id: `reasoning_${responseId}`, output_index: 0, summary_index: 0, delta: event.delta,
        }, emittedAt: new Date().toISOString() })
      } else if (event.type === 'done') finalMessage = event.message
      else if (event.type === 'error') {
        const message = event.error.errorMessage ?? 'Codex generation failed'
        throw isContextOverflow(event.error, piModel.contextWindow) ? new ContextOverflowError(message) : new Error(message)
      }
      if (Date.now() - lastSnapshot >= snapshotIntervalMs) {
        await publishResponseEvent.flush?.()
        const snapshotOutput = output()
        const updatedAt = new Date()
        await db.update(responses).set({ output: snapshotOutput, lastSequence: sequence, updatedAt }).where(eq(responses.id, responseId))
        await publishSnapshot(buildSnapshotFromState({
          response: record.response,
          firstReplyTextAt: publishResponseEvent.firstReplyTextAt(),
          status: 'in_progress',
          sequence,
          output: snapshotOutput,
          usage: null,
          error: null,
          updatedAt,
        }), routing)
        lastSnapshot = Date.now()
      }
    }
    if (!finalMessage) finalMessage = await stream.result()
    cancellation.stop()
    if (cancellation.signal.aborted || await isCancellationRequested(responseId)) throw new Error('Generation cancelled')
    if (!text) text = finalMessage.content.flatMap((part) => part.type === 'text' ? [part.text] : []).join('')
    const usage = codexUsage(finalMessage)
    const terminalOutput = output().map((item) => {
      const value = item as Record<string, unknown>
      return value.type === 'message' ? { ...value, status: 'completed' } : item
    })
    await publishResponseEvent.flush?.({ terminal: true })
    await persistItems(responseId, terminalOutput)
    const completedAt = new Date()
    const finalStatus: typeof responses.$inferSelect.status = finalMessage.stopReason === 'length' ? 'incomplete' : 'completed'
    const [terminalRow] = await db.update(responses).set({
      status: finalStatus, output: terminalOutput, usage,
      incompleteDetails: finalMessage.stopReason === 'length' ? { reason: 'max_output_tokens' } : null,
      lastSequence: sequence, openaiResponseId: finalMessage.responseId ?? null, completedAt, updatedAt: completedAt,
      searchVector: responseSearchVectorSql(record.response.input, terminalOutput),
      compactionStrategy: responseCompactionStrategy(terminalOutput, false),
    }).where(eq(responses.id, responseId)).returning({ firstReplyTextAt: responses.firstReplyTextAt })
    let additionalCostMicros = sidecarCostMicros
    if (requestLog) {
      const postTasks = await runPostResponseTasks(record, record, terminalOutput, requestLog.id)
      additionalCostMicros += postTasks.costMicros
      if (postTasks.error && codexErrorRequiresReauthentication(postTasks.error)) {
        await markCodexReauthenticationRequired(record.response.userId, 'Your Codex connection needs to be renewed.')
      }
    }
    await settleCompletedResponse({
      responseId,
      usage,
      latencyMs: Date.now() - startedAt,
      providerCostMicros: 0,
      additionalCostMicros,
      inferenceReferenceCostMicros: codexInferenceReferenceCostMicros(piModel, usage),
    })
    await publishSnapshot(buildSnapshotFromState({
      response: record.response,
      firstReplyTextAt: terminalRow?.firstReplyTextAt?.toISOString() ?? publishResponseEvent.firstReplyTextAt(),
      status: finalStatus,
      sequence,
      output: terminalOutput,
      usage,
      error: null,
      updatedAt: completedAt,
    }), routing)
    return { status: finalStatus, output: terminalOutput, usage, openaiResponseId: finalMessage.responseId ?? null }
  } catch (error) {
    if (cancellation.signal.aborted || await isCancellationRequested(responseId)) {
      await publishResponseEvent.flush?.({ terminal: true }).catch(() => undefined)
      const completedAt = new Date()
      const cancelledOutput = output()
      const [cancelledRow] = await db.update(responses).set({
        status: 'cancelled', error: null, output: cancelledOutput, lastSequence: sequence, completedAt, updatedAt: completedAt,
        searchVector: responseSearchVectorSql(record.response.input, cancelledOutput),
        compactionStrategy: responseCompactionStrategy(cancelledOutput, false),
      })
        .where(eq(responses.id, responseId)).returning({ firstReplyTextAt: responses.firstReplyTextAt })
      await settleWithSidecars({ responseId, usage: null, latencyMs: Date.now() - startedAt, additionalCostMicros: sidecarCostMicros })
      await publishSnapshot(buildSnapshotFromState({
        response: record.response,
        firstReplyTextAt: cancelledRow?.firstReplyTextAt?.toISOString() ?? publishResponseEvent.firstReplyTextAt(),
        status: 'cancelled',
        sequence,
        output: cancelledOutput,
        usage: null,
        error: null,
        updatedAt: completedAt,
      }), routing)
      return { status: 'cancelled', output: cancelledOutput, usage: null, openaiResponseId: null }
    }
    // Overflow texts mention tokens, which the reauthentication check would misread.
    if (!(error instanceof ContextOverflowError) && codexErrorRequiresReauthentication(error)) {
      await markCodexReauthenticationRequired(record.response.userId, 'Your Codex connection needs to be renewed.')
    }
    const failure = error instanceof ContextOverflowError ? new ContextOverflowError(CODEX_CONTEXT_OVERFLOW_MESSAGE) : redactedCodexError(error)
    if (!text && !reasoning) throw failure
    await publishResponseEvent.flush?.({ terminal: true }).catch(() => undefined)
    const partial = output()
    await db.update(responses).set({
      output: partial, lastSequence: sequence, updatedAt: new Date(),
      searchVector: responseSearchVectorSql(record.response.input, partial),
    }).where(eq(responses.id, responseId))
    throw new GenerationAttemptError(failure.message, true, failure)
  } finally {
    cancellation.stop()
  }
}

async function processGenerationAttempt(
  responseId: string,
  modelId: string,
  options: { willRetry?: boolean; forceCompaction?: boolean; preloaded?: GenerationAttemptPreloaded } = {},
): Promise<GenerationAttemptResult | undefined> {
  const startedAt = Date.now()
  let record: { response: typeof responses.$inferSelect; model: typeof models.$inferSelect; provider: typeof providerConnections.$inferSelect } | undefined
  if (options.preloaded?.response && options.preloaded.provider && options.preloaded.model.id === modelId) {
    record = {
      response: options.preloaded.response,
      model: options.preloaded.model,
      provider: options.preloaded.provider,
    }
  } else {
    ;[record] = await db
      .select({ response: responses, model: models, provider: providerConnections })
      .from(responses)
      .innerJoin(models, eq(models.id, modelId))
      .innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id))
      .where(eq(responses.id, responseId))
      .limit(1)
  }
  if (!record || ['completed', 'cancelled'].includes(record.response.status)) return undefined
  const routing = { userId: record.response.userId, chatId: record.response.chatId }
  const publishResponseEvent = createResponseEventPublisher(record.response)
  if (record.provider.id === CODEX_PROVIDER_ID) {
    return processCodexGenerationAttempt(record, startedAt, {
      forceCompaction: options.forceCompaction,
      requestLog: options.preloaded?.requestLog,
      chatTemporary: options.preloaded?.chatTemporary,
      pricing: options.preloaded?.pricing,
      isFirstAttempt: options.preloaded?.isFirstAttempt,
    })
  }
  const config = getConfig()
  const client = createUpstreamTextClient(record.provider, {
    fetch: diagnosticFetch({ purpose: 'generation', userId: record.response.userId, providerId: record.provider.id, modelId: record.model.id, upstreamModelId: record.model.upstreamModelId }),
  })
  // Only the Responses API can resume or poll a background generation; other
  // protocols regenerate from the stored request after a worker restart.
  const resumable = client.openai
  if (record.response.executionMode === 'background' && record.response.openaiResponseId && resumable) {
    const openaiResponseId = record.response.openaiResponseId
    const contextItems = (record.response.output as unknown[]).filter((item) => (
      ['pulpo_recall', 'pulpo_compaction'].includes((item as { type?: string }).type ?? '')
    ))
    const recoveryInclude = responseIncludeParameter(record.response.parameters)
    let recoveredOutput = record.response.output as unknown[]
    await db.update(responses).set({ status: 'in_progress', error: null, completedAt: null, updatedAt: new Date() }).where(eq(responses.id, responseId))
    const cancellation = watchGenerationCancellation(responseId)
    try {
      try {
        const resumed = await resumable.responses.retrieve(openaiResponseId, {
          stream: true,
          starting_after: record.response.upstreamSequence,
          ...recoveryInclude as { include?: never },
        }, { signal: cancellation.signal })
        let localSequence = record.response.lastSequence
        let recoveredUsage = record.response.usage
        let recoveredUpstreamSequence = record.response.upstreamSequence
        let lastRecoverySnapshotAt = Date.now()
        let recoveryDirty = false
        try {
          for await (const rawEvent of resumed) {
            cancellation.signal.throwIfAborted()
            const upstream = rawEvent as unknown as UpstreamEvent
            localSequence += 1
            const event: ResponseEvent = { responseId, sequence: localSequence, type: upstream.type, payload: upstream, emittedAt: new Date().toISOString() }
            await publishResponseEvent(event)
            const upstreamResponse = upstream.response as { output?: unknown[]; usage?: unknown } | undefined
            recoveredOutput = accumulateStreamOutput(recoveredOutput, event, contextItems)
            recoveredUsage = upstreamResponse?.usage ? normalizeUsage(upstreamResponse.usage) : recoveredUsage
            recoveredUpstreamSequence = Number(upstream.sequence_number ?? recoveredUpstreamSequence)
            recoveryDirty = true
            const snapshotDue = Date.now() - lastRecoverySnapshotAt >= config.RESPONSE_SNAPSHOT_INTERVAL_MS
            if (snapshotDue || upstream.type === 'response.output_item.done') {
              await publishResponseEvent.flush?.()
              await db.update(responses).set({
                output: recoveredOutput,
                usage: recoveredUsage,
                lastSequence: localSequence,
                upstreamSequence: recoveredUpstreamSequence,
                updatedAt: new Date(),
              }).where(eq(responses.id, responseId))
              lastRecoverySnapshotAt = Date.now()
              recoveryDirty = false
            }
          }
        } finally {
          if (recoveryDirty) {
            await publishResponseEvent.flush?.().catch(() => undefined)
            await db.update(responses).set({
              output: recoveredOutput,
              usage: recoveredUsage,
              lastSequence: localSequence,
              upstreamSequence: recoveredUpstreamSequence,
              updatedAt: new Date(),
            }).where(eq(responses.id, responseId)).catch(() => undefined)
          }
        }
      } catch {
        // Retrieval polling below is the authoritative fallback when stream resumption is unavailable.
      }
      for (let attempt = 0; attempt < 1_800; attempt += 1) {
        cancellation.signal.throwIfAborted()
        const recovered = await resumable.responses.retrieve(openaiResponseId, recoveryInclude as { include?: never }, { signal: cancellation.signal })
        cancellation.signal.throwIfAborted()
        if (recovered.status && ['queued', 'in_progress'].includes(recovered.status)) {
          await delay(2_000, undefined, { signal: cancellation.signal })
          continue
        }
        cancellation.stop()
        const output = outputFromProviderSnapshot(recoveredOutput, contextItems, recovered.output, recovered.status)
        const usage = normalizeUsage(recovered.usage)
        const providerCostMicros = record.model.useProviderCost ? providerReportedCostMicros(recovered.usage) : undefined
        let status: typeof responses.$inferSelect.status = recovered.status === 'completed' ? 'completed'
          : recovered.status === 'cancelled' ? 'cancelled'
            : recovered.status === 'incomplete' ? 'incomplete' : 'failed'
        const outputError = status === 'completed' && record.response.origin === 'web'
          ? browserChatOutputError(output)
          : undefined
        if (outputError) status = 'failed'
        await publishResponseEvent.flush?.({ terminal: true }).catch(() => undefined)
        await persistItems(responseId, output)
        const completedAt = new Date()
        await db.update(responses).set({
          status,
          output,
          usage,
          incompleteDetails: recovered.incomplete_details ?? null,
          completedAt,
          updatedAt: completedAt,
          searchVector: responseSearchVectorSql(record.response.input, output),
          compactionStrategy: responseCompactionStrategy(output, record.response.agentMode),
          error: outputError
            ? { message: outputError }
            : recovered.error ? { message: recovered.error.message, code: recovered.error.code } : null,
        }).where(eq(responses.id, responseId))
        let additionalCostMicros = 0
        if (status === 'completed') {
          const [requestLog] = await db.select({ id: requestLogs.id }).from(requestLogs).where(eq(requestLogs.responseId, responseId)).limit(1)
          if (requestLog) additionalCostMicros = (await runPostResponseTasks(record, record, output, requestLog.id)).costMicros
        }
        if (usage.totalTokens > 0 || additionalCostMicros > 0) {
          await settleCompletedResponse({ responseId, usage, latencyMs: Date.now() - startedAt, providerCostMicros, additionalCostMicros })
        } else await releaseBudget(responseId)
        const [snapshot] = await db.select().from(responses).where(eq(responses.id, responseId)).limit(1)
        if (snapshot) await publishSnapshot(toSnapshot(snapshot), routing)
        return { status, output, usage, openaiResponseId }
      }
      throw new Error('Background response recovery timed out')
    } catch (error) {
      if (cancellation.signal.aborted || await isCancellationRequested(responseId)) {
        await resumable.responses.cancel(openaiResponseId, { maxRetries: 0, timeout: 5_000 }).catch(() => undefined)
        const [cancelled] = await db.update(responses).set({
          status: 'cancelled', error: null, completedAt: new Date(), updatedAt: new Date(),
        }).where(eq(responses.id, responseId)).returning()
        await releaseBudget(responseId)
        if (cancelled) await publishSnapshot(toSnapshot(cancelled), routing)
        return
      }
      if (options.willRetry) throw new GenerationAttemptError(safeErrorMessage(error), false, error)
      await db.update(responses).set({
        status: 'failed', error: { message: safeErrorMessage(error) },
        completedAt: new Date(), updatedAt: new Date(),
      }).where(eq(responses.id, responseId))
      await releaseBudget(responseId)
      throw error
    } finally {
      cancellation.stop()
    }
  }
  const requestLog = options.preloaded?.requestLog ?? (await db.select({
    id: requestLogs.id,
    apiKeyId: requestLogs.apiKeyId,
    captureDetailedPayloads: requestLogs.captureDetailedPayloads,
    payloadExpiresAt: requestLogs.payloadExpiresAt,
  }).from(requestLogs).where(eq(requestLogs.responseId, responseId)).limit(1))[0]
  if (!requestLog) throw new Error('Request log is missing')
  const isFirstAttempt = options.preloaded?.isFirstAttempt === true
  const [lineageResult, generation, pricing, priorCosts] = await Promise.all([
    responseLineage(record.response),
    loadGenerationContext(record.response, options.preloaded?.chatTemporary, requestLog.apiKeyId),
    options.preloaded?.pricing ? Promise.resolve(options.preloaded.pricing) : getActivePricing(record.model.id),
    isFirstAttempt
      ? Promise.resolve({ sidecarCostMicros: 0, priorGenerationCostMicros: 0 })
      : Promise.all([
        db.select({ total: sql<number>`coalesce(sum(${generationAttempts.costMicros}), 0)::bigint` })
          .from(generationAttempts).where(and(eq(generationAttempts.requestLogId, requestLog.id), eq(generationAttempts.source, 'tool'))),
        db.select({ total: sql<number>`coalesce(sum(${generationAttempts.costMicros}), 0)::bigint` })
          .from(generationAttempts).where(and(eq(generationAttempts.requestLogId, requestLog.id), eq(generationAttempts.purpose, 'generation'), eq(generationAttempts.status, 'failed'))),
      ]).then(([[sidecars], [priorGen]]) => ({
        sidecarCostMicros: Number(sidecars?.total ?? 0),
        priorGenerationCostMicros: Number(priorGen?.total ?? 0),
      })),
  ])
  const { publicApi, chat: chatState } = generation
  const { history, priorUserMessagesCompaction } = lineageResult
  let sidecarCostMicros = priorCosts.sidecarCostMicros
  const priorGenerationCostMicros = priorCosts.priorGenerationCostMicros
  // Defer shrinking reservation headroom until preprocessing actually makes a billed OCR or compaction call.
  let preprocessingHeadroomFreed = false
  const ensurePreprocessingHeadroom = async () => {
    if (preprocessingHeadroomFreed) return
    preprocessingHeadroomFreed = true
    await resizeBudgetReservation({
      responseId,
      accruedCostMicros: sidecarCostMicros + priorGenerationCostMicros,
      accruedExtraCostMicros: sidecarCostMicros,
      requestInput: record.response.input,
      maxOutputTokens: Math.min(record.model.minimumOutputReservationTokens, publicOutputTokenLimit(record.model.maxOutputTokens, record.response.parameters as Record<string, unknown>).max_output_tokens),
      minimumOutputReservationTokens: record.model.minimumOutputReservationTokens,
      pricing,
    })
  }
  const imageInterceptor = await createModelImageInterceptor(requestLog.id, {
    allowCache: !chatState?.temporary,
    responseId,
    onBilledCost: (costMicros) => { sidecarCostMicros += costMicros },
    beforeBilledCall: ensurePreprocessingHeadroom,
  })
  const parameters = resolveModelParameters(record.model, record.response.parameters, { publicApi })
  const effort = (parameters.reasoning as { effort?: unknown } | null)?.effort ?? parameters.reasoning_effort
  const recall = await publishGenerationRecall(record.response, publishResponseEvent, generation.memory, effort)
  let sequence = recall.sequence
  const { recallItems } = recall
  const cacheOptions = providerCacheRequestOptions(record.provider, {
    userId: record.response.userId,
    chatId: record.response.chatId,
    runId: record.response.id,
  })
  // Shared by the main request and the summarizer so both hit the same prompt cache.
  const requestParameters = {
    ...providerPromptCacheParameters(record.model.promptCachingEnabled, parameters),
    ...promptCacheKeyParameter(publicApi ? parameters : {}, cacheOptions.promptCacheKey),
  }
  const prepareInput = (items: unknown[]) => prepareInputFiles(client, record.response.userId, items, record.model, imageInterceptor, record.provider)
  const contextual = await contextualInput(client, record, history, priorUserMessagesCompaction, requestLog.id, generation, startedAt, {
    force: options.forceCompaction === true,
    requestParameters,
    headers: cacheOptions.headers,
    prepareInput,
    onUpdate: async (item) => {
      sequence = await publishCompactionUpdate(record.response, publishResponseEvent, sequence, item, recallItems)
    },
    onBilledCost: (costMicros) => { sidecarCostMicros += costMicros },
    beforeSummarize: ensurePreprocessingHeadroom,
  })
  const input = await prepareInput(contextual.input)
  const contextItems: unknown[] = [...recallItems, ...contextual.compactionItems]
  let output: unknown[] = [...contextItems]
  let outputStarted = generationOutputHasStarted(output)
  let usage: ResponseUsage | null = null
  let providerCostMicros: number | undefined
  let upstreamResponseId = record.response.openaiResponseId
  let terminalStatus: typeof responses.$inferSelect.status = 'completed'
  let incompleteDetails: { reason?: string } | null = null
  let terminalError: { message: string; code?: string } | null = null
  let lastSnapshotAt = Date.now()
  let latestUpstreamSequence = record.response.upstreamSequence
  let lastTelemetryAt = 0
  let pendingEventCount = 0
  const flushTelemetry = async (force = false) => {
    if (pendingEventCount === 0 || (!force && Date.now() - lastTelemetryAt < 500)) return
    const eventCount = pendingEventCount
    await db.update(requestLogs).set({
      eventCount: sql`${requestLogs.eventCount} + ${eventCount}`,
      inputTokens: usage?.inputTokens,
      cachedInputTokens: usage?.cachedInputTokens,
      cacheWriteTokens: usage?.cacheWriteTokens,
      outputTokens: usage?.outputTokens,
      updatedAt: new Date(),
    }).where(eq(requestLogs.id, requestLog.id))
    pendingEventCount -= eventCount
    lastTelemetryAt = Date.now()
    await publishAdminUsage(requestLog.id)
  }
  const controller = new AbortController()
  const firstToken = firstTokenTimeout(controller, record.model.firstTokenTimeoutEnabled ? record.model.firstTokenTimeoutSeconds * 1000 : undefined)
  // A provider can be silent while connecting, between deltas or after the last one.
  // Observe Stop independently of stream events and keep deadline aborts distinct.
  const cancellation = watchGenerationCancellation(responseId)
  const signal = AbortSignal.any([controller.signal, cancellation.signal])
  try {
    await db.update(responses).set({
      status: 'in_progress', error: null, completedAt: null, startedAt: new Date(), pricingVersionId: pricing.id, updatedAt: new Date(),
    }).where(eq(responses.id, responseId))
    const finalRequestInput = { input: client.openai ? input : inlineFilesAsReferences(input), parameters }
    const desiredMaxOutputTokens = publicOutputTokenLimit(record.model.maxOutputTokens, {
      ...parameters, ...record.response.parameters as Record<string, unknown>,
    }).max_output_tokens
    let reservation: { amountMicros: number; maxOutputTokens: number } | undefined
    if (!preprocessingHeadroomFreed && sidecarCostMicros === 0 && priorGenerationCostMicros === 0 && record.model.id === record.response.modelId) {
      const desiredMicros = calculateRollingReservationMicros(0, finalRequestInput, desiredMaxOutputTokens, pricing)
      const [existingReservation] = await db.select({
        status: budgetReservations.status,
        amountMicros: budgetReservations.amountMicros,
        extraReservedMicros: budgetReservations.extraReservedMicros,
      }).from(budgetReservations).where(eq(budgetReservations.responseId, responseId)).limit(1)
      if (
        existingReservation
        && existingReservation.status === 'pending'
        && existingReservation.amountMicros === desiredMicros
        && existingReservation.extraReservedMicros === 0
      ) {
        reservation = { amountMicros: existingReservation.amountMicros, maxOutputTokens: desiredMaxOutputTokens }
      }
    }
    if (!reservation) {
      reservation = await resizeBudgetReservation({
        responseId,
        accruedCostMicros: sidecarCostMicros + priorGenerationCostMicros,
        accruedExtraCostMicros: sidecarCostMicros,
        // Inlined file bytes are not text tokens; reserve for them as the Responses path does for a file_id.
        requestInput: finalRequestInput,
        maxOutputTokens: desiredMaxOutputTokens,
        minimumOutputReservationTokens: record.model.minimumOutputReservationTokens,
        pricing,
      })
    }
    const upstreamPayload = {
      ...requestParameters,
      max_output_tokens: reservation.maxOutputTokens,
      model: record.model.upstreamModelId,
      input: input as never,
      stream: true as const,
      ...backgroundRequestParameter(record.response.executionMode),
      store: false as const,
    }
    if (await isCancellationRequested(responseId)) throw new Error('Generation cancelled')
    const stream = await createUpstreamStream(client, upstreamPayload, { signal, headers: cacheOptions.headers }, responseId)
    lastSnapshotAt = Date.now()
    for await (const rawEvent of stream) {
      signal.throwIfAborted()
      const upstream = rawEvent as unknown as UpstreamEvent
      sequence += 1
      const event: ResponseEvent = {
        responseId,
        sequence,
        type: upstream.type,
        payload: upstream,
        emittedAt: new Date().toISOString(),
      }
      const upstreamResponse = upstream.response as {
        id?: string
        output?: unknown[]
        usage?: unknown
        status?: string
        incomplete_details?: { reason?: string } | null
        error?: { message?: string; code?: string } | null
      } | undefined
      // Only Responses ids can be retrieved later; translated message ids would
      // make a background fallback try to resume a response that does not exist.
      if (upstreamResponse?.id && client.openai && upstreamResponse.id !== upstreamResponseId) {
        upstreamResponseId = upstreamResponse.id
        await db.update(responses).set({ openaiResponseId: upstreamResponse.id }).where(eq(responses.id, responseId))
      }
      output = accumulateStreamOutput(output, event, contextItems)
      outputStarted ||= firstToken.observe(upstream.type, upstream, output)
      if (upstreamResponse?.usage) {
        usage = normalizeUsage(upstreamResponse.usage)
        if (record.model.useProviderCost) providerCostMicros = providerReportedCostMicros(upstreamResponse.usage)
      }
      if (upstreamResponse?.status === 'incomplete') {
        terminalStatus = 'incomplete'
        incompleteDetails = upstreamResponse.incomplete_details ?? null
      } else if (upstreamResponse?.status === 'failed' || upstreamResponse?.status === 'cancelled') {
        terminalStatus = upstreamResponse.status
        terminalError = upstreamResponse.error?.message
          ? { message: upstreamResponse.error.message, ...(upstreamResponse.error.code ? { code: upstreamResponse.error.code } : {}) }
          : null
      } else if (upstreamResponse?.status === 'completed') {
        terminalStatus = 'completed'
      }
      await publishResponseEvent(event)
      latestUpstreamSequence = Number(upstream.sequence_number ?? latestUpstreamSequence)
      pendingEventCount += 1
      const snapshotDue = Date.now() - lastSnapshotAt >= config.RESPONSE_SNAPSHOT_INTERVAL_MS
      const itemBoundary = upstream.type === 'response.output_item.done'
      await flushTelemetry(snapshotDue || itemBoundary)
      if (snapshotDue || itemBoundary) {
        await publishResponseEvent.flush?.()
        lastSnapshotAt = Date.now()
        const updatedAt = new Date()
        await db.update(responses).set({
          output,
          usage,
          lastSequence: sequence,
          upstreamSequence: latestUpstreamSequence,
          updatedAt,
        }).where(eq(responses.id, responseId))
        await publishSnapshot(buildSnapshotFromState({
          response: record.response,
          firstReplyTextAt: publishResponseEvent.firstReplyTextAt(),
          status: 'in_progress',
          sequence,
          output,
          usage,
          error: null,
          updatedAt,
        }), routing)
      }
    }
    cancellation.stop()
    firstToken.clear()
    firstToken.throwIfTimedOut()
    if (cancellation.signal.aborted || await isCancellationRequested(responseId)) {
      throw new Error('Generation cancelled')
    }
    await flushTelemetry(true)
    if (terminalStatus === 'failed' || terminalStatus === 'cancelled') {
      throw new Error(terminalError?.message ?? `Generation ${terminalStatus}`)
    }
    if (record.response.origin === 'web') {
      const outputError = browserChatOutputError(output)
      if (outputError) throw new Error(outputError)
    }
    await publishResponseEvent.flush?.({ terminal: true })
    await persistItems(responseId, output)
    const completedAt = new Date()
    const [terminalRow] = await db.update(responses).set({
      status: terminalStatus,
      output,
      usage,
      error: null,
      incompleteDetails,
      lastSequence: sequence,
      upstreamSequence: latestUpstreamSequence,
      completedAt,
      updatedAt: completedAt,
      searchVector: responseSearchVectorSql(record.response.input, output),
      compactionStrategy: responseCompactionStrategy(output, false),
    }).where(eq(responses.id, responseId)).returning({ firstReplyTextAt: responses.firstReplyTextAt })
    // The answer is already completed; releasing unused budget is best effort.
    await retainBudgetReservation(responseId, sidecarCostMicros + priorGenerationCostMicros + (usage ? providerCostMicros ?? calculateCostMicros(usage, pricing) : 0), sidecarCostMicros).catch((error) => {
      console.warn(JSON.stringify({ level: 'warn', service: 'pulpo-worker', event: 'billing.retain_failed', responseId, error: safeErrorMessage(error) }))
    })
    const postTasks: PostResponseTaskResult = terminalStatus === 'completed' ? await runPostResponseTasks(record, record, output, requestLog.id) : { costMicros: 0 }
    if (postTasks.error) console.warn(JSON.stringify({ level: 'warn', service: 'pulpo-worker', event: 'post_response_tasks.failed', responseId, error: safeErrorMessage(postTasks.error) }))
    const postTaskCostMicros = postTasks.costMicros
    await settleCompletedResponse({
      responseId,
      usage,
      latencyMs: Date.now() - startedAt,
      providerCostMicros,
      additionalCostMicros: sidecarCostMicros + priorGenerationCostMicros + postTaskCostMicros,
    })
    await db.update(chats).set({ updatedAt: completedAt }).where(eq(chats.id, record.response.chatId))
    await publishSnapshot(buildSnapshotFromState({
      response: record.response,
      firstReplyTextAt: terminalRow?.firstReplyTextAt?.toISOString() ?? publishResponseEvent.firstReplyTextAt(),
      status: terminalStatus,
      sequence,
      output,
      usage,
      error: null,
      updatedAt: completedAt,
    }), routing)
    return { status: terminalStatus, output, usage, openaiResponseId: upstreamResponseId }
  } catch (caughtError) {
    cancellation.stop()
    firstToken.clear()
    const error = firstToken.error ?? caughtError
    const attemptId = diagnosticContext.getStore()?.modelCallId
    if (attemptId && usage && usage.totalTokens > 0) {
      await db.update(generationAttempts).set({
        inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, cacheWriteTokens: usage.cacheWriteTokens,
        outputTokens: usage.outputTokens, reasoningTokens: usage.reasoningTokens,
        costMicros: providerCostMicros ?? calculateCostMicros(usage, pricing),
      }).where(eq(generationAttempts.id, attemptId))
    }
    await flushTelemetry(true).catch(() => undefined)
    await publishResponseEvent.flush?.({ terminal: true }).catch(() => undefined)
    const cancelled = cancellation.signal.aborted || await isCancellationRequested(responseId)
    if (cancelled && record.response.executionMode === 'background' && upstreamResponseId && client.openai) {
      await client.openai.responses.cancel(upstreamResponseId, { maxRetries: 0, timeout: 5_000 }).catch(() => undefined)
    }
    const completedAt = new Date()
    const errorBody = cancelled ? null : { message: safeErrorMessage(error), ...upstreamErrorFields(error) }
    const nextStatus: typeof responses.$inferSelect.status = cancelled ? 'cancelled' : options.willRetry ? 'queued' : 'failed'
    const [terminalRow] = await db.update(responses).set({
      status: nextStatus,
      error: errorBody,
      // The cursor and the body must describe the same point in the stream.
      // Deltas since the last periodic snapshot otherwise disappear on reload.
      output,
      usage,
      lastSequence: sequence,
      upstreamSequence: latestUpstreamSequence,
      completedAt: cancelled || !options.willRetry ? completedAt : null,
      updatedAt: completedAt,
      ...(output.length > 0 ? { searchVector: responseSearchVectorSql(record.response.input, output) } : {}),
    }).where(eq(responses.id, responseId)).returning({ firstReplyTextAt: responses.firstReplyTextAt })
    if (cancelled || !options.willRetry) {
      await settleWithSidecars({
        responseId,
        usage,
        latencyMs: Date.now() - startedAt,
        providerCostMicros,
        additionalCostMicros: sidecarCostMicros + priorGenerationCostMicros,
      })
      await publishSnapshot(buildSnapshotFromState({
        response: record.response,
        firstReplyTextAt: terminalRow?.firstReplyTextAt?.toISOString() ?? publishResponseEvent.firstReplyTextAt(),
        status: nextStatus,
        sequence,
        output,
        usage,
        error: errorBody,
        updatedAt: completedAt,
      }), routing)
    }
    if (!cancelled) throw new GenerationAttemptError(safeErrorMessage(error), outputStarted, error)
    return { status: 'cancelled', output, usage, openaiResponseId: upstreamResponseId }
  }
}

/** A context overflow before any output is retried once with a forced compaction. */
async function canCompactAfterOverflow(
  error: unknown,
  model: typeof models.$inferSelect,
  response: typeof responses.$inferSelect,
): Promise<boolean> {
  // Read the attempt's output only for an actual overflow.
  if (!isContextOverflowError(error)) return false
  const [current] = await db.select({ output: responses.output }).from(responses).where(eq(responses.id, response.id)).limit(1)
  return canRetryOverflowWithCompaction({
    error,
    enabled: model.compactionEnabled,
    hasHistory: Boolean(response.parentResponseId),
    modelId: model.id,
    output: current?.output,
  })
}

/** Provider status, code, and param persisted with a failure so public clients see the real rejection. */
function upstreamErrorFields(error: unknown): { upstream?: { status: number; code?: string; param?: string; type?: string } } {
  const source = error instanceof GenerationAttemptError && error.upstreamError ? error.upstreamError : error
  const details = upstreamErrorDetails(source)
  if (details.status === undefined) return {}
  return { upstream: {
    status: details.status,
    ...(details.code ? { code: details.code } : {}),
    ...(details.param ? { param: details.param } : {}),
    ...(details.type ? { type: details.type } : {}),
  } }
}

const MAX_UPSTREAM_PARAMETER_STRIPS = 3

/**
 * Open the upstream stream, dropping parameters the provider explicitly rejects.
 * Providers differ on which sampling knobs each model accepts; a request should
 * degrade to the provider's defaults rather than fail on a knob the client set.
 */
async function createUpstreamStream<Payload extends Record<string, unknown> & { stream: true; model: string }>(
  client: UpstreamTextClient,
  payload: Payload,
  options: { signal: AbortSignal; headers?: Record<string, string> },
  responseId: string,
) {
  return withStrippedParameters(payload, responseId, (current) => client.responses.create(current, options))
}

async function withStrippedParameters<Payload extends Record<string, unknown>, Result>(
  payload: Payload,
  responseId: string,
  create: (payload: Payload) => Promise<Result>,
): Promise<Result> {
  let current: Payload = payload
  for (let strips = 0; ; strips += 1) {
    try {
      return await create(current)
    } catch (error) {
      const parameter = strips < MAX_UPSTREAM_PARAMETER_STRIPS ? strippableUpstreamParameter(error, current) : undefined
      if (!parameter) throw error
      console.info(JSON.stringify({ level: 'info', service: 'pulpo-worker', event: 'upstream.parameter_stripped', responseId, parameter, message: safeErrorMessage(error) }))
      current = Object.fromEntries(Object.entries(current).filter(([key]) => key !== parameter)) as Payload
    }
  }
}

export async function processGeneration(responseId: string): Promise<void> {
  const [base] = await db.select({
    response: responses,
    model: models,
    provider: providerConnections,
    log: requestLogs,
    chatDeletedAt: chats.deletedAt,
    chatTemporary: chats.temporary,
    chatExpiresAt: chats.expiresAt,
  })
    .from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .innerJoin(models, eq(responses.modelId, models.id))
    .innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id))
    .innerJoin(requestLogs, eq(requestLogs.responseId, responses.id))
    .where(eq(responses.id, responseId)).limit(1)
  if (!base || ['completed', 'incomplete', 'cancelled', 'failed'].includes(base.response.status)) return
  const failureLog = base.log
  const chatRetention = { temporary: base.chatTemporary, expiresAt: base.chatExpiresAt }
  if (base.chatDeletedAt || temporaryChatIsExpired(chatRetention) || normalChatIsExpired(chatRetention)) {
    const now = new Date()
    await db.update(responses).set({ status: 'cancelled', completedAt: now, updatedAt: now }).where(eq(responses.id, responseId))
    await releaseBudget(responseId)
    return
  }
  let codexAllowed: boolean | undefined
  if (base.model.providerConnectionId === CODEX_PROVIDER_ID) {
    const started = await startCodexGeneration(responseId)
    if (started === null) return
    codexAllowed = started
    if (!codexAllowed) {
      await failGeneration(codexDisabledError())
      return
    }
  }
  if (base.response.agentMode || base.response.phone) {
    await processAgentGeneration(responseId, codexAllowed, {
      record: { response: base.response, model: base.model, provider: base.provider },
      requestLog: base.log,
      chatTemporary: base.chatTemporary,
    })
    return
  }
  let model: typeof models.$inferSelect | undefined = base.model
  let fallbackFrom: string | null = null
  let attemptLimit = primaryModelAttemptLimit(base.model)
  let retryDelaySeconds = base.model.retryDelaySeconds
  let lastError: unknown
  // The model whose context overflowed once; its later attempts compact first.
  let overflowCompactionModelId: string | undefined
  const visited = new Set<string>()

  while (model && visited.size < MAX_MODEL_CHAIN_LENGTH && !visited.has(model.id)) {
    if (model.providerConnectionId === CODEX_PROVIDER_ID) {
      codexAllowed ??= await codexEnabled()
      if (!codexAllowed) {
        lastError = codexDisabledError()
        break
      }
    }
    visited.add(model.id)
    if (await isModelSticky(redis, model.id) && model.fallbackModelId) {
      const source = model
      fallbackFrom = model.id
      ;[model] = await db.select().from(models).where(and(eq(models.id, model.fallbackModelId), eq(models.enabled, true))).limit(1)
      attemptLimit = fallbackModelAttemptLimit(source)
      retryDelaySeconds = source.retryDelaySeconds
      await db.update(requestLogs).set({ stickyFallbackUsed: true, fallbackUsed: true, currentModelId: model?.id ?? null, updatedAt: new Date() }).where(eq(requestLogs.id, base.log.id))
      await publishAdminUsage(base.log.id, true)
      continue
    }
    let actualPricing: Awaited<ReturnType<typeof getActivePricing>> | undefined
    for (let attempt = 0; attempt < attemptLimit; attempt += 1) {
      const attemptId = newId()
      const attemptStarted = Date.now()
      const isFirstAttempt = attempt === 0
        && fallbackFrom === null
        && overflowCompactionModelId === undefined
        && base.response.status === 'queued'
        && base.log.status === 'queued'
        && base.log.startedAt === null
        && base.log.currentRetryAttempt === 0
        && !base.log.ocrStatus
        && base.response.lastSequence === 0
      await Promise.all([
        db.insert(generationAttempts).values({ id: attemptId, requestLogId: base.log.id, modelId: model.id, upstreamModelId: model.upstreamModelId, source: base.log.origin, purpose: 'generation', retryAttempt: attempt + 1, fallbackFromModelId: fallbackFrom }),
        db.update(requestLogs).set({ status: 'in_progress', startedAt: base.log.startedAt ?? new Date(), currentModelId: model.id, currentRetryAttempt: attempt + 1, currentTurnNumber: null, retryCount: sql`${requestLogs.retryCount} + ${attempt > 0 ? 1 : 0}`, fallbackUsed: fallbackFrom !== null, updatedAt: new Date() }).where(eq(requestLogs.id, base.log.id)),
      ])
      void publishAdminUsage(base.log.id, true).catch(() => undefined)
      const attemptMetadata = { retryAttempt: attempt + 1, fallbackFromModelId: fallbackFrom }
      try {
        const pricing = (actualPricing ??= await getActivePricing(model.id))
        await db.update(responses).set({ pricingVersionId: pricing.id, actualModelId: model.id }).where(eq(responses.id, responseId))
        const completed = await withDiagnosticContext(
          { requestLogId: base.log.id, modelCallId: attemptId, purpose: 'generation', metadata: attemptMetadata },
          () => processGenerationAttempt(responseId, model!.id, {
            willRetry: true,
            forceCompaction: overflowCompactionModelId === model!.id,
            preloaded: {
              response: isFirstAttempt ? base.response : undefined,
              model: model!,
              provider: model!.id === base.model.id ? base.provider : undefined,
              requestLog: base.log,
              chatTemporary: base.chatTemporary,
              pricing,
              isFirstAttempt,
            },
          }),
        )
        const terminal = completed ?? (await db.select({
          status: responses.status, output: responses.output, usage: responses.usage, openaiResponseId: responses.openaiResponseId,
        }).from(responses).where(eq(responses.id, responseId)).limit(1))[0]
        if (model.providerConnectionId === CODEX_PROVIDER_ID) await recordReconstructedDiagnostic({ requestLogId: base.log.id, modelCallId: attemptId, purpose: 'generation', providerId: CODEX_PROVIDER_ID, modelId: model.id, upstreamModelId: model.upstreamModelId }, { input: base.response.input, parameters: base.response.parameters }, { output: terminal?.output, usage: terminal?.usage }, attemptMetadata, terminal?.status ?? 'completed')
        const usage = terminal?.usage as ResponseUsage | null
        const durationMs = Date.now() - (base.log.startedAt ?? base.log.createdAt).getTime()
        const [costRow] = await db.execute<{ cost: string }>(sql`select coalesce(sum(cost_micros), 0)::text as cost from usage_events where response_id = ${responseId}`)
        await db.transaction(async (tx) => {
          await tx.update(generationAttempts).set({
            status: terminal?.status === 'cancelled' || terminal?.status === 'failed' ? terminal.status : 'completed',
            durationMs: Date.now() - attemptStarted, upstreamResponseId: terminal?.openaiResponseId,
            inputTokens: usage?.inputTokens ?? 0, cachedInputTokens: usage?.cachedInputTokens ?? 0, cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
            outputTokens: usage?.outputTokens ?? 0, reasoningTokens: usage?.reasoningTokens ?? 0,
            costMicros: Number(costRow?.cost ?? 0), completedAt: new Date(),
          }).where(eq(generationAttempts.id, attemptId))
          await tx.update(responses).set({ actualModelId: model!.id }).where(eq(responses.id, responseId))
          await tx.update(requestLogs).set({
            status: terminal?.status ?? 'completed', actualModelId: model!.id, currentModelId: model!.id,
            inputTokens: usage?.inputTokens ?? 0, cachedInputTokens: usage?.cachedInputTokens ?? 0, cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
            outputTokens: usage?.outputTokens ?? 0, reasoningTokens: usage?.reasoningTokens ?? 0,
            costMicros: Number(costRow?.cost ?? 0), durationMs,
            tokensPerSecond: durationMs > 0 ? completionTokensPerSecond(durationMs, usage?.outputTokens ?? 0) : null,
            completedAt: new Date(), updatedAt: new Date(),
          }).where(eq(requestLogs.id, base.log.id))
        })
        if (isSlowCompletion(model, durationMs, usage?.outputTokens ?? 0)) await markModelSticky(redis, model, 'slow_completion')
        await publishAdminUsage(base.log.id, true)
        return
      } catch (error) {
        if (model.providerConnectionId === CODEX_PROVIDER_ID) await recordReconstructedDiagnostic({ requestLogId: base.log.id, modelCallId: attemptId, purpose: 'generation', providerId: CODEX_PROVIDER_ID, modelId: model.id, upstreamModelId: model.upstreamModelId }, { input: base.response.input }, { error: safeErrorMessage(error) }, { failureStage: 'application', ...attemptMetadata }, 'failed')
        lastError = error
        const category = classifyGenerationError(error)
        await db.update(generationAttempts).set({ status: 'failed', errorCategory: category, errorMessage: safeErrorMessage(error), durationMs: Date.now() - attemptStarted, completedAt: new Date() }).where(eq(generationAttempts.id, attemptId))
        if (!overflowCompactionModelId && await canCompactAfterOverflow(error, model, base.response)) {
          // One extra attempt that compacts before resending.
          overflowCompactionModelId = model.id
          attemptLimit += 1
          continue
        }
        if (!canFallbackAfterGenerationError(error)) { model = undefined; break }
        attemptLimit = incompleteStreamAttemptLimit(attemptLimit, error instanceof Error ? error.message : undefined, Boolean(model.fallbackModelId))
        if (attempt + 1 < attemptLimit && retryDelaySeconds > 0) await new Promise((resolve) => setTimeout(resolve, retryDelaySeconds * 1000))
      }
    }
    if (!model) break
    await markModelSticky(redis, model, classifyGenerationError(lastError))
    const source = model
    fallbackFrom = model.id
    if (!model.fallbackModelId) { model = undefined; break }
    ;[model] = await db.select().from(models).where(and(eq(models.id, model.fallbackModelId), eq(models.enabled, true))).limit(1)
    attemptLimit = fallbackModelAttemptLimit(source)
    retryDelaySeconds = source.retryDelaySeconds
    await db.update(requestLogs).set({ fallbackUsed: true, currentModelId: model?.id ?? null, updatedAt: new Date() }).where(eq(requestLogs.id, base.log.id))
    await publishAdminUsage(base.log.id, true)
  }

  await failGeneration(lastError)

  async function failGeneration(error: unknown): Promise<void> {
    const message = safeErrorMessage(error)
    const category = classifyGenerationError(error)
    const completedAt = new Date()
    const errorPayload = { message, category, ...(error instanceof Error && 'code' in error ? { code: error.code } : {}), ...upstreamErrorFields(error) }
    let terminal: typeof responses.$inferSelect | undefined
    await db.transaction(async (tx) => {
      const updateQuery = tx.update(responses).set({ status: 'failed', error: errorPayload, completedAt, updatedAt: completedAt }).where(eq(responses.id, responseId))
      if (typeof (updateQuery as { returning?: unknown }).returning === 'function') {
        ;[terminal] = await updateQuery.returning()
      } else {
        await updateQuery
        terminal = { ...base!.response, status: 'failed', error: errorPayload, completedAt, updatedAt: completedAt }
      }
      await tx.update(requestLogs).set({ status: 'failed', errorCategory: category, errorMessage: message, durationMs: Date.now() - (failureLog.startedAt ?? failureLog.createdAt).getTime(), completedAt, updatedAt: completedAt }).where(eq(requestLogs.id, failureLog.id))
    })
    const [incurred] = await db.select({ total: sql<number>`coalesce(sum(${generationAttempts.costMicros}), 0)::bigint` })
      .from(generationAttempts).where(eq(generationAttempts.requestLogId, failureLog.id))
    const incurredCostMicros = Number(incurred?.total ?? 0)
    if (incurredCostMicros > 0) {
      await settleBudget({ responseId, usage: terminal?.usage as ResponseUsage ?? EMPTY_USAGE,
        latencyMs: Date.now() - (failureLog.startedAt ?? failureLog.createdAt).getTime(), costMicrosOverride: incurredCostMicros })
      await db.update(requestLogs).set({ costMicros: incurredCostMicros }).where(eq(requestLogs.id, failureLog.id))
    } else await releaseBudget(responseId)
    if (terminal) await publishSnapshot(toSnapshot(terminal), { userId: terminal.userId, chatId: terminal.chatId })
    await publishAdminUsage(failureLog.id, true)
  }
}
