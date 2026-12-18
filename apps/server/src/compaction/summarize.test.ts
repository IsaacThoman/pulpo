import { describe, expect, it, vi } from 'vitest'
import type { AssistantMessage, Message, ToolCall, ToolResultMessage, UserMessage } from '@earendil-works/pi-ai'
import { performance } from 'node:perf_hooks'
import { isContextFallbackExcluded } from '../agent/fallback-policy.js'
import { classifyGenerationError } from '../responses/fallback-policy.js'
import { dropOldestPiUnit, trimPiHistoryToTokenLimit } from './pi-history.js'
import { dropOldestResponsesUnit, trimResponsesHistoryToTokenLimit } from './responses-history.js'
import {
  CompactionError,
  CompactionOverflowError,
  summarizeWithOverflowRetry,
  trimHistoryToTokenLimit,
  TRIM_YIELD_INTERVAL,
} from './summarize.js'
import { estimateResponsesItemsTokens, piFullEstimate } from './tokens.js'
import { approxTokenCount } from './truncate.js'

const dropFirst = (history: number[]) => history.length > 1 ? history.slice(1) : undefined
const total = (history: number[]) => history.reduce((sum, value) => sum + value, 0)

describe('trimHistoryToTokenLimit', () => {
  it('returns the history untouched when it already fits', async () => {
    const history = [1, 2, 3]
    await expect(trimHistoryToTokenLimit({ history, tokens: total, limit: 6, dropOldest: dropFirst }))
      .resolves.toEqual({ history, dropped: 0, fits: true })
  })

  it('drops the oldest units until the history fits', async () => {
    await expect(trimHistoryToTokenLimit({ history: [5, 4, 3, 2], tokens: total, limit: 5, dropOldest: dropFirst }))
      .resolves.toEqual({ history: [3, 2], dropped: 2, fits: true })
  })

  it('returns the most-trimmed history instead of throwing when nothing more can be dropped', async () => {
    await expect(trimHistoryToTokenLimit({ history: [5, 4, 9], tokens: total, limit: 5, dropOldest: dropFirst }))
      .resolves.toEqual({ history: [9], dropped: 2, fits: false })
    // A drop that removes nothing stops instead of looping.
    await expect(trimHistoryToTokenLimit({ history: [5, 9], tokens: total, limit: 5, dropOldest: (history) => history }))
      .resolves.toEqual({ history: [5, 9], dropped: 0, fits: false })
  })

  it('yields to the event loop while dropping many units', async () => {
    let callsWhenYielded: number | undefined
    let calls = 0
    setImmediate(() => { callsWhenYielded = calls })
    const result = await trimHistoryToTokenLimit({
      history: Array.from({ length: 100 }, () => 1),
      tokens: (history) => { calls += 1; return total(history) },
      limit: 1,
      dropOldest: dropFirst,
    })
    expect(result).toMatchObject({ dropped: 99, fits: true })
    // The first yield comes after TRIM_YIELD_INTERVAL drops, well before the trim ends.
    expect(callsWhenYielded).toBe(TRIM_YIELD_INTERVAL)
  })

  it('estimates each message once while trimming a long agent history', async () => {
    // Text reads happen only in the estimator, so they count estimate work per message.
    let textReads = 0
    const text = (value: string) => {
      const part = { type: 'text' as const, text: '' }
      Object.defineProperty(part, 'text', { enumerable: true, get: () => { textReads += 1; return value } })
      return part
    }
    const history: Message[] = [{ role: 'user', content: [text('task')], timestamp: 0 }]
    for (let turn = 0; turn < 3_000; turn += 1) {
      history.push({
        role: 'assistant',
        content: [text('x'.repeat(400)), { type: 'toolCall', id: `c${turn}`, name: 'read', arguments: {} }],
        api: 'openai-responses', provider: 'openai', model: 'm', stopReason: 'toolUse', timestamp: 0,
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      })
      history.push({ role: 'toolResult', toolCallId: `c${turn}`, toolName: 'read', content: [text('y'.repeat(400))], isError: false, timestamp: 0 })
    }
    expect(history).toHaveLength(6_001)
    const result = await trimHistoryToTokenLimit({
      history,
      tokens: (messages) => piFullEstimate({ systemPrompt: 'system', messages }),
      limit: 400_000,
      dropOldest: dropOldestPiUnit,
    })
    expect(result.fits).toBe(true)
    expect(result.dropped).toBeGreaterThan(1_000)
    expect(result.history[0]).toBe(history[0])
    // Re-estimating the remaining history after each drop would read millions of parts.
    expect(textReads).toBe(history.length)
  })
})

