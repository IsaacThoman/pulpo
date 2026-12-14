import { describe, expect, it } from 'vitest'
import { renderableStreamingMarkdown, streamingMarkdownBlocks } from './streamingMarkdown'

describe('renderable streaming markdown', () => {
  it('leaves finished text alone', () => {
    const text = 'Some text with $x$ and a pipe | here.\n\n$$\na^2\n$$\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nDone.'
    expect(renderableStreamingMarkdown(text)).toBe(text)
  })

  it('holds back display math until it closes', () => {
    expect(renderableStreamingMarkdown('The formula:\n\n$$\nx = \\frac{-b')).toBe('The formula:\n\n')
    expect(renderableStreamingMarkdown('The formula:\n\n$$ x = \\frac{-b')).toBe('The formula:\n\n')
    expect(renderableStreamingMarkdown('The formula:\n\n$$\nx = 1\n$$\n\nThen')).toBe('The formula:\n\n$$\nx = 1\n$$\n\nThen')
    expect(renderableStreamingMarkdown('Inline $$x$$ stays.')).toBe('Inline $$x$$ stays.')
  })

  it('holds back a bracketed formula from where it opens', () => {
    expect(renderableStreamingMarkdown('So \\[ x = \\sqrt{2')).toBe('So ')
    expect(renderableStreamingMarkdown('So \\[ x \\] and \\[ y')).toBe('So \\[ x \\] and ')
    expect(renderableStreamingMarkdown('\\[\na \\\\[2pt]\nb')).toBe('')
    expect(renderableStreamingMarkdown('\\[\na \\\\[2pt]\nb\n\\]')).toBe('\\[\na \\\\[2pt]\nb\n\\]')
  })

  it('leaves alone a bracket in inline code or escaped in prose', () => {
    expect(renderableStreamingMarkdown('Use `\\[` to match a bracket.\n\nMore')).toBe('Use `\\[` to match a bracket.\n\nMore')
    expect(renderableStreamingMarkdown('Use ``a`\\[`` here, then \\[ x')).toBe('Use ``a`\\[`` here, then ')
    expect(renderableStreamingMarkdown('See \\[1] for details')).toBe('See \\[1] for details')
    expect(renderableStreamingMarkdown('So \\[\\frac{a}{b')).toBe('So ')
  })

  it('ignores math in fenced code', () => {
    const text = '```latex\n$$\n\\[\n'
    expect(renderableStreamingMarkdown(text)).toBe(text)
    expect(renderableStreamingMarkdown('```\n$$\n```\nAfter')).toBe('```\n$$\n```\nAfter')
  })

  it('holds back a table until its separator row arrives', () => {
    expect(renderableStreamingMarkdown('Results:\n\n| a | b |')).toBe('Results:\n\n')
    expect(renderableStreamingMarkdown('Results:\n\n| a | b |\n|--')).toBe('Results:\n\n')
    expect(renderableStreamingMarkdown('Results:\n\n| a | b |\n|---|---|\n')).toBe('Results:\n\n| a | b |\n|---|---|\n')
  })

  it('holds back a table row still arriving', () => {
    expect(renderableStreamingMarkdown('| a | b |\n|---|---|\n| 1 | 2 |\n| 3 |')).toBe('| a | b |\n|---|---|\n| 1 | 2 |\n')
    expect(renderableStreamingMarkdown('| a | b |\n|---|---|\n| 1 | 2')).toBe('| a | b |\n|---|---|\n')
  })

  it('leaves a table that a blank line has ended', () => {
    expect(renderableStreamingMarkdown('| a | b |\n\n')).toBe('| a | b |\n\n')
  })

  it('cuts pending math before looking for a pending table', () => {
    expect(renderableStreamingMarkdown('| a | b |\n$$\nx')).toBe('')
  })
})

describe('streaming markdown blocks', () => {
  it('cuts a reply into blocks that join back into it', () => {
    const text = '# Title\n\nFirst paragraph.\n\n- one\n- two\n\nLast'
    const blocks = streamingMarkdownBlocks(text)
    expect(blocks.map((block) => block.text)).toEqual(['# Title\n\n', 'First paragraph.\n\n', '- one\n- two\n\n', 'Last'])
    expect(blocks.map((block) => block.text).join('')).toBe(text)
    expect(blocks.map((block) => block.offset)).toEqual([0, 9, 27, 40])
  })

  it('keeps finished blocks unchanged as the reply grows', () => {
    const before = streamingMarkdownBlocks('Intro\n\nSecond')
    const after = streamingMarkdownBlocks('Intro\n\nSecond paragraph\n\nThird')
    expect(after[0]).toEqual(before[0])
    expect(after[1]!.offset).toBe(before[1]!.offset)
  })

  it('starts the first block at the beginning', () => {
    expect(streamingMarkdownBlocks('\n\nIntro\n\nNext')[0]).toEqual({ offset: 0, text: '\n\nIntro\n\n' })
  })

  it('keeps open code fences and display math in one block', () => {
    expect(streamingMarkdownBlocks('Intro\n\n```py\nx = 1\n\ny = 2').map((block) => block.text)).toEqual(['Intro\n\n', '```py\nx = 1\n\ny = 2'])
    expect(streamingMarkdownBlocks('Intro\n\n$$\na\n\nb').map((block) => block.text)).toEqual(['Intro\n\n', '$$\na\n\nb'])
  })

  it('is one block when there is nothing to split', () => {
    expect(streamingMarkdownBlocks('Just one paragraph')).toEqual([{ offset: 0, text: 'Just one paragraph' }])
    expect(streamingMarkdownBlocks('')).toEqual([{ offset: 0, text: '' }])
  })

  it('gives every block the reference link definitions', () => {
    const blocks = streamingMarkdownBlocks('See [docs][1].\n\nMore text\n\n[1]: https://example.com')
    expect(blocks[0]!.text).toBe('See [docs][1].\n\n[1]: https://example.com')
    expect(blocks.at(-1)!.text).toContain('[1]: https://example.com')
    expect(blocks.filter((block) => block.text.split('[1]: https://example.com').length > 2)).toEqual([])
  })

  it('keeps footnote definitions where they are written', () => {
    const text = 'Claim.[^1]\n\n[^1]: Source.\n\nNext'
    expect(streamingMarkdownBlocks(text).map((block) => block.text).join('')).toBe(text)
  })
})
