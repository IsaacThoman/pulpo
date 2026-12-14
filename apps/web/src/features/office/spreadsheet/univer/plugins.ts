/**
 * Sync for Univer's plugin state (conditional formats, data validation, the filter, notes,
 * threaded comments, images) with the workbook model.
 *
 * Each plugin is a keyed collection compared in Univer's form: the model value is projected with
 * `toUniver`, Univer's value is normalized to the same shape, and only items whose projections
 * differ are written either way. `fromUniver` keeps the previous model value when Univer still
 * shows its projection, so what Univer cannot represent (a `cellIs` rule against a formula, a
 * top-10 filter, a one-cell anchor) survives a round trip untouched.
 */
import {
  DataValidationErrorStyle,
  DataValidationType,
  type IDocumentBody,
  type IRange,
  type Worksheet,
} from '@univerjs/core'
import { ui } from '@/i18n/ui'
import { serializeListOptions, deserializeListOptions } from '@univerjs/sheets'
import { ConditionalFormattingRuleModel } from '@univerjs/sheets-conditional-formatting'
import { SheetDataValidationModel } from '@univerjs/sheets-data-validation'
import { SheetsFilterService } from '@univerjs/sheets-filter'
import { SheetsNoteModel } from '@univerjs/sheets-note'
import { SheetsThreadCommentModel } from '@univerjs/sheets-thread-comment'
import { ISheetDrawingService } from '@univerjs/sheets-drawing'
import {
  formatCellAddress,
  SHEET_FIELDS,
  normalizeColor,
  parseCellAddress,
  stableStringify,
  type CellComment,
  type CellNote,
  type CellRange,
  type Cfvo,
  type ConditionalFormat,
  type ConditionalRule,
  type DataValidation,
  type DifferentialStyle,
  type Drawing,
  type DrawingAnchor,
  type FilterCriteria,
  type IdRange,
  type ImageDrawing,
  type Sheet,
  type SheetAxes,
} from '@pulpo/office/spreadsheet'
import { styleFromUniver, styleToUniver } from './convert'
import type { SheetBridge } from './bridge'

type SheetMapField = 'condFormats' | 'validations' | 'notes' | 'comments' | 'drawings'

export interface PluginSync {
  id: string
  /** Sheet maps this plugin owns: remote changes to them re-push it. */
  fields: SheetMapField[]
  /** Plain sheet keys this plugin owns. */
  metaKeys?: string[]
  /** Univer mutations that change this plugin's state. */
  mutations: string[]
  /** Univer → model, for one sheet (inside the bridge's transaction). */
  pull(bridge: SheetBridge, sheetId: string): void
  /** Model → Univer, for one sheet. */
  push(bridge: SheetBridge, sheetId: string): void
  /** A description of how Univer and the model differ, or null. */
  diff(bridge: SheetBridge, sheetId: string): string | null
}

const same = (a: unknown, b: unknown) => stableStringify(a ?? null) === stableStringify(b ?? null)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** JSON-clean: drops undefined fields so projections compare by value. */
const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value ?? null)) as T

interface Ctx {
  bridge: SheetBridge
  sheetId: string
  sheet: Sheet
  axes: SheetAxes
  worksheet: Worksheet
}

function context(bridge: SheetBridge, sheetId: string): Ctx | null {
  const sheet = bridge.sheet(sheetId)
  const worksheet = bridge.worksheet(sheetId)
  const axes = bridge.axes(sheetId)
  return sheet && worksheet && axes ? { bridge, sheetId, sheet, axes, worksheet } : null
}

function get<T>(bridge: SheetBridge, token: unknown): T | null {
  try {
    return bridge.univer.__getInjector().get(token as never) as T
  } catch {
    return null
  }
}

const plainRange = (range: IRange | CellRange): CellRange => ({ startRow: range.startRow, startColumn: range.startColumn, endRow: range.endRow, endColumn: range.endColumn })

function idRanges(ctx: Ctx, ranges: readonly IRange[]): IdRange[] {
  return ranges.map((range) => ctx.axes.toIdRange(plainRange(range))).filter((range): range is IdRange => range !== null)
}

function resolveRanges(ctx: Ctx, ranges: readonly IdRange[]): CellRange[] {
  return ranges.map((range) => ctx.axes.resolve(range)).filter((range): range is CellRange => range !== null)
}

/** Model formulas have no `=`; Univer's do, except plain numbers. */
const formulaToUniver = (formula: string | undefined): string | undefined => formula === undefined ? undefined : /^-?\d+(\.\d+)?$/.test(formula.trim()) ? formula.trim() : `=${formula}`
const formulaFromUniver = (formula: unknown): string | undefined => typeof formula === 'string' && formula !== '' ? formula.replace(/^=/, '') : typeof formula === 'number' ? String(formula) : undefined

/**
 * A keyed collection synced item by item. `U` is Univer's normalized form; `M` the model value.
 */
interface Collection<M, U> {
  id: string
  fields: SheetMapField[]
  metaKeys?: string[]
  mutations: string[]
  model(ctx: Ctx): Map<string, M>
  univer(ctx: Ctx): Map<string, U>
  toUniver(ctx: Ctx, value: M, key: string, all: Map<string, M>): U | null
  fromUniver(ctx: Ctx, value: U, key: string, previous: M | undefined): M | null
  write(ctx: Ctx, key: string, value: M | null): void
  /** Applies changes to Univer: removals, then additions and updates. */
  apply(ctx: Ctx, changes: { remove: Array<[string, U]>; upsert: Array<[string, U, U | undefined]> }, desired: Map<string, U>): void
  /** Items the pull must leave alone (e.g. drawings that are not images). */
  ownsModel?(value: M): boolean
  pending?(ctx: Ctx, value: U): boolean
}

function projections<M, U>(ctx: Ctx, collection: Collection<M, U>): Map<string, U> {
  const model = collection.model(ctx)
  const out = new Map<string, U>()
  for (const [key, value] of model) {
    if (collection.ownsModel && !collection.ownsModel(value)) continue
    const projected = collection.toUniver(ctx, value, key, model)
    if (projected !== null) out.set(key, clean(projected))
  }
  return out
}

function collectionSync<M, U>(collection: Collection<M, U>): PluginSync {
  return {
    id: collection.id,
    fields: collection.fields,
    metaKeys: collection.metaKeys,
    mutations: collection.mutations,
    pull(bridge, sheetId) {
      const ctx = context(bridge, sheetId)
      if (!ctx) return
      const model = collection.model(ctx)
      const desired = projections(ctx, collection)
      const actual = collection.univer(ctx)
      for (const [key, value] of actual) {
        const normalized = clean(value)
        if (same(desired.get(key), normalized)) continue
        const next = collection.fromUniver(ctx, normalized, key, model.get(key))
        if (next !== null) collection.write(ctx, key, next)
      }
      for (const [key, value] of desired) {
        if (!actual.has(key) && !collection.pending?.(ctx, value)) collection.write(ctx, key, null)
      }
    },
    push(bridge, sheetId) {
      const ctx = context(bridge, sheetId)
      if (!ctx) return
      const desired = projections(ctx, collection)
      const actual = collection.univer(ctx)
      const remove: Array<[string, U]> = []
      const upsert: Array<[string, U, U | undefined]> = []
      for (const [key, value] of actual) if (!desired.has(key)) remove.push([key, value])
      for (const [key, value] of desired) {
        const current = actual.get(key)
        if (current === undefined || !same(clean(current), value)) upsert.push([key, value, current])
      }
      if (remove.length || upsert.length) collection.apply(ctx, { remove, upsert }, desired)
    },
    diff(bridge, sheetId) {
      const ctx = context(bridge, sheetId)
      if (!ctx) return null
      const desired = projections(ctx, collection)
      const actual = collection.univer(ctx)
      const keys = new Set([...desired.keys(), ...actual.keys()])
      for (const key of keys) {
        const a = desired.get(key)
        const b = actual.get(key)
        if (!same(a, b === undefined ? undefined : clean(b))) return `${key}: model ${stableStringify(a ?? null)} univer ${stableStringify(b ?? null)}`
      }
      return null
    },
  }
}

