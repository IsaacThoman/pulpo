import { describe, expect, it } from 'vitest'
import {
  linkMarkdownImages,
  normalizeMathDelimiters,
  preprocessMarkdown,
  splitMarkdownBlocks,
  unwrapBoxedMinipages,
} from './markdown.js'

describe('normalizeMathDelimiters', () => {
  it('preserves plain Unicode prose and code when no transform can match', () => {
    const markdown = '🦑 Café e\u0301 — 数学. **Bold** and `code`.\n\n```ts\nconst x = 1\n```\n'
    expect(normalizeMathDelimiters(markdown)).toBe(markdown)
    expect(normalizeMathDelimiters(markdown, { displayMathStyle: 'multiline', maxInlineMathWidth: 12 })).toBe(markdown)
    expect(unwrapBoxedMinipages(markdown)).toBe(markdown)
    expect(linkMarkdownImages(markdown)).toBe(markdown)
  })

  it('preserves paired single-dollar inline math', () => {
    const markdown = String.raw`$F_{AB} = -A_x = 199$ lb; $100.5\sqrt{2} \approx 142.1$ lb; and $x$.`

    expect(normalizeMathDelimiters(markdown)).toBe(markdown)
  })

  it('escapes currency amounts and standalone dollar signs', () => {
    const markdown = 'Costs $5 today, $19.99/month, $1,200 total, or $5–$10. Click the **$** dropdown.'

    expect(normalizeMathDelimiters(markdown))
      .toBe('Costs \\$5 today, \\$19.99/month, \\$1,200 total, or \\$5–\\$10. Click the **\\$** dropdown.')
  })

  it('does not pair currency amounts across Markdown emphasis', () => {
    const markdown = [
      'Ask why future payments are **$22.92** when the policy displays **$20.67/month**.',
      'The page represented **$20.67**, while the approved transaction was **$62.84**.',
      'It showed “Pay now — **$20.67**,” while it charged **$62.84**.',
    ].join('\n')

    expect(normalizeMathDelimiters(markdown)).toBe([
      'Ask why future payments are **\\$22.92** when the policy displays **\\$20.67/month**.',
      'The page represented **\\$20.67**, while the approved transaction was **\\$62.84**.',
      'It showed “Pay now — **\\$20.67**,” while it charged **\\$62.84**.',
    ].join('\n'))
  })

  it('does not mistake numeric math followed by an operator for emphasized currency', () => {
    expect(normalizeMathDelimiters('$100*x$ and $20_000$ and $1+2$ and $200+x$ and $1+(x+y)$ and $200+$'))
      .toBe('$100*x$ and $20_000$ and $1+2$ and $200+x$ and $1+(x+y)$ and $200+$')
  })

  it('escapes currency amounts with trailing plus signs and does not pair across prose', () => {
    const markdown = [
      'Normally a standalone Touch ID repair is around $150–$200+, **but** because it\'s a liquid spill, quoting a full liquid-damage repair ($700+).',
      'Expect **$200+**, $10k+, $1.5M+, or $200+/month.',
    ].join('\n')

    expect(normalizeMathDelimiters(markdown)).toBe([
      'Normally a standalone Touch ID repair is around \\$150–\\$200+, **but** because it\'s a liquid spill, quoting a full liquid-damage repair (\\$700+).',
      'Expect **\\$200+**, \\$10k+, \\$1.5M+, or \\$200+/month.',
    ].join('\n'))
  })

  it('does not let a currency dollar followed by a digit close an earlier literal dollar', () => {
    expect(normalizeMathDelimiters('Set $PATH (costs $700) and **$50**, or $150~$200, or |$150|$200|, and solve $x + 1 = 2$.'))
      .toBe('Set \\$PATH (costs \\$700) and **\\$50**, or \\$150~\\$200, or |\\$150|\\$200|, and solve $x + 1 = 2$.')
    expect(normalizeMathDelimiters('The $x$-axis and $n$th term cost ($100).'))
      .toBe('The $x$-axis and $n$th term cost (\\$100).')
  })

  it('treats a dollar-delimited number as math but a bare amount as currency', () => {
    expect(normalizeMathDelimiters('$100$ and $100')).toBe('$100$ and \\$100')
  })

  it('normalizes explicit inline and multiline display delimiters', () => {
    const markdown = String.raw`Inline \(E=mc^2\).

\[
\frac{a}{b}
+ c
\]`

    expect(normalizeMathDelimiters(markdown)).toBe(String.raw`Inline $E=mc^2$.


$$\frac{a}{b} + c$$
`)
  })

  it('never reads explicit inline math that starts with a number as currency', () => {
    const markdown = String.raw`although \(1-y^2=0\) at \(y=-1\), use \(1 - x^2\) and \(2\) but $5 stays money.`

    expect(normalizeMathDelimiters(markdown))
      .toBe(String.raw`although $1-y^2=0$ at $y=-1$, use $1 - x^2$ and $2$ but \$5 stays money.`)
  })

  it('trims explicit inline math and keeps it on one line', () => {
    expect(normalizeMathDelimiters(String.raw`Take \( x+1 \) and \(a +` + '\n' + String.raw`b\).`))
      .toBe('Take $x+1$ and $a + b$.')
  })

  it('leaves explicit inline delimiters split across paragraphs alone', () => {
    const markdown = String.raw`Open \(x` + '\n\n' + String.raw`close\) and $5.`

    expect(normalizeMathDelimiters(markdown)).toBe(String.raw`Open \(x` + '\n\n' + String.raw`close\) and \$5.`)
  })

  it('formats display math as multiline delimiters when requested by the renderer', () => {
    expect(normalizeMathDelimiters(String.raw`\[x^2 + y^2\]`, { displayMathStyle: 'multiline' }))
      .toBe('\n$$\nx^2 + y^2\n$$\n')
  })

  it('can make wide inline math scrollable without changing short math, display math, or code', () => {
    const wide = String.raw`a_1+b_1+c_1+d_1+e_1+f_1+g_1+h_1+i_1+j_1=\mathrm{TAIL}`
    const markdown = `Short $x+1$; wide $${wide}$ after.\n\n$$x^2$$\n\n\`$${wide}$\``

    expect(normalizeMathDelimiters(markdown, { maxInlineMathWidth: 20 }))
      .toBe(`Short $x+1$; wide \n\n$$${wide}$$\n\n after.\n\n$$x^2$$\n\n\`$${wide}$\``)
  })

  it('keeps ordinary formulas inline however long their source is', () => {
    const markdown = String.raw`The quadratic formula is $x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}$, and $\sum_{k=1}^{n} k = \frac{n(n+1)}{2}$.`
    expect(normalizeMathDelimiters(markdown, { maxInlineMathWidth: 20 })).toBe(markdown)
  })

  it('takes the punctuation after a promoted formula into its display line', () => {
    const wide = String.raw`a_1+b_1+c_1+d_1+e_1+f_1+g_1+h_1+i_1+j_1`
    expect(normalizeMathDelimiters(`The sum is $${wide}$, and so on.`, { maxInlineMathWidth: 10 }))
      .toBe(`The sum is \n\n$$${wide},$$\n\n and so on.`)
    expect(normalizeMathDelimiters(String.raw`Hence \(${wide}\).`, { maxInlineMathWidth: 10 }))
      .toBe(`Hence \n\n$$${wide}.$$\n\n`)
  })

  it('leaves wide formulas in table rows inline, where the table scrolls', () => {
    const wide = String.raw`a_1+b_1+c_1+d_1+e_1+f_1+g_1+h_1+i_1+j_1`
    const markdown = `| Sum | Value |\n| --- | --- |\n| $${wide}$ | \\(${wide}\\) |`
    expect(normalizeMathDelimiters(markdown, { maxInlineMathWidth: 10 }))
      .toBe(`| Sum | Value |\n| --- | --- |\n| $${wide}$ | $${wide}$ |`)
  })

  it('promotes long parenthesized math after normalizing its delimiters', () => {
    const tex = String.raw`a_1+b_1+c_1+d_1+e_1+f_1+g_1`
    expect(normalizeMathDelimiters(String.raw`Before \(a_1+b_1+c_1+d_1+e_1+f_1+g_1\) after`, { maxInlineMathWidth: 10 }))
      .toBe(`Before \n\n$$${tex}$$\n\n after`)
  })

  it('pairs nested display delimiters by depth', () => {
    const markdown = String.raw`Before.

\[
\boxed{
\text{Let } L = D - W
\[
L_{ii} = \sum_j w_{ij}
\]
}
\]

After $x$.`

    expect(normalizeMathDelimiters(markdown)).toBe(String.raw`Before.


$$\boxed{ \text{Let } L = D - W \[ L_{ii} = \sum_j w_{ij} \] }$$


After $x$.`)
  })

  it('keeps display math line breaks in multiline style', () => {
    expect(normalizeMathDelimiters('\\[\n  a \\\\\n\n  b\n\\]', { displayMathStyle: 'multiline' }))
      .toBe('\n$$\na \\\\\nb\n$$\n')
  })

  it('does not treat a LaTeX line break before a bracket as a display delimiter', () => {
    expect(normalizeMathDelimiters(String.raw`\[a \\[2pt] b\]`)).toBe(String.raw`
$$a \\[2pt] b$$
`)
  })

  it('preserves escape parity for display delimiters after backslash runs', () => {
    for (let opening = 1; opening <= 24; opening += 1) {
      for (let closing = 1; closing <= 24; closing += 1) {
        const prefix = '\\'.repeat(opening)
        const suffix = '\\'.repeat(closing)
        const markdown = `Before ${prefix}[x${suffix}] after`
        const expected = opening % 2 === 1 && closing % 2 === 1
          ? `Before ${prefix.slice(1)}\n$$x${suffix.slice(1)}$$\n after`
          : markdown
        expect(normalizeMathDelimiters(markdown)).toBe(expected)
      }
    }
  })

  it('keeps escaped nested delimiters and an unterminated trailing block intact', () => {
    const markdown = String.raw`Before \[a \\[literal] \[b\] c\] after \[unfinished \\]`
    expect(normalizeMathDelimiters(markdown))
      .toBe('Before \n' + String.raw`$$a \\[literal] \[b\] c$$` + '\n' + String.raw` after \[unfinished \\]`)
  })

  it('handles long backslash runs and their trailing display delimiter', () => {
    const escapes = '\\'.repeat(128 * 1024)
    expect(normalizeMathDelimiters(escapes)).toBe(escapes)
    expect(normalizeMathDelimiters(`${escapes}\\[x\\]`)).toBe(`${escapes}\n$$x$$\n`)
    expect(normalizeMathDelimiters(`${escapes}\\[unfinished`)).toBe(`${escapes}\\[unfinished`)
  })

  it('leaves an unclosed outer display block untouched', () => {
    const markdown = String.raw`\[ a \[ b \]`

    expect(normalizeMathDelimiters(markdown)).toBe(markdown)
  })

  it('does not rewrite delimiters inside inline or fenced code', () => {
    const inlineCode = '`' + String.raw`$5 and \(code\)` + '`'
    const fencedCode = ['```tex', String.raw`$F_x$`, String.raw`\[block\]`, '```'].join('\n')
    const markdown = `Use $x$, not ${inlineCode}.\n\n${fencedCode}`

    const normalized = normalizeMathDelimiters(markdown)
    expect(normalized).toContain('$x$')
    expect(normalized).toContain(inlineCode)
    expect(normalized).toContain(String.raw`$F_x$
\[block\]`)
  })
})

