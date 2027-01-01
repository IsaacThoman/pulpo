import { AppState, Platform } from 'react-native'
import * as Crypto from 'expo-crypto'
import * as Network from 'expo-network'
import { onlineManager, type QueryClient } from '@tanstack/react-query'
import { io } from 'socket.io-client'
import {
  type ResponseEvent,
  type ResponseSnapshot,
  type SyncResult,
} from '@pulpo/contracts'
import { mergeRevisionInvalidation, type RevisionInvalidationBatch } from '@pulpo/client-core'
import { bindMobileShelfSocket, mobileShelf } from '../features/chat/shelf'
import { createOutboxScheduler } from '../data/outboxScheduler'
import { subscribeToOutboxChanges } from '../data/outboxNotifications'
import { bindMobileComposerSocket } from '../features/chat/composerSync'
import { bindMobileFilesSocket } from '../features/files/realtime'
import { bindMobilePhoneToolsSocket } from '../features/phone-tools/service'
import { usePhoneToolsStore } from '../features/phone-tools/store'
import { mobileChatStarted } from '../features/chat/chatStarted'
import { flushPendingSettingMutations } from '../mockup5/src/production/settingMutations'
import { apiOrigin, isCurrentApiSession, mobileApi } from '../api/client'
import {
  deleteResponseCursor,
  getValue,
  pendingOutbox,
  responseCursors,
  saveResponseCursors,
  setValue,
} from '../data/database'
import { replayOutbox } from '../data/outbox'
import { queryKeys } from '../data/queries'
import type { ServerChat } from '../types'
import { useSessionStore } from '../store/session'
import {
  coalesceResponseEvents,
  groupResponseEvents,
  isTerminalSnapshot,
  REALTIME_RENDER_INTERVAL_MS,
  stateInvalidationQueryKeys,
  syncInvalidationScopes,
  takeContiguousResponseEvents,
} from './realtimeSync'
import {
  activeChatSubscription,
  chatSubscriptionIds,
  registerRealtimeSocket,
  responseSubscriptionEntries,
  useRealtimeStore,
  type PulpoSocket,
} from './realtimeStore'
import {
  FOREGROUND_CONNECTION_GRACE_MS,
  INITIAL_CONNECTION_FAILURE_DELAY_MS,
  phaseAfterDisconnect,
  REALTIME_UNAVAILABLE_MESSAGE,
} from './realtimeConnection'
import { networkPathChanged, RESPONSE_STALL_MS, syncAckTimeout } from './realtimeLiveness'

export interface RealtimeConnectionOptions {
  instanceUrl: string
  token: string
  userId: string
  /** `cacheNamespace(instanceUrl, userId)`. */
  namespace: string
  queryClient: QueryClient
}

interface ConnectionEntry {
  refs: number
  close: () => void
}

/**
 * One socket per signed-in session, shared by everything that needs realtime: the app's
 * `RealtimeProvider` and the Android assistant's headless JS task. Sharing is what keeps a single
 * phone-tools host per device; two sockets would both run each phone request (two alarms).
 */
const connections = new Map<string, ConnectionEntry>()

function connectionKey(options: Pick<RealtimeConnectionOptions, 'instanceUrl' | 'namespace' | 'token'>): string {
  return `${options.instanceUrl}\n${options.namespace}\n${options.token}`
}

/**
 * Opens (or joins) the realtime connection for this session and returns its release. The socket
 * closes when the last holder releases it. Holders after the first share the first one's
 * `queryClient`; the app has a single one (`getAppQueryClient`).
 */
export function acquireRealtimeConnection(options: RealtimeConnectionOptions): () => void {
  const key = connectionKey(options)
  let entry = connections.get(key)
  if (!entry) {
    entry = { refs: 0, close: openRealtimeConnection(options) }
    connections.set(key, entry)
  }
  entry.refs += 1
  const acquired = entry
  let released = false
  return () => {
    if (released) return
    released = true
    acquired.refs -= 1
    if (acquired.refs > 0) return
    if (connections.get(key) === acquired) connections.delete(key)
    acquired.close()
  }
}

