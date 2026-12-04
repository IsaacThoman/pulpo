import { describe, expect, it } from 'vitest'
import { parseQuiz } from '@pulpo/client-core/quiz'
import { BASE_AGENT_PROMPT, buildToolsDisabledSystemPrompt } from '../agent/policy.js'
import { QUIZ_FILE_INSTRUCTIONS, QUIZ_INSTRUCTIONS, quizInstructions } from './quiz-instructions.js'

describe('quiz instructions', () => {
  it('describes a block the apps can render', () => {
    const example = QUIZ_INSTRUCTIONS.split('\n').find((line) => line.startsWith('{'))!
    expect(parseQuiz(example)?.questions).toHaveLength(1)
  })

  it('tell the model that options are shuffled', () => {
    expect(QUIZ_INSTRUCTIONS).toContain('shuffles')
    expect(QUIZ_INSTRUCTIONS).toContain('"shuffle": false')
  })

  it('describe select-all questions the apps can render', () => {
    expect(QUIZ_INSTRUCTIONS).toContain('"answer" the list of their indexes, such as [0, 2]')
    const selectAll = parseQuiz(JSON.stringify({ questions: [{ prompt: 'Primes?', options: ['2', '4', '5'], answer: [0, 2] }] }))
    expect(selectAll?.questions[0]?.answer).toHaveLength(2)
  })

  it('only offer quizzes the user asks for', () => {
    expect(QUIZ_INSTRUCTIONS).toContain('only when the user asks')
    expect(QUIZ_INSTRUCTIONS).not.toMatch(/would help them learn/)
  })

  it('are only given to conversations shown in Pulpo', () => {
    expect(quizInstructions({ origin: 'web' })).toBe(QUIZ_INSTRUCTIONS)
    expect(quizInstructions({ origin: 'api' })).toBe('')
  })

  it('reach agent runs with and without tools', () => {
    expect(BASE_AGENT_PROMPT).toContain(QUIZ_INSTRUCTIONS)
    expect(BASE_AGENT_PROMPT).toContain(QUIZ_FILE_INSTRUCTIONS)
    const toolsDisabled = buildToolsDisabledSystemPrompt('')
    expect(toolsDisabled).toContain(QUIZ_INSTRUCTIONS)
    expect(toolsDisabled).not.toContain(QUIZ_FILE_INSTRUCTIONS)
  })
})
