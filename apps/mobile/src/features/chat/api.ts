import { fetch as expoFetch } from 'expo/fetch'
import { deviceTimeZone } from '@pulpo/client-core'
import { mobileChatStarted } from './chatStarted'
import { retryUploadInterruptedInBackground } from './backgroundUploadRetry'
import { isInterruptedTransfer, uploadFileWithStallTimeout } from './nativeUpload'
import { Directory, File, Paths } from 'expo-file-system'
import * as Crypto from 'expo-crypto'
import { attachmentValidationError, createUploadQueue, retryBusyUpload } from '@pulpo/client-core'
import { MESSAGE_REPORT_CONTEXT_MAX_LENGTH, responseSnapshotSchema, type FileAccessMode, type FilesPermissionDecision, type PhoneSelection, type ResponseSnapshot, type ShareSelection } from '@pulpo/contracts'
import { ApiError, apiOrigin, apiRequest, apiUrl, isNetworkError, nativeAuthorizationHeaders } from '../../api/client'
import { cacheNamespace, cachedAttachmentUri, pendingOutbox, recordCachedAttachment, removeCachedAttachment } from '../../data/database'
import { queueOfflineMutation } from '../../data/mutations'
import { shareLocalFile } from '../../native/shareFile'
import type { AttachmentDraft, BranchActivationResult, ServerAttachment, ServerChat, ServerFolder } from '../../types'
import { beginResponseStart, pendingResponseStart } from './responseStarts'
import { useRealtimeStore } from '../../providers/realtimeStore'
import { registerAccountCleanup } from '../../store/accountCleanup'
import { usePreferencesStore } from '../../store/preferences'
import { useSessionStore } from '../../store/session'

function optimisticAutomaticExpiration(enabled: boolean, now = Date.now()): string | null {
  if (!enabled) return null
  const preference = usePreferencesStore.getState().automaticChatExpiration
  const duration = preference === '24h' ? 86_400_000 : preference === '7d' ? 604_800_000 : null
  return duration === null ? null : new Date(now + duration).toISOString()
}

export async function createChat(input: { clientId?: string; modelId: string; temporary?: boolean; autoExpire?: boolean; title?: string }): Promise<ServerChat> {
  const clientId = input.clientId ?? Crypto.randomUUID()
  const body = { clientId, modelId: input.modelId, temporary: input.temporary ?? false, autoExpire: input.autoExpire ?? false, title: input.title }
  try {
    return await apiRequest('/api/chats', { method: 'POST', idempotencyKey: clientId, body })
  } catch (error) {
    const { instanceUrl, user } = useSessionStore.getState()
    if (input.temporary && isNetworkError(error)) throw error
    if (!user || !isNetworkError(error)) throw error
    await queueOfflineMutation({
      namespace: cacheNamespace(instanceUrl, user.id), entityKey: `chat:${clientId}`,
      method: 'POST', path: '/api/chats', body, idempotencyKey: clientId,
    })
    const now = new Date().toISOString()
    return {
      id: clientId, title: input.title ?? 'New chat', modelId: input.modelId, pinned: false,
      folderId: null, sortOrder: 0, temporary: input.temporary ?? false, activeResponseId: null,
      activeBranchLeafId: null,
      expiresAt: optimisticAutomaticExpiration(Boolean(input.autoExpire), Date.parse(now)),
      createdAt: now, updatedAt: now, responses: [], attachments: [],
    }
  }
}

export async function updateChat(id: string, patch: Partial<Pick<ServerChat, 'title' | 'pinned' | 'folderId' | 'modelId' | 'sortOrder' | 'fileScopeIds' | 'fileScopeAccess' | 'fileChangeMode'>> & { autoExpire?: boolean; filesBrowseAllowed?: false }): Promise<ServerChat> {
  return apiRequest(`/api/chats/${id}`, { method: 'PATCH', body: patch })
}

export async function persistChat(id: string): Promise<ServerChat> {
  return apiRequest(`/api/chats/${id}/persist`, { method: 'POST' })
}

export async function trashChat(id: string): Promise<void> {
  await apiRequest(`/api/chats/${id}`, { method: 'DELETE' })
}

export async function restoreChat(id: string): Promise<ServerChat> {
  return apiRequest(`/api/chats/${id}/recover`, { method: 'POST' })
}

