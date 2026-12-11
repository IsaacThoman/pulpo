import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { refreshAgentAttempt } from '../agent/attempt-context.js'
import { createGenerationMemoryTools } from '../agent/memory-tools.js'
import { agentSummaryContext, llmMessages } from '../agent/compaction.js'
import { ANSWER_INSTRUCTIONS } from './answer-instructions.js'
import { searchQuickAnswerScope } from '../search/quick-answer-policy.js'
import { compactCodexConversation, compactResponsesConversation } from './compaction.js'
import { loadGenerationContext, responsePromptParts, type GenerationContext } from './generation-context.js'

const store = vi.hoisted(() => ({
  preferences: vi.fn(),
  chat: vi.fn(),
  episodic: vi.fn(),
  search: vi.fn(),
  readProfile: vi.fn(),
  settings: vi.fn(),
}))
vi.mock('../database/client.js', () => ({
  db: { select: (fields: object) => ({ from: () => ({ where: () => ({ limit: 'temporary' in fields ? store.chat : store.preferences }) }) }) },
}))
vi.mock('../settings/cache.js', () => ({ getApplicationSetting: store.settings }))
vi.mock('../episodic-memory/settings.js', () => ({ readEpisodicMemorySettings: store.episodic }))
vi.mock('../episodic-memory/retrieval.js', () => ({ searchEpisodicChats: store.search }))
vi.mock('../episodic-memory/metrics.js', () => ({ recordEpisodicMemoryMetric: vi.fn() }))
vi.mock('../memory-document/service.js', () => ({
  assertAgentMemoryAccess: vi.fn(), updateMemoryDocument: vi.fn(),
  readMemoryDocument: store.readProfile, memoryDocumentContext: (doc: { content: string }) => doc.content,
}))

const response = {
  id: 'response', userId: 'owner', origin: 'web', chatId: 'here', timeZone: 'America/New_York', idempotencyScope: '',
  input: [{ role: 'user', content: [{ type: 'input_text', text: 'Is this worth it?' }, { type: 'input_file', attachment_id: 'image' }] }],
  output: [],
}
const hit = {
  chatId: '10000000-0000-4000-8000-000000000001', responseId: '20000000-0000-4000-8000-000000000001',
  title: 'Route', updatedAt: '2026-08-27T00:00:00.000Z', excerpt: 'User: Eight scheduled visits.', score: 1,
}
const preferences = {
  memoryEnabled: true, customInstructions: 'My custom style.', instructionPresetSelections: { brief: true }, quizzesEnabled: false,
}

beforeEach(() => {
  vi.clearAllMocks()
  store.chat.mockResolvedValue([{ temporary: false }])
  store.episodic.mockResolvedValue({ enabled: true })
  store.preferences.mockResolvedValue([{ values: preferences }])
  store.settings.mockResolvedValue({ instructionPresets: [
    { id: 'brief', title: 'Brief', instructions: 'Selected preset.', color: '#112233', defaultEnabled: false },
  ] })
  store.readProfile.mockResolvedValue({ content: 'Private profile.' })
  store.search.mockResolvedValue([hit])
})

describe('agent provider attempts', () => {
  const checkpoint = [
    { role: 'user', content: 'Prior question', timestamp: 0 },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'find', name: 'search_chats', arguments: {} }] },
    { role: 'toolResult', toolCallId: 'find', toolName: 'search_chats', content: [{ type: 'text', text: 'Private search' }] },
    { role: 'user', content: 'Current question', timestamp: 1 },
    { role: 'assistant', content: [
      { type: 'thinking', thinking: 'Private commentary' },
      { type: 'toolCall', id: 'read', name: 'read_chat', arguments: {} },
    ] },
    { role: 'toolResult', toolCallId: 'read', toolName: 'read_chat', content: [{ type: 'text', text: 'Private result' }] },
  ] as AgentMessage[]

  async function attemptInput() {
    const { memory } = await loadGenerationContext(response, false)
    return {
      response, isolatedChat: false, recallItems: memory.recallItem ? [memory.recallItem] : [],
      previousRecallOutcome: memory.outcome, messages: checkpoint, displayStart: 3,
      prompt: ({ customInstructions, memory }: GenerationContext) => [customInstructions, memory.memoryContext, memory.recallContext].join('\n'),
      tools: ({ memory, episodicEnabled }: GenerationContext) => createGenerationMemoryTools({
        memoryEnabled: memory.enabled, episodicMemoryEnabled: episodicEnabled, userId: response.userId,
        responseId: response.id, currentChatId: response.chatId, maxOutputBytes: 4096,
      }),
    }
  }

  it.each(['memory', 'history', 'temporary', 'isolated', 'api'])('removes stale context from retry and overflow summary when access changes (%s)', async policy => {
    const input = await attemptInput()
    if (policy === 'history') store.episodic.mockResolvedValue({ enabled: false })
    if (policy === 'memory') store.preferences.mockResolvedValue([{ values: { ...preferences, memoryEnabled: false } }])
    if (policy === 'temporary') store.chat.mockResolvedValue([{ temporary: true }])
    const { context, displayStart } = await refreshAgentAttempt({
      ...input, isolatedChat: policy === 'isolated', apiKeyId: policy === 'api' ? 'key' : undefined,
    })
    expect(displayStart).toBe(1)
    expect(context.messages).toEqual([checkpoint[0], checkpoint[3]])
    expect(context.tools.map(tool => tool.name)).toEqual(policy === 'history' ? ['update_memory'] : [])
    const summary = agentSummaryContext(llmMessages(context.messages), context)
    for (const frame of [context, summary]) {
      expect(JSON.stringify(frame)).not.toMatch(/Private (search|result|commentary)|Eight scheduled|search_chats|read_chat/)
      expect(frame.systemPrompt?.includes('Private profile')).toBe(policy === 'history')
    }
    expect(store.search).toHaveBeenCalledOnce()
  })

  it.each([true, false])('refreshes profile and presets without repeating a lookup (match=%s)', async match => {
    if (!match) store.search.mockResolvedValue([])
    const input = await attemptInput()
    store.readProfile.mockResolvedValue({ content: 'Updated profile' })
    store.preferences.mockResolvedValue([{ values: { ...preferences, customInstructions: 'Updated style' } }])
    const { context, displayStart } = await refreshAgentAttempt(input)
    expect(displayStart).toBe(3)
    expect(context.systemPrompt).toContain('Updated profile')
    expect(context.systemPrompt).toContain('Updated style')
    expect(context.systemPrompt.includes(hit.excerpt)).toBe(match)
    expect(context.tools.map(tool => tool.name)).toEqual(['search_chats', 'read_chat', 'update_memory'])
    expect(store.search).toHaveBeenCalledOnce()
  })
})

