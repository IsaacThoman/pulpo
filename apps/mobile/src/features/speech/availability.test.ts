import { beforeEach, expect, it, vi } from 'vitest'

const checked = vi.hoisted(() => ({ hasSpeechText: 0, speechText: 0 }))
vi.mock('@pulpo/client-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pulpo/client-core')>()
  return {
    ...actual,
    hasSpeechText: (markdown: string) => { checked.hasSpeechText += 1; return actual.hasSpeechText(markdown) },
    speechText: (markdown: string) => { checked.speechText += 1; return actual.speechText(markdown) },
  }
})

const { canReadMessageAloud } = await import('./availability')

beforeEach(() => { checked.hasSpeechText = 0; checked.speechText = 0 })

it('never lexes a reply while it streams or waits', () => {
  for (let tick = 0; tick < 50; tick += 1) {
    expect(canReadMessageAloud({ role: 'assistant', status: 'streaming' }, 'Hello '.repeat(tick + 1))).toBe(false)
  }
  expect(canReadMessageAloud({ role: 'assistant', status: 'queued' }, 'Hello')).toBe(false)
  expect(checked.hasSpeechText).toBe(0)
  expect(checked.speechText).toBe(0)
})

it('checks each settled message once via hasSpeechText however often its rows render', () => {
  const reply = { role: 'assistant' as const, status: 'complete' }
  for (let render = 0; render < 20; render += 1) expect(canReadMessageAloud(reply, 'A finished answer.')).toBe(true)
  expect(checked.hasSpeechText).toBe(1)
  expect(checked.speechText).toBe(0)
})

it('keeps hiding Read aloud for messages with nothing to speak', () => {
  expect(canReadMessageAloud({ role: 'assistant', status: 'complete' }, '```ts\nconst x = 1\n```')).toBe(false)
  expect(canReadMessageAloud({ role: 'assistant', status: 'stopped' }, 'https://example.com')).toBe(false)
  expect(canReadMessageAloud({ role: 'user' }, 'Read me')).toBe(true)
  expect(canReadMessageAloud({ role: 'assistant' }, 'No status yet')).toBe(true)
})
