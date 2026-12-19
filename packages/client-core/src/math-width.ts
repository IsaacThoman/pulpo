// Widths are in ems of the surrounding text, close to (and on the generous side of) the KaTeX font
// metrics that native math renderers share. They decide whether a formula can stay inline, so a
// small overestimate is safe while an underestimate would clip the formula.
const SCRIPT_SCALE = 0.7
const RELATION_SPACE = 0.56
const BINARY_SPACE = 0.44
const PUNCTUATION_SPACE = 0.17
const SYMBOL = 0.6
const DELIMITER = 0.45
const MAX_ESTIMATED_LENGTH = 4000

const CHARACTER_WIDTHS: Record<string, number> = {
  '=': 0.78 + RELATION_SPACE,
  '<': 0.78 + RELATION_SPACE,
  '>': 0.78 + RELATION_SPACE,
  ':': 0.28 + RELATION_SPACE,
  '+': 0.78 + BINARY_SPACE,
  '-': 0.78 + BINARY_SPACE,
  '*': 0.5 + BINARY_SPACE,
  ',': 0.28 + PUNCTUATION_SPACE,
  ';': 0.28 + PUNCTUATION_SPACE,
  '.': 0.28,
  '!': 0.28,
  '?': 0.47,
  "'": 0.28,
  '(': 0.39,
  ')': 0.39,
  '[': 0.28,
  ']': 0.28,
  '|': 0.28,
  '/': 0.5,
  '~': 0.33,
  '&': 0,
}

const words = (list: string) => new Set(list.split(' '))
const RELATIONS = words('le leq ge geq ne neq approx equiv sim simeq cong propto in notin ni subset subseteq supset supseteq ll gg perp parallel mid models vdash prec succ preceq succeq doteq asymp')
const ARROWS = words('to rightarrow leftarrow Rightarrow Leftarrow leftrightarrow Leftrightarrow mapsto gets uparrow downarrow hookrightarrow rightharpoonup')
const LONG_ARROWS = words('implies iff impliedby longrightarrow longleftarrow Longrightarrow Longleftarrow longleftrightarrow Longleftrightarrow longmapsto')
const BINARY = words('pm mp times div cdot ast star circ bullet cup cap wedge vee land lor oplus ominus otimes odot setminus sqcup sqcap amalg')
const BIG_OPERATORS = words('sum prod coprod int iint iiint oint bigcup bigcap bigoplus bigotimes bigodot bigvee bigwedge bigsqcup')
const FUNCTIONS = words('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth log ln lg exp lim limsup liminf max min sup inf det dim ker deg gcd lcm arg Pr hom mod bmod pmod')
const DOTS = words('ldots cdots dots dotsc dotsb dotsm')
const SIZING = words('left right middle big Big bigg Bigg bigl bigr Bigl Bigr biggl biggr Biggl Biggr')
const INVISIBLE = words('displaystyle textstyle scriptstyle scriptscriptstyle limits nolimits nonumber notag not')
const ACCENTS = words('hat widehat bar overline underline vec overrightarrow overleftarrow tilde widetilde dot ddot acute grave breve check mathring underbrace overbrace')
const MATH_FONTS = words('mathrm mathbf mathit mathsf mathtt mathcal mathbb mathfrak mathscr boldsymbol bm pmb mathnormal')
const TEXT = words('text textrm textbf textit textsf texttt textnormal mbox')
const SMALL_FRACTIONS = words('frac tfrac cfrac')
const IGNORED_ARGUMENT = words('color label tag vphantom')
const COMMAND_SPACES: Record<string, number> = {
  ',': 0.17, ':': 0.22, '>': 0.22, ';': 0.28, '!': -0.17, ' ': 0.25, '\\': 0,
  quad: 1, qquad: 2, enspace: 0.5, thinspace: 0.17, medspace: 0.22, thickspace: 0.28,
}
const SYMBOL_WIDTHS: Record<string, number> = {
  infty: 1, partial: 0.56, nabla: 0.83, ell: 0.42, prime: 0.28, vdots: 0.28, ddots: 1.2,
  '{': 0.5, '}': 0.5, '|': 0.5, langle: 0.39, rangle: 0.39, lfloor: 0.45, rfloor: 0.45, lceil: 0.45, rceil: 0.45,
  backslash: 0.5, '%': 0.83, '$': 0.5, '&': 0.78, '#': 0.83, '_': 0.5,
}
const MATRIX_DELIMITERS: Record<string, number> = { pmatrix: 0.8, bmatrix: 0.6, Bmatrix: 1, vmatrix: 0.6, Vmatrix: 1, cases: 0.6 }

