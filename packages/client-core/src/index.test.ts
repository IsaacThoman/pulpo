import { describe, expect, it, vi } from 'vitest'
import {
  type CacheableResponseDetail,
  attachmentUploadErrorMessage,
  attachmentValidationError,
  coalesceResponseEvents,
  createChatTreeIndex,
  groupResponseEvents,
  hydrateEmbeddedResponseSnapshot,
  LatestValueQueue,
  lineageFromLeaf,
  newestDescendantId,
  mergeCachedResponseDetails,
  mergeRevisionInvalidation,
  normalizeInstanceUrl,
  ManagementApiError,
  PulpoManagementClient,
  reconcileResponseEvents,
  responseLineageDetailsAvailable,
  resolvePresetActions,
  takeContiguousResponseEvents,
} from './index.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise })
  return { promise, resolve }
}

describe('latest value queue', () => {
  it('serializes a key and drops superseded values behind the active write', async () => {
    const first = deferred<number>()
    const writes: number[] = []
    const queue = new LatestValueQueue<string, number, number>()
    const write = vi.fn(async (value: number) => {
      writes.push(value)
      if (value === 1) return first.promise
      return value
    })

    const one = queue.enqueue('theme', 1, write)
    const two = queue.enqueue('theme', 2, write)
    const three = queue.enqueue('theme', 3, write)
    expect(writes).toEqual([1])

    first.resolve(1)
    await expect(Promise.all([one, two, three])).resolves.toEqual([3, 3, 3])
    expect(writes).toEqual([1, 3])
  })

  it('does not serialize unrelated keys', async () => {
    const first = deferred<string>()
    const writes: string[] = []
    const queue = new LatestValueQueue<string, string, string>()

    const theme = queue.enqueue('theme', 'dark', async (value) => {
      writes.push(value)
      return first.promise
    })
    const language = queue.enqueue('language', 'es', async (value) => {
      writes.push(value)
      return value
    })

    await expect(language).resolves.toBe('es')
    expect(writes).toEqual(['dark', 'es'])
    first.resolve('dark')
    await expect(theme).resolves.toBe('dark')
  })
})

