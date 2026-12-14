/**
 * Formula text as files store it versus as people (and the model) write it.
 *
 * Excel saves functions newer than Excel 2007 with a `_xlfn.` prefix (`_xlfn.XLOOKUP(`, and
 * `_xlfn._xlws.FILTER(` / `_xlfn._xlws.SORT(`), LET/LAMBDA parameters with `_xlpm.`, a spill
 * reference `A1#` as `_xlfn.ANCHORARRAY(A1)`, and the implicit intersection operator `@x` as
 * `_xlfn.SINGLE(x)`. Without those prefixes Excel reads the function as an unknown name. The
 * model keeps the plain form; the codec translates at the edges.
 */

/** Functions Excel writes with `_xlfn.` (Excel 2010 and later). */
export const FUTURE_FUNCTIONS: ReadonlySet<string> = new Set([
  'ACOT', 'ACOTH', 'AGGREGATE', 'ARABIC', 'ARRAYTOTEXT', 'BASE', 'BETA.DIST', 'BETA.INV', 'BINOM.DIST', 'BINOM.DIST.RANGE',
  'BINOM.INV', 'BITAND', 'BITLSHIFT', 'BITOR', 'BITRSHIFT', 'BITXOR', 'BYCOL', 'BYROW', 'CEILING.MATH', 'CEILING.PRECISE',
  'CHISQ.DIST', 'CHISQ.DIST.RT', 'CHISQ.INV', 'CHISQ.INV.RT', 'CHISQ.TEST', 'CHOOSECOLS', 'CHOOSEROWS', 'COMBINA', 'CONCAT',
  'CONFIDENCE.NORM', 'CONFIDENCE.T', 'COT', 'COTH', 'COVARIANCE.P', 'COVARIANCE.S', 'CSC', 'CSCH', 'DAYS', 'DECIMAL', 'DROP',
  'ECMA.CEILING', 'ENCODEURL', 'ERF.PRECISE', 'ERFC.PRECISE', 'EXPAND', 'EXPON.DIST', 'F.DIST', 'F.DIST.RT', 'F.INV', 'F.INV.RT',
  'F.TEST', 'FIELDVALUE', 'FILTERXML', 'FLOOR.MATH', 'FLOOR.PRECISE', 'FORECAST.ETS', 'FORECAST.ETS.CONFINT',
  'FORECAST.ETS.SEASONALITY', 'FORECAST.ETS.STAT', 'FORECAST.LINEAR', 'FORMULATEXT', 'GAMMA', 'GAMMA.DIST', 'GAMMA.INV',
  'GAMMALN.PRECISE', 'GAUSS', 'GROUPBY', 'HSTACK', 'HYPGEOM.DIST', 'IFNA', 'IFS', 'IMAGE', 'IMCOSH', 'IMCOT', 'IMCSC', 'IMCSCH',
  'IMSEC', 'IMSECH', 'IMSINH', 'IMTAN', 'ISFORMULA', 'ISO.CEILING', 'ISOMITTED', 'ISOWEEKNUM', 'LAMBDA', 'LET', 'LOGNORM.DIST',
  'LOGNORM.INV', 'MAKEARRAY', 'MAP', 'MAXIFS', 'MINIFS', 'MODE.MULT', 'MODE.SNGL', 'MUNIT', 'NEGBINOM.DIST', 'NETWORKDAYS.INTL',
  'NORM.DIST', 'NORM.INV', 'NORM.S.DIST', 'NORM.S.INV', 'NUMBERVALUE', 'PDURATION', 'PERCENTILE.EXC', 'PERCENTILE.INC',
  'PERCENTOF', 'PERCENTRANK.EXC', 'PERCENTRANK.INC', 'PERMUTATIONA', 'PHI', 'PIVOTBY', 'POISSON.DIST', 'QUARTILE.EXC',
  'QUARTILE.INC', 'QUERYSTRING', 'RANDARRAY', 'RANK.AVG', 'RANK.EQ', 'REDUCE', 'REGEXEXTRACT', 'REGEXREPLACE', 'REGEXTEST', 'RRI',
  'SCAN', 'SEC', 'SECH', 'SEQUENCE', 'SHEET', 'SHEETS', 'SKEW.P', 'SORTBY', 'STDEV.P', 'STDEV.S', 'STOCKHISTORY', 'SWITCH',
  'T.DIST', 'T.DIST.2T', 'T.DIST.RT', 'T.INV', 'T.INV.2T', 'T.TEST', 'TAKE', 'TEXTAFTER', 'TEXTBEFORE', 'TEXTJOIN', 'TEXTSPLIT',
  'TOCOL', 'TOROW', 'TRIMRANGE', 'UNICHAR', 'UNICODE', 'UNIQUE', 'VALUETOTEXT', 'VAR.P', 'VAR.S', 'VSTACK', 'WEBSERVICE',
  'WEIBULL.DIST', 'WORKDAY.INTL', 'WRAPCOLS', 'WRAPROWS', 'XLOOKUP', 'XMATCH', 'XOR', 'Z.TEST',
])

