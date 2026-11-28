import { instantAnswer, parseClockLocation, parseCurrencyQuery, parseDefineQuery, placeIntent } from './app-source.ts'
import type { GoldenQuery } from './types.ts'

const fixedTime = new Date('2026-11-28T12:00:00Z')
const labels: Partial<Record<NonNullable<ReturnType<typeof instantAnswer>>['label'], GoldenQuery['expectedInstantType']>> = {
  Calculator: 'calculator',
  'Unit conversion': 'unit_conversion',
  'Local time': 'time',
  'Time difference': 'time',
  'Time conversion': 'time',
  'Coin flip': 'coin_flip',
  'Number conversion': 'developer',
  'Developer tool': 'developer',
  Timer: 'timer',
  Dice: 'dice',
}

function answerPayload(answer: NonNullable<ReturnType<typeof instantAnswer>>): string {
  if (answer.label === 'Developer tool') {
    const tool = answer.devTool
    if (tool.kind === 'epoch' && tool.millis !== undefined) return new Date(tool.millis).toISOString()
    if (tool.kind === 'color') return tool.rgb
    if (tool.kind === 'cron') return tool.schedule.description
  }
  if (answer.label === 'Timer') return JSON.stringify(answer.timer)
  if (answer.label === 'Dice') return JSON.stringify(answer.dice)
  return answer.result
}

export function evaluateInstantAnswerQuery(query: GoldenQuery): {
  passed: boolean; actualLabel?: string; actualText?: string
} {
  const answer = instantAnswer(query.query, fixedTime)
  let type = answer && labels[answer.label]
  let label = answer?.label as string | undefined
  let expression = answer?.expression ?? ''
  let value = answer ? answerPayload(answer) : ''
  if (!answer) {
    const currency = parseCurrencyQuery(query.query, query.region)
    const location = currency ? undefined : parseClockLocation(query.query)
    const word = currency || location ? undefined : parseDefineQuery(query.query)
    if (currency) {
      type = 'currency'
      label = 'Currency'
      value = `${currency.amount} ${currency.from} -> ${currency.to}`
    } else if (location) {
      type = 'time'
      label = 'World clock'
      expression = location
    } else if (word) {
      type = 'dictionary'
      label = 'Dictionary'
      expression = word
    }
  }

  const matches = (pattern: string | undefined, actual: string) => !pattern || new RegExp(pattern, 'i').test(actual)
  return {
    passed: type === query.expectedInstantType
      && matches(query.expectedInstantPattern, value)
      && matches(query.expectedInstantExpressionPattern, expression),
    actualLabel: label,
    actualText: value || expression || undefined,
  }
}

export function evaluateLocalIntentQuery(query: GoldenQuery): boolean {
  return query.expectLocalIntent === undefined || Boolean(placeIntent(query.query)) === query.expectLocalIntent
}
