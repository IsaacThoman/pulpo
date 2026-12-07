import { describe, expect, it, vi } from 'vitest'
import {
  geminiContentsFromEntries,
  geminiUsage,
  googleGeminiBaseUrl,
  googleGeminiModelPathId,
  googleGeminiRequest,
  openGoogleGeminiStream,
  parseGeminiSse,
  translateGeminiStream,
} from './google-gemini.js'
import { neutralConversation } from './responses-input.js'
import type { ResponsesStreamEvent } from './responses-builder.js'
import { GEMINI_SKIP_THOUGHT_SIGNATURE } from './thought-signatures.js'

async function collect(stream: AsyncIterable<ResponsesStreamEvent>): Promise<ResponsesStreamEvent[]> {
  const events: ResponsesStreamEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

async function* fromArray<T>(items: T[]): AsyncGenerator<T> {
  yield* items
}

function sseResponse(chunks: unknown[], status = 200): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } })
}

const VALID_SIG = 'c2lnbmF0dXJl' // base64("signature")
const VALID_SIG_2 = 'c2lnbmF0dXJlMg==' // base64("signature2")

describe('URL and model path helpers', () => {
  it('appends /v1beta only to bare origins and strips trailing slashes', () => {
    expect(googleGeminiBaseUrl('https://generativelanguage.googleapis.com')).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(googleGeminiBaseUrl('https://generativelanguage.googleapis.com/')).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(googleGeminiBaseUrl('https://generativelanguage.googleapis.com/v1beta/')).toBe('https://generativelanguage.googleapis.com/v1beta')
    expect(googleGeminiBaseUrl('https://proxy.example/gemini/v1/')).toBe('https://proxy.example/gemini/v1')
  })

  it('strips models/ prefix from upstream model ids', () => {
    expect(googleGeminiModelPathId('models/gemini-2.5-pro')).toBe('gemini-2.5-pro')
    expect(googleGeminiModelPathId('gemini-3.1-pro-preview')).toBe('gemini-3.1-pro-preview')
  })
})

