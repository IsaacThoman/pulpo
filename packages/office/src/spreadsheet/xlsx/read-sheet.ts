/**
 * One worksheet part (`xl/worksheets/sheetN.xml`) into the position-based sheet description the
 * model is built from. `sheetData` is streamed cell by cell; the other sections are small trees.
 */
import { MAX_COLUMNS, MAX_ROWS, normalizeRange, parseCellAddress, parseRange, type CellRange } from '../address.js'
import { dateToSerial } from '../csv.js'
import { translateFormula } from '../formula-refs.js'
import type { SheetSnapshot, SnapshotCell, SnapshotProtection } from '../snapshot.js'
import { normalizeRuns } from '../styles.js'
import {
  ERROR_CODES,
  type CellContent,
  type Cfvo,
  type ComparisonOperator,
  type ConditionalFormat,
  type ConditionalRule,
  type DataValidation,
  type DifferentialStyle,
  type FilterCriteria,
  type FilterOperator,
  type ProtectionPassword,
  type ProtectionPermission,
  type RichTextRun,
  type RowMeta,
  type TimePeriod,
} from '../types.js'
import { spreadsheetColor, type ColorContext } from './colors.js'
import { hasExternalReference } from './formula-text.js'
import type { ImportIssues } from './issues.js'
import { readRunFont, type ReadStyles } from './styles.js'
import { boolAttr, child, children, descendants, numAttr, textContent, XmlScanner, type XNode, type XToken } from './xml.js'

export interface SharedString {
  text: string
  runs?: RichTextRun[]
}

export interface SheetReadBudget {
  maxCells: number
  maxMerges: number
  maxRows: number
  maxColumns: number
  cells: number
  merges: number
  tooLarge: (message: string) => never
}

export interface SheetReadContext {
  strings: readonly SharedString[]
  styles: ReadStyles
  colors: ColorContext
  /** Cell metadata indexes (`cm`, 1-based) that mark dynamic-array formulas. */
  dynamicArrays: ReadonlySet<number>
  /** File formula text → model text (prefixes, structured references), for a formula hosted at a cell. */
  formula: (text: string, row: number, col: number) => string
  date1904: boolean
  issues: ImportIssues
  budget?: SheetReadBudget
}

export interface HyperlinkRef {
  range: CellRange
  rid?: string
  location?: string
  tooltip?: string
}

export type ReadSheet = Omit<SheetSnapshot, 'id' | 'name' | 'state' | 'threads' | 'drawings'>

export interface WorksheetRead {
  sheet: ReadSheet
  hyperlinks: HyperlinkRef[]
  drawingRid?: string
  legacyDrawingRid?: string
  tableRids: string[]
  /** Whether the sheet had print headers or footers. */
  headerFooter: boolean
}

/** Pixels from Excel's column width in characters (max digit width 7 px, Calibri 11 / Arial 10). */
export function columnWidthToPixels(width: number): number {
  return Math.max(0, Math.trunc(((256 * width + Math.trunc(128 / 7)) / 256) * 7))
}

/** Excel's column width in characters for pixels (what Excel writes for a column dragged to that size). */
export function pixelsToColumnWidth(pixels: number): number {
  const characters = Math.trunc(((pixels - 5) / 7) * 100 + 0.5) / 100
  return Math.max(0, Math.trunc(((characters * 7 + 5) / 7) * 256) / 256)
}

const round2 = (value: number) => Math.round(value * 100) / 100
const pointsToPx = (points: number) => round2(points * 4 / 3)

const ERRORS: ReadonlySet<string> = new Set(ERROR_CODES)

/** A cell's position as one number, for maps (rows × the column limit). */
const positionId = (row: number, col: number) => row * MAX_COLUMNS + col

function parseSqref(text: string | undefined): CellRange[] {
  if (!text) return []
  return text.trim().split(/\s+/).flatMap((part) => {
    const range = parseRange(part.replace(/\$/g, ''))
    return range ? [range] : []
  })
}

function isoToSerial(text: string, date1904: boolean): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?/.exec(text)
  if (!match) {
    const time = /^T?(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?/.exec(text)
    return time ? (Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3] ?? 0)) / 86_400 : null
  }
  const seconds = Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0)
  const serial = dateToSerial(Number(match[1]), Number(match[2]), Number(match[3]), seconds)
  return date1904 ? serial - 1462 : serial
}

interface SharedFormula {
  formula: string
  row: number
  col: number
}