function modelEntries<T>(sheet: Sheet, field: SheetMapField): Map<string, T> {
  const map = sheet.peekMap(field)
  const out = new Map<string, T>()
  if (!map) return out
  for (const [key, value] of map.entries()) if (isRecord(value)) out.set(key, value as T)
  return out
}

function writeEntry(ctx: Ctx, field: SheetMapField, key: string, value: unknown): void {
  // Writes go through the bridge's model (its origin), inside the flush transaction.
  const sheet = ctx.bridge.model.sheet(ctx.sheetId)
  if (!sheet) return
  if (value === null) sheet.peekMap(field)?.delete(key)
  else sheet.mapOf(field).set(key, value as never)
}

// Conditional formatting --------------------------------------------------------------------

interface UCf {
  ranges: CellRange[]
  stopIfTrue: boolean
  /** Position in Univer's list (0 = highest priority). */
  index: number
  rule: Record<string, unknown>
}

const CF_VALUE_TYPES: Record<Cfvo['type'], string> = { min: 'min', max: 'max', num: 'num', percent: 'percent', percentile: 'percentile', formula: 'formula', autoMin: 'min', autoMax: 'max' }

function cfvoToUniver(cfvo: Cfvo): { type: string; value?: number | string } {
  const type = CF_VALUE_TYPES[cfvo.type] ?? 'num'
  if (cfvo.value === undefined || type === 'min' || type === 'max') return { type }
  if (type === 'formula') return { type, value: `=${cfvo.value}` }
  const number = Number(cfvo.value)
  return { type, value: Number.isFinite(number) ? number : `=${cfvo.value}` }
}

function cfvoFromUniver(value: unknown): Cfvo {
  const config = isRecord(value) ? value : {}
  const type = (['min', 'max', 'num', 'percent', 'percentile', 'formula'].includes(String(config.type)) ? config.type : 'num') as Cfvo['type']
  const raw = config.value
  if (type === 'min' || type === 'max' || raw === undefined || raw === null || raw === '') return { type }
  return { type: typeof raw === 'string' && raw.startsWith('=') ? 'formula' : type, value: formulaFromUniver(raw) }
}

const diffStyleToUniver = (style: DifferentialStyle | undefined) => clean(styleToUniver(style ?? null))

function diffStyleFromUniver(value: unknown): DifferentialStyle {
  const style = styleFromUniver(isRecord(value) ? value : null) ?? {}
  const out: DifferentialStyle = {}
  if (style.font) out.font = style.font
  if (style.fill) out.fill = style.fill
  if (style.border) out.border = style.border
  if (style.numFmt) out.numFmt = style.numFmt
  return out
}

const AVERAGE_OPERATORS = { below: 'lessThan', belowEqual: 'lessThanOrEqual', above: 'greaterThan', aboveEqual: 'greaterThanOrEqual' } as const

function cfRuleToUniver(rule: ConditionalRule, topLeft: string): Record<string, unknown> {
  const highlight = (subType: string, extra: Record<string, unknown>, style: DifferentialStyle) => ({ type: 'highlightCell', subType, ...extra, style: diffStyleToUniver(style) })
  switch (rule.type) {
    case 'cellIs': {
      const numbers = rule.formulas.map((formula) => Number(formula))
      const numeric = rule.formulas.length > 0 && numbers.every((number, i) => Number.isFinite(number) && rule.formulas[i]!.trim() !== '')
      if (numeric) {
        const between = rule.operator === 'between' || rule.operator === 'notBetween'
        return highlight('number', { operator: rule.operator, value: between ? [numbers[0] ?? 0, numbers[1] ?? 0] : numbers[0] }, rule.style)
      }
      const [a = '0', b = '0'] = rule.formulas
      const expression = {
        between: `AND(${topLeft}>=(${a}),${topLeft}<=(${b}))`,
        notBetween: `OR(${topLeft}<(${a}),${topLeft}>(${b}))`,
        equal: `${topLeft}=(${a})`,
        notEqual: `${topLeft}<>(${a})`,
        greaterThan: `${topLeft}>(${a})`,
        lessThan: `${topLeft}<(${a})`,
        greaterThanOrEqual: `${topLeft}>=(${a})`,
        lessThanOrEqual: `${topLeft}<=(${a})`,
      }[rule.operator]
      return highlight('formula', { value: `=${expression}` }, rule.style)
    }
    case 'expression':
      return highlight('formula', { value: `=${rule.formula}` }, rule.style)
    case 'text':
      return highlight('text', { operator: { contains: 'containsText', notContains: 'notContainsText', beginsWith: 'beginsWith', endsWith: 'endsWith' }[rule.operator], value: rule.text }, rule.style)
    case 'blanks':
      return highlight('text', { operator: 'containsBlanks' }, rule.style)
    case 'noBlanks':
      return highlight('text', { operator: 'notContainsBlanks' }, rule.style)
    case 'errors':
      return highlight('text', { operator: 'containsErrors' }, rule.style)
    case 'noErrors':
      return highlight('text', { operator: 'notContainsErrors' }, rule.style)
    case 'duplicates':
      return highlight('duplicateValues', {}, rule.style)
    case 'unique':
      return highlight('uniqueValues', {}, rule.style)
    case 'top10':
      return highlight('rank', { isBottom: !!rule.bottom, isPercent: !!rule.percent, value: rule.rank }, rule.style)
    case 'aboveAverage':
      return highlight('average', { operator: rule.below ? (rule.equal ? AVERAGE_OPERATORS.belowEqual : AVERAGE_OPERATORS.below) : (rule.equal ? AVERAGE_OPERATORS.aboveEqual : AVERAGE_OPERATORS.above) }, rule.style)
    case 'timePeriod':
      return highlight('timePeriod', { operator: rule.period }, rule.style)
    case 'colorScale':
      return { type: 'colorScale', config: rule.points.map((point, index) => ({ index, color: point.color, value: cfvoToUniver(point) })) }
    case 'dataBar':
      return {
        type: 'dataBar',
        isShowValue: rule.showValue ?? true,
        config: { min: cfvoToUniver(rule.min), max: cfvoToUniver(rule.max), isGradient: rule.gradient ?? true, positiveColor: rule.color, nativeColor: rule.negativeColor ?? '#FF0000' },
      }
    case 'iconSet': {
      // Univer lists icons from the top band down; the last row is "otherwise".
      const n = rule.thresholds.length
      return {
        type: 'iconSet',
        isShowValue: rule.showValue ?? true,
        config: rule.thresholds.map((_, i) => {
          const threshold = rule.thresholds[n - 1 - i]!
          return {
            operator: i === n - 1 ? 'lessThanOrEqual' : threshold.gte === false ? 'greaterThan' : 'greaterThanOrEqual',
            value: i === n - 1 ? cfvoToUniver(rule.thresholds[1] ?? threshold) : cfvoToUniver(threshold),
            iconType: rule.iconSet,
            iconId: String(rule.reverse ? i : n - 1 - i),
          }
        }),
      }
    }
  }
}

