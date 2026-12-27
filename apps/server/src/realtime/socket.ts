import { resolveClientIp } from '../lib/client-ip.js'
import { accessComposer } from '../composer/service.js'
import { composerDraftIdSchema, composerWriteSchema, computerHostSchema, computerResponseSchema, phoneHostSchema, phoneResponseSchema, type ComposerAck, type ComposerSnapshot } from '@pulpo/contracts'
import type { Server as HttpServer } from 'node:http'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { Server } from 'socket.io'
import { createAdapter } from '@socket.io/redis-streams-adapter'
import type {
  ChatStartedEvent,
  ClientToServerEvents,
  ResponseSnapshot,
  ServerToClientEvents,
  StateInvalidationScope,
  SyncResult,
} from '@pulpo/contracts'
import { idSchema, syncRequestSchema } from '@pulpo/contracts'
import { createRedis } from '../redis.js'
import { getConfig, isAllowedOrigin } from '../config.js'
import { authenticateSessionToken, type AdminChatAccessContext, type AuthenticatedUser } from '../auth/service.js'
import { resolveAdminChatSocketAccess } from '../admin/chat-access.js'
import { db } from '../database/client.js'
import { chats, responses, users, userPreferences } from '../database/schema.js'
import { readResponseEvents, REALTIME_FANOUT_GROUP, REALTIME_FANOUT_STREAM } from '../responses/events.js'
import { APPLICATION_SETTINGS_INVALIDATION_CHANNEL, handleApplicationSettingInvalidationMessage } from '../settings/cache.js'
import { newId } from '../lib/ids.js'
import { toSnapshot, type SnapshotResponseRow } from '../responses/service.js'
import { MAX_REPLAY_SNAPSHOT_BYTES, planTextReplay } from './text-replay.js'
import { accessibleChatCondition } from '../chats/temporary.js'
import { DOC_CLOSED_CHANNEL, DOC_UPDATE_CHANNEL } from '../files/doc-events.js'
import { bindDocSocket, closeDocsLocally, relayDocUpdateLocally } from '../files/doc-socket.js'
import { MAX_DOC_UPDATE_BYTES } from '../files/doc-store.js'
import { COMPUTER_REQUESTS_CHANNEL, PHONE_REQUESTS_CHANNEL } from '../redis-keys.js'
import { computerRequestMessageSchema, computerRoom, publishComputerResponse, refreshComputerHost, releaseComputerHost } from '../computer/host.js'
import { phoneRequestMessageSchema, phoneRoom, publishPhoneResponse, refreshPhoneHost, releasePhoneHost } from '../phone/host.js'

export interface SocketData {
  composerSyncEnabled: boolean
  user: AuthenticatedUser
  actorUser: AuthenticatedUser
  adminChatAccess: AdminChatAccessContext | null
}

export const FULL_STATE_INVALIDATION_SCOPES: StateInvalidationScope[] = [
  'chats',
  'folders',
  'models',
  'usage',
  'settings',
  'friends',
  'pool',
  'billing',
  'shelved-drafts',
  'files',
]

export function cookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const pair of header.split(';')) {
    const [key, ...value] = pair.trim().split('=')
    if (key === name) return decodeURIComponent(value.join('='))
  }
  return undefined
}

export function socketSessionToken(
  auth: Record<string, unknown>,
  cookieHeader: string | undefined,
  cookieName: string,
): string | undefined {
  const authToken = auth.sessionToken
  return typeof authToken === 'string' && authToken.length >= 32
    ? authToken
    : cookieValue(cookieHeader, cookieName)
}

export function realtimeResourceId(value: unknown): string | undefined {
  const result = idSchema.safeParse(value)
  return result.success ? result.data : undefined
}

async function runSocketTaskAsync(event: string, task: () => Promise<void>): Promise<void> {
  try {
    await task()
  } catch (error) {
    console.error(`[realtime] ${event} failed`, error)
  }
}