/** A cell's content from its `<c>` element; null for an empty cell. */
function readCellContent(
  node: XNode,
  row: number,
  col: number,
  context: SheetReadContext,
  shared: Map<string, SharedFormula>,
  arrays: CellRange[],
): CellContent | null {
  const type = node.attrs.t ?? 'n'
  const f = child(node, 'f')
  const v = child(node, 'v')
  const raw = v ? v.text : undefined

  const literal = (): CellContent | null => {
    switch (type) {
      case 's': {
        const entry = raw === undefined ? undefined : context.strings[Number(raw)]
        if (!entry) return null
        return entry.runs ? { r: entry.runs } : entry.text === '' ? null : { v: entry.text }
      }
      case 'inlineStr': {
        const inline = readStringItem(child(node, 'is'), context)
        return inline.runs ? { r: inline.runs } : inline.text === '' ? null : { v: inline.text }
      }
      case 'b':
        return raw === undefined ? null : { v: raw.trim() === '1' || raw.trim().toLowerCase() === 'true' }
      case 'e':
        return raw && ERRORS.has(raw.trim().toUpperCase()) ? { v: raw.trim().toUpperCase(), t: 'e' } : null
      case 'str':
        return raw === undefined || raw === '' ? null : { v: raw }
      case 'd': {
        const serial = raw === undefined ? null : isoToSerial(raw.trim(), context.date1904)
        return serial === null ? null : { v: serial }
      }
      default: {
        if (raw === undefined || raw.trim() === '') return null
        const number = Number(raw)
        return Number.isFinite(number) ? { v: number } : null
      }
    }
  }

  if (f) {
    const kind = f.attrs.t
    if (kind === 'dataTable') {
      context.issues.add('data_tables')
      return literal()
    }
    const text = f.text
    if (kind === 'shared' && f.attrs.si !== undefined) {
      const si = f.attrs.si
      if (!text.trim()) {
        const master = shared.get(si)
        return master ? { f: translateFormula(master.formula, row - master.row, col - master.col) } : literal()
      }
      if (hasExternalReference(text)) {
        context.issues.add('external_links')
        return literal()
      }
      const formula = context.formula(text, row, col)
      shared.set(si, { formula, row, col })
      return { f: formula }
    }
    if (!text.trim()) return literal()
    if (hasExternalReference(text)) {
      context.issues.add('external_links')
      return literal()
    }
    const formula = context.formula(text, row, col)
    if (kind === 'array') {
      const range = f.attrs.ref ? parseRange(f.attrs.ref.replace(/\$/g, '')) : { startRow: row, startColumn: col, endRow: row, endColumn: col }
      if (range) arrays.push(range)
      const cm = numAttr(node, 'cm')
      if (cm !== undefined && context.dynamicArrays.has(cm)) return { f: formula, d: true }
      const rows = range ? range.endRow - range.startRow + 1 : 1
      const cols = range ? range.endColumn - range.startColumn + 1 : 1
      return { f: formula, a: { rows, cols } }
    }
    return { f: formula }
  }
  return literal()
}

/** A shared string or inline string (`<si>`, `<is>`): plain text, or rich text runs. */
export function readStringItem(node: XNode | null, context: { colors: ColorContext; styles: ReadStyles }): SharedString {
  if (!node) return { text: '' }
  const runs = node.children.filter((item) => item.name === 'r')
  if (!runs.length) return { text: textOf(child(node, 't')) }
  const parsed: RichTextRun[] = runs.map((run) => {
    const font = readRunFont(child(run, 'rPr'), context.colors, context.styles.defaultFont)
    return font ? { t: textOf(child(run, 't')), font } : { t: textOf(child(run, 't')) }
  })
  const text = parsed.map((run) => run.t).join('')
  const normalized = normalizeRuns(parsed)
  return normalized ? { text, runs: normalized } : { text }
}

/** `<t>` text, with `_xHHHH_` escapes (Excel's way of writing control characters) decoded. */
export function textOf(node: XNode | null): string {
  if (!node) return ''
  const text = node.text
  return text.includes('_x') ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))) : text
}

// Sections ---------------------------------------------------------------------------------------

const PERMISSIONS: readonly ProtectionPermission[] = [
  'formatCells', 'formatColumns', 'formatRows', 'insertColumns', 'insertRows', 'insertHyperlinks', 'deleteColumns', 'deleteRows',
  'sort', 'autoFilter', 'pivotTables', 'objects', 'scenarios',
]

export function readPassword(node: XNode, prefix = ''): ProtectionPassword | undefined {
  const name = (base: string) => prefix ? `${prefix}${base[0]!.toUpperCase()}${base.slice(1)}` : base
  const password: ProtectionPassword = {}
  const legacy = node.attrs[prefix ? `${prefix}Password` : 'password']
  if (legacy) password.legacy = legacy
  const algorithm = node.attrs[name('algorithmName')]
  if (algorithm) password.algorithm = algorithm
  const hash = node.attrs[name('hashValue')]
  if (hash) password.hash = hash
  const salt = node.attrs[name('saltValue')]
  if (salt) password.salt = salt
  const spin = numAttr(node, name('spinCount'))
  if (spin !== undefined) password.spinCount = spin
  return Object.keys(password).length ? password : undefined
}