function cfRuleFromUniver(rule: Record<string, unknown>): ConditionalRule | null {
  const style = diffStyleFromUniver(rule.style)
  if (rule.type === 'highlightCell') {
    const value = rule.value
    switch (rule.subType) {
      case 'number': {
        const values = Array.isArray(value) ? value : [value]
        return { type: 'cellIs', operator: (rule.operator ?? 'equal') as never, formulas: values.filter((item) => item !== undefined && item !== null).map(String), style }
      }
      case 'formula':
        return { type: 'expression', formula: formulaFromUniver(value) ?? 'FALSE', style }
      case 'text': {
        switch (rule.operator) {
          case 'containsBlanks': return { type: 'blanks', style }
          case 'notContainsBlanks': return { type: 'noBlanks', style }
          case 'containsErrors': return { type: 'errors', style }
          case 'notContainsErrors': return { type: 'noErrors', style }
          case 'equal': return { type: 'cellIs', operator: 'equal', formulas: [JSON.stringify(String(value ?? ''))], style }
          case 'notEqual': return { type: 'cellIs', operator: 'notEqual', formulas: [JSON.stringify(String(value ?? ''))], style }
          default: {
            const operator = ({ containsText: 'contains', notContainsText: 'notContains', beginsWith: 'beginsWith', endsWith: 'endsWith' } as const)[rule.operator as 'containsText'] ?? 'contains'
            return { type: 'text', operator, text: String(value ?? ''), style }
          }
        }
      }
      case 'duplicateValues': return { type: 'duplicates', style }
      case 'uniqueValues': return { type: 'unique', style }
      case 'rank': return { type: 'top10', rank: Number(value) || 10, ...(rule.isPercent ? { percent: true } : {}), ...(rule.isBottom ? { bottom: true } : {}), style }
      case 'average': {
        const operator = String(rule.operator)
        const below = operator.startsWith('less')
        const equal = operator.endsWith('OrEqual')
        return { type: 'aboveAverage', ...(below ? { below: true } : {}), ...(equal ? { equal: true } : {}), style }
      }
      case 'timePeriod': return { type: 'timePeriod', period: (rule.operator ?? 'today') as never, style }
      default: return null
    }
  }
  if (rule.type === 'colorScale' && Array.isArray(rule.config)) {
    const points = [...rule.config].filter(isRecord).sort((a, b) => Number(a.index) - Number(b.index))
    return { type: 'colorScale', points: points.map((point) => ({ ...cfvoFromUniver(point.value), color: normalizeColor(point.color) ?? '#000000' })) }
  }
  if (rule.type === 'dataBar' && isRecord(rule.config)) {
    const config = rule.config
    return {
      type: 'dataBar',
      min: cfvoFromUniver(config.min),
      max: cfvoFromUniver(config.max),
      color: normalizeColor(config.positiveColor) ?? '#638EC6',
      negativeColor: normalizeColor(config.nativeColor) ?? '#FF0000',
      gradient: !!config.isGradient,
      showValue: rule.isShowValue !== false,
    }
  }
  if (rule.type === 'iconSet' && Array.isArray(rule.config)) {
    const config = rule.config.filter(isRecord)
    const n = config.length
    const thresholds: Cfvo[] = [{ type: 'percent', value: '0' }]
    for (let i = n - 2; i >= 0; i--) {
      const cfvo = cfvoFromUniver(config[i]!.value)
      thresholds.push(config[i]!.operator === 'greaterThan' ? { ...cfvo, gte: false } : cfvo)
    }
    const first = config[0]
    return { type: 'iconSet', iconSet: String(first?.iconType ?? '3Arrows'), thresholds, ...(first && Number(first.iconId) === 0 ? { reverse: true } : {}), showValue: rule.isShowValue !== false }
  }
  return null
}

/** Univer's rule with colors in one spelling (its facade writes `rgb(…)`, the model hex). */
function normalizeUniverRule(rule: Record<string, unknown>): Record<string, unknown> {
  const out = { ...rule }
  if (isRecord(out.style)) out.style = diffStyleToUniver(diffStyleFromUniver(out.style))
  if (out.type === 'colorScale' && Array.isArray(out.config)) out.config = out.config.map((point) => (isRecord(point) ? { ...point, color: normalizeColor(point.color) ?? point.color } : point))
  if (out.type === 'dataBar' && isRecord(out.config)) out.config = { ...out.config, positiveColor: normalizeColor(out.config.positiveColor) ?? out.config.positiveColor, nativeColor: normalizeColor(out.config.nativeColor) ?? out.config.nativeColor }
  return out
}

const CF: Collection<ConditionalFormat, UCf> = {
  id: 'condFormats',
  fields: ['condFormats'],
  mutations: ['sheet.mutation.add-conditional-rule', 'sheet.mutation.delete-conditional-rule', 'sheet.mutation.set-conditional-rule', 'sheet.mutation.move-conditional-rule'],
  model: (ctx) => modelEntries<ConditionalFormat>(ctx.sheet, 'condFormats'),
  univer(ctx) {
    const rules = get<ConditionalFormattingRuleModel>(ctx.bridge, ConditionalFormattingRuleModel)?.getSubunitRules(ctx.bridge.unitId, ctx.sheetId) ?? []
    return new Map(rules.map((rule, index) => [rule.cfId, { ranges: rule.ranges.map(plainRange), stopIfTrue: !!rule.stopIfTrue, index, rule: normalizeUniverRule(rule.rule as unknown as Record<string, unknown>) }]))
  },
  toUniver(ctx, format, key, all) {
    const ranges = resolveRanges(ctx, format.ranges)
    if (!ranges.length) return null
    const ordered = [...all.entries()].filter(([, other]) => resolveRanges(ctx, other.ranges).length > 0).sort(([ka, a], [kb, b]) => a.priority - b.priority || ka.localeCompare(kb))
    const first = ranges[0]!
    return { ranges, stopIfTrue: !!format.stopIfTrue, index: ordered.findIndex(([other]) => other === key), rule: cfRuleToUniver(format.rule, formatCellAddress({ row: first.startRow, column: first.startColumn })) }
  },
  fromUniver(ctx, value, _key, previous) {
    const rule = cfRuleFromUniver(value.rule)
    const ranges = idRanges(ctx, value.ranges)
    if (!rule || !ranges.length) return null
    const next: ConditionalFormat = { ranges, priority: value.index + 1, rule, ...(value.stopIfTrue ? { stopIfTrue: true } : {}) }
    // Keep what Univer cannot show (a cellIs against a formula, stdDev) when only the order moved.
    if (previous && same(cfRuleToUniver(previous.rule, topLeftOf(value.ranges)), value.rule)) next.rule = previous.rule
    return next
  },
  write: (ctx, key, value) => writeEntry(ctx, 'condFormats', key, value),
  apply(ctx, changes, desired) {
    const base = { unitId: ctx.bridge.unitId, subUnitId: ctx.sheetId }
    const toRule = (key: string, value: UCf) => ({ cfId: key, ranges: value.ranges, stopIfTrue: value.stopIfTrue, rule: value.rule })
    const orderChanged = changes.upsert.some(([, value, current]) => !current || current.index !== value.index) || changes.remove.length > 0
    if (!orderChanged) {
      for (const [key, value] of changes.upsert) ctx.bridge.exec('sheet.mutation.set-conditional-rule', { ...base, cfId: key, rule: toRule(key, value) })
      return
    }
    // Univer adds at the front: rebuild the list lowest priority first.
    const existing = get<ConditionalFormattingRuleModel>(ctx.bridge, ConditionalFormattingRuleModel)?.getSubunitRules(ctx.bridge.unitId, ctx.sheetId) ?? []
    for (const rule of [...existing]) ctx.bridge.exec('sheet.mutation.delete-conditional-rule', { ...base, cfId: rule.cfId })
    const ordered = [...desired.entries()].sort(([, a], [, b]) => b.index - a.index)
    for (const [key, value] of ordered) ctx.bridge.exec('sheet.mutation.add-conditional-rule', { ...base, rule: toRule(key, value) })
  },
}

function topLeftOf(ranges: readonly CellRange[]): string {
  const first = ranges[0]
  return first ? formatCellAddress({ row: first.startRow, column: first.startColumn }) : 'A1'
}

// Data validation ---------------------------------------------------------------------------

type UDv = Record<string, unknown> & { ranges: CellRange[] }

