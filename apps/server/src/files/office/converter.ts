import { getConfig } from '../../config.js'
import { AppError } from '../../lib/errors.js'

/** What the conversion service makes: Office files from legacy and OpenDocument ones, PDFs, and page images. */
export type OfficeConversionTarget = 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'png'

/** The service's own input limit; larger files are refused before they are sent. */
export const OFFICE_CONVERTER_MAX_INPUT_BYTES = 100 * 1024 * 1024

/** Whether this server is configured with a conversion service (it may still be down). */
export function officeConversionAvailable(): boolean {
  return Boolean(getConfig().OFFICE_CONVERTER_URL)
}

export const officeConverterUnavailable = () =>
  new AppError(503, 'office_converter_unavailable', 'Converting this kind of file needs the Office conversion service, which this server does not have', 'server_error')

const FAILURES: Record<string, { status: number; code: string; message: string }> = {
  unsupported_conversion: { status: 400, code: 'office_conversion_unsupported', message: 'This file cannot be converted to that format' },
  unexpected_content: { status: 415, code: 'office_file_unreadable', message: "This file isn't the kind of document its name says, so it can't be converted" },
  encrypted: { status: 422, code: 'office_file_encrypted', message: 'This file is password-protected. Remove the password and upload it again to convert it' },
  conversion_failed: { status: 422, code: 'office_conversion_failed', message: "This file couldn't be converted. It may be damaged" },
  input_too_large: { status: 413, code: 'office_file_too_large', message: 'This file is too large to convert' },
  output_too_large: { status: 413, code: 'office_file_too_large', message: 'The converted file would be too large' },
  timeout: { status: 504, code: 'office_conversion_timeout', message: 'Converting this file took too long' },
  busy: { status: 503, code: 'office_converter_busy', message: 'The converter is busy. Try again in a moment' },
  starting: { status: 503, code: 'office_converter_busy', message: 'The converter is starting. Try again in a moment' },
}

const UNREACHABLE_MESSAGE = "The converter isn't available right now. Try again later"

/**
 * The `office_*` code of a conversion failure from its stored English message (renditions keep
 * only the message), so clients can word it themselves; undefined for messages it doesn't know.
 */
export function conversionFailureCode(message: string): string | undefined {
  if (message === UNREACHABLE_MESSAGE || message === officeConverterUnavailable().message) return 'office_converter_unavailable'
  return Object.values(FAILURES).find((failure) => failure.message === message)?.code
}

/** Codes of failures that may pass on their own: a busy, slow, or unreachable service. */
export const TRANSIENT_CONVERSION_FAILURE_CODES: ReadonlySet<string> = new Set(['office_converter_busy', 'office_conversion_timeout', 'office_converter_unavailable'])

/** Misconfiguration (wrong URL or token) and outages look the same to users; operators need the cause. */
function unreachable(cause: unknown): AppError {
  console.error(JSON.stringify({ level: 'error', event: 'files.office_converter_unreachable', cause: cause instanceof Error ? cause.message : String(cause) }))
  return new AppError(502, 'office_converter_unavailable', UNREACHABLE_MESSAGE, 'server_error')
}

/** Failures worth retrying later: the service is busy, starting, slow, or unreachable. */
export function isTransientConversionError(error: unknown): boolean {
  if (!(error instanceof AppError)) return true
  if (error.code === 'office_converter_busy' || error.code === 'office_conversion_timeout') return true
  // 502 is an unreachable service; 503 with this code is one that is not configured at all.
  return error.code === 'office_converter_unavailable' && error.statusCode === 502
}

export interface OfficeConversionInput {
  bytes: Uint8Array
  /** The source format's extension, with or without its dot. */
  from: string
  to: OfficeConversionTarget
  /** PDF only: render at most this many pages. Spreadsheets are always bounded by the service. */
  maxPages?: number
  /** Metafile PNG only: the longest side in pixels. */
  maxPixels?: number
  signal?: AbortSignal
}

export interface OfficeConversionResult {
  bytes: Uint8Array
  /** PDFs: their page count, when the service reports it. */
  pageCount?: number
  /** PDFs cut short by their page limit. */
  truncated: boolean
}

function authorization(): Record<string, string> {
  const token = getConfig().OFFICE_CONVERTER_TOKEN
  return token ? { authorization: `Bearer ${token}` } : {}
}

/**
 * Converts one file with the Office conversion service (`POST /v1/convert?from=&to=`), with the
 * page count and truncation it reports for PDFs. Its failures become AppErrors with `office_*`
 * codes clients show as they are; anything unexpected reads as "unavailable". Ported from the
 * client of the earlier office branch (`apps/server/src/files/office/converter.ts` on `feat-office-suite`).
 */
