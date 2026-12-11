import { Agent } from '@earendil-works/pi-agent-core'
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from '@earendil-works/pi-ai'
import { webToolsSettingsSchema } from '@pulpo/contracts'
import { expect, it, vi } from 'vitest'
import type { KagiClient } from './kagi.js'
import { prepareResearchBatch, serialOperations } from './research-batch.js'
import { createWebTools } from './web-tools.js'

const settings = webToolsSettingsSchema.parse({
  searchEnabled: true, extractEnabled: true,
  kagi: { billSearches: true, billExtracts: true },
  firecrawl: { searchEnabled: true, billSearches: true, searchPriceMicros: 30_000 },
})
const search = { name: 'web_search' }
const fetch = { name: 'web_fetch' }

it('bounds parallelism and checks the costliest fallback of the whole batch before dispatch', () => {
  const tools = createWebTools({ settings, clients: { kagi: {} as KagiClient }, maxOutputBytes: 500 })
  for (const [calls, headroom, expected] of [
    [[search, fetch], 34_001, 'parallel'],
    [[search, fetch], 34_000, 'sequential'],
    [[search, fetch, fetch], 100_000, 'parallel'],
    [[search, search, fetch, fetch], 100_000, 'sequential'],
    [[search, { name: 'bash' }], 100_000, 'sequential'],
    [[fetch], 100_000, 'sequential'],
  ] as const) {
    prepareResearchBatch(tools, calls, settings, amount => amount >= headroom)
    expect(tools.map(tool => tool.executionMode)).toEqual([expected, expected])
  }
})

it('overlaps independent reads in the real agent loop while preserving model order and billing each once', async () => {
  const model: Model<'openai-responses'> = {
    api: 'openai-responses', provider: 'test', id: 'test', name: 'Test', baseUrl: 'https://example.invalid',
    reasoning: false, input: ['text'], contextWindow: 100_000, maxTokens: 1000,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  const calls = [
    { ...search, type: 'toolCall' as const, id: 'first', arguments: { query: 'a' } },
    { ...fetch, type: 'toolCall' as const, id: 'second', arguments: { url: 'https://www.example.com' } },
  ]
  const completions: string[] = []
  const reserved: number[] = []
  const operations = serialOperations()
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  const kagi = {
    search: async () => { await waiting; return { output: 'A' } },
    extract: async () => ({ output: 'B' }),
  } as unknown as KagiClient
  const tools = createWebTools({
    settings, clients: { kagi }, maxOutputBytes: 500,
    reserveBillableCost: amount => operations(async () => { reserved.push(amount) }),
  })
  let turn = 0
  const agent = new Agent({
    initialState: { model, tools }, toolExecution: 'parallel',
    streamFn: () => {
      const first = ++turn === 1
      const message: AssistantMessage = {
        role: 'assistant', api: model.api, provider: model.provider, model: model.id, timestamp: 0,
        content: first ? calls : [{ type: 'text', text: 'done' }], stopReason: first ? 'toolUse' : 'stop',
        usage: { input: 1, output: 1, totalTokens: 2, cacheRead: 0, cacheWrite: 0, cost: { ...model.cost, total: 0 } },
      }
      const stream = createAssistantMessageEventStream()
      stream.push({ type: 'done', reason: first ? 'toolUse' : 'stop', message })
      return stream
    },
  })
  agent.subscribe(event => {
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      prepareResearchBatch(tools, event.message.content.filter(part => part.type === 'toolCall'), settings, () => false)
    }
    if (event.type === 'tool_execution_end') return operations(async () => {
      completions.push(event.toolCallId)
      if (event.toolCallId === 'second') finish()
    })
  })
  await agent.prompt('Find the sources')
  expect(reserved).toEqual([12_000, 4_000])
  expect(completions).toEqual(['second', 'first'])
  expect(agent.state.messages.flatMap(item => item.role === 'toolResult' ? [item.toolCallId] : [])).toEqual(['first', 'second'])
})

it('honors a cancellation during reservation and does not poison the operation queue on failure', async () => {
  const controller = new AbortController()
  const run = serialOperations()
  const request = vi.fn()
  const [tool] = createWebTools({
    settings, clients: { kagi: { search: request } as unknown as KagiClient }, maxOutputBytes: 500,
    reserveBillableCost: () => run(async () => { controller.abort(new Error('cancelled')) }),
  })
  await expect(tool!.execute('op', { query: 'test' }, controller.signal)).rejects.toThrow('cancelled')
  expect(request).not.toHaveBeenCalled()
  await expect(run(async () => { throw new Error('limit') })).rejects.toThrow('limit')
  await expect(run(async () => {})).resolves.toBeUndefined()
})
