import { describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { readFile } from 'node:fs/promises'
import { AZURE_MAI_IMAGE_PRESET, GOOGLE_GEMINI_IMAGE_PRESET, META_MUSE_IMAGE_PRESET, OPENAI_IMAGE_PRESET, OPENROUTER_IMAGE_PRESET, type ImageModel } from '@pulpo/contracts'
import { generateImage, imageProviderEndpoint, validateImageBytes } from './provider.js'
const model = (meta = false): ImageModel => ({ ...(meta ? META_MUSE_IMAGE_PRESET : AZURE_MAI_IMAGE_PRESET), id: 'image', providerConnectionId: '11111111-1111-4111-8111-111111111111' })
const png = () => sharp({ create: { width: 16, height: 16, channels: 3, background: '#f24' } }).png().toBuffer()
const options = (meta = false) => ({ model: model(meta), baseUrl: meta ? 'https://api.meta.ai/v1' : 'https://example.services.ai.azure.com', apiKey: 'SECRET', prompt: 'A red fox', references: [], signal: new AbortController().signal })
const geminiOptions = () => ({ ...options(), model: { ...model(), ...GOOGLE_GEMINI_IMAGE_PRESET }, baseUrl: 'https://generativelanguage.googleapis.com/v1beta' })
const openaiOptions = () => ({ ...options(), model: { ...model(), ...OPENAI_IMAGE_PRESET }, baseUrl: 'https://api.openai.com/v1' })
const openRouterOptions = () => ({ ...options(), model: { ...model(), ...OPENROUTER_IMAGE_PRESET }, baseUrl: 'https://openrouter.ai/api/v1' })
describe('image providers', () => {
  it('posts Google Gemini generations with x-goog-api-key, filters thought parts, and parses usage', async () => {
    const data = await png()
    const jpeg = await sharp(data).jpeg().toBuffer()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      responseId: 'gemini-resp-1',
      candidates: [{
        finishReason: 'STOP',
        content: {
          role: 'model',
          parts: [
            { thought: true, text: 'private thought text' },
            { thought: true, inlineData: { mimeType: 'image/png', data: data.toString('base64') } },
            { text: 'Here is your red fox.' },
            { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') }, thoughtSignature: 'AAAA' },
          ],
        },
      }],
      usageMetadata: {
        promptTokenCount: 11,
        candidatesTokenCount: 1120,
        thoughtsTokenCount: 624,
        totalTokenCount: 1755,
        promptTokensDetails: [{ modality: 'TEXT', tokenCount: 11 }],
        candidatesTokensDetails: [{ modality: 'IMAGE', tokenCount: 1120 }],
      },
    }))
    const result = await generateImage({ ...geminiOptions(), aspectRatio: '3:2', fetch: fetcher })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent')
    expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'x-goog-api-key': 'SECRET', 'Content-Type': 'application/json' } })
    expect(request!.headers).not.toHaveProperty('Authorization')
    expect(JSON.parse(String(request!.body))).toEqual({
      contents: [{ role: 'user', parts: [{ text: 'A red fox' }] }],
      generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '3:2' } },
    })
    expect(result).toEqual({
      data: jpeg,
      mimeType: 'image/jpeg',
      text: 'Here is your red fox.',
      upstreamResponseId: 'gemini-resp-1',
      usage: {
        inputTokens: 11,
        outputTokens: 1744,
        totalTokens: 1755,
        inputDetails: { textTokens: 11, imageTokens: 0 },
        outputDetails: { textTokens: 624, imageTokens: 1120, reasoningTokens: 624 },
      },
    })
    expect(JSON.stringify(result)).not.toContain('private thought')
    expect(JSON.stringify(result)).not.toContain('thoughtSignature')
  })
  it('sends Google Gemini edits as inlineData parts, omits imageConfig for auto framing, and normalizes MPOs', async () => {
    const data = await png()
    const mpo = await readFile(new URL('./fixtures/oriented-mpo.jpg', import.meta.url))
    const webp = await sharp(data).webp().toBuffer()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: data.toString('base64') } }] } }],
    }))
    const result = await generateImage({
      ...geminiOptions(),
      baseUrl: 'https://generativelanguage.googleapis.com',
      aspectRatio: 'auto',
      references: [{ data: mpo, mimeType: 'image/jpeg' }, { data: webp, mimeType: 'image/webp' }],
      fetch: fetcher,
    })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent')
    const body = JSON.parse(String(request!.body))
    expect(body.generationConfig).toEqual({ responseModalities: ['TEXT', 'IMAGE'] })
    expect(body.contents[0].parts).toHaveLength(3)
    expect(body.contents[0].parts[0]).toEqual({ text: 'A red fox' })
    expect(body.contents[0].parts[1].inlineData.mimeType).toBe('image/jpeg')
    const sentJpeg = Buffer.from(body.contents[0].parts[1].inlineData.data, 'base64')
    expect(sentJpeg.includes(Buffer.from('MPF\0'))).toBe(false)
    expect(await sharp(sentJpeg).metadata()).toMatchObject({ width: 32, height: 64 })
    expect(body.contents[0].parts[2].inlineData.mimeType).toBe('image/webp')
    expect(result).toEqual({ data, mimeType: 'image/png', text: '' })
  })
  it.each([
    ['https://generativelanguage.googleapis.com', 'gemini-nano-banana-3', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent'],
    ['https://generativelanguage.googleapis.com/v1beta/', 'models/gemini-nano-banana-2.1', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-2.1:generateContent'],
    ['https://proxy.example/gemini/v1beta', 'gemini-3.1-flash-image', 'https://proxy.example/gemini/v1beta/models/gemini-3.1-flash-image:generateContent'],
  ])('resolves Google Gemini base URL %s and model %s', (baseUrl, upstreamModelId, expected) => {
    expect(imageProviderEndpoint(baseUrl, 'google-gemini', false, upstreamModelId)).toBe(expected)
  })
  it('rejects missing or invalid Google Gemini model IDs and policy or incomplete responses', async () => {
    const data = await png()
    expect(() => imageProviderEndpoint('https://generativelanguage.googleapis.com/v1beta', 'google-gemini', false, 'models/')).toThrow('upstream model ID')
    expect(() => imageProviderEndpoint('https://generativelanguage.googleapis.com/v1beta', 'google-gemini', false, 'google/gemini-nano-banana-3')).toThrow('path segments')
    for (const [payload, pattern] of [
      [{ promptFeedback: { blockReason: 'SAFETY' } }, 'content policy'],
      [{ candidates: [{ finishReason: 'IMAGE_SAFETY' }] }, 'content policy'],
      [{ candidates: [{ finishReason: 'NO_IMAGE', content: { parts: [{ text: 'Cannot draw that' }] } }] }, 'no completed image'],
      [{ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] }, 'did not complete'],
      [{ candidates: [{ finishReason: 'STOP', content: { parts: [{ inlineData: { mimeType: 'image/png', data: data.toString('base64') } }, { inlineData: { mimeType: 'image/png', data: data.toString('base64') } }] } }] }, 'one generated image'],
    ] as const) {
      await expect(generateImage({ ...geminiOptions(), fetch: async () => Response.json(payload) })).rejects.toThrow(pattern)
    }
    const invalidKeyFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 }))
    await expect(generateImage({ ...geminiOptions(), fetch: invalidKeyFetch })).rejects.toThrow('credentials or access are invalid')
  })
  it('posts OpenRouter generations to the dedicated Images API with bearer auth and the requested framing', async () => {
    const data = await png()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }], usage: { cost: 0.01 } }))
    const result = await generateImage({ ...openRouterOptions(), aspectRatio: '2:3', fetch: fetcher })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://openrouter.ai/api/v1/images')
    expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer SECRET', 'Content-Type': 'application/json' } })
    expect(JSON.parse(String(request!.body))).toEqual({ model: 'microsoft/mai-image-2.7-flash', prompt: 'A red fox', n: 1, aspect_ratio: '2:3' })
    expect(result).toMatchObject({ data, mimeType: 'image/png' })
  })
  it('sends OpenRouter edit references as JSON data URLs and saves the returned format', async () => {
    const data = await png()
    const jpeg = await sharp(data).jpeg().toBuffer()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: jpeg.toString('base64'), media_type: 'image/jpeg' }] }))
    const references = [{ data, mimeType: 'image/png' }, { data: jpeg, mimeType: 'image/jpeg' }]
    const result = await generateImage({ ...openRouterOptions(), baseUrl: 'https://openrouter.ai/', references, fetch: fetcher })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://openrouter.ai/api/v1/images')
    const body = JSON.parse(String(request!.body))
    expect(body.aspect_ratio).toBe('auto')
    expect(body.input_references).toHaveLength(2)
    for (const [index, reference] of references.entries()) {
      const part = body.input_references[index]
      expect(part.type).toBe('image_url')
      expect(part.image_url.url).toMatch(`data:${reference.mimeType};base64,`)
      const bytes = Buffer.from(part.image_url.url.split(',')[1], 'base64')
      expect(await sharp(bytes).metadata()).toMatchObject({ width: 16, height: 16 })
    }
    expect(result).toMatchObject({ data: jpeg, mimeType: 'image/jpeg' })
  })
  it.each([
    ['1:1', '1024x1024', 1024, 1024],
    ['3:2', '1536x1024', 1200, 800],
    ['2:3', '1024x1536', 800, 1200],
  ] as const)('honors explicit %s framing using provider-supported dimensions', async (aspectRatio, size, width, height) => {
    const data = await png()
    for (const edit of [false, true]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
      const references = edit ? [{ data, mimeType: 'image/png' }] : []
      await generateImage({ ...openaiOptions(), aspectRatio, references, fetch: fetcher })
      const body = fetcher.mock.calls[0]![1]!.body
      expect(edit ? (body as FormData).get('size') : JSON.parse(String(body)).size).toBe(size)
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
    await generateImage({ ...options(), aspectRatio, fetch: fetcher })
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]!.body))).toMatchObject({ width, height, auto_aspect_ratio: false })
    expect(width * height).toBeLessThanOrEqual(1_048_576)
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(768)
  })
  it.each([undefined, 'auto'] as const)('leaves %s framing to the model and preserves nonsquare edit references and results', async aspectRatio => {
    for (const [width, height] of [[160, 90], [90, 160]] as const) {
      const data = await sharp({ create: { width, height, channels: 3, background: '#f24' } }).png().toBuffer()
      for (const base of [options(), openaiOptions()]) {
        for (const edit of [false, true]) {
          const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
          const result = await generateImage({ ...base, aspectRatio, references: edit ? [{ data, mimeType: 'image/png' }] : [], fetch: fetcher })
          expect(result.data).toEqual(data)
          const body = fetcher.mock.calls[0]![1]!.body
          const openai = base.model.adapter === 'openai-images'
          if (edit) {
            const form = body as FormData
            expect(form.get(openai ? 'size' : 'auto_aspect_ratio')).toBe(openai ? 'auto' : 'true')
            const reference = form.get(openai ? 'image[]' : 'image') as File
            expect(await sharp(Buffer.from(await reference.arrayBuffer())).metadata()).toMatchObject({ width, height })
            expect(form.has('width')).toBe(false)
            expect(form.has('height')).toBe(false)
          } else {
            const payload = JSON.parse(String(body))
            expect(payload).toMatchObject(openai ? { size: 'auto' } : { auto_aspect_ratio: true })
            expect(payload).not.toHaveProperty('width')
            expect(payload).not.toHaveProperty('height')
          }
        }
      }
    }
  })
  it('keeps older MAI deployments compatible without automatic aspect-ratio support', async () => {
    const data = await png()
    const legacy = { ...model(), name: 'MAI-Image-2.5', upstreamModelId: 'old-deployment', supportsAutoAspectRatio: undefined }
    for (const edit of [false, true]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
      await generateImage({ ...options(), model: legacy, references: edit ? [{ data, mimeType: 'image/png' }] : [], fetch: fetcher })
      const body = fetcher.mock.calls[0]![1]!.body
      if (edit) expect((body as FormData).has('auto_aspect_ratio')).toBe(false)
      else expect(JSON.parse(String(body))).toEqual({ model: 'old-deployment', prompt: 'A red fox' })
    }
  })
  it('passes explicit framing in the prompt for MAI edits and Muse without unsupported size parameters', async () => {
    const data = await png()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
    await generateImage({ ...options(), aspectRatio: '3:2', references: [{ data, mimeType: 'image/png' }], fetch: fetcher })
    const form = fetcher.mock.calls[0]![1]!.body as FormData
    expect(form.get('prompt')).toBe('A red fox\n\nOutput aspect ratio: 3:2.')
    expect(form.get('auto_aspect_ratio')).toBe('true')
    expect(form.has('width')).toBe(false)
    expect(form.has('height')).toBe(false)
    const metaFetch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: 'completed', output: [{ type: 'image_generation_call', status: 'completed', result: data.toString('base64') }] }))
    await generateImage({ ...options(true), aspectRatio: '2:3', fetch: metaFetch })
    const body = JSON.parse(String(metaFetch.mock.calls[0]![1]!.body))
    expect(body.input[0].content[0].text).toBe('A red fox\n\nOutput aspect ratio: 2:3.')
    expect(body).not.toHaveProperty('size')
    expect(body).not.toHaveProperty('auto_aspect_ratio')
  })
  it('uses the OpenAI Images API with bearer auth, one PNG and optional token usage', async () => {
    const data = await png()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }], usage: { input_tokens: 12, output_tokens: 30, total_tokens: 42 } }))
    const result = await generateImage({ ...openaiOptions(), model: { ...openaiOptions().model, upstreamModelId: 'gpt-image-2.5-sunburst' }, fetch: fetcher })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/images/generations')
    expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer SECRET', 'Content-Type': 'application/json' } })
    expect(request!.headers).not.toHaveProperty('api-key')
    expect(JSON.parse(String(request!.body))).toEqual({ model: 'gpt-image-2.5-sunburst', prompt: 'A red fox', n: 1, size: 'auto', output_format: 'png' })
    expect(result).toEqual({ data, mimeType: 'image/png', text: '', usage: { inputTokens: 12, outputTokens: 30, totalTokens: 42 } })
    const withoutUsage = await generateImage({ ...openaiOptions(), fetch: async () => Response.json({ data: [{ b64_json: data.toString('base64') }] }) })
    expect(withoutUsage).not.toHaveProperty('usage')
  })
  it('uploads all OpenAI edit references as image[] files, including previous renders', async () => {
    const data = await png()
    const references = await Promise.all(['png', 'jpeg', 'webp', 'png'].map(async format => ({ data: await sharp(data).toFormat(format as 'png' | 'jpeg' | 'webp').toBuffer(), mimeType: `image/${format}` })))
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }], usage: { input_tokens: 40, input_tokens_details: { text_tokens: 10, image_tokens: 30, cached_tokens: 5, cached_tokens_details: { text_tokens: 2, image_tokens: 3 } }, output_tokens: 20, output_tokens_details: { text_tokens: 0, image_tokens: 20 }, total_tokens: 60 } }))
    const result = await generateImage({ ...openaiOptions(), references: references.map(reference => ({ ...reference, priorImageItem: { id: 'meta-image', type: 'image_generation_call', status: 'completed' } })), fetch: fetcher })
    expect(result.usage).toMatchObject({ inputTokens: 40, inputDetails: { textTokens: 10, imageTokens: 30, cachedTokens: 5, cachedDetails: { textTokens: 2, imageTokens: 3 } }, outputDetails: { textTokens: 0, imageTokens: 20 } })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/images/edits')
    expect(request!.headers).toEqual({ Authorization: 'Bearer SECRET' })
    const form = request!.body as FormData
    expect(form).toBeInstanceOf(FormData)
    expect(form.get('model')).toBe(OPENAI_IMAGE_PRESET.upstreamModelId)
    expect(form.get('prompt')).toBe('A red fox')
    expect(form.get('n')).toBe('1'); expect(form.get('size')).toBe('auto'); expect(form.get('output_format')).toBe('png')
    expect(form.has('input')).toBe(false); expect(form.has('image')).toBe(false)
    const files = form.getAll('image[]') as File[]
    expect(files.map(file => file.name)).toEqual(['reference-1.png', 'reference-2.jpg', 'reference-3.webp', 'reference-4.png'])
    for (const [index, file] of files.entries()) {
      expect(file.type).toBe(references[index]!.mimeType)
      const bytes = Buffer.from(await file.arrayBuffer())
      expect(await sharp(bytes).metadata()).toMatchObject({ width: 16, height: 16 })
      const before = await sharp(references[index]!.data).raw().toBuffer()
      const after = await sharp(bytes).raw().toBuffer()
      expect(after.length).toBe(before.length)
      expect(Math.max(...after.map((value, i) => Math.abs(value - before[i]!)))).toBeLessThanOrEqual(3)
    }
    fetcher.mockClear()
    await expect(generateImage({ ...openaiOptions(), references: [...references, references[0]!], fetch: fetcher })).rejects.toThrow('at most 4')
    await expect(generateImage({ ...openaiOptions(), references: [{ data: Buffer.from('invalid'), mimeType: 'image/png' }], fetch: fetcher })).rejects.toThrow('Unsupported')
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each([false, true, 'openai'] as const)('normalizes MPO references at the %s provider boundary', async kind => {
    const data = await readFile(new URL('./fixtures/oriented-mpo.jpg', import.meta.url))
    const output = await png()
    const reference = Object.freeze({ data, mimeType: 'image/jpeg' })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(kind === true
      ? { status: 'completed', output: [{ type: 'image_generation_call', status: 'completed', result: output.toString('base64') }] }
      : { data: [{ b64_json: output.toString('base64') }] }))
    await generateImage({ ...(kind === 'openai' ? openaiOptions() : options(kind)), references: [reference], fetch: fetcher })
    let bytes: Buffer
    if (kind === true) {
      const body = JSON.parse(String(fetcher.mock.calls[0]![1]!.body))
      const url = body.input[0].content[1].image_url as string
      expect(url).toMatch(/^data:image\/jpeg;base64,/)
      bytes = Buffer.from(url.split(',')[1]!, 'base64')
    } else {
      const form = fetcher.mock.calls[0]![1]!.body as FormData
      const file = form.get(kind === 'openai' ? 'image[]' : 'image') as File
      expect(file.type).toBe('image/jpeg'); expect(file.name).toBe('reference-1.jpg')
      bytes = Buffer.from(await file.arrayBuffer())
    }
    expect(bytes.includes(Buffer.from('MPF\0'))).toBe(false)
    expect(await sharp(bytes).metadata()).toMatchObject({ width: 32, height: 64 })
    expect(reference.data).toEqual(data)
    expect(reference.data.includes(Buffer.from('MPF\0'))).toBe(true)
  })
  it.each([
    ['https://api.openai.com', 'https://api.openai.com/v1/images/generations'],
    ['https://api.openai.com/v1/', 'https://api.openai.com/v1/images/generations'],
    ['https://proxy.example/api/openai/v1', 'https://proxy.example/api/openai/v1/images/generations'],
  ])('resolves OpenAI base URL %s', (baseUrl, expected) => {
    expect(imageProviderEndpoint(baseUrl, 'openai-images', false)).toBe(expected)
  })
  it.each(['https://user:secret@example.test/v1', 'https://example.test/v1?key=secret', 'https://example.test/v1#fragment'])('rejects unsafe URL components in %s', baseUrl => {
    expect(() => imageProviderEndpoint(baseUrl, 'openai-images', false)).toThrow('must not include')
  })
  it('rejects missing, multiple, URL-only and corrupt OpenAI results without fetching image URLs', async () => {
    const data = await png()
    for (const payload of [{ data: [] }, { data: [{ url: 'https://example.test/image.png' }] }, { data: [{ b64_json: 'AAAA' }] }, { data: [{ b64_json: data.toString('base64') }, { b64_json: data.toString('base64') }] }]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(payload))
      await expect(generateImage({ ...openaiOptions(), fetch: fetcher })).rejects.toThrow()
      expect(fetcher).toHaveBeenCalledOnce()
    }
  })
  it('uses Azure JSON generations with deployment names, PNG output and no retries', async () => {
    const data = await png()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
    const result = await generateImage({ ...options(), model: { ...model(), upstreamModelId: 'my-deployment' }, fetch: fetcher })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://example.services.ai.azure.com/mai/v1/images/generations')
    expect(request).toMatchObject({ redirect: 'error', headers: { 'api-key': 'SECRET' } })
    expect(JSON.parse(String(request!.body))).toEqual({ model: 'my-deployment', prompt: 'A red fox', auto_aspect_ratio: true })
    expect(result.data).toEqual(data); expect(result.mimeType).toBe('image/png')
    expect(imageProviderEndpoint('https://example.test/mai/v1/', 'azure-mai', true)).toBe('https://example.test/mai/v1/images/edits')
    expect(() => imageProviderEndpoint('https://example.test/openai/v1', 'azure-mai', false)).toThrow('Foundry')
  })
  it('uses multipart edits and rejects excessive or unsupported references before HTTP', async () => {
    const data = await png(); const reference = { data, mimeType: 'image/png' }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ b64_json: data.toString('base64') }] }))
    await generateImage({ ...options(), references: [reference], fetch: fetcher })
    const [url, request] = fetcher.mock.calls[0]!
    expect(String(url)).toContain('/images/edits')
    expect(request!.body).toBeInstanceOf(FormData)
    const form = request!.body as FormData
    expect(form.get('prompt')).toBe('A red fox'); expect((form.get('image') as Blob).type).toBe('image/png')
    expect(request!.headers).not.toHaveProperty('Content-Type')
    fetcher.mockClear()
    await expect(generateImage({ ...options(), references: [reference, reference], fetch: fetcher })).rejects.toThrow('one reference')
    await expect(generateImage({ ...options(), references: [{ data: await sharp(data).webp().toBuffer(), mimeType: 'image/webp' }], fetch: fetcher })).rejects.toThrow('Unsupported')
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('uses Meta Responses with stateless image replay and fresh image parts', async () => {
    const data = await png()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id: 'response-2', status: 'completed', output: [
      { type: 'reasoning', text: 'private reasoning' }, { type: 'message', content: [{ type: 'output_text', text: 'Here is the fox.' }] },
      { type: 'image_generation_call', id: 'image-2', status: 'completed', result: data.toString('base64') },
    ], usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 } }))
    const result = await generateImage({ ...options(true), fetch: fetcher, references: [
      { data, mimeType: 'image/png', priorImageItem: { id: 'image-1', type: 'image_generation_call', status: 'completed' } },
      { data, mimeType: 'image/png' },
    ] })
    const [url, request] = fetcher.mock.calls[0]!
    expect(url).toBe('https://api.meta.ai/v1/responses')
    const body = JSON.parse(String(request!.body))
    expect(body).toMatchObject({ model: 'muse-image-1.0', store: false, input: [{ id: 'image-1', type: 'image_generation_call', result: data.toString('base64') }, { role: 'user', content: [{ type: 'input_text' }, { type: 'input_image' }] }] })
    expect(body).not.toHaveProperty('previous_response_id')
    expect(result.text).toBe('Here is the fox.'); expect(result.usage).toEqual({ inputTokens: 40, outputTokens: 10, totalTokens: 50 })
    expect(result.imageItem).toEqual({ id: 'image-2', type: 'image_generation_call', status: 'completed' })
    expect(JSON.stringify(result)).not.toContain('private reasoning')
  })
  it.each([400, 401, 403, 404, 429, 500])('sanitizes HTTP %s without a retry', async status => {
    for (const input of [options(), options(true), openaiOptions()]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('SECRET echoed prompt', { status }))
      await expect(generateImage({ ...input, fetch: fetcher })).rejects.toThrow(/^Image provider/)
      expect(fetcher).toHaveBeenCalledOnce()
    }
  })
  it('rejects refused, incomplete, malformed and oversized output', async () => {
    for (const payload of [{ status: 'in_progress' }, { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No' }] }] }, { status: 'completed', output: [{ type: 'image_generation_call', status: 'completed', result: 'AAAA' }] }]) {
      await expect(generateImage({ ...options(true), fetch: async () => Response.json(payload) })).rejects.toThrow()
    }
    await expect(generateImage({ ...options(), fetch: async () => new Response('not-json') })).rejects.toThrow('invalid response')
    await expect(validateImageBytes(new Uint8Array(21 * 1024 * 1024))).rejects.toThrow('20 MiB')
  })
  it('honors cancellation and sanitizes network errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('SECRET upstream URL'))
    await expect(generateImage({ ...options(), fetch: fetcher })).rejects.toThrow('connection failed')
    fetcher.mockClear()
    await expect(generateImage({ ...options(), signal: AbortSignal.abort(), fetch: fetcher })).rejects.toThrow()
    expect(fetcher).not.toHaveBeenCalled()
  })
  it.each(['headers', 'body'])('honors in-flight timeouts while reading response %s', async phase => {
    const signal = AbortSignal.timeout(20)
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => {
      if (phase === 'headers') return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('SECRET transport diagnostic')), { once: true })
      })
      return new Response(new ReadableStream({
        start(controller) { signal.addEventListener('abort', () => controller.error(new Error('SECRET transport diagnostic')), { once: true }) },
      }))
    })
    await expect(generateImage({ ...options(), signal, fetch: fetcher })).rejects.toThrow('Image generation was cancelled or timed out')
    expect(fetcher).toHaveBeenCalledOnce()
  })
})