/** Functions Excel writes as `_xlfn._xlws.NAME`. */
const WORKSHEET_FUNCTIONS: ReadonlySet<string> = new Set(['FILTER', 'SORT'])

/** Functions that bind parameter names (`LET(x, 1, x + 1)`), which Excel writes with `_xlpm.`. */
const BINDING_FUNCTIONS: ReadonlySet<string> = new Set(['LET', 'LAMBDA'])

type Token =
  | { kind: 'string' | 'sheet' | 'bracket' | 'other'; text: string }
  | { kind: 'name'; text: string; call: boolean }

const NAME_START = /[\p{L}_\\]/u
const NAME_CHAR = /[\p{L}\p{N}_.\\?$]/u

/**
 * Splits formula text into tokens that matter for prefixes: string literals, quoted sheet names,
 * bracketed parts (structured and external references), names (with whether a `(` follows), and
 * everything else character by character. Joining the tokens' text gives the formula back.
 */
function tokenize(formula: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < formula.length) {
    const char = formula[i]!
    if (char === '"' || char === "'") {
      let j = i + 1
      while (j < formula.length) {
        if (formula[j] === char) {
          if (formula[j + 1] === char) j += 2
          else break
        } else {
          j++
        }
      }
      tokens.push({ kind: char === '"' ? 'string' : 'sheet', text: formula.slice(i, j + 1) })
      i = j + 1
    } else if (char === '[') {
      let depth = 0
      let j = i
      for (; j < formula.length; j++) {
        if (formula[j] === "'" && formula[j + 1] !== undefined) {
          // An escaped bracket inside a structured reference.
          j++
          continue
        }
        if (formula[j] === '[') depth++
        else if (formula[j] === ']' && --depth === 0) break
      }
      tokens.push({ kind: 'bracket', text: formula.slice(i, j + 1) })
      i = j + 1
    } else if (NAME_START.test(char)) {
      let j = i + 1
      while (j < formula.length && NAME_CHAR.test(formula[j]!)) j++
      tokens.push({ kind: 'name', text: formula.slice(i, j), call: formula[j] === '(' })
      i = j
    } else {
      tokens.push({ kind: 'other', text: char })
      i++
    }
  }
  return tokens
}

const PREFIX = /^(?:_xlfn\.|_xlws\.|_xlpm\.)+/i

/** The index of the `)` closing the `(` at `open`, or -1. */
function closingParen(tokens: Token[], open: number): number {
  let depth = 0
  for (let k = open; k < tokens.length; k++) {
    const token = tokens[k]!
    if (token.kind !== 'other') continue
    if (token.text === '(') depth++
    else if (token.text === ')' && --depth === 0) return k
  }
  return -1
}

