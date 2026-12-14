import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AppError } from '../../lib/errors.js'

const config = vi.hoisted(() => ({
  OFFICE_CONVERTER_URL: '' as string | undefined,
  OFFICE_CONVERTER_TOKEN: undefined as string | undefined,
  OFFICE_CONVERTER_TIMEOUT_SECONDS: 0.2,
}))
vi.mock('../../config.js', () => ({ getConfig: () => config }))
const { convertOfficeFile, isTransientConversionError, OFFICE_CONVERTER_MAX_INPUT_BYTES, officeConversionAvailable } = await import('./converter.js')

let server: Server | null = null
async function start(handler: RequestListener) {
  server = createServer(handler)
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  config.OFFICE_CONVERTER_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const bodyOf = (request: IncomingMessage) => new Promise<Buffer>((resolve) => {
  const chunks: Buffer[] = []
  request.on('data', (chunk: Buffer) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks)))
})
const convert = () => convertOfficeFile({ bytes: new Uint8Array([1]), from: '.DOC', to: 'docx' })

beforeEach(() => {
  config.OFFICE_CONVERTER_URL = ''
  config.OFFICE_CONVERTER_TOKEN = undefined
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  if (!server) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = null
})

describe('Office conversion service client', () => {
  it('is unavailable until the service is configured', async () => {
    expect(officeConversionAvailable()).toBe(false)
    await expect(convert()).rejects.toMatchObject({ statusCode: 503, code: 'office_converter_unavailable' })
  })

  it('sends the file with its formats and token and returns the converted bytes', async () => {
    let seen: { url?: string; authorization?: string; type?: string; body?: Buffer } = {}
    await start(async (request, response) => {
      seen = { url: request.url, authorization: request.headers.authorization, type: request.headers['content-type'], body: await bodyOf(request) }
      response.writeHead(200, { 'content-type': 'application/octet-stream' })
      response.end(Buffer.from('converted'))
    })
    config.OFFICE_CONVERTER_TOKEN = 't'.repeat(32)
    expect(officeConversionAvailable()).toBe(true)
    expect(Buffer.from(await convert()).toString()).toBe('converted')
    expect(seen).toEqual({ url: '/v1/convert?from=doc&to=docx', authorization: `Bearer ${'t'.repeat(32)}`, type: 'application/octet-stream', body: Buffer.from([1]) })
  })

  it('refuses files larger than the service takes without sending them', async () => {
    const handler = vi.fn()
    await start(handler)
    await expect(convertOfficeFile({ bytes: new Uint8Array(OFFICE_CONVERTER_MAX_INPUT_BYTES + 1), from: 'doc', to: 'docx' }))
      .rejects.toMatchObject({ statusCode: 413, code: 'office_file_too_large' })
    expect(handler).not.toHaveBeenCalled()
  })

  it.each([
    ['encrypted', 422, 'office_file_encrypted'],
    ['unexpected_content', 415, 'office_file_unreadable'],
    ['busy', 503, 'office_converter_busy'],
    ['timeout', 504, 'office_conversion_timeout'],
  ])('maps the service failure %s to %i %s', async (code, status, appCode) => {
    await start((_request, response) => {
      response.writeHead(code === 'busy' ? 503 : 422, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code } }))
    })
    await expect(convert()).rejects.toMatchObject({ statusCode: status, code: appCode })
  })

  it('reports unknown failures and unreachable services as unavailable', async () => {
    await start((_request, response) => {
      response.writeHead(500)
      response.end('oops')
    })
    await expect(convert()).rejects.toMatchObject({ statusCode: 502, code: 'office_converter_unavailable' })
    config.OFFICE_CONVERTER_URL = 'http://127.0.0.1:1'
    await expect(convert()).rejects.toMatchObject({ statusCode: 502, code: 'office_converter_unavailable' })
  })

  it('maps a timeout after response headers to the conversion timeout error', async () => {
    await start((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/octet-stream' })
      response.flushHeaders()
    })
    await expect(convert()).rejects.toMatchObject({ statusCode: 504, code: 'office_conversion_timeout' })
  })

  it('maps a truncated successful response to converter unavailable', async () => {
    await start((_request, response) => {
      response.writeHead(200, { 'content-length': 100 })
      response.write('partial')
      setImmediate(() => response.destroy())
    })
    await expect(convert()).rejects.toMatchObject({ statusCode: 502, code: 'office_converter_unavailable' })
  })

  it('does not follow redirects', async () => {
    await start((_request, response) => {
      response.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' })
      response.end()
    })
    await expect(convert()).rejects.toMatchObject({ statusCode: 502, code: 'office_converter_unavailable' })
  })

  it('retries only failures that may pass', () => {
    expect(isTransientConversionError(new Error('socket hang up'))).toBe(true)
    expect(isTransientConversionError(new AppError(503, 'office_converter_busy', 'busy'))).toBe(true)
    expect(isTransientConversionError(new AppError(504, 'office_conversion_timeout', 'slow'))).toBe(true)
    expect(isTransientConversionError(new AppError(502, 'office_converter_unavailable', 'down'))).toBe(true)
    expect(isTransientConversionError(new AppError(503, 'office_converter_unavailable', 'not configured'))).toBe(false)
    expect(isTransientConversionError(new AppError(422, 'office_file_encrypted', 'locked'))).toBe(false)
  })
})
