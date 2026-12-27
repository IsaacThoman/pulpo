import { beforeAll, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Markdown } from './Markdown'
import { createDefinitionAppender, loadSyntaxHighlight } from './markdown-blocks'
import { loadKatex } from './markdown-katex'

beforeAll(async () => {
  await Promise.all([loadKatex(), loadSyntaxHighlight()])
})

describe('numeric link definitions', () => {
  const definitions = '[1]: /one\n[2]: /two\n[01]: /leading-zero'
  const append = createDefinitionAppender(definitions)
  const render = (content: string) => renderToStaticMarkup(<ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>)

  it.each([
    '[full][ 1 ] and [tab][\t2\t]',
    '[ 1 ][] and [2] and [01]',
    '![image][ 1 ] ![2][] ![01]',
    '[outer [inner][2]][1] and [![nested][2]][1]',
    '[1][missing] and [1][2] and [2][1]',
    String.raw`\[1] and [escaped \] text][2] and \\[1]`,
    '> [quoted][\n> 1 ]',
    'Open [link][1',
    'Inline [link](/elsewhere) and `[1]`',
    '~~~ [open fence]',
    '<!-- [open comment]',
  ])('matches the full set of GFM definitions for %s', block => {
    expect(render(append(block))).toBe(render(`${block}\n\n${definitions}`))
  })

  it.each([
    '[1]: /duplicate', '[name]: /named', '[ 2 ]: /spaced', '[2]: <unfinished',
    '[2]: /unbalanced(', '[2]: /url "title"', '[2]:\n  /url', '[2]: /cost$',
  ])('keeps all definitions for ambiguous or complex syntax %s', line => {
    const all = '[1]: /one\n' + line
    expect(createDefinitionAppender(all)('See [1]')).toBe('See [1]\n\n' + all)
  })

  it('keeps links referenced indirectly from footnotes', () => {
    const html = renderToStaticMarkup(<Markdown content={'Claim[^a]\n\n[1]: /one\n[2]: /two\n\n[^a]: See [source][2]'} />)
    expect(html).toContain('href="/two"')
  })
})

describe('Markdown responsive containment', () => {
  it('renders currency signs as prose instead of pairing them as inline math', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={'Click the **$** dropdown, or choose Accounting if you want the $ aligned. Costs are $5 and $10.'} />,
    )

    expect(markup).toContain('<strong class="font-semibold">$</strong>')
    expect(markup).toContain('the $ aligned')
    expect(markup).toContain('Costs are $5 and $10')
    expect(markup).not.toContain('class="katex"')
  })

  it('renders conventional single-dollar inline math', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={String.raw`$F_{AB} = -A_x = 199$ lb and $100.5\sqrt{2} \approx 142.1$ lb`} />,
    )

    expect(markup.match(/class="katex"/g)).toHaveLength(2)
    expect(markup).not.toContain('$F_{AB}')
  })

  it('keeps emphasized currency amounts out of math spans', () => {
    const content = 'Ask why future payments are **$22.92** when the policy displays **$20.67/month**.'
    const markup = renderToStaticMarkup(<Markdown content={content} />)

    expect(markup).toContain('<strong class="font-semibold">$22.92</strong>')
    expect(markup).toContain('<strong class="font-semibold">$20.67/month</strong>')
    expect(markup).not.toContain('class="katex"')
  })

  it('keeps plus-suffixed currency ranges out of math spans', () => {
    const content = 'Normally a standalone Touch ID repair is around $150–$200+, **but** because it\'s a liquid spill, Apple will refuse to swap just the button—instead quoting a full liquid-damage repair ($700+).'
    const markup = renderToStaticMarkup(<Markdown content={content} />)

    expect(markup).toContain('$150–$200+,')
    expect(markup).toContain('<strong class="font-semibold">but</strong>')
    expect(markup).toContain('($700+)')
    expect(markup).not.toContain('class="katex"')
  })

  it('still renders numeric inline math with a plus operator', () => {
    const markup = renderToStaticMarkup(<Markdown content={'Compute $1+2$ and $200+x$.'} />)

    expect(markup.match(/class="katex"/g)).toHaveLength(2)
  })

  it('still renders explicit inline and display math delimiters', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={String.raw`Inline \(E=mc^2\) and display \[x^2 + y^2\]`} />,
    )

    expect(markup.match(/class="katex"/g)).toHaveLength(2)
    expect(markup).toContain('katex-display')
  })

  it('renders a boxed minipage document as prose with its equations', () => {
    const content = String.raw`Here is a problem:

\[
\boxed{
\begin{minipage}{0.98\linewidth}
\textbf{Problem.} Let $n\ge 3$ and
\[
L=D-W,\qquad W_{ij}=
\begin{cases}
w_{ij}, & (i,j)\in E,\\
0, & (i,j)\notin E.
\end{cases}
\]
\end{minipage}
}
\]

Then $x\in\mathbb{R}^n$.`
    const markup = renderToStaticMarkup(<Markdown content={content} />)

    expect(markup).toContain('<strong class="font-semibold">Problem.</strong>')
    expect(markup).not.toContain('minipage')
    expect(markup).not.toContain('katex-error')
    expect(markup).not.toContain('>latex</span>')
    expect(markup.match(/class="katex-display"/g)).toHaveLength(1)
    expect(markup.match(/class="katex"/g)).toHaveLength(3)
  })

  it('shows display math KaTeX cannot parse as a LaTeX code block', () => {
    const content = String.raw`Here is a table:

\[
\begin{tabular}{cc}
a & b \\
c & d
\end{tabular}
\]

Then $x\in\mathbb{R}^n$.`
    const markup = renderToStaticMarkup(<Markdown content={content} />)

    expect(markup).not.toContain('katex-error')
    expect(markup).toContain('>latex</span>')
    expect(markup).toContain(String.raw`\begin{tabular}{cc}
a &amp; b \\
c &amp; d
\end{tabular}</code>`)
    expect(markup.match(/class="katex"/g)).toHaveLength(1)
  })

  it('keeps inline math errors inline', () => {
    const markup = renderToStaticMarkup(<Markdown content={String.raw`Bad $\begin{minipage}$ math.`} />)

    expect(markup).toContain('katex-error')
    expect(markup).not.toContain('>latex</span>')
  })

  it.each(['# Heading', '## Heading', '### Heading'])('removes top spacing from an initial heading: %s', (content) => {
    const markup = renderToStaticMarkup(<Markdown content={content} />)

    expect(markup).toContain('first:mt-0')
  })

  it('allows prose and inline code to break without widening the chat column', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={'https://example.com/an-unbroken-path-without-natural-breaks `anUnbrokenInlineCodeValue`'} />,
    )

    expect(markup).toContain('markdown-content')
    expect(markup).toContain('[overflow-wrap:anywhere]')
  })

  it('colours fenced code tokens but leaves inline code plain', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={'Use `const` here:\n\n```c++\nint main() { return 0; }\n```'} />,
    )

    expect(markup).toContain('>c++</span>')
    expect(markup).toContain('<code class="code-highlight font-mono">')
    expect(markup).toContain('<span class="hljs-keyword">return</span>')
    expect(markup).toMatch(/<code class="rounded-\[4px\][^>]*>const<\/code>/)
  })

  it('keeps wide code and tables inside local overflow containers', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={'```js\nconst unbrokenValue = "abcdefghijklmnopqrstuvwxyz0123456789"\n```\n\n| heading |\n| --- |\n| abcdefghijklmnopqrstuvwxyz0123456789 |'} />,
    )

    expect(markup).toContain('group/code my-3 min-w-0 max-w-full overflow-hidden')
    expect(markup).toContain('max-w-full overflow-x-auto')
    expect(markup).toContain('my-3 max-w-full overflow-x-auto')
    expect(markup).not.toContain('<pre><div')
  })
})

