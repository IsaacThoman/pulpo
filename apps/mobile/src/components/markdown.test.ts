import { describe, expect, it } from 'vitest'
import { beginsWithMarkdownHeading, inlineMathTextWidth, normalizeMathDelimiters, scaleMarkdownStyle, widestTextWidth } from './markdown'

describe('beginsWithMarkdownHeading', () => {
  it('recognizes a leading heading after blank lines', () => {
    expect(beginsWithMarkdownHeading('# Heading')).toBe(true)
    expect(beginsWithMarkdownHeading('\n\n  ## Heading')).toBe(true)
  })

  it('does not tighten paragraphs or later headings', () => {
    expect(beginsWithMarkdownHeading('Paragraph\n\n# Heading')).toBe(false)
    expect(beginsWithMarkdownHeading('    # Code')).toBe(false)
  })
})

describe('normalizeMathDelimiters', () => {
  it('escapes currency signs so native math parsing leaves prose intact', () => {
    const markdown = 'Click the **$** dropdown if you want the $ aligned. Enter $100, $19.99/month, or \\$200.'

    expect(normalizeMathDelimiters(markdown))
      .toBe('Click the **\\$** dropdown if you want the \\$ aligned. Enter \\$100, \\$19.99/month, or \\$200.')
  })

  it('preserves single-dollar inline math and display math', () => {
    expect(normalizeMathDelimiters('Inline $x$ and display $$x^2$$.'))
      .toBe('Inline $x$ and display $$x^2$$.')
  })

  it('normalizes common inline and block LLM math delimiters', () => {
    expect(normalizeMathDelimiters(String.raw`Inline \(E=mc^2\) and \[x^2 + y^2\]`))
      .toBe('Inline $E=mc^2$ and \n$$x^2 + y^2$$\n')
  })

  it('puts multiline display math on one native-compatible line', () => {
    const markdown = String.raw`For a single decoding step, attention is effectively:

\[
\text{Attention}(Q_t, K_{1:t}, V_{1:t})
= \text{softmax}\!\left(\frac{Q_t K_{1:t}^{T}}{\sqrt{d}}\right)V_{1:t}
\]

Only the new token passes through the network.`

    expect(normalizeMathDelimiters(markdown)).toBe(String.raw`For a single decoding step, attention is effectively:


$$\text{Attention}(Q_t, K_{1:t}, V_{1:t}) = \text{softmax}\!\left(\frac{Q_t K_{1:t}^{T}}{\sqrt{d}}\right)V_{1:t}$$


Only the new token passes through the network.`)
  })

  it('canonicalizes multiline dollar-delimited display math', () => {
    const markdown = String.raw`Before.

$$
\frac{a}{b}
+ c
$$

After.`

    expect(normalizeMathDelimiters(markdown)).toBe(String.raw`Before.

$$\frac{a}{b} + c$$

After.`)
  })

  it('flattens physical lines without removing LaTeX line-break commands', () => {
    const markdown = String.raw`\[
\begin{aligned}
a &= b \\
c &= d
\end{aligned}
\]`

    expect(normalizeMathDelimiters(markdown))
      .toBe(String.raw`
$$\begin{aligned} a &= b \\ c &= d \end{aligned}$$
`)
  })

  it('does not rewrite delimiters inside inline or fenced code', () => {
    const markdown = [
      String.raw`Use \(x\), not ` + '`' + String.raw`\(code\) and $$code$$` + '`' + '.',
      '',
      '```tex',
      String.raw`\[code block\]`,
      '$$',
      String.raw`x_1`,
      '$$',
      '```',
    ].join('\n')
    const normalized = normalizeMathDelimiters(markdown)
    expect(normalized).toContain('$x$')
    expect(normalized).toContain('`' + String.raw`\(code\) and $$code$$` + '`')
    expect(normalized).toContain(String.raw`\[code block\]`)
    expect(normalized).toContain('$$\n' + String.raw`x_1` + '\n$$')
  })
})

describe('scaleMarkdownStyle', () => {
  it('enlarges text sizes and their spacing but leaves colors and padding alone', () => {
    const style = { paragraph: { color: '#000', fontSize: 16, lineHeight: 24, marginBottom: 10 }, codeBlock: { fontSize: 14, padding: 12, borderWidth: 1 } }
    expect(scaleMarkdownStyle(style, 1.25)).toEqual({
      paragraph: { color: '#000', fontSize: 20, lineHeight: 30, marginBottom: 12.5 },
      codeBlock: { fontSize: 17.5, padding: 12, borderWidth: 1 },
    })
  })

  it('returns the same style at the default size', () => {
    const style = { paragraph: { fontSize: 16 } }
    expect(scaleMarkdownStyle(style, 1)).toBe(style)
  })
})

describe('widestTextWidth', () => {
  it('keeps the widest width measured, so a bubble resizing around promoted math settles', () => {
    const first = widestTextWidth(undefined, 400, 120)
    expect(first).toEqual({ layoutWidth: 400, width: 120 })
    const wider = widestTextWidth(first, 400, 300)
    expect(wider).toEqual({ layoutWidth: 400, width: 300 })
    expect(widestTextWidth(wider, 400, 120)).toBe(wider)
  })

  it('starts over when the column or window it was measured in changes width', () => {
    expect(widestTextWidth({ layoutWidth: 800, width: 700 }, 400, 360)).toEqual({ layoutWidth: 400, width: 360 })
  })
})

describe('inlineMathTextWidth', () => {
  it('sizes a bubble sized to its text by the width it can grow to, not the text it holds', () => {
    expect(inlineMathTextWidth({ available: 300, measured: 90, columnWidth: 384, windowWidth: 420 })).toBe(300)
  })

  it('uses the measured width of other text', () => {
    expect(inlineMathTextWidth({ measured: 350, columnWidth: 384, windowWidth: 420 })).toBe(350)
  })

  it('falls back to the chat column, then to the window less the chat margins', () => {
    expect(inlineMathTextWidth({ columnWidth: 840, windowWidth: 1900 })).toBe(840)
    expect(inlineMathTextWidth({ columnWidth: null, windowWidth: 420 })).toBe(388)
  })
})