function readProtection(node: XNode, ranges: XNode | null): SnapshotProtection | null {
  if (!boolAttr(node, 'sheet')) return null
  const allow: Partial<Record<ProtectionPermission, boolean>> = {}
  // Attributes say what is protected (1 = locked); the model lists what stays allowed.
  for (const permission of PERMISSIONS) {
    const locked = boolAttr(node, permission, permission !== 'objects' && permission !== 'scenarios')
    if (!locked) allow[permission] = true
  }
  if (!boolAttr(node, 'selectLockedCells')) allow.selectLockedCells = true
  if (!boolAttr(node, 'selectUnlockedCells')) allow.selectUnlockedCells = true
  const protection: SnapshotProtection = { allow }
  const password = readPassword(node)
  if (password) protection.password = password
  const list = children(ranges, 'protectedRange').flatMap((item) => {
    const range = parseSqref(item.attrs.sqref)[0]
    if (!range) return []
    const rangePassword = readPassword(item)
    return [{ name: item.attrs.name ?? 'Range', range, ...(rangePassword ? { password: rangePassword } : {}) }]
  })
  if (list.length) protection.ranges = list
  return protection
}

const OPERATORS = new Set<ComparisonOperator>(['between', 'notBetween', 'equal', 'notEqual', 'greaterThan', 'lessThan', 'greaterThanOrEqual', 'lessThanOrEqual'])
const TIME_PERIODS = new Set<TimePeriod>([
  'today', 'yesterday', 'tomorrow', 'last7Days', 'thisWeek', 'lastWeek', 'nextWeek',
  'thisMonth', 'lastMonth', 'nextMonth',
])

function readCfvo(node: XNode): Cfvo {
  const type = node.attrs.type ?? 'num'
  const cfvo: Cfvo = { type: (['min', 'max', 'num', 'percent', 'percentile', 'formula', 'autoMin', 'autoMax'].includes(type) ? type : 'num') as Cfvo['type'] }
  if (node.attrs.val !== undefined && !['min', 'max', 'autoMin', 'autoMax'].includes(cfvo.type)) cfvo.value = node.attrs.val
  if (node.attrs.gte === '0') cfvo.gte = false
  return cfvo
}

function readConditionalFormats(nodes: XNode[], context: SheetReadContext): SheetSnapshot['conditionalFormats'] {
  const out: SheetSnapshot['conditionalFormats'] = []
  for (const node of nodes) {
    const ranges = parseSqref(node.attrs.sqref)
    if (!ranges.length) continue
    const anchor = ranges[0]!
    for (const rule of children(node, 'cfRule')) {
      const parsed = readRule(rule, anchor, context)
      if (!parsed) continue
      const format: Omit<ConditionalFormat, 'ranges'> = { priority: numAttr(rule, 'priority') ?? out.length + 1, rule: parsed }
      if (boolAttr(rule, 'stopIfTrue')) format.stopIfTrue = true
      out.push({ id: `cf${out.length}`, ranges, ...format })
    }
  }
  // Priorities as ranks 1..n (files often skip numbers, and the writer renumbers anyway).
  return out
    .map((format, index) => ({ format, index }))
    .sort((a, b) => a.format.priority - b.format.priority || a.index - b.index)
    .map(({ format }, rank) => ({ ...format, priority: rank + 1 }))
}