export async function requestOfficeConversion(input: OfficeConversionInput): Promise<OfficeConversionResult> {
  const config = getConfig()
  if (!config.OFFICE_CONVERTER_URL) throw officeConverterUnavailable()
  if (input.bytes.byteLength > OFFICE_CONVERTER_MAX_INPUT_BYTES) throw new AppError(413, FAILURES.input_too_large!.code, FAILURES.input_too_large!.message)
  const url = new URL('/v1/convert', config.OFFICE_CONVERTER_URL)
  url.searchParams.set('from', input.from.replace(/^\./, '').toLowerCase())
  url.searchParams.set('to', input.to)
  if (input.maxPages) url.searchParams.set('maxPages', String(input.maxPages))
  if (input.maxPixels) url.searchParams.set('maxPixels', String(input.maxPixels))
  const timeout = AbortSignal.timeout(config.OFFICE_CONVERTER_TIMEOUT_SECONDS * 1000)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      // A copy in a plain ArrayBuffer, which is what fetch accepts as a body.
      body: new Uint8Array(input.bytes),
      headers: { 'content-type': 'application/octet-stream', ...authorization() },
      signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
      redirect: 'error',
    })
    if (response.ok) {
      const pageCount = Number(response.headers.get('x-page-count'))
      return {
        bytes: new Uint8Array(await response.arrayBuffer()),
        ...Number.isSafeInteger(pageCount) && pageCount > 0 ? { pageCount } : {},
        truncated: response.headers.get('x-truncated') === 'true',
      }
    }
    const body = await response.json().catch((cause: unknown) => {
      // Keep aborts distinct from an unreadable error body.
      if (timeout.aborted || input.signal?.aborted) throw cause
      return null
    }) as { error?: { code?: unknown } } | null
    const failure = typeof body?.error?.code === 'string' && Object.hasOwn(FAILURES, body.error.code) ? FAILURES[body.error.code]! : null
    if (!failure) throw unreachable(`HTTP ${response.status}${typeof body?.error?.code === 'string' ? ` ${body.error.code}` : ''}`)
    throw new AppError(failure.status, failure.code, failure.message, failure.status >= 500 ? 'server_error' : 'invalid_request_error')
  } catch (cause) {
    if (timeout.aborted) throw new AppError(504, FAILURES.timeout!.code, FAILURES.timeout!.message, 'server_error')
    if (input.signal?.aborted || cause instanceof AppError) throw cause
    throw unreachable(cause)
  }
}

/** Converts one file and returns only the converted bytes. */
export async function convertOfficeFile(input: OfficeConversionInput): Promise<Uint8Array> {
  return (await requestOfficeConversion(input)).bytes
}

/** The longest side of a rasterized metafile unless a caller asks for less. */
export const METAFILE_MAX_PIXELS = 2048

/**
 * A Windows metafile (EMF or WMF, common in older Word and PowerPoint files and drawn by no
 * browser) as a PNG at twice its natural size, at most `maxPixels` on its long side. For codecs
 * that import such pictures; they store the PNG as the document's asset.
 */
export async function rasterizeMetafile(bytes: Uint8Array, format: 'emf' | 'wmf', options: { maxPixels?: number; signal?: AbortSignal } = {}): Promise<Uint8Array> {
  return convertOfficeFile({ bytes, from: format, to: 'png', maxPixels: options.maxPixels ?? METAFILE_MAX_PIXELS, signal: options.signal })
}

/** How long a health answer is trusted: a healthy one longer, so an outage is noticed quickly. */
const HEALTHY_FOR_MS = 30_000
const UNHEALTHY_FOR_MS = 5_000
const HEALTH_TIMEOUT_MS = 2_000

interface ConverterHealth {
  url: string
  token: string | undefined
  healthy: boolean
  checkedAt: number
}

let lastHealth: ConverterHealth | null = null
let probe: Promise<ConverterHealth> | null = null

/** Ready (`/healthz`) and accepting this server's token (`/v1/formats`). */
async function probeConverter(url: string, token: string | undefined): Promise<ConverterHealth> {
  const check = async (path: string, headers: Record<string, string>) => {
    const response = await fetch(new URL(path, url), { headers, signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), redirect: 'error' })
    await response.body?.cancel()
    return response.ok
  }
  let healthy = false
  let cause = ''
  try {
    const [ready, accepted] = await Promise.all([check('/healthz', {}), check('/v1/formats', authorization())])
    healthy = ready && accepted
    if (!ready) cause = 'not ready'
    else if (!accepted) cause = 'token refused'
  } catch (error) {
    cause = error instanceof Error ? error.message : String(error)
  }
  // Operators see each change of state once, not every probe.
  if (lastHealth?.healthy !== healthy && (lastHealth || !healthy)) {
    console[healthy ? 'info' : 'error'](JSON.stringify({ level: healthy ? 'info' : 'error', event: healthy ? 'files.office_converter_healthy' : 'files.office_converter_unhealthy', ...cause ? { cause } : {} }))
  }
  return { url, token, healthy, checkedAt: Date.now() }
}

function refreshHealth(url: string, token: string | undefined): Promise<ConverterHealth> {
  probe ??= probeConverter(url, token).then((health) => {
    lastHealth = health
    return health
  }).finally(() => { probe = null })
  return probe
}

/**
 * Whether clients may offer conversion (`officeConversionEnabled`): a service is configured, is
 * ready, and accepts our token. Answers are cached; a stale answer is returned at once while a
 * fresh one is fetched in the background, so only the first call after start waits (at most two
 * seconds) for the service.
 */
export async function officeConversionEnabled(now = Date.now()): Promise<boolean> {
  const { OFFICE_CONVERTER_URL: url, OFFICE_CONVERTER_TOKEN: token } = getConfig()
  if (!url) return false
  const known = lastHealth && lastHealth.url === url && lastHealth.token === token ? lastHealth : null
  if (!known) return (await refreshHealth(url, token)).healthy
  if (now - known.checkedAt >= (known.healthy ? HEALTHY_FOR_MS : UNHEALTHY_FOR_MS)) void refreshHealth(url, token).catch(() => undefined)
  return known.healthy
}

/** Tests: forget the cached health. */
export function resetOfficeConverterHealth(): void {
  lastHealth = null
  probe = null
}
