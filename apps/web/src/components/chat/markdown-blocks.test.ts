import { describe, expect, it } from 'vitest'
import { hasMathSyntax, isPlainTextMarkdown, splitMarkdownBlocks, splitMarkdownDefinitions } from './markdown-blocks'

function allBlocks(markdown: string): string[] {
  const { stableBlocks, tail } = splitMarkdownBlocks(markdown)
  return tail ? [...stableBlocks, tail] : stableBlocks
}

describe('splitMarkdownBlocks', () => {
  it('splits paragraphs, headings, and tables into independent top-level blocks', () => {
    const markdown = [
      '# Title',
      '',
      'First paragraph.',
      '',
      '| A | B |',
      '| - | - |',
      '| 1 | 2 |',
      '',
      'Trailing paragraph',
    ].join('\n')

    expect(allBlocks(markdown)).toEqual([
      '# Title',
      'First paragraph.',
      '| A | B |\n| - | - |\n| 1 | 2 |',
      'Trailing paragraph',
    ])
  })

  it('keeps blank lines inside fenced code blocks (backticks and tildes) intact', () => {
    const markdown = [
      'Intro',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      '~~~py',
      'x = 1',
      '',
      'y = 2',
      '~~~',
      '',
      'Outro',
    ].join('\n')

    expect(allBlocks(markdown)).toEqual([
      'Intro',
      '```ts\nconst a = 1\n\nconst b = 2\n```',
      '~~~py\nx = 1\n\ny = 2\n~~~',
      'Outro',
    ])
  })

  it('keeps an open streaming code fence as a single trailing block', () => {
    const markdown = 'Done paragraph\n\n```js\nfunction demo() {\n\n  return 1'
    expect(splitMarkdownBlocks(markdown)).toEqual({
      stableBlocks: ['Done paragraph'],
      tail: '```js\nfunction demo() {\n\n  return 1',
      definitions: '',
    })
  })

  it('keeps multi-line $$ and nested \\[...\\] display math intact across blank lines', () => {
    const dollarMath = 'Before\n\n$$\na = 1\n\nb = 2\n$$\n\nAfter'
    expect(allBlocks(dollarMath)).toEqual([
      'Before',
      '$$\na = 1\n\nb = 2\n$$',
      'After',
    ])

    const nestedBracketMath = 'Problem:\n\n\\[\n\\boxed{\n\\[\nx = 1\n\\]\n}\n\\]\n\nEnd'
    expect(allBlocks(nestedBracketMath)).toEqual([
      'Problem:',
      '\\[\n\\boxed{\n\\[\nx = 1\n\\]\n}\n\\]',
      'End',
    ])
  })

  it('keeps loose lists and indented list continuations in one block', () => {
    const loose = 'Intro\n\n1. First item\n\n   Continuation\n\n2. Second item\n\nAfter list'
    expect(allBlocks(loose)).toEqual([
      'Intro',
      '1. First item\n\n   Continuation\n\n2. Second item',
      'After list',
    ])
  })

  it('keeps indented code blocks intact across blank lines', () => {
    const indented = 'Intro\n\n    first line\n\n    second line\n\nAfter code'
    expect(allBlocks(indented)).toEqual([
      'Intro',
      '    first line\n\n    second line',
      'After code',
    ])
  })

  it('tracks lists starting immediately after a paragraph without a blank line', () => {
    const listAfterHeading = 'Steps:\n1. First\n\n1. Second\n\nDone'
    expect(allBlocks(listAfterHeading)).toEqual([
      'Steps:\n1. First\n\n1. Second',
      'Done',
    ])
  })

  it('preserves block splitting while extracting reference link and footnote definitions', () => {
    const withFootnote = 'Claim[^1]\n\n[^1]: Source\n\nTail'
    const footnoteSplit = splitMarkdownBlocks(withFootnote)
    expect(footnoteSplit.stableBlocks).toEqual(['Claim[^1]'])
    expect(footnoteSplit.tail).toBe('Tail')
    expect(footnoteSplit.definitions).toBe('[^1]: Source')
    expect(splitMarkdownDefinitions(footnoteSplit.definitions)).toEqual({
      linkDefinitions: '',
      footnoteDefinitions: '[^1]: Source',
    })

    const withRefLink = 'See [docs][ref]\n\n[ref]: https://example.com\n\nTail'
    const refSplit = splitMarkdownBlocks(withRefLink)
    expect(refSplit.stableBlocks).toEqual(['See [docs][ref]'])
    expect(refSplit.tail).toBe('Tail')
    expect(refSplit.definitions).toBe('[ref]: https://example.com')
    expect(splitMarkdownDefinitions(refSplit.definitions)).toEqual({
      linkDefinitions: '[ref]: https://example.com',
      footnoteDefinitions: '',
    })

    const compactRefLink = 'See [docs][ref]\n\n[ref]:https://example.com'
    expect(splitMarkdownBlocks(compactRefLink).definitions).toBe('[ref]:https://example.com')
  })
})

describe('hasMathSyntax and isPlainTextMarkdown', () => {
  it('detects math delimiters quickly', () => {
    expect(hasMathSyntax('Just normal prose with numbers 123.')).toBe(false)
    expect(hasMathSyntax('Inline $x^2$ math')).toBe(true)
    expect(hasMathSyntax('Display \\[x\\]')).toBe(true)
    expect(hasMathSyntax('Inline \\(x\\)')).toBe(true)
  })

  it('identifies plain text safely without false positives on markdown syntax', () => {
    expect(isPlainTextMarkdown('Hello world!\nHow are you?\n\nThanks.')).toBe(true)
    expect(isPlainTextMarkdown('![image](https://example.com/a.png)')).toBe(false)
    expect(isPlainTextMarkdown('Bold **text**')).toBe(false)
    expect(isPlainTextMarkdown('- list item')).toBe(false)
    expect(isPlainTextMarkdown('1. ordered item')).toBe(false)
    expect(isPlainTextMarkdown('Visit https://example.com')).toBe(false)
    expect(isPlainTextMarkdown('Code `const x = 1`')).toBe(false)
  })
})