function runSocketTask(event: string, task: () => Promise<void>): void {
  void runSocketTaskAsync(event, task)
}

function snapshotPreview(snapshot: ResponseSnapshot): string {
  for (const item of snapshot.output) {
    const content = (item as { type?: string; content?: Array<{ type?: string; text?: string }> }).content
    const text = content?.find((part) => part.type === 'output_text')?.text
    if (text) return text.slice(0, 160)
  }
  return 'Open the chat to view the response.'
}

async function composerAccountEnabled(userId: string): Promise<boolean> {
  const [preferences] = await db.select({ values: userPreferences.values }).from(userPreferences).where(eq(userPreferences.userId, userId)).limit(1)
  return (preferences?.values as { composerSyncEnabled?: unknown } | undefined)?.composerSyncEnabled !== false
}

export interface ComposerEnabledResolver {
  (userId: string): Promise<boolean>
  invalidate(userId?: string): void
}

/** Short-lived bounded cache for account-level composer opt-out, invalidated on state changes. */
export function createComposerEnabledResolver(
  load: (userId: string) => Promise<boolean>,
  { maxEntries = 4096, ttlMs = 5_000, now = Date.now } = {},
): ComposerEnabledResolver {
  const cache = new Map<string, { expiresAt: number; pending: Promise<boolean> }>()
  const resolve = ((userId: string): Promise<boolean> => {
    const cached = cache.get(userId)
    if (cached && cached.expiresAt > now()) {
      cache.delete(userId)
      cache.set(userId, cached)
      return cached.pending
    }
    cache.delete(userId)
    const entry = {
      expiresAt: now() + ttlMs,
      pending: Promise.resolve().then(() => load(userId)),
    }
    const forget = () => { if (cache.get(userId) === entry) cache.delete(userId) }
    entry.pending = entry.pending.catch((error: unknown) => { forget(); throw error })
    cache.set(userId, entry)
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value!)
    return entry.pending
  }) as ComposerEnabledResolver
  resolve.invalidate = (userId?: string) => {
    if (userId === undefined) cache.clear()
    else cache.delete(userId)
  }
  return resolve
}

type ResponseOwner = { userId: string; chatId: string }

/** Share in-flight lookups without retaining every response for the API process's lifetime. */
export function createResponseOwnerResolver(
  load: (responseId: string) => Promise<ResponseOwner | undefined>,
  { maxEntries = 4096, ttlMs = 300_000, now = Date.now } = {},
) {
  const cache = new Map<string, { expiresAt: number; pending: Promise<ResponseOwner | undefined> }>()
  return (responseId: string): Promise<ResponseOwner | undefined> => {
    const cached = cache.get(responseId)
    if (cached && cached.expiresAt > now()) {
      cache.delete(responseId)
      cache.set(responseId, cached)
      return cached.pending
    }
    cache.delete(responseId)
    const entry = {
      expiresAt: now() + ttlMs,
      pending: Promise.resolve().then(() => load(responseId)),
    }
    // An evicted request can finish after a newer lookup for the same response.
    const forget = () => { if (cache.get(responseId) === entry) cache.delete(responseId) }
    entry.pending = entry.pending.then((owner) => {
      if (!owner) forget()
      return owner
    }, (error: unknown) => { forget(); throw error })
    cache.set(responseId, entry)
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value!)
    return entry.pending
  }
}

