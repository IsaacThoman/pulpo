/**
 * A1 references inside formula text: finding them and rewriting them for structural edits,
 * copies, and sheet renames.
 *
 * Formulas are stored as A1 text (Excel's, Univer's, and agents' language) rather than with
 * id-based references. Every structural edit made through this package rewrites the references
 * it moves in the same transaction, like Excel and Univer do. The one gap is a formula typed
 * concurrently with a row or column insert on another replica: its references are as typed.
 *
 * The scanner understands string literals, quoted and unquoted sheet prefixes, whole-row and
 * whole-column ranges, spill references (`A1#`), error literals, array constants, structured
 * references (`Table1[Col]`), function names that look like cells (`LOG10(`), and external or
 * 3-D references (which are left alone).
 */
import { columnIndex, columnName, MAX_COLUMNS, MAX_ROWS, quoteSheetName } from './address.js'

/** One end of a reference: an index, and whether it is absolute (`$`). Unbounded ends are -1. */
export interface RefArea {
  kind: 'cell' | 'range' | 'columns' | 'rows'
  /** Zero-based; -1 for the unbounded axis of whole columns/rows. */
  startRow: number
  startColumn: number
  endRow: number
  endColumn: number
  absStartRow: boolean
  absStartColumn: boolean
  absEndRow: boolean
  absEndColumn: boolean
  /** `A1#`: the spill range of the formula in A1. */
  spill?: boolean
}

export interface FormulaReference {
  /** The sheet named in the prefix (unquoted), or null for the formula's own sheet. */
  sheet: string | null
  area: RefArea
  /** The prefix as written, including `!`, or '' . */
  prefix: string
  /** Offsets of the whole reference (prefix included) in the formula text. */
  start: number
  end: number
}

const WORD_CHAR = /[\p{L}\p{N}_.\\$]/u
const isWordChar = (char: string | undefined) => char !== undefined && WORD_CHAR.test(char)