interface Argument { source: string; end: number }

function isSpaceCode(code: number): boolean {
  if (code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11) return true
  if (code < 0x80) return false
  return code === 0xa0
    || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a)
    || code === 0x2028
    || code === 0x2029
    || code === 0x202f
    || code === 0x205f
    || code === 0x3000
    || code === 0xfeff
}

function skipSpaces(tex: string, index: number): number {
  let cursor = index
  while (cursor < tex.length && isSpaceCode(tex.charCodeAt(cursor))) cursor += 1
  return cursor
}

/** The closing brace matching the opening one at `open`, or the end of the source. */
function closingBrace(tex: string, open: number): number {
  let depth = 0
  for (let cursor = open; cursor < tex.length; cursor += 1) {
    const character = tex[cursor]
    if (character === '\\') cursor += 1
    else if (character === '{') depth += 1
    else if (character === '}' && --depth === 0) return cursor
  }
  return tex.length
}

function readCommandName(tex: string, slash: number): string {
  let end = slash + 1
  const limit = Math.min(tex.length, slash + 41)
  while (end < limit) {
    const code = tex.charCodeAt(end)
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) end += 1
    else break
  }
  return end > slash + 1 ? tex.slice(slash + 1, end) : (tex[slash + 1] ?? '')
}

/** One argument: a braced group's contents, a command, or a single character. */
function readArgument(tex: string, index: number): Argument {
  const start = skipSpaces(tex, index)
  if (start >= tex.length) return { source: '', end: start }
  if (tex[start] === '{') {
    const close = closingBrace(tex, start)
    return { source: tex.slice(start + 1, close), end: Math.min(close + 1, tex.length) }
  }
  if (tex[start] === '\\') {
    const name = readCommandName(tex, start)
    return { source: tex.slice(start, start + 1 + name.length), end: start + 1 + name.length }
  }
  return { source: tex[start]!, end: start + 1 }
}

function readOptional(tex: string, index: number): Argument | null {
  const start = skipSpaces(tex, index)
  if (tex[start] !== '[') return null
  const close = tex.indexOf(']', start)
  if (close === -1) return null
  return { source: tex.slice(start + 1, close), end: close + 1 }
}

function textWidth(text: string): number {
  let width = 0
  for (let i = 0; i < text.length;) {
    const code = text.codePointAt(i)!
    if (isSpaceCode(code)) width += 0.25
    else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57)) width += 0.62
    else width += 0.5
    i += code > 0xffff ? 2 : 1
  }
  return width
}

function characterWidth(character: string, code: number): number {
  if (code >= 97 && code <= 122) return 0.55
  if (code >= 65 && code <= 90) return 0.75
  if (code >= 48 && code <= 57) return 0.5
  const known = CHARACTER_WIDTHS[character]
  return known !== undefined ? known : 0.75
}

function splitOutside(body: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let cursor = 0; cursor < body.length; cursor += 1) {
    const character = body[cursor]
    if (character === '{') depth += 1
    else if (character === '}') depth -= 1
    else if (depth === 0 && body.startsWith(separator, cursor)) {
      parts.push(body.slice(start, cursor))
      start = cursor + separator.length
      cursor = start - 1
    } else if (character === '\\') cursor += 1
  }
  parts.push(body.slice(start))
  return parts
}

function environmentWidth(name: string, body: string): number {
  const rows = splitOutside(body, '\\\\').map((row) => splitOutside(row, '&').map((cell) => measure(cell)))
  const columns: number[] = []
  for (const row of rows) row.forEach((width, column) => { columns[column] = Math.max(columns[column] ?? 0, width) })
  const aligned = /^(?:aligned|align\*?|alignedat|gathered|gather\*?|split)$/.test(name)
  const gap = aligned ? 0 : 1
  const width = columns.reduce((sum, column) => sum + column, 0) + Math.max(0, columns.length - 1) * gap
  const scale = name === 'smallmatrix' ? SCRIPT_SCALE : 1
  return width * scale + (MATRIX_DELIMITERS[name] ?? 0)
}

