import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { startChatSchema, type ResponseSnapshot } from '@pulpo/contracts'
import { beginResponseStart, pendingResponseStart } from './responseStarts'
import { createOptimisticSendIdentity } from './optimisticAttachmentSend'

const mocks = vi.hoisted(() => ({
  snapshots: {} as Record<string, ResponseSnapshot>,
  apiRequest: vi.fn(),
  thumbnailFetch: vi.fn(),
  fileWrite: vi.fn(),
  thumbnailExists: false,
  queueOfflineMutation: vi.fn(),
  pendingOutbox: vi.fn(async () => [] as { entityKey: string }[]),
  removeSnapshot: vi.fn(),
  receiveSnapshot: vi.fn(),
  directoryCreate: vi.fn(),
  fileCopy: vi.fn(),
  fileDelete: vi.fn(),
  fileUpload: vi.fn(),
  recordCachedAttachment: vi.fn(),
  removeCachedAttachment: vi.fn(),
  platform: 'ios',
  appState: 'active',
  appStateListeners: new Set<(state: string) => void>(),
}))

vi.mock('react-native', () => ({
  Platform: { get OS() { return mocks.platform } },
  AppState: {
    get currentState() { return mocks.appState },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mocks.appStateListeners.add(listener)
      return { remove: () => { mocks.appStateListeners.delete(listener) } }
    },
  },
}))

vi.mock('expo-file-system', () => {
  const joinUri = (parts: Array<string | { uri: string }>) => parts
    .map((part, index) => {
      const value = typeof part === 'string' ? part : part.uri
      return index === 0 ? value.replace(/\/+$/, '') : value.replace(/^\/+|\/+$/g, '')
    })
    .join('/')
  return {
    Directory: class {
      uri: string
      constructor(...parts: Array<string | { uri: string }>) { this.uri = joinUri(parts) }
      create = mocks.directoryCreate
    },
    File: class {
      get exists() { return this.uri.endsWith('-thumbnail.webp') ? mocks.thumbnailExists : true }
      size = 8
      uri: string
      constructor(...parts: Array<string | { uri: string }>) { this.uri = joinUri(parts) }
      write = mocks.fileWrite
      copy = mocks.fileCopy
      delete = mocks.fileDelete
      upload = mocks.fileUpload
    },
    Paths: { cache: { uri: 'file:///cache' } },
  }
})
vi.mock('expo-crypto', () => ({ randomUUID: () => 'generated-id', CryptoDigestAlgorithm: { SHA256: 'sha256' }, digestStringAsync: async (_algorithm: string, key: string) => key }))
vi.mock('expo/fetch', () => ({ fetch: mocks.thumbnailFetch }))
vi.mock('expo-sharing', () => ({}))
vi.mock('../../api/client', () => ({
  ApiError: class ApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) { super(message) }
  },
  apiOrigin: () => 'https://example.com',
  apiRequest: mocks.apiRequest,
  apiUrl: (path: string) => path,
  isNetworkError: (error: unknown) => error instanceof TypeError,
  nativeAuthorizationHeaders: () => ({}),
}))
vi.mock('../../data/database', () => ({
  cacheNamespace: () => 'namespace',
  cachedAttachmentUri: vi.fn(),
  pendingOutbox: mocks.pendingOutbox,
  recordCachedAttachment: mocks.recordCachedAttachment,
  removeCachedAttachment: mocks.removeCachedAttachment,
}))
vi.mock('../../data/mutations', () => ({ queueOfflineMutation: mocks.queueOfflineMutation }))
const liveObservers = vi.hoisted(() => new Set<() => void>())
vi.mock('../../providers/realtimeStore', () => ({
  useRealtimeStore: {
    getState: () => ({
      snapshots: mocks.snapshots,
      receiveSnapshot: mocks.receiveSnapshot,
      removeSnapshot: mocks.removeSnapshot,
    }),
    subscribe: (notify: () => void) => {
      liveObservers.add(notify)
      return () => liveObservers.delete(notify)
    },
  },
}))
vi.mock('../../store/preferences', () => ({ usePreferencesStore: { getState: () => ({ attachmentCacheMb: 256 }) } }))
vi.mock('../../store/session', () => ({
  useSessionStore: { getState: () => ({ instanceUrl: 'https://example.com', user: { id: 'user-1' } }) },
}))

import { createOptimisticBranch } from '../../mockup5/src/production/optimisticBranches'
import { clearPendingOptimisticResponses } from '../../mockup5/src/production/optimisticResponses'
import { runAccountCleanups } from '../../store/accountCleanup'
import { ApiError } from '../../api/client'
import { useRealtimeStore } from '../../providers/realtimeStore'
import { useSessionStore } from '../../store/session'
import { UPLOAD_STALL_TIMEOUT_MS } from './nativeUpload'
import { cachedAttachmentThumbnailUri, continueResponse, downloadAttachmentThumbnail, evictCachedAttachmentThumbnail, cacheUploadedAttachment, deleteUnreferencedAttachment, editMessage, persistChat, regenerateResponse, safeAttachmentFilename, sendMessage, startChat, stopResponse, uploadAttachment } from './api'

