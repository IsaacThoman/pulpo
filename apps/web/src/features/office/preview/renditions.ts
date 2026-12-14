import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { FileNode, FileRenditionFormat, FileRenditionStatus } from '@pulpo/contracts'
import { apiRequest, ApiError, fetchApiBlob } from '@/lib/api'
import { ui } from '@/i18n/ui'
import { useAuth } from '@/stores/auth'
import { fileNodeQueryKey } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'

/** The node fields a rendition is keyed by: a new upload (another checksum) needs a new one. */
export type RenditionSource = Pick<FileNode, 'id' | 'name' | 'contentChecksum' | 'revision'>

/** Polling backs off from half a second to this; first renditions usually take under two. */
const MAX_POLL_INTERVAL_MS = 3_000
/** A rendition still pending after this long is shown as taking too long, with Retry. */
export const RENDITION_WAIT_LIMIT_MS = 3 * 60_000

/** `GET /api/files/:id/rendition?format=`: asking queues a missing rendition. */
export function fetchRenditionStatus(id: string, format: FileRenditionFormat, signal?: AbortSignal, options: { retry?: boolean } = {}): Promise<FileRenditionStatus> {
  const query = options.retry ? `format=${format}&retry=1` : `format=${format}`
  return apiRequest<FileRenditionStatus>(`/api/files/${id}/rendition?${query}`, { signal })
}

/** The content route of a node's rendition (its status's `url` points here too). */
export function renditionContentPath(id: string, format: FileRenditionFormat): string {
  return `/api/files/${id}/rendition/${format}/content`
}

const sourceKey = (source: RenditionSource) => source.contentChecksum ?? `revision-${source.revision}`

export const renditionQueryKey = (userId: string | undefined, source: RenditionSource, format: FileRenditionFormat) =>
  [...fileNodeQueryKey(userId, source.id), 'rendition', format, sourceKey(source)] as const

const renditionContentQueryKey = (userId: string | undefined, source: RenditionSource, format: FileRenditionFormat) =>
  [...renditionQueryKey(userId, source, format), 'content'] as const

/** How long to wait before asking again about a pending rendition, after `polls` answers. */
export function renditionPollInterval(polls: number): number {
  return Math.min(MAX_POLL_INTERVAL_MS, 500 * Math.max(1, polls))
}

export type RenditionState =
  | { status: 'pending'; since: number }
  | { status: 'ready'; truncated: boolean }
  | { status: 'failed'; code: string | null; message: string; retryable: boolean; retryAfterSeconds?: number }
  | { status: 'unavailable'; code: string | null; message: string }

/** Failures that may pass if the reader tries again in a while: the service was busy, slow, or down. */
const PASSING_CODES: ReadonlySet<string> = new Set(['office_converter_busy', 'office_conversion_timeout', 'office_converter_unavailable', 'rendition_wait'])

/**
 * Failures of the file itself (a password, damage): no other way of showing it, and no import,
 * will read it either.
 */
export const UNREADABLE_FILE_CODES: ReadonlySet<string> = new Set(['office_file_encrypted', 'office_file_unreadable', 'office_conversion_failed'])

/** Why a rendition could not be made, in the reader's language. Callers add what to do about it. */
export function renditionFailureMessage(code: string | null | undefined): string {
  switch (code) {
    case 'office_file_encrypted': return ui("This file is password-protected, so Pulpo can't show a preview.")
    case 'office_file_unreadable':
    case 'office_conversion_failed': return ui("This file couldn't be read. It may be damaged.")
    case 'office_file_too_large': return ui("This file is too large to preview.")
    case 'office_conversion_timeout': return ui("Making the preview took too long.")
    case 'office_converter_busy': return ui("The converter is busy right now.")
    case 'office_converter_unavailable': return ui("The converter isn't available right now.")
    case 'office_conversion_unsupported': return ui("Pulpo can't make a preview of this kind of file.")
    case 'rendition_wait': return ui("Making the preview is taking longer than usual.")
    default: return ui("Pulpo couldn't make a preview of this file.")
  }
}

/** Why a copy of the file in another format (a download as PDF, say) could not be made. */
export function conversionFailureMessage(code: string | null | undefined): string {
  switch (code) {
    case 'office_file_encrypted': return ui("This file is password-protected, so Pulpo can't convert it.")
    case 'office_file_unreadable':
    case 'office_conversion_failed': return ui("This file couldn't be converted. It may be damaged.")
    case 'office_file_too_large': return ui("This file is too large to convert.")
    case 'office_conversion_timeout': return ui("Converting this file took too long. Try again in a while.")
    case 'office_converter_busy': return ui("The converter is busy right now. Try again in a while.")
    case 'office_converter_unavailable': return ui("The converter isn't available right now. Try again in a while.")
    case 'office_conversion_unsupported': return ui("Pulpo can't convert this kind of file.")
    case 'rendition_wait': return ui("Converting this file is taking longer than usual. Try again in a while.")
    default: return ui("Pulpo couldn't convert this file.")
  }
}