function readRule(rule: XNode, anchor: CellRange, context: SheetReadContext): ConditionalRule | null {
  const dxfId = numAttr(rule, 'dxfId')
  const style: DifferentialStyle = dxfId === undefined ? {} : context.styles.dxfs[dxfId] ?? {}
  const formulas = children(rule, 'formula').map((item) => context.formula(item.text, anchor.startRow, anchor.startColumn))
  switch (rule.attrs.type) {
    case 'cellIs': {
      const operator = rule.attrs.operator as ComparisonOperator
      return OPERATORS.has(operator) && formulas.length ? { type: 'cellIs', operator, formulas, style } : null
    }
    case 'expression':
      return formulas[0] ? { type: 'expression', formula: formulas[0], style } : null
    case 'containsText':
    case 'notContainsText':
    case 'beginsWith':
    case 'endsWith': {
      const operator = rule.attrs.type === 'containsText' ? 'contains' : rule.attrs.type === 'notContainsText' ? 'notContains' : rule.attrs.type
      return { type: 'text', operator: operator as 'contains', text: rule.attrs.text ?? '', style }
    }
    case 'containsBlanks': return { type: 'blanks', style }
    case 'notContainsBlanks': return { type: 'noBlanks', style }
    case 'containsErrors': return { type: 'errors', style }
    case 'notContainsErrors': return { type: 'noErrors', style }
    case 'duplicateValues': return { type: 'duplicates', style }
    case 'uniqueValues': return { type: 'unique', style }
    case 'top10': {
      const out: ConditionalRule = { type: 'top10', rank: numAttr(rule, 'rank') ?? 10, style }
      if (boolAttr(rule, 'percent')) out.percent = true
      if (boolAttr(rule, 'bottom')) out.bottom = true
      return out
    }
    case 'aboveAverage': {
      const out: ConditionalRule = { type: 'aboveAverage', style }
      if (rule.attrs.aboveAverage === '0') out.below = true
      if (boolAttr(rule, 'equalAverage')) out.equal = true
      const stdDev = numAttr(rule, 'stdDev')
      if (stdDev) out.stdDev = stdDev
      return out
    }
    case 'timePeriod': {
      const period = rule.attrs.timePeriod as TimePeriod | undefined
      return period && TIME_PERIODS.has(period) ? { type: 'timePeriod', period, style } : null
    }
    case 'colorScale': {
      const scale = child(rule, 'colorScale')
      const values = children(scale, 'cfvo').map(readCfvo)
      const colors = children(scale, 'color').map((item) => spreadsheetColor(item, context.colors) ?? '#000000')
      if (values.length < 2 || values.length !== colors.length) return null
      return { type: 'colorScale', points: values.map((value, index) => ({ ...value, color: colors[index]! })) }
    }
    case 'dataBar': {
      const bar = child(rule, 'dataBar')
      const values = children(bar, 'cfvo').map(readCfvo)
      const color = spreadsheetColor(child(bar, 'color'), context.colors) ?? '#638EC6'
      if (values.length < 2) return null
      const out: ConditionalRule = { type: 'dataBar', min: values[0]!, max: values[1]!, color }
      if (bar?.attrs.showValue === '0') out.showValue = false
      return out
    }
    case 'iconSet': {
      const set = child(rule, 'iconSet')
      const out: ConditionalRule = { type: 'iconSet', iconSet: set?.attrs.iconSet ?? '3TrafficLights1', thresholds: children(set, 'cfvo').map(readCfvo) }
      if (boolAttr(set, 'reverse')) out.reverse = true
      if (set?.attrs.showValue === '0') out.showValue = false
      return out
    }
    default:
      return null
  }
}

function readValidation(node: XNode, formulas: { formula1?: string; formula2?: string }, ranges: CellRange[]): ReadSheet['validations'][number] | null {
  if (!ranges.length) return null
  const type = (node.attrs.type ?? 'none') === 'none' ? 'any' : node.attrs.type as DataValidation['type']
  if (!['any', 'list', 'whole', 'decimal', 'date', 'time', 'textLength', 'custom'].includes(type)) return null
  const validation: ReadSheet['validations'][number] = { id: '', ranges, type }
  const operator = node.attrs.operator as ComparisonOperator | undefined
  if (operator && operator !== 'between' && OPERATORS.has(operator) && type !== 'list' && type !== 'custom' && type !== 'any') validation.operator = operator
  if (type === 'list' && formulas.formula1 !== undefined) {
    const literal = /^"(.*)"$/s.exec(formulas.formula1.trim())
    if (literal) validation.values = literal[1]!.replace(/""/g, '"').split(',')
    else validation.formula1 = formulas.formula1
  } else if (formulas.formula1 !== undefined) {
    validation.formula1 = formulas.formula1
  }
  const ranged = validation.operator === undefined || validation.operator === 'between' || validation.operator === 'notBetween'
  if (formulas.formula2 !== undefined && type !== 'list' && type !== 'custom' && ranged) validation.formula2 = formulas.formula2
  if (boolAttr(node, 'allowBlank')) validation.allowBlank = true
  // `showDropDown="1"` hides the in-cell dropdown (the name says the opposite).
  if (type === 'list' && boolAttr(node, 'showDropDown')) validation.showDropdown = false
  const errorStyle = node.attrs.errorStyle
  if (errorStyle === 'warning' || errorStyle === 'information') validation.errorStyle = errorStyle
  if (boolAttr(node, 'showErrorMessage')) validation.showError = true
  if (node.attrs.errorTitle) validation.errorTitle = node.attrs.errorTitle
  if (node.attrs.error) validation.error = node.attrs.error
  if (boolAttr(node, 'showInputMessage')) validation.showPrompt = true
  if (node.attrs.promptTitle) validation.promptTitle = node.attrs.promptTitle
  if (node.attrs.prompt) validation.prompt = node.attrs.prompt
  return validation
}