const CELL_RANGE = /(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})(?::(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7}))?/y
const COLUMNS = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})/y
const ROWS = /(\$?)([0-9]{1,7}):(\$?)([0-9]{1,7})/y
const NUMBER = /[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/y
const ERROR_SOURCE = String.raw`#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!|FIELD!|BLOCKED!|CONNECT!|BUSY!|UNKNOWN!)`
const ERROR = new RegExp(ERROR_SOURCE, 'iy')
const ERROR_AHEAD = new RegExp(`^${ERROR_SOURCE}`, 'i')
/** Characters after a cell that make it part of something else: a function, sheet prefix, or table. */
const NOT_AFTER_REFERENCE = new Set(['(', '!', '['])

function row(text: string): number | null {
  const value = Number(text) - 1
  return value >= 0 && value < MAX_ROWS ? value : null
}

/** Parses an area at `at`; returns it with its end offset, or null. */
function areaAt(formula: string, at: number): { area: RefArea; end: number } | null {
  CELL_RANGE.lastIndex = at
  let match = CELL_RANGE.exec(formula)
  if (match) {
    const end = CELL_RANGE.lastIndex
    const c0 = columnIndex(match[2]!)
    const r0 = row(match[4]!)
    if (c0 !== null && r0 !== null && !isWordChar(formula[end]) && !NOT_AFTER_REFERENCE.has(formula[end]!)) {
      if (match[6] === undefined) {
        const spill = formula[end] === '#' && !ERROR_AHEAD.test(formula.slice(end, end + 15))
        return {
          area: { kind: 'cell', startRow: r0, startColumn: c0, endRow: r0, endColumn: c0, absStartRow: !!match[3], absStartColumn: !!match[1], absEndRow: !!match[3], absEndColumn: !!match[1], ...(spill ? { spill } : {}) },
          end: spill ? end + 1 : end,
        }
      }
      const c1 = columnIndex(match[6])
      const r1 = row(match[8]!)
      if (c1 !== null && r1 !== null) {
        return {
          area: { kind: 'range', startRow: r0, startColumn: c0, endRow: r1, endColumn: c1, absStartRow: !!match[3], absStartColumn: !!match[1], absEndRow: !!match[7], absEndColumn: !!match[5] },
          end,
        }
      }
    }
  }
  COLUMNS.lastIndex = at
  match = COLUMNS.exec(formula)
  if (match && !isWordChar(formula[COLUMNS.lastIndex]) && !NOT_AFTER_REFERENCE.has(formula[COLUMNS.lastIndex]!)) {
    const c0 = columnIndex(match[2]!)
    const c1 = columnIndex(match[4]!)
    if (c0 !== null && c1 !== null) {
      return {
        area: { kind: 'columns', startRow: -1, startColumn: c0, endRow: -1, endColumn: c1, absStartRow: false, absStartColumn: !!match[1], absEndRow: false, absEndColumn: !!match[3] },
        end: COLUMNS.lastIndex,
      }
    }
  }
  ROWS.lastIndex = at
  match = ROWS.exec(formula)
  if (match && !isWordChar(formula[ROWS.lastIndex]) && !NOT_AFTER_REFERENCE.has(formula[ROWS.lastIndex]!)) {
    const r0 = row(match[2]!)
    const r1 = row(match[4]!)
    if (r0 !== null && r1 !== null) {
      return {
        area: { kind: 'rows', startRow: r0, startColumn: -1, endRow: r1, endColumn: -1, absStartRow: !!match[1], absStartColumn: false, absEndRow: !!match[3], absEndColumn: false },
        end: ROWS.lastIndex,
      }
    }
  }
  return null
}

/** The end of a `'…'` quoted name starting at `at` (after the closing quote), or -1. */
function quotedEnd(formula: string, at: number): number {
  for (let i = at + 1; i < formula.length; i++) {
    if (formula[i] !== "'") continue
    if (formula[i + 1] === "'") {
      i++
      continue
    }
    return i + 1
  }
  return -1
}

/** The end of a bracket group starting at `at` (nested brackets allowed), or the text's end. */
function bracketEnd(formula: string, at: number, open: string, close: string): number {
  let depth = 0
  for (let i = at; i < formula.length; i++) {
    const char = formula[i]
    if (char === '"') {
      i = stringEnd(formula, i) - 1
    } else if (char === open) {
      depth++
    } else if (char === close && --depth === 0) {
      return i + 1
    }
  }
  return formula.length
}

function stringEnd(formula: string, at: number): number {
  for (let i = at + 1; i < formula.length; i++) {
    if (formula[i] !== '"') continue
    if (formula[i + 1] === '"') {
      i++
      continue
    }
    return i + 1
  }
  return formula.length
}

/** Every A1 reference in a formula, in order. */
export function findReferences(formula: string): FormulaReference[] {
  const refs: FormulaReference[] = []
  let i = 0
  while (i < formula.length) {
    const char = formula[i]!
    if (char === '"') {
      i = stringEnd(formula, i)
      continue
    }
    if (char === '{') {
      i = bracketEnd(formula, i, '{', '}')
      continue
    }
    if (char === '#') {
      ERROR.lastIndex = i
      i = ERROR.test(formula) ? ERROR.lastIndex : i + 1
      continue
    }
    if (char === '[') {
      // An external workbook prefix (`[1]Sheet1!A1`) or a structured reference's brackets: skip
      // the brackets and whatever reference they qualify.
      i = bracketEnd(formula, i, '[', ']')
      if (formula[i] === "'") {
        const end = quotedEnd(formula, i)
        i = end === -1 ? formula.length : end
      }
      while (isWordChar(formula[i])) i++
      if (formula[i] === '!') {
        const area = areaAt(formula, i + 1)
        i = area ? area.end : i + 1
      }
      continue
    }
    if (char === "'") {
      const end = quotedEnd(formula, i)
      if (end === -1 || formula[end] !== '!') {
        i = end === -1 ? formula.length : end
        continue
      }
      const name = formula.slice(i + 1, end - 1).replaceAll("''", "'")
      const area = areaAt(formula, end + 1)
      if (area && !name.includes(':') && !name.startsWith('[')) {
        refs.push({ sheet: name, area: area.area, prefix: formula.slice(i, end + 1), start: i, end: area.end })
      }
      i = area ? area.end : end + 1
      continue
    }
    if (isWordChar(char)) {
      // A whole word: a function, name, number, boolean, sheet prefix, or reference.
      const startsReference = /[A-Za-z$]/.test(char) || /[0-9]/.test(char)
      let end = i
      while (isWordChar(formula[end])) end++
      if (formula[end] === '!') {
        const name = formula.slice(i, end)
        const area = areaAt(formula, end + 1)
        if (area) refs.push({ sheet: name, area: area.area, prefix: formula.slice(i, end + 1), start: i, end: area.end })
        i = area ? area.end : end + 1
        continue
      }
      if (formula[end] === ':' && /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(formula.slice(i, end))) {
        // A 3-D prefix (`Sheet1:Sheet3!A1`) is left alone.
        let tail = end + 1
        while (isWordChar(formula[tail])) tail++
        if (formula[tail] === '!' && tail > end + 1) {
          const area = areaAt(formula, tail + 1)
          i = area ? area.end : tail + 1
          continue
        }
      }
      if (startsReference && formula[end] !== '(') {
        const area = areaAt(formula, i)
        if (area) {
          refs.push({ sheet: null, area: area.area, prefix: '', start: i, end: area.end })
          i = area.end
          continue
        }
      }
      if (/[0-9.]/.test(char)) {
        NUMBER.lastIndex = i
        // `1E+5` reads past the word; `2A1` (not a formula) must not leave `A1` behind.
        if (NUMBER.test(formula)) {
          i = Math.max(NUMBER.lastIndex, end)
          continue
        }
      }
      i = end
      continue
    }
    i++
  }
  return refs
}

const colText = (index: number, abs: boolean) => `${abs ? '$' : ''}${columnName(index)}`
const rowText = (index: number, abs: boolean) => `${abs ? '$' : ''}${index + 1}`

/** An area as A1 text (without prefix). */
export function formatArea(area: RefArea): string {
  switch (area.kind) {
    case 'cell':
      return `${colText(area.startColumn, area.absStartColumn)}${rowText(area.startRow, area.absStartRow)}${area.spill ? '#' : ''}`
    case 'range':
      return `${colText(area.startColumn, area.absStartColumn)}${rowText(area.startRow, area.absStartRow)}:${colText(area.endColumn, area.absEndColumn)}${rowText(area.endRow, area.absEndRow)}`
    case 'columns':
      return `${colText(area.startColumn, area.absStartColumn)}:${colText(area.endColumn, area.absEndColumn)}`
    case 'rows':
      return `${rowText(area.startRow, area.absStartRow)}:${rowText(area.endRow, area.absEndRow)}`
  }
}

/**
 * Rewrites a formula's references. `map` returns the new area, `null` for a reference that no
 * longer exists (`#REF!`), or `undefined` to keep it as written. Untouched text is kept exactly.
 */
export function mapReferences(
  formula: string,
  map: (ref: FormulaReference) => RefArea | null | undefined,
  rename?: (sheet: string) => string | null | undefined,
): string {
  const refs = findReferences(formula)
  if (!refs.length) return formula
  let out = ''
  let at = 0
  for (const ref of refs) {
    const area = map(ref)
    const renamed = ref.sheet !== null && rename ? rename(ref.sheet) : undefined
    if (area === undefined && renamed === undefined) continue
    const prefix = renamed === undefined ? ref.prefix : renamed === null ? '' : `${quoteSheetName(renamed)}!`
    out += formula.slice(at, ref.start)
    if (renamed === null || area === null) out += `${renamed === null ? '' : prefix}#REF!`
    else out += prefix + formatArea(area ?? ref.area)
    at = ref.end
  }
  return at === 0 ? formula : out + formula.slice(at)
}

export type Axis = 'row' | 'column'

/** A structural edit: `count > 0` inserts `count` rows/columns before `index`; `count < 0` deletes `-count` from `index`. */
export interface StructuralEdit {
  /** The sheet the rows or columns belong to (name, compared case-insensitively). */
  sheet: string
  axis: Axis
  index: number
  count: number
}

const sameSheet = (a: string, b: string) => a.toLocaleUpperCase('en-US') === b.toLocaleUpperCase('en-US')

/** Shifts one axis of an area for an edit; null when every cell it covered was deleted. */
function shiftSpan(start: number, end: number, edit: StructuralEdit, limit: number): [number, number] | null {
  if (edit.count > 0) {
    const s = start >= edit.index ? start + edit.count : start
    const e = end >= edit.index ? end + edit.count : end
    if (s >= limit) return null
    return [s, Math.min(e, limit - 1)]
  }
  const from = edit.index
  const to = edit.index - edit.count - 1
  const s = start < from ? start : start > to ? start + edit.count : from
  const e = end < from ? end : end > to ? end + edit.count : from - 1
  return e < s ? null : [s, e]
}

/**
 * Rewrites a formula hosted on sheet `host` for a structural edit: references into the edited
 * sheet move with their cells, ranges grow or shrink, and references to deleted cells become
 * `#REF!`. Absolute and relative references move alike.
 */
export function shiftFormula(formula: string, host: string, edit: StructuralEdit): string {
  const limit = edit.axis === 'row' ? MAX_ROWS : MAX_COLUMNS
  return mapReferences(formula, (ref) => {
    if (!sameSheet(ref.sheet ?? host, edit.sheet)) return undefined
    const area = ref.area
    const rowsAxis = edit.axis === 'row'
    if ((rowsAxis && area.kind === 'columns') || (!rowsAxis && area.kind === 'rows')) return undefined
    const start = rowsAxis ? area.startRow : area.startColumn
    const end = rowsAxis ? area.endRow : area.endColumn
    const lo = Math.min(start, end)
    const hi = Math.max(start, end)
    const shifted = shiftSpan(lo, hi, edit, limit)
    if (!shifted) return null
    if (shifted[0] === lo && shifted[1] === hi) return undefined
    const next = { ...area }
    if (rowsAxis) [next.startRow, next.endRow] = start <= end ? shifted : [shifted[1], shifted[0]]
    else [next.startColumn, next.endColumn] = start <= end ? shifted : [shifted[1], shifted[0]]
    // A single cell that grew is impossible; one that moved stays a cell.
    return next
  })
}

/**
 * The formula as it reads when copied `rows` down and `columns` right (fill, paste, sort):
 * relative references move, absolute ones stay; references pushed off the grid become `#REF!`.
 */
export function translateFormula(formula: string, rows: number, columns: number): string {
  if (!rows && !columns) return formula
  return mapReferences(formula, (ref) => {
    const area = { ...ref.area }
    const move = (value: number, abs: boolean, delta: number, limit: number) => value < 0 || abs ? value : value + delta < 0 || value + delta >= limit ? NaN : value + delta
    area.startRow = move(area.startRow, area.absStartRow, rows, MAX_ROWS)
    area.endRow = move(area.endRow, area.absEndRow, rows, MAX_ROWS)
    area.startColumn = move(area.startColumn, area.absStartColumn, columns, MAX_COLUMNS)
    area.endColumn = move(area.endColumn, area.absEndColumn, columns, MAX_COLUMNS)
    if ([area.startRow, area.endRow, area.startColumn, area.endColumn].some(Number.isNaN)) return null
    const unchanged = area.startRow === ref.area.startRow && area.endRow === ref.area.endRow
      && area.startColumn === ref.area.startColumn && area.endColumn === ref.area.endColumn
    return unchanged ? undefined : area
  })
}

/** Renames a sheet in every reference that names it. */
export function renameSheetInFormula(formula: string, from: string, to: string): string {
  return mapReferences(formula, () => undefined, (sheet) => sameSheet(sheet, from) ? to : undefined)
}

/** References into a deleted sheet become `#REF!`. */
export function removeSheetFromFormula(formula: string, sheet: string): string {
  return mapReferences(formula, () => undefined, (name) => sameSheet(name, sheet) ? null : undefined)
}

/** Whether a formula refers to the named sheet (or, for `host`, to its own cells). */
export function formulaReferencesSheet(formula: string, sheet: string, host?: string): boolean {
  return findReferences(formula).some((ref) => ref.sheet === null ? host !== undefined && sameSheet(host, sheet) : sameSheet(ref.sheet, sheet))
}

const DYNAMIC_ARRAY_FUNCTIONS: ReadonlySet<string> = new Set([
  'ARRAY_CONSTRAIN', 'BYCOL', 'BYROW', 'CHOOSECOLS', 'CHOOSEROWS', 'DROP', 'EXPAND', 'FILTER',
  'FLATTEN', 'FREQUENCY', 'GROUPBY', 'GROWTH', 'HSTACK', 'LINEST', 'LOGEST', 'MAKEARRAY', 'MAP',
  'MINVERSE', 'MMULT', 'MODE.MULT', 'MUNIT', 'PIVOTBY', 'RANDARRAY', 'SCAN', 'SEQUENCE', 'SORT',
  'SORTBY', 'TAKE', 'TEXTSPLIT', 'TOCOL', 'TOROW', 'TRANSPOSE', 'TREND', 'TRIMRANGE', 'UNIQUE',
  'VSTACK', 'WRAPCOLS', 'WRAPROWS',
])

const DYNAMIC_ARRAY_WRAPPERS: ReadonlySet<string> = new Set([
  'CHOOSE', 'IF', 'IFERROR', 'IFNA', 'IFS', 'LET', 'SWITCH',
])

/** Splits a parenthesized argument list at top-level commas, respecting quotes and nesting. */
function splitFormulaArgs(body: string): string[] {
  const args: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (ch === '"' || ch === "'") {
      i++
      while (i < body.length) {
        if (body[i] === ch) {
          if (body[i + 1] === ch) i++
          else break
        }
        i++
      }
    } else if (ch === '(' || ch === '{' || ch === '[') {
      depth++
    } else if (ch === ')' || ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1)
    } else if (ch === ',' && depth === 0) {
      args.push(body.slice(start, i))
      start = i + 1
    }
  }
  args.push(body.slice(start))
  return args
}