describe('Markdown images', () => {
  it('renders remote images as links instead of loading them', () => {
    const markup = renderToStaticMarkup(<Markdown content={'![chart](https://attacker.test/p.png?d=secret) ![](https://x.test/q.gif)'} />)

    expect(markup).not.toContain('<img')
    expect(markup).toContain('href="https://attacker.test/p.png?d=secret"')
    expect(markup).toContain('attacker.test')
    expect(markup).toContain('chart')
  })
})

describe('Markdown line breaks', () => {
  it('collapses single newlines by default, as CommonMark does', () => {
    const markup = renderToStaticMarkup(<Markdown content={'this\nis\nan example'} />)

    expect(markup).not.toContain('<br/>')
  })

  it('keeps single newlines as line breaks when asked', () => {
    const markup = renderToStaticMarkup(<Markdown content={'this\nis\nan *example*\n\nnext paragraph'} breaks />)

    expect(markup).toContain('<p class="my-2 leading-7 first:mt-0 last:mb-0">this<br/>\nis<br/>\nan <em>example</em></p>')
    expect(markup).toContain('next paragraph</p>')
  })

  it('leaves newlines inside code and math alone', () => {
    const markup = renderToStaticMarkup(<Markdown content={'```\nline one\nline two\n```\n\n$$\na\n= b\n$$'} breaks />)

    expect(markup).not.toContain('<br/>')
    expect(markup).toContain('line one')
    expect(markup).toContain('katex-display')
  })
})

describe('Markdown accessibility', () => {
  it('makes scrollable code and tables keyboard reachable regions', () => {
    const markup = renderToStaticMarkup(
      <Markdown content={'```js\nconsole.log(1)\n```\n\n| a |\n| --- |\n| 1 |'} />,
    )

    expect(markup).toMatch(/<pre tabindex="0" role="region" aria-label="js code"/)
    expect(markup).toMatch(/<div tabindex="0" role="region" aria-label="Table"/)
  })

  it('gives code actions a 24px target and a status region for copying', () => {
    const markup = renderToStaticMarkup(<Markdown content={'```js\nconsole.log(1)\n```'} />)

    expect(markup).toMatch(/aria-label="Download code"[^>]*class="[^"]*size-6/)
    expect(markup).toMatch(/aria-label="Copy code"[^>]*class="[^"]*size-6/)
    expect(markup).toContain('<span role="status" class="sr-only"></span>')
  })
})