const FILTER_OPERATORS: Record<string, ComparisonOperator> = {
  equal: 'equal', notEqual: 'notEqual', greaterThan: 'greaterThan', greaterThanOrEqual: 'greaterThanOrEqual', lessThan: 'lessThan', lessThanOrEqual: 'lessThanOrEqual',
}

/** A custom filter's operator and value, with wildcard patterns read as text conditions. */
function readCustomFilter(node: XNode): { operator: FilterOperator; value: string } {
  const operator = FILTER_OPERATORS[node.attrs.operator ?? 'equal'] ?? 'equal'
  const value = node.attrs.val ?? ''
  if (operator === 'equal' || operator === 'notEqual') {
    const contains = /^\*(.+)\*$/.exec(value)
    if (contains && !/[*?]/.test(contains[1]!.replace(/~[*?]/g, ''))) return { operator: operator === 'equal' ? 'contains' : 'notContains', value: contains[1]! }
    const begins = /^([^*?]+)\*$/.exec(value)
    if (begins && operator === 'equal') return { operator: 'beginsWith', value: begins[1]! }
    const ends = /^\*([^*?]+)$/.exec(value)
    if (ends && operator === 'equal') return { operator: 'endsWith', value: ends[1]! }
  }
  return { operator, value }
}

function readFilter(node: XNode, context: SheetReadContext): ReadSheet['filter'] {
  const range = parseRange((node.attrs.ref ?? '').replace(/\$/g, ''))
  if (!range) return null
  const columns: Array<{ col: number } & FilterCriteria> = []
  for (const column of children(node, 'filterColumn')) {
    const colId = numAttr(column, 'colId')
    if (colId === undefined) continue
    const criteria: FilterCriteria = {}
    const filters = child(column, 'filters')
    if (filters) {
      criteria.values = children(filters, 'filter').map((item) => item.attrs.val ?? '')
      if (boolAttr(filters, 'blank')) criteria.blanks = true
    }
    const custom = child(column, 'customFilters')
    if (custom) {
      criteria.conditions = children(custom, 'customFilter').map(readCustomFilter)
      if (boolAttr(custom, 'and')) criteria.and = true
    }
    const top = child(column, 'top10')
    if (top) criteria.top = { count: numAttr(top, 'val') ?? 10, ...(boolAttr(top, 'percent') ? { percent: true } : {}), ...(top.attrs.top === '0' ? { bottom: true } : {}) }
    const dynamic = child(column, 'dynamicFilter')?.attrs.type
    if (dynamic) criteria.dynamic = dynamic
    const color = child(column, 'colorFilter')
    if (color) {
      const dxf = context.styles.dxfs[numAttr(color, 'dxfId') ?? -1]
      const font = color.attrs.cellColor === '0'
      const value = font ? dxf?.font?.color : dxf?.fill?.color
      if (value) criteria.color = font ? { color: value, font: true } : { color: value }
    }
    if (Object.keys(criteria).length) columns.push({ col: range.startColumn + colId, ...criteria })
  }
  return { range, columns }
}

function readSort(node: XNode | null): ReadSheet['sort'] {
  if (!node) return null
  const range = parseRange((node.attrs.ref ?? '').replace(/\$/g, ''))
  if (!range) return null
  const keys = children(node, 'sortCondition').flatMap((item) => {
    const key = parseRange((item.attrs.ref ?? '').replace(/\$/g, ''))
    return key ? [boolAttr(item, 'descending') ? { col: key.startColumn, descending: true } : { col: key.startColumn }] : []
  })
  if (!keys.length) return null
  return { range, keys, ...(boolAttr(node, 'caseSensitive') ? { caseSensitive: true } : {}) }
}

// The worksheet -----------------------------------------------------------------------------------

