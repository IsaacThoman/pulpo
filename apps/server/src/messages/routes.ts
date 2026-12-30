import { revokeDeletedSnapshots } from '../shares/cleanup.js'
import { historyPageQuery, loadActiveScopedChatTurns, loadHistoryPage, normalizeSiblingInput } from '../chats/history-page.js'
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { computerSelectionSchema, editMessageSchema, idSchema, phoneSelectionSchema, timeZoneSchema } from '@pulpo/contracts'
import { billingUserForRequest, requireUser } from '../auth/service.js'
import { db } from '../database/client.js'
import { agentRuns, chats, requestLogs, responses, users } from '../database/schema.js'
import { prepareContinuedAgentRun } from '../agent/history.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { cascadeDeletionIds, hasOtherResponseVersion, leafAfterDeletion, newestDescendantId } from './branching.js'
import { publishStateChange, requestCancellation } from '../responses/events.js'
import { createResponse, toSnapshot } from '../responses/service.js'
import { responseCompactionStrategy, responseSearchVectorSql } from '../responses/search-vector.js'
import { replaceResponseUserInput, responseAttachmentIds, responseInputText, responseUserAttachmentIds } from './input.js'
import { toPublicBranchActivation } from '../chats/public.js'
import { accessibleChatCondition, temporaryChatIsExpired } from '../chats/temporary.js'
import { assistantEditInheritedValues } from './assistant-edit.js'
import { resolveBranchGenerationSettings } from './generation-selection.js'
import { scheduleChatIndex } from '../episodic-memory/queue.js'
import { clientAttributionForRequest } from '../analytics/capture.js'

async function ownedResponse(userId: string, id: string) {
  const responseId = id.endsWith(':input') ? id.slice(0, -6) : id
  const now = new Date()
  const [row] = await db.select({ response: responses }).from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .where(and(
      eq(responses.id, responseId),
      eq(responses.userId, userId),
      isNull(responses.deletedAt),
      isNull(chats.deletedAt),
      accessibleChatCondition(now),
    )).limit(1)
  if (row) return row.response
  const [owned] = await db.select({ temporary: chats.temporary, expiresAt: chats.expiresAt })
    .from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .where(and(eq(responses.id, responseId), eq(responses.userId, userId), isNull(chats.deletedAt)))
    .limit(1)
  if (owned && temporaryChatIsExpired(owned, now)) {
    throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
  }
  throw notFound('Message')
}

async function ownedResponseMeta(userId: string, id: string) {
  const responseId = id.endsWith(':input') ? id.slice(0, -6) : id
  const now = new Date()
  const [row] = await db.select({
    id: responses.id,
    chatId: responses.chatId,
    parentResponseId: responses.parentResponseId,
    userMessageId: responses.userMessageId,
    input: sql<unknown>`case when ${responses.userMessageId} is null then ${responses.input} else null end`,
  }).from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .where(and(
      eq(responses.id, responseId),
      eq(responses.userId, userId),
      isNull(responses.deletedAt),
      isNull(chats.deletedAt),
      accessibleChatCondition(now),
    )).limit(1)
  if (row) {
    return {
      ...row,
      input: normalizeSiblingInput(row.userMessageId, row.input),
    }
  }
  const [owned] = await db.select({ temporary: chats.temporary, expiresAt: chats.expiresAt })
    .from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .where(and(eq(responses.id, responseId), eq(responses.userId, userId), isNull(chats.deletedAt)))
    .limit(1)
  if (owned && temporaryChatIsExpired(owned, now)) {
    throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
  }
  throw notFound('Message')
}

async function bumpRevision(userId: string, chatId: string): Promise<void> {
  const [permanent] = await db.select({ id: chats.id }).from(chats).where(and(
    eq(chats.id, chatId),
    eq(chats.userId, userId),
    eq(chats.temporary, false),
    isNull(chats.deletedAt),
  )).limit(1)
  if (!permanent) return
  const [updated] = await db.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
    .where(eq(users.id, userId)).returning({ revision: users.stateRevision })
  if (updated) await publishStateChange({ userId, chatId, revision: updated.revision })
}

async function requestedModelId(responseId: string, fallbackModelId: string): Promise<string> {
  const [log] = await db.select({ modelId: requestLogs.requestedModelId })
    .from(requestLogs).where(eq(requestLogs.responseId, responseId)).limit(1)
  return log?.modelId ?? fallbackModelId
}

function editedOutput(content: string): unknown[] {
  return [{
    id: `msg_${newId()}`,
    type: 'message',
    role: 'assistant',
    status: 'completed',
    content: [{ type: 'output_text', text: content, annotations: [] }],
  }]
}