const SIMPLE_REFERENCE = /^(?:(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?\$?[A-Za-z]{1,3}\$?[0-9]{1,7}$/u
const MAX_FORMULA_DEPTH = 64

/**
 * File form → model form: strips `_xlfn.`, `_xlws.`, and `_xlpm.`, turns
 * `ANCHORARRAY(A1)` back into `A1#` and `SINGLE(x)` into `@x`.
 */
export function formulaFromFile(formula: string, depth = 0): string {
  if (!formula.includes('_xl')) return formula
  const tokens = tokenize(formula)
  const out: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind !== 'name' || !PREFIX.test(token.text)) {
      out.push(token.text)
      continue
    }
    const bare = token.text.replace(PREFIX, '')
    const upper = bare.toUpperCase()
    if (depth < MAX_FORMULA_DEPTH && token.call && (upper === 'ANCHORARRAY' || upper === 'SINGLE')) {
      const open = i + 1
      const close = closingParen(tokens, open)
      if (close > open) {
        const inner = formulaFromFile(tokens.slice(open + 1, close).map((item) => item.text).join(''), depth + 1)
        if (upper === 'ANCHORARRAY' && SIMPLE_REFERENCE.test(inner.trim())) {
          out.push(`${inner.trim()}#`)
          i = close
          continue
        }
        if (upper === 'SINGLE') {
          out.push(`@${SIMPLE_REFERENCE.test(inner.trim()) || /^[\p{L}_\\][\p{L}\p{N}_.\\]*$/u.test(inner.trim()) ? inner.trim() : `(${inner})`}`)
          i = close
          continue
        }
      }
    }
    out.push(bare)
  }
  return out.join('')
}

/** The parameter names LET and LAMBDA calls in a formula bind. */
function boundNames(tokens: Token[]): Set<string> {
  const names = new Set<string>()
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind !== 'name' || !token.call || !BINDING_FUNCTIONS.has(token.text.replace(PREFIX, '').toUpperCase())) continue
    const close = closingParen(tokens, i + 1)
    if (close < 0) continue
    // Split the arguments at top-level commas.
    const args: Token[][] = [[]]
    let depth = 0
    for (let k = i + 2; k < close; k++) {
      const item = tokens[k]!
      if (item.kind === 'other' && (item.text === '(' || item.text === '{')) depth++
      else if (item.kind === 'other' && (item.text === ')' || item.text === '}')) depth--
      if (depth === 0 && item.kind === 'other' && item.text === ',') args.push([])
      else args.at(-1)!.push(item)
    }
    const isLet = token.text.replace(PREFIX, '').toUpperCase() === 'LET'
    // LET(name1, value1, name2, value2, …, body); LAMBDA(param1, param2, …, body).
    args.slice(0, -1).forEach((arg, index) => {
      if (isLet && index % 2 === 1) return
      const meaningful = arg.filter((item) => !(item.kind === 'other' && /\s/.test(item.text)))
      if (meaningful.length === 1 && meaningful[0]!.kind === 'name') names.add(meaningful[0]!.text.replace(PREFIX, '').toUpperCase())
      // LAMBDA's optional parameters are written [x].
      if (meaningful.length === 1 && meaningful[0]!.kind === 'bracket') names.add(meaningful[0]!.text.slice(1, -1).trim().toUpperCase())
    })
  }
  return names
}

/**
 * The last token of the reference or name starting at `start` (`Sheet1!$A$1:$B$2`, `'My sheet'!A1`,
 * `Total`), or -1 when none starts there. The tokenizer leaves `$` and `!` as their own tokens.
 */
function referenceEnd(tokens: Token[], start: number): number {
  const isOther = (at: number, text: string) => tokens[at]?.kind === 'other' && tokens[at]!.text === text
  const cell = (at: number) => {
    const from = isOther(at, '$') ? at + 1 : at
    const token = tokens[from]
    return token?.kind === 'name' && !token.call ? from : -1
  }
  let at = start
  const first = tokens[at]
  if ((first?.kind === 'sheet' || (first?.kind === 'name' && !first.call)) && isOther(at + 1, '!')) at += 2
  let end = cell(at)
  if (end < 0) return -1
  while (isOther(end + 1, ':')) {
    const next = cell(end + 2)
    if (next < 0) break
    end = next
  }
  return end
}