const DV_TYPES: Record<DataValidation['type'], string> = {
  any: DataValidationType.ANY, list: DataValidationType.LIST, whole: DataValidationType.WHOLE, decimal: DataValidationType.DECIMAL,
  date: DataValidationType.DATE, time: DataValidationType.TIME, textLength: DataValidationType.TEXT_LENGTH, custom: DataValidationType.CUSTOM, checkbox: DataValidationType.CHECKBOX,
}
const ERROR_STYLES = { stop: DataValidationErrorStyle.STOP, warning: DataValidationErrorStyle.WARNING, information: DataValidationErrorStyle.INFO } as const
const DV_KEYS = ['type', 'operator', 'formula1', 'formula2', 'allowBlank', 'showDropDown', 'errorStyle', 'showErrorMessage', 'errorTitle', 'error', 'showInputMessage', 'promptTitle', 'prompt'] as const

function dvToUniver(ctx: Ctx, validation: DataValidation): UDv | null {
  const ranges = resolveRanges(ctx, validation.ranges)
  if (!ranges.length) return null
  let formula1: string | undefined
  let formula2: string | undefined
  if (validation.type === 'list') formula1 = validation.values ? serializeListOptions(validation.values) : formulaToUniver(validation.formula1)
  else if (validation.type === 'checkbox') {
    formula1 = validation.checked === undefined ? undefined : String(validation.checked)
    formula2 = validation.unchecked === undefined ? undefined : String(validation.unchecked)
  } else if (validation.type === 'custom') formula1 = validation.formula1 === undefined ? undefined : `=${validation.formula1}`
  else {
    formula1 = formulaToUniver(validation.formula1)
    formula2 = formulaToUniver(validation.formula2)
  }
  return clean({
    ranges,
    type: DV_TYPES[validation.type] ?? DataValidationType.ANY,
    operator: validation.operator,
    formula1,
    formula2,
    allowBlank: validation.allowBlank ?? true,
    showDropDown: validation.showDropdown ?? true,
    errorStyle: ERROR_STYLES[validation.errorStyle ?? 'stop'],
    showErrorMessage: validation.showError ?? true,
    errorTitle: validation.errorTitle,
    error: validation.error,
    showInputMessage: validation.showPrompt ?? false,
    promptTitle: validation.promptTitle,
    prompt: validation.prompt,
  })
}

function dvFromUniver(ctx: Ctx, rule: UDv): DataValidation | null {
  const ranges = idRanges(ctx, rule.ranges)
  if (!ranges.length) return null
  const entry = Object.entries(DV_TYPES).find(([, value]) => value === rule.type)
  const type = (entry?.[0] ?? (rule.type === DataValidationType.LIST_MULTIPLE ? 'list' : 'any')) as DataValidation['type']
  const out: DataValidation = { ranges, type }
  const f1 = typeof rule.formula1 === 'string' ? rule.formula1 : undefined
  const f2 = typeof rule.formula2 === 'string' ? rule.formula2 : undefined
  if (type === 'list') {
    if (f1?.startsWith('=')) out.formula1 = f1.slice(1)
    else out.values = deserializeListOptions(f1 ?? '')
  } else if (type === 'checkbox') {
    if (f1 !== undefined && f1 !== '') out.checked = f1
    if (f2 !== undefined && f2 !== '') out.unchecked = f2
  } else {
    if (f1 !== undefined && f1 !== '') out.formula1 = formulaFromUniver(f1)
    if (f2 !== undefined && f2 !== '') out.formula2 = formulaFromUniver(f2)
  }
  if (typeof rule.operator === 'string' && type !== 'list' && type !== 'checkbox' && type !== 'custom' && type !== 'any') out.operator = rule.operator as never
  if (rule.allowBlank === false) out.allowBlank = false
  if (rule.showDropDown === false) out.showDropdown = false
  const style = Object.entries(ERROR_STYLES).find(([, value]) => value === rule.errorStyle)?.[0]
  if (style && style !== 'stop') out.errorStyle = style as never
  if (rule.showErrorMessage === false) out.showError = false
  if (typeof rule.errorTitle === 'string') out.errorTitle = rule.errorTitle
  if (typeof rule.error === 'string') out.error = rule.error
  if (rule.showInputMessage) out.showPrompt = true
  if (typeof rule.promptTitle === 'string') out.promptTitle = rule.promptTitle
  if (typeof rule.prompt === 'string') out.prompt = rule.prompt
  return out
}

const DV: Collection<DataValidation, UDv> = {
  id: 'validations',
  fields: ['validations'],
  mutations: ['data-validation.mutation.addRule', 'data-validation.mutation.removeRule', 'data-validation.mutation.updateRule'],
  model: (ctx) => modelEntries<DataValidation>(ctx.sheet, 'validations'),
  univer(ctx) {
    const rules = get<SheetDataValidationModel>(ctx.bridge, SheetDataValidationModel)?.getRules(ctx.bridge.unitId, ctx.sheetId) ?? []
    return new Map(rules.map((rule) => {
      const record = rule as unknown as Record<string, unknown>
      const picked: UDv = { ranges: rule.ranges.map(plainRange) }
      for (const key of DV_KEYS) if (record[key] !== undefined && record[key] !== '') picked[key] = record[key]
      // Univer serializes default dropdown colors as a comma-separated list of empty strings.
      if (rule.type === DataValidationType.LIST && /^,+$/.test(rule.formula2 ?? '')) delete picked.formula2
      if (picked.allowBlank === undefined) picked.allowBlank = true
      if (picked.showDropDown === undefined) picked.showDropDown = true
      if (picked.showErrorMessage === undefined) picked.showErrorMessage = true
      if (picked.showInputMessage === undefined) picked.showInputMessage = false
      if (picked.errorStyle === undefined) picked.errorStyle = DataValidationErrorStyle.STOP
      return [rule.uid, picked]
    }))
  },
  toUniver: (ctx, validation) => dvToUniver(ctx, validation),
  fromUniver(ctx, value, _key, previous) {
    // `listMultiple` and other Univer-only shapes read as their closest model type.
    if (previous) {
      const projected = dvToUniver(ctx, previous)
      if (projected && same({ ...projected, ranges: null }, { ...value, ranges: null })) return { ...previous, ranges: idRanges(ctx, value.ranges) }
    }
    return dvFromUniver(ctx, value)
  },
  write: (ctx, key, value) => writeEntry(ctx, 'validations', key, value),
  apply(ctx, changes) {
    const base = { unitId: ctx.bridge.unitId, subUnitId: ctx.sheetId }
    const ids = [...changes.remove.map(([key]) => key), ...changes.upsert.filter(([, , current]) => current).map(([key]) => key)]
    if (ids.length) ctx.bridge.exec('data-validation.mutation.removeRule', { ...base, ruleId: ids })
    const rules = changes.upsert.map(([key, value]) => ({ uid: key, ...value }))
    if (rules.length) ctx.bridge.exec('data-validation.mutation.addRule', { ...base, rule: rules })
  },
}

// Filter ------------------------------------------------------------------------------------

interface UFilter {
  range: CellRange
  /** Criteria by absolute column index (without Univer's `colId` offset). */
  columns: Record<string, Record<string, unknown>>
}

interface FilterModelLike {
  getRange(): IRange
  getAllFilterColumns(): Array<[number, { serialize(): Record<string, unknown> }]>
}

function wildcard(operator: string, value: string): { operator?: string; val: string } {
  switch (operator) {
    case 'contains': return { val: `*${value}*` }
    case 'notContains': return { operator: 'notEqual', val: `*${value}*` }
    case 'beginsWith': return { val: `${value}*` }
    case 'endsWith': return { val: `*${value}` }
    case 'equal': return { val: value }
    default: return { operator, val: value }
  }
}

