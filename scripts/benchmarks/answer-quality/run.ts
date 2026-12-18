import { randomInt } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import OpenAI from 'openai'
import { cases, type AnswerCase } from './cases.js'
import { messages, review, type Variant } from './evaluate.js'

const model = process.env.PULPO_EVAL_MODEL
const apiKey = process.env.PULPO_API_KEY
const dir = process.env.PULPO_EVAL_DIR
if (!model || !apiKey || !dir) throw new Error('Set PULPO_EVAL_MODEL, PULPO_API_KEY and a new PULPO_EVAL_DIR. See README.md.')
const ids = process.argv.slice(2)
const selected = ids.length ? cases.filter(item => ids.includes(item.id)) : cases
if (ids.length && selected.length !== ids.length) throw new Error('Unknown or duplicate case ID')
const client = new OpenAI({ baseURL: 'https://pulpo.baby/v1', apiKey, maxRetries: 0, timeout: 90_000 })
await mkdir(dir, { mode: 0o700 })
async function sample(item: AnswerCase, variant: Variant, name: string) {
  const started = performance.now()
  const stream = await client.chat.completions.create({
    model: name, messages: messages(item, variant), max_tokens: 4096, stream: true, stream_options: { include_usage: true },
  })
  let answer = ''
  let firstTextMs: number | undefined
  let usage, finish
  for await (const chunk of stream) {
    const part = chunk.choices[0]
    if (part?.delta.content) {
      firstTextMs ??= Math.round(performance.now() - started)
      answer += part.delta.content
    }
    if (part?.finish_reason) finish = part.finish_reason
    if (chunk.usage) usage = chunk.usage
  }
  if (!answer || !finish) throw new Error('Missing answer or interrupted stream')
  return { answer, timing: { firstTextMs, totalMs: Math.round(performance.now() - started) }, finish, usage, flags: review(item, answer) }
}

const totals = { baseline: 0, candidate: 0 }
for (const item of selected) {
  try {
    const order: Variant[] = ['baseline', 'candidate']
    if (randomInt(2)) order.reverse()
    const pair = []
    for (const variant of order) {
      const result = await sample(item, variant, model)
      if (!result.flags.length && result.finish === 'stop') totals[variant]++
      pair.push({ variant, ...result })
    }
    if (randomInt(2)) pair.reverse()
    const blind = { ...item, checks: undefined, forbidden: undefined, answers: pair.map(result => result.answer) }
    await writeFile(join(dir, item.id + '.json'), JSON.stringify(blind, null, 2), { mode: 0o600 })
    await writeFile(join(dir, item.id + '.key.json'), JSON.stringify({ model, results: pair.map(({ answer: _, ...result }) => result) }, null, 2), { mode: 0o600 })
    console.log('Completed', item.id)
  } catch (error) {
    // Never print request headers, response bodies or the API key.
    console.error('Failed', item.id, error instanceof OpenAI.APIError ? error.status : 'request or file error')
    process.exitCode = 1
    break
  }
}
console.log('Pairs planned', selected.length, 'answers passing all automatic checks', totals)