/** Reads a worksheet part. */
export function readWorksheet(xml: string, context: SheetReadContext): WorksheetRead {
  const scanner = new XmlScanner(xml)
  const cells = new Map<number, SnapshotCell>()
  const rows = new Map<number, RowMeta>()
  const cols: Array<{ min: number; max: number; meta: RowMeta }> = []
  const merges: CellRange[] = []
  const shared = new Map<string, SharedFormula>()
  const arrays: CellRange[] = []
  const cfNodes: XNode[] = []
  const validationNodes: Array<{ node: XNode; formula1?: string; formula2?: string; ranges: CellRange[] }> = []
  const hyperlinks: HyperlinkRef[] = []
  const tableRids: string[] = []
  let drawingRid: string | undefined
  let legacyDrawingRid: string | undefined
  let headerFooter = false
  let maxRow = -1
  let maxCol = -1
  let defaultRowHeight = 20
  let defaultColWidth = 64
  let tabColor: string | null = null
  let frozenRows = 0
  let frozenCols = 0
  let showGridlines = true
  let zoom = 100
  let rightToLeft = false
  let filter: ReadSheet['filter'] = null
  let sort: ReadSheet['sort'] = null
  let protection: SnapshotProtection | null = null
  let protectionNode: XNode | null = null
  let protectedRanges: XNode | null = null

  const budget = context.budget
  const maxAllowedRows = budget ? Math.min(MAX_ROWS, budget.maxRows) : MAX_ROWS
  const maxAllowedCols = budget ? Math.min(MAX_COLUMNS, budget.maxColumns) : MAX_COLUMNS

  const touch = (row: number, col: number): SnapshotCell => {
    const id = positionId(row, col)
    let cell = cells.get(id)
    if (!cell) {
      if (budget && ++budget.cells > budget.maxCells) budget.tooLarge(`Workbook exceeds ${budget.maxCells} cells`)
      cell = { row, col }
      cells.set(id, cell)
    }
    return cell
  }
  const insideArray = (row: number, col: number) => arrays.some((range) =>
    row >= range.startRow && row <= range.endRow && col >= range.startColumn && col <= range.endColumn && !(row === range.startRow && col === range.startColumn))

  const readSheetData = () => {
    let row = -1
    for (let token = scanner.next(); token; token = scanner.next()) {
      if (token.type === 'close' && token.name === 'sheetData') return
      if (token.type !== 'open') continue
      if (token.name === 'row') {
        const r = numAttr({ attrs: token.attrs } as XNode, 'r')
        row = r !== undefined ? r - 1 : row + 1
        if (row < 0 || row >= MAX_ROWS) {
          scanner.skipElement(token)
          continue
        }
        const meta: RowMeta = {}
        const attrs = token.attrs
        const height = attrs.ht !== undefined ? Number(attrs.ht) : undefined
        if (height !== undefined && Number.isFinite(height) && (attrs.customHeight === '1' || attrs.customHeight === 'true' || Math.abs(pointsToPx(height) - defaultRowHeight) >= 1)) meta.size = pointsToPx(height)
        if (attrs.hidden === '1' || attrs.hidden === 'true') meta.hidden = true
        const level = Number(attrs.outlineLevel ?? 0)
        if (level > 0) meta.level = Math.min(7, level)
        if (attrs.collapsed === '1' || attrs.collapsed === 'true') meta.collapsed = true
        if ((attrs.customFormat === '1' || attrs.customFormat === 'true') && attrs.s !== undefined) {
          const style = context.styles.xfStyleIds[Number(attrs.s)]
          if (style) meta.style = style
        }
        if (Object.keys(meta).length) {
          if (row >= maxAllowedRows) budget?.tooLarge(`Worksheet row ${row + 1} exceeds limit of ${maxAllowedRows}`)
          rows.set(row, meta)
          maxRow = Math.max(maxRow, row)
        }
        if (token.selfClosing) continue
        let col = -1
        for (let inner = scanner.next(); inner; inner = scanner.next()) {
          if (inner.type === 'close' && inner.name === 'row') break
          if (inner.type !== 'open') continue
          if (inner.name !== 'c') {
            scanner.skipElement(inner)
            continue
          }
          const node = scanner.readElement(inner)
          const at = node.attrs.r ? parseCellAddress(node.attrs.r) : null
          if (at) {
            col = at.column
            if (at.row !== row) continue
          } else {
            col += 1
          }
          if (col < 0 || col >= MAX_COLUMNS) continue
          const style = node.attrs.s !== undefined ? context.styles.xfStyleIds[Number(node.attrs.s)] ?? null : null
          const content = insideArray(row, col) ? null : readCellContent(node, row, col, context, shared, arrays)
          if (!content && !style) continue
          if (row >= maxAllowedRows) budget?.tooLarge(`Worksheet row ${row + 1} exceeds limit of ${maxAllowedRows}`)
          if (col >= maxAllowedCols) budget?.tooLarge(`Worksheet column ${col + 1} exceeds limit of ${maxAllowedCols}`)
          const cell = touch(row, col)
          if (content) cell.content = content
          if (style) cell.style = style
          maxRow = Math.max(maxRow, row)
          maxCol = Math.max(maxCol, col)
        }
      } else {
        scanner.skipElement(token)
      }
    }
  }

  let depth = 0
  for (let token: XToken | null = scanner.next(); token; token = scanner.next()) {
    if (token.type === 'close') {
      depth--
      continue
    }
    if (token.type !== 'open') continue
    if (depth === 0) {
      // The worksheet element itself.
      if (!token.selfClosing) depth = 1
      continue
    }
    if (token.name === 'sheetData') {
      if (!token.selfClosing) readSheetData()
      continue
    }
    const node = scanner.readElement(token)
    switch (node.name) {
      case 'sheetPr': {
        const color = spreadsheetColor(child(node, 'tabColor'), context.colors)
        if (color) tabColor = color
        break
      }
      case 'sheetViews': {
        const view = child(node, 'sheetView')
        if (!view) break
        showGridlines = view.attrs.showGridLines !== '0' && view.attrs.showGridLines !== 'false'
        zoom = numAttr(view, 'zoomScale') ?? 100
        rightToLeft = boolAttr(view, 'rightToLeft')
        const pane = child(view, 'pane')
        if (pane && (pane.attrs.state === 'frozen' || pane.attrs.state === 'frozenSplit')) {
          frozenRows = Math.max(0, Math.round(numAttr(pane, 'ySplit') ?? 0))
          frozenCols = Math.max(0, Math.round(numAttr(pane, 'xSplit') ?? 0))
        }
        break
      }
      case 'sheetFormatPr': {
        const height = numAttr(node, 'defaultRowHeight')
        if (height) defaultRowHeight = pointsToPx(height)
        const width = numAttr(node, 'defaultColWidth')
        const base = numAttr(node, 'baseColWidth')
        if (width) defaultColWidth = columnWidthToPixels(width)
        // Excel pads the base width by 5px and rounds up to a multiple of 8px (8 → 64px).
        else if (base !== undefined) defaultColWidth = Math.ceil((base * 7 + 5) / 8) * 8
        break
      }
      case 'cols':
        for (const item of children(node, 'col')) {
          const min = (numAttr(item, 'min') ?? 1) - 1
          const max = Math.min(MAX_COLUMNS, numAttr(item, 'max') ?? min + 1) - 1
          if (min < 0 || max < min) continue
          const meta: RowMeta = {}
          const width = numAttr(item, 'width')
          if (width !== undefined && (boolAttr(item, 'customWidth') || columnWidthToPixels(width) !== defaultColWidth)) meta.size = columnWidthToPixels(width)
          if (boolAttr(item, 'hidden')) meta.hidden = true
          const level = numAttr(item, 'outlineLevel') ?? 0
          if (level > 0) meta.level = Math.min(7, level)
          if (boolAttr(item, 'collapsed')) meta.collapsed = true
          const style = item.attrs.style !== undefined ? context.styles.xfStyleIds[Number(item.attrs.style)] : null
          if (style) meta.style = style
          if (Object.keys(meta).length) cols.push({ min, max, meta })
        }
        break
      case 'sheetProtection':
        protectionNode = node
        break
      case 'protectedRanges':
        protectedRanges = node
        break
      case 'autoFilter':
        filter = readFilter(node, context)
        sort ??= readSort(child(node, 'sortState'))
        break
      case 'sortState':
        sort = readSort(node)
        break
      case 'mergeCells':
        for (const item of children(node, 'mergeCell')) {
          const range = parseRange((item.attrs.ref ?? '').replace(/\$/g, ''))
          if (!range) continue
          const normalized = normalizeRange(range)
          if (normalized.endRow >= maxAllowedRows) budget?.tooLarge(`Merge row ${normalized.endRow + 1} exceeds limit of ${maxAllowedRows}`)
          if (normalized.endColumn >= maxAllowedCols) budget?.tooLarge(`Merge column ${normalized.endColumn + 1} exceeds limit of ${maxAllowedCols}`)
          if (budget && ++budget.merges > budget.maxMerges) budget.tooLarge(`Workbook exceeds ${budget.maxMerges} merged ranges`)
          merges.push(normalized)
        }
        break
      case 'conditionalFormatting':
        cfNodes.push(node)
        break
      case 'dataValidations':
        for (const item of children(node, 'dataValidation')) {
          const ranges = parseSqref(item.attrs.sqref)
          const anchor = ranges[0]
          const formula = (tag: string) => {
            const element = child(item, tag)
            return element && anchor ? context.formula(element.text, anchor.startRow, anchor.startColumn) : undefined
          }
          validationNodes.push({ node: item, formula1: formula('formula1'), formula2: formula('formula2'), ranges })
        }
        break
      case 'hyperlinks':
        for (const item of children(node, 'hyperlink')) {
          const range = parseRange((item.attrs.ref ?? '').replace(/\$/g, ''))
          if (!range) continue
          hyperlinks.push({
            range,
            ...(item.attrs['r:id'] ? { rid: item.attrs['r:id'] } : {}),
            ...(item.attrs.location ? { location: item.attrs.location } : {}),
            ...(item.attrs.tooltip ? { tooltip: item.attrs.tooltip } : {}),
          })
        }
        break
      case 'headerFooter':
        headerFooter = node.children.some((item) => textContent(item).trim() !== '')
        break
      case 'drawing':
        drawingRid = node.attrs['r:id']
        break
      case 'legacyDrawing':
        legacyDrawingRid = node.attrs['r:id']
        break
      case 'tableParts':
        for (const item of children(node, 'tablePart')) if (item.attrs['r:id']) tableRids.push(item.attrs['r:id'])
        break
      case 'oleObjects':
        context.issues.add('embedded_objects', children(node, 'oleObject').length + children(node, 'mc:AlternateContent').length || 1)
        break
      case 'controls':
        context.issues.add('form_controls', children(node, 'control').length + children(node, 'mc:AlternateContent').length || 1)
        break
      case 'mc:AlternateContent':
        // Wrapped controls or objects (Excel 2010+).
        if (descendants(node, 'oleObject').length) context.issues.add('embedded_objects')
        else if (descendants(node, 'control').length) context.issues.add('form_controls')
        break
      case 'extLst':
        readExtensions(node, context, validationNodes)
        break
      default:
        break
    }
  }

  if (protectionNode) protection = readProtection(protectionNode, protectedRanges)

  const validations = validationNodes.flatMap(({ node, formula1, formula2, ranges }, index) => {
    const validation = readValidation(node, { formula1, formula2 }, ranges)
    return validation ? [{ ...validation, id: `dv${index}` }] : []
  })

  // Grid: at least the defaults, and enough for contents, styled rows, and (bounded) column specs.
  const colSpecMax = cols.reduce((max, spec) => spec.max < 1024 ? Math.max(max, spec.max) : max, -1)
  let rowCount = Math.max(1000, maxRow + 1)
  let colCount = Math.max(26, maxCol + 1, colSpecMax + 1)
  for (const range of merges) {
    if (range.endRow + 1 > rowCount) rowCount = range.endRow + 1
    if (range.endColumn + 1 > colCount) colCount = range.endColumn + 1
  }
  colCount = Math.min(MAX_COLUMNS, colCount)
  if (rowCount > maxAllowedRows) budget?.tooLarge(`Worksheet rows (${rowCount}) exceed limit of ${maxAllowedRows}`)
  if (colCount > maxAllowedCols) budget?.tooLarge(`Worksheet columns (${colCount}) exceed limit of ${maxAllowedCols}`)
  // Deduplicate `<col>` ranges per column index (later `<col>` overrides earlier, capped at colCount).
  const colMetaMap = new Map<number, RowMeta>()
  for (let s = cols.length - 1; s >= 0 && colMetaMap.size < colCount; s--) {
    const spec = cols[s]!
    const end = Math.min(spec.max, colCount - 1)
    for (let index = spec.min; index <= end; index++) {
      if (!colMetaMap.has(index)) colMetaMap.set(index, spec.meta)
    }
  }
  const colMeta: ReadSheet['cols'] = [...colMetaMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, meta]) => ({ index, ...meta }))

  return {
    sheet: {
      tabColor,
      rowCount,
      colCount,
      frozenRows,
      frozenCols,
      defaultRowHeight,
      defaultColWidth,
      showGridlines,
      zoom,
      rightToLeft,
      rows: [...rows].sort(([a], [b]) => a - b).map(([index, meta]) => ({ index, ...meta })),
      cols: colMeta,
      cells: [...cells.values()].sort((a, b) => a.row - b.row || a.col - b.col),
      merges,
      conditionalFormats: readConditionalFormats(cfNodes, context),
      validations,
      filter,
      sort,
      protection,
    },
    hyperlinks,
    drawingRid,
    legacyDrawingRid,
    tableRids,
    headerFooter,
  }
}

/** Excel 2010+ extensions: data validations that refer to other sheets, sparklines, slicers. */
function readExtensions(node: XNode, context: SheetReadContext, validations: Array<{ node: XNode; formula1?: string; formula2?: string; ranges: CellRange[] }>): void {
  for (const ext of children(node, 'ext')) {
    for (const item of ext.children) {
      if (item.name === 'x14:dataValidations') {
        for (const validation of children(item, 'x14:dataValidation')) {
          const ranges = parseSqref(child(validation, 'xm:sqref')?.text)
          const anchor = ranges[0]
          const formula = (tag: string) => {
            const element = child(child(validation, tag), 'xm:f')
            return element && anchor ? context.formula(element.text, anchor.startRow, anchor.startColumn) : undefined
          }
          validations.push({ node: validation, formula1: formula('x14:formula1'), formula2: formula('x14:formula2'), ranges })
        }
      } else if (item.name === 'x14:sparklineGroups') {
        context.issues.add('sparklines', children(item, 'x14:sparklineGroup').length)
      } else if (item.name === 'x14:slicerList' || item.name.endsWith('slicerList') || item.name.endsWith('timelineRefs')) {
        context.issues.add('slicers', Math.max(1, item.children.length))
      }
    }
  }
}
