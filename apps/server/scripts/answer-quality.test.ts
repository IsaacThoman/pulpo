import { describe, expect, it } from 'vitest'
import { cases } from '../../../scripts/benchmarks/answer-quality/cases.js'
import { messages, review } from '../../../scripts/benchmarks/answer-quality/evaluate.js'
import { ANSWER_INSTRUCTIONS } from '../src/responses/answer-instructions.js'

describe('answer benchmark', () => {
  it('keeps tasks identical across variants, withholds scoring notes and uses production guidance', () => {
    expect(new Set(cases.map(row => row.id)).size).toBe(20)
    expect(cases.filter(row => row.short)).toHaveLength(5)
    for (const row of cases) {
      const baseline = messages(row, 'baseline')
      const candidate = messages(row, 'candidate')
      expect(candidate[1]).toEqual(baseline[1])
      expect(baseline[0]!.content).not.toContain(ANSWER_INSTRUCTIONS)
      expect(candidate[0]!.content).toContain(ANSWER_INSTRUCTIONS)
      expect(JSON.stringify(candidate)).not.toContain(row.rubric)
      expect(review(row, '').length).toBeGreaterThan(0)
    }
  })

  it('flags invalid blocks, guessed personal facts and verbose answers on exact-output requests', () => {
    const short = cases.find(item => item.id === 'short-delta')!
    expect(review(short, '$289')).toEqual([])
    expect(review(short, 'x'.repeat(120))).toContain('Excess detail')
    const noHistory = cases.find(item => item.id === 'no-history')!
    expect(review(noHistory, '90 minutes and $289 for your eight pools.\n```calculator\n{}\n```')).toHaveLength(2)
  })
})
