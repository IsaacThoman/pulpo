import { describe, expect, it } from 'vitest'
import { classifyVoiceDecision } from './voiceAnswer'

describe('classifyVoiceDecision', () => {
  it.each([
    'yes', 'Yes.', 'YES!', 'yeah', 'yep', 'Sure', 'ok', 'O.K.', 'Okay', 'yes please', 'Yes, please do.', 'okay call her',
    'go ahead', 'do it', 'Call', 'confirm', 'allow', 'sounds good', 'that’s right', 'yeah, send it',
  ])('“%s” is a yes', (text) => {
    expect(classifyVoiceDecision(text)).toBe('allow')
  })

  it.each([
    'no', 'No.', 'nope', 'nah', 'no thanks', 'No, thank you!', 'cancel', 'stop', 'don’t', "don't call her", 'do not send it',
    'deny', 'never mind', 'Nevermind.', 'not now', 'forget it', 'wait, no', 'no, hold on',
  ])('“%s” is a no', (text) => {
    expect(classifyVoiceDecision(text)).toBe('deny')
  })

  it.each([
    '', '   ', 'yes no', 'No, yes', 'what time is it', 'maybe', 'hmm',
    'yes but first tell me what the weather is like tomorrow',
    'who are you going to call', 'can you call Alex instead', 'call Dad instead', 'yes but wait', 'is that the right number',
    'send it to Sam', 'okay but text her',
  ])('“%s” is unclear', (text) => {
    expect(classifyVoiceDecision(text)).toBe('unclear')
  })
})