/** How many sockets are open (for tests and diagnostics). */
export function openRealtimeConnectionCount(): number {
  return connections.size
}

async function realtimeClientId(namespace: string): Promise<string> {
  const existing = await getValue<string>(namespace, 'realtime-client-id')
  if (existing) return existing
  const created = `ios-${Crypto.randomUUID()}`
  await setValue(namespace, 'realtime-client-id', created)
  return created
}

/** What a failed sync tells the person: Android shows it in a snackbar, so it gets plain words instead of the exception's. */
function syncFailureText(error: unknown, androidMessage: string, fallback: string): string {
  if (Platform.OS === 'android') return androidMessage
  return error instanceof Error ? error.message : fallback
}

function openRealtimeConnection({ instanceUrl, token, userId, namespace, queryClient }: RealtimeConnectionOptions): () => void {
  // The account revision the client has applied; client.sync asks for invalidations after it.
  const sessionUser = useSessionStore.getState().user
  let stateRevision = sessionUser?.id === userId ? sessionUser.stateRevision ?? 0 : 0
  const unsubscribeSession = useSessionStore.subscribe((state) => {
    if (state.user?.id === userId) stateRevision = Math.max(stateRevision, state.user.stateRevision ?? 0)
  })

  useRealtimeStore.getState().setSyncError(null)
  const socket = io(apiOrigin(), {
    path: '/socket.io',
    transports: ['websocket'],
    auth: { sessionToken: token },
    autoConnect: false,
    reconnection: true,
    reconnectionDelayMax: 5_000,
    timeout: 10_000,
  }) as PulpoSocket
  const unbindShelf = bindMobileShelfSocket(namespace, socket)
  const unbindComposer = bindMobileComposerSocket(namespace, socket)
  const unbindFiles = bindMobileFilesSocket(namespace, socket, queryClient)
  const phoneToolsEnabled = Platform.OS !== 'ios'
  const unbindPhoneTools = phoneToolsEnabled ? bindMobilePhoneToolsSocket(socket) : () => {}
  if (phoneToolsEnabled) void usePhoneToolsStore.getState().hydrate(namespace)
  const unregisterSocket = registerRealtimeSocket(socket)

  let disposed = false
  let silentConnectionAttempt = true
  let appStateValue = AppState.currentState
  let foregroundGraceUntil = Date.now() + FOREGROUND_CONNECTION_GRACE_MS
  let connectionFailureTimer: ReturnType<typeof setTimeout> | undefined
  let eventTimer: ReturnType<typeof setTimeout> | undefined
  let cursorTimer: ReturnType<typeof setTimeout> | undefined
  let revisionTimer: ReturnType<typeof setTimeout> | undefined
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  // Liveness: which connection a sync went out on, how many syncs in a row went unanswered, and
  // when a running response last showed signs of life.
  let connectionId = 0
  let syncsInFlight = 0
  let unansweredSyncs = 0
  let lastResponseActivityAt = Date.now()
  // Anything the server sends shows the connection is alive, even while a heavy sync is still being prepared.
  let lastInboundAt = 0
  const noteInbound = () => { lastInboundAt = Date.now() }
  let pendingRevision: RevisionInvalidationBatch | undefined
  const completedChats = new Set<string>()
  let cursorWriteTail: Promise<void> = Promise.resolve()
  const pendingEvents = new Map<string, ResponseEvent[]>()
  const pendingCursors = new Map<string, number>()

  const clearConnectionFailureTimer = () => {
    if (connectionFailureTimer) clearTimeout(connectionFailureTimer)
    connectionFailureTimer = undefined
  }
  const scheduleConnectionFailure = () => {
    if (connectionFailureTimer || appStateValue !== 'active') return
    connectionFailureTimer = setTimeout(() => {
      connectionFailureTimer = undefined
      if (!disposed && !socket.connected && appStateValue === 'active') {
        useRealtimeStore.getState().setSyncError(REALTIME_UNAVAILABLE_MESSAGE)
      }
    }, INITIAL_CONNECTION_FAILURE_DELAY_MS)
  }

  /** Drops a socket that stopped answering so the manager reconnects at once instead of after ping timeouts. */
  const forceReconnect = () => {
    if (disposed || !socket.connected) return
    socket.disconnect()
    socket.connect()
  }
  const clearStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer)
    stallTimer = undefined
  }
  const hasResponseInProgress = () => {
    const { snapshots } = useRealtimeStore.getState()
    for (const [responseId] of responseSubscriptionEntries()) {
      const snapshot = snapshots[responseId]
      if (snapshot && !isTerminalSnapshot(snapshot)) return true
    }
    return false
  }
  const armStallTimer = (delay = RESPONSE_STALL_MS) => {
    if (stallTimer || disposed) return
    stallTimer = setTimeout(checkForStall, delay)
  }
  // A running response that has gone quiet gets a sync: it fills any gap, and its acknowledgement
  // timeout finds a half-open socket long before the server's ping timeout would.
  const checkForStall = () => {
    stallTimer = undefined
    if (disposed || !socket.connected || appStateValue !== 'active' || !hasResponseInProgress()) return
    const quietFor = Date.now() - lastResponseActivityAt
    if (quietFor < RESPONSE_STALL_MS) {
      armStallTimer(RESPONSE_STALL_MS - quietFor)
      return
    }
    lastResponseActivityAt = Date.now()
    if (syncsInFlight === 0) void sync()
    armStallTimer()
  }
  const noteResponseActivity = () => {
    lastResponseActivityAt = Date.now()
    armStallTimer()
  }

  const queueCursorWrite = (write: () => Promise<void>): Promise<void> => {
    const result = cursorWriteTail.then(write)
    cursorWriteTail = result.catch(() => undefined)
    return result
  }
  const flushCursors = async () => {
    if (cursorTimer) clearTimeout(cursorTimer)
    cursorTimer = undefined
    if (pendingCursors.size === 0) return cursorWriteTail
    const cursors = Object.fromEntries(pendingCursors)
    pendingCursors.clear()
    return queueCursorWrite(() => saveResponseCursors(namespace, cursors))
  }
  const rememberCursor = (responseId: string, sequence: number) => {
    const activeChatId = activeChatSubscription()
    const activeChat = activeChatId
      ? queryClient.getQueryData<ServerChat>(queryKeys.chat(namespace, activeChatId))
      : undefined
    if (activeChat?.temporary && activeChat.responses?.some((response) => response.id === responseId)) {
      pendingCursors.delete(responseId)
      void queueCursorWrite(() => deleteResponseCursor(namespace, responseId))
      return
    }
    pendingCursors.set(responseId, Math.max(pendingCursors.get(responseId) ?? 0, sequence))
    cursorTimer ??= setTimeout(() => { void flushCursors().catch(() => undefined) }, 250)
  }
  const applyEventBatch = (events: ResponseEvent[]) => {
    const compacted = coalesceResponseEvents(events)
    useRealtimeStore.getState().receiveEvents(compacted)
    const responseId = compacted[0]?.responseId
    if (!responseId) return
    const sequence = useRealtimeStore.getState().snapshots[responseId]?.sequence
    if (sequence !== undefined) rememberCursor(responseId, sequence)
  }
  const flushEventBatches = (responseId?: string) => {
    if (!responseId) eventTimer = undefined
    const responseIds = responseId ? [responseId] : [...pendingEvents.keys()]
    for (const id of responseIds) {
      const events = pendingEvents.get(id)
      const current = useRealtimeStore.getState().snapshots[id]
      if (!events || !current) continue
      const { ready, pending } = takeContiguousResponseEvents(events, current.sequence)
      if (pending.length) pendingEvents.set(id, pending)
      else pendingEvents.delete(id)
      if (ready.length) applyEventBatch(ready)
    }
  }
  const queueEvent = (event: ResponseEvent) => {
    noteResponseActivity()
    const events = pendingEvents.get(event.responseId)
    if (events) events.push(event)
    else pendingEvents.set(event.responseId, [event])
    eventTimer ??= setTimeout(() => flushEventBatches(), REALTIME_RENDER_INTERVAL_MS)
  }
  const finishCursor = (responseId: string) => {
    pendingCursors.delete(responseId)
    void flushCursors().catch(() => undefined)
      .then(() => queueCursorWrite(() => deleteResponseCursor(namespace, responseId)))
  }
  const finishSnapshot = (snapshot: ResponseSnapshot) => {
    flushEventBatches(snapshot.responseId)
    const current = useRealtimeStore.getState().snapshots[snapshot.responseId]
    if (current && isTerminalSnapshot(current)) finishCursor(snapshot.responseId)
    else if (current) rememberCursor(snapshot.responseId, current.sequence)
  }
  const applySnapshot = (snapshot: ResponseSnapshot) => {
    noteResponseActivity()
    useRealtimeStore.getState().receiveSnapshot(snapshot)
    finishSnapshot(snapshot)
  }
  const invalidateScope = (scope: SyncResult['invalidate'][number], activeChatId?: string) => {
    for (const queryKey of stateInvalidationQueryKeys(scope, namespace, activeChatId)) {
      void queryClient.invalidateQueries({ queryKey })
    }
  }
  const flushRevisionInvalidations = () => {
    if (revisionTimer) clearTimeout(revisionTimer)
    revisionTimer = undefined
    const batch = pendingRevision
    pendingRevision = undefined
    const accountChanged = Boolean(batch?.accountOnlyRevisions.length)
    const scopes = new Set(batch?.scopes)
    const chatIds = new Set(batch?.chatIds)
    const refreshTrash = accountChanged || chatIds.size > 0
    for (const id of completedChats) chatIds.add(id)
    completedChats.clear()
    // The chats scope already includes both lists and Files trash. A
    // completion alone only affects the live list and its conversation.
    if (!scopes.has('chats')) {
      if (chatIds.size || accountChanged) void queryClient.invalidateQueries({ queryKey: queryKeys.chats(namespace) })
      if (refreshTrash) void queryClient.invalidateQueries({ queryKey: queryKeys.deletedChats(namespace) })
    }
    for (const chatId of chatIds) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.chat(namespace, chatId) })
    }
    if (accountChanged) scopes.add('settings')
    if (accountChanged || scopes.has('shelved-drafts')) void mobileShelf(namespace).sync()
    for (const scope of scopes) invalidateScope(scope)
  }
  const queueRevisionInvalidation = (event: {
    revision: number
    chatId?: string
    scopes?: SyncResult['invalidate']
  }) => {
    if (disposed) return
    stateRevision = Math.max(stateRevision, event.revision)
    // Don't make a selection or edit wait behind the slower completion batch.
    if (!pendingRevision) {
      if (revisionTimer) clearTimeout(revisionTimer)
      revisionTimer = setTimeout(flushRevisionInvalidations, 16)
    }
    pendingRevision = mergeRevisionInvalidation(pendingRevision, event)
  }
  const applySync = (result: SyncResult, activeChatId?: string) => {
    stateRevision = Math.max(stateRevision, result.accountRevision)
    useRealtimeStore.getState().receiveSnapshots(result.snapshots)
    for (const snapshot of result.snapshots) finishSnapshot(snapshot)
    for (const events of groupResponseEvents(result.events)) {
      for (const event of events) queueEvent(event)
      flushEventBatches(events[0]?.responseId)
    }
    for (const scope of syncInvalidationScopes(result)) invalidateScope(scope, activeChatId)
  }
  const outboxScheduler = createOutboxScheduler({
    isActive: () => !disposed && appStateValue === 'active',
    flush: async ({ ignoreBackoff }) => {
      const { replayed, rejected } = await replayOutbox(namespace, queryClient, {
        ignoreBackoff,
        isCurrent: () => !disposed && isCurrentApiSession(instanceUrl, token),
      })
      if (disposed) return null
      if (replayed || rejected) {
        useRealtimeStore.getState().setSyncError(rejected
          ? `${rejected} offline change${rejected === 1 ? '' : 's'} could not be synced. Queued messages can be edited and retried.` : null)
        invalidateScope('chats', activeChatSubscription())
        invalidateScope('folders')
        void queryClient.invalidateQueries({ queryKey: queryKeys.settings(namespace) })
      }
      const remaining = await pendingOutbox(namespace)
      return remaining.length ? Math.max(1_000, remaining[0]!.nextAttemptAt - Date.now()) : null
    },
    onError: (error) => useRealtimeStore.getState().setSyncError(syncFailureText(error, 'Offline changes couldn’t sync yet. Pulpo will try again.', 'Offline changes could not be synced.')),
  })
  const { schedule: scheduleOutboxReplay, flush: flushOutbox, retryNow: retryOutboxNow } = outboxScheduler
  const unsubscribeOutbox = subscribeToOutboxChanges((changedNamespace) => {
    if (changedNamespace === namespace) scheduleOutboxReplay()
  })
  const sync = async () => {
    if (!socket.connected || disposed) return
    try {
      const [tabId, cursors] = await Promise.all([realtimeClientId(namespace), responseCursors(namespace)])
      if (!socket.connected || disposed) return
      const activeChatId = activeChatSubscription()
      const sentOn = connectionId
      const sentAt = Date.now()
      syncsInFlight += 1
      socket.timeout(syncAckTimeout(unansweredSyncs)).emit('client.sync', {
        tabId,
        accountRevision: stateRevision,
        ...(activeChatId ? { activeChatId } : {}),
        responseCursors: cursors,
      }, (error, result) => {
        syncsInFlight = Math.max(0, syncsInFlight - 1)
        if (disposed) return
        if (error) {
          // Unanswered on the connection it went out on. Only a connection that has since gone silent
          // is half-open; one still delivering is answering slowly, so ask again and wait longer.
          if (sentOn === connectionId && socket.connected) {
            unansweredSyncs += 1
            if (lastInboundAt > sentAt) void sync()
            else forceReconnect()
          }
          return
        }
        unansweredSyncs = 0
        if (appStateValue === 'active') silentConnectionAttempt = false
        applySync(result, activeChatId)
        noteResponseActivity()
      })
      for (const chatId of chatSubscriptionIds()) socket.emit('chat.subscribe', { chatId })
      for (const [responseId, subscription] of responseSubscriptionEntries()) {
        socket.emit('response.subscribe', {
          responseId,
          afterSequence: Math.max(cursors[responseId] ?? 0, subscription.afterSequence),
        })
      }
      void flushOutbox()
    } catch (error) {
      if (disposed) return
      useRealtimeStore.getState().setSyncError(syncFailureText(error, 'Couldn’t sync with Pulpo.', 'Realtime sync failed.'))
    }
  }

  socket.onAny(noteInbound)
  socket.io.on('ping', noteInbound)
  socket.on('connect', () => {
    connectionId += 1
    clearConnectionFailureTimer()
    useRealtimeStore.getState().setConnectionPhase('connected')
    useRealtimeStore.getState().setSyncError(null)
    retryOutboxNow()
    void sync()
  })
  socket.on('disconnect', () => {
    if (disposed) return
    clearStallTimer()
    const phase = phaseAfterDisconnect(
      !silentConnectionAttempt,
      appStateValue === 'active',
      Date.now() >= foregroundGraceUntil,
    )
    useRealtimeStore.getState().setConnectionPhase(phase)
    if (phase === 'connecting') scheduleConnectionFailure()
  })
  socket.on('connect_error', (error) => {
    if (disposed) return
    if (error.message === 'unauthorized') {
      void mobileApi.me().catch(() => undefined)
      return
    }
    const phase = phaseAfterDisconnect(
      !silentConnectionAttempt,
      appStateValue === 'active',
      Date.now() >= foregroundGraceUntil,
    )
    useRealtimeStore.getState().setConnectionPhase(phase)
    scheduleConnectionFailure()
  })
  socket.on('response.event', queueEvent)
  socket.on('response.snapshot', applySnapshot)
  socket.on('chat.started', (event) => {
    if (!disposed && socket.connected && appStateValue === 'active') mobileChatStarted.receive(namespace, event)
  })
  socket.on('response.completed', ({ chatId }) => {
    if (disposed) return
    // The snapshot already updated the row. Coalesce follow-up HTTP reads for
    // versions finishing in the same render interval, without delaying output.
    completedChats.add(chatId)
    revisionTimer ??= setTimeout(flushRevisionInvalidations, REALTIME_RENDER_INTERVAL_MS)
  })
  socket.on('chat.changed', ({ chatId, revision }) => {
    queueRevisionInvalidation({ chatId, revision })
  })
  socket.on('account.revision', ({ revision, scopes }) => {
    queueRevisionInvalidation({ revision, scopes })
  })
  // A new network path can leave an open-looking socket dead (a cell handoff, Wi-Fi to mobile data).
  // Check it right away with a sync rather than waiting for the server's ping timeout.
  let networkState: Network.NetworkState | undefined
  const networkSubscription = Network.addNetworkStateListener((next) => {
    const changed = networkPathChanged(networkState, next)
    networkState = next
    if (changed && !disposed && socket.connected && syncsInFlight === 0) void sync()
  })
  void Network.getNetworkStateAsync().then((state) => { networkState ??= state }, () => undefined)
  // The HTTP outbox does not need the socket: a returning network is enough to retry.
  const unsubscribeOnline = onlineManager.subscribe((online) => {
    if (online) retryOutboxNow()
  })
  const appState = AppState.addEventListener('change', (state) => {
    appStateValue = state
    if (state !== 'active') {
      flushPendingSettingMutations()
      silentConnectionAttempt = true
      clearConnectionFailureTimer()
      clearStallTimer()
      useRealtimeStore.getState().setConnectionPhase('idle')
      return
    }
    scheduleOutboxReplay()
    silentConnectionAttempt = true
    foregroundGraceUntil = Date.now() + FOREGROUND_CONNECTION_GRACE_MS
    if (socket.connected) {
      useRealtimeStore.getState().setConnectionPhase('connected')
      void sync()
    } else {
      useRealtimeStore.getState().setConnectionPhase('connecting')
      if (useRealtimeStore.getState().syncError === REALTIME_UNAVAILABLE_MESSAGE) {
        useRealtimeStore.getState().setSyncError(null)
      }
      scheduleConnectionFailure()
      socket.connect()
    }
  })
  scheduleOutboxReplay()
  // Attach every listener before opening the transport so a fast cold-start connection cannot be missed.
  useRealtimeStore.getState().setConnectionPhase('connecting')
  scheduleConnectionFailure()
  socket.connect()
  return () => {
    disposed = true
    unsubscribeSession()
    appState.remove()
    networkSubscription.remove()
    unsubscribeOnline()
    unsubscribeOutbox()
    outboxScheduler.dispose()
    clearConnectionFailureTimer()
    clearStallTimer()
    if (eventTimer) clearTimeout(eventTimer)
    if (revisionTimer) clearTimeout(revisionTimer)
    flushEventBatches()
    void flushCursors().catch(() => undefined)
    socket.io.off('ping', noteInbound)
    socket.disconnect()
    unbindShelf()
    unbindComposer()
    unbindFiles()
    unbindPhoneTools()
    unregisterSocket()
    useRealtimeStore.getState().setConnectionPhase('idle')
    useRealtimeStore.getState().setSyncError(null)
  }
}