describe('generation context', () => {
  it('preserves the cheap text lookup and shares profile, preset, recall and time on retry', async () => {
    const generation = await loadGenerationContext(response, false)
    expect(store.search).toHaveBeenCalledWith(expect.objectContaining({ query: 'Is this worth it?', purpose: 'automatic' }))
    const parts = responsePromptParts(response, 'Model policy', generation, 0)
    const prompt = parts.join('\n\n')
    for (const block of ['Model policy', ANSWER_INSTRUCTIONS, 'Selected preset.', 'My custom style.', 'Private profile.', hit.excerpt, response.timeZone]) {
      expect(prompt.split(block)).toHaveLength(2)
    }
    expect(prompt).not.toMatch(/interactive quiz|search_chats|read_chat/)
    const retry = await loadGenerationContext({ ...response, output: [generation.memory.recallItem] }, false)
    expect(retry.memory.outcome).toBe('reused')
    expect(responsePromptParts(response, 'Model policy', retry, 0)).toEqual(parts)
    expect(store.search).toHaveBeenCalledOnce()
  })

  it('preserves the fixed prompt in both provider formats across compaction and checkpoint reuse', async () => {
    const generation = await loadGenerationContext(response, false)
    const parts = responsePromptParts(response, 'Model policy', generation, 0)
    const fixedContext = parts.map(content => ({ role: 'developer', content }))
    const systemPrompt = parts.join('\n\n')
    const common = {
      responseId: response.id, force: true, onUpdate: vi.fn(),
      model: { id: 'model', compactionEnabled: true, compactionThresholdTokens: 8_000, compactionRetainedUserTokens: 100, contextWindow: 64_000, maxOutputTokens: 4_000 },
      conversation: [{ role: 'user' as const, content: 'Earlier question', timestamp: 0 }],
      summarize: vi.fn(async () => 'Summary'),
    }
    const codex = await compactCodexConversation({ ...common, systemPrompt })
    const responses = await compactResponsesConversation({ ...common, fixedContext })
    expect(codex.item?.status).toBe('completed')
    expect(responses.item?.status).toBe('completed')
    for (const item of [codex.item, responses.item]) {
      expect(JSON.stringify(item)).not.toMatch(/Private profile|Eight scheduled|Selected preset/)
      const retry = await loadGenerationContext({ ...response, output: [generation.memory.recallItem, item] }, false)
      expect(responsePromptParts(response, 'Model policy', retry, 0).join('\n\n')).toBe(systemPrompt)
    }
    await compactCodexConversation({ ...common, systemPrompt, existingItem: codex.item })
    await compactResponsesConversation({ ...common, fixedContext, existingItem: responses.item })
    expect(common.summarize).toHaveBeenCalledTimes(2)
    expect(store.search).toHaveBeenCalledOnce()
  })

  it.each([
    { origin: 'api', scope: '', apiKey: null },
    { origin: 'web', scope: '', apiKey: 'key' },
    { origin: 'web', scope: searchQuickAnswerScope, apiKey: null },
  ])('omits all account context for excluded origins %j', async ({ origin, scope, apiKey }) => {
    const isolated = { ...response, origin, idempotencyScope: scope }
    const generation = await loadGenerationContext(isolated, false, apiKey)
    expect(responsePromptParts(isolated, 'Model policy', generation, 0)).toEqual(['Model policy'])
    if (scope === searchQuickAnswerScope) expect(store.preferences).toHaveBeenCalledOnce()
    else expect(store.preferences).not.toHaveBeenCalled()
    expect(store.settings).not.toHaveBeenCalled()
    expect(store.search).not.toHaveBeenCalled()
    expect(store.readProfile).not.toHaveBeenCalled()
  })

  it.each([true, false])('removes persisted recall if access changes on retry (temporary=%s)', async (temporary) => {
    const generation = await loadGenerationContext(response, false)
    if (!temporary) store.preferences.mockResolvedValue([{ values: { ...preferences, memoryEnabled: false } }])
    const retry = await loadGenerationContext({ ...response, output: [generation.memory.recallItem] }, temporary)
    expect(retry.memory.outcome).toBe('disabled')
    const prompt = responsePromptParts(response, 'Model policy', retry, 0).join('\n\n')
    expect(prompt).toContain('My custom style.')
    expect(prompt).not.toMatch(/Private profile|Eight scheduled/)
    expect(store.readProfile).toHaveBeenCalledOnce()
    expect(store.search).toHaveBeenCalledOnce()
  })
})
