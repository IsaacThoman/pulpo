import { describe, expect, it } from 'vitest'
import { markdownToPlainText } from './plainText'

describe('markdownToPlainText', () => {
  it('drops heading and emphasis markers', () => {
    expect(markdownToPlainText('## Summary\n\nThis is **bold**, *italic*, ~~struck~~ and `code`.')).toBe('Summary\n\nThis is bold, italic, struck and code.')
  })

  it('writes links as their label followed by the address', () => {
    expect(markdownToPlainText('See [the docs](https://example.com/docs) or <https://example.com>.')).toBe('See the docs (https://example.com/docs) or https://example.com.')
    expect(markdownToPlainText('Mail [me](mailto:a@example.com).')).toBe('Mail me (a@example.com).')
    expect(markdownToPlainText('![A chart](https://example.com/chart.png)')).toBe('A chart (https://example.com/chart.png)')
  })

  it('keeps code blocks as their code without fences', () => {
    expect(markdownToPlainText('Run this:\n\n```python\nprint("hi")\n```\n\nDone.')).toBe('Run this:\n\nprint("hi")\n\nDone.')
  })

  it('writes lists with bullets, numbers, checkboxes and nesting', () => {
    expect(markdownToPlainText('- one\n- **two**\n  1. first\n  2. second\n\n3. three\n4. four\n\n- [x] done\n- [ ] todo')).toBe(
      '• one\n• two\n  1. first\n  2. second\n\n3. three\n4. four\n\n☑ done\n☐ todo',
    )
  })

  it('writes tables as rows of cells', () => {
    expect(markdownToPlainText('| Name | Age |\n| --- | --- |\n| **Ana** | 3 |')).toBe('Name | Age\nAna | 3')
  })

  it('quotes blockquotes and decodes entities and escapes', () => {
    expect(markdownToPlainText('> Quoted *line*\n> second\n\nA \\* B &amp; C &lt;tag&gt; &#169;')).toBe('> Quoted line\n> second\n\nA * B & C <tag> ©')
  })

  it('drops rules and HTML tags but keeps line breaks', () => {
    expect(markdownToPlainText('One<br>two\n\n---\n\n<div>Three</div>')).toBe('One\ntwo\n\nThree')
  })

  it('returns plain text unchanged and empty text as empty', () => {
    expect(markdownToPlainText('Just a sentence.')).toBe('Just a sentence.')
    expect(markdownToPlainText('  \n ')).toBe('')
  })
})
