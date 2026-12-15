export type CodeTokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment'
export interface CodeToken { kind: CodeTokenKind; text: string }

interface Grammar {
  keywords: Set<string>
  caseInsensitive?: boolean
  lineComments: string[]
  /** Line comments that only start at the beginning of a word, as `#` in shells. */
  wordStartLineComments?: boolean
  blockComment?: [string, string]
  /** Quotes that delimit strings on one line. */
  quotes: string[]
  /** Delimiters of strings that may span lines. */
  multilineStrings?: string[]
  /** `'` delimits one character, so `'a` (a Rust lifetime) is not a string. */
  characterLiterals?: boolean
}

/** Beyond this, a block renders as plain text: highlighting it would cost more than it helps. */
const MAX_HIGHLIGHTED_LENGTH = 20_000

const words = (list: string) => new Set(list.split(' '))
const C_COMMENTS = { lineComments: ['//'], blockComment: ['/*', '*/'] as [string, string] }
const SCRIPT_KEYWORDS = 'async await break case catch class const continue debugger default delete do else export extends false finally for from function if import in instanceof let new null of return static super switch this throw true try typeof undefined var void while with yield'

const javascript: Grammar = { ...C_COMMENTS, keywords: words(SCRIPT_KEYWORDS), quotes: ['"', "'"], multilineStrings: ['`'] }
const typescript: Grammar = { ...javascript, keywords: words(`${SCRIPT_KEYWORDS} abstract as declare enum implements interface keyof namespace private protected public readonly satisfies type`) }
const python: Grammar = {
  keywords: words('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda match case nonlocal not or pass raise return try while with yield self'),
  lineComments: ['#'], quotes: ['"', "'"], multilineStrings: ['"""', "'''"],
}
const shell: Grammar = {
  keywords: words('if then else elif fi for while until do done case esac in function return local export readonly declare unset shift exit break continue echo source'),
  lineComments: ['#'], wordStartLineComments: true, quotes: ['"', "'"],
}
const cLike = (keywords: string): Grammar => ({ ...C_COMMENTS, keywords: words(keywords), quotes: ['"'], characterLiterals: true })
const c = cLike('auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while bool true false NULL nullptr')
const cpp = cLike('auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false float for friend if inline int long namespace new noexcept nullptr operator private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while')
const java = cLike('abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new null package private protected public return short static super switch synchronized this throw throws true false try var void volatile while record')
const csharp = cLike('abstract as async await base bool break byte case catch char class const continue decimal default delegate do double else enum event false finally float for foreach if in int interface internal is long namespace new null object out override private protected public readonly ref return sealed short static string struct switch this throw true try typeof uint ulong using var virtual void while')
const kotlin: Grammar = { ...cLike('as break class continue do else false for fun if in interface is null object package return super this throw true try typealias val var when while by companion data enum import init internal lateinit open override private protected public sealed suspend'), multilineStrings: ['"""'] }
const swift: Grammar = { ...C_COMMENTS, keywords: words('as associatedtype break case catch class continue default defer do else enum extension false fileprivate for func guard if import in init inout internal is let nil open operator private protocol public repeat return self Self static struct subscript super switch throw throws true try typealias var where while async await'), quotes: ['"'], multilineStrings: ['"""'] }
const go: Grammar = { ...C_COMMENTS, keywords: words('break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var'), quotes: ['"'], multilineStrings: ['`'], characterLiterals: true }
const rust = cLike('as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while')
const ruby: Grammar = { keywords: words('begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require attr_accessor'), lineComments: ['#'], quotes: ['"', "'"] }
const php: Grammar = { ...C_COMMENTS, lineComments: ['//', '#'], keywords: words('abstract and array as break case catch class clone const continue declare default do echo else elseif empty extends final finally fn for foreach function global if implements include interface isset match namespace new null private protected public require return static switch throw trait try use var while yield true false'), quotes: ['"', "'"] }
const sql: Grammar = {
  keywords: words('select from where and or not insert into values update set delete create table alter drop index view join left right inner outer full on as group by order having limit offset union all distinct case when then else end is null like in between exists primary key foreign references default with returning asc desc count sum avg min max'),
  caseInsensitive: true, lineComments: ['--'], blockComment: ['/*', '*/'], quotes: ["'", '"'],
}
const json: Grammar = { keywords: words('true false null'), lineComments: [], quotes: ['"'] }
// Quotes only open a YAML string at the start of a value, so an apostrophe in plain text stays plain.
const yaml: Grammar = { keywords: words('true false null yes no'), lineComments: ['#'], wordStartLineComments: true, quotes: [] }
const css: Grammar = { keywords: words('important'), lineComments: [], blockComment: ['/*', '*/'], quotes: ['"', "'"] }