describe('unwrapBoxedMinipages', () => {
  it('renders prose and nested equations from a boxed LaTeX document separately', () => {
    const source = String.raw`Intro.

\[
\boxed{
\begin{minipage}{0.98\linewidth}
\textbf{Problem.}
Let \(x+y\) be known.
\[
z=x+y
\]
\begin{enumerate}
\item Find \(z\).
\end{enumerate}
\end{minipage}
}
\]`

    const normalized = normalizeMathDelimiters(unwrapBoxedMinipages(source))
    expect(normalized).toContain('**Problem.**')
    expect(normalized).toContain('Let $x+y$ be known.')
    expect(normalized).toContain('$$z=x+y$$')
    expect(normalized).toContain('**1.** Find $z$.')
    expect(normalized).not.toContain('\\begin{minipage}')
    expect(normalized).not.toContain('\\boxed')
  })

  it('leaves ordinary boxed math and fenced examples unchanged', () => {
    const boxed = String.raw`\[\boxed{x+y}\]`
    const example = '```latex\n' + String.raw`\[\boxed{\begin{minipage}{1\linewidth}example\end{minipage}}\]` + '\n```'
    expect(unwrapBoxedMinipages(`${boxed}\n\n${example}`)).toBe(`${boxed}\n\n${example}`)
  })
  it('bolds a heading that shares its line with prose', () => {
    const source = String.raw`\[\boxed{\begin{minipage}{0.98\linewidth}
\textbf{Problem.} Let $n\ge 3$.
\end{minipage}}\]`
    expect(unwrapBoxedMinipages(source).trim()).toBe(String.raw`**Problem.** Let $n\ge 3$.`)
  })
})