beforeEach(() => {
  clearPendingOptimisticResponses()
  mocks.snapshots = {}
  mocks.apiRequest.mockReset().mockRejectedValue(new TypeError('offline'))
  mocks.queueOfflineMutation.mockReset()
  mocks.removeSnapshot.mockReset()
  mocks.receiveSnapshot.mockReset()
  mocks.directoryCreate.mockReset()
  mocks.fileCopy.mockReset()
  mocks.fileDelete.mockReset()
  mocks.fileUpload.mockReset()
  mocks.recordCachedAttachment.mockReset().mockResolvedValue([])
  mocks.removeCachedAttachment.mockReset().mockResolvedValue(null)
  mocks.platform = 'ios'
  mocks.appState = 'active'
})

function changeAppState(state: string) {
  mocks.appState = state
  for (const listener of [...mocks.appStateListeners]) listener(state)
}

describe('attachment cache filenames', () => {
  it('preserves user-facing names while removing unsafe path characters', () => {
    expect(safeAttachmentFilename('Quarterly Plan 你好.pdf')).toBe('Quarterly Plan 你好.pdf')
    expect(safeAttachmentFilename('../draft\\notes:final?.txt')).toBe('..-draft-notes-final-.txt')
  })

  it('promotes an uploaded local file into the server attachment cache', async () => {
    await cacheUploadedAttachment('attachment-1', 'Photo 1.jpg', 'file:///picker/Photo 1.jpg')

    expect(mocks.directoryCreate).toHaveBeenCalledWith({ idempotent: true, intermediates: true })
    expect(mocks.fileCopy).toHaveBeenCalledWith(
      expect.objectContaining({ uri: 'file:///cache/attachments/attachment-1/Photo 1.jpg' }),
      { overwrite: true },
    )
    expect(mocks.recordCachedAttachment).toHaveBeenCalledWith(
      'namespace',
      'attachment-1',
      'file:///cache/attachments/attachment-1/Photo 1.jpg',
      8,
      256 * 1024 * 1024,
    )
  })
})

describe('temporary chat offline behavior', () => {
  it('does not queue a temporary first turn in durable storage', async () => {
    await expect(startChat({
      chatId: 'chat-1', responseId: 'response-1', content: 'private', modelId: 'model-1',
      title: 'Private', temporary: true,
    })).rejects.toThrow('offline')

    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
    expect(mocks.removeSnapshot).toHaveBeenCalledWith('response-1')
  })

  it('does not queue a temporary follow-up in durable storage', async () => {
    await expect(sendMessage({
      chatId: 'chat-1', content: 'private follow-up', modelId: 'model-1', temporary: true,
    })).rejects.toThrow('offline')

    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
    expect(mocks.removeSnapshot).toHaveBeenCalledWith('generated-id')
  })
})

describe('new chat title validation', () => {
  it('sends the full message with an API-valid title when the draft includes a long URL', async () => {
    const content = `Explain this meme to me\nhttps://example.com/meme?share=${'a'.repeat(250)}`
    const identity = createOptimisticSendIdentity({ content, createId: () => crypto.randomUUID() })
    const snapshot = {
      responseId: identity.responseId, status: 'queued', sequence: 0, output: [], usage: null, error: null,
      updatedAt: '2026-10-07T13:42:00.000Z',
    }
    mocks.apiRequest.mockResolvedValueOnce({ chat: { id: identity.chatId, title: identity.title }, response: snapshot })

    await startChat({
      chatId: identity.chatId, responseId: identity.responseId, content, modelId: 'model-1', title: identity.title,
    })

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/chats/start', expect.objectContaining({ method: 'POST' }))
    const body = startChatSchema.parse(mocks.apiRequest.mock.calls[0]![1].body)
    expect(body.chat.title).toHaveLength(200)
    expect(body.response.input).toBe(content)
  })
})

describe('temporary chat promotion', () => {
  it('promotes the existing chat through the persist endpoint', async () => {
    mocks.apiRequest.mockResolvedValueOnce({ id: 'chat-1', temporary: false, expiresAt: null })

    await expect(persistChat('chat-1')).resolves.toMatchObject({ temporary: false, expiresAt: null })
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/chats/chat-1/persist', { method: 'POST' })
    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
  })
})

describe('automatic chat expiration', () => {
  it('includes the per-chat selection when starting a normal chat', async () => {
    const snapshot = {
      responseId: 'response-1', status: 'queued', sequence: 0, output: [], usage: null, error: null,
      updatedAt: '2026-08-10T00:00:00.000Z',
    }
    mocks.apiRequest.mockResolvedValueOnce({
      chat: { id: 'chat-1', temporary: false, expiresAt: '2026-08-11T00:00:00.000Z' },
      response: snapshot,
    })

    await startChat({
      chatId: 'chat-1', responseId: 'response-1', content: 'expiring', modelId: 'model-1',
      title: 'Expiring', temporary: false, autoExpire: true,
    })

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/chats/start', expect.objectContaining({
      method: 'POST',
      body: expect.objectContaining({
        chat: expect.objectContaining({ temporary: false, autoExpire: true }),
      }),
    }))
  })
})

