import { splitFencedBlocks } from './fenced-blocks.js'
import { QUIZ_LANGUAGE } from './quiz.js'

export const CALCULATOR_LANGUAGE = 'calculator'

interface Field {
  id: string
  label: string
  unit: string
}
export interface CalculatorInput extends Field {
  value: number
  min: number
  max: number
  step: number
}
interface Result extends Field {
  op: 'add' | 'subtract' | 'multiply' | 'divide' | 'payback'
  args: (string | number)[]
  hidden?: boolean
}
export interface Calculator {
  version: 1
  title: string
  inputs: CalculatorInput[]
  results: Result[]
  compare: { id: string; targets: { label: string; value: number }[] }
}
export type CalculatorEdits = Record<string, number>
interface Calculation {
  comparison: Field & { value: number; percent: number }
  targets: { label: string; value: number; percent: number; difference: number }[]
  metrics: (Field & { value: number | null })[]
}

function object(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((key) => allowed.includes(key))
}

function plain(value: unknown, max = 64): value is string {
  return typeof value === 'string' && value.length <= max && value.trim().length > 0
    && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
}

function bounded(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12
}

// Fixed-point slider coordinates avoid step drift and platform-dependent rounding.
function coordinate(value: unknown): value is number {
  return bounded(value) && Math.round(value * 1000) / 1000 === value
}

function validValue({ min, max, step }: CalculatorInput, value: unknown): value is number {
  return coordinate(value) && value >= min && value <= max
    && (Math.round(value * 1000) - Math.round(min * 1000)) % Math.round(step * 1000) === 0
}

function field(value: unknown, keys: string[]): value is Record<string, unknown> & Field {
  return object(value, ['id', 'label', 'unit', ...keys])
    && typeof value.id === 'string' && /^[a-z][a-z0-9_]{0,31}$/i.test(value.id)
    && !Object.hasOwn(Object.prototype, value.id)
    && plain(value.label) && plain(value.unit, 20)
}

function input(value: unknown): value is CalculatorInput {
  if (!field(value, ['value', 'min', 'max', 'step'])) return false
  const { min, max, step } = value
  if (!coordinate(min) || !coordinate(max) || !coordinate(step) || step <= 0 || min >= max) return false
  const range = { ...value, min, max, step, value: max }
  return validValue(range, max) && validValue(range, value.value) && Math.round((max - min) / step) <= 1000
}

/** Arguments must already exist. This bounds work to one pass and excludes all cycles. */
function result(value: unknown, known: Set<string>): value is Result {
  if (!field(value, ['args', 'op', 'hidden'])) return false
  const { args, op, hidden } = value
  if (hidden !== undefined && typeof hidden !== 'boolean') return false
  if (!Array.isArray(args) || args.length < 2 || args.length > 6
    || !args.every((arg) => bounded(arg) || (typeof arg === 'string' && known.has(arg)))) return false
  if (op === 'payback') return args.length === 2 || (args.length === 3 && bounded(args[2]) && args[2] > 0)
  return op === 'multiply' || op === 'add' || ((op === 'subtract' || op === 'divide') && args.length === 2)
}

export function parseCalculator(source: string): Calculator | null {
  if (source.length > 16_384) return null
  let raw: unknown
  try { raw = JSON.parse(source) } catch { return null }
  if (!object(raw, ['version', 'title', 'inputs', 'results', 'compare']) || raw.version !== 1 || !plain(raw.title, 100)) return null
  const { inputs, results, compare } = raw
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 6 || !inputs.every(input)) return null
  if (!Array.isArray(results) || results.length < 1 || results.length > 12) return null
  const known = new Set(inputs.map((item) => item.id))
  if (known.size !== inputs.length) return null
  for (const item of results) {
    if (!result(item, known) || known.has(item.id)) return null
    known.add(item.id)
  }
  // Some answers calculate useful metrics without providing a fixed target. Show
  // the first visible result on its own, without inventing a threshold or scale.
  if (compare === undefined) {
    const first = results.find(item => !item.hidden && item.op !== 'payback')
    if (!first) return null
    const calculator: Calculator = { version: 1, title: raw.title, inputs, results, compare: { id: first.id, targets: [] } }
    return calculate(calculator) ? calculator : null
  }
  if (!object(compare, ['id', 'targets']) || typeof compare.id !== 'string'
    || !results.some((item) => item.id === compare.id && !item.hidden && item.op !== 'payback')
    || !Array.isArray(compare.targets) || compare.targets.length < 1 || compare.targets.length > 3) return null
  for (const target of compare.targets) {
    if (!object(target, ['label', 'value']) || !plain(target.label) || !bounded(target.value) || target.value <= 0) return null
  }
  const calculator: Calculator = { version: 1, title: raw.title, inputs, results, compare: { id: compare.id, targets: compare.targets } }
  return calculate(calculator) ? calculator : null
}

