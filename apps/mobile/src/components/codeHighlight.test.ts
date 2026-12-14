import { describe, expect, it } from 'vitest'
import { highlightCode, streamingCodeChunks, type CodeToken } from './codeHighlight'

const marked = (tokens: CodeToken[]) => tokens.filter((token) => token.kind !== 'plain').map((token) => `${token.kind}:${token.text}`)

describe('highlighting code', () => {
  it('keeps the text intact', () => {
    const code = 'const total = items.reduce((sum, item) => sum + item.price, 0) // sum\n/* done */'
    expect(highlightCode(code, 'ts').map((token) => token.text).join('')).toBe(code)
  })

  it('marks keywords, strings, numbers and comments', () => {
    expect(marked(highlightCode('const name = "Pulpo" // greet\nreturn 0x1F + 2.5e3', 'js'))).toEqual([
      'keyword:const', 'string:"Pulpo"', 'comment:// greet', 'keyword:return', 'number:0x1F', 'number:2.5e3',
    ])
  })

  it('does not take numbers out of names or keywords out of longer words', () => {
    expect(marked(highlightCode('let v2 = constant + x1', 'js'))).toEqual(['keyword:let'])
  })

  it('ends one-line strings at the end of the line, and lets multiline strings run on', () => {
    expect(marked(highlightCode('x = "open\ny = 1', 'python'))).toEqual(['string:"open', 'number:1'])
    expect(marked(highlightCode('doc = """a\nb"""\npass', 'python'))).toEqual(['string:"""a\nb"""', 'keyword:pass'])
    expect(marked(highlightCode('const s = `a ${b}\nc`', 'ts'))).toEqual(['keyword:const', 'string:`a ${b}\nc`'])
  })

  it('reads escapes inside strings', () => {
    expect(marked(highlightCode(String.raw`s = 'it\'s' # note`, 'python'))).toEqual([String.raw`string:'it\'s'`, 'comment:# note'])
  })

  it('tells character literals from Rust lifetimes', () => {
    expect(marked(highlightCode("fn f<'a>(x: &'a str) -> char { 'x' }", 'rust'))).toEqual(['keyword:fn', "string:'x'"])
  })

  it('starts shell comments only at a word', () => {
    expect(marked(highlightCode('echo ${#items} # count', 'bash'))).toEqual(['keyword:echo', 'comment:# count'])
  })

  it('matches SQL keywords in any case', () => {
    expect(marked(highlightCode("SELECT name FROM users WHERE id = 'a' -- one", 'sql'))).toEqual([
      'keyword:SELECT', 'keyword:FROM', 'keyword:WHERE', "string:'a'", 'comment:-- one',
    ])
  })

  it('leaves unknown languages and very long blocks plain', () => {
    expect(marked(highlightCode('def f(): pass', 'Python'))).toEqual(['keyword:def', 'keyword:pass'])
    expect(highlightCode('def f(): pass', 'brainfuck')).toEqual([{ kind: 'plain', text: 'def f(): pass' }])
    expect(highlightCode('const x = 1', '')).toEqual([{ kind: 'plain', text: 'const x = 1' }])
    const long = 'x'.repeat(20_001)
    expect(highlightCode(long, 'js')).toEqual([{ kind: 'plain', text: long }])
  })
})

describe('streaming code chunks', () => {
  it('cuts code into runs of whole lines that join back into it', () => {
    const code = 'a\nb\nc\nd\ne'
    expect(streamingCodeChunks(code, 2)).toEqual(['a\nb\n', 'c\nd\n', 'e'])
    expect(streamingCodeChunks(code, 2).join('')).toBe(code)
  })

  it('keeps earlier runs unchanged as code arrives', () => {
    const before = streamingCodeChunks('a\nb\nc', 2)
    const after = streamingCodeChunks('a\nb\nc\nd\ne', 2)
    expect(after[0]).toBe(before[0])
  })

  it('leaves an empty last run when the code ends a run', () => {
    expect(streamingCodeChunks('a\nb\n', 2)).toEqual(['a\nb\n', ''])
    expect(streamingCodeChunks('', 2)).toEqual([''])
  })

  it('keeps code too long to highlight whole', () => {
    const code = 'x\n'.repeat(10_001)
    expect(streamingCodeChunks(code, 2)).toEqual([code])
  })
})
