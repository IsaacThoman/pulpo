import { findPhoneConfirmationItems, phoneConfirmationAnswerSchema } from '@pulpo/contracts'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { requireUser } from '../auth/service.js'
import { accessibleChatCondition } from '../chats/temporary.js'
import { db } from '../database/client.js'
import { chats, responses } from '../database/schema.js'
import { AppError, forbidden, notFound } from '../lib/errors.js'
import { toSnapshot } from '../responses/service.js'
import { recordPhoneConfirmationDecision } from './confirmation.js'

export async function registerPhoneRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/responses/:id/phone-confirmations', async (request) => {
    const user = requireUser(request)
    if (request.adminChatAccess) throw forbidden('Phone confirmations cannot be answered during admin chat access')
    const { id } = request.params as { id: string }
    const answer = phoneConfirmationAnswerSchema.parse(request.body)
    const [row] = await db.select({ response: responses }).from(responses)
      .innerJoin(chats, eq(chats.id, responses.chatId))
      .where(and(
        eq(responses.id, id),
        eq(responses.userId, user.id),
        isNull(responses.deletedAt),
        isNull(chats.deletedAt),
        accessibleChatCondition(),
      )).limit(1)
    const response = row?.response
    if (!response) throw notFound('Response')
    const item = findPhoneConfirmationItems(response.output as unknown[]).find((candidate) => candidate.id === answer.itemId)
    if (!response.phone || response.status !== 'in_progress' || item?.status !== 'awaiting_decision' || Date.parse(item.expires_at) <= Date.now()) {
      throw new AppError(409, 'phone_confirmation_not_pending', 'This reply is no longer waiting for your answer')
    }
    await recordPhoneConfirmationDecision(id, item.id, answer.decision)
    return toSnapshot(response)
  })
}