export async function permanentlyDeleteChat(id: string): Promise<void> {
  await apiRequest(`/api/chats/${id}/permanent`, { method: 'DELETE' })
}

export async function duplicateChat(id: string): Promise<ServerChat> {
  return apiRequest(`/api/chats/${id}/duplicate`, { method: 'POST', idempotencyKey: Crypto.randomUUID() })
}

export async function createFolder(name: string, clientId = Crypto.randomUUID()): Promise<ServerFolder> {
  return apiRequest('/api/folders', { method: 'POST', body: { clientId, name } })
}

export async function updateFolder(id: string, patch: Partial<Pick<ServerFolder, 'name' | 'pinned' | 'sortOrder'>>): Promise<ServerFolder> {
  return apiRequest(`/api/folders/${id}`, { method: 'PATCH', body: patch })
}

export async function deleteFolder(id: string): Promise<void> {
  await apiRequest(`/api/folders/${id}`, { method: 'DELETE' })
}

function sameResponseSession(session: ReturnType<typeof useSessionStore.getState>): boolean {
  const current = useSessionStore.getState()
  return Boolean(session.user) && current.instanceUrl === session.instanceUrl
    && current.user?.id === session.user?.id && current.token === session.token
}

function confirmedResponseEvent(clientId: string): ResponseSnapshot | undefined {
  // Local previews, including completed manual edits, always start at sequence zero.
  const live = useRealtimeStore.getState().snapshots[clientId]
  return live && live.responseId === clientId && live.sequence > 0 ? live : undefined
}

interface ResponseStartResult {
  response: ResponseSnapshot
  chat?: ServerChat
}

/**
 * A server event can beat the HTTP reply by seconds. As soon as either confirms
 * this ID, allow Stop and later edits to proceed. A late timeout must not replay
 * an accepted send through the outbox or roll back a streaming version.
 */
async function requestResponseStart(
  path: string, method: 'POST' | 'PATCH', clientId: string, body: Record<string, unknown>,
): Promise<ResponseStartResult> {
  const session = useSessionStore.getState()
  let unsubscribe: (() => void) | undefined
  const firstEvent = new Promise<ResponseStartResult>((resolve) => {
    unsubscribe = useRealtimeStore.subscribe(() => {
      const live = confirmedResponseEvent(clientId)
      if (live && sameResponseSession(session)) resolve({ response: live })
    })
  })
  try {
    return await Promise.race([
      apiRequest<ResponseStartResult>(path, { method, idempotencyKey: clientId, body }),
      firstEvent,
    ])
  } finally {
    unsubscribe?.()
  }
}

export async function sendMessage(input: {
  clientId?: string
  chatId: string
  content: string
  modelId: string
  parentResponseId?: string | null
  presetSelections?: Record<string, string>
  attachmentIds?: string[]
  agentMode?: boolean
  phone?: PhoneSelection | null
  temporary?: boolean
  /** Dictation produced some of the message text (analytics only). */
  usedDictation?: boolean
}): Promise<ResponseSnapshot> {
  const session = useSessionStore.getState()
  const responseId = input.clientId ?? Crypto.randomUUID()
  const path = `/api/chats/${input.chatId}/responses`
  const queued: ResponseSnapshot = {
    responseId, status: 'queued', sequence: 0, output: [], usage: null, error: null,
    updatedAt: new Date().toISOString(),
  }
  // Establish the replay base before the request. Response events are also
  // delivered through the account room and can otherwise arrive before the
  // 202 acknowledgement, leaving mobile unable to apply the first deltas.
  useRealtimeStore.getState().receiveSnapshot(queued)
  const started = beginResponseStart(responseId)
  const body = {
    timeZone: deviceTimeZone(),
    clientId: responseId,
    parentResponseId: input.parentResponseId,
    input: input.content,
    modelId: input.modelId,
    presetSelections: input.presetSelections ?? {},
    attachmentIds: input.attachmentIds ?? [],
    agentMode: input.agentMode ?? false,
    ...(input.phone ? { phone: input.phone } : {}),
    ...(input.usedDictation ? { usedDictation: true } : {}),
  }
  try {
    const result = await requestResponseStart(path, 'POST', responseId, body)
    started(true)
    if (sameResponseSession(session)) useRealtimeStore.getState().receiveSnapshot(result.response)
    return useRealtimeStore.getState().snapshots[responseId] ?? result.response
  } catch (error) {
    const { instanceUrl, user } = session
    if (!user || input.temporary || !isNetworkError(error) || !sameResponseSession(session)) {
      started(false)
      if (sameResponseSession(session)) useRealtimeStore.getState().removeSnapshot(responseId)
      throw error
    }
    try {
      await queueOfflineMutation({
        namespace: cacheNamespace(instanceUrl, user.id), entityKey: `response:${responseId}`,
        method: 'POST', path, body, idempotencyKey: responseId,
      })
      started(true)
    } catch (queueError) {
      started(false)
      throw queueError
    }
    return useRealtimeStore.getState().snapshots[responseId] ?? queued
  }
}

