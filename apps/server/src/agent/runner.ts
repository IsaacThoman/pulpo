import { publicOutputTokenLimit } from '../responses/upstream-request.js'
import { diagnosticPayload } from '../logging/diagnostic-sanitizer.js'
import { diagnosticFetch } from '../logging/diagnostic-fetch.js'
import { recordReconstructedDiagnostic } from '../logging/provider-diagnostics.js'
import { createImageGenerationTools } from '../image-generation/tool.js'
import { selectedImageModel, executeImageGeneration, recoverSavedImageGenerations } from '../image-generation/service.js'
import { Agent, type AgentEvent, type AgentMessage } from '@earendil-works/pi-agent-core'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy'
import { mistralConversationsApi } from '@earendil-works/pi-ai/api/mistral-conversations.lazy'
import { googleGenerativeAIApi } from '@earendil-works/pi-ai/api/google-generative-ai.lazy'
import { anthropicAgentReasoning, chatCompletionsSamplingParameters, explicitReasoningEffort, googleAgentPayload, googleAgentReasoning, mistralAgentPayload, piModelForProvider } from '../upstream/pi-model.js'
import type { Api, AssistantMessage, Context, Message, Model, SimpleStreamOptions, ThinkingLevel, ToolChoice } from '@earendil-works/pi-ai'
import { agentCostLimitMicros, findCostLimitItem, findCostLimitItems, findFilesPermissionItems, findPhoneConfirmationItems, isComputerFolderMode, toolImagePreviewSchema, webSourceSchema, type ClientFeature, type FilesPermissionItem, type ToolImagePreview, type CompactionItem, type ComputerChangesItem, type CostLimitItem, type FileChangesItem, type PhoneConfirmationItem, type RecallItem, type ResponseSnapshot, type ToolUsageLimitErrorCode } from '@pulpo/contracts'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { db } from '../database/client.js'
import { agentRuns, attachments, generationAttempts, models, providerConnections, requestLogs, responses, toolExecutions } from '../database/schema.js'
import { decryptSecret } from '../lib/crypto.js'
import { AppError } from '../lib/errors.js'
import { getConfig } from '../config.js'
import { newId } from '../lib/ids.js'
import { parseAgentSettings, parseAuthSettings, parseWebToolsSettings } from '../settings/application-settings.js'
import { getApplicationSetting } from '../settings/cache.js'
import { isCancellationRequested, createResponseEventPublisher, publishSnapshot } from '../responses/events.js'
import { toSnapshot } from '../responses/service.js'
import { responseCompactionStrategy, responseSearchVectorSql } from '../responses/search-vector.js'
import { persistResponseItems } from '../responses/storage.js'
import { extendBudgetReservationFixedCost, getActivePricing, releaseBudget, resizeBudgetReservation, retainBudgetReservation, settleBudget } from '../accounting/service.js'
import { releaseWorkspaceForChat, WorkspaceManager } from './controller.js'
import { COMPUTER_UNAVAILABLE_MESSAGE, COMPUTER_UNAVAILABLE_USER_MESSAGE, ComputerWorkspace, describeComputer } from './computer-workspace.js'
import { computerChangesItem as buildComputerChangesItem, routeRelayRequests } from './computer-relay.js'
import { createComputerFolderRelay, describeComputerFolder } from '../computer/folder-relay.js'
import { expirePhoneConfirmation, phoneConfirmationRequest, redisPhoneConfirmationAnswers, waitForPhoneConfirmationDecision } from '../phone/confirmation.js'
import { phoneAssistantPrompt, phoneToolsAddendum } from '../phone/prompt.js'
import { createPhoneTools } from '../phone/tools.js'
import type { AgentWorkspace, WorkspaceLeaseEvent } from './workspace.js'
import { createWorkspaceTools } from './tools.js'
import { createAppTools, toolShowsImage } from './app-tools.js'
import { publishAdminUsage } from '../admin/usage-events.js'
import { buildAgentSystemPrompt, buildAgentUserPrompt, buildToolsDisabledSystemPrompt, cloudAgentPrompt, computerAgentPrompt, withoutAgentTools } from './policy.js'
import { runPostResponseTasks, type PostResponseTaskResult } from '../responses/post-tasks.js'
import { calculateCostMicros, workspaceBillableMinutes, workspaceHoldMicros, workspaceUsageMicros } from '../accounting/pricing.js'
import { truncateUtf8 } from './output.js'
import { buildAgentOutput, nextAgentDisplayTurn, type ToolTimelineItem } from './timeline.js'
import { messagesForPersistence } from './context.js'
import { basename, win32 } from 'node:path'
import { storeToolImagePreview } from '../attachments/tool-image-preview.js'
import { storeGeneratedAttachment } from '../attachments/generated.js'
import type { AttachmentTimelineItem } from './timeline.js'
import { prepareResearchBatch, serialOperations } from './research-batch.js'
import { createWebProviderClients, createWebTools, type WebProviderExecution } from './web-tools.js'
import { createModelImageInterceptor, interceptAgentContextImages } from '../responses/image-ocr.js'
import { renderCompactedPiHistory } from '../compaction/pi-history.js'
import { hasUserMessagesCompaction } from '../compaction/checkpoint.js'
import { agentSummaryContext, agentSummaryText, completeAgentSummary, createAgentCompactor, interruptedCompactionItems, llmMessages, type AgentRequestFrame } from './compaction.js'
import { hardContextLimit, summaryMaxOutputTokens } from '../compaction/policy.js'
import { CompactionError, CompactionOverflowError } from '../compaction/summarize.js'
import { piContextTokens } from '../compaction/tokens.js'
import { isInsufficientBalanceError, trackBilledInternalModelCall } from '../responses/model-calls.js'
import { codexContextFailureMessage, contextOverflowErrorMessage, contextOverflowOutcome, isContextFailure } from './context-budget.js'
import { sanitizeOutputForClient } from '../responses/public-output.js'
import { providerCacheRequestOptions, providerPromptCacheParameters } from '../responses/provider-cache.js'
import { agentSnapshotIsDue } from './snapshot-policy.js'
import { lineageFromLeaf } from '../messages/branching.js'
import { responseUserAttachmentIds } from '../messages/input.js'
import { responseInputText } from '../messages/input.js'
import { createGenerationMemoryTools } from './memory-tools.js'
import { describeFileScope } from '../files/agent/prompt.js'
import { createFilesRelay } from '../files/agent/relay.js'
import { replyFilesAccess } from './reply-files.js'
import { loadChatFileScope } from '../files/agent/scope.js'
import { filesPermissionRequest, redisFilesPermissionAnswers, waitForFilesPermissionDecision } from '../files/agent/permission.js'
import { HISTORY_LOOKUP_GUIDANCE, recallDiagnostics } from '../responses/memory-context.js'
import { agentAttemptMessages, refreshAgentAttempt } from './attempt-context.js'
import { loadGenerationContext, type GenerationContext } from '../responses/generation-context.js'
import { withGenerationTimeContext } from '../responses/time-context.js'
import { agentRunDisplayState, INTERRUPTED_TOOL_RESULT_TEXT, messagesFromAgentContext, resolveAgentParentMessages, resumableAgentMessages, resumedRunContinues } from './history.js'
import { agentSamplingParameters, resolveAgentModelParameters } from './model-parameters.js'
import { redis } from '../redis.js'
import {
  MAX_MODEL_CHAIN_LENGTH,
  classifyGenerationError,
  completionTokensPerSecond,
  isModelSticky,
  isSlowCompletion,
  markModelSticky,
} from '../responses/fallback-policy.js'
import { agentModelAttemptLimit, agentStreamEventHasSubstantiveOutput, assistantMessageHasOutput, canFallbackAgentTurn, nextAgentRetryAttempt, resolveStickyFallbackIndex } from './fallback-policy.js'
import { projectNextAgentResponseEvent, selectAgentResponseCheckpoint } from './streaming-snapshot.js'
import { createFirstTokenTimeout, type FirstTokenTimeout } from './first-token-timeout.js'
import { createProviderCostCapture } from './provider-cost.js'
import { detailedPayloadCaptureIsActive } from '../logging/detailed-payload-retention.js'
import { loadAgentPromptImages } from './prompt-images.js'
import { adaptToolResultImagesForProvider, withoutStaleAppPictures, type ToolResultImageMode } from './tool-result-images.js'
import { boundToolOutputContent, boundToolResultMessages } from './tool-output-budget.js'
import { CODEX_PROVIDER_ID } from '../codex/constants.js'
import { codexEnabled } from '../codex/policy.js'
import { codexErrorRequiresReauthentication, createCodexModels, markCodexReauthenticationRequired, safeCodexErrorMessage } from '../codex/credential-store.js'
import { codexInferenceReferenceCostMicros } from '../codex/reference-cost.js'
import { agentSettlementAmounts } from './settlement.js'
import { costLimitPause, redisCostLimitApproval, waitForCostLimitDecision } from './cost-limit.js'
import { createThoughtSignatureStore, isGeminiApiBaseUrl } from '../upstream/thought-signatures.js'
import { streamAnthropicWithThinkingBinding } from '../upstream/anthropic-thinking-binding.js'
import { searchQuickAnswerInstructions, searchQuickAnswerScope } from '../search/quick-answer-policy.js'

function toolResultText(result: unknown): string {
  const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content
  return content?.flatMap((part) => part.type === 'text' ? [part.text ?? ''] : []).join('\n') ?? ''
}

function toolResultDetails(result: unknown): Record<string, unknown> {
  const details = (result as { details?: unknown } | undefined)?.details
  return details && typeof details === 'object' ? details as Record<string, unknown> : {}
}

function nonNegativeMicros(value: unknown): number {
  const amount = Number(value ?? 0)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : 0
}

async function finalizeUnhandledAgentFailure(responseId: string, error: unknown): Promise<void> {
  const [state] = await db.select({ response: responses, requestLog: requestLogs })
    .from(responses)
    .leftJoin(requestLogs, eq(requestLogs.responseId, responses.id))
    .where(eq(responses.id, responseId))
    .limit(1)
  if (!state || ['completed', 'failed', 'cancelled', 'incomplete'].includes(state.response.status)) return

  const message = error instanceof Error ? error.message : String(error)
  const category = classifyGenerationError(error)
  const completedAt = new Date()
  const errorBody = { message, category }
  await db.transaction(async (tx) => {
    await tx.update(responses).set({
      status: 'failed',
      error: errorBody,
      completedAt,
      updatedAt: completedAt,
    }).where(eq(responses.id, responseId))
    await tx.update(agentRuns).set({
      status: 'failed',
      error: message,
      completedAt,
      updatedAt: completedAt,
    }).where(eq(agentRuns.responseId, responseId))
    if (state.requestLog) {
      await tx.update(requestLogs).set({
        status: 'failed',
        errorCategory: category,
        errorMessage: message,
        durationMs: Math.max(0, completedAt.getTime() - (state.requestLog.startedAt ?? state.requestLog.createdAt).getTime()),
        completedAt,
        updatedAt: completedAt,
      }).where(eq(requestLogs.id, state.requestLog.id))
    }
  })
  await releaseBudget(responseId)
  await publishSnapshot(toSnapshot({
    ...state.response,
    status: 'failed',
    error: errorBody,
    updatedAt: completedAt,
  }), { userId: state.response.userId, chatId: state.response.chatId })
  if (state.requestLog) await publishAdminUsage(state.requestLog.id, true)
}

export interface AgentGenerationPreloaded {
  record: {
    response: typeof responses.$inferSelect
    model: typeof models.$inferSelect
    provider: typeof providerConnections.$inferSelect
  }
  requestLog?: typeof requestLogs.$inferSelect
  chatTemporary?: boolean
}

export async function processAgentGeneration(
  responseId: string,
  codexAllowed?: boolean,
  preloaded?: AgentGenerationPreloaded,
): Promise<void> {
  const startedAt = Date.now()
  let quickAnswerChatId: string | undefined
  try {
    const record = preloaded?.record ?? (await db.select({ response: responses, model: models, provider: providerConnections })
      .from(responses).innerJoin(models, eq(responses.modelId, models.id)).innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id))
      .where(eq(responses.id, responseId)).limit(1))[0]
    if (!record || (!record.response.agentMode && !record.response.phone)) return
    if (record.response.agentMode && record.response.idempotencyScope === searchQuickAnswerScope) quickAnswerChatId = record.response.chatId
    if (['completed', 'cancelled'].includes(record.response.status)) return
    await runAgentGeneration(record, codexAllowed, startedAt, preloaded)
  } catch (error) {
    await finalizeUnhandledAgentFailure(responseId, error)
    throw error
  } finally {
    if (quickAnswerChatId) {
      // The inline run owns its workspace even when the chat continues in Pulpo.
      await releaseWorkspaceForChat(quickAnswerChatId, responseId).catch((error: unknown) => {
        console.warn(JSON.stringify({
          level: 'warn', service: 'pulpo-worker', event: 'search.workspace_release.failed', responseId,
          error: error instanceof Error ? error.message : String(error),
        }))
      })
    }
  }
}

