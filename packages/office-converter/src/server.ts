import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { ConverterConfig } from './config.js'
import { DEFAULT_MAX_PIXELS, isTargetFormat, MAX_PAGE_LIMIT, MAX_PIXELS_LIMIT, supportedConversions, supportsConversion, TARGET_CONTENT_TYPES } from './formats.js'
import { BusyError, JobLimiter } from './limiter.js'
import { ConversionError, type ConversionErrorCode, type ConversionJob, type ConversionResult } from './soffice.js'

/**
 * The converter's HTTP interface. Ported from `packages/office-converter/src/server.ts` on
 * `feat-office-suite`; page limits, page counts, image sizes and the health details are new.
 */

export type Convert = (job: ConversionJob) => Promise<ConversionResult>

type ErrorCode = ConversionErrorCode | 'unauthorized' | 'not_found' | 'method_not_allowed' | 'input_too_large' | 'invalid_request' | 'busy' | 'starting' | 'internal_error'

const STATUS: Record<ErrorCode, number> = {
  unsupported_conversion: 400,
  invalid_request: 400,
  unauthorized: 401,
  not_found: 404,
  method_not_allowed: 405,
  input_too_large: 413,
  output_too_large: 413,
  unexpected_content: 415,
  encrypted: 422,
  conversion_failed: 422,
  aborted: 499,
  internal_error: 500,
  busy: 503,
  starting: 503,
  timeout: 504,
}

class RequestError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message)
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (response.headersSent || response.destroyed) return
  const payload = JSON.stringify(body)
  // The connection cannot be reused when the request body was left unread.
  const close = response.req.complete ? {} : { connection: 'close' }
  response.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store', ...close, ...headers })
  response.end(payload)
}

function sendError(response: ServerResponse, code: ErrorCode, message: string): void {
  sendJson(response, STATUS[code], { error: { code, message } }, code === 'busy' || code === 'starting' ? { 'retry-after': '5' } : {})
}