function unwildcard(filter: Record<string, unknown>): { operator: FilterCriteria['conditions'] extends Array<infer C> | undefined ? C extends { operator: infer O } ? O : never : never; value: string } {
  const val = String(filter.val ?? '')
  const operator = typeof filter.operator === 'string' ? filter.operator : 'equal'
  const inner = val.length > 1 && val.startsWith('*') && val.endsWith('*') ? val.slice(1, -1) : null
  if (operator === 'equal' && inner !== null) return { operator: 'contains', value: inner }
  if (operator === 'notEqual' && inner !== null) return { operator: 'notContains', value: inner }
  if (operator === 'equal' && val.endsWith('*') && !val.startsWith('*')) return { operator: 'beginsWith', value: val.slice(0, -1) }
  if (operator === 'equal' && val.startsWith('*') && !val.endsWith('*')) return { operator: 'endsWith', value: val.slice(1) }
  return { operator: operator as never, value: val }
}

function criteriaToUniver(criteria: FilterCriteria): Record<string, unknown> | null {
  const out: Record<string, unknown> = {}
  if (criteria.values || criteria.blanks) out.filters = clean({ filters: criteria.values, blank: criteria.blanks ? true : undefined })
  if (criteria.conditions?.length) {
    out.customFilters = { ...(criteria.and ? { and: 1 } : {}), customFilters: criteria.conditions.slice(0, 2).map((condition) => clean(wildcard(condition.operator, condition.value))) }
  }
  if (criteria.color) out.colorFilters = criteria.color.font ? { cellTextColors: [criteria.color.color] } : { cellFillColors: [criteria.color.color] }
  return Object.keys(out).length ? out : null
}

function criteriaFromUniver(column: Record<string, unknown>): FilterCriteria | null {
  const out: FilterCriteria = {}
  if (isRecord(column.filters)) {
    if (Array.isArray(column.filters.filters)) out.values = column.filters.filters.map(String)
    if (column.filters.blank) out.blanks = true
  }
  if (isRecord(column.customFilters) && Array.isArray(column.customFilters.customFilters)) {
    out.conditions = column.customFilters.customFilters.filter(isRecord).map(unwildcard)
    if (column.customFilters.and) out.and = true
  }
  if (isRecord(column.colorFilters)) {
    const text = column.colorFilters.cellTextColors
    const fill = column.colorFilters.cellFillColors
    if (Array.isArray(text) && typeof text[0] === 'string') out.color = { color: text[0], font: true }
    else if (Array.isArray(fill) && typeof fill[0] === 'string') out.color = { color: fill[0] }
  }
  return Object.keys(out).length ? out : null
}

const FILTER_KEY = 'filter'

const FILTER: Collection<{ range: IdRange; columns?: Record<string, FilterCriteria> }, UFilter> = {
  id: 'filter',
  fields: [],
  metaKeys: ['filter'],
  mutations: ['sheet.mutation.set-filter-range', 'sheet.mutation.set-filter-criteria', 'sheet.mutation.remove-filter'],
  model(ctx) {
    const filter = ctx.sheet.autoFilter()
    return filter ? new Map([[FILTER_KEY, filter]]) : new Map()
  },
  univer(ctx) {
    const filter = get<SheetsFilterService>(ctx.bridge, SheetsFilterService)?.getFilterModel(ctx.bridge.unitId, ctx.sheetId) as FilterModelLike | null | undefined
    if (!filter) return new Map()
    const range = filter.getRange()
    if (!range) return new Map()
    const columns: UFilter['columns'] = {}
    for (const [col, column] of filter.getAllFilterColumns()) {
      const { colId: _offset, ...criteria } = column.serialize()
      columns[String(col)] = criteria
    }
    return new Map([[FILTER_KEY, { range: plainRange(range), columns }]])
  },
  toUniver(ctx, filter) {
    const range = ctx.axes.resolve(filter.range)
    if (!range) return null
    const columns: UFilter['columns'] = {}
    for (const [colId, criteria] of Object.entries(filter.columns ?? {})) {
      const col = ctx.axes.colIndex.get(colId)
      const projected = criteriaToUniver(criteria)
      if (col !== undefined && col >= range.startColumn && col <= range.endColumn && projected) columns[String(col)] = projected
    }
    return { range, columns }
  },
  fromUniver(ctx, value, _key, previous) {
    const range = ctx.axes.toIdRange(value.range)
    if (!range) return null
    const columns: Record<string, FilterCriteria> = {}
    for (const [col, criteria] of Object.entries(value.columns)) {
      const colId = ctx.axes.colIds[Number(col)]
      if (!colId) continue
      const before = previous?.columns?.[colId]
      // Criteria Univer cannot show (top 10, dynamic) stay as they were.
      const kept = before && same(criteriaToUniver(before), clean(criteria)) ? before : criteriaFromUniver(criteria)
      if (kept) columns[colId] = kept
    }
    return Object.keys(columns).length ? { range, columns } : { range }
  },
  write(ctx, _key, value) {
    const sheet = ctx.bridge.model.sheet(ctx.sheetId)
    if (!sheet) return
    if (value === null) sheet.map.delete(SHEET_FIELDS.filter)
    else sheet.map.set(SHEET_FIELDS.filter, value)
  },
  apply(ctx, changes) {
    const base = { unitId: ctx.bridge.unitId, subUnitId: ctx.sheetId }
    if (changes.remove.length && !changes.upsert.length) {
      ctx.bridge.exec('sheet.mutation.remove-filter', base)
      return
    }
    for (const [, value, current] of changes.upsert) {
      if (!current || !same(current.range, value.range)) {
        if (current) ctx.bridge.exec('sheet.mutation.remove-filter', base)
        ctx.bridge.exec('sheet.mutation.set-filter-range', { ...base, range: value.range })
      }
      const before = current && same(current.range, value.range) ? current.columns : {}
      const cols = new Set([...Object.keys(before), ...Object.keys(value.columns)])
      for (const col of cols) {
        const criteria = value.columns[col]
        if (same(before[col], criteria)) continue
        const index = Number(col)
        ctx.bridge.exec('sheet.mutation.set-filter-criteria', { ...base, col: index, criteria: criteria ? { colId: index - value.range.startColumn, ...criteria } : null, reCalc: true })
      }
    }
  },
}

// Notes -------------------------------------------------------------------------------------

interface UNote {
  note: string
  width: number
  height: number
  show: boolean
  id?: string
}

const NOTE_WIDTH = 216
const NOTE_HEIGHT = 92

const NOTES: Collection<CellNote, UNote> = {
  id: 'notes',
  fields: ['notes'],
  mutations: ['sheet.mutation.update-note', 'sheet.mutation.remove-note', 'sheet.mutation.update-note-position', 'sheet.mutation.toggle-note-popup'],
  model: (ctx) => modelEntries<CellNote>(ctx.sheet, 'notes'),
  univer(ctx) {
    const notes = get<SheetsNoteModel>(ctx.bridge, SheetsNoteModel)?.getSheetNotes(ctx.bridge.unitId, ctx.sheetId)
    const out = new Map<string, UNote>()
    for (const note of notes?.values() ?? []) {
      const key = ctx.axes.key(note.row, note.col)
      if (key && note.note) out.set(key, { note: note.note, width: Math.round(note.width), height: Math.round(note.height), show: !!note.show })
    }
    return out
  },
  toUniver: (ctx, note, key) => ctx.axes.position(key) ? { note: note.text, width: Math.round(note.width ?? NOTE_WIDTH), height: Math.round(note.height ?? NOTE_HEIGHT), show: !!note.visible } : null,
  fromUniver(_ctx, value, _key, previous) {
    const out: CellNote = { text: value.note }
    const author = previous?.author
    if (author) out.author = author
    if (value.show) out.visible = true
    if (value.width !== NOTE_WIDTH || value.height !== NOTE_HEIGHT || previous?.width !== undefined) {
      out.width = value.width
      out.height = value.height
    }
    return out
  },
  write: (ctx, key, value) => writeEntry(ctx, 'notes', key, value),
  apply(ctx, changes) {
    const base = { unitId: ctx.bridge.unitId, sheetId: ctx.sheetId }
    for (const [key] of changes.remove) {
      const at = ctx.axes.position(key)
      if (at) ctx.bridge.exec('sheet.mutation.remove-note', { ...base, row: at.row, col: at.col })
    }
    for (const [key, value] of changes.upsert) {
      const at = ctx.axes.position(key)
      if (!at) continue
      ctx.bridge.exec('sheet.mutation.update-note', { ...base, row: at.row, col: at.col, note: { id: `note-${key}`, row: at.row, col: at.col, note: value.note, width: value.width, height: value.height, show: value.show } })
    }
  },
}

