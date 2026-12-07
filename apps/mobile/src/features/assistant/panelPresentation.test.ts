import { describe, expect, it } from 'vitest'
import { awaitsReply, confirmationVoicePrompt, presentTurn } from './panelPresentation'

describe('awaitsReply', () => {
  it('sees the await-reply call unless it failed', () => {
    expect(awaitsReply([{ type: 'pulpo_tool', tool: 'assistant_await_reply', status: 'completed' }])).toBe(true)
    expect(awaitsReply([{ type: 'pulpo_tool', tool: 'assistant_await_reply', status: 'failed' }])).toBe(false)
    expect(awaitsReply([{ type: 'pulpo_tool', tool: 'assistant_await_reply', status: 'completed', isError: true }])).toBe(false)
    expect(awaitsReply([{ type: 'pulpo_tool', tool: 'alarm_set', status: 'completed' }])).toBe(false)
    expect(awaitsReply(undefined)).toBe(false)
  })

  it('is not listed as an activity', () => {
    const turn = presentTurn({
      snapshot: {
        responseId: 'r',
        status: 'completed',
        sequence: 1,
        output: [
          { type: 'pulpo_tool', id: 'a', tool: 'assistant_await_reply', status: 'completed' },
          { type: 'pulpo_tool', id: 'b', tool: 'alarm_set', status: 'completed' },
        ],
        usage: null,
        error: null,
        updatedAt: new Date().toISOString(),
      },
      now: Date.now(),
      toolLabel: (tool) => tool,
      busyConfirmationIds: new Set(),
      busyCostLimitIds: new Set(),
    })
    expect(turn.activities.map((activity) => activity.id)).toEqual(['b'])
  })
})

describe('confirmationVoicePrompt', () => {
  it('asks the summary when it is a question, else the title', () => {
    expect(confirmationVoicePrompt({ title: 'Start a phone call', summary: 'Allow Pulpo to call Mom from your phone?' }))
      .toBe('Allow Pulpo to call Mom from your phone? Say yes or no.')
    expect(confirmationVoicePrompt({ title: 'Call Mom', summary: 'Call Mom at +1 555 0100' })).toBe('Call Mom? Say yes or no.')
    expect(confirmationVoicePrompt({ title: 'Delete the event?', summary: 'x'.repeat(200) + '?' })).toBe('Delete the event? Say yes or no.')
  })
})
