import { eq, sql } from 'drizzle-orm'
import { db } from '../database/client.js'
import { chats, userPreferences, type responses } from '../database/schema.js'
import { readEpisodicMemorySettings } from '../episodic-memory/settings.js'
import type { RecallOutcome } from '../episodic-memory/automatic-recall.js'
import { responseInputText } from '../messages/input.js'
import { searchQuickAnswerScope } from '../search/quick-answer-policy.js'
import { parsePersonalizationSettings } from '../settings/application-settings.js'
import { getApplicationSetting } from '../settings/cache.js'
import { composeCustomInstructions } from '../settings/instruction-presets.js'
import { appAnswerInstructions } from './answer-instructions.js'
import { loadGenerationMemory } from './memory-context.js'
import { quizzesEnabled } from './quiz-instructions.js'
import { generationTimeContext, TIME_CONTEXT_INSTRUCTIONS } from './time-context.js'

type GenerationResponse = Pick<typeof responses.$inferSelect,
  'id' | 'userId' | 'chatId' | 'origin' | 'idempotencyScope' | 'input' | 'output' | 'timeZone'>

/** One policy for agent, Responses and Codex, including a fresh policy check on each retry. */
export async function loadGenerationContext(
  response: GenerationResponse, chatTemporary?: boolean, apiKeyId?: string | null, previousRecallOutcome?: RecallOutcome,
) {
  const publicApi = Boolean(apiKeyId) || response.origin === 'api'
  const app = !publicApi && response.idempotencyScope !== searchQuickAnswerScope
  const [chat, preferences, personalization, episodic] = await Promise.all([
    chatTemporary !== undefined ? { temporary: chatTemporary }
      : db.select({ temporary: chats.temporary }).from(chats).where(eq(chats.id, response.chatId)).limit(1).then(rows => rows[0]),
    // Keep missing limits absent so isolated search gets the same default as normal chats.
    publicApi ? undefined : db.select({
      values: app ? userPreferences.values : sql`jsonb_strip_nulls(jsonb_build_object(
        'agentCostLimitEnabled', ${userPreferences.values}->'agentCostLimitEnabled',
        'agentCostLimitMicros', ${userPreferences.values}->'agentCostLimitMicros'))`,
    }).from(userPreferences).where(eq(userPreferences.userId, response.userId)).limit(1).then(rows => rows[0]?.values),
    app ? getApplicationSetting('personalization') : undefined,
    app && chatTemporary !== true ? readEpisodicMemorySettings() : undefined,
  ])
  const values = (preferences ?? {}) as Record<string, unknown>
  const customInstructions = app ? composeCustomInstructions(parsePersonalizationSettings(personalization), values) : ''
  const episodicEnabled = episodic?.enabled === true
  const memory = await loadGenerationMemory({
    chat, memoryEnabled: app && values.memoryEnabled, episodicEnabled, publicApi, previousRecallOutcome,
    responseId: response.id, userId: response.userId, currentChatId: response.chatId,
    query: episodicEnabled && values.memoryEnabled === true ? responseInputText(response.input) : '', output: response.output,
  })
  return { chat, app, publicApi, values, customInstructions, quizzes: app && quizzesEnabled(values), memory, episodicEnabled }
}

export type GenerationContext = Awaited<ReturnType<typeof loadGenerationContext>>

/** Both non-agent adapters send the same blocks on the initial call and during compaction. */
export function responsePromptParts(
  response: GenerationResponse, systemPrompt: string, context: GenerationContext, startedAt: number,
): string[] {
  const { app, customInstructions, memory, quizzes } = context
  if (!app) return [systemPrompt.trim()].filter(Boolean)
  const time = generationTimeContext(response, startedAt)
  return [
    [systemPrompt.trim(), appAnswerInstructions(response, quizzes)].filter(Boolean).join('\n\n'),
    customInstructions && `User-provided custom instructions:\n${customInstructions}`,
    memory.memoryContext,
    memory.recallContext,
    time && TIME_CONTEXT_INSTRUCTIONS,
    time,
  ].filter(Boolean)
}