describe('Changes to Files for a new chat', () => {
  it('starts the chat with the mode the composer showed', async () => {
    mocks.apiRequest.mockResolvedValueOnce({
      chat: { id: 'chat-1', temporary: false },
      response: { responseId: 'response-1', status: 'queued', sequence: 0, output: [], usage: null, error: null, updatedAt: '2026-11-09T00:00:00.000Z' },
    })

    await startChat({ chatId: crypto.randomUUID(), responseId: crypto.randomUUID(), content: 'hello', modelId: 'model-1', title: 'Chat', fileChangeMode: 'read' })

    const body = startChatSchema.parse(mocks.apiRequest.mock.calls[0]![1].body)
    expect(body.chat.fileChangeMode).toBe('read')
  })

  it('leaves the mode to the server when the composer did not choose one', async () => {
    mocks.apiRequest.mockResolvedValueOnce({
      chat: { id: 'chat-1', temporary: false },
      response: { responseId: 'response-1', status: 'queued', sequence: 0, output: [], usage: null, error: null, updatedAt: '2026-11-09T00:00:00.000Z' },
    })

    await startChat({ chatId: 'chat-1', responseId: 'response-1', content: 'hello', modelId: 'model-1', title: 'Chat' })

    expect(mocks.apiRequest.mock.calls[0]![1].body.chat).not.toHaveProperty('fileChangeMode')
  })
})

describe('message edits', () => {
  it('sends attachment and Agent settings for a user branch edit', async () => {
    const snapshot = {
      responseId: 'response-2', status: 'queued', sequence: 0, output: [], usage: null, error: null,
      updatedAt: '2026-08-08T00:00:00.000Z',
    }
    mocks.apiRequest.mockResolvedValueOnce({ response: snapshot })

    await editMessage({
      id: 'response-1:input', content: '', modelId: 'model-1', clientId: 'response-2',
      attachmentIds: ['attachment-2'], agentMode: true, presetSelections: {},
    })

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/messages/response-1:input', expect.objectContaining({
      method: 'PATCH',
      idempotencyKey: 'response-2',
      body: expect.objectContaining({ attachmentIds: ['attachment-2'], agentMode: true }),
    }))
  })
})

