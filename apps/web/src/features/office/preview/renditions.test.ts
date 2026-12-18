// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileRenditionStatus } from '@pulpo/contracts'
import { RenditionError, renditionFailureMessage, renditionPollInterval, waitForRendition } from './renditions'

const network = vi.hoisted(() => ({ answers: [] as FileRenditionStatus[], paths: [] as string[] }))
vi.mock('@/stores/auth', () => ({ useAuth: () => undefined }))
vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  apiRequest: vi.fn(async (path: string) => {
    network.paths.push(path)
    return network.answers.length > 1 ? network.answers.shift() : network.answers[0]
  }),
  fetchApiBlob: vi.fn(async (path: string) => {
    network.paths.push(path)
    return new Blob(['%PDF-'])
  }),
}))

const source = { id: 'file', name: 'Report.doc', contentChecksum: 'abc', revision: 1 }

afterEach(() => {
  vi.useRealTimers()
  network.answers = []
  network.paths = []
})

describe('renditionPollInterval', () => {
  it('backs off from half a second to three', () => {
    expect([0, 1, 2, 3, 6, 20].map(renditionPollInterval)).toEqual([500, 500, 1_000, 1_500, 3_000, 3_000])
  })
})

describe('renditionFailureMessage', () => {
  it('words known failures and falls back for others', () => {
    expect(renditionFailureMessage('office_file_encrypted')).toContain('password-protected')
    expect(renditionFailureMessage('office_conversion_failed')).toBe("This file couldn't be read. It may be damaged.")
    expect(renditionFailureMessage(undefined)).toBe("Pulpo couldn't make a preview of this file.")
  })
})

describe('waitForRendition', () => {
  it('polls until the rendition is ready, then fetches it once and caches it', async () => {
    vi.useFakeTimers()
    network.answers = [{ status: 'pending' }, { status: 'pending' }, { status: 'ready', url: '/x', truncated: true }]
    const client = new QueryClient()
    const result = waitForRendition(client, 'owner', source, 'pdf')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await result).toMatchObject({ truncated: true })
    expect(network.paths).toEqual([
      '/api/files/file/rendition?format=pdf',
      '/api/files/file/rendition?format=pdf',
      '/api/files/file/rendition?format=pdf',
      '/api/files/file/rendition/pdf/content',
    ])
    await waitForRendition(client, 'owner', source, 'pdf')
    expect(network.paths.filter((path) => path.endsWith('/content'))).toHaveLength(1)
  })

  it('throws a worded error when the rendition fails or takes too long', async () => {
    network.answers = [{ status: 'failed', code: 'office_file_encrypted' }]
    const failure = await waitForRendition(new QueryClient(), 'owner', source, 'pdf').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(RenditionError)
    expect((failure as RenditionError).code).toBe('office_file_encrypted')
    // Worded for a copy being made (a download), not for a preview.
    expect((failure as RenditionError).message).toBe("This file is password-protected, so Pulpo can't convert it.")

    vi.useFakeTimers()
    network.answers = [{ status: 'pending' }]
    const slow = waitForRendition(new QueryClient(), 'owner', source, 'pdf', { limitMs: 1_000 }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(((await slow) as RenditionError).code).toBe('rendition_wait')
  })

  it('stops when aborted and detaches abort listeners after each poll timer resolves', async () => {
    vi.useFakeTimers()
    network.answers = [{ status: 'pending' }, { status: 'pending' }, { status: 'ready', url: '/x' }]
    const controller = new AbortController()
    const addSpy = vi.spyOn(controller.signal, 'addEventListener')
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener')
    const completed = waitForRendition(new QueryClient(), 'owner', source, 'pdf', { signal: controller.signal })
    await vi.advanceTimersByTimeAsync(2_000)
    await completed
    expect(removeSpy).toHaveBeenCalledTimes(addSpy.mock.calls.length)

    network.answers = [{ status: 'pending' }]
    const abortController = new AbortController()
    const waiting = waitForRendition(new QueryClient(), 'owner', source, 'pdf', { signal: abortController.signal }).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(100)
    abortController.abort(new DOMException('stop', 'AbortError'))
    expect(((await waiting) as Error).name).toBe('AbortError')
  })
})
