import { describe, expect, it } from 'vitest'
import { extractResponseSearchText, responseCompactionStrategy } from './search-vector.js'

describe('response search vector extraction', () => {
  it('extracts plain user input and assistant output text and strips NUL bytes', () => {
    const input = [{ role: 'user', content: [{ type: 'input_text', text: 'hello\u0000world' }] }]
    const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'reply text' }] }]
    expect(extractResponseSearchText(input, output)).toBe('hello world\nreply text')
  })

  it('bounds extracted text to avoid Postgres 1 MiB tsvector limit', () => {
    const huge = 'word '.repeat(60_000)
    const extracted = extractResponseSearchText([{ role: 'user', content: huge }], [])
    expect(extracted.length).toBeLessThanOrEqual(200_000)
  })
})

describe('responseCompactionStrategy', () => {
  it('classifies completed pre_response and agent compactions accurately', () => {
    expect(responseCompactionStrategy([], false)).toBe('none')
    expect(responseCompactionStrategy([
      { type: 'pulpo_compaction', phase: 'pre_response', status: 'in_progress', strategy: 'user_messages', summary: '' },
    ], false)).toBe('none')
    expect(responseCompactionStrategy([
      { type: 'pulpo_compaction', phase: 'pre_response', status: 'completed', strategy: 'user_messages', summary: 'ok' },
    ], false)).toBe('user_messages')
    expect(responseCompactionStrategy([
      { type: 'pulpo_compaction', phase: 'pre_response', status: 'completed', summary: 'legacy summary' },
    ], false)).toBe('legacy')
    expect(responseCompactionStrategy([
      { type: 'pulpo_compaction', phase: 'agent_mid_run', status: 'completed', strategy: 'user_messages', summary: 'ok' },
    ], true)).toBe('agent_user_messages')
  })
})