describe('summarizeWithOverflowRetry', () => {
  it('returns the trimmed summary from the first successful attempt', async () => {
    const invoke = vi.fn(async () => '  summary \n')
    await expect(summarizeWithOverflowRetry({ history: [1, 2], dropOldest: dropFirst, invoke })).resolves.toEqual({ summary: 'summary', dropped: 0 })
    expect(invoke).toHaveBeenCalledWith([1, 2])
  })

  it('drops exactly one unit per context overflow and retries', async () => {
    const attempts: number[][] = []
    const invoke = async (history: number[]) => {
      attempts.push(history)
      if (history.length > 2) throw new CompactionOverflowError()
      return 'done'
    }
    await expect(summarizeWithOverflowRetry({ history: [1, 2, 3, 4], dropOldest: dropFirst, invoke })).resolves.toEqual({ summary: 'done', dropped: 2 })
    expect(attempts).toEqual([[1, 2, 3, 4], [2, 3, 4], [3, 4]])
  })

  it('fails once nothing more can be dropped', async () => {
    const invoke = async () => { throw new CompactionOverflowError() }
    const result = summarizeWithOverflowRetry({ history: [1, 2], dropOldest: dropFirst, invoke })
    await expect(result).rejects.toThrow(CompactionError)
    await expect(result).rejects.toThrow(/compaction/i)
  })

  it('drops a lone first user message the provider rejects and summarizes without it', async () => {
    const first: Message = { role: 'user', content: 'x'.repeat(1_000), timestamp: 0 }
    const invoke = vi.fn(async (history: Message[]) => {
      if (history.length) throw new CompactionOverflowError()
      return 'summary'
    })
    await expect(summarizeWithOverflowRetry({ history: [first], dropOldest: dropOldestPiUnit, invoke })).resolves.toEqual({ summary: 'summary', dropped: 1 })
    expect(invoke.mock.calls.map(([history]) => history)).toEqual([[first], []])
  })

  it('bounds the number of drops', async () => {
    const invoke = vi.fn(async () => { throw new CompactionOverflowError() })
    await expect(summarizeWithOverflowRetry({ history: Array.from({ length: 100 }, (_, index) => index), dropOldest: dropFirst, invoke, maxDrops: 3 }))
      .rejects.toThrow(CompactionError)
    expect(invoke).toHaveBeenCalledTimes(4)
  })

  it('propagates other errors without retrying', async () => {
    const invoke = vi.fn(async () => { throw new Error('upstream exploded') })
    await expect(summarizeWithOverflowRetry({ history: [1, 2], dropOldest: dropFirst, invoke })).rejects.toThrow('upstream exploded')
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('rejects an empty summary', async () => {
    await expect(summarizeWithOverflowRetry({ history: [1], dropOldest: dropFirst, invoke: async () => ' \n ' }))
      .rejects.toThrow('Compaction produced an empty summary')
  })

  it('produces errors that both fallback policies treat as compaction failures', async () => {
    const empty = await summarizeWithOverflowRetry({ history: [1], dropOldest: dropFirst, invoke: async () => '' }).catch((error: Error) => error)
    const overflow = await summarizeWithOverflowRetry({
      history: [1],
      dropOldest: dropFirst,
      invoke: async () => { throw new CompactionOverflowError() },
    }).catch((error: Error) => error)
    for (const error of [empty, overflow]) {
      expect(error).toBeInstanceOf(CompactionError)
      expect(isContextFallbackExcluded((error as Error).message)).toBe(true)
      expect(classifyGenerationError(error)).toBe('worker')
    }
  })
})

describe('O(N) indexed compaction trimmers differential equivalence & performance', () => {
  const mkUser = (text: string): UserMessage => ({ role: 'user', content: [{ type: 'text', text }], timestamp: 1 })
  const mkAssistant = (text: string | null, calls: string[] = []): AssistantMessage => ({
    role: 'assistant',
    content: [
      ...(text !== null ? [{ type: 'text' as const, text }] : []),
      ...calls.map((id): ToolCall => ({ type: 'toolCall', id, name: 'tool', arguments: { id } })),
    ],
    api: 'openai-responses',
    provider: 'openai',
    model: 'gpt-test',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: calls.length ? 'toolUse' : 'stop',
    timestamp: 1,
  })
  const mkResult = (id: string, body = `res:${id}`): ToolResultMessage => ({
    role: 'toolResult', toolCallId: id, toolName: 'tool', content: [{ type: 'text', text: body }], isError: false, timestamp: 1,
  })

  it('matches legacy trimHistoryToTokenLimit(dropOldestPiUnit) across complex tool & orphan cases', async () => {
    const cases: Message[][] = [
      [],
      [mkUser('x'.repeat(400))],
      [mkUser('task'), mkAssistant('a1', ['c1', 'c2']), mkResult('c1'), mkResult('c2'), mkUser('u2'), mkAssistant('a2', ['c3']), mkResult('c3')],
      // Pre-existing orphan + toolResult before its assistant call + empty assistant drop
      [mkUser('task'), mkResult('orphan-0'), mkResult('c1'), mkAssistant(null, ['c1']), mkResult('c2'), mkAssistant('keep-text', ['c2', 'c3']), mkResult('c3')],
      // Non-user start with duplicate call_ids across two assistant messages
      [mkAssistant('a1', ['dup']), mkResult('dup', 'first'), mkAssistant('a2', ['dup']), mkResult('dup', 'second'), mkUser('end')],
      // Oversized pinned first user message dropped last
      [mkUser('head '.repeat(200)), mkAssistant('mid '.repeat(50)), mkUser('tail')],
    ]
    const fixedTokens = approxTokenCount('system prompt')
    for (const history of cases) {
      const fullTokens = fixedTokens + piFullEstimate({ messages: history })
      const limits = [0, 1, Math.floor(fullTokens * 0.25), Math.floor(fullTokens * 0.5), Math.floor(fullTokens * 0.75), fullTokens, fullTokens + 100]
      for (const limit of limits) {
        const expected = await trimHistoryToTokenLimit({
          history,
          tokens: (messages) => fixedTokens + piFullEstimate({ messages }),
          limit,
          dropOldest: dropOldestPiUnit,
        })
        const actual = trimPiHistoryToTokenLimit({ history, fixedTokens, limit })
        expect(actual).toEqual(expected)
      }
    }
  })

  it('matches legacy trimHistoryToTokenLimit(dropOldestResponsesUnit) across reasoning, calls, and orphans', async () => {
    const rUser = (text: string) => ({ role: 'user', content: [{ type: 'input_text', text }] })
    const rAssistant = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
    const rReason = (text: string) => ({ type: 'reasoning', summary: [{ type: 'summary_text', text }] })
    const rCall = (id: string, custom = false) => ({ type: custom ? 'custom_tool_call' : 'function_call', call_id: id, name: 'tool', arguments: '{}' })
    const rOut = (id: string, text = 'ok', custom = false) => ({ type: custom ? 'custom_tool_call_output' : 'function_call_output', call_id: id, output: text })

    const cases: unknown[][] = [
      [],
      [rUser('only '.repeat(100))],
      [rUser('task'), rReason('think 1'), rReason('think 2'), rCall('c1'), rOut('c1', 'out '.repeat(50)), rAssistant('done')],
      // Output before call + custom tool call + pre-existing orphan + trailing reasoning run
      [rUser('task'), rOut('orphan'), rOut('c1', 'early'), rCall('c1'), rCall('c2', true), rOut('c2', 'custom', true), rReason('trailing1'), rReason('trailing2')],
      // Non-user start + duplicate call_id
      [rReason('r0'), rCall('dup'), rOut('dup', 'o1'), rCall('dup'), rOut('dup', 'o2'), rUser('final')],
    ]
    const fixedTokens = 50
    for (const history of cases) {
      const fullTokens = fixedTokens + estimateResponsesItemsTokens(history)
      const limits = [0, 1, Math.floor(fullTokens * 0.25), Math.floor(fullTokens * 0.5), Math.floor(fullTokens * 0.8), fullTokens, fullTokens + 50]
      for (const limit of limits) {
        const expected = await trimHistoryToTokenLimit({
          history,
          tokens: (items) => fixedTokens + estimateResponsesItemsTokens(items),
          limit,
          dropOldest: dropOldestResponsesUnit,
        })
        const actual = trimResponsesHistoryToTokenLimit({ history, fixedTokens, limit })
        expect(actual).toEqual(expected)
      }
    }
  })

  it('trims 10,000 Pi turns in O(N) time (< 200ms)', () => {
    const history: Message[] = [mkUser('root task')]
    for (let i = 0; i < 10_000; i += 1) {
      history.push(mkAssistant(`step ${i} ${'a'.repeat(80)}`, [`c${i}`]))
      history.push(mkResult(`c${i}`, `output ${i} ${'b'.repeat(80)}`))
    }
    const started = performance.now()
    const result = trimPiHistoryToTokenLimit({ history, fixedTokens: 500, limit: 100_000 })
    const elapsedMs = performance.now() - started
    expect(result.fits).toBe(true)
    expect(result.dropped).toBeGreaterThan(5_000)
    expect(result.history[0]).toBe(history[0])
    expect(elapsedMs).toBeLessThan(200)
  })
})