/** Width of the command at `slash`, and where measuring continues after it and its arguments. */
function commandWidth(tex: string, slash: number): { width: number; end: number } {
  const name = readCommandName(tex, slash)
  let end = slash + 1 + name.length
  const argument = () => {
    const next = readArgument(tex, end)
    end = next.end
    return next.source
  }
  const space = COMMAND_SPACES[name]
  if (space !== undefined) return { width: space, end }
  if (name === 'begin') {
    const environment = argument()
    const closing = `\\end{${environment}}`
    const bodyEnd = tex.indexOf(closing, end)
    let body = tex.slice(end, bodyEnd === -1 ? tex.length : bodyEnd)
    // An array's column specification is not content.
    if (environment === 'array') body = body.slice(readArgument(body, 0).end)
    return { width: environmentWidth(environment, body), end: bodyEnd === -1 ? tex.length : bodyEnd + closing.length }
  }
  if (SIZING.has(name)) {
    const delimiter = readArgument(tex, end)
    end = delimiter.end
    return { width: delimiter.source === '.' ? 0 : DELIMITER, end }
  }
  if (INVISIBLE.has(name)) return { width: 0, end }
  if (IGNORED_ARGUMENT.has(name)) { argument(); return { width: 0, end } }
  if (name === 'textcolor') { argument(); return { width: measure(argument()), end } }
  if (SMALL_FRACTIONS.has(name) || name === 'dfrac' || name === 'binom' || name === 'dbinom' || name === 'tbinom') {
    const scale = name === 'dfrac' || name === 'dbinom' ? 1 : SCRIPT_SCALE
    const width = Math.max(measure(argument()), measure(argument())) * scale + 0.2
    return { width: name.endsWith('binom') ? width + 0.8 : width, end }
  }
  if (name === 'sqrt') {
    const index = readOptional(tex, end)
    if (index) end = index.end
    return { width: measure(argument()) + 0.85 + (index ? measure(index.source) * 0.5 : 0), end }
  }
  if (name === 'overset' || name === 'underset' || name === 'stackrel') {
    const over = measure(argument()) * SCRIPT_SCALE
    return { width: Math.max(over, measure(argument())), end }
  }
  if (ACCENTS.has(name) || name === 'phantom' || name === 'hphantom') return { width: Math.max(measure(argument()), 0.5), end }
  if (name === 'boxed' || name === 'fbox') return { width: measure(argument()) + 0.6, end }
  if (MATH_FONTS.has(name)) return { width: measure(argument()) * 1.05, end }
  if (TEXT.has(name)) return { width: textWidth(argument()), end }
  if (name === 'operatorname' || name === 'mathop') {
    if (tex[end] === '*') end += 1
    return { width: textWidth(argument()) + PUNCTUATION_SPACE, end }
  }
  if (FUNCTIONS.has(name)) return { width: name.length * 0.5 + PUNCTUATION_SPACE, end }
  if (RELATIONS.has(name)) return { width: 0.78 + RELATION_SPACE, end }
  if (ARROWS.has(name)) return { width: 1 + RELATION_SPACE, end }
  if (LONG_ARROWS.has(name)) return { width: 1.6 + RELATION_SPACE, end }
  if (BINARY.has(name)) return { width: 0.78 + BINARY_SPACE, end }
  if (BIG_OPERATORS.has(name)) return { width: 1 + PUNCTUATION_SPACE, end }
  if (DOTS.has(name)) return { width: 1.2, end }
  return { width: SYMBOL_WIDTHS[name] ?? SYMBOL, end }
}

function measure(tex: string): number {
  let width = 0
  let script: { marker: number; width: number } | null = null
  let index = 0
  while (index < tex.length) {
    const code = tex.charCodeAt(index)
    if (isSpaceCode(code)) {
      index += 1
      continue
    }
    if (code === 94 /* '^' */ || code === 95 /* '_' */) {
      const argument = readArgument(tex, index + 1)
      const scriptWidth = measure(argument.source) * SCRIPT_SCALE
      // A subscript and a superscript on the same base stack rather than sit side by side.
      if (script && script.marker !== code) {
        width += Math.max(0, scriptWidth - script.width)
        script = null
      } else {
        width += scriptWidth
        script = { marker: code, width: scriptWidth }
      }
      index = argument.end
      continue
    }
    script = null
    if (code === 123 /* '{' */ || code === 125 /* '}' */) {
      index += 1
    } else if (code === 92 /* '\\' */) {
      const command = commandWidth(tex, index)
      width += command.width
      index = Math.max(command.end, index + 1)
    } else {
      width += characterWidth(tex[index]!, code)
      index += 1
    }
  }
  return width
}

/** Estimated width of inline TeX, in ems of the text around it. */
export function estimateInlineMathWidth(tex: string): number {
  if (tex.length > MAX_ESTIMATED_LENGTH) return tex.length * 0.5
  return measure(tex)
}