describe('client core', () => {
  it('hydrates compact embedded snapshots from the canonical response output', () => {
    const marker = {
      responseId: '00000000-0000-4000-8000-000000000001', status: 'completed' as const,
      sequence: 4, usage: null, error: null, updatedAt: '2026-08-01T00:00:00.000Z',
    }
    const output = [{ type: 'message', content: 'answer' }]
    expect(hydrateEmbeddedResponseSnapshot(marker, output)).toEqual({ ...marker, output })
    const full = { ...marker, output: [] }
    expect(hydrateEmbeddedResponseSnapshot(full, output)).toBe(full)
  })

  it('selects a branch lineage without looping malformed trees', () => {
    const nodes = [
      { id: 'root', parentResponseId: null },
      { id: 'left', parentResponseId: 'root' },
      { id: 'right', parentResponseId: 'root' },
      { id: 'leaf', parentResponseId: 'right' },
    ]
    expect(lineageFromLeaf(nodes, 'leaf').map((node) => node.id)).toEqual(['root', 'right', 'leaf'])
  })

  it('requires every response body in a selected lineage', () => {
    const nodes = [
      { id: 'root', parentResponseId: null, detailAvailable: true },
      { id: 'leaf', parentResponseId: 'root', detailAvailable: false },
    ]
    expect(responseLineageDetailsAvailable(nodes, 'leaf')).toBe(false)
    expect(responseLineageDetailsAvailable(nodes, 'missing')).toBe(false)
    expect(responseLineageDetailsAvailable(nodes.map((node) => ({ ...node, detailAvailable: true })), 'leaf')).toBe(true)
  })

  it('follows the last child in server order through deep branches without repeated scans', () => {
    let reads = 0
    const nodes = Array.from({ length: 20_000 }, (_, i) => ({
      id: String(i), get parentResponseId() { reads++; return i ? String(i - 1) : null },
    }))
    expect(newestDescendantId(nodes, '0')).toBe('19999')
    expect(reads).toBeLessThanOrEqual(nodes.length * 2)
    expect(newestDescendantId([...nodes, { id: 'alternate', parentResponseId: '0' }], '0')).toBe('alternate')
    expect(newestDescendantId(nodes, 'missing')).toBe('missing')
    expect(newestDescendantId([{ id: 'a', parentResponseId: 'b' }, { id: 'b', parentResponseId: 'a' }], 'a')).toBe('b')
  })

  it('preserves cached response bodies while accepting incoming branch topology', () => {
    const snapshot = {
      responseId: 'response-1', status: 'completed' as const, sequence: 2,
      usage: null, error: null, updatedAt: '2026-08-01T00:00:02.000Z',
    }
    const cached = [{
      id: 'response-1', parentResponseId: null, status: 'completed' as const,
      input: ['cached input'], output: ['cached output'], presetSelections: { style: 'cached' },
      usage: null, error: null, snapshot, detailAvailable: true, branches: { index: 0 },
    }, {
      id: 'deleted-response', parentResponseId: null, status: 'completed' as const,
      input: [], output: [], presetSelections: {}, usage: null, error: null,
      snapshot: { ...snapshot, responseId: 'deleted-response' }, detailAvailable: true, branches: { index: 0 },
    }]
    const incoming = [{
      ...cached[0]!, input: [], output: [], presetSelections: {}, detailAvailable: false,
      branches: { index: 1 }, snapshot: { ...snapshot, sequence: 3, updatedAt: '2026-08-01T00:00:03.000Z' },
    }]

    const [merged] = mergeCachedResponseDetails(cached, incoming)!
    expect(merged).toMatchObject({
      input: ['cached input'], output: ['cached output'], presetSelections: { style: 'cached' },
      detailAvailable: true, branches: { index: 1 },
    })
    expect(merged?.snapshot).toMatchObject({ sequence: 3 })
    expect(mergeCachedResponseDetails(cached, incoming)).toHaveLength(1)
  })

  it.each(['failed', 'completed', 'cancelled', 'in_progress'] as const)('requires full details when a hidden stream advances to %s', (status) => {
    const live = {
      id: 'answer', parentResponseId: null, status: 'in_progress' as const,
      input: ['prompt'], output: ['partial'], presetSelections: {}, detailAvailable: true,
      usage: null, error: null, snapshot: {
        responseId: 'answer', status: 'in_progress' as const, sequence: 1,
        updatedAt: '2026-08-01T00:00:01.000Z', usage: null, error: null,
      },
    }
    const stub = {
      ...live, input: [], output: [], status, detailAvailable: false,
      snapshot: { ...live.snapshot, status, sequence: 3, updatedAt: '2026-08-01T00:00:03.000Z' },
    }
    const error = status === 'failed' ? { message: 'The model stopped before finishing.' } : null
    const detail = {
      ...stub, input: ['prompt'], output: ['partial and more'], detailAvailable: true, error,
      snapshot: { ...stub.snapshot, error },
    }
    const hidden = mergeCachedResponseDetails<CacheableResponseDetail>([live], [stub])!
    expect(hidden[0]?.output).toEqual(['partial'])
    expect(responseLineageDetailsAvailable(hidden, 'answer')).toBe(false)
    const refreshed = mergeCachedResponseDetails(hidden, [stub])!
    expect(refreshed[0]).toMatchObject({ input: live.input, output: live.output, detailAvailable: false })
    const [restored] = mergeCachedResponseDetails(refreshed, [detail])!
    expect(restored).toMatchObject({ status, error, output: detail.output, detailAvailable: true })
    expect(restored!.snapshot.error).toEqual(error)
  })

  it('retains the local prompt and settings across successive hidden updates without certifying the cached text', () => {
    const response: CacheableResponseDetail = {
      id: 'answer', parentResponseId: null, input: ['prompt'], output: ['partial'], status: 'in_progress',
      presetSelections: { reasoning: 'high' }, usage: null, error: null, detailAvailable: true,
      snapshot: {
        responseId: 'answer', status: 'in_progress', sequence: 1, updatedAt: '2026-08-01T00:00:01.000Z',
        usage: null, error: null,
      },
    }
    const stub = (sequence: number) => ({
      ...response, input: [], output: [], presetSelections: {}, detailAvailable: false,
      snapshot: { ...response.snapshot, sequence },
    })
    const hidden = mergeCachedResponseDetails([response], [stub(2)])
    const refreshed = mergeCachedResponseDetails(hidden, [stub(3)])!
    expect(refreshed[0]).toMatchObject({
      input: response.input, output: response.output, presetSelections: response.presetSelections,
      snapshot: { sequence: 3 }, detailAvailable: false,
    })
    expect(responseLineageDetailsAvailable(refreshed, 'answer')).toBe(false)
  })

  it('preserves a fetched failure when a later stub has no error or usage fields', () => {
    const error = { message: 'Provider rejected the request' }
    const usage = { inputTokens: 10, outputTokens: 1, totalTokens: 11, cachedInputTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }
    const detailed = {
      id: 'answer', parentResponseId: null, status: 'failed' as const, input: ['prompt'], output: [],
      error, usage, presetSelections: {}, detailAvailable: true, snapshot: {
        responseId: 'answer', status: 'failed' as const, sequence: 3, error, usage, updatedAt: '2026-08-01T00:00:01.000Z',
      },
    }
    const stub = {
      ...detailed, input: [], error: null, usage: null, detailAvailable: false,
      snapshot: { ...detailed.snapshot, error: null, usage: null, updatedAt: '2026-08-01T00:00:02.000Z' },
    }
    expect(mergeCachedResponseDetails<CacheableResponseDetail>([detailed], [stub])![0]).toMatchObject({
      detailAvailable: true, error, usage, snapshot: { error, usage },
    })
  })

  it('does not let an older full response replace a newer cached snapshot', () => {
    const base = {
      id: 'response-1', parentResponseId: null, status: 'completed' as const,
      input: [], presetSelections: {}, usage: null, error: null, detailAvailable: true,
    }
    const cached = [{
      ...base, output: ['new'], snapshot: {
        responseId: 'response-1', status: 'completed' as const, sequence: 4, output: ['new'],
        usage: null, error: null, updatedAt: '2026-08-01T00:00:04.000Z',
      },
    }]
    const incoming = [{
      ...base, output: ['old'], snapshot: {
        responseId: 'response-1', status: 'completed' as const, sequence: 3,
        usage: null, error: null, updatedAt: '2026-08-01T00:00:03.000Z',
      },
    }]

    expect(mergeCachedResponseDetails(cached, incoming)?.[0]?.output).toEqual(['new'])
  })

  it('normalizes HTTPS instances and only permits local development HTTP', () => {
    expect(normalizeInstanceUrl('pulpo.baby/')).toBe('https://pulpo.baby')
    expect(normalizeInstanceUrl('http://localhost:3000/', true)).toBe('http://localhost:3000')
    expect(() => normalizeInstanceUrl('http://example.com')).toThrow('HTTPS')
    expect(() => normalizeInstanceUrl('https://pulpo.baby/?token=nope')).toThrow('origin')
  })

  it('reconciles unordered streaming events monotonically', () => {
    const responseId = '00000000-0000-4000-8000-000000000001'
    const snapshot = { responseId, status: 'in_progress' as const, sequence: 0, output: [], usage: null, error: null, updatedAt: '2026-08-01T00:00:00.000Z' }
    const result = reconcileResponseEvents(snapshot, [
      { responseId, sequence: 2, type: 'response.output_text.delta', payload: { delta: 'two' }, emittedAt: '2026-08-01T00:00:02.000Z' },
      { responseId, sequence: 1, type: 'response.output_text.delta', payload: { delta: 'one ' }, emittedAt: '2026-08-01T00:00:01.000Z' },
    ])
    expect(result.output).toMatchObject([{ content: [{ text: 'one two' }] }])
  })

  it('coalesces paired account and chat revisions without hiding account-only changes', () => {
    const account = mergeRevisionInvalidation(undefined, { revision: 10 })
    const paired = mergeRevisionInvalidation(account, { revision: 10, chatId: 'chat-1' })
    const combined = mergeRevisionInvalidation(paired, { revision: 11 })
    expect(combined).toEqual({
      revision: 11,
      chatIds: ['chat-1'],
      scopes: [],
      accountOnlyRevisions: [11],
    })
  })

  it('coalesces scoped revisions without treating them as generic account changes', () => {
    const folders = mergeRevisionInvalidation(undefined, { revision: 12, scopes: ['folders'] })
    const combined = mergeRevisionInvalidation(folders, { revision: 13, scopes: ['usage', 'folders'] })
    expect(combined).toEqual({
      revision: 13,
      chatIds: [],
      scopes: ['folders', 'usage'],
      accountOnlyRevisions: [],
    })
  })

  it('resolves preset defaults and filters parameters', async () => {
    const result = await resolvePresetActions('model', {}, async () => ({
      id: 'model', enabled: true, allowedParameters: ['reasoning_effort'],
      presets: [{ id: 'reasoning', name: 'Reasoning', icon: 'brain', defaultChoiceId: 'high', choices: [
        { id: 'high', displayName: 'High', action: { type: 'params', params: { reasoning_effort: 'high', model: 'forbidden' } } },
      ] }],
    }))
    expect(result).toMatchObject({ effectiveModelId: 'model', parameters: { reasoning_effort: 'high' } })
  })

  it('validates native attachments', () => {
    expect(attachmentValidationError({ name: 'notes.md', mimeType: 'text/markdown', sizeBytes: 10 })).toBeNull()
    expect(attachmentValidationError({ name: 'page.html', mimeType: 'text/html', sizeBytes: 10 })).toBeNull()
    expect(attachmentValidationError({ name: 'drawing.svg', mimeType: 'image/svg+xml', sizeBytes: 10 })).toBeNull()
    expect(attachmentValidationError({ name: 'archive.custom', mimeType: 'application/octet-stream', sizeBytes: 10 })).toBeNull()
    expect(attachmentValidationError({ name: 'LICENSE', mimeType: 'application/octet-stream', sizeBytes: 10 })).toBeNull()
    expect(attachmentValidationError({ name: ' ', mimeType: 'text/plain', sizeBytes: 10 })).toBe('Attachment name is required')
    expect(attachmentValidationError({ name: 'empty.txt', mimeType: 'text/plain', sizeBytes: 0 })).toBe('Attachment is empty')
    expect(attachmentValidationError({ name: 'large.bin', mimeType: 'application/octet-stream', sizeBytes: 25 * 1024 * 1024 + 1 })).toBe('Attachment exceeds the 25 MB limit')
    expect(attachmentValidationError(
      { name: 'larger.bin', mimeType: 'application/octet-stream', sizeBytes: 40 * 1024 * 1024 },
      50 * 1024 * 1024,
    )).toBeNull()
    expect(attachmentValidationError(
      { name: 'disabled.bin', mimeType: 'application/octet-stream', sizeBytes: 1 },
      0,
    )).toBe('Attachment exceeds the 0 MB limit')
  })

  it('turns attachment upload failures into actionable messages', () => {
    expect(attachmentUploadErrorMessage({ message: 'Attachment is empty' }))
      .toBe('Pulpo couldn’t read this file. Save a copy to Files, then select the copy and try again.')
    expect(attachmentUploadErrorMessage({ message: 'Upload failed (400)' }))
      .toBe('Pulpo couldn’t verify this file. Save a fresh copy to Files, then try again.')
    expect(attachmentUploadErrorMessage({ status: 413, code: 'storage_quota_exceeded' }))
      .toBe('Not enough storage remains for this file. Free some storage and try again.')
    expect(attachmentUploadErrorMessage({ network: true }))
      .toBe('Connection lost during upload. Check your connection and try again.')
    expect(attachmentUploadErrorMessage({ message: 'Attachment exceeds the 25 MB limit' }))
      .toBe('Attachment exceeds the 25 MB limit')
  })

  it('reads native transfer failures as network problems, not unreadable files', () => {
    expect(attachmentUploadErrorMessage({ message: 'Unable to upload a file: The request timed out.' }))
      .toBe('The upload timed out. Check your connection and try again.')
    expect(attachmentUploadErrorMessage({ message: 'Unable to upload a file: The network connection was lost.' }))
      .toBe('Connection lost during upload. Check your connection and try again.')
    expect(attachmentUploadErrorMessage({ message: 'Unable to upload a file: The Internet connection appears to be offline.' }))
      .toBe('Connection lost during upload. Check your connection and try again.')
    expect(attachmentUploadErrorMessage({ message: 'Unable to upload a file: Could not connect to the server.' }))
      .toBe('Connection lost during upload. Check your connection and try again.')
    expect(attachmentUploadErrorMessage({ message: 'Unable to upload a file: The file couldn’t be opened.' }))
      .toBe('Pulpo couldn’t read this file. Save a copy to Files, then select the copy and try again.')
  })

  it('sends management bearer tokens and parses API errors', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        managementApiVersion: 1,
        instance: { name: 'Pulpo', version: '1.0.0', publicUrl: 'https://pulpo.example.com' },
        deployment: {
          storageDriver: 's3', databaseConfigured: true, redisConfigured: true, s3Configured: true,
          encryptionConfigured: true, cookieSecure: true, smtpConfigured: false, workspaceControllerConfigured: false,
        },
        capabilities: ['settings'],
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'forbidden', message: 'No access' } }), {
        status: 403, headers: { 'content-type': 'application/json' },
      }))
    const client = new PulpoManagementClient('https://pulpo.example.com', 'mt-pulpo-prefix.secret', fetcher)
    expect((await client.info()).managementApiVersion).toBe(1)
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('authorization')).toBe('Bearer mt-pulpo-prefix.secret')
    await expect(client.me()).rejects.toEqual(expect.objectContaining<Partial<ManagementApiError>>({ status: 403, code: 'forbidden' }))
  })

  it('uploads catalog icon files as authenticated multipart data', async () => {
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const form = init?.body as FormData
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token')
      expect(form.get('name')).toBe('Acme')
      expect(form.get('mode')).toBe('monochrome')
      expect((form.get('file') as File).type).toBe('image/png')
      return new Response(JSON.stringify({ id: 'icon-id' }), { status: 201 })
    })
    const client = new PulpoManagementClient('https://pulpo.example.com', 'token', fetcher as typeof fetch)

    await expect(client.upload('/api/management/v1/catalog-icons', {
      bytes: new Uint8Array([1, 2, 3]), filename: 'acme.png', contentType: 'image/png',
      fields: { name: 'Acme', mode: 'monochrome' },
    })).resolves.toEqual({ id: 'icon-id' })
  })

  it('uses the shared account endpoints for full two-factor management', async () => {
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      if (path.endsWith('/two-factor/enrollment/confirm') || path.endsWith('/two-factor/recovery-codes')) {
        return new Response(JSON.stringify({ recoveryCodes: Array.from({ length: 10 }, (_, index) => `CODE-${index}`) }), { status: 200 })
      }
      if (path.endsWith('/two-factor/enrollment')) {
        return new Response(JSON.stringify({
          manualKey: 'ABCDEFGHIJKLMNOP', otpauthUri: 'otpauth://totp/Pulpo:test',
          qrCodeDataUrl: 'data:image/png;base64,abc', expiresAt: '2026-08-09T12:00:00.000Z',
        }), { status: 201 })
      }
      if (init?.method === 'DELETE') return new Response(null, { status: 204 })
      return new Response(JSON.stringify({ enabled: true, recoveryCodesRemaining: 10 }), { status: 200 })
    })
    const client = new PulpoManagementClient('https://pulpo.example.com', 'session-token', fetcher as typeof fetch)

    expect(await client.twoFactorStatus()).toEqual({ enabled: true, recoveryCodesRemaining: 10 })
    await client.beginTwoFactorEnrollment({ currentPassword: 'password', verificationCode: '123456' })
    await client.confirmTwoFactorEnrollment('654321')
    await client.regenerateTwoFactorRecoveryCodes({ currentPassword: 'password', verificationCode: '123456' })
    await client.disableTwoFactor({ currentPassword: 'password', verificationCode: '123456' })

    expect(fetcher.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual([
      '/api/me/two-factor', '/api/me/two-factor/enrollment', '/api/me/two-factor/enrollment/confirm',
      '/api/me/two-factor/recovery-codes', '/api/me/two-factor',
    ])
    expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe('DELETE')
  })

  it('coalesces adjacent text, reasoning, and tool deltas without JSON.stringify', () => {
    const mk = (responseId: string, sequence: number, type: string, payload: Record<string, unknown>) => ({
      responseId,
      sequence,
      type,
      payload,
      emittedAt: `2026-08-01T00:00:${String(sequence).padStart(2, '0')}.000Z`,
    })
    const events = [
      mk('a', 1, 'response.output_text.delta', { delta: 'Hel', item_id: 'm1' }),
      mk('a', 2, 'response.output_text.delta', { delta: 'lo', item_id: 'm1' }),
      mk('a', 3, 'response.output_text.delta', { delta: 'next', item_id: 'm2' }),
      mk('a', 4, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'part 1' }),
      mk('a', 5, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'part 1\npart 2' }),
      mk('a', 6, 'pulpo.agent.tool.delta', { id: 'tool-2', delta: 'other' }),
    ]
    expect(coalesceResponseEvents(events)).toEqual([
      mk('a', 2, 'response.output_text.delta', { delta: 'Hello', item_id: 'm1' }),
      mk('a', 3, 'response.output_text.delta', { delta: 'next', item_id: 'm2' }),
      mk('a', 5, 'pulpo.agent.tool.delta', { id: 'tool-1', delta: 'part 1\npart 2' }),
      mk('a', 6, 'pulpo.agent.tool.delta', { id: 'tool-2', delta: 'other' }),
    ])
    expect(groupResponseEvents([events[0]!, mk('b', 1, 'response.output_text.delta', { delta: 'B' }), events[1]!])
      .map((batch) => batch.map((e) => `${e.responseId}:${e.sequence}`)))
      .toEqual([['a:1', 'a:2'], ['b:1']])
    expect(takeContiguousResponseEvents([events[3]!, events[1]!, events[2]!, events[1]!], 1)).toEqual({
      ready: [events[1]!, events[2]!, events[3]!],
      pending: [],
    })
    expect(takeContiguousResponseEvents([events[3]!], 1)).toEqual({
      ready: [],
      pending: [events[3]!],
    })
  })

  it('preserves referential identity in mergeCachedResponseDetails and mergeRevisionInvalidation when unchanged', () => {
    const snap = {
      responseId: 'r-1',
      status: 'completed' as const,
      sequence: 5,
      usage: null,
      error: null,
      updatedAt: '2026-08-01T00:00:05.000Z',
    }
    const cached = [{
      id: 'r-1',
      parentResponseId: null,
      status: 'completed' as const,
      input: ['q'],
      output: ['a'],
      presetSelections: {},
      usage: null,
      error: null,
      snapshot: snap,
      detailAvailable: true,
    }]
    expect(mergeCachedResponseDetails(cached, [cached[0]!])).toBe(cached)

    const newerFull = [{
      ...cached[0]!,
      output: ['a2'],
      snapshot: { ...snap, sequence: 6, updatedAt: '2026-08-01T00:00:06.000Z' },
    }]
    const mergedNewer = mergeCachedResponseDetails(cached, newerFull)!
    expect(mergedNewer[0]).toBe(newerFull[0])

    const batch = mergeRevisionInvalidation(undefined, { revision: 10, chatId: 'c1', scopes: ['chats'] })
    expect(mergeRevisionInvalidation(batch, { revision: 10, chatId: 'c1', scopes: ['chats'] })).toBe(batch)
  })

  it('builds reusable ChatTreeIndex with ISO timestamp ordering and fast O(1) stub exit', () => {
    const nodes = [
      { id: 'root', parentResponseId: null, createdAt: '2026-08-01T00:00:01.000Z', detailAvailable: true },
      { id: 'b-later', parentResponseId: 'root', createdAt: '2026-08-01T00:00:03.000Z', detailAvailable: true },
      { id: 'b-earlier', parentResponseId: 'root', createdAt: '2026-08-01T00:00:02.000Z', detailAvailable: true },
      { id: 'leaf-stub', parentResponseId: 'b-later', createdAt: '2026-08-01T00:00:04.000Z', detailAvailable: false },
    ]
    const index = createChatTreeIndex(nodes)
    expect(index.siblingsOf('b-earlier').map((n) => n.id)).toEqual(['b-earlier', 'b-later'])
    expect(newestDescendantId(nodes, 'root', index)).toBe('leaf-stub')
    expect(lineageFromLeaf(nodes, 'leaf-stub', index).map((n) => n.id)).toEqual(['root', 'b-later', 'leaf-stub'])
    expect(responseLineageDetailsAvailable(nodes, 'leaf-stub', index)).toBe(false)
    expect(responseLineageDetailsAvailable(nodes, 'b-later', index)).toBe(true)
    expect(responseLineageDetailsAvailable(nodes, 'leaf-stub')).toBe(false)
    expect(responseLineageDetailsAvailable(nodes, 'b-later')).toBe(true)
  })

  it('streams downloads via downloadStream without buffering through arrayBuffer()', async () => {
    const payload = new TextEncoder().encode('streamed-bytes')
    const arrayBufferSpy = vi.fn()
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret-token')
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(payload)
          controller.close()
        },
      })
      const response = new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="backup.tar.gz"',
        },
      })
      response.arrayBuffer = arrayBufferSpy
      return response
    })
    const client = new PulpoManagementClient('https://pulpo.example.com', 'secret-token', fetcher as typeof fetch)
    const result = await client.downloadStream('/api/management/v1/backups/1/download')
    expect(result.contentType).toBe('application/octet-stream')
    expect(result.filename).toBe('backup.tar.gz')
    expect(result.body).not.toBeNull()
    expect(arrayBufferSpy).not.toHaveBeenCalled()

    const reader = result.body!.getReader()
    const chunks: Uint8Array[] = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    expect(Buffer.concat(chunks).toString('utf8')).toBe('streamed-bytes')
  })
})
