import { scopeWithMessageReferences } from '../chats/file-scope.js'
import { canContinueWorkspaceScope } from '../agent/workspace-scope.js'
import { searchQuickAnswerScope } from '../search/quick-answer-policy.js'
import { MAX_MESSAGE_ATTACHMENTS } from '@pulpo/contracts'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { ChatPreset, CreateChatResponseInput, ResponseSnapshot } from '@pulpo/contracts'
import { db } from '../database/client.js'
import { agentRuns, applicationSettings, attachments, chats, modelPresetChoices, modelPresets, models, requestLogs, responses, userProviderCredentials } from '../database/schema.js'
import { getActivePricing, releaseBudget, reserveBudget } from '../accounting/service.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { generationQueue } from '../jobs.js'
import { parseAgentSettings, parseAuthSettings, parseLoggingSettings } from '../settings/application-settings.js'
import { getApplicationSetting } from '../settings/cache.js'
import { publishAdminUsage } from '../admin/usage-events.js'
import { parseResponseUsage } from './usage.js'
import { PresetResolutionError, resolvePresetActions, type PresetResolutionModel } from './presets.js'
import { attachmentsRequireAgentMode } from '../attachments/policy.js'
import {
  accessibleChatCondition,
  scheduleTemporaryChatExpiry,
  temporaryChatExpiryValue,
  temporaryChatExpiresAt,
  temporaryChatIsExpired,
} from '../chats/temporary.js'
import { sanitizeOutputForClient } from './public-output.js'
import { responseSearchVectorSql } from './search-vector.js'
import { responseAttachmentIds } from '../messages/input.js'
import { droppedPublicModelParameters, resolveModelParameters } from './model-parameters.js'
import { publicOutputTokenLimit } from './upstream-request.js'
import { requireCodexEnabled } from '../codex/policy.js'
import { CODEX_PI_PROVIDER_ID, CODEX_PROVIDER_ID } from '../codex/constants.js'
import { detailedPayloadPolicy } from '../logging/detailed-payload-retention.js'
import { discardRequestAnalytics, recordRequestAdmission, type ClientAttribution } from '../analytics/capture.js'
import { assertModelsAvailableOnPlatform } from '../catalog/model-platforms.js'
import { assertModelsAccessibleToUser } from '../catalog/model-access.js'
import { admitComputer } from '../computer/admission.js'
import { admitPhone } from '../phone/admission.js'

export interface CreateResponsePreloaded {
  chat?: typeof chats.$inferSelect
  modelsById?: ReadonlyMap<string, typeof models.$inferSelect>
  platformCheckedModelIds?: ReadonlySet<string>
  accessCheckedModelIds?: ReadonlySet<string>
  onUpdatedChat?: (chat: typeof chats.$inferSelect) => void
}

export interface CreateResponseOptions {
  requestReceivedAt?: Date | null
  /** Owner of the chat, response, files, memory document, and conversation context. */
  ownerUserId: string
  /** Account whose billing entitlements fund the generation. Defaults to the owner. */
  billingUserId?: string
  /** Administrator responsible for an impersonated action, when applicable. */
  actorUserId?: string | null
  chatId: string
  apiKeyId?: string | null
  input: CreateChatResponseInput
  rawInput?: unknown
  parameters?: Record<string, unknown>
  metadata?: Record<string, string>
  /** Whether an API response may be retrieved through the public Responses lifecycle. */
  publiclyStored?: boolean
  idempotencyKey?: string | null
  idempotencyScope?: string
  idempotencyFingerprint?: string | null
  parentResponseId?: string | null
  invalidParentError?: () => AppError
  userMessageId?: string
  branchReason?: 'message' | 'regenerate' | 'user_edit' | 'continue'
  /** Pre-seeded output and agent-run checkpoint when continuing a failed/stopped agent response. */
  continuation?: {
    sourceResponseId: string
    output: unknown[]
    agentRun: {
      context: Record<string, unknown>
      modelTurns: number
      toolCalls: number
    }
  }
  /** App surface that sent the request, for admin analytics. */
  client?: ClientAttribution | null
  /** Optional already-validated records from the caller to avoid duplicate DB lookups. */
  preloaded?: CreateResponsePreloaded
}

