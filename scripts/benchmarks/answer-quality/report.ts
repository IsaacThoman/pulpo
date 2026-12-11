import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { cases } from './cases.js'
import { review, type Variant } from './evaluate.js'

const dir = process.env.PULPO_EVAL_DIR
if (!dir) throw new Error('Set PULPO_EVAL_DIR to an existing run directory.')
type Result = {
  variant: Variant
  timing: { firstTextMs: number; totalMs: number }
  finish: string
  usage?: { prompt_tokens: number; completion_tokens: number }
  flags: string[]
}
type Sample = Result & { id: string; short: boolean }

const samples: Sample[] = []
const files = await readdir(dir)
for (const item of cases) {
  if (!files.includes(item.id + '.key.json')) continue
  const key = JSON.parse(await readFile(join(dir, item.id + '.key.json'), 'utf8'))
  const blind = JSON.parse(await readFile(join(dir, item.id + '.json'), 'utf8'))
  for (const [index, result] of (key.results as Result[]).entries()) {
    const flags = review(item, blind.answers[index])
    if (JSON.stringify(flags) !== JSON.stringify(result.flags)) console.log(item.id, result.variant, 'Checks changed since collection', result.flags, '→', flags)
    if (result.finish !== 'stop' || flags.length) console.log(item.id, result.variant, result.finish, flags)
    samples.push({ ...result, flags, id: item.id, short: Boolean(item.short) })
  }
}
if (!samples.length) throw new Error('No complete pairs found.')
function median(values: number[]) {
  values.sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return (values[mid]! + values[Math.floor((values.length - 1) / 2)]!) / 2
}
console.table(['baseline', 'candidate'].map(variant => {
  const rows = samples.filter(sample => sample.variant === variant)
  const passed = rows.filter(row => row.finish === 'stop' && !row.flags.length)
  const tokens = (key: 'prompt_tokens' | 'completion_tokens') => rows.every(row => row.usage)
    ? rows.reduce((sum, row) => sum + row.usage![key], 0) : 'unavailable'
  return {
    variant, samples: rows.length, unflagged: passed.length, shortUnflagged: passed.filter(row => row.short).length,
    medianFirstTextMs: median(rows.map(row => row.timing.firstTextMs)), medianTotalMs: median(rows.map(row => row.timing.totalMs)),
    promptTokens: tokens('prompt_tokens'), completionTokens: tokens('completion_tokens'),
  }
}))
