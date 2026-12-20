import { describe, expect, it } from 'vitest'
import { estimateInlineMathWidth } from './math-width.js'

describe('estimateInlineMathWidth', () => {
  it('measures what is drawn rather than the length of the source', () => {
    const quadratic = String.raw`x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`
    expect(quadratic.length).toBeGreaterThan(30)
    expect(estimateInlineMathWidth(quadratic)).toBeGreaterThan(6)
    expect(estimateInlineMathWidth(quadratic)).toBeLessThan(10)
    expect(estimateInlineMathWidth(String.raw`\mathrm{d}x`)).toBeLessThan(estimateInlineMathWidth('dxdx'))
  })

  it('shrinks scripts and stacks a subscript under a superscript', () => {
    expect(estimateInlineMathWidth('x^2')).toBeCloseTo(0.55 + 0.35)
    expect(estimateInlineMathWidth('x_1^2')).toBeCloseTo(estimateInlineMathWidth('x^2'))
    expect(estimateInlineMathWidth('x_i^2')).toBeCloseTo(estimateInlineMathWidth('x_i'))
    expect(estimateInlineMathWidth('e^{i\\pi}')).toBeLessThan(estimateInlineMathWidth('ei\\pi'))
  })

  it('spaces relations and binary operators', () => {
    expect(estimateInlineMathWidth('a=b')).toBeGreaterThan(estimateInlineMathWidth('ab') + 1)
    expect(estimateInlineMathWidth('a \\le b')).toBeCloseTo(estimateInlineMathWidth('a=b'))
    expect(estimateInlineMathWidth('a \\times b')).toBeCloseTo(estimateInlineMathWidth('a+b'))
  })

  it('reads text, fonts and function names', () => {
    expect(estimateInlineMathWidth('\\text{if } x')).toBeCloseTo(0.5 * 2 + 0.25 + 0.55)
    expect(estimateInlineMathWidth('\\sin x')).toBeCloseTo(1.5 + 0.17 + 0.55)
    expect(estimateInlineMathWidth('\\mathbf{v}')).toBeCloseTo(0.55 * 1.05)
  })

  it('takes the widest cell of each matrix column', () => {
    const matrix = estimateInlineMathWidth(String.raw`\begin{pmatrix} 1 & 0 \\ 10 & 1 \end{pmatrix}`)
    expect(matrix).toBeCloseTo(1 + 0.5 + 1 + 0.8)
    expect(estimateInlineMathWidth(String.raw`\begin{array}{cc} a & b \end{array}`)).toBeCloseTo(0.55 + 1 + 0.55)
  })

  it('ignores invisible commands and skips sizing to the delimiter', () => {
    expect(estimateInlineMathWidth('\\left( x \\right.')).toBeCloseTo(0.45 + 0.55)
    expect(estimateInlineMathWidth('\\displaystyle x')).toBeCloseTo(0.55)
    expect(estimateInlineMathWidth('\\color{red} x')).toBeCloseTo(0.55)
  })

  it('survives unbalanced or truncated source', () => {
    expect(estimateInlineMathWidth('\\frac{a')).toBeGreaterThan(0)
    expect(estimateInlineMathWidth('x^')).toBeCloseTo(0.55)
    expect(estimateInlineMathWidth('\\begin{matrix} a & b')).toBeGreaterThan(1)
    expect(estimateInlineMathWidth('\\')).toBeGreaterThanOrEqual(0)
  })

  it('handles deeply nested bare braces in linear time without stacking across groups', () => {
    const nested = '{'.repeat(1_500) + 'x' + '}'.repeat(1_500)
    expect(estimateInlineMathWidth(nested)).toBeCloseTo(estimateInlineMathWidth('x'))
    expect(estimateInlineMathWidth('{x_1}^2')).toBeCloseTo(0.55 + 0.5 * 0.7 + 0.5 * 0.7)
  })
})