export async function startChat(input: {
  chatId: string
  responseId: string
  content: string
  modelId: string
  title: string
  temporary?: boolean
  autoExpire?: boolean
  presetSelections?: Record<string, string>
  attachmentIds?: string[]
  agentMode?: boolean
  phone?: PhoneSelection | null
  usedDictation?: boolean
  /** "Changes to Files" as the composer showed it; the account preference it may have just changed syncs later. */
  fileChangeMode?: FileAccessMode
}): Promise<{ chat: ServerChat; response: ResponseSnapshot }> {
  const session = useSessionStore.getState()
  if (session.user) mobileChatStarted.ignoreLocal(cacheNamespace(session.instanceUrl, session.user.id), input.chatId)
  const now = new Date().toISOString()
  const queued: ResponseSnapshot = {
    responseId: input.responseId,
    status: 'queued',
    sequence: 0,
    output: [],
    usage: null,
    error: null,
    updatedAt: now,
  }
  useRealtimeStore.getState().receiveSnapshot(queued)
  const started = beginResponseStart(input.responseId)
  const body = {
    chat: {
      clientId: input.chatId,
      modelId: input.modelId,
      title: input.title,
      temporary: input.temporary ?? false,
      autoExpire: input.autoExpire ?? false,
      ...(input.fileChangeMode ? { fileChangeMode: input.fileChangeMode } : {}),
    },
    response: {
      timeZone: deviceTimeZone(),
      clientId: input.responseId,
      parentResponseId: null,
      input: input.content,
      modelId: input.modelId,
      presetSelections: input.presetSelections ?? {},
      attachmentIds: input.attachmentIds ?? [],
      agentMode: input.agentMode ?? false,
      ...(input.phone ? { phone: input.phone } : {}),
      ...(input.usedDictation ? { usedDictation: true } : {}),
    },
  }
  // The server may confirm the chat via a response event before sending its full metadata.
  const localChat = (): ServerChat => ({
    id: input.chatId,
    title: input.title,
    modelId: input.modelId,
    pinned: false,
    folderId: null,
    sortOrder: 0,
    temporary: input.temporary ?? false,
    expiresAt: optimisticAutomaticExpiration(Boolean(input.autoExpire), Date.parse(now)),
    activeResponseId: input.responseId,
    activeBranchLeafId: input.responseId,
    createdAt: now,
    updatedAt: now,
    responses: [],
    attachments: [],
    ...(input.fileChangeMode ? { fileChangeMode: input.fileChangeMode } : {}),
  })
  try {
    const result = await requestResponseStart('/api/chats/start', 'POST', input.responseId, body)
    started(true)
    if (sameResponseSession(session)) useRealtimeStore.getState().receiveSnapshot(result.response)
    return { chat: result.chat ?? localChat(), response: useRealtimeStore.getState().snapshots[input.responseId] ?? result.response }
  } catch (error) {
    const { instanceUrl, user } = session
    if (!user || input.temporary || !isNetworkError(error) || !sameResponseSession(session)) {
      started(false)
      if (sameResponseSession(session)) useRealtimeStore.getState().removeSnapshot(input.responseId)
      throw error
    }
    try {
      await queueOfflineMutation({
        namespace: cacheNamespace(instanceUrl, user.id),
        entityKey: `response:${input.responseId}`,
        method: 'POST',
        path: '/api/chats/start',
        body,
        idempotencyKey: input.responseId,
      })
      started(true)
    } catch (queueError) {
      started(false)
      throw queueError
    }
    return {
      chat: localChat(),
      response: useRealtimeStore.getState().snapshots[input.responseId] ?? queued,
    }
  }
}

