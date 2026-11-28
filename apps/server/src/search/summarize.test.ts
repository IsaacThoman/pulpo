import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { gzipSync } from 'node:zlib'
import Fastify from 'fastify'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchPublicPage, pageText, streamPageSummary } from './summarize.js'

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(), request: vi.fn(), synthesis: vi.fn(), model: vi.fn(), get: vi.fn(), set: vi.fn(),
}))

vi.mock('node:dns/promises', () => ({ lookup: mocks.lookup }))
vi.mock('node:https', () => ({ request: mocks.request }))
vi.mock('node:http', async importOriginal => ({ ...(await importOriginal<typeof import('node:http')>()), request: mocks.request }))
vi.mock('../redis.js', () => ({ redis: { status: 'ready', get: mocks.get, set: mocks.set } }))
vi.mock('./quick-answer.js', () => ({
  resolveSearchSynthesisModel: mocks.model,
  streamSearchSynthesis: mocks.synthesis,
  sendSearchEvents: async (reply: import('fastify').FastifyReply, _signal: unknown,
    generate: (signal: AbortSignal) => AsyncIterable<unknown>) => {
    const frames = []
    for await (const item of generate(new AbortController().signal)) frames.push(item)
    return reply.send(frames)
  },
}))

function webResponse({ statusCode = 200, headers = { 'content-type': 'text/html' } as Record<string, string>, body = '' }) {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })
}

function respondWith(...responses: ReturnType<typeof webResponse>[]) {
  mocks.request.mockImplementation((_url, _options, callback) => Object.assign(new EventEmitter(), {
    end: () => callback(responses.shift()!),
  }))
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  mocks.get.mockResolvedValue(null)
  mocks.synthesis.mockImplementation(async function* () { yield '- One'; yield '\n- Two\n- Three\n\nKey takeaways' })
})

describe('page summaries', () => {
  it('extracts readable text, drops hidden blocks and caps bytes', () => {
    expect(pageText('<head>Metadata</head><script>alert(1)</script><p>Seed &amp; soil &#x1F331;</p><!-- comment -->')).toBe('Seed & soil 🌱')
    expect(Buffer.byteLength(pageText('🌱'.repeat(9000)))).toBe(16_384)
  })

  it('rejects mixed private DNS replies before opening a socket', async () => {
    mocks.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.1', family: 4 }])
    await expect(fetchPublicPage('https://www.example.org', new AbortController().signal)).rejects.toMatchObject({ code: 'summary_unsafe_url' })
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it('pins the original connection and rejects a redirect to an internal destination', async () => {
    respondWith(webResponse({ statusCode: 302, headers: { location: 'https://localhost./admin' } }))
    await expect(fetchPublicPage('https://www.example.org', new AbortController().signal)).rejects.toMatchObject({ code: 'summary_unsafe_url' })
    const [url, options] = mocks.request.mock.calls[0]!
    expect(url.hostname).toBe('www.example.org')
    const pinned = vi.fn()
    options.lookup('www.example.org', {}, pinned)
    expect(pinned).toHaveBeenCalledWith(null, '93.184.216.34', 4)
    expect(mocks.request).toHaveBeenCalledOnce()
  })

  it('sends a descriptive user-agent and decompresses bounded gzip responses', async () => {
    const gz = gzipSync(Buffer.from('<main><p>Compressed article text</p></main>'))
    respondWith(Object.assign(Readable.from([gz]), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' },
    }))
    await expect(fetchPublicPage('https://www.example.org/wiki', new AbortController().signal)).resolves.toBe('Compressed article text')
    const [, options] = mocks.request.mock.calls[0]!
    expect(options.headers['user-agent']).toContain('PulpoSearch')
    expect(options.headers['accept-encoding']).toContain('gzip')
  })

  it('revalidates DNS for each public-looking redirect', async () => {
    mocks.lookup.mockResolvedValueOnce([{ address: '93.184.216.34', family: 4 }]).mockResolvedValueOnce([{ address: '::1', family: 6 }])
    respondWith(webResponse({ statusCode: 301, headers: { location: 'https://other.example.org/redirect' } }))
    await expect(fetchPublicPage('https://www.example.org', new AbortController().signal)).rejects.toMatchObject({ code: 'summary_unsafe_url' })
    expect(mocks.lookup).toHaveBeenLastCalledWith('other.example.org', { all: true })
    expect(mocks.request).toHaveBeenCalledOnce()
  })

  it('streams extracted text through fast synthesis and caches only the resulting summary', async () => {
    respondWith(webResponse({ body: '<article>Page content</article>' }))
    const app = Fastify()
    app.get('/', (_request, reply) => streamPageSummary(reply, 'user', { url: 'https://www.example.org/#part', query: 'test', title: 'untrusted title' }))
    try {
      const result = await app.inject('/')
      expect(result.json()).toEqual([{ type: 'text', text: '- One' }, { type: 'text', text: '\n- Two\n- Three\n\nKey takeaways' }, { type: 'done' }])
      expect(mocks.model).toHaveBeenCalledWith('user', 'fast')
      expect(JSON.parse(mocks.synthesis.mock.calls[0]![3])).toEqual({ url: 'https://www.example.org/', query: 'test', document: 'Page content' })
      expect(mocks.set).toHaveBeenCalledWith(expect.stringMatching(/^search:summary:v1:[a-f0-9]{64}$/), JSON.stringify('- One\n- Two\n- Three\n\nKey takeaways'), 'EX', 21_600)
      mocks.get.mockResolvedValue(JSON.stringify('- Cached summary'))
      expect((await app.inject('/')).json()).toEqual([{ type: 'text', text: '- Cached summary' }, { type: 'done' }])
      expect(mocks.request).toHaveBeenCalledOnce()
      expect(mocks.synthesis).toHaveBeenCalledOnce()
    } finally {
      await app.close()
    }
  })
})

it('leaves failed or partial summaries uncached', async () => {
  respondWith(webResponse({ body: '<p>Page content</p>' }))
  mocks.synthesis.mockImplementation(async function* () {
    yield 'Partial'
    throw new Error('Upstream stopped')
  })
  const app = Fastify()
  app.get('/', (_request, reply) => streamPageSummary(reply, 'user', { url: 'https://www.example.org' }))
  try {
    expect((await app.inject('/')).statusCode).toBe(500)
    expect(mocks.set).not.toHaveBeenCalled()
  } finally {
    await app.close()
  }
})
