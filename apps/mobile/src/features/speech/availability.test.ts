import { beforeEach, expect, it, vi } from 'vitest'

const lexed = vi.hoisted(() => ({ count: 0 }))
vi.mock('@pulpo/client-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@pulpo/client-core')>()
  return { ...actual, speechText: (markdown: string) => { lexed.count += 1; return actual.speechText(markdown) } }
})

const { canReadMessageAloud } = await import('./availability')

beforeEach(() => { lexed.count = 0 })

it('never lexes a reply while it streams or waits', () => {
  for (let tick = 0; tick < 50; tick += 1) {
    expect(canReadMessageAloud({ role: 'assistant', status: 'streaming' }, 'Hello '.repeat(tick + 1))).toBe(false)
  }
  expect(canReadMessageAloud({ role: 'assistant', status: 'queued' }, 'Hello')).toBe(false)
  expect(lexed.count).toBe(0)
})

it('lexes each settled message once however often its rows render', () => {
  const reply = { role: 'assistant' as const, status: 'complete' }
  for (let render = 0; render < 20; render += 1) expect(canReadMessageAloud(reply, 'A finished answer.')).toBe(true)
  expect(lexed.count).toBe(1)
})

it('keeps hiding Read aloud for messages with nothing to speak', () => {
  expect(canReadMessageAloud({ role: 'assistant', status: 'complete' }, '```ts\nconst x = 1\n```')).toBe(false)
  expect(canReadMessageAloud({ role: 'assistant', status: 'stopped' }, 'https://example.com')).toBe(false)
  expect(canReadMessageAloud({ role: 'user' }, 'Read me')).toBe(true)
  expect(canReadMessageAloud({ role: 'assistant' }, 'No status yet')).toBe(true)
})
