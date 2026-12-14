/** A live Pulpo v1 model with real agent orchestration and frozen web pages. No live merchant requests. */
import { writeFile } from 'node:fs/promises'
import { Agent } from '@earendil-works/pi-agent-core'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { webToolsSettingsSchema } from '@pulpo/contracts'
import { calculate, parseCalculator } from '@pulpo/client-core/calculator'
import { createWebTools } from '../../../apps/server/src/agent/web-tools.js'
import { prepareResearchBatch } from '../../../apps/server/src/agent/research-batch.js'
import { searchEvidence } from '../../../apps/server/src/agent/web-evidence.js'
import { webFetchOutput, type KagiClient } from '../../../apps/server/src/agent/kagi.js'
import { buildAgentSystemPrompt } from '../../../apps/server/src/agent/policy.js'
import { cases } from './cases.js'
import { review } from './evaluate.js'

const id = process.env.PULPO_EVAL_MODEL
const apiKey = process.env.PULPO_API_KEY
if (!apiKey || !id) throw new Error('Set PULPO_API_KEY and PULPO_EVAL_MODEL')
const item = cases.find(task => task.id === 'route-heavy')!
const catalog = 'https://shop.example.com/catalog'
const deals = 'https://shop.example.com/deals'
const terms = 'https://shop.example.com/refund'
const pages = [
  { url: catalog, title: 'Cordless Pro', snippet: 'Base vacuum with one pack $1,535. Spare pack kit $589, on sale $499. Up to 90 minutes per pack. Free continental US delivery.' },
  { url: deals, title: 'Cordless Pro bundles', snippet: 'Same vacuum and spare battery kit $1,824. Same vacuum with fine filter and only one battery $1,624.' },
  { url: terms, title: 'Refund policy', snippet: 'Unused merchandise only, within 15 days. Sale products excluded.' },
].map(page => ({ ...page, kind: 'web' }))
const settings = webToolsSettingsSchema.parse({ searchEnabled: true, extractEnabled: true })
const tools = createWebTools({
  settings, maxOutputBytes: 8000, clients: { kagi: {
    search: async ({ query }: { query: string }) => searchEvidence(pages, query, 3),
    extract: async (url: string) => {
      const page = pages.find(row => row.url === url)
      if (!page) return { output: '' }
      return webFetchOutput({ sourceUrl: url, output: page.snippet, title: page.title }, 8000)
    },
  } as unknown as KagiClient },
})
const stream = openAICompletionsApi()
const batches: string[][] = []
let turns = 0
const agent = new Agent({
  initialState: {
    model: {
      id, name: id, api: 'openai-completions', provider: 'pulpo', baseUrl: 'https://pulpo.baby/v1',
      input: ['text'], reasoning: false, contextWindow: 64_000, maxTokens: 4096,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    },
    tools, systemPrompt: buildAgentSystemPrompt('', '', '', '[User-confirmed context]\n' + item.context),
  },
  streamFn: (model, context, options) => stream.streamSimple(model, context, {
    ...options, apiKey, maxTokens: 4096, timeoutMs: 90000, maxRetries: 0,
  }),
  toolExecution: 'parallel',
})
agent.subscribe(event => {
  if (event.type === 'turn_start' && ++turns > 5) agent.abort()
  if (event.type !== 'message_end' || event.message.role !== 'assistant') return
  const calls = event.message.content.filter(part => part.type === 'toolCall')
  prepareResearchBatch(tools, calls, settings, () => false)
  if (calls.length) batches.push(calls.map(call => call.name))
})
await agent.prompt(item.question + '\nCheckout transcription: Cordless Pro with a spare battery kit at ' + deals + ', $1,824 before tax and $1,976.76 total. Pickup in Las Vegas.')
const last = agent.state.messages.at(-1)
if (last?.role !== 'assistant' || last.stopReason !== 'stop') throw new Error('Agent did not finish in the allowed turns')
const answer = last.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('')
const raw = /```calculator\s*\n([\s\S]*?)\n```/i.exec(answer)?.[1]
const block = raw ? parseCalculator(raw) : null
const sources = pages.filter(page => answer.includes(page.url)).map(page => page.url)
const flags = review(item, answer)
if (process.env.PULPO_EVAL_ANSWER) {
  await writeFile(process.env.PULPO_EVAL_ANSWER, answer, { flag: 'wx', mode: 0o600 })
}
console.log(JSON.stringify({ model: id, turns, batches, sources, flags, calculator: block && calculate(block) }, null, 2))
if (!batches.length || !sources.length || (raw && !block)) process.exitCode = 1