describe('attachment uploads', () => {
  const draft = {
    localId: 'local-1', name: 'notes.bin', uri: 'file:///notes.bin', mimeType: 'application/octet-stream',
    sizeBytes: 8, state: 'uploading' as const,
  }
  const reservation = {
    attachment: { id: 'reserved-1' }, uploadUrl: '/upload/reserved-1', uploadHeaders: {},
  }

  it('validates a selected file before creating a remote reservation', async () => {
    await expect(uploadAttachment({ ...draft, sizeBytes: 0 }, null)).rejects.toThrow()
    expect(mocks.apiRequest).not.toHaveBeenCalled()
    expect(mocks.fileUpload).not.toHaveBeenCalled()
  })

  it('keeps the MIME type confirmed by the server', async () => {
    mocks.apiRequest
      .mockResolvedValueOnce(reservation)
      .mockResolvedValueOnce({ id: 'reserved-1', mimeType: 'text/plain' })
    mocks.fileUpload.mockResolvedValueOnce({ status: 204 })

    await expect(uploadAttachment(draft, null)).resolves.toMatchObject({
      id: 'reserved-1', mimeType: 'text/plain',
    })
    expect(mocks.fileUpload).toHaveBeenCalledWith('/upload/reserved-1', expect.objectContaining({
      httpMethod: 'PUT', sessionType: 'foreground',
    }))
    await vi.waitFor(() => expect(mocks.recordCachedAttachment).toHaveBeenCalledWith(
      'namespace', 'reserved-1', 'file:///cache/attachments/reserved-1/notes.bin', 8, 256 * 1024 * 1024,
    ))
  })

  it('finishes an upload without waiting for its local cache copy', async () => {
    mocks.apiRequest
      .mockResolvedValueOnce(reservation)
      .mockResolvedValueOnce({ id: 'reserved-1', mimeType: 'text/plain' })
    mocks.fileUpload.mockResolvedValueOnce({ status: 204 })
    mocks.recordCachedAttachment.mockReturnValueOnce(new Promise(() => {}))

    await expect(uploadAttachment(draft, null)).resolves.toMatchObject({ id: 'reserved-1' })
  })

  it('records a just-finished cache copy before an unreferenced upload removes it', async () => {
    let finishCache: (evicted: string[]) => void = () => {}
    mocks.apiRequest
      .mockResolvedValueOnce(reservation)
      .mockResolvedValueOnce({ id: 'reserved-1', mimeType: 'text/plain' })
      .mockResolvedValueOnce(undefined)
    mocks.fileUpload.mockResolvedValueOnce({ status: 204 })
    mocks.recordCachedAttachment.mockReturnValueOnce(new Promise((resolve) => { finishCache = resolve }))
    await uploadAttachment(draft, null)

    const deletion = deleteUnreferencedAttachment('reserved-1')
    await vi.waitFor(() => expect(mocks.recordCachedAttachment).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(mocks.removeCachedAttachment).not.toHaveBeenCalled()

    finishCache([])
    await deletion
    expect(mocks.removeCachedAttachment).toHaveBeenCalledWith('namespace', 'reserved-1')
  })

  describe('when a transfer stalls', () => {
    beforeEach(() => { vi.useFakeTimers() })
    afterEach(() => { vi.useRealTimers() })

    it('fails the attachment, releases its reservation, and frees the upload slot', async () => {
      const signals: AbortSignal[] = []
      mocks.fileUpload.mockImplementation((_url: string, options: { signal: AbortSignal }) => {
        signals.push(options.signal)
        return new Promise(() => {})
      })
      mocks.apiRequest.mockImplementation(async (path: string, options?: { method?: string }) => {
        if (path === '/api/attachments' && options?.method === 'POST') return reservation
        return undefined
      })

      // Three stalled transfers fill every upload slot; a fourth waits behind them.
      const stalled = [1, 2, 3].map(() => uploadAttachment(draft, null))
      const assertions = stalled.map((upload) => expect(upload).rejects.toMatchObject({ code: 'request_timeout' }))
      const queued = uploadAttachment(draft, null)
      const queuedAssertion = expect(queued).rejects.toMatchObject({ code: 'request_timeout' })
      await vi.advanceTimersByTimeAsync(0)
      expect(mocks.fileUpload).toHaveBeenCalledTimes(3)

      await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS)
      await Promise.all(assertions)
      expect(signals.slice(0, 3).every((signal) => signal.aborted)).toBe(true)
      expect(mocks.apiRequest).toHaveBeenCalledWith('/api/attachments/reserved-1', { method: 'DELETE' })
      expect(mocks.fileUpload).toHaveBeenCalledTimes(4)

      await vi.advanceTimersByTimeAsync(UPLOAD_STALL_TIMEOUT_MS)
      await queuedAssertion
    })
  })

  it('deletes an unreferenced reservation when transfer fails', async () => {
    mocks.apiRequest.mockResolvedValueOnce(reservation).mockResolvedValueOnce(undefined)
    mocks.fileUpload.mockRejectedValueOnce(new Error('Connection lost'))

    await expect(uploadAttachment(draft, null)).rejects.toThrow('Connection lost')
    expect(mocks.apiRequest).toHaveBeenLastCalledWith('/api/attachments/reserved-1', { method: 'DELETE' })
  })

  it('sends an upload again when Android cut it off in the background', async () => {
    mocks.platform = 'android'
    let cutOff: (error: Error) => void = () => {}
    mocks.fileUpload
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { cutOff = reject }))
      .mockResolvedValueOnce({ status: 204 })
    mocks.apiRequest.mockImplementation(async (path: string, options?: { method?: string }) => {
      if (path === '/api/attachments' && options?.method === 'POST') return reservation
      if (path.endsWith('/confirm')) return { id: 'reserved-1', mimeType: 'text/plain' }
      return undefined
    })

    const upload = uploadAttachment(draft, null)
    await vi.waitFor(() => expect(mocks.fileUpload).toHaveBeenCalledOnce())
    changeAppState('background')
    cutOff(new Error('Software caused connection abort'))
    await vi.waitFor(() => expect(mocks.apiRequest).toHaveBeenCalledWith('/api/attachments/reserved-1', { method: 'DELETE' }))
    expect(mocks.fileUpload).toHaveBeenCalledOnce()

    changeAppState('active')
    await expect(upload).resolves.toMatchObject({ id: 'reserved-1' })
    expect(mocks.fileUpload).toHaveBeenCalledTimes(2)
    expect(mocks.appStateListeners.size).toBe(0)
  })

  it('removes the promoted cache file when an upload becomes unreferenced', async () => {
    mocks.apiRequest.mockResolvedValueOnce(undefined)
    mocks.removeCachedAttachment.mockResolvedValueOnce('file:///cache/attachments/reserved-1/notes.bin')

    await deleteUnreferencedAttachment('reserved-1')

    expect(mocks.removeCachedAttachment).toHaveBeenCalledWith('namespace', 'reserved-1')
    expect(mocks.fileDelete).toHaveBeenCalledOnce()
  })
})