async function loadPresetModel(
  modelId: string,
  loadedModels?: Map<string, typeof models.$inferSelect>,
): Promise<PresetResolutionModel | undefined> {
  let model = loadedModels?.get(modelId)
  if (!model) {
    ;[model] = await db.select().from(models).where(eq(models.id, modelId)).limit(1)
    if (!model) return undefined
    loadedModels?.set(model.id, model)
  }
  const presetRows = await db.select().from(modelPresets).where(eq(modelPresets.modelId, model.id)).orderBy(modelPresets.sortOrder)
  const choiceRows = presetRows.length
    ? await db.select().from(modelPresetChoices)
      .where(inArray(modelPresetChoices.presetId, presetRows.map((preset) => preset.id)))
      .orderBy(modelPresetChoices.sortOrder)
    : []
  const choicesByPreset = new Map<string, Array<typeof modelPresetChoices.$inferSelect>>()
  for (const choice of choiceRows) {
    const list = choicesByPreset.get(choice.presetId)
    if (list) list.push(choice)
    else choicesByPreset.set(choice.presetId, [choice])
  }
  const presets: ChatPreset[] = presetRows.map((preset) => {
    const presetChoices = choicesByPreset.get(preset.id) ?? []
    const defaultChoice = preset.defaultChoiceId
      ? presetChoices.find((choice) => choice.id === preset.defaultChoiceId)
      : undefined
    return {
      id: preset.publicId,
      name: preset.name,
      icon: preset.icon as ChatPreset['icon'],
      defaultChoiceId: defaultChoice?.publicId ?? null,
      choices: presetChoices.map((choice) => ({
        id: choice.publicId,
        displayName: choice.displayName,
        icon: choice.icon as ChatPreset['icon'] | null,
        action: { type: choice.actionType, ...(choice.action as Record<string, unknown>) } as ChatPreset['choices'][number]['action'],
      })),
    }
  })
  return { id: model.id, enabled: model.enabled, allowedParameters: model.allowedParameters as string[], presets }
}

export async function resolveResponseGeneration(
  modelId: string,
  presetSelections: Record<string, string>,
  loadedModels?: Map<string, typeof models.$inferSelect>,
) {
  try {
    return await resolvePresetActions(modelId, presetSelections, (id) => loadPresetModel(id, loadedModels))
  } catch (error) {
    if (!(error instanceof PresetResolutionError)) throw error
    if (error.code === 'conflicting_redirects') throw new AppError(400, 'conflicting_model_redirects', error.message)
    if (error.code === 'redirect_cycle') throw new AppError(409, 'preset_redirect_cycle', error.message)
    throw new AppError(400, 'model_not_found', error.message, 'invalid_request_error', 'model')
  }
}

