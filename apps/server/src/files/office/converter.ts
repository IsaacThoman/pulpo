import { getConfig } from '../../config.js'
import { AppError } from '../../lib/errors.js'

/** What the conversion service makes: Office files from legacy and OpenDocument ones, PDFs, and page images. */
export type OfficeConversionTarget = 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'png'

/** The service's own input limit; larger files are refused before they are sent. */
export const OFFICE_CONVERTER_MAX_INPUT_BYTES = 100 * 1024 * 1024

/** Whether this server can convert Office files: it needs the conversion service. */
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

/** Misconfiguration (wrong URL or token) and outages look the same to users; operators need the cause. */
function unreachable(cause: unknown): AppError {
  console.error(JSON.stringify({ level: 'error', event: 'files.office_converter_unreachable', cause: cause instanceof Error ? cause.message : String(cause) }))
  return new AppError(502, 'office_converter_unavailable', "The converter isn't available right now. Try again later", 'server_error')
}

/** Failures worth retrying later: the service is busy, starting, slow, or unreachable. */
export function isTransientConversionError(error: unknown): boolean {
  if (!(error instanceof AppError)) return true
  if (error.code === 'office_converter_busy' || error.code === 'office_conversion_timeout') return true
  // 502 is an unreachable service; 503 with this code is one that is not configured at all.
  return error.code === 'office_converter_unavailable' && error.statusCode === 502
}

/**
 * Converts one file with the Office conversion service (`POST /v1/convert?from=&to=`). Its
 * failures become AppErrors with `office_*` codes clients show as they are; anything unexpected
 * reads as "unavailable". Ported from the client of the earlier office branch
 * (`apps/server/src/files/office/converter.ts` on `feat-office-suite`).
 */
export async function convertOfficeFile(input: { bytes: Uint8Array; from: string; to: OfficeConversionTarget; signal?: AbortSignal }): Promise<Uint8Array> {
  const config = getConfig()
  if (!config.OFFICE_CONVERTER_URL) throw officeConverterUnavailable()
  if (input.bytes.byteLength > OFFICE_CONVERTER_MAX_INPUT_BYTES) throw new AppError(413, FAILURES.input_too_large!.code, FAILURES.input_too_large!.message)
  const url = new URL('/v1/convert', config.OFFICE_CONVERTER_URL)
  url.searchParams.set('from', input.from.replace(/^\./, '').toLowerCase())
  url.searchParams.set('to', input.to)
  const timeout = AbortSignal.timeout(config.OFFICE_CONVERTER_TIMEOUT_SECONDS * 1000)
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      // A copy in a plain ArrayBuffer, which is what fetch accepts as a body.
      body: new Uint8Array(input.bytes),
      headers: {
        'content-type': 'application/octet-stream',
        ...config.OFFICE_CONVERTER_TOKEN ? { authorization: `Bearer ${config.OFFICE_CONVERTER_TOKEN}` } : {},
      },
      signal: input.signal ? AbortSignal.any([input.signal, timeout]) : timeout,
      redirect: 'error',
    })
    if (response.ok) return new Uint8Array(await response.arrayBuffer())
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