describe('a lost message branch acknowledgement', () => {
  const clientId = 'e71c29dd-6f88-4b14-8dbb-7c31e0eb35e7'
  const snapshot = {
    responseId: clientId, status: 'queued' as const, sequence: 0,
    output: [], usage: null, error: null, updatedAt: '2026-09-08T01:15:00Z',
  }
  const edit = () => editMessage({ id: 'original:input', content: 'Changed', clientId })
  const lost = new TypeError('connection lost')

  afterEach(() => { vi.restoreAllMocks() })

  it.each(['first prompt', 'follow-up', 'regeneration', 'prompt edit'] as const)(
    'settles the %s on its first event even when the HTTP reply never arrives', async (kind) => {
      const send = { chatId: 'chat', content: 'Hike', modelId: 'model' }
      const live = { ...snapshot, sequence: 2, status: 'in_progress' as const }
      let reject!: (error: Error) => void
      mocks.apiRequest.mockReturnValueOnce(new Promise((_, fail) => { reject = fail }))
      const start = kind === 'first prompt' ? startChat({ ...send, title: 'Hike', responseId: clientId, temporary: true })
        : kind === 'follow-up' ? sendMessage({ ...send, clientId })
          : kind === 'regeneration' ? regenerateResponse('original', 'model', {}, clientId)
            : edit()
      const result = vi.fn()
      void start.then(result)
      const snapshots: ReturnType<typeof useRealtimeStore.getState>['snapshots'] = {
        [clientId]: snapshot, other: { ...live, responseId: 'other' },
      }
      vi.spyOn(useRealtimeStore, 'getState').mockReturnValue({ ...useRealtimeStore.getState(), snapshots })
      expect(liveObservers.size).toBe(1)
      liveObservers.forEach((observe) => observe())
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(result).not.toHaveBeenCalled()
      snapshots[clientId] = live
      liveObservers.forEach((observe) => observe())
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(result).toHaveBeenCalledWith(kind === 'first prompt'
        ? expect.objectContaining({ response: live, chat: expect.objectContaining({ id: 'chat', temporary: true }) })
        : live)
      expect(liveObservers.size).toBe(0)
      reject(lost)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(mocks.apiRequest).toHaveBeenCalledOnce()
      expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
      expect(mocks.removeSnapshot).not.toHaveBeenCalled()
    },
  )

  it.each(['start', 'follow-up'] as const)('never replays a timed-out %s in a new session', async (kind) => {
    const session = useSessionStore.getState()
    const send = { chatId: 'chat', content: 'Hike', modelId: 'model' }
    mocks.apiRequest.mockImplementationOnce(async () => {
      vi.spyOn(useSessionStore, 'getState').mockReturnValue({ ...session, token: 'changed' })
      throw lost
    })
    const writing = kind === 'start' ? startChat({ ...send, title: 'Hike', responseId: clientId })
      : sendMessage({ ...send, clientId })
    await expect(writing).rejects.toBe(lost)
    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
    expect(liveObservers.size).toBe(0)
  })

  it('removes the stream observer after a confirmation or an HTTP refusal', async () => {
    mocks.apiRequest.mockResolvedValueOnce({ response: snapshot }).mockRejectedValueOnce(new ApiError(422, 'invalid_input', 'Refused'))
    await edit()
    expect(liveObservers.size).toBe(0)
    await expect(edit()).rejects.toThrow('Refused')
    expect(liveObservers.size).toBe(0)
  })

  it.each(['prompt', 'answer', 'regenerate', 'continue'] as const)('checks the new ID without repeating the %s write', async (kind) => {
    const saved = kind === 'answer' ? { ...snapshot, status: 'completed' } : snapshot
    mocks.apiRequest.mockRejectedValueOnce(lost).mockResolvedValueOnce(saved)
    const result = kind === 'regenerate' ? regenerateResponse('original', 'model', {}, clientId)
      : kind === 'continue' ? continueResponse('original', clientId)
        : kind === 'answer' ? editMessage({ id: 'original', content: 'Saved text', clientId })
          : edit()
    await expect(result).resolves.toEqual(saved)
    expect(mocks.apiRequest).toHaveBeenCalledTimes(2)
    expect(mocks.apiRequest.mock.calls[0]![1]).toMatchObject({ idempotencyKey: clientId, body: { clientId } })
    expect(mocks.apiRequest.mock.calls[1]).toEqual([`/api/responses/${clientId}`, { timeoutMs: 3000 }])
    expect(mocks.receiveSnapshot).toHaveBeenCalledExactlyOnceWith(saved)
    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
  })

  it('accepts a live event for the generated ID without waiting on a second request', async () => {
    const live = { ...snapshot, sequence: 5, status: 'in_progress' as const }
    vi.spyOn(useRealtimeStore, 'getState').mockReturnValue({ ...useRealtimeStore.getState(), snapshots: { [clientId]: live } })
    mocks.apiRequest.mockRejectedValueOnce(lost)
    await expect(edit()).resolves.toEqual(live)
    expect(mocks.apiRequest).toHaveBeenCalledOnce()
  })

  it('keeps the first server event if it arrives while the confirmation read fails', async () => {
    const live = { ...snapshot, sequence: 1, status: 'in_progress' as const }
    mocks.apiRequest.mockRejectedValueOnce(lost).mockImplementationOnce(async () => {
      vi.spyOn(useRealtimeStore, 'getState').mockReturnValue({ ...useRealtimeStore.getState(), snapshots: { [clientId]: live } })
      throw new TypeError('offline')
    })
    await expect(edit()).resolves.toEqual(live)
    expect(mocks.apiRequest).toHaveBeenCalledTimes(2)
  })

  it.each(['queued', 'completed'] as const)('does not confuse a %s local preview with server confirmation', async (status) => {
    vi.spyOn(useRealtimeStore, 'getState').mockReturnValue({
      ...useRealtimeStore.getState(), snapshots: { [clientId]: { ...snapshot, status } },
    })
    mocks.apiRequest.mockRejectedValueOnce(lost).mockRejectedValueOnce(new ApiError(404, 'not_found', 'No such response'))
    await expect(edit()).rejects.toBe(lost)
    expect(mocks.apiRequest).toHaveBeenCalledTimes(2)
    expect(mocks.receiveSnapshot).not.toHaveBeenCalled()
  })

  it.each([null, { responseId: clientId }, { ...snapshot, responseId: 'a5a8626e-c9b1-451f-8741-1575d6e361d0' }])(
    'retains the original failure for an unconfirmed read (%j)', async (body) => {
      mocks.apiRequest.mockRejectedValueOnce(lost).mockResolvedValueOnce(body)
      await expect(edit()).rejects.toBe(lost)
      expect(mocks.apiRequest).toHaveBeenCalledTimes(2)
      expect(mocks.receiveSnapshot).not.toHaveBeenCalled()
    },
  )

  it('does not look up or retry a refused request', async () => {
    const refused = new ApiError(422, 'invalid_input', 'Refused')
    mocks.apiRequest.mockRejectedValueOnce(refused)
    await expect(edit()).rejects.toBe(refused)
    expect(mocks.apiRequest).toHaveBeenCalledOnce()
    expect(mocks.receiveSnapshot).not.toHaveBeenCalled()
  })

  it.each(['write', 'lookup'])('does not confirm a different session’s edit after switching during the %s', async (phase) => {
    const session = useSessionStore.getState()
    const changeSession = () => vi.spyOn(useSessionStore, 'getState').mockReturnValue({ ...session, token: 'changed' })
    mocks.apiRequest.mockImplementationOnce(async () => {
      if (phase === 'write') changeSession()
      throw lost
    }).mockImplementationOnce(async () => {
      changeSession()
      return snapshot
    })
    await expect(edit()).rejects.toBe(lost)
    expect(mocks.apiRequest).toHaveBeenCalledTimes(phase === 'write' ? 1 : 2)
    expect(mocks.receiveSnapshot).not.toHaveBeenCalled()
  })
})

