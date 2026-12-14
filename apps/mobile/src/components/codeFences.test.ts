import { describe, expect, it } from 'vitest'
import { linkDefinitions, splitCodeFences } from './codeFences'

describe('splitting fenced code out of a reply', () => {
  it('leaves Markdown without fences as one part', () => {
    expect(splitCodeFences('Just **text**.', false)).toEqual([{ kind: 'markdown', text: 'Just **text**.' }])
    expect(splitCodeFences('  \n', false)).toEqual([])
  })

  it('splits code between the Markdown around it, with its language', () => {
    expect(splitCodeFences('Run this:\n\n```python title="a.py"\nprint(1)\n\nprint(2)\n```\n\nDone.', false)).toEqual([
      { kind: 'markdown', text: 'Run this:\n' },
      { kind: 'code', language: 'python', code: 'print(1)\n\nprint(2)', closed: true },
      { kind: 'markdown', text: '\nDone.' },
    ])
  })

  it('matches closing fences by character and length, and accepts tildes', () => {
    expect(splitCodeFences('````md\n```js\nx\n```\n````', false)).toEqual([
      { kind: 'code', language: 'md', code: '```js\nx\n```', closed: true },
    ])
    expect(splitCodeFences('~~~\na\n```\n~~~', false)).toEqual([{ kind: 'code', language: '', code: 'a\n```', closed: true }])
  })

  it('removes the fence indentation from the code, as CommonMark does', () => {
    expect(splitCodeFences('- Install:\n  ```sh\n  npm i\n    --save\n  ```\n- Run', false)).toEqual([
      { kind: 'markdown', text: '- Install:' },
      { kind: 'code', language: 'sh', code: 'npm i\n  --save', closed: true },
      { kind: 'markdown', text: '- Run' },
    ])
  })

  it('keeps fences in numbered list items in the Markdown, so the numbering carries on', () => {
    const steps = '1. Install:\n\n   ```sh\n   npm i\n   ```\n\n   - then:\n   ```sh\n   ls\n   ```\n2. Run'
    expect(splitCodeFences(steps, false)).toEqual([{ kind: 'markdown', text: steps }])
    expect(splitCodeFences('1. Install:\n\n```sh\nnpm i\n```', false)).toEqual([
      { kind: 'markdown', text: '1. Install:\n' },
      { kind: 'code', language: 'sh', code: 'npm i', closed: true },
    ])
  })

  it('keeps fences in block quotes, indented code and inline code in the Markdown', () => {
    for (const markdown of ['> ```js\n> x\n> ```', '    ```\n    x\n    ```', 'Use ```inline``` here']) {
      expect(splitCodeFences(markdown, false)).toEqual([{ kind: 'markdown', text: markdown }])
    }
  })

  it('reads Windows line endings', () => {
    expect(splitCodeFences('A\r\n```js\r\nx\r\n```\r\nB', false)).toEqual([
      { kind: 'markdown', text: 'A' },
      { kind: 'code', language: 'js', code: 'x', closed: true },
      { kind: 'markdown', text: 'B' },
    ])
  })

  it('runs an unclosed fence to the end of a finished reply', () => {
    expect(splitCodeFences('A\n```js\nx\n``', false)).toEqual([
      { kind: 'markdown', text: 'A' },
      { kind: 'code', language: 'js', code: 'x\n``', closed: false },
    ])
  })

  it('holds back a fence whose info line is still streaming, then the start of its closing fence', () => {
    expect(splitCodeFences('Here:\n```pyth', true)).toEqual([{ kind: 'markdown', text: 'Here:' }])
    expect(splitCodeFences('Here:\n```python\nx = 1\n`', true)).toEqual([
      { kind: 'markdown', text: 'Here:' },
      { kind: 'code', language: 'python', code: 'x = 1', closed: false },
    ])
    expect(splitCodeFences('```python\nx = 1\n```', true)).toEqual([{ kind: 'code', language: 'python', code: 'x = 1', closed: true }])
  })

  it('finds reference link definitions but not footnotes', () => {
    expect(linkDefinitions('See [docs][1].\n\n[1]: https://example.com "Docs"\n[^2]: A footnote')).toEqual(['[1]: https://example.com "Docs"'])
  })
})