/** Finds the index of the `)` matching `(` at `open`, respecting quotes, or -1. */
function matchingParen(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '"' || ch === "'") {
      i++
      while (i < text.length) {
        if (text[i] === ch) {
          if (text[i + 1] === ch) i++
          else break
        }
        i++
      }
    } else if (ch === '(') {
      depth++
    } else if (ch === ')') {
      if (--depth === 0) return i
    }
  }
  return -1
}

/** Strips quoted string literals so structural checks ignore text inside `"..."`. */
function stripStringLiterals(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (ch === '"') {
      i++
      while (i < text.length) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') i++
          else break
        }
        i++
      }
      out += '""'
    } else {
      out += ch
    }
  }
  return out
}

/**
 * Whether a formula has dynamic-array (spilling) semantics in Excel 365: its outermost result is
 * produced by a dynamic-array function (possibly wrapped in IF/IFERROR/IFNA/IFS/SWITCH/LET/CHOOSE),
 * a spill-range expression (`=A1#`, `=A1#*2`), or an array constant (`={1,2;3,4}`). Scalar
 * aggregations like `=SUM(A1#)` and legacy range expressions like `=G1:G3*2` return false.
 */
export function isDynamicArrayFormula(formula: string, depth = 0): boolean {
  if (depth > 12) return false
  let text = formula.trim().replace(/^=+/, '').trim()
  while (text.startsWith('(') && matchingParen(text, 0) === text.length - 1) {
    text = text.slice(1, -1).trim()
  }
  if (!text) return false
  // Leading unary +/- keeps the operand's arrayness.
  if ((text.startsWith('+') || text.startsWith('-')) && text.length > 1) {
    return isDynamicArrayFormula(text.slice(1), depth + 1)
  }
  // Outermost function call: FN(...) spanning the whole expression.
  const callMatch = /^(?:(?:_xlfn|_xlws)\.)*([A-Za-z_][A-Za-z0-9_.]*)\s*\(/.exec(text)
  if (callMatch) {
    const open = text.indexOf('(', callMatch.index)
    const close = matchingParen(text, open)
    if (close === text.length - 1) {
      const name = callMatch[1]!.toUpperCase()
      if (DYNAMIC_ARRAY_FUNCTIONS.has(name)) return true
      if (DYNAMIC_ARRAY_WRAPPERS.has(name)) {
        const args = splitFormulaArgs(text.slice(open + 1, close))
        if (name === 'LET') return args.length > 0 && isDynamicArrayFormula(args.at(-1)!, depth + 1)
        return args.some((arg) => isDynamicArrayFormula(arg, depth + 1))
      }
      return false
    }
  }
  // Non-call expression (e.g. `=A1#`, `=A1#*2`, `={1,2;3,4}`, `=SEQUENCE(3)*2`).
  if (findReferences(text).some((ref) => ref.area.spill)) return true
  const stripped = stripStringLiterals(text)
  if (stripped.includes('{')) return true
  // Top-level binary expression containing a dynamic-array call (e.g. `SEQUENCE(3)+1`).
  for (const match of stripped.matchAll(/(?:(?:_xlfn|_xlws)\.)*([A-Za-z_][A-Za-z0-9_.]*)\s*\(/g)) {
    if (DYNAMIC_ARRAY_FUNCTIONS.has(match[1]!.toUpperCase())) return true
  }
  return false
}
