import { describe, expect, it } from 'vitest'
import { rejectedTurnForMessage, sendTarget } from './rejectedSends'

describe('turns refused before reaching the server', () => {
  const first = { chatId: 'new', inputMessageId: 'first:input', startsChat: true }
  const followUp = { chatId: 'existing', inputMessageId: 'next:input', startsChat: false }
  const rejected = new Map([['first', first], ['next', followUp]])

  it('recognizes both local rows, scoped to the chat, without matching a saved failure', () => {
    expect(rejectedTurnForMessage(rejected, { chatId: 'new', id: 'first:input', role: 'user' })).toEqual({ responseId: 'first', turn: first })
    expect(rejectedTurnForMessage(rejected, { chatId: 'new', id: 'first', role: 'assistant' })?.turn).toBe(first)
    expect(rejectedTurnForMessage(rejected, { chatId: 'existing', id: 'first:input', role: 'user' })).toBeUndefined()
    expect(rejectedTurnForMessage(rejected, { chatId: 'new', id: 'first', role: 'user' })).toBeUndefined()
    expect(rejectedTurnForMessage(rejected, { chatId: 'new', id: 'saved:input', role: 'user' })).toBeUndefined()
  })

  it('starts the same provisional chat again without including a refused parent', () => {
    expect(sendTarget('new', [{ id: 'first', role: 'assistant' }], rejected)).toEqual({
      startsChat: true, parentResponseId: null, rejected: [['first', first]],
    })
  })

  it('sends a corrected follow-up under the last persisted assistant', () => {
    expect(sendTarget('existing', [
      { id: 'saved', role: 'assistant' }, { id: 'next:input', role: 'user' }, { id: 'next', role: 'assistant' },
    ], rejected)).toEqual({
      startsChat: false, parentResponseId: 'saved', rejected: [['next', followUp]],
    })
  })

  it('does not affect a fresh composer or a separate saved chat', () => {
    expect(sendTarget(undefined, [], rejected)).toEqual({ startsChat: true, parentResponseId: null, rejected: [] })
    expect(sendTarget('other', [{ id: 'leaf', role: 'assistant' }], rejected)).toEqual({
      startsChat: false, parentResponseId: 'leaf', rejected: [],
    })
  })
})