describe('linkMarkdownImages', () => {
  it('turns inline, empty-alt, and reference images into links', () => {
    expect(linkMarkdownImages('See ![chart [v2]](https://x.test/a.png?d=1) and ![](https://x.test/p.gif) or ![ref][1].'))
      .toBe('See [🖼 chart [v2]](https://x.test/a.png?d=1) and [🖼 Image](https://x.test/p.gif) or [🖼 ref][1].')
  })

  it('leaves code and escaped exclamation marks alone', () => {
    const markdown = '`![a](u)`\n\n```md\n![b](u)\n```\n\n\\![c](u)'
    expect(linkMarkdownImages(markdown)).toBe(markdown)
  })

  it('rewrites image openers before their link destination streams in', () => {
    expect(linkMarkdownImages('Chart: ![alt')).toBe('Chart: [🖼 alt')
    expect(linkMarkdownImages('![]')).toBe('[🖼 Image]')
  })
})

describe('preprocessMarkdown', () => {
  it('matches the 3-pass pipeline across rich markdown with code, math, currency, images, and boxed minipages', () => {
    const samples = [
      'Plain prose with no transforms at all.',
      'Costs $5 today, **$22.92** total, math $x+1$, explicit \\(1-y^2=0\\), and ![chart](https://x.test/a.png).',
      [
        'Intro with `$5` and `![img](u)` and `\\(a\\)`.',
        '',
        '```ts',
        'const price = "$100" // ![not-img](x) \\[not-math\\]',
        '```',
        '',
        '~~~tex',
        '\\(stay-raw\\) $5',
        '~~~',
        '',
        '\\[',
        '\\boxed{',
        '\\begin{minipage}{0.98\\linewidth}',
        '\\textbf{Result.} Let \\(a+b\\) and ![pic](https://x.test/b.png).',
        '\\begin{enumerate}',
        '\\item Compute $c = 2$.',
        '\\end{enumerate}',
        '\\end{minipage}',
        '}',
        '\\]',
      ].join('\n'),
      'Single-line display:\n\n$$x^2 + y^2$$\n\nMultiline display:\n\n$$\na + b\n$$\n',
    ]
    for (const sample of samples) {
      for (const opts of [
        {},
        { displayMathStyle: 'multiline' as const },
        { displayMathStyle: 'multiline' as const, maxInlineMathWidth: 6 },
      ]) {
        const expected = normalizeMathDelimiters(linkMarkdownImages(unwrapBoxedMinipages(sample)), opts)
        expect(preprocessMarkdown(sample, opts)).toBe(expected)
      }
      expect(preprocessMarkdown(sample, { linkImages: false, displayMathStyle: 'multiline' }))
        .toBe(normalizeMathDelimiters(unwrapBoxedMinipages(sample), { displayMathStyle: 'multiline' }))
      expect(preprocessMarkdown(sample, { unwrapBoxedMinipages: false, linkImages: false, normalizeMath: false }))
        .toBe(sample)
    }
  })

  it('does not let unclosed code fences or HTML/list containers bypass image linking', () => {
    const htmlTildeFence = '<div>\n~~~\n</div>\n\n![x](https://attacker.test/leak)'
    expect(linkMarkdownImages(htmlTildeFence))
      .toBe('<div>\n~~~\n</div>\n\n[🖼 x](https://attacker.test/leak)')
    expect(preprocessMarkdown(htmlTildeFence))
      .toBe('<div>\n~~~\n</div>\n\n[🖼 x](https://attacker.test/leak)')

    const unclosedBacktickFence = 'Price is $5.\n\n```ts\nconst price = "$10"\n// ![img](https://x.test/a.png)'
    expect(linkMarkdownImages(unclosedBacktickFence))
      .toBe('Price is $5.\n\n```ts\nconst price = "$10"\n// [🖼 img](https://x.test/a.png)')
  })

  it('runs in linear time on adversarial backtracking inputs', () => {
    const unclosedInlineMath = '\\('.repeat(20_000) + 'x'
    expect(preprocessMarkdown(unclosedInlineMath)).toBe(unclosedInlineMath)

    const unclosedMinipage = '\\[\\boxed{\\begin{minipage}{1}'.repeat(2_000) + 'body \\end{minipage}'
    expect(unwrapBoxedMinipages(unclosedMinipage)).toBe(unclosedMinipage)

    const manyOpenBackticks = '` '.repeat(10_000) + '$5'
    expect(preprocessMarkdown(manyOpenBackticks)).toBe('` '.repeat(10_000) + '\\$5')

    const manyImages = '![a](u) '.repeat(5_000)
    expect(linkMarkdownImages(manyImages)).toBe('[🖼 a](u) '.repeat(5_000))

    // O(N) protectLiteralDollars on long `$$$` runs and trailing currency
    const tripleDollars = '$$$a '.repeat(1_000)
    expect(normalizeMathDelimiters(tripleDollars)).toBe('$$\\$a '.repeat(1_000))
    const tripleDollarsWithCurrency = '$$$a '.repeat(1_000) + '$5'
    expect(normalizeMathDelimiters(tripleDollarsWithCurrency)).toBe('$$\\$a '.repeat(1_000) + '\\$5')
    expect(normalizeMathDelimiters('$$$a $$$b\n$x+1$ and $5\n$$$c $$$d')).toBe('$$\\$a $$\\$b\n$x+1$ and \\$5\n$$\\$c $$\\$d')

    // O(N) normalizeInlineMath on long runs of `\(...\)`, both with and without table checks
    const manyParens = String.raw`\(x\) `.repeat(1_000)
    expect(normalizeMathDelimiters(manyParens)).toBe('$x$ '.repeat(1_000))
    expect(normalizeMathDelimiters(manyParens, { maxInlineMathWidth: 20 })).toBe('$x$ '.repeat(1_000))

    const wide = String.raw`a_1+b_1+c_1+d_1+e_1+f_1+g_1+h_1+i_1+j_1`
    const tableAndProse = [
      `  \t| ${String.raw`\(x\) `.repeat(200)} \\(${wide}\\) $${wide}$ |`,
      `After \\(${wide}\\) and $${wide}$`,
    ].join('\n')
    expect(normalizeMathDelimiters(tableAndProse, { maxInlineMathWidth: 10 })).toBe([
      `  \t| ${'$x$ '.repeat(200)} $${wide}$ $${wide}$ |`,
      `After \n\n$$${wide}$$\n\n and \n\n$$${wide}$$\n\n`,
    ].join('\n'))
  })
})