describe('googleGeminiRequest', () => {
  it('translates system instructions, PDFs, images, text files, tools, and structured output', () => {
    const body = googleGeminiRequest({
      model: 'gemini-3.1-pro-preview',
      instructions: 'Be concise.',
      max_output_tokens: 2048,
      temperature: 0.4,
      top_p: 0.9,
      top_k: 40,
      reasoning: { effort: 'high' },
      text: { format: { type: 'json_schema', name: 'answer', schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } },
      tools: [{ type: 'function', name: 'lookup', description: 'Find info', parameters: { type: 'object', properties: { q: { type: 'string' } } } }],
      tool_choice: { type: 'function', name: 'lookup' },
      input: [
        { role: 'developer', content: 'Follow policy.' },
        {
          role: 'user',
          content: [
            { type: 'input_text', text: 'Inspect these' },
            { type: 'input_image', image_url: 'data:image/png;base64,aW1n' },
            { type: 'input_file', filename: 'spec.pdf', file_data: 'data:application/pdf;base64,cGRm' },
            { type: 'input_file', filename: 'notes.txt', file_data: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}` },
            { type: 'input_file', filename: 'archive.zip', file_data: 'data:application/zip;base64,emlw' },
          ],
        },
      ],
    })

    expect(body).toEqual({
      systemInstruction: { parts: [{ text: 'Be concise.\n\nFollow policy.' }] },
      contents: [{
        role: 'user',
        parts: [
          { text: 'Inspect these' },
          { inlineData: { mimeType: 'image/png', data: 'aW1n' } },
          { inlineData: { mimeType: 'application/pdf', data: 'cGRm' } },
          { text: 'File notes.txt:\nhello' },
          { text: '[Attachment archive.zip (application/zip) cannot be read by this model]' },
        ],
      }],
      generationConfig: {
        maxOutputTokens: 2048,
        temperature: 0.4,
        topP: 0.9,
        topK: 40,
        responseMimeType: 'application/json',
        responseJsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
        thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true },
      },
      tools: [{
        functionDeclarations: [{
          name: 'lookup',
          description: 'Find info',
          parametersJsonSchema: { type: 'object', properties: { q: { type: 'string' } } },
        }],
      }],
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['lookup'] } },
    })
  })

  it('replays same-model thought signatures and inserts Google placeholder for unsigned Gemini 3+ tool calls', () => {
    const entries = neutralConversation({
      input: [
        { role: 'user', content: 'Check weather' },
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Plan' }], pulpo_format: 'google_gemini', pulpo_model: 'gemini-3.1-pro-preview', pulpo_signature: VALID_SIG },
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Foreign' }], pulpo_format: 'anthropic_messages', pulpo_model: 'claude-opus-4-6', pulpo_signature: VALID_SIG },
        { type: 'function_call', call_id: 'call:1', name: 'weather', arguments: '{"city":"NYC"}', pulpo_format: 'google_gemini', pulpo_model: 'gemini-3.1-pro-preview', pulpo_signature: VALID_SIG_2 },
        { type: 'function_call', call_id: 'call:2', name: 'time', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call:1', output: [{ type: 'input_text', text: 'Sunny' }, { type: 'input_image', image_url: 'data:image/png;base64,aW1n' }] },
        { type: 'function_call_output', call_id: 'call:2', output: '12:00' },
      ],
    })
    const contents = geminiContentsFromEntries(entries, { upstreamModel: 'gemini-3.1-pro-preview', replayThinking: true })
    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'Check weather' }] },
      {
        role: 'model',
        parts: [
          { thought: true, text: 'Plan', thoughtSignature: VALID_SIG },
          { functionCall: { id: 'call_1', name: 'weather', args: { city: 'NYC' } }, thoughtSignature: VALID_SIG_2 },
          { functionCall: { id: 'call_2', name: 'time', args: {} }, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE },
        ],
      },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'call_1',
              name: 'weather',
              response: { output: 'Sunny' },
              parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1n' } }],
            },
          },
          { functionResponse: { id: 'call_2', name: 'time', response: { output: '12:00' } } },
        ],
      },
    ])
  })

  it('omits call ids and moves tool result images out of functionResponse on Gemini 2.5', () => {
    const entries = neutralConversation({
      input: [
        { role: 'user', content: 'Show chart' },
        { type: 'function_call', call_id: 'call_1', name: 'chart', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call_1', output: [{ type: 'input_image', image_url: 'data:image/png;base64,aW1n' }] },
      ],
    })
    const contents = geminiContentsFromEntries(entries, { upstreamModel: 'gemini-2.5-flash', replayThinking: true })
    expect(contents).toEqual([
      { role: 'user', parts: [{ text: 'Show chart' }] },
      { role: 'model', parts: [{ functionCall: { name: 'chart', args: {} } }] },
      {
        role: 'user',
        parts: [
          { functionResponse: { name: 'chart', response: { output: '(see attached image)' } } },
          { text: 'Images returned by the tool calls above:' },
          { inlineData: { mimeType: 'image/png', data: 'aW1n' } },
        ],
      },
    ])
  })

  it('respects client-disabled thinking and preserves operator generationConfig without overriding maxOutputTokens', () => {
    const disabled = googleGeminiRequest({
      model: 'gemini-2.5-flash',
      input: 'hi',
      max_output_tokens: 512,
      reasoning: { pulpo_thinking: 'disabled' },
      generationConfig: { maxOutputTokens: 99_999, seed: 42, thinkingConfig: { thinkingBudget: 8000 } },
    })
    expect(disabled.generationConfig).toEqual({
      seed: 42,
      maxOutputTokens: 512,
      thinkingConfig: { thinkingBudget: 0 },
    })
  })
})

describe('geminiUsage and translateGeminiStream', () => {
  it('maps Gemini usageMetadata including cached and thinking tokens', () => {
    expect(geminiUsage({
      promptTokenCount: 100,
      cachedContentTokenCount: 40,
      candidatesTokenCount: 20,
      thoughtsTokenCount: 30,
    })).toEqual({
      input_tokens: 100,
      input_tokens_details: { cached_tokens: 40, cache_write_tokens: 0 },
      output_tokens: 50,
      output_tokens_details: { reasoning_tokens: 30 },
      total_tokens: 150,
    })
  })

  it('translates thoughts, text, tool calls, signatures, and usage without concatenating repeated thought signatures', async () => {
    const events = await collect(translateGeminiStream(fromArray([
      {
        responseId: 'resp_g1',
        modelVersion: 'gemini-3.1-pro-preview',
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { thought: true, text: 'Step 1. ', thoughtSignature: VALID_SIG },
              { thought: true, text: 'Step 2.', thoughtSignature: VALID_SIG },
            ],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: 'Answer', thoughtSignature: VALID_SIG_2 },
              { functionCall: { id: 'fc_1', name: 'search', args: { q: 'pulpo' } }, thoughtSignature: VALID_SIG },
            ],
          },
          finishReason: 'STOP',
        }],
        usageMetadata: { promptTokenCount: 50, cachedContentTokenCount: 10, candidatesTokenCount: 12, thoughtsTokenCount: 8 },
      },
    ]), 'gemini-3.1-pro-preview'))

    const completed = events.at(-1)!
    expect(completed.type).toBe('response.completed')
    expect(completed.response).toMatchObject({
      id: 'resp_g1',
      model: 'gemini-3.1-pro-preview',
      status: 'completed',
      output_text: 'Answer',
      usage: { input_tokens: 50, input_tokens_details: { cached_tokens: 10 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 8 } },
      output: [
        { type: 'reasoning', summary: [{ type: 'summary_text', text: 'Step 1. Step 2.' }], pulpo_format: 'google_gemini', pulpo_signature: VALID_SIG },
        { type: 'message', content: [{ type: 'output_text', text: 'Answer' }], pulpo_format: 'google_gemini', pulpo_signature: VALID_SIG_2 },
        { type: 'function_call', call_id: 'fc_1', name: 'search', arguments: '{"q":"pulpo"}', pulpo_format: 'google_gemini', pulpo_signature: VALID_SIG },
      ],
    })
  })

  it('handles MAX_TOKENS, SAFETY, and truncated streams', async () => {
    const truncated = translateGeminiStream(fromArray([
      { responseId: 'r_trunc', candidates: [{ content: { parts: [{ text: 'partial' }] } }] },
    ]), 'gemini-2.5-flash')
    await expect(collect(truncated)).rejects.toThrow('Provider stream ended before the response finished')

    const maxTokens = await collect(translateGeminiStream(fromArray([
      { candidates: [{ content: { parts: [{ text: 'cut' }] }, finishReason: 'MAX_TOKENS' }] },
    ]), 'gemini-2.5-flash'))
    expect(maxTokens.at(-1)).toMatchObject({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } })

    const blocked = await collect(translateGeminiStream(fromArray([
      { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 5 } },
    ]), 'gemini-2.5-flash'))
    expect(blocked.at(-1)).toMatchObject({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'content_filter' } } })
  })

  it('preserves multiple parallel function calls when each supplies its own id', async () => {
    const events = await collect(translateGeminiStream(fromArray([
      {
        responseId: 'resp_parallel',
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { functionCall: { id: 'fc_1', name: 'weather', args: { city: 'NYC' } }, thoughtSignature: VALID_SIG },
              { functionCall: { id: 'fc_2', name: 'time', args: { tz: 'UTC' } }, thoughtSignature: VALID_SIG_2 },
            ],
          },
          finishReason: 'STOP',
        }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
      },
    ]), 'gemini-3.1-pro-preview'))
    expect(events.at(-1)?.response).toMatchObject({
      output: [
        { type: 'function_call', call_id: 'fc_1', name: 'weather', arguments: '{"city":"NYC"}', pulpo_signature: VALID_SIG },
        { type: 'function_call', call_id: 'fc_2', name: 'time', arguments: '{"tz":"UTC"}', pulpo_signature: VALID_SIG_2 },
      ],
    })
  })

  it('parses SSE frames split across arbitrary byte chunks including split CRLF boundaries', async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"a":1}\r'))
        controller.enqueue(encoder.encode('\n\r'))
        controller.enqueue(encoder.encode('\ndata: {"b":2}\r\n\r\n'))
        controller.close()
      },
    })
    const parsed: unknown[] = []
    for await (const chunk of parseGeminiSse(stream)) parsed.push(chunk)
    expect(parsed).toEqual([{ a: 1 }, { b: 2 }])
  })
})

describe('openGoogleGeminiStream retries', () => {
  it('strips an unsupported generationConfig field and retries', async () => {
    const calls: Array<{ url: string; headers: HeadersInit | undefined; body: Record<string, unknown> }> = []
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      calls.push({ url: String(url), headers: init?.headers, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      if (calls.length === 1) {
        return new Response(JSON.stringify({ error: { code: 400, message: 'Unknown name "topK": not supported for this model', status: 'INVALID_ARGUMENT' } }), { status: 400 })
      }
      return sseResponse([{ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } }])
    })
    const events = await collect(await openGoogleGeminiStream(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-test', timeoutMs: 5_000, fetch: fetchMock },
      { model: 'models/gemini-2.5-flash', input: 'hi', top_k: 40 },
    ))
    expect(calls).toHaveLength(2)
    expect(calls[0]!.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
    expect((calls[0]!.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-test')
    expect(calls[0]!.body.generationConfig).toMatchObject({ topK: 40 })
    expect(calls[1]!.body.generationConfig).toBeUndefined()
    expect(events.at(-1)).toMatchObject({ type: 'response.completed', response: { output_text: 'ok' } })
  })

  it('strips invalid replayed thought signatures and retries once', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (bodies.length === 1) {
        return new Response(JSON.stringify({ error: { code: 400, message: 'Invalid thought_signature on model part', status: 'INVALID_ARGUMENT' } }), { status: 400 })
      }
      return sseResponse([{ candidates: [{ content: { parts: [{ text: 'recovered' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } }])
    })
    const events = await collect(await openGoogleGeminiStream(
      { baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'AIza-test', timeoutMs: 5_000, fetch: fetchMock },
      {
        model: 'gemini-3.1-pro-preview',
        input: [
          { role: 'user', content: 'call tool' },
          { type: 'reasoning', summary: [{ type: 'summary_text', text: 'old thought' }], pulpo_format: 'google_gemini', pulpo_model: 'gemini-3.1-pro-preview', pulpo_signature: VALID_SIG },
          { type: 'function_call', call_id: 'c1', name: 'tool', arguments: '{}', pulpo_format: 'google_gemini', pulpo_model: 'gemini-3.1-pro-preview', pulpo_signature: VALID_SIG },
          { type: 'function_call_output', call_id: 'c1', output: 'done' },
        ],
      },
    ))
    expect(bodies).toHaveLength(2)
    expect(bodies[1]!.contents).toEqual([
      { role: 'user', parts: [{ text: 'call tool' }] },
      { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'tool', args: {} }, thoughtSignature: GEMINI_SKIP_THOUGHT_SIGNATURE }] },
      { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'tool', response: { output: 'done' } } }] },
    ])
    expect(events.at(-1)).toMatchObject({ type: 'response.completed', response: { output_text: 'recovered' } })
  })
})