describe('response regeneration', () => {
  it('sends the current Agent and preset selections', async () => {
    const snapshot = {
      responseId: 'response-2', status: 'queued', sequence: 0, output: [], usage: null, error: null,
      updatedAt: '2026-08-08T00:00:00.000Z',
    }
    mocks.apiRequest.mockResolvedValueOnce({ response: snapshot })

    await regenerateResponse('response-1', 'model-1', { reasoning: 'high' }, 'response-2', true)

    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/messages/response-1/regenerate', expect.objectContaining({
      method: 'POST',
      idempotencyKey: 'response-2',
      body: expect.objectContaining({
        modelId: 'model-1',
        presetSelections: { reasoning: 'high' },
        agentMode: true,
      }),
    }))
  })

  it('continues a failed agent response via /continue with idempotency key and timezone', async () => {
    const snapshot = {
      responseId: 'response-3', status: 'queued', sequence: 0, output: [{ id: 'tool-1', type: 'pulpo_tool', tool: 'web_search', status: 'completed', output: 'ok' }], usage: null, error: null,
      updatedAt: '2026-08-08T00:00:00.000Z',
    }
    mocks.apiRequest.mockResolvedValueOnce({ response: snapshot })

    const result = await continueResponse('response-1', 'response-3')

    expect(result).toEqual(snapshot)
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/messages/response-1/continue', expect.objectContaining({
      method: 'POST',
      idempotencyKey: 'response-3',
      body: expect.objectContaining({
        clientId: 'response-3',
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    }))
  })
})

describe('generation timezone requests', () => {
  const snapshot = { responseId: 'response-1', status: 'queued', sequence: 0, output: [], usage: null, error: null, updatedAt: '2026-09-08T01:15:00Z' }
  it.each(['start', 'send', 'edit', 'regenerate', 'continue'] as const)('includes the device timezone for %s', async (kind) => {
    mocks.apiRequest.mockResolvedValueOnce({ chat: {}, response: snapshot })
    if (kind === 'start') await startChat({ chatId: 'chat-1', responseId: 'response-1', content: 'hello', modelId: 'model-1', title: 'Chat' })
    if (kind === 'send') await sendMessage({ chatId: 'chat-1', clientId: 'response-1', content: 'hello', modelId: 'model-1' })
    if (kind === 'edit') await editMessage({ id: 'response-1:input', content: 'edited' })
    if (kind === 'regenerate') await regenerateResponse('response-1')
    if (kind === 'continue') await continueResponse('response-1')
    const body = mocks.apiRequest.mock.calls[0]![1].body
    expect(kind === 'start' ? body.response : body).toHaveProperty('timeZone', Intl.DateTimeFormat().resolvedOptions().timeZone)
  })
})