/** Model form → file form: the reverse of `formulaFromFile`. */
export function formulaToFile(formula: string, depth = 0): string {
  const tokens = tokenize(formula)
  const bound = boundNames(tokens)
  const out: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'name') {
      const upper = token.text.toUpperCase()
      const next = tokens[i + 1]
      if (token.call) {
        if (WORKSHEET_FUNCTIONS.has(upper)) out.push(`_xlfn._xlws.${token.text}`)
        else if (FUTURE_FUNCTIONS.has(upper)) out.push(`_xlfn.${token.text}`)
        else out.push(token.text)
        continue
      }
      // `A1#` (spill reference): the reference token is a name like `A1` or `Sheet1!A1`.
      if (next?.kind === 'other' && next.text === '#' && /^\$?[A-Za-z]{1,3}\$?[0-9]{1,7}$/.test(token.text)) {
        // The tokenizer leaves a leading `$` (`$A$1#`) as its own token.
        let absolute = ''
        if (out.at(-1) === '$') {
          out.pop()
          absolute = '$'
        }
        // Include a sheet prefix written just before (`Sheet1!A1#` or `'My sheet'!A1#`).
        let prefix = ''
        const bang = out.at(-1) === '!' ? out.length - 1 : -1
        if (bang >= 0 && out.length >= 2) {
          prefix = `${out[bang - 1]}!`
          out.length = bang - 1
        }
        out.push(`_xlfn.ANCHORARRAY(${prefix}${absolute}${token.text})`)
        i++
        continue
      }
      if (bound.has(upper) && !(next?.kind === 'other' && next.text === '!')) {
        out.push(`_xlpm.${token.text}`)
        continue
      }
      out.push(token.text)
      continue
    }
    if (token.kind === 'bracket' && bound.size && bound.has(token.text.slice(1, -1).trim().toUpperCase())) {
      // LAMBDA's optional parameter `[x]`.
      out.push(`[_xlpm.${token.text.slice(1, -1).trim()}]`)
      continue
    }
    if (token.kind === 'other' && token.text === '@' && depth < MAX_FORMULA_DEPTH) {
      // Implicit intersection of the operand that follows: a name, a reference, or a call.
      const next = tokens[i + 1]
      if (next?.kind === 'name' && next.call) {
        const close = closingParen(tokens, i + 2)
        if (close > 0) {
          out.push(`_xlfn.SINGLE(${formulaToFile(tokens.slice(i + 1, close + 1).map((item) => item.text).join(''), depth + 1)})`)
          i = close
          continue
        }
      }
      const end = referenceEnd(tokens, i + 1)
      if (end > i) {
        out.push(`_xlfn.SINGLE(${tokens.slice(i + 1, end + 1).map((item) => item.text).join('')})`)
        i = end
        continue
      }
      if (next?.kind === 'other' && next.text === '(') {
        // `@(A1:A3)`: the parenthesised operand.
        const close = closingParen(tokens, i + 1)
        if (close > 0) {
          out.push(`_xlfn.SINGLE(${formulaToFile(tokens.slice(i + 2, close).map((item) => item.text).join(''), depth + 1)})`)
          i = close
          continue
        }
      }
      // `@` inside a structured reference (`[@Col]`) is a bracket token, never here.
      out.push(token.text)
      continue
    }
    out.push(token.text)
  }
  return out.join('')
}

/** Upper-case names of the functions a formula calls (without prefixes). */
export function formulaFunctions(formula: string): string[] {
  return tokenize(formula).flatMap((token) => token.kind === 'name' && token.call ? [token.text.replace(PREFIX, '').toUpperCase()] : [])
}

/**
 * Whether a formula refers to another workbook: `[1]Sheet1!A1`, `'[1]My sheet'!A1`, `[1]!Name`,
 * or a path (`'C:\x\[Book.xlsx]Sheet1'!A1`).
 */