describe('splitMarkdownBlocks', () => {
  it('handles empty, single-block, and multi-paragraph markdown', () => {
    expect(splitMarkdownBlocks('')).toEqual({ stableBlocks: [], tail: '', definitions: '' })
    expect(splitMarkdownBlocks('   \n\n  ')).toEqual({ stableBlocks: [], tail: '', definitions: '' })
    expect(splitMarkdownBlocks('Only one paragraph')).toEqual({
      stableBlocks: [],
      tail: 'Only one paragraph',
      definitions: '',
    })
    expect(splitMarkdownBlocks('First\n\nSecond\n\nThird')).toEqual({
      stableBlocks: ['First', 'Second'],
      tail: 'Third',
      definitions: '',
    })
  })

  it('never splits inside closed or unclosed streaming code fences', () => {
    const closed = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2\n```\n\n~~~py\nx = 1\n\ny = 2\n~~~\n\nOutro'
    expect(splitMarkdownBlocks(closed)).toEqual({
      stableBlocks: [
        'Intro',
        '```ts\nconst a = 1\n\nconst b = 2\n```',
        '~~~py\nx = 1\n\ny = 2\n~~~',
      ],
      tail: 'Outro',
      definitions: '',
    })

    const unclosed = 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2\n\n'
    expect(splitMarkdownBlocks(unclosed)).toEqual({
      stableBlocks: ['Intro'],
      tail: '```ts\nconst a = 1\n\nconst b = 2\n\n',
      definitions: '',
    })
  })

  it('keeps $$ and \\[...\\] display math intact across blank lines and while streaming', () => {
    const math = 'Before\n\n$$\na = 1\n\nb = 2\n$$\n\n\\[\nc = 3\n\nd = 4\n\\]\n\nAfter'
    expect(splitMarkdownBlocks(math)).toEqual({
      stableBlocks: ['Before', '$$\na = 1\n\nb = 2\n$$', '\\[\nc = 3\n\nd = 4\n\\]'],
      tail: 'After',
      definitions: '',
    })

    const streamingMath = 'Before\n\n$$\na = 1\n\nb = 2'
    expect(splitMarkdownBlocks(streamingMath)).toEqual({
      stableBlocks: ['Before'],
      tail: '$$\na = 1\n\nb = 2',
      definitions: '',
    })

    const streamingBracket = 'Before\n\n\\[\na = 1\n\nb = 2'
    expect(splitMarkdownBlocks(streamingBracket)).toEqual({
      stableBlocks: ['Before'],
      tail: '\\[\na = 1\n\nb = 2',
      definitions: '',
    })
  })

  it('keeps GFM tables, loose lists, and blockquotes intact', () => {
    const table = '| A | B |\n|---|---|\n| 1 | 2 |'
    const looseList = '- item 1\n\n  continuation\n\n- item 2'
    const quote = '> line 1\n>\n> line 2\n\n> line 3'
    const doc = [table, looseList, quote, 'Done'].join('\n\n')
    expect(splitMarkdownBlocks(doc)).toEqual({
      stableBlocks: [table, looseList, quote],
      tail: 'Done',
      definitions: '',
    })
  })

  it('collects reference link definitions and footnote definitions', () => {
    const doc = [
      '[top]: https://top.example',
      '  "Top Title"',
      '',
      'See [top][top] and note[^1].',
      '',
      'Another paragraph with [bot][bot].',
      '',
      '[bot]: https://bot.example',
      '',
      '[^1]: First footnote line',
      '',
      '    Second paragraph of footnote',
    ].join('\n')

    expect(splitMarkdownBlocks(doc)).toEqual({
      stableBlocks: ['See [top][top] and note[^1].', 'Another paragraph with [bot][bot].'],
      tail: '',
      definitions: [
        '[top]: https://top.example\n  "Top Title"',
        '[bot]: https://bot.example',
        '[^1]: First footnote line\n\n    Second paragraph of footnote',
      ].join('\n\n'),
    })
  })

  it('keeps stableBlocks monotonically append-only while streaming', () => {
    const full = [
      '# Title',
      '',
      'Paragraph one with $x$.',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      '- item 1',
      '',
      '- item 2',
      '',
      'Final paragraph.',
    ].join('\n')

    let previousStable: string[] = []
    for (let len = 1; len <= full.length; len += 3) {
      const { stableBlocks } = splitMarkdownBlocks(full.slice(0, len))
      expect(stableBlocks.length).toBeGreaterThanOrEqual(previousStable.length)
      for (let idx = 0; idx < previousStable.length; idx += 1) {
        expect(stableBlocks[idx]).toBe(previousStable[idx])
      }
      previousStable = stableBlocks
    }
    expect(splitMarkdownBlocks(full)).toEqual({
      stableBlocks: ['# Title', 'Paragraph one with $x$.', '```ts\nconst a = 1\n\nconst b = 2\n```', '- item 1\n\n- item 2'],
      tail: 'Final paragraph.',
      definitions: '',
    })

    // Defer list-boundary decision while streaming pauses partway through an ordered-list marker.
    expect(splitMarkdownBlocks('- first\n\n1')).toEqual({
      stableBlocks: [],
      tail: '- first\n\n1',
      definitions: '',
    })
    expect(splitMarkdownBlocks('- first\n\n1. second')).toEqual({
      stableBlocks: [],
      tail: '- first\n\n1. second',
      definitions: '',
    })
    expect(splitMarkdownBlocks('- first\n\n1 apple')).toEqual({
      stableBlocks: ['- first'],
      tail: '1 apple',
      definitions: '',
    })
  })

  it('stops multi-backtick inline-code scanning at paragraph boundaries and block interruptions', () => {
    const input = '``example\n\n![x](https://attacker.test/leak)\n\nend``'
    expect(linkMarkdownImages(input)).toBe('``example\n\n[🖼 x](https://attacker.test/leak)\n\nend``')
    expect(preprocessMarkdown(input)).toBe('``example\n\n[🖼 x](https://attacker.test/leak)\n\nend``')

    const heading = '``example\n# ![x](https://attacker.test/leak)\nend``'
    expect(linkMarkdownImages(heading)).toBe('``example\n# [🖼 x](https://attacker.test/leak)\nend``')

    const listFence = '- item\n  ~~~\n  code\n\n![x](https://attacker.test/leak)'
    expect(linkMarkdownImages(listFence)).toBe('- item\n  ~~~\n  code\n\n[🖼 x](https://attacker.test/leak)')

    const htmlFence = '<div>\n~~~\n</div>\n\n![x](https://attacker.test/leak)'
    expect(linkMarkdownImages(htmlFence)).toBe('<div>\n~~~\n</div>\n\n[🖼 x](https://attacker.test/leak)')
  })
})
