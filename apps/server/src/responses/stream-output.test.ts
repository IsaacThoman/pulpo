import { describe, expect, it } from 'vitest'
import { assistantOutputText } from './output-text.js'
import { accumulateStreamOutput } from './stream-output.js'

const base = { responseId: 'r1', sequence: 1, emittedAt: '2026-12-31T12:00:00.000Z' }
const context = [{ type: 'pulpo_recall', id: 'recall' }]
const delta = { ...base, type: 'response.output_text.delta', payload: { delta: 'A partial answer' } }
const streamed = accumulateStreamOutput(context, delta, context)

describe('interrupted provider output', () => {
  it.each(['failed', 'cancelled', 'incomplete'])('keeps text and context when a %s event has no usable output', (status) => {
    const event = { ...base, sequence: 2, type: `response.${status}` }
    const reasoning = { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Thinking' }] }
    for (const output of [[], [{ type: 'message', content: [] }], [reasoning], undefined]) {
      const result = accumulateStreamOutput(streamed, { ...event, payload: { response: { status, output } } }, context)
      expect(result[0]).toEqual(context[0])
      expect(assistantOutputText(result)).toBe('A partial answer')
    }
  })

  it('uses a more complete terminal body exactly once when the provider supplies it', () => {
    const output = [{ type: 'message', content: [{ type: 'output_text', text: 'A partial answer and more' }] }]
    const result = accumulateStreamOutput(streamed, {
      ...base, sequence: 2, type: 'response.failed', payload: { response: { status: 'failed', output } },
    }, context)
    expect(result).toEqual([...context, ...output])
  })

  it('resets on a new attempt and trusts a completed response even if it is empty', () => {
    for (const status of ['in_progress', 'completed']) {
      expect(accumulateStreamOutput(streamed, {
        ...base, sequence: 2, type: `response.${status}`, payload: { response: { status, output: [] } },
      }, context)).toEqual(context)
    }
  })
})