export function hasExternalReference(formula: string): boolean {
  const tokens = tokenize(formula)
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.kind === 'sheet' && /\[[^\]]+\]/.test(token.text)) return true
    if (token.kind !== 'bracket') continue
    const previous = tokens[i - 1]
    // A structured reference's bracket follows a table name or another bracket.
    if (previous && (previous.kind === 'name' || previous.kind === 'bracket')) continue
    const next = tokens[i + 1]
    if (next && (next.kind === 'name' || (next.kind === 'other' && next.text === '!'))) return true
  }
  return false
}

/**
 * Rewrites structured references (`Table1[Col]`, `Table1[[#This Row],[Col]]`, `[@Col]`) with
 * `resolve`, which gets the table name (null for an unqualified reference inside a table) and the
 * bracketed specifier, and returns A1 text or null to keep the reference as written.
 */
export function replaceStructuredReferences(formula: string, resolve: (table: string | null, specifier: string) => string | null): string {
  if (!formula.includes('[')) return formula
  const tokens = tokenize(formula)
  const out: string[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    const next = tokens[i + 1]
    if (token.kind === 'name' && !token.call && next?.kind === 'bracket') {
      // `Table1[…]`, unless the name is a sheet-qualified one (`Sheet1!Name` never has brackets).
      const replaced = resolve(token.text, next.text)
      if (replaced !== null) {
        out.push(replaced)
        i++
        continue
      }
    } else if (token.kind === 'bracket') {
      const previous = out.length ? tokens[i - 1] : undefined
      const operand = !previous || (previous.kind === 'other' && previous.text !== ')' && previous.text !== '!')
      const after = tokens[i + 1]
      const external = after?.kind === 'name' || (after?.kind === 'other' && after.text === '!')
      if (operand && !external && /^\[\s*[@[#]/.test(token.text)) {
        const replaced = resolve(null, token.text)
        if (replaced !== null) {
          out.push(replaced)
          continue
        }
      }
    }
    out.push(token.text)
  }
  return out.join('')
}

export interface StructuredSpecifier {
  /** Row parts: `#All`, `#Data`, `#Headers`, `#Totals`, `#This Row` (default `#Data`). */
  items: string[]
  /** First and last column names, when the specifier names columns. */
  columns?: [string, string]
}

/** Unescapes a structured reference column name (`'` escapes the next character). */
function columnName(text: string): string {
  return text.replace(/'(.)/g, '$1').trim()
}

/** Parses the bracketed part of a structured reference; null when it is not one. */
export function parseStructuredSpecifier(text: string): StructuredSpecifier | null {
  if (!text.startsWith('[') || !text.endsWith(']')) return null
  let inner = text.slice(1, -1).trim()
  const items: string[] = []
  if (inner.startsWith('@')) {
    items.push('#This Row')
    inner = inner.slice(1).trim()
    if (!inner) return { items }
    if (!inner.startsWith('[')) return { items, columns: [columnName(inner), columnName(inner)] }
  }
  if (!inner.startsWith('[')) {
    if (inner.startsWith('#')) return { items: [...items, inner] }
    return inner ? { items, columns: [columnName(inner), columnName(inner)] } : { items }
  }
  // A list of bracketed parts, separated by commas, the last possibly a `[A]:[B]` span.
  const parts: string[] = []
  let depth = 0
  let start = -1
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!
    if (char === "'") {
      i++
      continue
    }
    if (char === '[') {
      if (depth === 0) start = i
      depth++
    } else if (char === ']') {
      depth--
      if (depth === 0) parts.push(inner.slice(start + 1, i))
    } else if (depth === 0 && char === ':') {
      parts.push(':')
    }
  }
  let columns: [string, string] | undefined
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    if (part === ':') continue
    if (part.trim().startsWith('#')) {
      items.push(part.trim())
      continue
    }
    const name = columnName(part)
    if (parts[i + 1] === ':' && parts[i + 2] !== undefined) {
      columns = [name, columnName(parts[i + 2]!)]
      i += 2
    } else {
      columns = [name, name]
    }
  }
  return columns ? { items, columns } : { items }
}
