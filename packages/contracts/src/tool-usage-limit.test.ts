import { describe, expect, it } from 'vitest'
import { applyResponseEventToSnapshot, findToolUsageLimitFailure, type ResponseSnapshot } from './runtime.js'

describe('findToolUsageLimitFailure', () => {
  it('detects structured insufficient_balance and daily_spend_limit_reached tool failures', () => {
    expect(findToolUsageLimitFailure([
      { id: 't1', type: 'pulpo_tool', tool: 'generate_image', status: 'failed', isError: true, errorCode: 'insufficient_balance', output: 'Insufficient balance to generate an image' },
      { type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'I could not generate the image.' }] },
    ])).toEqual({ tool: 'generate_image', code: 'insufficient_balance' })

    expect(findToolUsageLimitFailure([
      { id: 't1', type: 'pulpo_tool', tool: 'generate_image', status: 'failed', isError: true, errorCode: 'daily_spend_limit_reached', output: 'Daily usage limit reached' },
    ])).toEqual({ tool: 'generate_image', code: 'daily_spend_limit_reached' })
  })

  it('falls back to text matching only for historical billable tool calls', () => {
    expect(findToolUsageLimitFailure([
      { id: 't1', type: 'pulpo_tool', tool: 'generate_image', status: 'failed', isError: true, output: 'Insufficient balance for input and the minimum output allowance' },
    ])).toEqual({ tool: 'generate_image', code: 'insufficient_balance' })

    expect(findToolUsageLimitFailure([
      { id: 't1', type: 'pulpo_tool', tool: 'bash', status: 'failed', isError: true, output: 'AssertionError: Insufficient balance for the request' },
    ])).toBeUndefined()
  })

  it('ignores a usage-limit failure when a later call to the same tool succeeded', () => {
    expect(findToolUsageLimitFailure([
      { id: 't1', type: 'pulpo_tool', tool: 'generate_image', status: 'failed', isError: true, errorCode: 'insufficient_balance', output: 'Insufficient balance' },
      { id: 't2', type: 'pulpo_tool', tool: 'generate_image', status: 'completed', isError: false, output: 'Saved fox.png' },
    ])).toBeUndefined()
  })

  it('preserves errorCode when applying pulpo.agent.tool.completed events to a snapshot', () => {
    const base: ResponseSnapshot = {
      responseId: 'resp-1',
      status: 'in_progress',
      sequence: 1,
      output: [{ id: 't1', type: 'pulpo_tool', tool: 'generate_image', status: 'running', output: '' }],
      usage: null,
      error: null,
      updatedAt: '2026-12-30T00:00:00.000Z',
    }
    const next = applyResponseEventToSnapshot(base, {
      responseId: 'resp-1',
      sequence: 2,
      type: 'pulpo.agent.tool.completed',
      payload: {
        id: 't1',
        output: 'Insufficient balance to generate an image',
        isError: true,
        errorCode: 'insufficient_balance',
      },
      emittedAt: '2026-12-30T00:00:01.000Z',
    })
    expect(findToolUsageLimitFailure(next.output)).toEqual({ tool: 'generate_image', code: 'insufficient_balance' })
  })
})
