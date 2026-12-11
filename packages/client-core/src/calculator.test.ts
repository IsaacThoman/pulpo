import { describe, expect, it } from 'vitest'
import { calculate, calculatorMessage, parseCalculator, quantity, splitInteractiveBlocks, stripCalculatorBlocks } from './calculator.js'

const input = { id: 'visits', label: 'Pools vacuumed', min: 1, max: 12, value: 8, step: 1, unit: 'pools' }
const motor = { id: 'motor', label: 'Motor time', unit: 'min', op: 'multiply', args: ['visits', 15] }
const defaults = {
  version: 1, title: 'One battery or two?',
  inputs: [input, { id: 'saved', label: 'Time saved', min: 0, max: 10, value: 3, step: 0.1, unit: 'min/pool' }],
  results: [
    motor,
    { id: 'gross', label: 'Value', unit: '$', op: 'multiply', args: ['visits', 'saved', 250, 25], hidden: true },
    { id: 'annual', label: 'Annual savings', unit: '$', op: 'divide', args: ['gross', 60] },
    { id: 'months', label: 'Payback', unit: 'mo', op: 'payback', args: [1976.76, 'annual', 12] },
  ],
  compare: { id: 'motor', targets: [{ label: 'One pack', value: 90 }, { label: 'Two packs', value: 180 }] },
}
const parse = (patch: Record<string, unknown> = {}) => parseCalculator(JSON.stringify({ ...defaults, ...patch }))
const block = parse()!

describe('calculator', () => {
  it('recomputes targets, hidden intermediates and payback without changing defaults', () => {
    const original = calculate(block)!
    expect(original.comparison.value).toBe(120)
    expect(original.targets.map(({ difference }) => difference)).toEqual([30, -60])
    expect(original.metrics).toHaveLength(2)
    expect(original.metrics[0]?.value).toBe(2500)
    expect(original.metrics[1]?.value).toBeCloseTo(9.49)
    expect(calculate(block, { visits: 6 })?.comparison.percent).toBe(50)
    expect(calculate(block, { visits: 12 })?.comparison.percent).toBe(100)
    expect(calculate(block, { saved: 0 })?.metrics.map(({ value }) => value)).toEqual([0, null])
    expect(calculate(block)).toEqual(original)
  })

  it('renders standalone metrics without fabricating a comparison when targets are omitted', () => {
    const standalone = parse({ compare: undefined, results: defaults.results.slice(1) })!
    expect(calculate(standalone)).toMatchObject({ comparison: { id: 'annual', value: 2500 }, targets: [] })
    expect(calculate(standalone, { saved: 0 })).toMatchObject({
      comparison: { value: 0, percent: 0 }, targets: [], metrics: [{ value: null }],
    })
    expect(parse({ compare: undefined, results: [{ ...motor, hidden: true }] })).toBeNull()
  })

  it('sends only edited input labels, units and exact values in field order', () => {
    expect(calculatorMessage(block, { saved: 0.3, visits: 7 })).toBe('Use these numbers and update your recommendation.\n- Pools vacuumed: 7 pools\n- Time saved: 0.3 min/pool')
    expect(calculatorMessage(block, { saved: 0, visits: 8 })).toContain('- Time saved: 0 min/pool')
    expect(calculatorMessage(block, { visits: 8 })).toBeNull()
    expect(calculatorMessage(block, {})).toBeNull()
    expect(quantity(1200, '$/h')).toBe('$1,200/h')
    expect(quantity(0.0003, 'min')).not.toBe('0 min')
  })

  it('rejects invalid, out-of-range or off-step edits and nonfinite calculations', () => {
    const invalid: Record<string, number>[] = [{ other: 1 }, { visits: 13 }, { saved: -1 }, { saved: 0.21 }, { visits: NaN }, { visits: Infinity }]
    for (const edits of invalid) {
      expect(calculate(block, edits)).toBeNull()
      expect(calculatorMessage(block, edits)).toBeNull()
    }
    const division = parse({ results: [{ ...motor, op: 'divide', args: [1, 'saved'] }] })!
    expect(calculate(division, { saved: 0 })).toBeNull()
    expect(parseCalculator(JSON.stringify(defaults).replace('"value":8', '"value":1e500'))).toBeNull()
  })

  it('rejects malformed, oversized, cyclic, unknown or unbounded declarations', () => {
    expect(parseCalculator('{')).toBeNull()
    expect(parseCalculator(' '.repeat(16384) + JSON.stringify(defaults))).toBeNull()
    for (const patch of [
      { version: 2 }, { version: undefined }, { code: 'alert(1)' }, { inputs: [] },
      { inputs: [input, input] }, { inputs: Array(7).fill(input) }, { results: Array(13).fill(motor) },
      ...[{ label: 'label\nnew line' }, { unit: '' }, { id: '__proto__' }, { step: 0 }, { step: 0.0001 },
        { step: 2 }, { value: 13 }, { value: 0 }, { min: 12 }, { max: 2000 }].map((edit) => ({ inputs: [{ ...input, ...edit }] })),
      ...[{ args: ['missing', 1] }, { args: ['motor', 1] }, { args: [1] }, { args: [1e9, 1e9] },
        { op: 'eval' }, { op: 'divide', args: [5, 0] }, { hidden: true }].map((edit) => ({ results: [{ ...motor, ...edit }] })),
      { results: [{ ...motor, args: ['other', 1] }, { ...motor, id: 'other', args: ['motor', 1] }] },
      { compare: { ...defaults.compare, id: 'missing' } }, { compare: { id: 'motor', targets: [] } },
      { compare: { id: 'motor', targets: [{ label: 'x', value: 0 }] } },
    ]) expect(parse(patch), JSON.stringify(patch)).toBeNull()
  })

  it('keeps default Markdown in exports, preserving other fences and skipping a streaming block', () => {
    const text = 'Take the spare. Eight pools at 15 min each take 120 min.'
    const nested = '\n\n````md\n```calculator\nexample\n```\n````'
    const partial = text + nested + '\n\n~~~calculator\n{"version":'
    expect(stripCalculatorBlocks(partial)).toBe(text + nested)
    expect(stripCalculatorBlocks(partial + '1}\n~~~')).toBe(text + nested)
    expect(splitInteractiveBlocks(partial).at(-1)).toMatchObject({ kind: 'calculator', closed: false })
    expect(splitInteractiveBlocks(partial + '1}\n~~~\n```quiz\n{}\n```').map((s) => s.kind)).toEqual(['markdown', 'calculator', 'quiz'])
  })
})
