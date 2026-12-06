import { describe, expect, it } from 'vitest'
import { parseQuiz } from '@pulpo/client-core/quiz'
import { BASE_AGENT_PROMPT, buildToolsDisabledSystemPrompt, cloudAgentPrompt, computerAgentPrompt } from '../agent/policy.js'
import { QUIZ_FILE_INSTRUCTIONS, QUIZ_INSTRUCTIONS, quizInstructions, quizzesEnabled } from './quiz-instructions.js'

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

  it('default on and respect explicit account opt-outs', () => {
    expect(quizzesEnabled()).toBe(true)
    expect(quizzesEnabled({})).toBe(true)
    expect(quizzesEnabled({ quizzesEnabled: true })).toBe(true)
    expect(quizzesEnabled({ quizzesEnabled: 'no' })).toBe(true)
    expect(quizzesEnabled({ quizzesEnabled: false })).toBe(false)
  })

  it('are only given to conversations shown in Pulpo when enabled', () => {
    expect(quizInstructions({ origin: 'web' })).toBe(QUIZ_INSTRUCTIONS)
    expect(quizInstructions({ origin: 'web' }, true)).toBe(QUIZ_INSTRUCTIONS)
    expect(quizInstructions({ origin: 'web' }, false)).toBe('')
    expect(quizInstructions({ origin: 'api' })).toBe('')
  })

  it('reach agent runs with and without tools unless turned off', () => {
    expect(BASE_AGENT_PROMPT).toContain(QUIZ_INSTRUCTIONS)
    expect(BASE_AGENT_PROMPT).toContain(QUIZ_FILE_INSTRUCTIONS)
    const cloudWithoutQuizzes = cloudAgentPrompt({ screen: false, quizzes: false })
    expect(cloudWithoutQuizzes).not.toContain(QUIZ_INSTRUCTIONS)
    expect(cloudWithoutQuizzes).not.toContain(QUIZ_FILE_INSTRUCTIONS)
    expect(cloudWithoutQuizzes).toContain('Use view_image')
    expect(cloudWithoutQuizzes).toContain('Treat web search results')

    const screenWithoutQuizzes = cloudAgentPrompt({ screen: true, quizzes: false })
    expect(screenWithoutQuizzes).toContain('Open screen')
    expect(screenWithoutQuizzes).not.toContain(QUIZ_INSTRUCTIONS)
    expect(screenWithoutQuizzes).not.toContain(QUIZ_FILE_INSTRUCTIONS)

    const computerWithoutQuizzes = computerAgentPrompt(undefined, { quizzes: false })
    expect(computerWithoutQuizzes).not.toContain(QUIZ_INSTRUCTIONS)
    expect(computerWithoutQuizzes).not.toContain(QUIZ_FILE_INSTRUCTIONS)
    expect(computerWithoutQuizzes).toContain('Use view_image')

    const toolsDisabled = buildToolsDisabledSystemPrompt('')
    expect(toolsDisabled).toContain(QUIZ_INSTRUCTIONS)
    expect(toolsDisabled).not.toContain(QUIZ_FILE_INSTRUCTIONS)

    const toolsDisabledWithoutQuizzes = buildToolsDisabledSystemPrompt('', '', '', { quizzes: false })
    expect(toolsDisabledWithoutQuizzes).not.toContain(QUIZ_INSTRUCTIONS)
    expect(toolsDisabledWithoutQuizzes).not.toContain(QUIZ_FILE_INSTRUCTIONS)
  })
})