function authorized(request: IncomingMessage, token: string | null): boolean {
  if (!token) return true
  const header = request.headers.authorization ?? ''
  const expected = Buffer.from(`Bearer ${token}`)
  const actual = Buffer.from(header)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

/** Reads the body, refusing it as soon as it is longer than allowed or the client disconnects. */
function readBody(request: IncomingMessage, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) return Promise.reject(new RequestError('input_too_large', 'The file is too large to convert'))
  if (signal?.aborted || request.destroyed || request.errored) return Promise.reject(new ConversionError('aborted', 'The request was cancelled'))
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const settle = (done: () => void) => {
      if (settled) return
      settled = true
      request.off('data', onData)
      request.off('end', onEnd)
      request.off('error', onError)
      request.off('close', onClose)
      signal?.removeEventListener('abort', onAbort)
      done()
    }
    const onData = (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > maxBytes) {
        request.pause()
        settle(() => reject(new RequestError('input_too_large', 'The file is too large to convert')))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => settle(() => resolve(Buffer.concat(chunks)))
    const onError = (error: Error) => settle(() => reject(error))
    const onClose = () => {
      if (!request.complete) settle(() => reject(new ConversionError('aborted', 'The request was cancelled')))
    }
    const onAbort = () => {
      request.pause()
      settle(() => reject(new ConversionError('aborted', 'The request was cancelled')))
    }
    request.on('data', onData)
    request.once('end', onEnd)
    request.once('error', onError)
    request.once('close', onClose)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** An optional whole-number query parameter within bounds. */
function boundedInteger(url: URL, name: string, max: number): number | undefined {
  const raw = url.searchParams.get(name)
  if (raw === null) return undefined
  const value = Number(raw)
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < 1 || value > max) throw new RequestError('invalid_request', `${name} must be a whole number from 1 to ${max}`)
  return value
}

export interface ConverterHealth {
  /** LibreOffice's version, once known. */
  libreoffice?: string | null
}

export interface ConverterServer {
  server: Server
  limiter: JobLimiter
  /** Healthy once LibreOffice is known to start; until then conversions are refused. */
  setReady: (ready: boolean, health?: ConverterHealth) => void
}

/**
 * - `GET /healthz`: 200 `{ status: 'ok', running, queued, libreoffice }` once ready, else 503
 *   `{ status: 'starting' }`. Needs no token, so container health checks work.
 * - `GET /v1/formats`: the supported `{ from, to }` pairs.
 * - `POST /v1/convert?from=<ext>&to=<docx|xlsx|pptx|pdf|png>[&maxPages=N][&maxPixels=N]`: the
 *   document's bytes in, the converted bytes out. PDFs carry `x-page-count` and, when the page
 *   limit (always on for spreadsheets) may have cut them short, `x-truncated: true`. `png` is the
 *   first page of a document, or a metafile (`emf`, `wmf`) rasterized to at most `maxPixels` on
 *   its long side. Failures are JSON `{ error: { code, message } }`.
 */
export function createConverterServer(config: Pick<ConverterConfig, 'token' | 'maxInputBytes' | 'concurrency' | 'maxQueued' | 'timeoutMs'>, convert: Convert): ConverterServer {
  const limiter = new JobLimiter(config.concurrency, config.maxQueued)
  let ready = false
  let health: ConverterHealth = {}

  const handle = async (request: IncomingMessage, response: ServerResponse, controller: AbortController) => {
    const url = new URL(request.url ?? '/', 'http://converter.invalid')
    if (url.pathname === '/healthz') {
      if (request.method !== 'GET' && request.method !== 'HEAD') throw new RequestError('method_not_allowed', 'Use GET')
      return sendJson(response, ready ? 200 : 503, { status: ready ? 'ok' : 'starting', ...limiter.stats, ...ready ? health : {} })
    }
    if (!authorized(request, config.token)) throw new RequestError('unauthorized', 'Missing or wrong token')
    if (url.pathname === '/v1/formats') {
      if (request.method !== 'GET') throw new RequestError('method_not_allowed', 'Use GET')
      return sendJson(response, 200, { conversions: supportedConversions() })
    }
    if (url.pathname !== '/v1/convert') throw new RequestError('not_found', 'Not found')
    if (request.method !== 'POST') throw new RequestError('method_not_allowed', 'Use POST')
    if (!ready) throw new RequestError('starting', 'The converter is starting')
    const from = (url.searchParams.get('from') ?? '').toLowerCase().replace(/^\./, '')
    const to = (url.searchParams.get('to') ?? '').toLowerCase()
    if (!isTargetFormat(to) || !supportsConversion(from, to)) {
      throw new RequestError('unsupported_conversion', `Converting .${from.slice(0, 16)} files to .${to.slice(0, 16)} is not supported`)
    }
    const maxPages = boundedInteger(url, 'maxPages', MAX_PAGE_LIMIT)
    const maxPixels = boundedInteger(url, 'maxPixels', MAX_PIXELS_LIMIT) ?? DEFAULT_MAX_PIXELS
    const declared = Number(request.headers['content-length'])
    if (Number.isFinite(declared) && declared > config.maxInputBytes) throw new RequestError('input_too_large', 'The file is too large to convert')
    // A client that disconnects cancels its job, queued or running.
    const abort = () => { if (!response.writableFinished) controller.abort() }
    response.once('close', abort)
    request.once('close', () => { if (!request.complete) abort() })
    // The body is read only once the job has a slot, so queued uploads wait in the socket
    // instead of in memory: at most `concurrency` inputs are held at once.
    const result = await limiter.run(async () => {
      const input = await readBody(request, config.maxInputBytes, controller.signal)
      if (!input.byteLength) throw new RequestError('unexpected_content', 'The file is empty')
      return convert({ input, from, to, signal: controller.signal, ...maxPages ? { maxPages } : {}, maxPixels })
    }, controller.signal)
    if (response.destroyed) return
    response.writeHead(200, {
      'content-type': TARGET_CONTENT_TYPES[to],
      'content-length': result.bytes.byteLength,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...result.pageCount !== undefined ? { 'x-page-count': String(result.pageCount) } : {},
      ...result.truncated ? { 'x-truncated': 'true' } : {},
    })
    response.end(result.bytes)
  }

  /**
   * Reads and discards what is left of a refused request's body (at most the input limit), so
   * the client receives the answer instead of a broken pipe. An oversized body is not read.
   */
  const drain = (request: IncomingMessage, code: ErrorCode) => new Promise<void>((resolve) => {
    if (request.complete || request.destroyed || code === 'input_too_large' || code === 'aborted') return resolve()
    // Callers without the token get less: enough for an answer, not a way to make it read 100 MB.
    const limit = code === 'unauthorized' ? Math.min(config.maxInputBytes, 16 * 1024 * 1024) : config.maxInputBytes
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > limit) { request.pause(); resolve() }
    })
    request.once('end', () => resolve())
    request.once('error', () => resolve())
    request.once('close', () => resolve())
    request.resume()
  })

  const fail = async (request: IncomingMessage, response: ServerResponse, error: unknown, signal: AbortSignal) => {
    const aborted = signal.aborted || (error instanceof Error && error.name === 'AbortError')
    const known = error instanceof RequestError || error instanceof ConversionError
      ? { code: error.code, message: error.message }
      : error instanceof BusyError ? { code: 'busy' as const, message: 'The converter is busy; try again shortly' }
        : aborted ? { code: 'aborted' as const, message: 'The request was cancelled' } : null
    if (!known && !response.destroyed) console.error('office-converter: request failed', error)
    const { code, message } = known ?? { code: 'internal_error' as const, message: 'The conversion failed' }
    await drain(request, code)
    sendError(response, code, message)
  }

  const server = createServer((request, response) => {
    const controller = new AbortController()
    handle(request, response, controller).catch((error: unknown) => fail(request, response, error, controller.signal)).finally(() => {
      // An oversized upload is answered before it was read; stop reading once the answer is out.
      if (request.complete) return
      if (response.writableFinished) request.destroy()
      else response.once('finish', () => request.destroy())
    })
  })
  // Long enough for a queued job plus a running one; the job timeout ends conversions themselves.
  server.requestTimeout = config.timeoutMs * 3 + 30_000
  server.headersTimeout = 30_000
  return {
    server,
    limiter,
    setReady: (value, details) => {
      ready = value
      if (details) health = details
    },
  }
}
