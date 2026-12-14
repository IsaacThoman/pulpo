import type { SharedChat } from '@pulpo/contracts'
import { stripCalculatorBlocks } from '@pulpo/client-core/calculator'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Flatten Pulpo file chips and inline references without publishing private item URLs. */
export function displayText(text: string): string {
  return text
    .replace(/!?\[((?:\\.|[^[\]\\])*)\]\(\/files\/[df]\/[^\s)]+\)/g, '$1')
    .replace(/\/files\/[df]\/[\da-f-]{36}/gi, '[file]')
}

function visibleText(content: unknown, role: 'user' | 'assistant'): string {
  if (typeof content === 'string') return displayText(content)
  if (!Array.isArray(content)) return ''
  return displayText(content.map((part) => {
    if (typeof part === 'string') return part
    if (!record(part)) return ''
    if (part.type === 'refusal' && role === 'assistant' && typeof part.refusal === 'string') return part.refusal
    if (part.type !== 'text' && part.type !== (role === 'user' ? 'input_text' : 'output_text')) return ''
    return typeof part.text === 'string' ? part.text : ''
  }).join(''))
}

/** Build a new wire representation. Never forward provider items, parts or their annotations. */
export function publicMessages(input: unknown, output: unknown): Pick<SharedChat['responses'][number], 'input' | 'output'> {
  const user = Array.isArray(input) && input.findLast((item) =>
    record(item) && item.role === 'user' && (item.type === undefined || item.type === 'message'))
  const prompt = user ? visibleText(user.content, 'user') : ''
  const messages: SharedChat['responses'][number]['output'] = []
  for (const item of Array.isArray(output) ? output : []) {
    if (!record(item) || item.type !== 'message' || (item.role !== undefined && item.role !== 'assistant')) continue
    const text = stripCalculatorBlocks(visibleText(item.content, 'assistant'))
    if (text) messages.push({ type: 'message', content: [{ type: 'output_text', text }] })
  }
  return { input: prompt ? [{ role: 'user', content: prompt }] : [], output: messages }
}
