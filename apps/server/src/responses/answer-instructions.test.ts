import { describe, expect, it } from 'vitest'
import { buildAgentSystemPrompt, buildToolsDisabledSystemPrompt, cloudAgentPrompt, computerAgentPrompt } from '../agent/policy.js'
import { ANSWER_INSTRUCTIONS, appAnswerInstructions, RESEARCH_INSTRUCTIONS } from './answer-instructions.js'
import { CALCULATOR_INSTRUCTIONS } from './calculator-instructions.js'
import { QUIZ_INSTRUCTIONS } from './quiz-instructions.js'

describe('app answer defaults', () => {
  it('keeps the API caller in control, independently of client features', () => {
    expect(appAnswerInstructions({ origin: 'api' })).toBe('')
    const plain = appAnswerInstructions({ origin: 'app' }, false, false)
    expect(plain).toBe(ANSWER_INSTRUCTIONS)
    expect(appAnswerInstructions({ origin: 'app' }, false)).toContain(CALCULATOR_INSTRUCTIONS)
    expect(appAnswerInstructions({ origin: 'app' }, true, false)).toContain(QUIZ_INSTRUCTIONS)
  })

  it('includes decision guidance exactly once and keeps tools out of offline instructions', () => {
    const prompts = [cloudAgentPrompt({ screen: false }), computerAgentPrompt(undefined), buildAgentSystemPrompt('', '')]
    for (const prompt of prompts) {
      expect(prompt.split(ANSWER_INSTRUCTIONS)).toHaveLength(2)
      expect(prompt).toContain(RESEARCH_INSTRUCTIONS)
      expect(prompt).toContain(CALCULATOR_INSTRUCTIONS)
    }
    const offline = buildToolsDisabledSystemPrompt('')
    expect(offline).toContain(ANSWER_INSTRUCTIONS)
    expect(offline).not.toContain(RESEARCH_INSTRUCTIONS)
    expect(cloudAgentPrompt({ screen: true, interactive: false })).not.toContain(CALCULATOR_INSTRUCTIONS)
  })
})