export async function cancelResponse(id: string): Promise<ResponseSnapshot> {
  const snapshot = await apiRequest<ResponseSnapshot>(`/api/responses/${id}/cancel`, { method: 'POST' })
  const realtime = useRealtimeStore.getState()
  const live = realtime.snapshots[id]
  // The cancel endpoint acknowledges the persisted row. Its sequence can
  // trail live deltas until the worker flushes, especially on a quiet stream.
  const result = snapshot.status === 'cancelled' && live && live.sequence > snapshot.sequence
    && (live.status === 'queued' || live.status === 'in_progress')
    ? { ...live, status: snapshot.status, updatedAt: snapshot.updatedAt }
    : snapshot
  realtime.receiveSnapshot(result)
  return result
}

/**
 * Stops a response the user asked to stop. Its start may still be on its way or waiting in the offline queue,
 * so the cancel waits for that request and, when Pulpo can't be reached, is queued behind it: the outbox replays
 * in order, so a turn started offline is cancelled as soon as it is created instead of running (and being billed).
 * Pulpo not knowing the response yet, while its start still waits in the queue, is answered the same way.
 */
export async function stopResponse(id: string): Promise<'queued' | void> {
  const session = useSessionStore.getState()
  if (await pendingResponseStart(id) === false) return
  const current = useSessionStore.getState()
  if (current.instanceUrl !== session.instanceUrl || current.user?.id !== session.user?.id) return
  try {
    await cancelResponse(id)
  } catch (error) {
    const { instanceUrl, user } = useSessionStore.getState()
    if (!user) throw error
    const namespace = cacheNamespace(instanceUrl, user.id)
    const startQueued = error instanceof ApiError && error.status === 404
      && (await pendingOutbox(namespace)).some((row) => row.entityKey === `response:${id}`)
    if (!startQueued && !isNetworkError(error)) throw error
    await queueOfflineMutation({
      namespace, entityKey: `response-cancel:${id}`,
      method: 'POST', path: `/api/responses/${id}/cancel`,
    })
    return 'queued'
  }
}

/**
 * A lost reply can hide a running generation. Confirm the client-generated ID
 * before rolling back. Never repeat the write to find out whether it succeeded.
 */
async function requestMessageBranch(
  path: string,
  method: 'POST' | 'PATCH',
  clientId: string,
  body: Record<string, unknown>,
): Promise<ResponseSnapshot> {
  const session = useSessionStore.getState()
  let snapshot: ResponseSnapshot
  try {
    const result = await requestResponseStart(path, method, clientId, { ...body, clientId, timeZone: deviceTimeZone() })
    snapshot = result.response
  } catch (error) {
    if (!isNetworkError(error) || !sameResponseSession(session)) throw error
    const live = confirmedResponseEvent(clientId)
    if (live) return live
    const check = await apiRequest<unknown>(`/api/responses/${clientId}`, { timeoutMs: 3000 }).catch(() => null)
    if (!sameResponseSession(session)) throw error
    const parsed = responseSnapshotSchema.safeParse(check)
    if (!parsed.success || parsed.data.responseId !== clientId) {
      const arrived = confirmedResponseEvent(clientId)
      if (arrived) return arrived
      throw error
    }
    snapshot = parsed.data
  }
  if (sameResponseSession(session)) useRealtimeStore.getState().receiveSnapshot(snapshot)
  return snapshot
}

export async function regenerateResponse(
  id: string,
  modelId?: string,
  presetSelections?: Record<string, string>,
  clientId?: string,
  agentMode?: boolean,
): Promise<ResponseSnapshot> {
  return requestMessageBranch(`/api/messages/${id}/regenerate`, 'POST', clientId ?? Crypto.randomUUID(), {
    modelId, presetSelections, agentMode,
  })
}

export async function continueResponse(
  id: string,
  clientId?: string,
  phone?: PhoneSelection | null,
): Promise<ResponseSnapshot> {
  return requestMessageBranch(`/api/messages/${id}/continue`, 'POST', clientId ?? Crypto.randomUUID(), phone ? { phone } : {})
}

export async function editMessage(input: {
  id: string
  content: string
  modelId?: string
  presetSelections?: Record<string, string>
  attachmentIds?: string[]
  agentMode?: boolean
  phone?: PhoneSelection | null
  clientId?: string
}): Promise<ResponseSnapshot> {
  return requestMessageBranch(`/api/messages/${input.id}`, 'PATCH', input.clientId ?? Crypto.randomUUID(), {
    content: input.content,
    modelId: input.modelId,
    presetSelections: input.presetSelections,
    attachmentIds: input.attachmentIds,
    agentMode: input.agentMode,
    ...(input.phone ? { phone: input.phone } : {}),
  })
}