const GRAMMARS: Record<string, Grammar> = {
  js: javascript, javascript, jsx: javascript, mjs: javascript, cjs: javascript,
  ts: typescript, typescript, tsx: typescript,
  py: python, python, python3: python,
  sh: shell, bash: shell, zsh: shell, shell, console: shell,
  c, h: c, cpp, 'c++': cpp, cc: cpp, hpp: cpp,
  java, cs: csharp, csharp, kt: kotlin, kotlin, kts: kotlin, swift, go, golang: go, rs: rust, rust,
  rb: ruby, ruby, php, sql, json, jsonc: json, yaml, yml: yaml, css, scss: css,
}

const NUMBER_STICKY = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)[a-zA-Z]*/y
const WORD_STICKY = /[A-Za-z_$][\w$]*\??/y
const CHARACTER_LITERAL_STICKY = /'(?:\\(?:u\{[\da-fA-F]{1,6}\}|x[\da-fA-F]{2}|[0-7]{1,3}|.)|[^'\\\n])'/y

function endOfString(code: string, start: number, quote: string, multiline: boolean): number {
  for (let cursor = start + quote.length; cursor < code.length; cursor += 1) {
    const character = code[cursor]
    if (character === '\\') {
      cursor += 1
      continue
    }
    if (!multiline && character === '\n') return cursor
    if (code.startsWith(quote, cursor)) return cursor + quote.length
  }
  return code.length
}

/**
 * Splits code into comments, strings, numbers and keywords for a few common languages. Anything
 * this cannot read (another language, or a block too long to be worth it) is one plain token.
 */
export function highlightCode(code: string, language: string): CodeToken[] {
  const grammar = GRAMMARS[language.toLowerCase()]
  if (!grammar || code.length > MAX_HIGHLIGHTED_LENGTH) return [{ kind: 'plain', text: code }]
  const tokens: CodeToken[] = []
  let plainStart = 0
  const push = (kind: CodeTokenKind, start: number, end: number) => {
    if (start > plainStart) tokens.push({ kind: 'plain', text: code.slice(plainStart, start) })
    tokens.push({ kind, text: code.slice(start, end) })
    plainStart = end
  }
  let index = 0
  while (index < code.length) {
    const character = code[index]!
    const previous = code[index - 1]
    const atWordStart = index === 0 || /\s/.test(previous!)
    const lineComment = grammar.lineComments.find((marker) => code.startsWith(marker, index))
    if (lineComment && (!grammar.wordStartLineComments || atWordStart)) {
      const newline = code.indexOf('\n', index)
      const end = newline === -1 ? code.length : newline
      push('comment', index, end)
      index = end
      continue
    }
    if (grammar.blockComment && code.startsWith(grammar.blockComment[0], index)) {
      const close = code.indexOf(grammar.blockComment[1], index + grammar.blockComment[0].length)
      const end = close === -1 ? code.length : close + grammar.blockComment[1].length
      push('comment', index, end)
      index = end
      continue
    }
    const multiline = grammar.multilineStrings?.find((quote) => code.startsWith(quote, index))
    if (multiline) {
      const end = endOfString(code, index, multiline, true)
      push('string', index, end)
      index = end
      continue
    }
    if (character === "'" && grammar.characterLiterals) {
      CHARACTER_LITERAL_STICKY.lastIndex = index
      const literal = CHARACTER_LITERAL_STICKY.exec(code)
      if (literal) {
        push('string', index, index + literal[0].length)
        index += literal[0].length
      } else index += 1
      continue
    }
    if (grammar.quotes.includes(character)) {
      const end = endOfString(code, index, character, false)
      push('string', index, end)
      index = end
      continue
    }
    if (/[A-Za-z_$]/.test(character)) {
      WORD_STICKY.lastIndex = index
      const word = WORD_STICKY.exec(code)![0]
      const bare = word.endsWith('?') && !grammar.keywords.has(word) ? word.slice(0, -1) : word
      if (grammar.keywords.has(grammar.caseInsensitive ? bare.toLowerCase() : bare)) push('keyword', index, index + bare.length)
      index += bare.length
      continue
    }
    if (/\d/.test(character) && !(previous && /[\w$.]/.test(previous))) {
      NUMBER_STICKY.lastIndex = index
      const number = NUMBER_STICKY.exec(code)![0]
      push('number', index, index + number.length)
      index += number.length
      continue
    }
    index += 1
  }
  if (plainStart < code.length) tokens.push({ kind: 'plain', text: code.slice(plainStart) })
  return tokens
}

/**
 * Code still streaming in, cut into runs of `lines` whole lines so that only the last run changes as
 * code arrives: highlighting each run on its own redoes the last run alone. Every run but the last
 * keeps its closing newline, so the runs join back into the code. Too long to highlight, it stays
 * whole, as `highlightCode` would leave it plain.
 */
export function streamingCodeChunks(code: string, lines: number): string[] {
  if (code.length > MAX_HIGHLIGHTED_LENGTH) return [code]
  const chunks: string[] = []
  let start = 0
  let count = 0
  for (let index = code.indexOf('\n'); index !== -1; index = code.indexOf('\n', index + 1)) {
    count += 1
    if (count < lines) continue
    chunks.push(code.slice(start, index + 1))
    start = index + 1
    count = 0
  }
  chunks.push(code.slice(start))
  return chunks
}