function evaluate(op: Result['op'], args: number[]): number | null {
  const a = args[0]!
  const b = args[1]!
  switch (op) {
    case 'add': return args.reduce((x, y) => x + y)
    case 'subtract': return a - b
    case 'multiply': return args.reduce((x, y) => x * y)
    case 'divide': return a / b
    // No savings means there is no payback period. Never display Infinity or a negative duration.
    case 'payback': return b <= 0 ? null : a / b * (args[2] ?? 1)
  }
}

/** Revalidate edits and computed values, including every hidden intermediate, on each change. */
export function calculate(block: Calculator, edits: CalculatorEdits = {}): Calculation | null {
  if (Object.keys(edits).some((id) => !block.inputs.some((item) => item.id === id))) return null
  const values = new Map<string, number>()
  for (const item of block.inputs) {
    const value = Object.hasOwn(edits, item.id) ? edits[item.id] : item.value
    if (!validValue(item, value)) return null
    values.set(item.id, value)
  }
  const metrics: Calculation['metrics'] = []
  let primary: Calculation['comparison'] | undefined
  for (const item of block.results) {
    const args = item.args.map((arg) => typeof arg === 'number' ? arg : values.get(arg))
    if (!args.every(bounded)) return null
    const value = evaluate(item.op, args)
    if (value !== null) {
      if (!bounded(value) || (item.op === 'payback' && value < 0)) return null
      values.set(item.id, value)
    }
    if (item.id === block.compare.id) {
      if (value === null || value < 0) return null
      primary = { ...item, value, percent: 0 }
    } else if (!item.hidden) metrics.push({ ...item, value })
  }
  if (!primary) return null
  const value = primary.value
  const scale = Math.max(value, ...block.compare.targets.map((target) => target.value))
  if (scale > 0) primary.percent = value / scale * 100
  const targets = block.compare.targets.map((target) => ({
    ...target, percent: target.value / scale * 100, difference: value - target.value,
  }))
  return { comparison: primary, targets, metrics }
}

const formats = {
  'en-US': new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }),
  'es-ES': new Intl.NumberFormat('es-ES', { maximumFractionDigits: 3 }),
}

export function quantity(value: number, unit: string, locale: keyof typeof formats = 'en-US'): string {
  const number = value !== 0 && Math.abs(value) < 0.001 ? value.toExponential(2) : formats[locale].format(value)
  if (/^[$€£]/.test(unit)) return unit[0] + number + unit.slice(1)
  return unit === '%' ? number + unit : `${number} ${unit}`
}

/** A normal text turn containing only the labels, values and units the user changed. */
export function calculatorMessage(block: Calculator, edits: CalculatorEdits, heading = 'Use these numbers and update your recommendation.'): string | null {
  if (!calculate(block, edits)) return null
  const lines = block.inputs.flatMap(({ id, label, unit, value }) =>
    Object.hasOwn(edits, id) && edits[id] !== value ? [`- ${label}: ${edits[id]} ${unit}`] : [])
  return lines.length ? [heading, ...lines].join('\n') : null
}

export function splitInteractiveBlocks(markdown: string) {
  return splitFencedBlocks(markdown, [QUIZ_LANGUAGE, CALCULATOR_LANGUAGE])
}

/** For exports and shares, retain only the surrounding Markdown (including default assumptions). */
export function stripCalculatorBlocks(markdown: string): string {
  if (!/calculator/i.test(markdown)) return markdown
  const parts = splitFencedBlocks(markdown, [CALCULATOR_LANGUAGE])
  if (!parts.some((part) => part.kind === 'calculator')) return markdown
  return parts.flatMap((part) => part.kind === 'markdown' ? [part.text] : []).join('\n\n').trimEnd()
}