export async function createResponse(options: CreateResponseOptions) {
  const idempotencyScope = options.idempotencyScope ?? 'default'
  if (options.idempotencyKey) {
    const [existing] = await db
      .select({ response: responses })
      .from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.userId, options.ownerUserId),
        eq(responses.idempotencyScope, idempotencyScope),
        eq(responses.idempotencyKey, options.idempotencyKey),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      ))
      .limit(1)
    if (existing) {
      if (
        options.idempotencyFingerprint
        && existing.response.idempotencyFingerprint
        && options.idempotencyFingerprint !== existing.response.idempotencyFingerprint
      ) {
        throw new AppError(409, 'idempotency_conflict', 'The idempotency key was already used with a different request', 'invalid_request_error')
      }
      return existing.response
    }
  }
  const now = new Date()
  let chat = options.preloaded?.chat
  if (!chat) {
    ;[chat] = await db
      .select()
      .from(chats)
      .where(and(
        eq(chats.id, options.chatId),
        eq(chats.userId, options.ownerUserId),
        isNull(chats.deletedAt),
        accessibleChatCondition(now),
      ))
      .limit(1)
  }
  if (!chat) {
    const [owned] = await db.select({ temporary: chats.temporary, expiresAt: chats.expiresAt })
      .from(chats)
      .where(and(eq(chats.id, options.chatId), eq(chats.userId, options.ownerUserId), isNull(chats.deletedAt)))
      .limit(1)
    if (owned && temporaryChatIsExpired(owned, now)) {
      throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
    }
    throw notFound('Chat')
  }
  const loadedModels = new Map<string, typeof models.$inferSelect>(options.preloaded?.modelsById ?? [])
  const resolved = await resolveResponseGeneration(options.input.modelId, options.input.presetSelections, loadedModels)
  const cachedModel = loadedModels.get(resolved.effectiveModelId)
  const model = cachedModel && cachedModel.enabled
    ? cachedModel
    : (await db.select().from(models).where(and(eq(models.id, resolved.effectiveModelId), eq(models.enabled, true))).limit(1))[0]
  if (!model) throw new AppError(400, 'model_not_found', 'The selected model is unavailable', 'invalid_request_error', 'model')
  const platformIdsToCheck = [options.input.modelId, model.id].filter((modelId) => !options.preloaded?.platformCheckedModelIds?.has(modelId))
  if (platformIdsToCheck.length) await assertModelsAvailableOnPlatform(platformIdsToCheck, options.client)
  const accessIdsToCheck = [options.input.modelId, model.id].filter((modelId) => !options.preloaded?.accessCheckedModelIds?.has(modelId))
  if (accessIdsToCheck.length) await assertModelsAccessibleToUser(accessIdsToCheck, options.ownerUserId)
  if (model.providerConnectionId === CODEX_PROVIDER_ID) {
    await requireCodexEnabled()
    if (options.apiKeyId) {
      throw new AppError(400, 'codex_ui_only', 'Codex subscription models are only available in Pulpo UI clients', 'invalid_request_error', 'model')
    }
    if (options.actorUserId) {
      throw new AppError(403, 'codex_owner_only', 'Codex subscriptions can only be used directly by the connected account owner', 'permission_error', 'model')
    }
    const [credential] = await db.select({ status: userProviderCredentials.status }).from(userProviderCredentials).where(and(
      eq(userProviderCredentials.userId, options.ownerUserId), eq(userProviderCredentials.providerId, CODEX_PI_PROVIDER_ID),
    )).limit(1)
    if (credential?.status !== 'connected') {
      throw new AppError(401, 'codex_reauthentication_required', 'Connect your Codex subscription in Settings to use this model', 'authentication_error', 'model')
    }
  }
  let admittedParameters = options.parameters
  if (options.apiKeyId && admittedParameters) {
    // OpenAI-compatible clients send tuning options the catalog may not allow
    // for this model. Drop them and use the model defaults rather than failing
    // the whole request; the worker applies the same allowlist when it builds
    // the upstream payload.
    const dropped = droppedPublicModelParameters(model, admittedParameters)
    if (dropped.length) {
      admittedParameters = Object.fromEntries(Object.entries(admittedParameters).filter(([key]) => !dropped.includes(key)))
      console.info(JSON.stringify({
        level: 'info', service: 'pulpo-api', event: 'public_api.parameters_dropped',
        apiKeyId: options.apiKeyId, modelId: model.id, parameters: dropped,
      }))
    }
  }
  const origin = options.actorUserId ? 'admin_chat' : options.apiKeyId ? 'api' : 'web'
  // Each device selection comes from the current client request.
  let computer: ReturnType<typeof admitComputer> = null
  let phone: ReturnType<typeof admitPhone> = null
  if (options.apiKeyId && options.input.agentMode && !options.input.phone) {
    throw new AppError(400, 'agent_web_only', 'Agent mode is only available in Pulpo web chat')
  }
  if (options.input.agentMode || options.input.phone) {
    const agentSettings = parseAgentSettings(await getApplicationSetting('agent'))
    phone = admitPhone({
      phone: options.input.phone, origin, clientFeatures: options.client?.features,
      phoneToolsAccess: agentSettings.phoneToolsAccess, model,
    })
    if (options.input.agentMode) {
      if (!agentSettings.enabled) throw new AppError(503, 'agent_unavailable', 'Agent mode is not enabled')
      if (!model.agentEnabled) throw new AppError(400, 'model_not_agent_capable', 'The selected model is not enabled for agent mode')
      computer = admitComputer({
        computer: options.input.computer, agentMode: true, origin,
        clientFeatures: options.client?.features, computerAccess: agentSettings.computerAccess,
      })
    }
  }
  const parameters: Record<string, unknown> = { ...(admittedParameters ?? {}), ...resolved.parameters }
  const maxOutputTokens = publicOutputTokenLimit(model.maxOutputTokens, {
    ...resolveModelParameters(model, parameters, { publicApi: Boolean(options.apiKeyId) }),
    ...(options.input.maxOutputTokens !== undefined ? { max_output_tokens: options.input.maxOutputTokens } : {}),
  }).max_output_tokens
  // Preserve the requested ceiling for every origin and fallback. Each provider
  // call independently reserves an affordable limit beneath this ceiling.
  parameters.max_output_tokens = maxOutputTokens
  const pricing = await getActivePricing(model.id)
  const requestedId = options.input.clientId
  if (requestedId) {
    const [existingById] = await db.select().from(responses).where(eq(responses.id, requestedId)).limit(1)
    if (existingById) {
      if (existingById.userId !== options.ownerUserId || existingById.chatId !== options.chatId) {
        throw new AppError(409, 'response_id_conflict', 'Response id is already in use')
      }
      return existingById
    }
  }
  const id = requestedId ?? newId()
  let previousActiveResponseId = chat.activeBranchLeafId ?? chat.activeResponseId
  let previousWorkspaceScopeId = chat.workspaceScopeId
  const executionMode = options.input.executionMode ?? model.executionMode
  const attachmentIds = [...new Set([
    ...options.input.attachmentIds,
    ...responseAttachmentIds(options.rawInput),
  ])]
  if (attachmentIds.length > MAX_MESSAGE_ATTACHMENTS) throw new AppError(400, 'attachment_count_exceeded', `Messages support up to ${MAX_MESSAGE_ATTACHMENTS} attachments`)
  let attachmentMimeTypes: string[] = []
  if (attachmentIds.length) {
    const ownedAttachments = await db.select().from(attachments).where(and(
      eq(attachments.userId, options.ownerUserId),
      eq(attachments.status, 'ready'),
      inArray(attachments.id, attachmentIds),
      or(isNull(attachments.chatId), eq(attachments.chatId, chat.id)),
    ))
    if (ownedAttachments.length !== attachmentIds.length) throw new AppError(400, 'attachment_not_ready', 'One or more attachments are unavailable')
    attachmentMimeTypes = ownedAttachments.map((attachment) => attachment.mimeType)
    if (!options.input.agentMode && attachmentsRequireAgentMode(ownedAttachments, parseAuthSettings(await getApplicationSetting('auth')).maxInlineImages)) {
      throw new AppError(400, 'attachment_requires_agent', 'These attachments require Agent mode: non-image files, large images, or too many images for a prompt')
    }
    await db.update(attachments).set({ chatId: chat.id, updatedAt: new Date() }).where(and(
      eq(attachments.userId, options.ownerUserId),
      inArray(attachments.id, attachmentIds),
      isNull(attachments.chatId),
      isNull(attachments.shelvedAt),
    ))
  }
  const storedInput = options.rawInput !== undefined
    ? (typeof options.rawInput === 'string' ? [{ role: 'user', content: options.rawInput }] : options.rawInput)
    : [{
    role: 'user',
    content: [
      { type: 'input_text', text: options.input.input },
      ...options.input.attachmentIds.map((attachmentId) => ({ type: 'input_file', attachment_id: attachmentId })),
    ],
  }]
  const acceptedAt = new Date()
  const admission = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(chats).where(and(
      eq(chats.id, chat.id), isNull(chats.deletedAt), isNull(chats.purgeStartedAt), accessibleChatCondition(acceptedAt),
    )).for('update')
    if (!current) throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
    previousActiveResponseId = current.activeBranchLeafId ?? current.activeResponseId
    previousWorkspaceScopeId = current.workspaceScopeId
    const parentResponseId = options.parentResponseId === undefined ? previousActiveResponseId : options.parentResponseId
    const [predecessor] = parentResponseId
      ? await tx.select({ status: responses.status, scope: responses.idempotencyScope }).from(responses)
        .where(and(eq(responses.id, parentResponseId), eq(responses.chatId, chat.id), eq(responses.userId, options.ownerUserId), isNull(responses.deletedAt))).limit(1)
      : []
    if (parentResponseId && !predecessor) throw options.invalidParentError ? options.invalidParentError() : notFound('Parent response')
    const [runningPredecessor] = parentResponseId
      ? await tx.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.responseId, parentResponseId), inArray(agentRuns.status, ['queued', 'running']))).limit(1)
      : []
    const continuedSourceId = options.continuation?.sourceResponseId ?? null
    const [continuedSource] = continuedSourceId
      ? await tx.select({ status: responses.status, scope: responses.idempotencyScope }).from(responses)
        .where(and(eq(responses.id, continuedSourceId), eq(responses.chatId, chat.id), eq(responses.userId, options.ownerUserId), isNull(responses.deletedAt))).limit(1)
      : []
    const [runningContinuedSource] = continuedSourceId
      ? await tx.select({ id: agentRuns.id }).from(agentRuns).where(and(eq(agentRuns.responseId, continuedSourceId), inArray(agentRuns.status, ['queued', 'running']))).limit(1)
      : []
    const scopeTarget = continuedSourceId ? continuedSource : predecessor
    const scopeRunning = continuedSourceId ? runningContinuedSource : runningPredecessor
    const workspaceScopeId = !scopeRunning && scopeTarget?.scope !== searchQuickAnswerScope && canContinueWorkspaceScope({
      branchReason: options.branchReason ?? 'message', parentResponseId,
      activeResponseId: previousActiveResponseId, predecessorStatus: scopeTarget?.status,
      continuedFromResponseId: continuedSourceId,
    }) ? current.workspaceScopeId : newId()
    const initialOutput = options.continuation?.output ?? []
    const [inserted] = await tx.insert(responses).values({
      id,
      chatId: chat.id,
      requestReceivedAt: options.requestReceivedAt ?? now,
      timeZone: options.apiKeyId ? null : options.input.timeZone ?? null,
      userId: options.ownerUserId,
      modelId: model.id,
      previousResponseId: parentResponseId,
      parentResponseId,
      workspaceScopeId,
      userMessageId: options.userMessageId ?? newId(),
      branchReason: options.branchReason ?? 'message',
      executionMode,
      agentMode: options.input.agentMode,
      input: storedInput,
      output: initialOutput,
      presetSelections: resolved.selections,
      parameters,
      metadata: options.metadata ?? {},
      publiclyStored: options.publiclyStored ?? true,
      idempotencyKey: options.idempotencyKey,
      idempotencyScope,
      idempotencyFingerprint: options.idempotencyFingerprint,
      origin,
      clientFeatures: origin === 'web' ? options.client?.features ?? [] : [],
      computer,
      phone,
      searchVector: responseSearchVectorSql(storedInput, initialOutput),
    }).onConflictDoNothing().returning()
    if (!inserted) {
      const [existing] = await tx.select().from(responses).where(or(
        eq(responses.id, id),
        ...(options.idempotencyKey ? [and(eq(responses.userId, options.ownerUserId), eq(responses.idempotencyScope, idempotencyScope), eq(responses.idempotencyKey, options.idempotencyKey))] : []),
      )).limit(1)
      if (!existing || existing.userId !== options.ownerUserId || existing.chatId !== chat.id) throw new AppError(409, 'response_id_conflict', 'Response id is already in use')
      if (options.idempotencyFingerprint && existing.idempotencyFingerprint && options.idempotencyFingerprint !== existing.idempotencyFingerprint) throw new AppError(409, 'idempotency_conflict', 'The idempotency key was already used with a different request')
      return { existing }
    }
    if (options.continuation) {
      await tx.insert(agentRuns).values({
        id: newId(),
        responseId: inserted.id,
        status: 'queued',
        context: options.continuation.agentRun.context,
        hasMessages: true,
        modelTurns: options.continuation.agentRun.modelTurns,
        toolCalls: options.continuation.agentRun.toolCalls,
      })
    }
    // Files items the user linked in a new or edited message become available to the agent here.
    const fileScopeIds = options.branchReason !== 'regenerate' && options.branchReason !== 'continue' && origin === 'web' && !current.temporary
      ? await scopeWithMessageReferences(tx, options.ownerUserId, current.fileScopeIds, options.input.input)
      : undefined
    const [updatedChat] = await tx.update(chats).set({
      fileScopeIds,
      activeResponseId: id, activeBranchLeafId: id, workspaceScopeId,
      updatedAt: acceptedAt, expiresAt: temporaryChatExpiryValue(temporaryChatExpiresAt(acceptedAt)),
    }).where(eq(chats.id, chat.id)).returning()
    return { inserted, updatedChat }
  })
  if (admission.existing) return admission.existing
  const created = admission.inserted
  const updatedChat = admission.updatedChat
  if (updatedChat) options.preloaded?.onUpdatedChat?.(updatedChat)
  const requestLogId = newId()
  try {
    await db.transaction(async (tx) => {
      // Shared advisory lock lets concurrent sends proceed in parallel while still
      // serializing against exclusive admin logging-policy updates.
      await tx.execute(sql`select pg_advisory_xact_lock_shared(1886747744)`)
      const [loggingRow] = await tx.select().from(applicationSettings).where(eq(applicationSettings.key, 'logging')).limit(1)
      const logging = parseLoggingSettings(loggingRow?.value)
      const collectedAt = new Date()
      const policy = detailedPayloadPolicy(logging, collectedAt)
      await tx.insert(requestLogs).values({
        id: requestLogId, responseId: id, userId: options.ownerUserId, actorUserId: options.actorUserId, apiKeyId: options.apiKeyId,
        origin, requestedModelId: options.input.modelId, currentModelId: model.id,
        ...policy, createdAt: collectedAt, updatedAt: collectedAt,
        requestPayload: null, // Detailed bodies are captured per provider attempt.
      })
    })
    await reserveBudget({
      responseId: id,
      userId: options.billingUserId ?? options.ownerUserId,
      apiKeyId: options.apiKeyId,
      requestInput: options.continuation?.agentRun.context.messages ?? storedInput,
      maxOutputTokens,
      minimumOutputReservationTokens: model.minimumOutputReservationTokens,
      pricing,
      modelIds: [model.id],
    })
    await generationQueue.add('generate', { responseId: id }, { jobId: id })
    if (updatedChat?.temporary && updatedChat.expiresAt) {
      await scheduleTemporaryChatExpiry({
        chatId: chat.id,
        userId: options.ownerUserId,
        expiresAt: updatedChat.expiresAt,
      })
    }
  } catch (error) {
    await releaseBudget(id)
    await discardRequestAnalytics(id)
    await db.transaction(async tx => {
      const [current] = await tx.select().from(chats).where(eq(chats.id, chat.id)).for('update')
      const [child] = await tx.select({ id: responses.id }).from(responses).where(eq(responses.parentResponseId, id)).limit(1)
      if (child) {
        await tx.update(responses).set({ status: 'failed', error: { message: 'Response admission failed' }, completedAt: new Date(), updatedAt: new Date() }).where(eq(responses.id, id))
      } else {
        await tx.delete(responses).where(eq(responses.id, id))
      }
      if (current?.activeResponseId === id) {
        await tx.update(chats).set({
          workspaceScopeId: previousWorkspaceScopeId, activeResponseId: previousActiveResponseId,
          activeBranchLeafId: previousActiveResponseId, updatedAt: new Date(),
          expiresAt: temporaryChatExpiryValue(chat.expiresAt),
        }).where(eq(chats.id, chat.id))
      }
    })
    throw error
  }
  // Fire-and-forget admin usage broadcast & request analytics after queueing so telemetry never blocks TTFT.
  void Promise.resolve(publishAdminUsage(requestLogId, true)).catch((error) => {
    console.warn(JSON.stringify({
      level: 'warn', service: 'pulpo-api', event: 'admin_usage.publish_failed',
      responseId: id, requestLogId, error: error instanceof Error ? error.message : String(error),
    }))
  })
  void recordRequestAdmission({
    responseId: id,
    ownerUserId: options.ownerUserId,
    billingUserId: options.billingUserId ?? options.ownerUserId,
    apiKeyId: options.apiKeyId ?? null,
    requestedModelId: options.input.modelId,
    answeredModelId: model.id,
    origin,
    client: options.client ?? null,
    presetSelections: resolved.selections,
    effectiveParameters: resolveModelParameters(model, parameters, { publicApi: Boolean(options.apiKeyId) }),
    maxOutputTokens: typeof maxOutputTokens === 'number' ? maxOutputTokens : null,
    agentMode: options.input.agentMode,
    branchReason: options.branchReason ?? 'message',
    attachmentMimeTypes,
    usedDictation: options.input.usedDictation ?? null,
    inputChars: options.input.input.length,
  })
  return created
}

export type SnapshotResponseRow = Pick<
  typeof responses.$inferSelect,
  'id' | 'requestReceivedAt' | 'firstReplyTextAt' | 'status' | 'lastSequence' | 'output' | 'usage' | 'error' | 'updatedAt'
>

export function toSnapshot(response: SnapshotResponseRow): ResponseSnapshot {
  return {
    responseId: response.id,
    requestReceivedAt: response.requestReceivedAt?.toISOString() ?? null,
    firstReplyTextAt: response.firstReplyTextAt?.toISOString() ?? null,
    status: response.status,
    sequence: response.lastSequence,
    output: sanitizeOutputForClient(response.output as unknown[]),
    usage: parseResponseUsage(response.usage),
    error: response.error,
    updatedAt: response.updatedAt.toISOString(),
  }
}