describe('dictation analytics flag', () => {
  const snapshot = { responseId: 'response-1', status: 'queued', sequence: 0, output: [], usage: null, error: null, updatedAt: '2026-09-08T01:15:00Z' }
  it.each(['start', 'send'] as const)('includes usedDictation only when dictation was used for %s', async (kind) => {
    mocks.apiRequest.mockResolvedValue({ chat: {}, response: snapshot })
    for (const usedDictation of [true, false]) {
      if (kind === 'start') await startChat({ chatId: 'chat-1', responseId: 'response-1', content: 'hello', modelId: 'model-1', title: 'Chat', usedDictation })
      else await sendMessage({ chatId: 'chat-1', clientId: 'response-1', content: 'hello', modelId: 'model-1', usedDictation })
    }
    const bodies = mocks.apiRequest.mock.calls.map(([, options]) => kind === 'start' ? options.body.response : options.body)
    expect(bodies[0]).toHaveProperty('usedDictation', true)
    expect(bodies[1]).not.toHaveProperty('usedDictation')
  })
})


describe('thumbnail downloads', () => {
  it('bounds 500 native previews to two transfers, deduplicates, and accounts for disk cache', async () => {
    let active = 0, peak = 0
    mocks.thumbnailExists = false
    mocks.thumbnailFetch.mockImplementation(async () => {
      peak = Math.max(peak, ++active)
      await Promise.resolve()
      active--
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }
    })
    const first = downloadAttachmentThumbnail('thumbnail-0')
    expect(downloadAttachmentThumbnail('thumbnail-0')).toBe(first)
    await Promise.all([first, ...Array.from({ length: 499 }, (_, index) => downloadAttachmentThumbnail(`thumbnail-${index + 1}`))])
    expect(peak).toBe(2)
    expect(mocks.thumbnailFetch).toHaveBeenCalledTimes(500)
    expect(mocks.fileWrite).toHaveBeenCalledTimes(500)
    expect(mocks.recordCachedAttachment).toHaveBeenCalledTimes(500)
    mocks.thumbnailExists = true
    await downloadAttachmentThumbnail('thumbnail-0')
    expect(mocks.thumbnailFetch).toHaveBeenCalledTimes(500)
  })

  it('remembers resolved thumbnails without synchronous File.exists, caps LRU at 200, evicts on error, and clears on logout', async () => {
    mocks.thumbnailExists = true
    expect(cachedAttachmentThumbnailUri('remembered')).toBeUndefined()
    const file = await downloadAttachmentThumbnail('remembered')
    await Promise.resolve()
    // Even if OS cache eviction happens, row mount lookup avoids synchronous File.exists; callers evict on image error.
    mocks.thumbnailExists = false
    expect(cachedAttachmentThumbnailUri('remembered')).toBe(file.uri)
    evictCachedAttachmentThumbnail('remembered')
    expect(cachedAttachmentThumbnailUri('remembered')).toBeUndefined()

    // Cap at 200 entries with LRU eviction.
    mocks.thumbnailExists = true
    await Promise.all(Array.from({ length: 205 }, (_, i) => downloadAttachmentThumbnail(`lru-${i}`)))
    await Promise.resolve()
    expect(cachedAttachmentThumbnailUri('lru-0')).toBeUndefined()
    expect(cachedAttachmentThumbnailUri('lru-4')).toBeUndefined()
    expect(cachedAttachmentThumbnailUri('lru-5')).toBeDefined()
    expect(cachedAttachmentThumbnailUri('lru-204')).toBeDefined()

    // Account cleanup clears cached entries for the signed-out namespace.
    await runAccountCleanups('namespace')
    expect(cachedAttachmentThumbnailUri('lru-204')).toBeUndefined()
  })
})