export async function createSocketServer(httpServer: HttpServer) {
  const config = getConfig()
  const adapterRedis = createRedis()
  const subscriber = createRedis()
  const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
    path: '/socket.io',
    // Polling base64-encodes binary updates; leave room for that plus the event envelope.
    maxHttpBufferSize: Math.ceil(MAX_DOC_UPDATE_BYTES * 4 / 3) + 100_000,
    cors: {
      origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin, config)),
      credentials: true,
    },
    connectionStateRecovery: {
      maxDisconnectionDuration: 120_000,
      skipMiddlewares: false,
    },
    adapter: createAdapter(adapterRedis),
  })

  const composerEnabledFor = createComposerEnabledResolver(composerAccountEnabled)

  const broadcastComposer = async (userId: string, snapshot: ComposerSnapshot, skipEnabledCheck = false) => {
    if (snapshot.state?.temporary) return
    if (skipEnabledCheck || await composerEnabledFor(userId)) io.to(`composer:${userId}`).emit('composer.changed', snapshot)
  }

  io.use(async (socket, next) => {
    try {
      const token = socketSessionToken(
        socket.handshake.auth,
        socket.handshake.headers.cookie,
        config.SESSION_COOKIE_NAME,
      )
      const user = await authenticateSessionToken(token, resolveClientIp(socket.request, config))
      if (!user || user.role === 'pending') return next(new Error('unauthorized'))
      const accessToken = socket.handshake.auth.adminChatAccessToken
      const access = typeof accessToken === 'string'
        ? await resolveAdminChatSocketAccess(accessToken, user)
        : null
      if (accessToken && !access) return next(new Error('admin_chat_access_invalid'))
      socket.data.user = access?.ownerUser ?? user
      socket.data.actorUser = user
      socket.data.adminChatAccess = access
      next()
    } catch (error) {
      next(error instanceof Error ? error : new Error('unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    const user = socket.data.user
    void socket.join(`session-actor:${socket.data.actorUser.id}`)
    const adminChatAccess = socket.data.adminChatAccess
    socket.data.composerSyncEnabled = !adminChatAccess && socket.handshake.auth.composerSyncEnabled !== false
    if (socket.data.composerSyncEnabled) void socket.join(`composer:${user.id}`)
    else void socket.leave(`composer:${user.id}`)
    socket.on('composer.configure', (input) => {
      if (adminChatAccess || typeof input?.enabled !== 'boolean') return
      socket.data.composerSyncEnabled = input.enabled
      if (input.enabled) void socket.join(`composer:${user.id}`)
      else void socket.leave(`composer:${user.id}`)
    })
    if (!adminChatAccess) void socket.join(`user:${user.id}`)

    const composerTask = async (raw: unknown, ack: (result: ComposerAck) => void, writing: boolean) => {
      if (typeof ack !== 'function') return
      if (adminChatAccess || !socket.data.composerSyncEnabled) { ack({ ok: false, error: 'unauthorized' }); return }
      try {
        if (!await composerEnabledFor(user.id)) { ack({ ok: false, error: 'composer_sync_disabled' }); return }
        const write = writing ? composerWriteSchema.parse(raw) : undefined
        const draftId = write?.draftId ?? composerDraftIdSchema.parse((raw as { draftId?: unknown })?.draftId)
        const result = await accessComposer(user.id, draftId, write)
        ack(result)
        if (result.ok) runSocketTask('composer.changed', () => broadcastComposer(user.id, result.snapshot, true))
      } catch {
        ack({ ok: false, error: 'composer_sync_failed' })
      }
    }
    socket.on('composer.read', (raw, ack) => { void composerTask(raw, ack, false) })
    socket.on('composer.write', (raw, ack) => { void composerTask(raw, ack, true) })

    socket.on('client.sync', (raw, ack) => {
      runSocketTask('client.sync', async () => {
        const input = syncRequestSchema.parse(raw)
        const responseIds = Object.keys(input.responseCursors)
        const [[current], owned] = await Promise.all([
          db.select({ revision: users.stateRevision }).from(users).where(eq(users.id, user.id)).limit(1),
          responseIds.length
            ? db.select({
              id: responses.id,
              status: responses.status,
              lastSequence: responses.lastSequence,
            }).from(responses)
              .innerJoin(chats, eq(chats.id, responses.chatId))
              .where(and(
                eq(responses.userId, user.id),
                inArray(responses.id, responseIds),
                adminChatAccess ? eq(chats.id, adminChatAccess.chatId) : undefined,
                isNull(chats.deletedAt),
                accessibleChatCondition(),
              ))
            : Promise.resolve([]),
        ])
        const result: SyncResult = {
          accountRevision: current?.revision ?? user.stateRevision,
          invalidate: !adminChatAccess && current?.revision !== input.accountRevision
            ? FULL_STATE_INVALIDATION_SCOPES
            : [],
          snapshots: [],
          events: [],
        }
        const replayed = await Promise.all(owned.map(async (response) => {
          const cursor = input.responseCursors[response.id] ?? 0
          const events = await readResponseEvents(response.id, cursor)
          const replayEvents = events.length > 0 && events.length <= 2_000
          const needsSnapshot = !replayEvents && (cursor < response.lastSequence || response.status !== 'in_progress')
          const compact = replayEvents ? planTextReplay(response, cursor, events) : undefined
          return { response, events, replayEvents, needsSnapshot, compact }
        }))
        const required = replayed.filter((r) => r.needsSnapshot).map((r) => r.response.id)
        const optional = replayed.filter((r) => r.compact).map((r) => r.response.id)
        const checkpoints = new Map<string, SnapshotResponseRow>()
        if (required.length || optional.length) {
          // Output is serialized JSON text. Bound optional reads in Postgres,
          // without limiting the existing empty/over-limit replay fallback.
          const rows = await db.select({
            id: responses.id, status: responses.status, lastSequence: responses.lastSequence,
            requestReceivedAt: responses.requestReceivedAt, firstReplyTextAt: responses.firstReplyTextAt,
            output: responses.output, usage: responses.usage, error: responses.error, updatedAt: responses.updatedAt,
          }).from(responses).where(and(
            eq(responses.userId, user.id),
            or(
              inArray(responses.id, required),
              and(inArray(responses.id, optional), sql`octet_length(${responses.output}) <= ${MAX_REPLAY_SNAPSHOT_BYTES}`),
            ),
          ))
          for (const row of rows) checkpoints.set(row.id, row)
        }
        for (const { response, events, replayEvents, needsSnapshot, compact } of replayed) {
          const row = checkpoints.get(response.id)
          const snapshot = row && (needsSnapshot ? toSnapshot(row) : compact?.(row))
          if (snapshot) result.snapshots.push(snapshot)
          else if (replayEvents) result.events.push(...events)
        }
        ack(result)
      })
    })

    socket.on('chat.subscribe', ({ chatId: rawChatId }) => {
      const chatId = realtimeResourceId(rawChatId)
      if (!chatId) return
      runSocketTask('chat.subscribe', async () => {
        const [owned] = await db.select({ id: chats.id }).from(chats).where(and(
          eq(chats.id, chatId),
          adminChatAccess ? eq(chats.id, adminChatAccess.chatId) : undefined,
          eq(chats.userId, user.id),
          isNull(chats.deletedAt),
          accessibleChatCondition(),
        )).limit(1)
        if (owned) await socket.join(`chat:${chatId}`)
      })
    })
    socket.on('chat.unsubscribe', ({ chatId: rawChatId }) => {
      const chatId = realtimeResourceId(rawChatId)
      if (chatId) void socket.leave(`chat:${chatId}`)
    })
    socket.on('response.subscribe', ({ responseId: rawResponseId, afterSequence }) => {
      const responseId = realtimeResourceId(rawResponseId)
      if (!responseId || !Number.isSafeInteger(afterSequence) || afterSequence < 0) return
      runSocketTask('response.subscribe', async () => {
        const [row] = await db.select({ response: responses }).from(responses)
          .innerJoin(chats, eq(chats.id, responses.chatId))
          .where(and(
            eq(responses.id, responseId),
            eq(responses.userId, user.id),
            adminChatAccess ? eq(chats.id, adminChatAccess.chatId) : undefined,
            isNull(chats.deletedAt),
            accessibleChatCondition(),
          )).limit(1)
        const owned = row?.response
        if (!owned) return
        // Join the room first so live events emitted during replay are never missed; clients dedupe by sequence.
        await socket.join(`response:${responseId}`)
        const events = await readResponseEvents(responseId, afterSequence)
        let snapshotSent = false
        if (events.length > 0 && events.length <= 2_000) {
          const snapshot = planTextReplay(owned, afterSequence, events)?.(owned)
          if (snapshot) {
            socket.emit('response.snapshot', snapshot)
            return
          }
          for (const event of events) socket.emit('response.event', event)
        } else if (afterSequence < owned.lastSequence) {
          socket.emit('response.snapshot', toSnapshot(owned))
          snapshotSent = true
        }
        if (!snapshotSent && !['queued', 'in_progress'].includes(owned.status)) {
          socket.emit('response.snapshot', toSnapshot(owned))
        }
      })
    })
    socket.on('response.unsubscribe', ({ responseId: rawResponseId }) => {
      const responseId = realtimeResourceId(rawResponseId)
      if (responseId) void socket.leave(`response:${responseId}`)
    })
    socket.on('admin.usage.subscribe', () => {
      if (!adminChatAccess && user.role === 'admin') void socket.join('admin:usage')
    })
    socket.on('admin.usage.unsubscribe', () => void socket.leave('admin:usage'))

    // "This computer": the desktop app lists the sessions it serves (and repeats it as a heartbeat);
    // the socket joins their rooms so requests reach it, and only answers from those rooms count.
    // Admin chat access borrows the owner's identity, so it may neither host nor answer.
    const computerSessions = new Set<string>()
    socket.on('computer.host', (raw) => {
      if (adminChatAccess) return
      const input = computerHostSchema.safeParse(raw)
      if (!input.success) return
      const listed = new Set(input.data.sessionIds)
      const removed = [...computerSessions].filter((sessionId) => !listed.has(sessionId))
      for (const sessionId of removed) {
        computerSessions.delete(sessionId)
        void socket.leave(computerRoom(user.id, sessionId))
      }
      for (const sessionId of listed) {
        computerSessions.add(sessionId)
        void socket.join(computerRoom(user.id, sessionId))
      }
      runSocketTask('computer.host', () => refreshComputerHost(user.id, socket.id, [...listed], removed))
    })
    socket.on('computer.response', (raw) => {
      if (adminChatAccess) return
      const input = computerResponseSchema.safeParse(raw)
      if (!input.success || !socket.rooms.has(computerRoom(user.id, input.data.sessionId))) return
      runSocketTask('computer.response', () => publishComputerResponse(user.id, input.data).then(() => undefined))
    })
    // A recovered socket must announce its phone sessions again using its current authentication.
    if (socket.recovered) {
      for (const room of socket.rooms) {
        if (room.startsWith('phone:')) void socket.leave(room)
      }
    }
    const phoneSessions = new Set<string>()
    socket.on('phone.host', (raw) => {
      if (adminChatAccess) return
      const input = phoneHostSchema.safeParse(raw)
      if (!input.success) return
      const listed = new Set(input.data.sessionIds)
      const removed = [...phoneSessions].filter((sessionId) => !listed.has(sessionId))
      for (const sessionId of removed) {
        phoneSessions.delete(sessionId)
        void socket.leave(phoneRoom(user.id, sessionId))
      }
      for (const sessionId of listed) {
        phoneSessions.add(sessionId)
        void socket.join(phoneRoom(user.id, sessionId))
      }
      runSocketTask('phone.host', () => refreshPhoneHost(user.id, socket.id, [...listed], removed))
    })
    socket.on('phone.response', (raw) => {
      if (adminChatAccess) return
      const input = phoneResponseSchema.safeParse(raw)
      if (!input.success || !phoneSessions.has(input.data.sessionId) || !socket.rooms.has(phoneRoom(user.id, input.data.sessionId))) return
      runSocketTask('phone.response', () => publishPhoneResponse(user.id, input.data).then(() => undefined))
    })
    socket.on('disconnect', () => {
      // Only this socket's claim goes; another socket may still host the session.
      if (computerSessions.size) runSocketTask('computer.release', () => releaseComputerHost(user.id, socket.id, [...computerSessions]))
      if (phoneSessions.size) runSocketTask('phone.release', () => releasePhoneHost(user.id, socket.id, [...phoneSessions]))
    })
    bindDocSocket(socket)
  })

  const ownerFor = createResponseOwnerResolver((responseId) =>
    db.select({ userId: responses.userId, chatId: responses.chatId })
      .from(responses).where(eq(responses.id, responseId)).limit(1)
      .then((rows) => rows[0]))

  const handleClusterFanout = (channel: string, message: string): Promise<void> | void => {
    if (channel === 'pulpo:composer-changes') {
      const change = JSON.parse(message)
      return runSocketTaskAsync('composer.changed', () => broadcastComposer(change.userId, change.snapshot))
    } else if (channel === 'pulpo:admin-usage') {
      io.to('admin:usage').emit('admin.usage.upsert', JSON.parse(message))
    } else if (channel === 'pulpo:response-events') {
      const parsed = JSON.parse(message) as { responseId: string; _userId?: unknown; _chatId?: unknown }
      const embeddedOwner = typeof parsed._userId === 'string' && typeof parsed._chatId === 'string'
        ? { userId: parsed._userId, chatId: parsed._chatId }
        : undefined
      if (embeddedOwner) {
        delete parsed._userId
        delete parsed._chatId
        io.to(`response:${parsed.responseId}`).to(`chat:${embeddedOwner.chatId}`).to(`user:${embeddedOwner.userId}`).emit('response.event', parsed as never)
      } else {
        return runSocketTaskAsync('response.event', async () => {
          const owner = await ownerFor(parsed.responseId)
          let rooms = io.to(`response:${parsed.responseId}`)
          if (owner) rooms = rooms.to(`chat:${owner.chatId}`).to(`user:${owner.userId}`)
          rooms.emit('response.event', parsed as never)
        })
      }
    } else if (channel === 'pulpo:response-snapshots') {
      const parsed = JSON.parse(message) as ResponseSnapshot & { _userId?: unknown; _chatId?: unknown }
      const embeddedOwner = typeof parsed._userId === 'string' && typeof parsed._chatId === 'string'
        ? { userId: parsed._userId, chatId: parsed._chatId }
        : undefined
      if (embeddedOwner) {
        delete parsed._userId
        delete parsed._chatId
        io.to(`response:${parsed.responseId}`).to(`chat:${embeddedOwner.chatId}`).to(`user:${embeddedOwner.userId}`).emit('response.snapshot', parsed)
        if (parsed.status === 'completed') {
          io.to(`user:${embeddedOwner.userId}`).emit('response.completed', {
            responseId: parsed.responseId, chatId: embeddedOwner.chatId, preview: snapshotPreview(parsed),
          })
        }
      } else {
        return runSocketTaskAsync('response.snapshot', async () => {
          const owner = await ownerFor(parsed.responseId)
          let rooms = io.to(`response:${parsed.responseId}`)
          if (owner) rooms = rooms.to(`chat:${owner.chatId}`).to(`user:${owner.userId}`)
          rooms.emit('response.snapshot', parsed)
          if (owner && parsed.status === 'completed') {
            io.to(`user:${owner.userId}`).emit('response.completed', {
              responseId: parsed.responseId, chatId: owner.chatId, preview: snapshotPreview(parsed),
            })
          }
        })
      }
    } else if (channel === 'pulpo:state-changes') {
      const change = JSON.parse(message) as {
        userId: string
        revision: number
        chatId?: string
        scopes?: StateInvalidationScope[]
      }
      composerEnabledFor.invalidate(change.userId)
      io.to(`user:${change.userId}`).emit('account.revision', {
        revision: change.revision,
        ...(change.scopes?.length ? { scopes: change.scopes } : {}),
      })
      if (change.chatId) io.to(`user:${change.userId}`).to(`chat:${change.chatId}`).emit('chat.changed', { chatId: change.chatId, revision: change.revision })
      if (change.chatId) {
        return accessComposer(change.userId, change.chatId)
          .then((result) => { if (result.ok) return broadcastComposer(change.userId, result.snapshot) })
          .catch(() => undefined)
      }
    }
  }

  // Local-only channels stay on Redis Pub/Sub so every API instance serves its directly connected sockets.
  await subscriber.subscribe(
    'pulpo:chat-started',
    'pulpo:session-revocations',
    APPLICATION_SETTINGS_INVALIDATION_CHANNEL,
    DOC_CLOSED_CHANNEL,
    DOC_UPDATE_CHANNEL,
    COMPUTER_REQUESTS_CHANNEL,
    PHONE_REQUESTS_CHANNEL,
  )
  subscriber.on('message', (channel: string, message: string) => {
    if (channel === 'pulpo:chat-started') {
      const event = JSON.parse(message) as ChatStartedEvent & { userId: string }
      const rooms = typeof io.of === 'function' ? io.of('/').adapter?.rooms : undefined
      if (rooms && !rooms.get(`composer:${event.userId}`)?.size) return
      runSocketTask('chat.started', async () => {
        if (await composerEnabledFor(event.userId)) {
          // Every instance subscribes to this Redis channel. Local delivery
          // bypasses the adapter's durable stream and connection recovery replay.
          io.to(`composer:${event.userId}`).local.volatile.emit('chat.started', { chatId: event.chatId, responseId: event.responseId })
        }
      })
    } else if (channel === DOC_CLOSED_CHANNEL) {
      closeDocsLocally(io, JSON.parse(message))
    } else if (channel === DOC_UPDATE_CHANNEL) {
      relayDocUpdateLocally(io, JSON.parse(message))
    } else if (channel === COMPUTER_REQUESTS_CHANNEL) {
      const parsed = computerRequestMessageSchema.safeParse(JSON.parse(message))
      // Every instance subscribes; each delivers to its own sockets in the session's room.
      if (parsed.success) io.to(computerRoom(parsed.data.userId, parsed.data.request.sessionId)).local.emit('computer.request', parsed.data.request)
    } else if (channel === PHONE_REQUESTS_CHANNEL) {
      const parsed = phoneRequestMessageSchema.safeParse(JSON.parse(message))
      // Local delivery bypasses the durable stream and connection recovery replay.
      if (parsed.success) io.to(phoneRoom(parsed.data.userId, parsed.data.request.sessionId)).local.emit('phone.request', parsed.data.request)
    } else if (channel === APPLICATION_SETTINGS_INVALIDATION_CHANNEL) {
      handleApplicationSettingInvalidationMessage(message)
    } else if (channel === 'pulpo:session-revocations') {
      const event = JSON.parse(message) as { userId: string }
      const room = io.of('/').adapter.rooms.get(`session-actor:${event.userId}`)
      for (const socketId of room ?? []) {
        // Closing the transport is reconnectable. The preserved session succeeds;
        // sockets using one of the deleted sessions fail the authentication middleware.
        io.of('/').sockets.get(socketId)?.conn.close()
      }
    } else {
      void handleClusterFanout(channel, message)
    }
  })

  // Cluster-wide recoverable broadcasts use a single Redis Stream Consumer Group so exactly ONE
  // API instance calls io.to(...).emit(...) into @socket.io/redis-streams-adapter.
  const fanoutReader = createRedis()
  let closed = false
  let fanoutConsumerName: string | undefined
  if (typeof fanoutReader.xreadgroup === 'function' && typeof fanoutReader.xgroup === 'function') {
    const consumerName = `api:${process.pid}:${newId()}`
    fanoutConsumerName = consumerName
    const ensureGroup = async () => {
      try {
        await fanoutReader.xgroup('CREATE', REALTIME_FANOUT_STREAM, REALTIME_FANOUT_GROUP, '$', 'MKSTREAM')
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error
      }
    }
    const dispatchEntries = async (entries: Array<[string, string[]]>) => {
      if (!entries.length) return
      const ackIds: string[] = []
      const inFlight: Promise<void>[] = []
      for (const [entryId, fields] of entries) {
        ackIds.push(entryId)
        let channel: string | undefined
        let payload: string | undefined
        for (let index = 0; index < fields.length; index += 2) {
          if (fields[index] === 'channel') channel = fields[index + 1]
          else if (fields[index] === 'payload') payload = fields[index + 1]
        }
        if (channel && payload !== undefined) {
          try {
            const pending = handleClusterFanout(channel, payload)
            if (pending) inFlight.push(pending)
          } catch (error) {
            console.error('[realtime] fanout dispatch failed', error)
          }
        }
      }
      if (inFlight.length) await Promise.allSettled(inFlight)
      if (ackIds.length && !closed) {
        await fanoutReader.xack(REALTIME_FANOUT_STREAM, REALTIME_FANOUT_GROUP, ...ackIds)
      }
    }
    const reclaimStaleEntries = async () => {
      if (typeof fanoutReader.xautoclaim !== 'function') return
      let cursor = '0-0'
      for (let page = 0; page < 5 && !closed; page += 1) {
        const claimed = await fanoutReader.xautoclaim(
          REALTIME_FANOUT_STREAM,
          REALTIME_FANOUT_GROUP,
          consumerName,
          5_000,
          cursor,
          'COUNT',
          128,
        ) as [string, Array<[string, string[]]>]
        const nextCursor = claimed?.[0] ?? '0-0'
        const entries = claimed?.[1] ?? []
        if (entries.length) await dispatchEntries(entries)
        if (nextCursor === '0-0' || entries.length === 0) break
        cursor = nextCursor
      }
    }
    await ensureGroup()
    void (async () => {
      let lastAutoclaimAt = Date.now()
      while (!closed) {
        try {
          const streams = await fanoutReader.xreadgroup(
            'GROUP',
            REALTIME_FANOUT_GROUP,
            consumerName,
            'COUNT',
            128,
            'BLOCK',
            1_000,
            'STREAMS',
            REALTIME_FANOUT_STREAM,
            '>',
          ) as Array<[string, Array<[string, string[]]>]> | null
          if (streams) {
            for (const [, entries] of streams) await dispatchEntries(entries)
          }
          if (!closed && Date.now() - lastAutoclaimAt >= 5_000) {
            lastAutoclaimAt = Date.now()
            await reclaimStaleEntries()
          }
        } catch (error) {
          if (closed) break
          if (error instanceof Error && error.message.includes('NOGROUP')) {
            await ensureGroup().catch(() => undefined)
            continue
          }
          console.error('[realtime] fanout stream read failed', error)
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
      }
    })()
  }

  httpServer.once('close', () => {
    closed = true
    adapterRedis.disconnect()
    subscriber.disconnect()
    fanoutReader.disconnect()
    if (fanoutConsumerName) {
      const cleanup = createRedis()
      if (typeof cleanup.on === 'function') cleanup.on('error', () => undefined)
      if (typeof cleanup.xgroup === 'function') {
        void cleanup.xgroup('DELCONSUMER', REALTIME_FANOUT_STREAM, REALTIME_FANOUT_GROUP, fanoutConsumerName)
          .catch(() => undefined)
          .finally(() => cleanup.disconnect())
      } else {
        cleanup.disconnect()
      }
    }
  })
  return io
}