export async function deleteUnreferencedAttachment(id: string): Promise<void> {
  await apiRequest(`/api/attachments/${id}`, { method: 'DELETE' })
  // Let a just-finished upload record its cache copy first, so the removal below sees it.
  await pendingUploadCaches.get(id)
  const { instanceUrl, user } = useSessionStore.getState()
  if (!user) return
  const uri = await removeCachedAttachment(cacheNamespace(instanceUrl, user.id), id)
  if (!uri) return
  const cached = new File(uri)
  if (cached.exists) cached.delete()
}

export async function activateBranch(id: string): Promise<BranchActivationResult> {
  return apiRequest(`/api/messages/${id}/activate`, { method: 'POST' })
}

export async function deleteMessageCascade(id: string): Promise<void> {
  await apiRequest(`/api/messages/${id}`, { method: 'DELETE' })
}

export async function continuePastCostLimit(id: string): Promise<ResponseSnapshot> {
  return apiRequest<ResponseSnapshot>(`/api/responses/${id}/continue-past-cost-limit`, { method: 'POST' })
}

/** Answers an Agent reply that asked to look through the user's Files. */
export async function answerFilesPermission(id: string, itemId: string, decision: FilesPermissionDecision): Promise<ResponseSnapshot> {
  return apiRequest<ResponseSnapshot>(`/api/responses/${id}/files-permission`, { method: 'POST', body: { itemId, decision } })
}

export async function continueWithoutAgent(id: string): Promise<ResponseSnapshot> {
  const snapshot = await apiRequest<ResponseSnapshot>(`/api/responses/${id}/continue-without-agent`, { method: 'POST' })
  useRealtimeStore.getState().receiveSnapshot(snapshot)
  return snapshot
}

/** Reports a message, sharing its chat with the instance's administrators. */
export async function reportMessage(messageId: string, context: string): Promise<void> {
  await apiRequest('/api/message-reports', { method: 'POST', body: { messageId, context: context.trim().slice(0, MESSAGE_REPORT_CONTEXT_MAX_LENGTH) } })
}

export async function shareChat(id: string, selection: ShareSelection): Promise<string> {
  const result = await apiRequest<{ token: string }>('/api/chat-shares/create', {
    method: 'POST', idempotencyKey: Crypto.randomUUID(), body: { chatId: id, ...selection },
  })
  return `${apiOrigin()}/share/${result.token}`
}

const enqueueUpload = createUploadQueue()

export function uploadAttachment(draft: AttachmentDraft, chatId: string | null, assertSession: () => Promise<void> = async () => {}): Promise<ServerAttachment> {
  return enqueueUpload(() => retryUploadInterruptedInBackground(
    () => performAttachmentUpload(draft, chatId, assertSession),
    (error) => isInterruptedTransfer(error) || isNetworkError(error),
  ))
}

async function performAttachmentUpload(draft: AttachmentDraft, chatId: string | null, assertSession: () => Promise<void>): Promise<ServerAttachment> {
  await assertSession()
  const maxAttachmentBytes = useSessionStore.getState().config?.limits?.maxAttachmentBytes
  const validation = attachmentValidationError(
    { name: draft.name, mimeType: draft.mimeType, sizeBytes: draft.sizeBytes },
    maxAttachmentBytes,
  )
  if (validation) throw new Error(validation)
  const reservation = await apiRequest<{
    attachment: ServerAttachment
    uploadUrl: string
    uploadHeaders: Record<string, string>
  }>('/api/attachments', {
    method: 'POST',
    body: { chatId, originalName: draft.name, mimeType: draft.mimeType, sizeBytes: draft.sizeBytes },
  })
  try {
    await assertSession()
    const file = new File(draft.uri)
    const uploadUrl = apiUrl(reservation.uploadUrl)
    const result = await retryBusyUpload(async () => {
      await assertSession()
      const response = await uploadFileWithStallTimeout(file, uploadUrl, {
        httpMethod: 'PUT',
        mimeType: draft.mimeType,
        headers: { ...reservation.uploadHeaders, ...nativeAuthorizationHeaders(uploadUrl) },
      })
      if (response.status === 503) throw Object.assign(new Error('Attachment processing is busy'), { status: 503 })
      return response
    })
    if (result.status < 200 || result.status >= 300) throw new Error(`Upload failed (${result.status})`)
    await assertSession()
    const confirmed = await retryBusyUpload(() => apiRequest<ServerAttachment>(`/api/attachments/${reservation.attachment.id}/confirm`, { method: 'POST' }))
    cacheUploadedAttachmentInBackground(confirmed.id, confirmed.originalName || draft.name, draft.uri)
    return confirmed
  } catch (error) {
    // Reservations are created before transferring bytes. Failed attempts are
    // never referenced by a message, so reclaim them before a retry reserves a
    // replacement. Cleanup is best-effort so the original actionable error wins.
    await assertSession().then(() => deleteUnreferencedAttachment(reservation.attachment.id)).catch(() => undefined)
    throw error
  }
}

