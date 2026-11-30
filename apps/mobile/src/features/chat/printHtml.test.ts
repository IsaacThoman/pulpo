import { describe, expect, it } from 'vitest'
import { printableMarkdownHtml } from './printHtml'

const body = (markdown: string) => {
  const html = printableMarkdownHtml(markdown)
  return html.slice(html.indexOf('<main>') + '<main>'.length, html.indexOf('</main>')).trim()
}

describe('printableMarkdownHtml', () => {
  it('formats Markdown blocks for paper', () => {
    const html = body('# Plan\n\nSome **bold** and `code`.\n\n- one\n- two\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```ts\nconst a = 1 < 2\n```')
    expect(html).toContain('<h1>Plan</h1>')
    expect(html).toContain('<strong>bold</strong>')
    expect(html).toContain('<code>code</code>')
    expect(html).toContain('<li>one</li>')
    expect(html).toContain('<th>A</th>')
    expect(html).toContain('<pre><code class="language-ts">const a = 1 &lt; 2\n</code></pre>')
  })

  it('prints only the message, with no header above it', () => {
    const html = printableMarkdownHtml('Hi')
    expect(html).not.toContain('<header')
    expect(html).toMatch(/<body>\s*<main>\s*<p>Hi<\/p>\s*<\/main>/)
  })

  it('prints raw HTML as text instead of markup', () => {
    const html = body('<script>alert(1)</script>\n\nInline <b onclick="x()">tag</b>')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<b ')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })

  it('never loads remote content: images become links and the page forbids fetches', () => {
    const html = printableMarkdownHtml('![chart](https://example.com/c.png?d=secret)')
    expect(html).not.toContain('<img')
    expect(html).toContain("default-src 'none'")
  })

  it('prints a link address after text that hides it, and drops unsafe links', () => {
    expect(body('[docs](https://example.com/docs)')).toBe('<p><a href="https://example.com/docs">docs</a> <span class="href">(https://example.com/docs)</span></p>')
    expect(body('<https://example.com>')).toBe('<p><a href="https://example.com/">https://example.com</a></p>')
    expect(body('[click](javascript:alert(1))')).toBe('<p>click</p>')
  })

  it('renders math as MathML and keeps currency as text', () => {
    const inline = body('Euler: $e^{i\\pi} + 1 = 0$ costs $5.')
    expect(inline).toContain('<math')
    expect(inline).toContain('costs $5.')
    const display = body('\\[\n\\int_0^1 x\\,dx = \\tfrac12\n\\]')
    expect(display).toContain('<div class="math"><span class="katex"><math')
    expect(display).toContain('display="block"')
  })

  it('leaves dollar signs inside code alone', () => {
    expect(body('Run `echo $HOME $PATH`')).toBe('<p>Run <code>echo $HOME $PATH</code></p>')
  })
})