async function runAgentGeneration(record: {
  response: typeof responses.$inferSelect
  model: typeof models.$inferSelect
  provider: typeof providerConnections.$inferSelect
}, initialCodexAllowed: boolean | undefined, startedAt: number, preloaded?: AgentGenerationPreloaded): Promise<void> {
  const responseId = record.response.id
  const config = getConfig()
  const requestLog = preloaded?.requestLog ?? (await db.select().from(requestLogs).where(eq(requestLogs.responseId, responseId)).limit(1))[0]
  if (!requestLog) throw new Error('Request log is missing')
  const [settingsValue, webToolsValue, generation, attachmentSettingsValue] = await Promise.all([
    getApplicationSetting('agent'),
    getApplicationSetting('webTools'),
    loadGenerationContext(record.response, preloaded?.chatTemporary, requestLog.apiKeyId),
    getApplicationSetting('auth'),
  ])
  const settings = parseAgentSettings(settingsValue)
  const phoneSelection = record.response.phone ?? null
  const phoneOnly = phoneSelection !== null && !record.response.agentMode
  if (phoneSelection && (!settings.phoneToolsAccess || !record.model.agentEnabled)) throw new Error('Phone tools are no longer available')
  if (!phoneOnly && (!settings.enabled || !record.model.agentEnabled)) throw new Error('Agent mode is no longer available')
  const quickAnswer = record.response.idempotencyScope === searchQuickAnswerScope
  const workspaceDesktop = settings.workspaceDesktop && !quickAnswer
  const answerInstructions = quickAnswer ? searchQuickAnswerInstructions : ''
  const webToolsSettings = parseWebToolsSettings(webToolsValue)
  let currentGeneration = generation
  const { chat: chatState, memory } = generation
  const { recallItem } = memory
  const costLimitMicros = agentCostLimitMicros(generation.values)
  // "This computer": with full access the tools run on the user's computer instead of a cloud
  // workspace; the folder modes keep the cloud workspace and reach the folder through `pulpo computer`.
  const computerSelection = record.response.agentMode ? record.response.computer ?? null : null
  if (computerSelection && !settings.computerAccess) throw new Error('Using this computer is turned off for Pulpo Agent')
  const computerSession = computerSelection ? { userId: record.response.userId, sessionId: computerSelection.sessionId } : undefined
  const computerFolderMode = computerSelection && isComputerFolderMode(computerSelection.access) ? computerSelection.access : undefined
  // Asked before the prompt is written, since it names the computer's shell and folders. A computer
  // that does not answer fails the reply as soon as it starts (see ensureLease below).
  const computerDescribed = computerSelection?.access === 'full' && computerSession ? describeComputer(computerSession) : undefined
  const computerDescription = await computerDescribed?.catch(() => undefined)
  const computerFullAccess = computerDescribed !== undefined
  // Saving the chat in Pulpo does not grant the original inline run more access.
  const isolatedChat = quickAnswer || Boolean(chatState?.temporary)
  // Files attached to the chat, reached only through `pulpo files` in the shell and only while Files
  // is on; a full-access reply has them when the computer's app can run `pulpo files`.
  const filesAccess = replyFilesAccess({
    filesEnabled: parseAuthSettings(attachmentSettingsValue).filesEnabled,
    adminChat: record.response.origin === 'admin_chat',
    temporary: isolatedChat,
    computer: computerFullAccess ? { description: computerDescription } : undefined,
  })
  const filesAllowed = !phoneOnly && filesAccess.allowed
  const fileScope = filesAllowed ? await loadChatFileScope(record.response.userId, record.response.chatId) : null
  // Only an app that said it can show the request is asked; otherwise the reply would wait for nobody.
  const canAskToBrowseFiles = record.response.clientFeatures.includes('files-permission' satisfies ClientFeature)
  const fileScopeContext = fileScope ? describeFileScope(fileScope, { canAskToBrowse: canAskToBrowseFiles, mirror: filesAccess.mirror }) : ''
  let toolsDisabled = record.response.agentMode && record.response.agentCapacityAction === 'continue_without_agent'
  const computerFolderContext = computerFolderMode && computerSelection?.folder
    ? describeComputerFolder({ folder: computerSelection.folder, mode: computerFolderMode })
    : ''
  const phoneContext = phoneSelection && !phoneOnly ? phoneToolsAddendum(phoneSelection) : ''
  const attemptPrompt = (context: GenerationContext, now = Date.now()) => {
    const { customInstructions, quizzes, memory, episodicEnabled } = context
    const { memoryContext, recallContext } = memory
    const interactive = !quickAnswer && !phoneSelection?.voiceReply
    const base = toolsDisabled
      ? buildToolsDisabledSystemPrompt(record.model.systemPrompt, customInstructions, memoryContext, { quizzes, interactive })
      : buildAgentSystemPrompt(
        record.model.systemPrompt,
        record.model.agentInstructions,
        customInstructions,
        memoryContext,
        phoneOnly ? phoneAssistantPrompt(phoneSelection, { quizzes })
          : computerFullAccess ? computerAgentPrompt(computerDescription, { quizzes, interactive })
            : cloudAgentPrompt({ screen: workspaceDesktop, quizzes, interactive }),
      )
    const prompt = toolsDisabled ? [base, recallContext, answerInstructions]
      : [base, fileScopeContext, computerFolderContext, phoneContext, recallContext,
          memory.enabled && episodicEnabled && HISTORY_LOOKUP_GUIDANCE, answerInstructions]
    return withGenerationTimeContext(prompt.filter(Boolean).join('\n\n'), record.response, now)
  }
  const [existingRun] = await db.select().from(agentRuns).where(eq(agentRuns.responseId, responseId)).limit(1)
  const resumedDisplay = existingRun ? agentRunDisplayState(existingRun.context) : undefined
  const needParentMessages = !existingRun || resumedDisplay?.displayStart === undefined
  let parentMessages: AgentMessage[] = []
  let lineageCompacted = false
  if (record.response.parentResponseId) {
    if (typeof db.execute === 'function') {
      const cteRows = await db.execute<{
        id: string
        parent_response_id: string | null
        compaction_strategy: string | null
        maybe_user_messages_compaction: boolean
        has_agent_messages: boolean
      }>(sql`
        with recursive lineage as (
          select
            r.id,
            r.parent_response_id,
            r.compaction_strategy,
            case
              when r.compaction_strategy is not null then (r.compaction_strategy in ('user_messages', 'agent_user_messages'))
              else (r.output like '%"pulpo_compaction"%' and r.output like '%"user_messages"%' and r.output like '%"completed"%')
            end as maybe_user_messages_compaction
          from responses r
          where r.id = ${record.response.parentResponseId}::uuid
            and r.chat_id = ${record.response.chatId}::uuid
            and r.deleted_at is null
          union
          select
            p.id,
            p.parent_response_id,
            p.compaction_strategy,
            case
              when p.compaction_strategy is not null then (p.compaction_strategy in ('user_messages', 'agent_user_messages'))
              else (p.output like '%"pulpo_compaction"%' and p.output like '%"user_messages"%' and p.output like '%"completed"%')
            end as maybe_user_messages_compaction
          from lineage l
          join responses p on p.id = l.parent_response_id
          where p.chat_id = ${record.response.chatId}::uuid
            and p.deleted_at is null
        )
        select
          l.id,
          l.parent_response_id,
          l.compaction_strategy,
          l.maybe_user_messages_compaction,
          case
            when ar.id is null then false
            when ar.has_messages is not null then ar.has_messages
            else (ar.context like '%"messages":[%' and ar.context not like '%"messages":[]%')
          end as has_agent_messages
        from lineage l
        left join agent_runs ar on ar.response_id = l.id
      `)
      const meta = lineageFromLeaf(
        [...cteRows].map((row) => ({ ...row, parentResponseId: row.parent_response_id, input: [] })),
        record.response.parentResponseId,
      )
      if (meta.some((row) => row.compaction_strategy === 'user_messages' || row.compaction_strategy === 'agent_user_messages')) {
        lineageCompacted = true
      } else {
        const unverifiedIds = meta
          .filter((row) => row.compaction_strategy === null && row.maybe_user_messages_compaction)
          .map((row) => row.id)
        if (unverifiedIds.length) {
          const outputs = await db.select({ output: responses.output }).from(responses).where(inArray(responses.id, unverifiedIds))
          lineageCompacted = hasUserMessagesCompaction(outputs.map((row) => row.output))
        }
      }
      if (needParentMessages && meta.length) {
        let checkpointIdx = -1
        let checkpointContext: unknown
        for (let i = meta.length - 1; i >= 0; i -= 1) {
          if (!meta[i]!.has_agent_messages) continue
          const [runRow] = await db.select({ context: agentRuns.context }).from(agentRuns)
            .where(eq(agentRuns.responseId, meta[i]!.id)).limit(1)
          if (messagesFromAgentContext(runRow?.context).length > 0) {
            checkpointIdx = i
            checkpointContext = runRow?.context
            break
          }
        }
        const tailIds = meta.slice(checkpointIdx + 1).map((row) => row.id)
        const tailRows = tailIds.length
          ? await db.select({
            id: responses.id,
            status: responses.status,
            modelId: responses.modelId,
            input: responses.input,
            output: responses.output,
            createdAt: responses.createdAt,
            completedAt: responses.completedAt,
          }).from(responses).where(inArray(responses.id, tailIds))
          : []
        const tailById = new Map(tailRows.map((row) => [row.id, row]))
        const orderedTail = tailIds.flatMap((id) => {
          const row = tailById.get(id)
          return row ? [row] : []
        })
        const tailAttachmentIds = [...new Set(orderedTail.flatMap((response) => responseUserAttachmentIds(response.input)))]
        const tailAttachments = tailAttachmentIds.length
          ? await db.select({ id: attachments.id, originalName: attachments.originalName, mimeType: attachments.mimeType, sizeBytes: attachments.sizeBytes })
            .from(attachments).where(and(eq(attachments.userId, record.response.userId), inArray(attachments.id, tailAttachmentIds), eq(attachments.status, 'ready')))
          : []
        const inherited = checkpointIdx >= 0 ? messagesFromAgentContext(checkpointContext) : []
        const replayed = orderedTail.length
          ? resolveAgentParentMessages(orderedTail, new Map(), new Map(tailAttachments.map((attachment) => [attachment.id, attachment])))
          : []
        parentMessages = [...inherited, ...replayed]
      }
    } else {
      const allHistory = await db.select().from(responses).where(and(
        eq(responses.chatId, record.response.chatId),
        isNull(responses.deletedAt),
      )).orderBy(asc(responses.createdAt), asc(responses.id))
      const lineage = lineageFromLeaf(allHistory, record.response.parentResponseId)
      lineageCompacted = hasUserMessagesCompaction(lineage.map((response) => response.output))
      if (needParentMessages && lineage.length) {
        const lineageIds = lineage.map((response) => response.id)
        const runContexts = await db.select({ responseId: agentRuns.responseId, context: agentRuns.context })
          .from(agentRuns).where(inArray(agentRuns.responseId, lineageIds))
        const historyAttachmentIds = [...new Set(lineage.flatMap((response) => responseUserAttachmentIds(response.input)))]
        const historyAttachments = historyAttachmentIds.length
          ? await db.select({ id: attachments.id, originalName: attachments.originalName, mimeType: attachments.mimeType, sizeBytes: attachments.sizeBytes })
            .from(attachments).where(and(eq(attachments.userId, record.response.userId), inArray(attachments.id, historyAttachmentIds), eq(attachments.status, 'ready')))
          : []
        parentMessages = resolveAgentParentMessages(
          lineage,
          new Map(runContexts.map((run) => [run.responseId, run.context])),
          new Map(historyAttachments.map((attachment) => [attachment.id, attachment])),
        )
      }
    }
  }
  const runId = existingRun?.id ?? newId()
  // A saved prompt can contain stale profile content even when memory is still enabled.
  let agentSystemPrompt = attemptPrompt(generation, startedAt)
  const checkpoint = boundToolResultMessages(existingRun ? messagesFromAgentContext(existingRun.context) : parentMessages)
  let { messages: resumedMessages, displayStart: skipMessageCount } = agentAttemptMessages(
    generation, checkpoint, existingRun ? resumedDisplay?.displayStart ?? parentMessages.length : checkpoint.length,
  )
  await db.insert(agentRuns).values({
    id: runId,
    responseId,
    status: 'running',
    context: { systemPrompt: agentSystemPrompt, messages: resumedMessages, displayStart: resumedMessages.length, archivedMessages: [] },
    hasMessages: resumedMessages.length > 0,
    startedAt: new Date(),
  }).onConflictDoUpdate({ target: agentRuns.responseId, set: { status: 'running', updatedAt: new Date() } })
  const detailedPayloadsEnabled = detailedPayloadCaptureIsActive(requestLog)
  let sidecarCostMicros = 0
  const imageInterceptor = await createModelImageInterceptor(requestLog.id, {
    allowCache: !isolatedChat,
    responseId,
    onBilledCost: (costMicros) => { sidecarCostMicros += costMicros },
  })
  const attachmentIds = (Array.isArray(record.response.input) ? record.response.input : []).flatMap((item) => {
    const content = (item as { content?: unknown }).content
    return Array.isArray(content) ? content.flatMap((part) => {
      const id = (part as { attachment_id?: unknown }).attachment_id
      return typeof id === 'string' ? [id] : []
    }) : []
  })
  const attachmentRows = attachmentIds.length
    ? await db.select({
      id: attachments.id,
      originalName: attachments.originalName,
      mimeType: attachments.mimeType,
      sizeBytes: attachments.sizeBytes,
      objectKey: attachments.objectKey,
      checksum: attachments.checksum,
    })
      .from(attachments).where(and(eq(attachments.userId, record.response.userId), inArray(attachments.id, attachmentIds), eq(attachments.status, 'ready')))
    : []
  const attachmentsById = new Map(attachmentRows.map((attachment) => [attachment.id, attachment]))
  const attachedFiles = attachmentIds.flatMap((id) => {
    const attachment = attachmentsById.get(id)
    return attachment ? [attachment] : []
  })
  const codexModels = createCodexModels(record.response.userId)
  type RuntimeModel = { model: typeof models.$inferSelect; provider: typeof providerConnections.$inferSelect; apiKey?: string; piModel: Model<Api>; codex: boolean }
  const runtime = (model: typeof models.$inferSelect, provider: typeof providerConnections.$inferSelect): RuntimeModel => {
    if (provider.id === CODEX_PROVIDER_ID) {
      const piModel = codexModels.getModel('openai-codex', model.upstreamModelId)
      if (!piModel) throw new Error('The pinned Pi Codex catalog no longer contains this model')
      return { model, provider, piModel, codex: true }
    }
    return {
      model, provider, codex: false,
      apiKey: decryptSecret(provider.encryptedApiKey, config.ENCRYPTION_KEY),
      piModel: piModelForProvider(model, provider),
    }
  }
  let codexAllowed = initialCodexAllowed
  const runtimes = [runtime(record.model, record.provider)]
  const visited = new Set([record.model.id]); let fallbackId = record.model.fallbackModelId
  while (fallbackId && runtimes.length < MAX_MODEL_CHAIN_LENGTH && !visited.has(fallbackId)) {
    const [next] = await db.select({ model: models, provider: providerConnections }).from(models).innerJoin(providerConnections, eq(models.providerConnectionId, providerConnections.id)).where(and(eq(models.id, fallbackId), eq(models.enabled, true))).limit(1)
    if (!next) break
    if (next.provider.id === CODEX_PROVIDER_ID) codexAllowed ??= await codexEnabled()
    if ((!codexAllowed && next.provider.id === CODEX_PROVIDER_ID) || (phoneSelection && !next.model.agentEnabled)) break
    visited.add(next.model.id); runtimes.push(runtime(next.model, next.provider)); fallbackId = next.model.fallbackModelId
  }
  const resolveStickyRuntimeIndex = async (startingIndex: number): Promise<{ index: number; stickyUsed: boolean }> => {
    return resolveStickyFallbackIndex(
      runtimes.map((candidate) => candidate.model.id),
      startingIndex,
      (modelId) => isModelSticky(redis, modelId),
    )
  }
  type ActivePricing = Awaited<ReturnType<typeof getActivePricing>>
  const activePricingCache = new Map<string, Promise<ActivePricing>>()
  const cachedActivePricing = (modelId: string): Promise<ActivePricing> => {
    let pending = activePricingCache.get(modelId)
    if (!pending) {
      pending = getActivePricing(modelId).catch((error: unknown) => {
        activePricingCache.delete(modelId)
        throw error
      })
      activePricingCache.set(modelId, pending)
    }
    return pending
  }
  let persistedActualModelId: string | null = record.response.actualModelId ?? null
  let persistedPricingVersionId: string | null = record.response.pricingVersionId ?? null
  const initialRuntime = await resolveStickyRuntimeIndex(0)
  let activeIndex = initialRuntime.index; let active = runtimes[activeIndex]!
  if (initialRuntime.stickyUsed) {
    const pricing = await cachedActivePricing(active.model.id)
    await db.update(responses).set({ actualModelId: active.model.id, pricingVersionId: pricing.id }).where(eq(responses.id, responseId))
    persistedActualModelId = active.model.id
    persistedPricingVersionId = pricing.id
    await db.update(requestLogs).set({ stickyFallbackUsed: true, fallbackUsed: true, currentModelId: active.model.id, updatedAt: new Date() }).where(eq(requestLogs.id, requestLog.id))
    await publishAdminUsage(requestLog.id, true)
  }
  const thoughtSignatures = createThoughtSignatureStore()
  const unsupportedAnthropicBlockBinding = new Set<string>()
  const providerStreams = {
    'openai-responses': openAIResponsesApi(),
    'openai-completions': openAICompletionsApi(),
    'anthropic-messages': anthropicMessagesApi(),
    'mistral-conversations': mistralConversationsApi(),
    'google-generative-ai': googleGenerativeAIApi(),
  }
  const emptyUsage = { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 }
  const persistedUsage = record.response.usage as typeof emptyUsage | null
  const publishResponseEvent = createResponseEventPublisher(record.response)
  let streamProjection: ResponseSnapshot = toSnapshot(record.response)
  let modelTurns = existingRun?.modelTurns ?? 0; let toolCalls = existingRun?.toolCalls ?? 0
  let usage = persistedUsage ?? emptyUsage
  await recoverSavedImageGenerations(responseId, runId)
  const [[previousModelCost], [previousToolCost], previousModelTurns] = await Promise.all([
    db.select({ total: sql<number>`coalesce(sum(${generationAttempts.costMicros}), 0)::bigint` })
      .from(generationAttempts).where(and(eq(generationAttempts.requestLogId, requestLog.id), eq(generationAttempts.source, 'agent'))),
    db.select({ total: sql<number>`coalesce(sum(${toolExecutions.billedCostMicros}), 0)::bigint` })
      .from(toolExecutions).where(eq(toolExecutions.agentRunId, runId)),
    db.select({
      modelId: generationAttempts.modelId,
      inputTokens: generationAttempts.inputTokens,
      cachedInputTokens: generationAttempts.cachedInputTokens,
      cacheWriteTokens: generationAttempts.cacheWriteTokens,
      outputTokens: generationAttempts.outputTokens,
      reasoningTokens: generationAttempts.reasoningTokens,
    }).from(generationAttempts).where(and(
      eq(generationAttempts.requestLogId, requestLog.id),
      eq(generationAttempts.source, 'agent'),
    )),
  ])
  let accruedCostMicros = Number(previousModelCost?.total ?? 0)
  let accruedToolCostMicros = Number(previousToolCost?.total ?? 0)
  let inferenceReferenceCostMicros = previousModelTurns.reduce((total, turn) => {
    const turnModel = runtimes.find((candidate) => candidate.model.id === turn.modelId)
    if (!turnModel?.codex) return total
    return total + codexInferenceReferenceCostMicros(turnModel.piModel, {
      ...turn,
      totalTokens: turn.inputTokens + turn.outputTokens,
    })
  }, 0)
  const [previousSidecarCost] = await db.select({ total: sql<number>`coalesce(sum(${generationAttempts.costMicros}), 0)::bigint` })
    .from(generationAttempts).where(and(eq(generationAttempts.requestLogId, requestLog.id), eq(generationAttempts.source, 'tool')))
  sidecarCostMicros += Number(previousSidecarCost?.total ?? 0)
  const runContextMeta = (existingRun?.context && typeof existingRun.context === 'object')
    ? existingRun.context as { initialModelTurns?: unknown; initialToolCalls?: unknown; continuedFromResponseId?: unknown }
    : undefined
  const initialModelTurns = typeof runContextMeta?.initialModelTurns === 'number' && Number.isSafeInteger(runContextMeta.initialModelTurns) && runContextMeta.initialModelTurns >= 0
    ? runContextMeta.initialModelTurns
    : 0
  const initialToolCalls = typeof runContextMeta?.initialToolCalls === 'number' && Number.isSafeInteger(runContextMeta.initialToolCalls) && runContextMeta.initialToolCalls >= 0
    ? runContextMeta.initialToolCalls
    : 0
  const continuedFromResponseId = typeof runContextMeta?.continuedFromResponseId === 'string'
    ? runContextMeta.continuedFromResponseId
    : undefined
  const billingTurns: Array<Record<string, unknown>> = []
  const modelTurnStartedAt = new Map<number, number>()
  const turnDurationsMs = new Map<number, number>(
    (record.response.output as unknown[]).flatMap((raw) => {
      const item = raw as { type?: unknown; agent_turn?: unknown; durationMs?: unknown } | null
      return item?.type === 'reasoning' && typeof item.agent_turn === 'number' && typeof item.durationMs === 'number'
        ? [[item.agent_turn, item.durationMs] as const]
        : []
    }),
  )
  const turnRuntime = new Map<number, { runtime: RuntimeModel; index: number }>()
  const turnAttemptIds = new Map<number, string>()
  const turnOutputStarted = new Set<number>()
  const turnPricing = new Map<number, ActivePricing>()
  const turnProviderCosts = new Map<number, () => Promise<number | undefined>>()
  const turnRequestPayloads = new Map<number, unknown>()
  const turnRecall = new Map<number, ReturnType<typeof recallDiagnostics>>()
  const turnFirstTokenMs = new Map<number, number>()
  const turnRetryAttempts = new Map<number, number>()
  let currentRetryAttempt = 1
  // Context recovery is allowed again only after a model turn succeeds.
  let successfulModelTurns = 0
  let lastResponder: { runtime: RuntimeModel; pricing: ActivePricing } | undefined
  const toolItems = new Map<string, ToolTimelineItem>((record.response.output as unknown[]).flatMap((raw) => {
    const item = raw as ToolTimelineItem | null
    return item?.type === 'pulpo_tool' && typeof item.id === 'string' ? [[item.id, { ...item }]] : []
  }))
  const generatedAttachmentRows = await db.select().from(attachments).where(and(
    eq(attachments.sourceResponseId, responseId), inArray(attachments.origin, ['assistant', 'tool_preview']), eq(attachments.status, 'ready'),
  ))
  const attachmentItems = new Map<string, AttachmentTimelineItem>(generatedAttachmentRows.flatMap((attachment) => (
    attachment.origin === 'assistant' && attachment.sourceToolCallId ? [[attachment.sourceToolCallId, {
      type: 'pulpo_attachment' as const, attachment_id: attachment.id, name: attachment.originalName,
      mime_type: attachment.mimeType, size_bytes: attachment.sizeBytes, status: 'completed' as const,
    }] as const] : []
  )))
  // Seeded continuations inherit prior generated attachments from their output timeline.
  let previousToolCallId: string | undefined
  for (const raw of record.response.output as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    if (item.type === 'pulpo_tool' && typeof item.id === 'string') {
      previousToolCallId = item.id
      continue
    }
    if (
      item.type === 'pulpo_attachment'
      && previousToolCallId
      && !attachmentItems.has(previousToolCallId)
      && typeof item.attachment_id === 'string'
      && typeof item.name === 'string'
      && typeof item.mime_type === 'string'
      && typeof item.size_bytes === 'number'
    ) {
      attachmentItems.set(previousToolCallId, {
        type: 'pulpo_attachment',
        attachment_id: item.attachment_id,
        name: item.name,
        mime_type: item.mime_type,
        size_bytes: item.size_bytes,
        status: 'completed',
      })
    }
  }
  const imagePreviews = new Map<string, ToolImagePreview>(generatedAttachmentRows.flatMap((attachment) => (
    attachment.origin === 'tool_preview' && attachment.sourceToolCallId ? [[attachment.sourceToolCallId, {
      attachmentId: attachment.id, name: attachment.originalName, mimeType: 'image/webp' as const, sizeBytes: attachment.sizeBytes,
    }]] : []
  )))
  for (const [id, imagePreview] of imagePreviews) {
    const item = toolItems.get(id)
    if (item && toolShowsImage(item.tool)) item.imagePreview = imagePreview
  }
  for (const attachment of generatedAttachmentRows) {
    const item = attachment.sourceToolCallId ? toolItems.get(attachment.sourceToolCallId) : undefined
    if (attachment.origin !== 'assistant' || item?.tool !== 'generate_image') continue
    item.imagePreview = toolImagePreviewSchema.safeParse({
      attachmentId: attachment.id, name: attachment.originalName, mimeType: attachment.mimeType, sizeBytes: attachment.sizeBytes,
    }).data
  }
  const compactionItems: CompactionItem[] = (record.response.output as unknown[]).filter((raw): raw is CompactionItem => (
    (raw as { type?: string }).type === 'pulpo_compaction'
  ))
  const recallItems: RecallItem[] = recallItem ? [recallItem] : []
  const costLimitItems = findCostLimitItems(record.response.output as unknown[])
  // A request left waiting by an interrupted run can no longer be answered.
  const staleFilesPermissionItems: FilesPermissionItem[] = []
  const filesPermissionItems = findFilesPermissionItems(record.response.output as unknown[]).map((item) => {
    if (item.status !== 'awaiting_decision') return item
    const expired = { ...item, status: 'expired' as const }
    staleFilesPermissionItems.push(expired)
    return expired
  })
  const stalePhoneConfirmationItems: PhoneConfirmationItem[] = []
  const phoneConfirmationItems = findPhoneConfirmationItems(record.response.output as unknown[]).map((item) => {
    if (item.status !== 'awaiting_decision') return item
    const expired = expirePhoneConfirmation(item)
    stalePhoneConfirmationItems.push(expired)
    return expired
  })
  let fileChangesItem = (record.response.output as unknown[]).find((raw): raw is FileChangesItem => (
    (raw as { type?: string } | null)?.type === 'pulpo_file_changes'
  ))
  let computerChangesItem = (record.response.output as unknown[]).find((raw): raw is ComputerChangesItem => (
    (raw as { type?: string } | null)?.type === 'pulpo_computer_changes'
  ))
  let workspaceItem: Record<string, unknown> | undefined = (record.response.output as unknown[]).find(
    (raw): raw is Record<string, unknown> => Boolean(
      raw && typeof raw === 'object'
      && (raw as { type?: unknown; state?: unknown }).type === 'pulpo_workspace'
      && (raw as { state?: unknown }).state === 'ready',
    ),
  )
  let workspaceStartedAtMs: number | undefined
  let workspaceReadyAtMs: number | undefined
  let workspaceHoldMicrosAmount = 0
  let workspaceCostMicros = 0
  // Leading agent.state.messages that are not this run's output, and this run's messages compaction removed.
  const archivedDisplayMessages: AgentMessage[] = [...resumedDisplay?.archivedMessages ?? []]
  // Whether agent.state.messages holds this run's prompt; a resumed run then continues instead of prompting again.
  let promptRecorded = resumedDisplay?.promptRecorded ?? false
  let lastSnapshotAt = Date.now()
  let hasSnapshot = false
  let emissionQueue = Promise.resolve()
  const emit = (type: string, payload: unknown, persist?: (projection: ResponseSnapshot) => Promise<void>): Promise<void> => {
    const emission = emissionQueue.then(async () => {
      const next = projectNextAgentResponseEvent(streamProjection, {
        type,
        payload,
        emittedAt: new Date().toISOString(),
      })
      if (persist) {
        await publishResponseEvent.flush?.()
        await persist(next.projection)
      }
      await publishResponseEvent(next.event)
      streamProjection = next.projection
    })
    emissionQueue = emission
    return emission
  }
  for (const item of staleFilesPermissionItems) await emit('pulpo.agent.files_permission', item)
  if (recallItem && !memory.reusedRecall) {
    await emit('pulpo.recall.completed', recallItem)
    await publishResponseEvent.flush?.()
    await db.update(responses).set({
      status: 'in_progress',
      output: streamProjection.output,
      lastSequence: streamProjection.sequence,
      startedAt: record.response.startedAt ?? new Date(),
      updatedAt: new Date(),
    }).where(eq(responses.id, responseId))
  }
  let agent!: Agent
  let refreshBeforeNextTurn = false
  const activateFallbackRuntime = async (fromIndex: number): Promise<boolean> => {
    if (fromIndex + 1 >= runtimes.length) return false
    const resolved = await resolveStickyRuntimeIndex(fromIndex + 1)
    activeIndex = resolved.index
    active = runtimes[activeIndex]!
    refreshBeforeNextTurn = true
    currentRetryAttempt = 1
    if (agent) agent.state.model = active.piModel
    const pricing = await cachedActivePricing(active.model.id)
    await db.update(responses).set({ actualModelId: active.model.id, pricingVersionId: pricing.id }).where(eq(responses.id, responseId))
    persistedActualModelId = active.model.id
    persistedPricingVersionId = pricing.id
    await db.update(requestLogs).set({
      fallbackUsed: true,
      stickyFallbackUsed: resolved.stickyUsed ? true : undefined,
      currentModelId: active.model.id,
      updatedAt: new Date(),
    }).where(eq(requestLogs.id, requestLog.id))
    await publishAdminUsage(requestLog.id, true)
    return true
  }
  const routing = { userId: record.response.userId, chatId: record.response.chatId }
  let latestPersistedOutput: unknown[] = record.response.output as unknown[]
  const snapshot = async (terminal?: 'completed' | 'incomplete' | 'failed' | 'cancelled', errorMessage?: string) => {
    let checkpoint = selectAgentResponseCheckpoint(streamProjection)
    if (terminal) {
      const state = agent?.state
      const streamingMessage = state?.streamingMessage
      const stateMessages = [
        ...(state?.messages ?? resumedMessages),
        ...(streamingMessage?.role === 'assistant' ? [streamingMessage as AgentMessage] : []),
      ]
      const terminalOutput = buildAgentOutput({
        messages: [...archivedDisplayMessages, ...stateMessages.slice(skipMessageCount)],
        skipMessageCount: 0,
        toolItems,
        attachmentItems,
        workspaceItem,
        compactionItems,
        recallItems,
        costLimitItems,
        filesPermissionItems,
        phoneConfirmationItems: phoneConfirmationItems.map((item) => item.status === 'awaiting_decision' ? expirePhoneConfirmation(item) : item),
        fileChangesItem,
        computerChangesItem,
        turnDurationsMs,
        streaming: false,
        terminal: true,
      })
      checkpoint = selectAgentResponseCheckpoint(streamProjection, { terminal: true, output: terminalOutput })
    }
    const now = new Date()
    const nextStatus = terminal ?? 'in_progress'
    const nextError = errorMessage ? { message: errorMessage } : record.response.error
    latestPersistedOutput = checkpoint.output
    if (terminal === 'failed' || terminal === 'cancelled') {
      await publishResponseEvent.flush?.({ terminal: true }).catch(() => undefined)
    } else {
      await publishResponseEvent.flush?.(terminal ? { terminal: true } : undefined)
    }
    await db.update(responses).set({
      status: nextStatus,
      incompleteDetails: terminal === 'incomplete' ? { reason: 'max_output_tokens' } : null,
      output: checkpoint.output,
      usage,
      error: errorMessage ? { message: errorMessage } : undefined,
      lastSequence: checkpoint.sequence,
      completedAt: terminal ? now : undefined,
      updatedAt: now,
      ...(terminal ? {
        searchVector: responseSearchVectorSql(record.response.input, checkpoint.output),
        compactionStrategy: responseCompactionStrategy(checkpoint.output, record.response.agentMode),
      } : {}),
    }).where(eq(responses.id, responseId))
    const firstReplyTextAt = typeof publishResponseEvent.firstReplyTextAt === 'function'
      ? publishResponseEvent.firstReplyTextAt() ?? record.response.firstReplyTextAt?.toISOString() ?? null
      : record.response.firstReplyTextAt?.toISOString() ?? null
    await publishSnapshot({
      responseId,
      requestReceivedAt: record.response.requestReceivedAt?.toISOString() ?? null,
      firstReplyTextAt,
      status: nextStatus,
      sequence: checkpoint.sequence,
      output: sanitizeOutputForClient(checkpoint.output),
      usage,
      error: nextError,
      updatedAt: now.toISOString(),
    }, routing)
    hasSnapshot = true
    lastSnapshotAt = Date.now()
  }
  if (stalePhoneConfirmationItems.length) {
    for (const item of stalePhoneConfirmationItems) await emit('pulpo.agent.phone_confirmation', item)
    await snapshot()
  }
  const snapshotIfDue = async (allowImmediate = false) => {
    if (agentSnapshotIsDue(allowImmediate && !hasSnapshot ? 0 : lastSnapshotAt, Date.now(), config.RESPONSE_SNAPSHOT_INTERVAL_MS)) await snapshot()
  }
  const currentCostMicros = () => accruedCostMicros + accruedToolCostMicros + sidecarCostMicros + (
    workspaceReadyAtMs !== undefined && settings.billWorkspaces
      ? workspaceUsageMicros(Date.now() - workspaceReadyAtMs, settings.workspacePricePerMinuteMicros)
      : 0
  )
  const currentRunCostLimitItem = () => findCostLimitItem(costLimitItems.filter((item) => item.id.startsWith(`${responseId}:`)))
  /** Holds the loop at the user's cost limit until they continue; false when the run was stopped instead. */
  const waitAtCostLimit = async (signal?: AbortSignal): Promise<boolean> => {
    const paused = costLimitPause({ responseId, thresholdMicros: costLimitMicros, costMicros: currentCostMicros(), current: currentRunCostLimitItem(), agentTurn: modelTurns })
    if (!paused) return true
    if (quickAnswer) throw new Error('Pulpo Agent reached its cost limit')
    const setCostLimitItem = (item: CostLimitItem) => {
      const index = costLimitItems.findIndex((candidate) => candidate.id === item.id)
      if (index >= 0) costLimitItems[index] = item
      else costLimitItems.push(item)
    }
    setCostLimitItem(paused)
    await emit('pulpo.agent.cost_limit', paused)
    await snapshot()
    const decision = await waitForCostLimitDecision({ limitMicros: paused.limit_micros, approval: redisCostLimitApproval(responseId), signal })
    if (decision === 'stopped') return false
    refreshBeforeNextTurn = true
    const continued: CostLimitItem = { ...paused, status: 'continued' }
    setCostLimitItem(continued)
    await emit('pulpo.agent.cost_limit', continued)
    await snapshot()
    return true
  }
  const updateCompaction = async (item: CompactionItem) => {
    const index = compactionItems.findIndex((candidate) => candidate.id === item.id)
    if (index >= 0) compactionItems[index] = item
    else compactionItems.push(item)
    const publicItem = sanitizeOutputForClient([item])[0] as Record<string, unknown>
    await emit('pulpo.compaction.updated', publicItem)
    await snapshotIfDue(true)
  }
  /**
   * Codex models are trained on the bare compacted head; others get it labeled as already handled.
   * Only a head Pulpo built is folded: one from a compaction in this run or the inherited history.
   */
  const wireHistory = (messages: Message[]): Message[] => !active.codex && (lineageCompacted || hasUserMessagesCompaction([compactionItems]))
    ? renderCompactedPiHistory(messages)
    : messages
  /** Everything streamFn changes in a provider request without bookkeeping; the summarizer shares it so its prefix is identical. */
  const prepareProviderContext = async (context: Context): Promise<Context> => {
    context = { ...context, messages: withoutStaleAppPictures(wireHistory(context.messages)) }
    if (!toolsDisabled && manager) context = { ...context, systemPrompt: [context.systemPrompt, await manager.contextNotice()].filter(Boolean).join('\n\n') }
    let preparedContext = await interceptAgentContextImages(context, active.model, imageInterceptor, active.provider)
    preparedContext = adaptToolResultImagesForProvider(
      preparedContext,
      active.provider.toolResultImageMode as ToolResultImageMode,
    )
    if (preparedContext.tools?.some(tool => tool.name === 'generate_image') && !await selectedImageModel(record.response.userId)) {
      preparedContext = { ...preparedContext, tools: preparedContext.tools.filter(tool => tool.name !== 'generate_image') }
    }
    return preparedContext
  }
  type ProviderRequest = {
    parameters: Record<string, unknown>
    reasoning: ThinkingLevel
    maxTokens: number
    signal?: AbortSignal
    fetch: typeof fetch
    onPayload?: SimpleStreamOptions['onPayload']
    toolChoice?: ToolChoice
    /** Options pi-agent-core passes to streamFn. */
    loopOptions?: SimpleStreamOptions
  }
  /** Streams to the active provider with the options every model call shares: key, cache affinity, session ids and transport. */
  const streamActiveProvider = (context: Context, request: ProviderRequest) => {
    const cacheOptions = providerCacheRequestOptions(active.provider, {
      userId: record.response.userId,
      chatId: record.response.chatId,
      runId,
    })
    const streamOptions = {
      ...request.loopOptions,
      reasoning: request.reasoning,
      samplingParams: agentSamplingParameters(active.provider.baseUrl, providerPromptCacheParameters(active.model.promptCachingEnabled, {
        ...request.loopOptions?.samplingParams,
        ...request.parameters,
        max_output_tokens: request.maxTokens,
      })),
      maxTokens: request.maxTokens,
      timeoutMs: active.provider.requestTimeoutMs,
      maxRetries: 0,
      signal: request.signal,
      sessionId: cacheOptions.sessionId,
      headers: cacheOptions.headers,
      fetch: request.fetch,
      onPayload: request.onPayload,
      ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
    }
    if (active.codex) {
      return codexModels.streamSimple(active.piModel, context, {
        ...streamOptions,
        samplingParams: undefined,
        transport: 'auto',
        sessionId: `pulpo:${record.response.userId}:${record.response.chatId}`,
      })
    }
    if (active.piModel.api === 'openai-completions') {
      return providerStreams['openai-completions'].streamSimple(active.piModel, context, {
        ...streamOptions,
        reasoning: explicitReasoningEffort(request.parameters) ? request.reasoning : undefined,
        samplingParams: chatCompletionsSamplingParameters(providerPromptCacheParameters(active.model.promptCachingEnabled, request.parameters), active.provider.baseUrl),
        apiKey: active.apiKey,
        fetch: thoughtSignatures.fetch(streamOptions.fetch),
        onPayload: async (payload, model) => {
          const body = await thoughtSignatures.apply(payload, { placeholder: isGeminiApiBaseUrl(active.provider.baseUrl) })
          return await streamOptions.onPayload?.(body, model) ?? body
        },
      })
    }
    if (active.piModel.api === 'mistral-conversations') {
      return providerStreams['mistral-conversations'].streamSimple(active.piModel, context, {
        ...streamOptions,
        reasoning: undefined,
        samplingParams: undefined,
        cacheRetention: active.model.promptCachingEnabled ? 'short' : 'none',
        apiKey: active.apiKey,
        onPayload: async (payload, model) => {
          const body = mistralAgentPayload(payload, request.parameters)
          return await streamOptions.onPayload?.(body, model) ?? body
        },
      })
    }
    if (active.piModel.api === 'anthropic-messages') {
      return streamAnthropicWithThinkingBinding({
        streamSimple: providerStreams['anthropic-messages'].streamSimple,
        model: active.piModel,
        context,
        upstreamModelId: active.model.upstreamModelId,
        blockBindingKey: `${active.provider.id}:${active.model.upstreamModelId}`,
        unsupportedBlockBinding: unsupportedAnthropicBlockBinding,
        streamOptions: {
          ...streamOptions,
          reasoning: anthropicAgentReasoning(active.piModel, request.parameters, request.reasoning),
          samplingParams: undefined,
          // Pi marks Anthropic cache breakpoints itself; follow the model's caching switch.
          cacheRetention: active.model.promptCachingEnabled ? 'short' : 'none',
          apiKey: active.apiKey,
        },
      })
    }
    if (active.piModel.api === 'google-generative-ai') {
      const reasoning = googleAgentReasoning(request.parameters, request.reasoning)
      return providerStreams['google-generative-ai'].streamSimple(active.piModel, context, {
        ...streamOptions,
        // Pi's Google GenAI adapter uses @google/genai, which rejects custom fetch wrappers.
        fetch: undefined,
        reasoning,
        samplingParams: undefined,
        apiKey: active.apiKey,
        onPayload: async (payload, model) => {
          const body = googleAgentPayload(payload, active.model.upstreamModelId, request.parameters, reasoning)
          return await streamOptions.onPayload?.(body, model) ?? body
        },
      })
    }
    return providerStreams['openai-responses'].streamSimple(active.piModel as Model<'openai-responses'>, context, {
      ...streamOptions,
      apiKey: active.apiKey,
    })
  }
  const summaryMaxTokens = () => summaryMaxOutputTokens(active.model.maxOutputTokens)
  /** One billed summarizer attempt: the real history sent like a normal turn, with low reasoning and no tool use. */
  const summarizeAgentHistory = async (history: Message[], frame: AgentRequestFrame): Promise<string> => {
    const maxTokens = summaryMaxTokens()
    // The summarizer can retry internally after dropping older turns. It holds a
    // separate, trimmed history and frame, so update those as well as the agent.
    const fresh = await refreshAttempt()
    const beforeSummary = currentGeneration
    const filtered = agentAttemptMessages(beforeSummary, history, 0)
    const request = await prepareProviderContext(agentSummaryContext(wireHistory(llmMessages(filtered.messages)), fresh))
    const { parameters } = resolveAgentModelParameters(active.model, record.response.parameters)
    const billed = await trackBilledInternalModelCall({
      responseId,
      requestLogId: requestLog.id,
      modelId: active.model.id,
      upstreamModelId: active.model.upstreamModelId,
      purpose: 'compaction',
      requestInput: request,
      maxOutputTokens: maxTokens,
      required: true,
      invoke: async () => {
        const message = await completeAgentSummary({
          context: request,
          contextWindow: active.model.contextWindow,
          stream: (context, toolChoice) => streamActiveProvider(context, {
            parameters, reasoning: 'low', maxTokens, signal: frame.signal, fetch: diagnosticFetch(), toolChoice,
          }),
        }).catch(async (error: unknown) => {
          if (!active.codex || error instanceof CompactionOverflowError) throw error
          // The run's catch skips the reauthentication check for compaction failures, so an expired login is caught here, as in the worker.
          if (codexErrorRequiresReauthentication(error)) await markCodexReauthenticationRequired(record.response.userId, 'Your Codex connection needs to be renewed.')
          throw new CompactionError(`Context compaction failed: ${safeCodexErrorMessage(error)}`)
        })
        return {
          id: message.responseId,
          usage: {
            inputTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite,
            cachedInputTokens: message.usage.cacheRead, cacheWriteTokens: message.usage.cacheWrite,
            outputTokens: message.usage.output, reasoningTokens: message.usage.reasoning ?? 0, totalTokens: message.usage.totalTokens,
          },
          output_text: agentSummaryText(message),
        }
      },
    })
    if ('skipped' in billed) throw new CompactionError('Insufficient balance for conversation compaction')
    sidecarCostMicros += billed.costMicros
    await refreshAttempt()
    // A summary can blend quoted tool results into prose. Never reuse it after revocation.
    if (beforeSummary.memory.enabled && (!currentGeneration.memory.enabled
        || (beforeSummary.episodicEnabled && !currentGeneration.episodicEnabled))) {
      throw new CompactionError('Memory access changed during compaction. Retry the message with the new settings.')
    }
    return billed.result.output_text
  }
  const compactAgentContext = createAgentCompactor({
    responseId,
    settings: () => ({
      enabled: active.model.compactionEnabled,
      modelId: active.model.id,
      thresholdTokens: active.model.compactionThresholdTokens,
      contextWindow: active.model.contextWindow,
      retainedUserTokens: active.model.compactionRetainedUserTokens,
      summaryMaxTokens: summaryMaxTokens(),
    }),
    items: () => compactionItems,
    summarize: summarizeAgentHistory,
    updateItem: updateCompaction,
  })
  /** Archive this run's display messages before swapping in the compacted history, so the output keeps them. */
  const adoptCompactedContext = (compacted: AgentMessage[]) => {
    archivedDisplayMessages.push(...agent.state.messages.slice(skipMessageCount))
    agent.state.messages = compacted
    skipMessageCount = compacted.length
    // Mid-run and recovery compaction follow the prompt, which survives only as retained text.
    promptRecorded = true
  }
  const nextDisplayTurn = () => nextAgentDisplayTurn([...archivedDisplayMessages, ...agent.state.messages.slice(skipMessageCount)])
  const disableAgentTools = () => {
    toolsDisabled = true
    agentSystemPrompt = attemptPrompt(currentGeneration)
    agent.state.systemPrompt = agentSystemPrompt
    agent.state.tools = []
  }
  const onWorkspaceLease: WorkspaceLeaseEvent = async (state, details = {}) => {
    if (!manager) return
    if ((state === 'waiting' || state === 'provisioning') && workspaceStartedAtMs === undefined) {
      workspaceStartedAtMs = Date.now()
    }
    // The user's own computer costs nothing: no hold, and workspaceReadyAtMs stays unset, so no workspace minutes either.
    if (state === 'ready' && settings.billWorkspaces && workspaceReadyAtMs === undefined && manager.kind === 'cloud') {
      const hold = workspaceHoldMicros(settings.responseTimeoutSeconds, settings.workspacePricePerMinuteMicros)
      if (hold > 0) {
        try {
          await extendBudgetReservationFixedCost(responseId, hold)
          workspaceHoldMicrosAmount = hold
          workspaceReadyAtMs = Date.now()
        } catch (error) {
          if (!isInsufficientBalanceError(error)) throw error
          manager.disableTools()
        }
      } else {
        workspaceReadyAtMs = Date.now()
      }
    }
    const durationMs = workspaceStartedAtMs !== undefined
      && (state === 'ready' || state === 'expired' || state === 'unavailable' || state === 'continuing_without_agent')
      ? Math.max(0, Date.now() - workspaceStartedAtMs)
      : workspaceItem && typeof workspaceItem.durationMs === 'number'
        ? workspaceItem.durationMs as number
        : undefined
    workspaceItem = {
      id: `workspace-${runId}`,
      type: 'pulpo_workspace',
      state,
      ...(workspaceStartedAtMs !== undefined ? { startedAt: new Date(workspaceStartedAtMs).toISOString() } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(manager.kind === 'computer' ? { computer: true } : {}),
      ...details,
    }
    await emit(`pulpo.agent.workspace.${state}`, workspaceItem)
    await snapshotIfDue(true)
  }
  const manager: AgentWorkspace | undefined = phoneOnly ? undefined : computerDescribed && computerSession
    ? new ComputerWorkspace({
      responseId, chatId: record.response.chatId, userId: record.response.userId,
      session: computerSession, described: computerDescribed, onLeaseEvent: onWorkspaceLease,
    })
    : new WorkspaceManager(responseId, record.response.chatId, record.response.userId, onWorkspaceLease)
  const markToolStarted = async (operationId: string) => {
    const item = toolItems.get(operationId)
    if (!item || item.startedAt) return
    const startedAt = new Date()
    Object.assign(item, { status: 'running', startedAt: startedAt.toISOString() })
    await db.update(toolExecutions).set({ workspaceLeaseId: manager?.leaseId, status: 'running', startedAt, updatedAt: startedAt }).where(and(eq(toolExecutions.agentRunId, runId), eq(toolExecutions.operationId, operationId)))
    await emit('pulpo.agent.tool.started', item)
    await snapshotIfDue(true)
  }
  const webOperations = serialOperations()
  const webProviderExecutions = new Map<string, WebProviderExecution>()
  const toolErrorCodes = new Map<string, ToolUsageLimitErrorCode>()
  const recordToolReservationError = (operationId: string, error: unknown) => {
    if (isInsufficientBalanceError(error) && error instanceof AppError) {
      toolErrorCodes.set(operationId, error.code as ToolUsageLimitErrorCode)
    }
  }
  const configuredWebTools = createWebTools({
    clients: createWebProviderClients(webToolsSettings, config.ENCRYPTION_KEY),
    settings: webToolsSettings,
    maxOutputBytes: settings.maxToolOutputBytes,
    onOperationStarted: id => webOperations(() => markToolStarted(id)),
    onProviderAttempts: (operationId, execution) => { webProviderExecutions.set(operationId, execution) },
    reserveBillableCost: amount => webOperations(() => extendBudgetReservationFixedCost(responseId, amount)),
    onReservationError: recordToolReservationError,
  })
  const imageTools = manager ? createImageGenerationTools({
    model: (await selectedImageModel(record.response.userId))?.model ?? null,
    onStarted: markToolStarted,
    execute: (operationId, args, signal) => executeImageGeneration({
      requestLogId: requestLog.id,
      operationId, args, signal, userId: record.response.userId, chatId: record.response.chatId,
      responseId, runId, manager,
      reserveCost: async micros => {
        if (micros <= 0) return
        try {
          await extendBudgetReservationFixedCost(responseId, micros)
        } catch (error) {
          recordToolReservationError(operationId, error)
          throw error
        }
      },
    }),
  }) : []
  const readToolCost = async () => {
    if (manager) await recoverSavedImageGenerations(responseId, runId, manager)
    const [row] = await db.select({ total: sql<number>`coalesce(sum(${toolExecutions.billedCostMicros}), 0)::bigint` })
      .from(toolExecutions).where(eq(toolExecutions.agentRunId, runId))
    return Number(row?.total ?? 0)
  }
  const memoryTools = ({ memory, episodicEnabled }: GenerationContext) => createGenerationMemoryTools({
    memoryEnabled: memory.enabled,
    episodicMemoryEnabled: episodicEnabled,
    onReadSource: async (source) => {
      const current = recallItems[0]
      if (current && (current.sources.length >= 5 || current.sources.some(item => item.chat_id === source.chat_id))) return
      const updated: RecallItem = {
        id: `${responseId}:recall`, type: 'pulpo_recall', status: 'completed',
        sources: [...(current?.sources ?? []), source],
      }
      recallItems[0] = updated
      await emit('pulpo.recall.completed', updated)
    },
    userId: record.response.userId,
    responseId,
    currentChatId: record.response.chatId,
    maxOutputBytes: settings.maxToolOutputBytes,
    onOperationStarted: markToolStarted,
  })
  const attachFile = async (workspace: AgentWorkspace, operationId: string, path: string, name: string | undefined, signal?: AbortSignal) => {
    const [existing] = await db.select().from(attachments).where(and(
      eq(attachments.sourceResponseId, responseId), eq(attachments.sourceToolCallId, operationId), eq(attachments.status, 'ready'),
    )).limit(1)
    const stored = existing
      ? { id: existing.id, name: existing.originalName, mimeType: existing.mimeType, sizeBytes: existing.sizeBytes }
      : await workspace.exportFile(path, signal, () => markToolStarted(operationId)).then((file) => storeGeneratedAttachment({
        responseId, toolCallId: operationId, userId: record.response.userId, chatId: record.response.chatId,
        path, requestedName: name ?? (computerDescription?.os === 'windows' ? win32.basename(path) : basename(path)), data: file.data,
      }))
    const item: AttachmentTimelineItem = {
      type: 'pulpo_attachment', attachment_id: stored.id, name: stored.name,
      mime_type: stored.mimeType, size_bytes: stored.sizeBytes, status: 'completed',
    }
    attachmentItems.set(operationId, item)
    await emit('pulpo.agent.attachment.created', item)
    await snapshotIfDue(true)
    return stored
  }
  // `pulpo files` commands from bash, answered with the chat's scope as it is when each arrives.
  const filesRelay = manager && filesAllowed ? createFilesRelay({
    userId: record.response.userId,
    chatId: record.response.chatId,
    responseId,
    workspace: manager,
    maxOutputBytes: settings.maxToolOutputBytes,
    onChanged: async (count) => {
      // Changes folded into other replies' suggestions leave this reply nothing to list.
      if (!count && !fileChangesItem) return
      fileChangesItem = { type: 'pulpo_file_changes', id: 'file-changes', count }
      await emit('pulpo.agent.files.changed', { ...fileChangesItem })
      await snapshotIfDue(true)
    },
    // Holds the command while the user decides; the answer route records the grant itself.
    requestPermission: !canAskToBrowseFiles ? undefined : async ({ command, path }, signal) => {
      const setItem = (item: FilesPermissionItem) => {
        const index = filesPermissionItems.findIndex((candidate) => candidate.id === item.id)
        if (index >= 0) filesPermissionItems[index] = item
        else filesPermissionItems.push(item)
      }
      const request = filesPermissionRequest({ responseId, ordinal: filesPermissionItems.length + 1, command, path, agentTurn: modelTurns || undefined })
      setItem(request)
      await emit('pulpo.agent.files_permission', request)
      await snapshot()
      const decision = await waitForFilesPermissionDecision({
        answers: redisFilesPermissionAnswers(responseId, request.id),
        expiresAt: new Date(request.expires_at),
        signal,
      })
      if (decision === 'stopped') return 'stopped'
      const status = decision === 'allow_chat' ? 'allowed' : decision === 'allow_always' ? 'always_allowed' : decision === 'deny' ? 'denied' : 'expired'
      const decided: FilesPermissionItem = { ...request, status, decided_at: new Date().toISOString() }
      setItem(decided)
      await emit('pulpo.agent.files_permission', decided)
      await snapshot()
      return status === 'allowed' || status === 'always_allowed' ? 'allowed' : status
    },
  }) : undefined
  // `pulpo computer` commands from bash, against the folder the user shared; Files keeps the rest.
  const computerFolderRelay = manager && computerFolderMode && computerSession && computerSelection?.folder ? createComputerFolderRelay({
    session: computerSession,
    responseId,
    mode: computerFolderMode,
    folder: computerSelection.folder,
    workspace: manager,
    maxOutputBytes: settings.maxToolOutputBytes,
    onChanged: async (totals) => {
      if (!totals.applied && !totals.suggested && !computerChangesItem) return
      computerChangesItem = buildComputerChangesItem(responseId, computerSession.sessionId, totals)
      await emit('pulpo.agent.computer.changed', { ...computerChangesItem })
      await snapshotIfDue(true)
    },
  }) : undefined
  const relay = routeRelayRequests(computerFolderRelay, filesRelay)
  const phoneTools = phoneSelection ? createPhoneTools({
    userId: record.response.userId,
    phone: phoneSelection,
    onOperationStarted: markToolStarted,
    async requestConfirmation(details, signal) {
      const request = phoneConfirmationRequest({
        ...details, responseId, ordinal: phoneConfirmationItems.length + 1, agentTurn: nextDisplayTurn() - 1,
      })
      const index = phoneConfirmationItems.push(request) - 1
      await emit('pulpo.agent.phone_confirmation', request)
      await snapshot()
      const decision = await waitForPhoneConfirmationDecision({
        answers: redisPhoneConfirmationAnswers(responseId, request.id),
        expiresAt: new Date(request.expires_at),
        signal,
      })
      const decided: PhoneConfirmationItem = decision === 'allow' || decision === 'deny'
        ? { ...request, status: decision === 'allow' ? 'allowed' : 'denied', decided_at: new Date().toISOString() }
        : expirePhoneConfirmation(request)
      phoneConfirmationItems[index] = decided
      await emit('pulpo.agent.phone_confirmation', decided)
      if (decision !== 'stopped') await snapshot()
      return { id: request.id, decision }
    },
  }) : []
  /** Keeps a small copy of a picture a tool showed the agent (an image file, an app's window) for the reply's timeline. */
  const storeImagePreview = async (toolCallId: string, path: string, data: string): Promise<ToolImagePreview> => {
    const existing = imagePreviews.get(toolCallId)
    if (existing) return existing
    const preview = await storeToolImagePreview({
      responseId, toolCallId, userId: record.response.userId, chatId: record.response.chatId, path, data,
    })
    imagePreviews.set(toolCallId, preview)
    return preview
  }
  let agentAbortReason: 'response_timeout' | 'cancellation' | 'turn_limit' | undefined
  const abortTimer = setTimeout(() => {
    agentAbortReason ??= 'response_timeout'
    agent.abort()
  }, settings.responseTimeoutSeconds * 1000)
  abortTimer.unref()
  const cancellationTimer = setInterval(() => {
    void isCancellationRequested(responseId).then((cancelled) => {
      if (!cancelled) return
      agentAbortReason ??= 'cancellation'
      agent.abort()
    }).catch(() => undefined)
  }, 500)
  cancellationTimer.unref()
  const initialParameters = resolveAgentModelParameters(active.model, record.response.parameters)
  let firstTokenTimeout: FirstTokenTimeout | undefined
  const attemptTools = (context: GenerationContext) => toolsDisabled ? [] : [
    ...(manager ? createWorkspaceTools(
      manager, settings.commandTimeoutSeconds * 1000, markToolStarted,
      (operationId, path, name, signal) => attachFile(manager, operationId, path, name, signal),
      storeImagePreview, relay, manager.kind === 'computer' ? computerDescription ?? null : undefined,
    ) : []),
    // Other apps' windows, where the computer's app can show and control them.
    ...(manager instanceof ComputerWorkspace && computerDescription?.apps ? createAppTools(manager, computerDescription, markToolStarted, storeImagePreview) : []),
    // The windows on a cloud workspace's screen, where the instance gives workspaces one.
    ...(manager instanceof WorkspaceManager && workspaceDesktop ? createAppTools(manager, 'workspace', markToolStarted, storeImagePreview) : []),
    ...configuredWebTools,
    ...imageTools,
    ...memoryTools(context),
    ...phoneTools.map(tool => ({ ...tool, executionMode: 'sequential' as const })),
  ]
  const refreshAttempt = async () => {
    const { generation: fresh, context, displayStart } = await refreshAgentAttempt({
      response: record.response, apiKeyId: requestLog.apiKeyId, isolatedChat, recallItems,
      previousRecallOutcome: currentGeneration.memory.outcome,
      messages: agent.state.messages, displayStart: skipMessageCount,
      prompt: attemptPrompt, tools: attemptTools,
    })
    currentGeneration = fresh
    refreshBeforeNextTurn = false
    agentSystemPrompt = context.systemPrompt
    agent.state.systemPrompt = context.systemPrompt
    agent.state.tools = context.tools
    agent.state.messages = context.messages
    skipMessageCount = displayStart
    recallItems.length = 0
    if (fresh.memory.recallItem) {
      recallItems.push(fresh.memory.recallItem)
      if (!fresh.memory.reusedRecall) await emit('pulpo.recall.completed', fresh.memory.recallItem)
    }
    return context
  }
  agent = new Agent({
    initialState: {
      systemPrompt: agentSystemPrompt,
      model: active.piModel,
      tools: attemptTools(generation),
      messages: resumedMessages,
      thinkingLevel: initialParameters.reasoning,
    },
    prepareNextTurnWithContext: async ({ context }, signal) => {
      if (!await waitAtCostLimit(signal)) return undefined
      if (manager?.continuedWithoutAgent) disableAgentTools()
      // Pi holds its own snapshot between tool turns. Replace it after a provider
      // switch or a pause for approval, before the next summary or generation.
      const previous = currentGeneration
      if (refreshBeforeNextTurn) context = await refreshAttempt()
      else if (toolsDisabled) context = withoutAgentTools(context, agentSystemPrompt)
      const compacted = await compactAgentContext({
        phase: 'agent_mid_run',
        systemPrompt: context.systemPrompt,
        tools: context.tools ?? [],
        messages: context.messages,
        beforeAgentTurn: nextDisplayTurn(),
        signal,
      })
      if (compacted) adoptCompactedContext(compacted)
      if (compacted || currentGeneration !== previous) {
        return {
          model: active.piModel,
          context: { systemPrompt: agent.state.systemPrompt, tools: agent.state.tools, messages: agent.state.messages.slice() },
        }
      }
      return toolsDisabled ? { context } : undefined
    },
    streamFn: async (_model, context, options) => {
      const preparedContext = await prepareProviderContext(context)
      // An oversized request fails like a provider overflow, so the run compacts and continues instead of failing.
      const contextTokens = piContextTokens(preparedContext).tokens
      const contextLimit = hardContextLimit(active.model.contextWindow)
      if (contextTokens > contextLimit) throw new Error(contextOverflowErrorMessage(contextTokens, contextLimit))
      const resolvedParameters = resolveAgentModelParameters(active.model, record.response.parameters, options?.reasoning)
      const pricing = await cachedActivePricing(active.model.id)
      const reservation = await resizeBudgetReservation({
        responseId,
        accruedCostMicros: accruedCostMicros + accruedToolCostMicros + sidecarCostMicros + workspaceHoldMicrosAmount,
        accruedExtraCostMicros: accruedToolCostMicros + sidecarCostMicros + workspaceHoldMicrosAmount,
        requestInput: preparedContext,
        maxOutputTokens: publicOutputTokenLimit(active.model.maxOutputTokens, {
          ...resolvedParameters.parameters,
          ...record.response.parameters as Record<string, unknown>,
        }).max_output_tokens,
        minimumOutputReservationTokens: active.model.minimumOutputReservationTokens,
        pricing,
      })
      turnPricing.set(modelTurns, pricing)
      modelTurnStartedAt.set(modelTurns, Date.now())
      firstTokenTimeout?.clear()
      firstTokenTimeout = createFirstTokenTimeout(
        active.model.firstTokenTimeoutEnabled,
        active.model.firstTokenTimeoutSeconds,
        options?.signal,
      )
      const providerCostCapture = active.model.useProviderCost ? createProviderCostCapture() : undefined
      if (providerCostCapture) turnProviderCosts.set(modelTurns, providerCostCapture.costMicros)
      const recall = recallDiagnostics(currentGeneration.memory, resolvedParameters.reasoning)
      turnRecall.set(modelTurns, recall)
      return streamActiveProvider(preparedContext, {
        loopOptions: options,
        parameters: resolvedParameters.parameters,
        reasoning: resolvedParameters.reasoning,
        maxTokens: reservation.maxOutputTokens,
        signal: firstTokenTimeout.signal,
        fetch: diagnosticFetch({ purpose: 'generation', userId: record.response.userId, requestLogId: requestLog.id, modelCallId: turnAttemptIds.get(modelTurns), modelId: active.model.id, upstreamModelId: active.model.upstreamModelId, providerId: active.provider.id, metadata: { turnNumber: modelTurns, retryAttempt: currentRetryAttempt, recall } }, providerCostCapture?.fetch),
        onPayload: detailedPayloadsEnabled && (active.codex || active.piModel.api === 'google-generative-ai')
          ? async (payload: unknown, model: Model<Api>) => {
              const transformed = await options?.onPayload?.(payload, model)
              turnRequestPayloads.set(modelTurns, diagnosticPayload(transformed ?? payload, 'reconstructed').body)
              return transformed
            }
          : options?.onPayload,
      })
    },
    toolExecution: 'parallel',
    beforeToolCall: async (_context, signal) => {
      if (manager?.kind === 'computer' && manager.continuedWithoutAgent) return { block: true, reason: COMPUTER_UNAVAILABLE_MESSAGE }
      if (toolsDisabled || manager?.continuedWithoutAgent) return { block: true, reason: 'Agent tools were disabled at the user’s request' }
      // The start event already counted this call.
      if (toolCalls - initialToolCalls > settings.maxToolCalls) return { block: true, reason: `Tool call limit (${settings.maxToolCalls}) reached` }
      return await waitAtCostLimit(signal) ? undefined : { block: true, reason: 'Stopped at the cost limit' }
    },
    afterToolCall: async ({ toolCall, result }) => {
      const content = boundToolOutputContent(toolCall.name, result.content, result.details)
      return content ? { content } : undefined
    },
  })
  let lastRunPersistAt = 0
  // Display state lets a resumed run render the same output; only assistant messages are displayed.
  const runContext = () => ({
    systemPrompt: agentSystemPrompt,
    messages: messagesForPersistence(agent.state.messages),
    displayStart: skipMessageCount,
    archivedMessages: messagesForPersistence(archivedDisplayMessages.filter((message) => message.role === 'assistant')),
    promptRecorded,
    ...(continuedFromResponseId ? { continuedFromResponseId } : {}),
    ...(initialModelTurns > 0 ? { initialModelTurns } : {}),
    ...(initialToolCalls > 0 ? { initialToolCalls } : {}),
    billingTurns,
  })
  const persistRunContext = async (force = false) => {
    if (!force && Date.now() - lastRunPersistAt < 500) return
    lastRunPersistAt = Date.now()
    const context = runContext()
    await db.update(agentRuns).set({
      workspaceLeaseId: manager?.leaseId,
      context,
      hasMessages: context.messages.length > 0,
      modelTurns,
      toolCalls,
      updatedAt: new Date(),
    }).where(eq(agentRuns.id, runId))
  }
  const handleAgentEvent = async (event: AgentEvent) => {
    // The only user message pi-agent-core records during a run is the prompt; it is in agent.state.messages by now.
    if (event.type === 'message_end' && event.message.role === 'user') promptRecorded = true
    if (event.type === 'turn_start') {
      modelTurns += 1
      if (modelTurns - initialModelTurns > settings.maxModelTurns) {
        agentAbortReason ??= 'turn_limit'
        agent.abort()
      }
    } else if (event.type === 'message_start' && event.message.role === 'assistant') {
      if (!modelTurnStartedAt.has(modelTurns)) modelTurnStartedAt.set(modelTurns, Date.now())
      const attemptId = newId()
      const pricing = turnPricing.get(modelTurns) ?? await cachedActivePricing(active.model.id)
      turnRuntime.set(modelTurns, { runtime: active, index: activeIndex })
      turnAttemptIds.set(modelTurns, attemptId)
      turnPricing.set(modelTurns, pricing)
      turnRetryAttempts.set(modelTurns, currentRetryAttempt)
      const shouldUpdateResponseModel = persistedActualModelId !== active.model.id || persistedPricingVersionId !== pricing.id
      const writes: Promise<unknown>[] = [
        db.insert(generationAttempts).values({ id: attemptId, requestLogId: requestLog.id, modelId: active.model.id, upstreamModelId: active.model.upstreamModelId, source: 'agent', purpose: 'generation', fallbackFromModelId: activeIndex ? runtimes[activeIndex - 1]!.model.id : null, retryAttempt: currentRetryAttempt, turnNumber: modelTurns, status: 'in_progress' }),
        db.update(requestLogs).set({ status: 'in_progress', currentModelId: active.model.id, currentRetryAttempt, currentTurnNumber: modelTurns, fallbackUsed: activeIndex > 0, updatedAt: new Date() }).where(eq(requestLogs.id, requestLog.id)),
      ]
      if (shouldUpdateResponseModel) {
        writes.push(
          db.update(responses).set({ actualModelId: active.model.id, pricingVersionId: pricing.id }).where(eq(responses.id, responseId))
            .then(() => {
              persistedActualModelId = active.model.id
              persistedPricingVersionId = pricing.id
            }),
        )
      }
      await Promise.all(writes)
    } else if (event.type === 'message_update') {
      const update = event.assistantMessageEvent
      const substantiveOutput = agentStreamEventHasSubstantiveOutput(update)
      if (substantiveOutput) {
        firstTokenTimeout?.clear()
        if (!turnOutputStarted.has(modelTurns)) turnFirstTokenMs.set(modelTurns, Date.now() - (modelTurnStartedAt.get(modelTurns) ?? Date.now()))
        turnOutputStarted.add(modelTurns)
      }
      if (update.type === 'text_delta') await emit('response.output_text.delta', {
        delta: update.delta,
        item_id: `agent:${modelTurns}:${update.contentIndex}:message`,
        agent_turn: modelTurns,
        content_index: update.contentIndex,
      })
      if (update.type === 'thinking_delta') await emit('response.reasoning_summary_text.delta', {
        delta: update.delta,
        item_id: `agent:${modelTurns}:${update.contentIndex}:reasoning`,
        agent_turn: modelTurns,
        content_index: update.contentIndex,
      })
      if (
        (update.type === 'text_delta' || update.type === 'thinking_delta')
        && Date.now() - lastSnapshotAt >= config.RESPONSE_SNAPSHOT_INTERVAL_MS
      ) await snapshot()
    } else if (event.type === 'message_end' && event.message.role === 'assistant') {
      firstTokenTimeout?.clear()
      const message = event.message as AssistantMessage
      const completedTurnNumber = modelTurns
      if (active.codex || active.piModel.api === 'google-generative-ai') await recordReconstructedDiagnostic({ requestLogId: requestLog.id, modelCallId: turnAttemptIds.get(modelTurns), purpose: 'generation', providerId: active.provider.id, modelId: active.model.id, upstreamModelId: active.model.upstreamModelId }, turnRequestPayloads.get(modelTurns), message, { turnNumber: modelTurns, firstTokenMs: turnFirstTokenMs.get(modelTurns), recall: turnRecall.get(modelTurns) }, message.stopReason === 'error' ? 'failed' : 'completed')
      turnRequestPayloads.delete(completedTurnNumber)
      turnRecall.delete(completedTurnNumber)
      const completedRuntime = turnRuntime.get(completedTurnNumber) ?? { runtime: active, index: activeIndex }
      const turnUsage = { inputTokens: message.usage.input + message.usage.cacheRead + message.usage.cacheWrite, cachedInputTokens: message.usage.cacheRead, cacheWriteTokens: message.usage.cacheWrite, outputTokens: message.usage.output, reasoningTokens: message.usage.reasoning ?? 0, totalTokens: message.usage.totalTokens }
      usage = { inputTokens: usage.inputTokens + turnUsage.inputTokens, cachedInputTokens: usage.cachedInputTokens + turnUsage.cachedInputTokens, cacheWriteTokens: usage.cacheWriteTokens + turnUsage.cacheWriteTokens, outputTokens: usage.outputTokens + turnUsage.outputTokens, reasoningTokens: usage.reasoningTokens + turnUsage.reasoningTokens, totalTokens: usage.totalTokens + turnUsage.totalTokens }
      const pricing = turnPricing.get(completedTurnNumber) ?? await cachedActivePricing(completedRuntime.runtime.model.id)
      const configuredTurnCost = calculateCostMicros(turnUsage, pricing)
      const providerTurnCost = completedRuntime.runtime.model.useProviderCost
        ? await turnProviderCosts.get(completedTurnNumber)?.()
        : undefined
      const turnCost = providerTurnCost ?? configuredTurnCost
      accruedCostMicros += turnCost
      await retainBudgetReservation(responseId, accruedCostMicros + accruedToolCostMicros + sidecarCostMicros + workspaceHoldMicrosAmount,
        accruedToolCostMicros + sidecarCostMicros + workspaceHoldMicrosAmount)
      if (completedRuntime.runtime.codex) {
        inferenceReferenceCostMicros += codexInferenceReferenceCostMicros(completedRuntime.runtime.piModel, turnUsage)
      }
      billingTurns.push({ modelId: completedRuntime.runtime.model.id, pricingVersionId: pricing.id, usage: turnUsage, costMicros: turnCost })
      const turnDurationMs = Date.now() - (modelTurnStartedAt.get(completedTurnNumber) ?? Date.now())
      turnDurationsMs.set(completedTurnNumber, turnDurationMs)
      const outputStarted = turnOutputStarted.has(completedTurnNumber) || assistantMessageHasOutput(message)
      if (outputStarted) turnOutputStarted.add(completedTurnNumber)
      const failed = message.stopReason === 'error' || message.stopReason === 'aborted'
      if (!failed) {
        currentRetryAttempt = 1
        successfulModelTurns += 1
      }
      if (!failed || outputStarted) lastResponder = { runtime: completedRuntime.runtime, pricing }
      const cancellationRequested = message.stopReason === 'aborted'
        && (agentAbortReason === 'cancellation' || await isCancellationRequested(responseId))
      const errorCategory = failed
        ? cancellationRequested ? 'cancellation' : classifyGenerationError(new Error(message.errorMessage || 'Agent model turn failed'))
        : undefined
      await db.update(generationAttempts).set({
        status: failed ? 'failed' : 'completed', upstreamResponseId: message.responseId, errorCategory, errorMessage: message.errorMessage,
        inputTokens: turnUsage.inputTokens, cachedInputTokens: turnUsage.cachedInputTokens, cacheWriteTokens: turnUsage.cacheWriteTokens, outputTokens: turnUsage.outputTokens,
        reasoningTokens: turnUsage.reasoningTokens, costMicros: turnCost,
        durationMs: turnDurationMs, completedAt: new Date(),
      }).where(eq(generationAttempts.id, turnAttemptIds.get(completedTurnNumber)!))
      await db.update(requestLogs).set({
        actualModelId: lastResponder?.runtime.model.id,
        inputTokens: usage.inputTokens,
        cachedInputTokens: usage.cachedInputTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        outputTokens: usage.outputTokens,
        reasoningTokens: usage.reasoningTokens,
        costMicros: accruedCostMicros + accruedToolCostMicros,
        eventCount: sql`${requestLogs.eventCount} + 1`,
        updatedAt: new Date(),
      }).where(eq(requestLogs.id, requestLog.id))
      const reasoningContentIndex = Array.isArray(message.content)
        ? message.content.findIndex((part) => {
            const candidate = part as { type?: string; thinking?: string }
            return candidate.type === 'thinking' && Boolean(candidate.thinking?.trim())
          })
        : -1
      if (reasoningContentIndex >= 0) {
        await emit('pulpo.agent.reasoning.completed', {
          id: `agent:${completedTurnNumber}:${reasoningContentIndex}:reasoning`,
          agent_turn: completedTurnNumber,
          agent_content_index: reasoningContentIndex,
          durationMs: turnDurationMs,
        })
      }
      if (!failed && isSlowCompletion(completedRuntime.runtime.model, turnDurationMs, turnUsage.outputTokens)) {
        await markModelSticky(redis, completedRuntime.runtime.model, 'slow_completion')
        if (completedRuntime.index === activeIndex) await activateFallbackRuntime(completedRuntime.index)
      }
      prepareResearchBatch(configuredWebTools, message.content.filter(part => part.type === 'toolCall'), webToolsSettings,
        additional => Boolean(costLimitPause({
          responseId, thresholdMicros: costLimitMicros, costMicros: currentCostMicros() + additional,
          current: currentRunCostLimitItem(),
        })))
      await snapshotIfDue()
    } else if (event.type === 'tool_execution_start') {
      toolCalls += 1
      const item: ToolTimelineItem = {
        id: event.toolCallId,
        type: 'pulpo_tool',
        tool: event.toolName,
        arguments: event.args,
        status: 'queued',
        output: '',
      }
      toolItems.set(event.toolCallId, item)
      await db.insert(toolExecutions).values({ id: newId(), agentRunId: runId, operationId: event.toolCallId, toolName: event.toolName, arguments: {}, status: 'queued' }).onConflictDoNothing()
      await emit('pulpo.agent.tool.queued', item)
      await snapshotIfDue(true)
    } else if (event.type === 'tool_execution_update') {
      const item = toolItems.get(event.toolCallId); const delta = truncateUtf8(toolResultText(event.partialResult), settings.maxToolOutputBytes)
      if (item) item.output = delta
      await emit('pulpo.agent.tool.delta', { id: event.toolCallId, delta })
      await snapshotIfDue()
    } else if (event.type === 'tool_execution_end') {
      const output = truncateUtf8(toolResultText(event.result), settings.maxToolOutputBytes)
      const details = toolResultDetails(event.result)
      const imagePreview = toolShowsImage(event.toolName) && !event.isError
        ? toolImagePreviewSchema.safeParse(details.imagePreview).data
        : undefined
      const sources = !event.isError && (event.toolName === 'web_search' || event.toolName === 'web_fetch')
        ? webSourceSchema.array().max(20).safeParse(details.sources).data : undefined
      const evidence = sources?.length ? { sources } : {}
      const providerExecution = webProviderExecutions.get(event.toolCallId)
      const errorCode = event.isError ? toolErrorCodes.get(event.toolCallId) : undefined
      toolErrorCodes.delete(event.toolCallId)
      const providerCostMicros = nonNegativeMicros(details.providerCostMicros ?? providerExecution?.providerCostMicros)
      const billedCostMicros = event.isError ? 0 : nonNegativeMicros(details.billedCostMicros)
      const item = toolItems.get(event.toolCallId)
      if (item) {
        const durationMs = item.startedAt ? Math.max(0, Date.now() - Date.parse(item.startedAt)) : undefined
        Object.assign(item, { ...evidence, ...(imagePreview ? { imagePreview } : {}), output, status: event.isError ? 'failed' : 'completed', isError: event.isError, ...(errorCode ? { errorCode } : {}), ...(durationMs !== undefined ? { durationMs } : {}) })
      }
      await recordReconstructedDiagnostic({ requestLogId: requestLog.id, operationId: event.toolCallId, purpose: 'tool', metadata: { toolName: event.toolName } }, item?.arguments, { output }, { durationMs: item?.durationMs, ...(event.isError ? { failureStage: 'tool' } : {}) }, event.isError ? 'failed' : 'completed')
      const settle = (connection: Pick<typeof db, 'update'>) => connection.update(toolExecutions).set({
        workspaceLeaseId: manager?.leaseId,
        status: event.isError ? 'failed' : 'completed',
        output: null,
        ...(event.toolName === 'generate_image' ? {} : { provider: typeof details.provider === 'string' ? details.provider : providerExecution?.provider }),
        ...(event.toolName === 'generate_image' ? {} : { providerAttempts: Array.isArray(details.providerAttempts) ? details.providerAttempts : providerExecution?.attempts ?? [] }),
        providerCostMicros,
        ...(event.toolName === 'generate_image' ? {} : { billedCostMicros }),
        completedAt: new Date(),
        updatedAt: new Date(),
      }).where(and(eq(toolExecutions.agentRunId, runId), eq(toolExecutions.operationId, event.toolCallId)))
      const web = event.toolName === 'web_search' || event.toolName === 'web_fetch'
      if (!web) await settle(db)
      // Commit web receipts and their charges together, even when another call in the
      // batch hasn't returned yet. A restarted worker can reconstruct the missing messages.
      await emit('pulpo.agent.tool.completed', {
        id: event.toolCallId, ...evidence, output, isError: event.isError, durationMs: item?.durationMs,
        ...(errorCode ? { errorCode } : {}),
        ...(imagePreview ? { imagePreview } : {}),
      }, web ? projection => db.transaction(async tx => {
        await settle(tx)
        await tx.update(responses).set({ output: projection.output, lastSequence: projection.sequence, updatedAt: new Date() })
          .where(eq(responses.id, responseId))
      }) : undefined)
      if (event.toolName === 'generate_image') {
        accruedToolCostMicros = await readToolCost()
      } else {
        accruedToolCostMicros += billedCostMicros
      }
      webProviderExecutions.delete(event.toolCallId)
      if (manager?.continuedWithoutAgent) disableAgentTools()
      await snapshotIfDue(true)
    }
    // Persist agent_runs.context only when durable message history changes (user prompt,
    // assistant message with tool calls before execution, and completed tool results).
    if (event.type === 'message_end') {
      await persistRunContext(true)
    }
  }
  agent.subscribe(event => event.type === 'tool_execution_end'
    ? webOperations(() => handleAgentEvent(event))
    : handleAgentEvent(event))
  await db.update(responses).set({ status: 'in_progress', startedAt: new Date(), updatedAt: new Date() }).where(eq(responses.id, responseId))
  try {
    if (quickAnswer && await isCancellationRequested(responseId)) throw new Error('Generation cancelled')
    await resizeBudgetReservation({
      responseId, accruedCostMicros: accruedCostMicros + accruedToolCostMicros + sidecarCostMicros,
      accruedExtraCostMicros: accruedToolCostMicros + sidecarCostMicros,
      requestInput: record.response.input,
      maxOutputTokens: Math.min(active.model.minimumOutputReservationTokens, publicOutputTokenLimit(active.model.maxOutputTokens, record.response.parameters as Record<string, unknown>).max_output_tokens),
      minimumOutputReservationTokens: active.model.minimumOutputReservationTokens,
      pricing: await cachedActivePricing(active.model.id),
    })
    await emit('pulpo.agent.started', { runId })
    // A compaction cut short by a crash never finishes; close it before the run goes on.
    for (const item of interruptedCompactionItems(compactionItems)) await updateCompaction(item)
    // Connecting is cheap and says at once whether the computer is there: one that is not fails the
    // reply here, with the workspace step showing why, before any model turn is spent on it.
    if (manager?.kind === 'computer') {
      await manager.ensureLease().catch((error: unknown) => {
        // What the workspace says is written for the agent; the user gets it in their own terms.
        throw manager.continuedWithoutAgent ? new Error(COMPUTER_UNAVAILABLE_USER_MESSAGE) : error
      })
    }
    const initialPrompt = (manager
      ? buildAgentUserPrompt(record.response.input, attachedFiles, manager.paths.attachment)
      : responseInputText(record.response.input)) || 'How can I help?'
    const promptImages = await loadAgentPromptImages(attachedFiles, undefined, parseAuthSettings(attachmentSettingsValue).maxInlineImages)
    const initialMessage: AgentMessage = {
      role: 'user',
      content: [{ type: 'text', text: initialPrompt }, ...promptImages],
      timestamp: Date.now(),
    }
    if (!existingRun) {
      // The history is summarized; agent.prompt appends the incoming prompt after the summary.
      resumedMessages = await compactAgentContext({
        phase: 'pre_response',
        systemPrompt: agent.state.systemPrompt,
        tools: agent.state.tools,
        messages: resumedMessages,
        pending: [initialMessage],
      }) ?? agent.state.messages
      agent.state.messages = resumedMessages
      agent.state.model = active.piModel
      skipMessageCount = resumedMessages.length
    }
    lastSnapshotAt = Date.now()
    if (existingRun && resumedRunContinues({ promptRecorded }, resumedMessages.length, skipMessageCount)) {
      // A crash mid-tool saves the tool-call message last; pi-agent-core cannot continue from it.
      const resumable = resumableAgentMessages(agent.state.messages, Date.now(), toolItems)
      if (resumable.messages !== agent.state.messages) {
        agent.state.messages = resumable.messages
        const completedAt = new Date()
        for (const call of resumable.interruptedToolCalls) {
          const item = toolItems.get(call.id)
          const durationMs = item?.startedAt ? Math.max(0, completedAt.getTime() - Date.parse(item.startedAt)) : undefined
          if (item) Object.assign(item, { output: INTERRUPTED_TOOL_RESULT_TEXT, status: 'failed', isError: true, ...(durationMs !== undefined ? { durationMs } : {}) })
          await db.update(toolExecutions).set({ status: 'failed', completedAt, updatedAt: completedAt })
            .where(and(eq(toolExecutions.agentRunId, runId), eq(toolExecutions.operationId, call.id)))
          await emit('pulpo.agent.tool.completed', { id: call.id, output: INTERRUPTED_TOOL_RESULT_TEXT, isError: true, durationMs })
        }
        await persistRunContext(true)
      }
      if (resumable.continues) await agent.continue()
    } else await agent.prompt(initialMessage)
    let last = agent.state.messages.at(-1)
    // Any context recovery disables ordinary retries and fallback for the rest of the run.
    let contextRecovered = false
    let successfulTurnsAtRecovery: number | undefined
    while (last?.role === 'assistant' && (last.stopReason === 'error' || last.stopReason === 'aborted')) {
      const failedTurnNumber = modelTurns
      const failedRuntime = turnRuntime.get(failedTurnNumber) ?? { runtime: active, index: activeIndex }
      const outputStarted = turnOutputStarted.has(failedTurnNumber) || assistantMessageHasOutput(last)
      // Recovering twice without a successful turn in between would loop on a context that cannot shrink.
      const recoveryAllowed = active.model.compactionEnabled
        && (successfulTurnsAtRecovery === undefined || successfulModelTurns > successfulTurnsAtRecovery)
      const overflow = contextOverflowOutcome(last, { contextWindow: active.model.contextWindow, outputStarted, recoveryAllowed })
      // Resending or rerouting an oversized request cannot help, so an overflow that cannot be recovered fails the run.
      if (overflow === 'stop') break
      if (overflow === 'recover') {
        const failedMessage = last
        agent.state.messages = agent.state.messages.slice(0, -1)
        // The forced summary is itself a provider request.
        const { messages: originalMessages } = await refreshAttempt()
        const compactedMessages = await compactAgentContext({
          phase: 'agent_mid_run',
          systemPrompt: agent.state.systemPrompt,
          tools: agent.state.tools,
          messages: originalMessages,
          force: true,
          beforeAgentTurn: nextDisplayTurn(),
        })
        if (!compactedMessages) {
          agent.state.messages = [...agent.state.messages, failedMessage]
          break
        }
        adoptCompactedContext(compactedMessages)
        contextRecovered = true
        successfulTurnsAtRecovery = successfulModelTurns
        await agent.continue()
        last = agent.state.messages.at(-1)
        continue
      }
      const cancellationRequested = await isCancellationRequested(responseId) || agentAbortReason !== undefined
      const retryAttempt = nextAgentRetryAttempt({
        message: last,
        currentAttempt: turnRetryAttempts.get(failedTurnNumber) ?? 1,
        maxAttempts: agentModelAttemptLimit(runtimes.map((candidate) => candidate.model), failedRuntime.index),
        outputStarted,
        cancellationRequested,
        hasFallback: failedRuntime.index + 1 < runtimes.length,
      })
      if (retryAttempt !== undefined && !contextRecovered) {
        const retryPolicy = failedRuntime.index > 0 ? runtimes[failedRuntime.index - 1]!.model : failedRuntime.runtime.model
        if (retryPolicy.retryDelaySeconds > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryPolicy.retryDelaySeconds * 1_000))
        }
        if (await isCancellationRequested(responseId) || agentAbortReason !== undefined) break
        currentRetryAttempt = retryAttempt
        agent.state.messages = agent.state.messages.slice(0, -1)
        await db.update(requestLogs).set({ retryCount: sql`${requestLogs.retryCount} + 1`, updatedAt: new Date() }).where(eq(requestLogs.id, requestLog.id))
        await refreshAttempt()
        await agent.continue()
        last = agent.state.messages.at(-1)
        continue
      }
      if (!canFallbackAgentTurn({ message: last, outputStarted, cancellationRequested, contextRetryAttempted: contextRecovered })) break
      if (failedRuntime.index !== activeIndex || activeIndex + 1 >= runtimes.length) break
      await markModelSticky(redis, failedRuntime.runtime.model, classifyGenerationError(new Error(last.errorMessage || 'Agent model turn failed')))
      agent.state.messages = agent.state.messages.slice(0, -1)
      if (!await activateFallbackRuntime(failedRuntime.index)) break
      await refreshAttempt()
      await agent.continue()
      last = agent.state.messages.at(-1)
    }
    if (last?.role === 'assistant' && (last.stopReason === 'error' || last.stopReason === 'aborted')) throw new Error(last.errorMessage || 'Agent model turn failed')
    const cancelled = await isCancellationRequested(responseId)
    if (cancelled) throw new Error('Generation cancelled')
    const terminalStatus = last?.role === 'assistant' && last.stopReason === 'length' ? 'incomplete' : 'completed'
    await snapshot(terminalStatus)
    await persistResponseItems(responseId, latestPersistedOutput)
    const terminalContext = runContext()
    await db.update(agentRuns).set({ status: 'completed', context: terminalContext, hasMessages: terminalContext.messages.length > 0, modelTurns, toolCalls, completedAt: new Date(), updatedAt: new Date() }).where(eq(agentRuns.id, runId))
    const finalResponder = lastResponder ?? { runtime: active, pricing: await cachedActivePricing(active.model.id) }
    await db.update(responses).set({ actualModelId: finalResponder.runtime.model.id, pricingVersionId: finalResponder.pricing.id }).where(eq(responses.id, responseId))
    const postTasks: PostResponseTaskResult = terminalStatus === 'completed'
      ? await runPostResponseTasks(record, finalResponder.runtime, latestPersistedOutput, requestLog.id)
      : { costMicros: 0 }
    if (postTasks.error) {
      const error = postTasks.error
      if (finalResponder.runtime.codex && codexErrorRequiresReauthentication(error)) {
        await markCodexReauthenticationRequired(record.response.userId, 'Your Codex connection needs to be renewed.')
      }
      console.warn(JSON.stringify({
        level: 'warn', service: 'pulpo-worker', event: 'post_response_tasks.failed', responseId,
        error: finalResponder.runtime.codex ? safeCodexErrorMessage(error) : error instanceof Error ? error.message : String(error),
      }))
    }
    const postTaskCostMicros = postTasks.costMicros
    const workspaceElapsedMs = workspaceReadyAtMs !== undefined && settings.billWorkspaces ? Date.now() - workspaceReadyAtMs : 0
    workspaceCostMicros = workspaceUsageMicros(workspaceElapsedMs, settings.workspacePricePerMinuteMicros)
    accruedToolCostMicros = await readToolCost()
    const settlement = agentSettlementAmounts({
      totalTokens: usage.totalTokens,
      generationCostMicros: accruedCostMicros,
      toolCostMicros: accruedToolCostMicros,
      sidecarCostMicros,
      postTaskCostMicros,
      workspaceCostMicros,
    })
    const cost = settlement.shouldSettle
      ? await settleBudget({
        responseId,
        usage,
        latencyMs: Date.now() - startedAt,
        costMicrosOverride: settlement.costMicrosOverride,
        additionalCostMicros: settlement.additionalCostMicros,
        inferenceReferenceCostMicros,
        workspace: manager ? { minutes: workspaceBillableMinutes(workspaceElapsedMs), costMicros: workspaceCostMicros } : undefined,
      })
      : (await releaseBudget(responseId), 0)
    const totalDurationMs = Date.now() - startedAt
    await db.update(requestLogs).set({ status: terminalStatus, actualModelId: finalResponder.runtime.model.id, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, cacheWriteTokens: usage.cacheWriteTokens, outputTokens: usage.outputTokens, reasoningTokens: usage.reasoningTokens, costMicros: cost, durationMs: totalDurationMs, tokensPerSecond: totalDurationMs > 0 ? completionTokensPerSecond(totalDurationMs, usage.outputTokens) : null, completedAt: new Date(), updatedAt: new Date() }).where(eq(requestLogs.id, requestLog.id))
    await publishAdminUsage(requestLog.id, true)
  } catch (error) {
    // Compaction and overflow texts may mention tokens, which the Codex reauthentication check would misread.
    const contextFailure = isContextFailure(error)
    const errorMessage = active.codex
      ? contextFailure ? codexContextFailureMessage(error) : safeCodexErrorMessage(error)
      : error instanceof Error ? error.message : String(error)
    if (active.codex) {
      agent.state.messages = agent.state.messages.map((message) => (
        message.role === 'assistant' && message.errorMessage ? { ...message, errorMessage } : message
      ))
    }
    if (active.codex && !contextFailure && codexErrorRequiresReauthentication(error)) {
      await markCodexReauthenticationRequired(record.response.userId, 'Your Codex connection needs to be renewed.')
    }
    const cancelled = await isCancellationRequested(responseId)
    const status = cancelled ? 'cancelled' : 'failed'
    await snapshot(status, errorMessage)
    const failedContext = runContext()
    await db.update(agentRuns).set({ status, error: errorMessage, context: failedContext, hasMessages: failedContext.messages.length > 0, completedAt: new Date(), updatedAt: new Date() }).where(eq(agentRuns.id, runId))
    const finalResponder = lastResponder ?? { runtime: active, pricing: await cachedActivePricing(active.model.id) }
    await db.update(responses).set({ actualModelId: finalResponder.runtime.model.id, pricingVersionId: finalResponder.pricing.id }).where(eq(responses.id, responseId))
    const workspaceElapsedMs = workspaceReadyAtMs !== undefined && settings.billWorkspaces ? Date.now() - workspaceReadyAtMs : 0
    workspaceCostMicros = workspaceUsageMicros(workspaceElapsedMs, settings.workspacePricePerMinuteMicros)
    accruedToolCostMicros = await readToolCost()
    const settlement = agentSettlementAmounts({
      totalTokens: usage.totalTokens,
      generationCostMicros: accruedCostMicros,
      toolCostMicros: accruedToolCostMicros,
      sidecarCostMicros,
      workspaceCostMicros,
    })
    const cost = settlement.shouldSettle
      ? await settleBudget({
        responseId,
        usage,
        latencyMs: Date.now() - startedAt,
        costMicrosOverride: settlement.costMicrosOverride,
        additionalCostMicros: settlement.additionalCostMicros,
        inferenceReferenceCostMicros,
        workspace: manager ? { minutes: workspaceBillableMinutes(workspaceElapsedMs), costMicros: workspaceCostMicros } : undefined,
      })
      : (await releaseBudget(responseId), 0)
    const totalDurationMs = Date.now() - startedAt
    await db.update(requestLogs).set({ status, actualModelId: finalResponder.runtime.model.id, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, cacheWriteTokens: usage.cacheWriteTokens, outputTokens: usage.outputTokens, reasoningTokens: usage.reasoningTokens, costMicros: cost, errorCategory: cancelled ? 'cancellation' : classifyGenerationError(error), errorMessage, durationMs: totalDurationMs, tokensPerSecond: totalDurationMs > 0 ? completionTokensPerSecond(totalDurationMs, usage.outputTokens) : null, completedAt: new Date(), updatedAt: new Date() }).where(eq(requestLogs.id, requestLog.id))
    await publishAdminUsage(requestLog.id, true)
    if (!cancelled) throw active.codex ? new Error(errorMessage) : error
  } finally {
    firstTokenTimeout?.clear()
    clearTimeout(abortTimer); clearInterval(cancellationTimer)
  }
}