// Threaded comments -------------------------------------------------------------------------

interface UComment {
  ref?: string
  parentId?: string
  text: string
  authorName: string
  personId: string
  dT: string
  updated?: boolean
  resolved?: boolean
}

function bodyText(body: IDocumentBody | undefined): string {
  return (body?.dataStream ?? '').replace(/\r\n$/, '').replace(/\r?\n$/, '').replace(/\r/g, '\n')
}

function textBody(text: string): IDocumentBody {
  const stream = text.replace(/\n/g, '\r')
  return { dataStream: `${stream}\r\n`, textRuns: [], paragraphs: [{ startIndex: stream.length, paragraphId: 'p0' }] } as unknown as IDocumentBody
}

/** Univer shows `dT` as written: "YYYY/MM/DD HH:mm". */
function toUniverTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function fromUniverTime(value: string): string {
  const date = new Date(value.replace(/\//g, '-').replace(' ', 'T'))
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
}

const COMMENTS: Collection<CellComment, UComment> = {
  id: 'comments',
  fields: ['comments'],
  mutations: ['thread-comment.mutation.add-comment', 'thread-comment.mutation.update-comment', 'thread-comment.mutation.delete-comment', 'thread-comment.mutation.resolve-comment', 'thread-comment.mutation.update-comment-ref'],
  model: (ctx) => modelEntries<CellComment>(ctx.sheet, 'comments'),
  univer(ctx) {
    const all = get<SheetsThreadCommentModel>(ctx.bridge, SheetsThreadCommentModel)?.getSubUnitAll(ctx.bridge.unitId, ctx.sheetId) ?? []
    const out = new Map<string, UComment>()
    const visit = (comment: Record<string, any>) => {
      out.set(String(comment.id), clean({
        ref: comment.parentId ? undefined : comment.ref,
        parentId: comment.parentId || undefined,
        text: bodyText(comment.text),
        authorName: String(comment.authorName ?? String(comment.personId ?? '').replace(/^(Owner|Editor|Reader)_/, '')),
        // The editor's Univer user id carries a role prefix (see SheetSurface).
        personId: String(comment.personId ?? '').replace(/^(Owner|Editor|Reader)_/, ''),
        dT: String(comment.dT ?? ''),
        updated: comment.updated ? true : undefined,
        resolved: !comment.parentId && comment.resolved ? true : undefined,
      }))
      for (const child of comment.children ?? []) visit(child)
    }
    for (const comment of all) visit(comment as unknown as Record<string, any>)
    return out
  },
  toUniver(ctx, comment, _key, all) {
    let ref: string | undefined
    if (!comment.parent) {
      const at = comment.cell ? ctx.axes.position(comment.cell) : null
      if (!at) return null
      ref = formatCellAddress({ row: at.row, column: at.col })
    } else {
      const root = all.get(comment.parent)
      if (!root?.cell || !ctx.axes.position(root.cell)) return null
    }
    return clean({
      ref,
      parentId: comment.parent,
      text: comment.text,
      authorName: comment.author,
      personId: comment.authorId ?? comment.author,
      dT: toUniverTime(comment.createdAt),
      updated: comment.editedAt ? true : undefined,
      resolved: !comment.parent && comment.resolved ? true : undefined,
    })
  },
  fromUniver(ctx, value, _key, previous) {
    const out: CellComment = previous ? { ...previous } : { author: value.authorName || value.personId, text: value.text, createdAt: fromUniverTime(value.dT) }
    if (!previous && value.personId && value.personId !== value.authorName) out.authorId = value.personId
    if (out.text !== value.text) {
      out.text = value.text
      out.editedAt = new Date().toISOString()
    }
    if (value.parentId) {
      out.parent = value.parentId
      delete out.cell
      delete out.resolved
    } else {
      const at = value.ref ? parseCellAddress(value.ref) : null
      const key = at ? ctx.axes.key(at.row, at.column) : null
      if (!key) return null
      out.cell = key
      delete out.parent
      if (value.resolved) out.resolved = true
      else delete out.resolved
    }
    return out
  },
  write: (ctx, key, value) => writeEntry(ctx, 'comments', key, value),
  apply(ctx, changes) {
    const base = { unitId: ctx.bridge.unitId, subUnitId: ctx.sheetId }
    // Replies before their threads, so deleting a thread never deletes a reply twice.
    const removals = [...changes.remove].sort(([, a], [, b]) => Number(!a.parentId) - Number(!b.parentId))
    for (const [key] of removals) ctx.bridge.exec('thread-comment.mutation.delete-comment', { ...base, commentId: key })
    const upserts = [...changes.upsert].sort(([, a], [, b]) => Number(!!a.parentId) - Number(!!b.parentId))
    for (const [key, value, current] of upserts) {
      if (!current) {
        const threadId = value.parentId ?? key
        const ref = value.ref ?? upserts.find(([other]) => other === value.parentId)?.[1].ref ?? ''
        ctx.bridge.exec('thread-comment.mutation.add-comment', {
          ...base,
          comment: { id: key, threadId, ref, dT: value.dT, personId: value.personId, authorName: value.authorName, text: textBody(value.text), unitId: ctx.bridge.unitId, subUnitId: ctx.sheetId, ...(value.parentId ? { parentId: value.parentId } : {}), ...(value.resolved ? { resolved: true } : {}) },
        })
        continue
      }
      if (current.text !== value.text) ctx.bridge.exec('thread-comment.mutation.update-comment', { ...base, payload: { commentId: key, text: textBody(value.text), updated: true } })
      if (!!current.resolved !== !!value.resolved) ctx.bridge.exec('thread-comment.mutation.resolve-comment', { ...base, commentId: key, resolved: !!value.resolved })
      if (value.ref && current.ref !== value.ref) ctx.bridge.exec('thread-comment.mutation.update-comment-ref', { ...base, payload: { commentId: key, ref: value.ref } })
      if (current.parentId !== value.parentId || current.personId !== value.personId || current.dT !== value.dT) {
        // Not editable in place: recreate.
        ctx.bridge.exec('thread-comment.mutation.delete-comment', { ...base, commentId: key })
        ctx.bridge.exec('thread-comment.mutation.add-comment', {
          ...base,
          comment: { id: key, threadId: value.parentId ?? key, ref: value.ref ?? '', dT: value.dT, personId: value.personId, authorName: value.authorName, text: textBody(value.text), unitId: ctx.bridge.unitId, subUnitId: ctx.sheetId, ...(value.parentId ? { parentId: value.parentId } : {}) },
        })
      }
    }
  },
}

// Images ------------------------------------------------------------------------------------

/** Image bytes live in the document's asset store; Univer shows them by URL. */
export interface SheetAssets {
  /** A displayable URL for an asset already loaded, or null. */
  url(sha256: string): string | null
  /** Loads an asset; resolves with its URL. */
  load(sha256: string): Promise<string>
  /** The asset behind a URL this store handed out, or null. */
  lookup(url: string): { sha256: string; mimeType: string } | null
  /** Stores image bytes (a data: or blob: URL) as an asset. */
  upload(source: string): Promise<{ sha256: string; mimeType: string; width?: number; height?: number; url: string }>
}

interface UPoint { row: number; column: number; rowOffset: number; columnOffset: number }

/** The Univer component that draws a chart (registered by the surface). */
export const CHART_COMPONENT = 'pulpo-chart'

interface UImage {
  kind: 'image' | 'chart'
  /** Images: the asset (`sha256`), or `pending:<source>` while Univer's bytes are not yet an asset. */
  asset?: string
  from: UPoint
  to: UPoint
  z: number
}

const pendingAssets = new WeakMap<SheetBridge, Set<string>>()
const loadingAssets = new WeakMap<SheetBridge, Set<string>>()

/** Images, and the charts Pulpo draws (as Univer DOM drawings); other drawings stay Univer's. */
function isSynced(drawing: Record<string, any> | undefined): boolean {
  return !!drawing && (drawing.drawingType === 0 || (drawing.drawingType === 8 && drawing.componentKey === CHART_COMPONENT))
}

function setOf(map: WeakMap<SheetBridge, Set<string>>, bridge: SheetBridge): Set<string> {
  let set = map.get(bridge)
  if (!set) map.set(bridge, set = new Set())
  return set
}

/** Walks `distance` pixels from a cell edge, returning the cell and offset it ends in. */
function walk(start: number, offset: number, distance: number, size: (index: number) => number, max: number): { index: number; offset: number } {
  let index = start
  let left = offset + distance
  while (index < max - 1 && left >= size(index)) {
    left -= size(index)
    index++
  }
  return { index, offset: Math.max(0, Math.round(left)) }
}

// Univer can express an edge as the end of one cell or the start of the next.
// Compare both projections in the same coordinates so a repaint is not a resize.
function drawingPoint(ctx: Ctx, point: UPoint): UPoint {
  const { worksheet } = ctx
  const row = walk(point.row, Math.round(point.rowOffset), 0, (r) => worksheet.getRowHeight(r), worksheet.getRowCount())
  const col = walk(point.column, Math.round(point.columnOffset), 0, (c) => worksheet.getColumnWidth(c), worksheet.getColumnCount())
  return { row: row.index, column: col.index, rowOffset: row.offset, columnOffset: col.offset }
}

function anchorToUniver(ctx: Ctx, anchor: DrawingAnchor): { from: UPoint; to: UPoint } | null {
  const rows = ctx.worksheet.getRowCount()
  const cols = ctx.worksheet.getColumnCount()
  const rowSize = (r: number) => ctx.worksheet.getRowHeight(r)
  const colSize = (c: number) => ctx.worksheet.getColumnWidth(c)
  let fromRow: number | undefined
  let fromCol: number | undefined
  let dx = anchor.from.dx
  let dy = anchor.from.dy
  if (anchor.type === 'absolute') {
    const r = walk(0, 0, anchor.y ?? 0, rowSize, rows)
    const c = walk(0, 0, anchor.x ?? 0, colSize, cols)
    fromRow = r.index
    fromCol = c.index
    dy = r.offset
    dx = c.offset
  } else {
    fromRow = ctx.axes.rowIndex.get(anchor.from.row)
    fromCol = ctx.axes.colIndex.get(anchor.from.col)
  }
  if (fromRow === undefined || fromCol === undefined) return null
  const from = drawingPoint(ctx, { row: fromRow, column: fromCol, rowOffset: dy, columnOffset: dx })
  if (anchor.type === 'twoCell' && anchor.to) {
    const toRow = ctx.axes.rowIndex.get(anchor.to.row)
    const toCol = ctx.axes.colIndex.get(anchor.to.col)
    if (toRow === undefined || toCol === undefined) return null
    return { from, to: drawingPoint(ctx, { row: toRow, column: toCol, rowOffset: anchor.to.dy, columnOffset: anchor.to.dx }) }
  }
  const r = walk(from.row, from.rowOffset, anchor.height ?? 200, rowSize, rows)
  const c = walk(from.column, from.columnOffset, anchor.width ?? 300, colSize, cols)
  return { from, to: { row: r.index, column: c.index, rowOffset: r.offset, columnOffset: c.offset } }
}

const IMAGES: Collection<Drawing, UImage> = {
  id: 'images',
  fields: ['drawings'],
  mutations: ['sheet.mutation.set-drawing-apply'],
  model: (ctx) => modelEntries<Drawing>(ctx.sheet, 'drawings'),
  // A slow or unavailable asset is not a deletion when another drawing moves.
  pending: (ctx, value) => !!value.asset && !ctx.bridge.assets?.url(value.asset),
  ownsModel: (drawing) => drawing.kind === 'image' || drawing.kind === 'chart',
  univer(ctx) {
    const service = get<{ getDrawingData(unitId: string, subUnitId: string): Record<string, Record<string, any>>; getDrawingOrder(unitId: string, subUnitId: string): string[] }>(ctx.bridge, ISheetDrawingService)
    const data = service?.getDrawingData(ctx.bridge.unitId, ctx.sheetId) ?? {}
    const order = service?.getDrawingOrder(ctx.bridge.unitId, ctx.sheetId) ?? []
    const out = new Map<string, UImage>()
    const ordered = order.filter((id) => isSynced(data[id]))
    for (const [id, drawing] of Object.entries(data)) {
      if (!isSynced(drawing)) continue
      const position = drawing.sheetTransform ?? drawing.axisAlignSheetTransform
      if (!position?.from || !position?.to) continue
      const point = (p: UPoint) => drawingPoint(ctx, p)
      const z = Math.max(0, ordered.indexOf(id))
      if (drawing.drawingType === 0) {
        const source = String(drawing.source ?? '')
        const asset = ctx.bridge.assets?.lookup(source)?.sha256 ?? `pending:${source.slice(0, 64)}`
        out.set(id, { kind: 'image', asset, from: point(position.from), to: point(position.to), z })
      } else {
        out.set(id, { kind: 'chart', from: point(position.from), to: point(position.to), z })
      }
    }
    return out
  },
  toUniver(ctx, drawing, key, all) {
    if (drawing.hidden || (drawing.kind !== 'image' && drawing.kind !== 'chart')) return null
    const anchor = anchorToUniver(ctx, drawing.anchor)
    if (!anchor) return null
    const shown = [...all.entries()].filter(([, other]) => !other.hidden && (other.kind === 'image' || other.kind === 'chart') && anchorToUniver(ctx, other.anchor)).sort(([ka, a], [kb, b]) => a.z - b.z || ka.localeCompare(kb))
    const z = shown.findIndex(([other]) => other === key)
    return drawing.kind === 'image' ? { kind: 'image', asset: drawing.image.sha256, ...anchor, z } : { kind: 'chart', ...anchor, z }
  },
  fromUniver(ctx, value, key, previous) {
    const anchorOf = (): DrawingAnchor | null => {
      const fromRow = ctx.axes.rowIds[value.from.row]
      const fromCol = ctx.axes.colIds[value.from.column]
      const toRow = ctx.axes.rowIds[value.to.row]
      const toCol = ctx.axes.colIds[value.to.column]
      if (!fromRow || !fromCol || !toRow || !toCol) return null
      // An unmoved one-cell or absolute anchor stays as it was.
      if (previous && same(anchorToUniver(ctx, previous.anchor), { from: value.from, to: value.to })) return previous.anchor
      return {
        type: 'twoCell',
        from: { row: fromRow, col: fromCol, dx: value.from.columnOffset, dy: value.from.rowOffset },
        to: { row: toRow, col: toCol, dx: value.to.columnOffset, dy: value.to.rowOffset },
      }
    }
    if (value.kind === 'chart') {
      // Charts are made through the model; Univer only moves, resizes, and deletes them.
      const anchor = anchorOf()
      return previous?.kind === 'chart' && anchor ? { ...previous, anchor, z: value.z } : null
    }
    const asset = value.asset ?? ''
    let image = previous?.kind === 'image' ? previous.image : null
    if (asset.startsWith('pending:')) {
      // Univer holds bytes that are not an asset yet: store them, then pull again.
      const pending = setOf(pendingAssets, ctx.bridge)
      if (!pending.has(key) && ctx.bridge.assets) {
        pending.add(key)
        const drawing = (get<{ getDrawingData(u: string, s: string): Record<string, any> }>(ctx.bridge, ISheetDrawingService)?.getDrawingData(ctx.bridge.unitId, ctx.sheetId) ?? {})[key]
        const source = String(drawing?.source ?? '')
        const bridge = ctx.bridge
        const sheetId = ctx.sheetId
        void bridge.assets!.upload(source).then((asset) => {
          if (bridge.isDisposed) return
          const current = get<ISheetDrawingService>(bridge, ISheetDrawingService)?.getDrawingData(bridge.unitId, sheetId)?.[key]
          if (!current) return
          bridge.cutUndoStep()
          bridge.exec('sheet.mutation.set-drawing-apply', updateOp(bridge, sheetId, [{ ...current, source: asset.url, imageSourceType: 'URL' }]))
          bridge.requestPull(sheetId, 'images')
        }).catch(() => {
          if (bridge.isDisposed) return
          bridge.notice(ui('The image could not be saved. Try inserting it again.'))
          bridge.repush(sheetId, 'images')
        }).finally(() => pending.delete(key))
      }
      if (!image) return null
    } else if (!image || image.sha256 !== asset) {
      const known = ctx.bridge.assets?.lookup(ctx.bridge.assets.url(asset) ?? '')
      image = { sha256: asset, mimeType: known?.mimeType ?? 'image/png' }
    }
    const anchor = anchorOf()
    if (!anchor) return null
    const base = previous?.kind === 'image' ? previous : null
    return { ...(base ?? {}), kind: 'image', image, anchor, z: value.z } satisfies ImageDrawing
  },
  write: (ctx, key, value) => writeEntry(ctx, 'drawings', key, value),
  apply(ctx, changes, desired) {
    const bridge = ctx.bridge
    const service = get<ISheetDrawingService>(bridge, ISheetDrawingService)
    const existing = service?.getDrawingData(bridge.unitId, ctx.sheetId) ?? {}
    const removals = changes.remove.map(([key]) => existing[key]).filter(Boolean)
    if (removals.length) bridge.exec('sheet.mutation.set-drawing-apply', removeOp(bridge, ctx.sheetId, removals))
    const inserts: Array<Record<string, unknown>> = []
    const updates: Array<Record<string, unknown>> = []
    for (const [key, value, current] of changes.upsert) {
      const position = { from: value.from, to: value.to }
      const transform = pixelTransform(ctx.worksheet, value.from, value.to)
      if (value.kind === 'chart') {
        const drawing = { unitId: bridge.unitId, subUnitId: ctx.sheetId, drawingId: key, drawingType: 8, componentKey: CHART_COMPONENT, data: { id: key, host: bridge.hostId, sheetId: ctx.sheetId }, allowTransform: true, sheetTransform: position, axisAlignSheetTransform: position, transform }
        if (current) updates.push({ ...existing[key], ...drawing })
        else inserts.push(drawing)
        continue
      }
      const asset = value.asset
      if (!asset) continue
      const url = bridge.assets?.url(asset)
      if (!url) {
        // Fetch the bytes, then push this sheet's images again.
        const loading = setOf(loadingAssets, bridge)
        const token = `${ctx.sheetId}:${asset}`
        if (bridge.assets && !loading.has(token)) {
          loading.add(token)
          void bridge.assets.load(asset).then(() => {
            if (!bridge.isDisposed) bridge.repush(ctx.sheetId, 'images')
          }).catch(() => {
            if (!bridge.isDisposed) bridge.notice(ui('An image could not be loaded.'))
          }).finally(() => loading.delete(token))
        }
        continue
      }
      const drawing = {
        unitId: bridge.unitId,
        subUnitId: ctx.sheetId,
        drawingId: key,
        drawingType: 0,
        imageSourceType: 'URL',
        source: url,
        sheetTransform: position,
        axisAlignSheetTransform: position,
        transform,
      }
      if (current) updates.push({ ...existing[key], ...drawing })
      else inserts.push(drawing)
    }
    if (inserts.length) bridge.exec('sheet.mutation.set-drawing-apply', addOp(bridge, ctx.sheetId, inserts))
    if (updates.length) bridge.exec('sheet.mutation.set-drawing-apply', updateOp(bridge, ctx.sheetId, updates))
    // Batch adds can reverse the drawings and late image loads can interleave with
    // charts. Restore their shared stacking order, preserving other Univer drawings.
    if (!service) return
    const order = service.getDrawingOrder(bridge.unitId, ctx.sheetId)
    const sorted = order.filter((id) => desired.has(id)).sort((a, b) => desired.get(a)!.z - desired.get(b)!.z)
    let index = 0
    const next = order.map((id) => desired.has(id) ? sorted[index++]! : id)
    if (!same(order, next)) {
      service.setDrawingOrder(bridge.unitId, ctx.sheetId, next)
      service.orderUpdateNotification({ unitId: bridge.unitId, subUnitId: ctx.sheetId, drawingIds: next })
    }
  },
}

/** A drawing's box in sheet pixels (what Univer draws from), from its cell anchors. */
function pixelTransform(worksheet: Worksheet, from: UPoint, to: UPoint): { left: number; top: number; width: number; height: number } {
  const offset = (index: number, size: (i: number) => number) => {
    let total = 0
    for (let i = 0; i < index; i++) total += size(i)
    return total
  }
  const colWidth = (c: number) => (worksheet.getColVisible(c) ? worksheet.getColumnWidth(c) : 0)
  const rowHeight = (r: number) => (worksheet.getRowVisible(r) ? worksheet.getRowHeight(r) : 0)
  const left = offset(from.column, colWidth) + from.columnOffset
  const top = offset(from.row, rowHeight) + from.rowOffset
  const right = offset(to.column, colWidth) + to.columnOffset
  const bottom = offset(to.row, rowHeight) + to.rowOffset
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

interface DrawingOps {
  getBatchAddOp(drawings: unknown[]): { redo: unknown; objects: unknown }
  getBatchRemoveOp(drawings: unknown[]): { redo: unknown; objects: unknown }
  getBatchUpdateOp(drawings: unknown[]): { redo: unknown; objects: unknown }
}

function drawingOp(bridge: SheetBridge, sheetId: string, drawings: unknown[], kind: 'add' | 'remove' | 'update') {
  const service = get<DrawingOps>(bridge, ISheetDrawingService)!
  const op = kind === 'add' ? service.getBatchAddOp(drawings) : kind === 'remove' ? service.getBatchRemoveOp(drawings) : service.getBatchUpdateOp(drawings)
  // DrawingApplyType: INSERT 0, REMOVE 1, UPDATE 2.
  return { unitId: bridge.unitId, subUnitId: sheetId, op: op.redo, objects: op.objects, type: kind === 'add' ? 0 : kind === 'remove' ? 1 : 2 }
}
const addOp = (bridge: SheetBridge, sheetId: string, drawings: unknown[]) => drawingOp(bridge, sheetId, drawings, 'add')
const removeOp = (bridge: SheetBridge, sheetId: string, drawings: unknown[]) => drawingOp(bridge, sheetId, drawings, 'remove')
const updateOp = (bridge: SheetBridge, sheetId: string, drawings: unknown[]) => drawingOp(bridge, sheetId, drawings, 'update')

// Registry ----------------------------------------------------------------------------------

export const PLUGIN_SYNCS: readonly PluginSync[] = [
  collectionSync(CF),
  collectionSync(DV),
  collectionSync(FILTER),
  collectionSync(NOTES),
  collectionSync(COMMENTS),
  collectionSync(IMAGES),
]

const BY_MUTATION = new Map(PLUGIN_SYNCS.flatMap((plugin) => plugin.mutations.map((id) => [id, plugin] as const)))

export function pluginForMutation(id: string): PluginSync | undefined {
  return BY_MUTATION.get(id)
}

/** Exposed for unit tests. */
export const __test = { cfRuleToUniver, cfRuleFromUniver, criteriaToUniver, criteriaFromUniver, bodyText, textBody, walk }