const generationSelectionSchema = z.object({
  timeZone: timeZoneSchema.optional(),
  clientId: idSchema.optional(),
  modelId: z.string().trim().min(1).optional(),
  presetSelections: z.record(z.string(), z.string()).optional(),
  agentMode: z.boolean().optional(),
  /** Each device session belongs to the message that supplied it. */
  computer: computerSelectionSchema.optional(),
  phone: phoneSelectionSchema.optional(),
})

const continueSelectionSchema = z.object({
  timeZone: timeZoneSchema.optional(),
  clientId: idSchema.optional(),
  computer: computerSelectionSchema.optional(),
  phone: phoneSelectionSchema.optional(),
})

export async function registerMessageRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/messages/:id/continue', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const original = await ownedResponse(user.id, id)
    const selection = continueSelectionSchema.parse(request.body ?? {})
    if (original.status !== 'failed' && original.status !== 'cancelled') {
      throw new AppError(409, 'response_not_continuable', 'Only failed or stopped agent responses can be continued')
    }
    if (!original.agentMode && !original.phone) {
      throw new AppError(409, 'response_not_continuable', 'Only agent responses can be continued')
    }
    if (original.computer?.access === 'full' && !selection.computer) {
      throw new AppError(409, 'computer_session_required', 'Reconnect your computer to continue this response')
    }
    if (!original.agentMode && original.phone && !selection.phone) {
      throw new AppError(409, 'phone_session_required', 'Continue this response from your phone to keep using phone tools')
    }
    const [originalRun] = await db.select().from(agentRuns).where(eq(agentRuns.responseId, original.id)).limit(1)
    const prepared = originalRun
      ? prepareContinuedAgentRun({
        sourceResponseId: original.id,
        context: originalRun.context,
        output: original.output as unknown[],
      })
      : null
    if (!prepared) {
      throw new AppError(409, 'response_not_continuable', 'This response has no saved agent progress to continue')
    }
    const modelId = await requestedModelId(original.id, original.modelId)
    const attachmentIds = responseAttachmentIds(original.input)
    const created = await createResponse({
      requestReceivedAt: request.requestReceivedAt,
      ownerUserId: user.id,
      billingUserId: billingUserForRequest(request).id,
      actorUserId: request.adminChatAccess?.actorUser.id,
      chatId: original.chatId,
      rawInput: original.input,
      parentResponseId: original.parentResponseId,
      userMessageId: original.userMessageId ?? undefined,
      branchReason: 'continue',
      continuation: {
        sourceResponseId: original.id,
        output: prepared.output,
        agentRun: {
          context: prepared.context,
          modelTurns: prepared.modelTurns,
          toolCalls: prepared.toolCalls,
        },
      },
      idempotencyKey: request.headers['idempotency-key'] as string | undefined,
      client: clientAttributionForRequest(request),
      input: {
        clientId: selection.clientId,
        timeZone: selection.timeZone,
        input: responseInputText(original.input),
        modelId,
        executionMode: original.executionMode,
        presetSelections: (original.presetSelections as Record<string, string>) ?? {},
        attachmentIds,
        agentMode: original.agentMode,
        computer: selection.computer,
        phone: selection.phone,
      },
    })
    await bumpRevision(user.id, original.chatId)
    await scheduleChatIndex(original.chatId, user.id, 'message-continue')
    reply.code(202)
    return { response: toSnapshot(created) }
  })
  app.post('/api/messages/:id/regenerate', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const original = await ownedResponse(user.id, id)
    const selection = generationSelectionSchema.parse(request.body ?? {})
    const modelId = selection.modelId ?? await requestedModelId(original.id, original.modelId)
    const attachmentIds = responseAttachmentIds(original.input)
    const generation = resolveBranchGenerationSettings(original, selection)
    const created = await createResponse({
      requestReceivedAt: request.requestReceivedAt,
      ownerUserId: user.id,
      billingUserId: billingUserForRequest(request).id,
      actorUserId: request.adminChatAccess?.actorUser.id,
      chatId: original.chatId,
      rawInput: original.input,
      parentResponseId: original.parentResponseId,
      userMessageId: original.userMessageId ?? undefined,
      branchReason: 'regenerate',
      idempotencyKey: request.headers['idempotency-key'] as string | undefined,
      client: clientAttributionForRequest(request),
      input: {
        clientId: selection.clientId,
        timeZone: selection.timeZone,
        input: responseInputText(original.input), modelId,
        executionMode: generation.executionMode,
        presetSelections: generation.presetSelections,
        attachmentIds,
        agentMode: generation.agentMode,
        computer: selection.computer,
        phone: selection.phone,
      },
    })
    await bumpRevision(user.id, original.chatId)
    await scheduleChatIndex(original.chatId, user.id, 'message-regenerate')
    reply.code(202)
    return { response: toSnapshot(created) }
  })

  app.patch('/api/messages/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const original = await ownedResponse(user.id, id)
    const {
      timeZone,
      clientId,
      content,
      modelId: selectedModelId,
      presetSelections,
      attachmentIds: selectedAttachmentIds,
      agentMode: selectedAgentMode,
      computer,
      phone,
    } = editMessageSchema.parse(request.body)
    const idempotencyKey = request.headers['idempotency-key'] as string | undefined
    if (id.endsWith(':input')) {
      const modelId = selectedModelId ?? await requestedModelId(original.id, original.modelId)
      const attachmentIds = selectedAttachmentIds ?? responseUserAttachmentIds(original.input)
      const generation = resolveBranchGenerationSettings(original, {
        modelId: selectedModelId,
        presetSelections,
        agentMode: selectedAgentMode,
      })
      if (!content && attachmentIds.length === 0) {
        throw new AppError(400, 'empty_message', 'Message must include text or attachments')
      }
      const created = await createResponse({
        requestReceivedAt: request.requestReceivedAt,
        ownerUserId: user.id,
        billingUserId: billingUserForRequest(request).id,
        actorUserId: request.adminChatAccess?.actorUser.id,
        chatId: original.chatId,
        rawInput: replaceResponseUserInput(original.input, content, attachmentIds),
        parentResponseId: original.parentResponseId,
        branchReason: 'user_edit',
        idempotencyKey,
        client: clientAttributionForRequest(request),
        input: {
          clientId,
          timeZone,
          input: content, modelId,
          executionMode: generation.executionMode,
          presetSelections: generation.presetSelections,
          attachmentIds,
          agentMode: generation.agentMode,
          computer,
          phone,
        },
      })
      await bumpRevision(user.id, original.chatId)
      await scheduleChatIndex(original.chatId, user.id, 'user-message-edit')
      reply.code(202)
      return { response: toSnapshot(created) }
    }
    if (!content) {
      throw new AppError(400, 'empty_message', 'Message must include text')
    }
    if (selectedAttachmentIds !== undefined || selectedAgentMode !== undefined) {
      throw new AppError(400, 'assistant_edit_attachments_unsupported', 'Assistant response attachments cannot be edited')
    }
    if (idempotencyKey) {
      const [existing] = await db.select().from(responses).where(and(
        eq(responses.userId, user.id),
        eq(responses.idempotencyKey, idempotencyKey),
      )).limit(1)
      if (existing) {
        reply.code(201)
        return { response: toSnapshot(existing) }
      }
    }
    const createdAt = new Date()
    let createdId = clientId ?? newId()
    const output = editedOutput(content)
    const workspaceScopeId = newId()
    await db.transaction(async (tx) => {
      await tx.select({ id: chats.id }).from(chats).where(eq(chats.id, original.chatId)).for('update')
      const [inserted] = await tx.insert(responses).values({
        id: createdId,
        chatId: original.chatId,
        userId: user.id,
        ...assistantEditInheritedValues(original),
        workspaceScopeId,
        branchReason: 'assistant_edit',
        status: 'completed',
        idempotencyKey,
        output,
        searchVector: responseSearchVectorSql(original.input, output),
        compactionStrategy: responseCompactionStrategy(output, original.agentMode),
        completedAt: createdAt,
        createdAt,
        updatedAt: createdAt,
      }).onConflictDoNothing().returning({ id: responses.id })
      if (!inserted) {
        const [existing] = await tx.select().from(responses).where(or(
          eq(responses.id, createdId),
          ...(idempotencyKey ? [and(eq(responses.userId, user.id), eq(responses.idempotencyScope, 'default'), eq(responses.idempotencyKey, idempotencyKey))] : []),
        )).limit(1)
        if (!existing || existing.userId !== user.id || existing.chatId !== original.chatId) throw new AppError(409, 'response_id_conflict', 'Response id is already in use')
        createdId = existing.id
        return
      }
      const [updatedChat] = await tx.update(chats).set({
        workspaceScopeId,
        activeResponseId: createdId,
        activeBranchLeafId: createdId,
        updatedAt: createdAt,
      }).where(and(
        eq(chats.id, original.chatId),
        eq(chats.userId, user.id),
        isNull(chats.deletedAt),
        accessibleChatCondition(createdAt),
      )).returning({ id: chats.id })
      if (!updatedChat) {
        throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
      }
    })
    await bumpRevision(user.id, original.chatId)
    await scheduleChatIndex(original.chatId, user.id, 'assistant-message-edit')
    const [created] = await db.select().from(responses).where(eq(responses.id, createdId)).limit(1)
    if (!created) throw new AppError(500, 'assistant_edit_failed', 'The edited response could not be saved')
    reply.code(201)
    return { response: toSnapshot(created) }
  })

  app.post('/api/messages/:id/activate', async (request) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const selected = await ownedResponseMeta(user.id, id)
    const query = request.query as { historyLimit?: string }
    const pageLimit = query.historyLimit === undefined ? undefined : historyPageQuery.parse(query).historyLimit
    const leafId = await db.transaction(async tx => {
      await tx.select({ id: chats.id }).from(chats).where(eq(chats.id, selected.chatId)).for('update')
      // Project only lightweight topology inside FOR UPDATE; avoid loading multi-MB TOASTed outputs under lock.
      const graph = await tx.select({
        id: responses.id,
        parentResponseId: responses.parentResponseId,
      }).from(responses).where(and(
        eq(responses.chatId, selected.chatId),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
      )).orderBy(asc(responses.createdAt), asc(responses.id))
      if (!graph.some(turn => turn.id === selected.id)) throw notFound('Response')
      const resolvedLeafId = newestDescendantId(graph, selected.id)
      const now = new Date()
      const [updatedChat] = await tx.update(chats).set({
        activeResponseId: resolvedLeafId, activeBranchLeafId: resolvedLeafId, updatedAt: now,
        workspaceScopeId: sql`case when coalesce(${chats.activeBranchLeafId}, ${chats.activeResponseId}) is distinct from ${resolvedLeafId}::uuid then gen_random_uuid() else ${chats.workspaceScopeId} end`,
      })
        .where(and(
          eq(chats.id, selected.chatId),
          eq(chats.userId, user.id),
          isNull(chats.deletedAt),
          accessibleChatCondition(now),
        )).returning({ id: chats.id })
      if (!updatedChat) {
        throw new AppError(410, 'temporary_chat_expired', 'This temporary chat has expired and cannot be recovered')
      }
      return resolvedLeafId
    })
    if (pageLimit) {
      await bumpRevision(user.id, selected.chatId)
      await scheduleChatIndex(selected.chatId, user.id, 'branch-activation')
      return { activeBranchLeafId: leafId, ...await loadHistoryPage(selected.chatId, user.id, leafId, pageLimit) }
    }
    const { allTurns, usageCostsByResponseId } = await loadActiveScopedChatTurns(selected.chatId, leafId)
    await bumpRevision(user.id, selected.chatId)
    await scheduleChatIndex(selected.chatId, user.id, 'branch-activation')
    return toPublicBranchActivation(allTurns, leafId, usageCostsByResponseId)
  })

  app.delete('/api/messages/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = request.params as { id: string }
    const original = await ownedResponseMeta(user.id, id)
    const cancelling = await db.transaction(async (tx) => {
      const [chat] = await tx.select({
        activeBranchLeafId: chats.activeBranchLeafId,
        activeResponseId: chats.activeResponseId,
      }).from(chats).where(and(eq(chats.id, original.chatId), eq(chats.userId, user.id))).for('update')
      const rawTurns = await tx.select({
        id: responses.id,
        parentResponseId: responses.parentResponseId,
        userMessageId: responses.userMessageId,
        status: responses.status,
        input: sql<unknown>`case when ${responses.userMessageId} is null then ${responses.input} else null end`,
      }).from(responses).where(and(
        eq(responses.chatId, original.chatId),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
      )).orderBy(asc(responses.createdAt), asc(responses.id))
      const turns = rawTurns.map((turn) => ({
        ...turn,
        input: normalizeSiblingInput(turn.userMessageId, turn.input),
      }))
      const deletingUserMessage = id.endsWith(':input')
      if (!deletingUserMessage && !hasOtherResponseVersion(turns, original)) {
        throw new AppError(409, 'last_response_version', 'The only version of a response cannot be deleted')
      }
      const deleting = cascadeDeletionIds(turns, original, deletingUserMessage)
      const now = new Date()
      const cancelling = turns.filter((turn) => deleting.has(turn.id) && ['queued', 'in_progress'].includes(turn.status)).map((turn) => turn.id)
      if (deleting.size) {
        await revokeDeletedSnapshots(tx, original.chatId, deleting, now)
        await tx.update(responses).set({ deletedAt: now, updatedAt: now }).where(inArray(responses.id, [...deleting]))
      }
      const currentLeaf = chat?.activeBranchLeafId ?? chat?.activeResponseId ?? null
      const leafId = leafAfterDeletion(turns, original, deleting, currentLeaf)
      await tx.update(chats).set({ activeResponseId: leafId, activeBranchLeafId: leafId, updatedAt: now,
        ...(leafId !== currentLeaf ? { workspaceScopeId: newId() } : {}),
      }).where(and(
        eq(chats.id, original.chatId),
        eq(chats.userId, user.id),
        isNull(chats.deletedAt),
        accessibleChatCondition(now),
      ))
      return cancelling
    })
    await Promise.all(cancelling.map((responseId) => requestCancellation(responseId)))
    await bumpRevision(user.id, original.chatId)
    await scheduleChatIndex(original.chatId, user.id, 'message-deletion')
    reply.code(204).send()
  })
}
