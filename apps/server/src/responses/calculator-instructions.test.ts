import { expect, it } from 'vitest'
import { calculate, parseCalculator } from '@pulpo/client-core/calculator'
import { CALCULATOR_INSTRUCTIONS } from './calculator-instructions.js'

it('describes a valid calculator with a readable Markdown fallback and a zero-savings state', () => {
  expect(CALCULATOR_INSTRUCTIONS).toContain('complete Markdown answer')
  const example = CALCULATOR_INSTRUCTIONS.split('\n').find((line) => line.startsWith('{'))!
  const calculator = parseCalculator(example)!
  expect(calculate(calculator)?.metrics[0]?.value).toBe(6)
  expect(calculate(calculator, { saved: 0 })?.metrics[0]?.value).toBeNull()
})