describe('stopping a response', () => {
  it('cancels a response Pulpo already has', async () => {
    const snapshot = { responseId: 'response-1', status: 'cancelled' }
    mocks.apiRequest.mockResolvedValueOnce(snapshot)
    await stopResponse('response-1')
    expect(mocks.apiRequest).toHaveBeenCalledWith('/api/responses/response-1/cancel', { method: 'POST' })
    expect(mocks.receiveSnapshot).toHaveBeenCalledWith(snapshot)
    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
  })

  it('stops immediately without dropping text when the cancel acknowledgement trails the live stream', async () => {
    const live: ResponseSnapshot = {
      responseId: 'answer', status: 'in_progress', sequence: 5, output: [{ type: 'message' }],
      usage: null, error: null, updatedAt: '2026-08-01T00:00:01.000Z',
    }
    mocks.snapshots.answer = live
    const updatedAt = '2026-08-01T00:00:02.000Z'
    mocks.apiRequest.mockResolvedValueOnce({ ...live, sequence: 0, status: 'cancelled', output: [], updatedAt })
    await stopResponse('answer')
    expect(mocks.receiveSnapshot).toHaveBeenCalledWith({ ...live, status: 'cancelled', updatedAt })
  })

  it.each(['edit', 'regenerate', 'continue'] as const)('orders Stop after a pending %s request', async (operation) => {
    const queryClient = new QueryClient()
    let finish!: (result: unknown) => void
    const accepted = new Promise((resolve) => { finish = resolve })
    mocks.apiRequest.mockReturnValueOnce(accepted).mockResolvedValueOnce({ responseId: 'second', status: 'cancelled' })
    const creating = createOptimisticBranch({
      queryClient, namespace: 'test', chatId: 'one', sourceResponseId: 'first', responseId: 'second',
      modelId: 'model', presetSelections: {}, createdAt: Date.now(),
      request: () => operation === 'regenerate' ? regenerateResponse('first', 'model', {}, 'second')
        : operation === 'continue' ? continueResponse('first', 'second')
          : editMessage({ id: 'first:input', content: 'Edited', clientId: 'second' }),
    })
    const stopping = stopResponse('second')
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.apiRequest).toHaveBeenCalledOnce()
    expect(mocks.apiRequest.mock.calls[0]![0]).toContain('/api/messages/first')
    finish({ response: { responseId: 'second', status: 'queued' } })
    await Promise.all([creating, stopping])
    expect(mocks.apiRequest).toHaveBeenCalledTimes(2)
    expect(mocks.apiRequest).toHaveBeenLastCalledWith('/api/responses/second/cancel', { method: 'POST' })
  })

  it('keeps a Stop during attachment preparation waiting through the eventual send', async () => {
    beginResponseStart('upload')
    const stopping = stopResponse('upload')
    await Promise.resolve()
    expect(mocks.apiRequest).not.toHaveBeenCalled()
    mocks.apiRequest.mockResolvedValueOnce({ response: { responseId: 'upload', status: 'queued' } })
      .mockResolvedValueOnce({ responseId: 'upload', status: 'cancelled' })
    await sendMessage({ clientId: 'upload', chatId: 'chat', modelId: 'model', content: 'Photo', attachmentIds: ['photo'] })
    await stopping
    expect(mocks.apiRequest.mock.calls.map(([path]) => path)).toEqual([
      '/api/chats/chat/responses', '/api/responses/upload/cancel',
    ])
    expect(pendingResponseStart('upload')).toBeUndefined()
  })

  it('queues the cancel behind a turn that was queued offline', async () => {
    await sendMessage({ clientId: 'response-1', chatId: 'chat-1', content: 'Hello', modelId: 'model-1' })
    await stopResponse('response-1')
    expect(mocks.queueOfflineMutation.mock.calls.map(([mutation]) => [mutation.entityKey, mutation.path])).toEqual([
      ['response:response-1', '/api/chats/chat-1/responses'],
      ['response-cancel:response-1', '/api/responses/response-1/cancel'],
    ])
  })

  it('waits for a start still on its way so the cancel is queued after it', async () => {
    let failStart: (error: Error) => void = () => undefined
    mocks.apiRequest.mockImplementationOnce(() => new Promise((_resolve, reject) => { failStart = reject }))
    const sending = startChat({ chatId: 'chat-1', responseId: 'response-1', content: 'Hello', modelId: 'model-1', title: 'Hello' })
    const stopping = stopResponse('response-1')
    await Promise.resolve()
    expect(mocks.apiRequest).toHaveBeenCalledOnce()
    failStart(new TypeError('offline'))
    await sending
    await stopping
    expect(mocks.queueOfflineMutation.mock.calls.map(([mutation]) => mutation.entityKey)).toEqual(['response:response-1', 'response-cancel:response-1'])
  })

  it('queues the cancel when Pulpo does not know a turn whose start still waits in the queue', async () => {
    mocks.apiRequest.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Response not found'))
    mocks.pendingOutbox.mockResolvedValueOnce([{ entityKey: 'response:response-1' }])
    await stopResponse('response-1')
    expect(mocks.queueOfflineMutation.mock.calls.map(([mutation]) => mutation.entityKey)).toEqual(['response-cancel:response-1'])
  })

  it('reports a cancel Pulpo refuses for a turn that is not queued', async () => {
    mocks.apiRequest.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Response not found'))
    await expect(stopResponse('response-1')).rejects.toThrow('Response not found')
    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
  })

  it('does nothing more when the start failed and was never queued', async () => {
    let failStart: (error: Error) => void = () => undefined
    mocks.apiRequest.mockImplementationOnce(() => new Promise((_resolve, reject) => { failStart = reject }))
    const sending = sendMessage({ clientId: 'response-1', chatId: 'chat-1', content: 'Hello', modelId: 'model-1', temporary: true })
    const stopping = stopResponse('response-1')
    failStart(new TypeError('offline'))
    await expect(sending).rejects.toThrow('offline')
    await stopping
    expect(mocks.apiRequest).toHaveBeenCalledOnce()
    expect(mocks.queueOfflineMutation).not.toHaveBeenCalled()
  })
})