function stateOf(status: FileRenditionStatus, since: number): RenditionState {
  switch (status.status) {
    case 'ready': return { status: 'ready', truncated: status.truncated === true }
    case 'pending': return { status: 'pending', since }
    case 'failed': return {
      status: 'failed',
      code: status.code ?? null,
      message: renditionFailureMessage(status.code),
      retryable: !status.code || PASSING_CODES.has(status.code),
      ...status.retryAfterSeconds ? { retryAfterSeconds: status.retryAfterSeconds } : {},
    }
    case 'unavailable': return { status: 'unavailable', code: status.code ?? null, message: renditionFailureMessage(status.code) }
  }
}

/**
 * A rendition of an upload, asked for (which queues it) and polled until it is ready, failed, or
 * unavailable. Answers are cached per content, so reopening a file shows its preview at once.
 * `retry` asks again: the server makes renditions that failed for a passing reason again.
 */
export function useRendition(source: RenditionSource, format: FileRenditionFormat, enabled = true, options: { retry?: boolean } = {}): { state: RenditionState | null; retry: () => void } {
  const userId = useAuth((state) => state.user?.id)
  const queryClient = useQueryClient()
  const key = renditionQueryKey(userId, source, format)
  const [since, setSince] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  const retryPending = useRef(options.retry === true)
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => {
      const shouldRetry = retryPending.current
      retryPending.current = false
      return fetchRenditionStatus(source.id, format, signal, { retry: shouldRetry })
    },
    enabled,
    staleTime: (current) => current.state.data?.status === 'ready' ? Infinity : 0,
    gcTime: 10 * 60_000,
    retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status < 500),
    refetchOnWindowFocus: false,
    refetchInterval: (current) => {
      if (current.state.data?.status !== 'pending') return false
      if (Date.now() - since > RENDITION_WAIT_LIMIT_MS) return false
      return renditionPollInterval(current.state.dataUpdateCount)
    },
  })
  const pending = query.data?.status === 'pending'
  // Notices when polling stops for taking too long.
  useEffect(() => {
    if (!pending) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, since + RENDITION_WAIT_LIMIT_MS - Date.now()) + 50)
    return () => window.clearTimeout(timer)
  }, [pending, since])

  const retry = () => {
    retryPending.current = true
    setSince(Date.now())
    setNow(Date.now())
    void queryClient.resetQueries({ queryKey: key, exact: true })
  }

  if (!enabled) return { state: null, retry }
  if (query.isError) {
    return { state: { status: 'failed', code: null, message: filesErrorMessage(query.error), retryable: true }, retry }
  }
  if (!query.data) return { state: { status: 'pending', since }, retry }
  if (query.data.status === 'pending' && now - since > RENDITION_WAIT_LIMIT_MS) {
    return { state: { status: 'failed', code: 'rendition_wait', message: renditionFailureMessage('rendition_wait'), retryable: true }, retry }
  }
  return { state: stateOf(query.data, since), retry }
}

/** A ready rendition's bytes, cached for a while so reopening doesn't download it again. */
export function fetchRenditionBlob(queryClient: QueryClient, userId: string | undefined, source: RenditionSource, format: FileRenditionFormat, signal?: AbortSignal): Promise<Blob> {
  // Callers share one download: a caller giving up (`signal`) stops waiting, not the download.
  const shared = queryClient.fetchQuery({
    queryKey: renditionContentQueryKey(userId, source, format),
    queryFn: ({ signal: querySignal }) => fetchApiBlob(renditionContentPath(source.id, format), { signal: querySignal }),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  })
  if (!signal) return shared
  return new Promise<Blob>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    shared.then(
      (blob) => { signal.removeEventListener('abort', onAbort); resolve(blob) },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

/**
 * Asks for a rendition and waits until it is ready (polling as `useRendition` does), then returns
 * its bytes. For downloads and loaders that need the file itself rather than its status.
 */
export async function waitForRendition(queryClient: QueryClient, userId: string | undefined, source: RenditionSource, format: FileRenditionFormat, options: { signal?: AbortSignal; limitMs?: number } = {}): Promise<{ blob: Blob; truncated: boolean }> {
  const started = Date.now()
  const limit = options.limitMs ?? RENDITION_WAIT_LIMIT_MS
  for (let polls = 0; ; polls++) {
    options.signal?.throwIfAborted()
    const status = await fetchRenditionStatus(source.id, format, options.signal)
    if (status.status === 'ready') {
      queryClient.setQueryData(renditionQueryKey(userId, source, format), status)
      return { blob: await fetchRenditionBlob(queryClient, userId, source, format, options.signal), truncated: status.truncated === true }
    }
    if (status.status !== 'pending') throw new RenditionError(status.code ?? null, status.status)
    if (Date.now() - started > limit) throw new RenditionError('rendition_wait', 'failed')
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        window.clearTimeout(timer)
        reject(options.signal!.reason)
      }
      const timer = window.setTimeout(() => {
        options.signal?.removeEventListener('abort', onAbort)
        resolve()
      }, renditionPollInterval(polls + 1))
      options.signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}

/** A copy that could not be made (`waitForRendition`); its message is in the reader's language. */
export class RenditionError extends Error {
  readonly code: string | null
  readonly status: 'failed' | 'unavailable'
  constructor(code: string | null, status: 'failed' | 'unavailable') {
    super(conversionFailureMessage(code))
    this.name = 'RenditionError'
    this.code = code
    this.status = status
  }
}