export function safeAttachmentFilename(name: string): string {
  const withoutControlCharacters = Array.from(name, (character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint < 32 || codePoint === 127 ? '-' : character
  }).join('')
  const sanitized = withoutControlCharacters
    .replace(/[\\/:*?"<>|]+/g, '-')
    .trim()
    .replace(/^\.+$/, '')
  return sanitized.slice(-120) || 'pulpo-file'
}

function attachmentCacheDestination(id: string, name: string): File {
  const directory = new Directory(Paths.cache, 'attachments', safeAttachmentFilename(id))
  directory.create({ idempotent: true, intermediates: true })
  return new File(directory, safeAttachmentFilename(name))
}

async function recordDownloadedAttachment(namespace: string, id: string, file: File): Promise<void> {
  const quotaBytes = Math.max(usePreferencesStore.getState().attachmentCacheMb * 1024 * 1024, file.size)
  const evictedUris = await recordCachedAttachment(namespace, id, file.uri, file.size, quotaBytes)
  for (const uri of evictedUris) {
    try {
      const cached = new File(uri)
      if (cached.exists) cached.delete()
    } catch {
      // The database is authoritative; an already-removed cache file is harmless.
    }
  }
}

export async function cacheUploadedAttachment(id: string, name: string, sourceUri: string): Promise<void> {
  const { instanceUrl, user } = useSessionStore.getState()
  if (!user) return
  const source = new File(sourceUri)
  if (!source.exists) return
  const destination = attachmentCacheDestination(id, name)
  if (source.uri !== destination.uri) await source.copy(destination, { overwrite: true })
  await recordDownloadedAttachment(cacheNamespace(instanceUrl, user.id), id, destination)
}

const pendingUploadCaches = new Map<string, Promise<void>>()

/**
 * Keeps a local copy of a confirmed upload without making the upload wait for it: the copy goes
 * through the serial SQLite queue, and a slow or stuck queue must not leave the file uploading.
 */
function cacheUploadedAttachmentInBackground(id: string, name: string, sourceUri: string): void {
  const pending = cacheUploadedAttachment(id, name, sourceUri).catch(() => undefined)
  pendingUploadCaches.set(id, pending)
  void pending.then(() => {
    if (pendingUploadCaches.get(id) === pending) pendingUploadCaches.delete(id)
  })
}

const enqueueDownload = createUploadQueue(2)
const activeAttachmentDownloads = new Map<string, Promise<File>>()
const activeAttachmentThumbnails = new Map<string, Promise<File>>()

export function downloadAttachment(id: string, name: string): Promise<File> {
  const key = `${apiOrigin()}:${id}`
  const existing = activeAttachmentDownloads.get(key)
  if (existing) return existing
  const pending = enqueueDownload(() => downloadAttachmentOnce(id, name))
  activeAttachmentDownloads.set(key, pending)
  void pending.then(
    () => activeAttachmentDownloads.delete(key),
    () => activeAttachmentDownloads.delete(key),
  )
  return pending
}

async function downloadAttachmentOnce(id: string, name: string): Promise<File> {
  const { instanceUrl, user } = useSessionStore.getState()
  const namespace = user ? cacheNamespace(instanceUrl, user.id) : null
  if (namespace) {
    const localUri = await cachedAttachmentUri(namespace, id)
    if (localUri) {
      const cached = new File(localUri)
      if (cached.exists) {
        const destination = attachmentCacheDestination(id, name)
        if (cached.uri === destination.uri) return cached
        if (!destination.exists) await cached.copy(destination, { overwrite: true })
        await recordDownloadedAttachment(namespace, id, destination)
        cached.delete()
        return destination
      }
    }
  }
  const { url: rawUrl } = await apiRequest<{ url: string }>(`/api/attachments/${id}/download`)
  const url = apiUrl(rawUrl)
  const destination = attachmentCacheDestination(id, name)
  const file = await File.downloadFileAsync(url, destination, {
    idempotent: true,
    headers: nativeAuthorizationHeaders(url),
  })
  if (namespace) await recordDownloadedAttachment(namespace, id, file)
  return file
}

const enqueueThumbnail = createUploadQueue(2)
const MAX_RESOLVED_THUMBNAILS = 200
/** LRU cache of thumbnail files already on disk this session, so a remounted row shows its image at once. */
const resolvedAttachmentThumbnails = new Map<string, string>()

registerAccountCleanup((namespace) => {
  const prefix = `${namespace}:`
  for (const key of resolvedAttachmentThumbnails.keys()) {
    if (key.startsWith(prefix)) resolvedAttachmentThumbnails.delete(key)
  }
})

function rememberAttachmentThumbnail(key: string, uri: string): void {
  resolvedAttachmentThumbnails.delete(key)
  resolvedAttachmentThumbnails.set(key, uri)
  while (resolvedAttachmentThumbnails.size > MAX_RESOLVED_THUMBNAILS) {
    const oldest = resolvedAttachmentThumbnails.keys().next().value
    if (oldest === undefined) break
    resolvedAttachmentThumbnails.delete(oldest)
  }
}

function thumbnailKey(id: string): { namespace: string | null; key: string } {
  const { instanceUrl, user } = useSessionStore.getState()
  const namespace = user ? cacheNamespace(instanceUrl, user.id) : null
  return { namespace, key: `${namespace}:${id}` }
}

/** The thumbnail's file if this session already resolved it. Callers evict via `evictCachedAttachmentThumbnail` on image error. */
export function cachedAttachmentThumbnailUri(id: string): string | undefined {
  const { key } = thumbnailKey(id)
  const uri = resolvedAttachmentThumbnails.get(key)
  if (!uri) return undefined
  resolvedAttachmentThumbnails.delete(key)
  resolvedAttachmentThumbnails.set(key, uri)
  return uri
}

/** Evicts a remembered thumbnail URI after an image load error (e.g. OS cache eviction) so it can be re-downloaded. */
export function evictCachedAttachmentThumbnail(id: string): void {
  const { key } = thumbnailKey(id)
  resolvedAttachmentThumbnails.delete(key)
}

export function downloadAttachmentThumbnail(id: string): Promise<File> {
  const { namespace, key } = thumbnailKey(id)
  const existing = activeAttachmentThumbnails.get(key)
  if (existing) return existing
  const pending = enqueueThumbnail(async () => {
    const owner = useSessionStore.getState()
    if (!namespace || !owner.user || cacheNamespace(owner.instanceUrl, owner.user.id) !== namespace) throw new Error('The attachment session ended.')
    const cacheKey = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, key)
    const destination = new File(Paths.cache, `${cacheKey}-thumbnail.webp`)
    if (destination.exists) return destination
    const url = apiUrl(`/api/attachments/${id}/thumbnail`)
    const response = await retryBusyUpload(async () => {
      const current = useSessionStore.getState()
      if (!current.user || cacheNamespace(current.instanceUrl, current.user.id) !== namespace) throw new Error('The attachment session ended.')
      const result = await expoFetch(url, { headers: nativeAuthorizationHeaders(url) })
      if (!result.ok) throw Object.assign(new Error(`Image preview failed (${result.status})`), { status: result.status })
      return result
    })
    const bytes = new Uint8Array(await response.arrayBuffer())
    destination.write(bytes)
    await recordDownloadedAttachment(namespace, `thumbnail:${id}`, destination)
    return destination
  })
  activeAttachmentThumbnails.set(key, pending)
  void pending.then(
    (file) => {
      activeAttachmentThumbnails.delete(key)
      rememberAttachmentThumbnail(key, file.uri)
    },
    () => activeAttachmentThumbnails.delete(key),
  )
  return pending
}

export async function shareAttachment(id: string, name: string, mimeType?: string): Promise<void> {
  const file = await downloadAttachment(id, name)
  await shareLocalFile(file.uri, name, mimeType)
}
