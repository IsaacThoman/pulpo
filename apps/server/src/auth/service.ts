import argon2 from 'argon2'
import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, gt, isNull, ne, or } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { NativeDevice, User } from '@pulpo/contracts'
import { resolveClientIp } from '../lib/client-ip.js'
import { db } from '../database/client.js'
import { sessions, users } from '../database/schema.js'
import { getConfig } from '../config.js'
import { hashToken, randomToken } from '../lib/crypto.js'
import { newId } from '../lib/ids.js'
import { forbidden, unauthorized } from '../lib/errors.js'
import { publishSessionRevocation } from '../responses/events.js'
import { profileAvatarUrl } from '../profile/service.js'

export interface AuthenticatedUser extends User {}

export interface AdminChatAccessContext {
  accessId: string
  actorUser: AuthenticatedUser
  ownerUser: AuthenticatedUser
  chatId: string
  expiresAt: string
}

export interface AuthenticateSessionOptions {
  skipLastSeen?: boolean
}

const internalAuthenticatedUser = new AsyncLocalStorage<AuthenticatedUser>()

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthenticatedUser | null
    adminChatAccess: AdminChatAccessContext | null
    apiKeyId: string | null
    rawBody: string | null
    requestReceivedAt: Date | null
  }
}

function serializeUser(row: typeof users.$inferSelect): AuthenticatedUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    username: row.username,
    avatarUrl: profileAvatarUrl(row),
    profileColor: row.profileColor,
    usageVisibility: row.usageVisibility,
    role: row.role,
    balanceMicros: row.balanceMicros,
    storageLimitBytes: row.storageLimitBytes,
    blocked: row.blocked,
    stateRevision: row.stateRevision,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function createPasswordHash(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 })
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password)
  } catch {
    return false
  }
}

export async function createSession(
  userId: string,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const config = getConfig()
  const { token, session } = newSessionCredentials(userId, request)
  await db.insert(sessions).values({ ...session, appType: 'web' })
  reply.setCookie(config.SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    path: '/',
    expires: session.expiresAt,
  })
}

export function newSessionCredentials(userId: string, request: FastifyRequest) {
  const config = getConfig()
  const token = randomToken()
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_DAYS * 86_400_000)
  const ip = resolveClientIp(request.raw, config)
  return { token, session: {
    id: newId(),
    userId,
    tokenHash: hashToken(token),
    expiresAt,
    userAgent: request.headers['user-agent'],
    ipAddress: ip,
    latestIpAddress: ip,
  } }
}

export interface NativeSessionResult {
  token: string
  expiresAt: string
}

export async function createNativeSession(
  userId: string,
  deviceLabel: string,
  request: FastifyRequest,
  device: Pick<NativeDevice, 'appType' | 'platform'> = {},
): Promise<NativeSessionResult> {
  const { token, session } = newSessionCredentials(userId, request)
  await db.insert(sessions).values({
    ...session,
    deviceLabel,
    appType: device.appType ?? null,
    platform: device.platform ?? null,
  })
  return { token, expiresAt: session.expiresAt.toISOString() }
}

export function bearerSessionToken(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined
  const match = /^Bearer ([A-Za-z0-9_-]{32,})$/.exec(authorization)
  return match?.[1]
}

export function requestSessionToken(request: Pick<FastifyRequest, 'cookies' | 'headers'>): string | undefined {
  const cookieToken = request.cookies[getConfig().SESSION_COOKIE_NAME]
  return cookieToken ?? bearerSessionToken(request.headers.authorization)
}

export function pulpoSessionFilter() {
  return or(isNull(sessions.appType), ne(sessions.appType, 'search'))
}

export async function destroySession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const config = getConfig()
  const token = request.cookies[config.SESSION_COOKIE_NAME]
  if (token) {
    const tokenHash = hashToken(token)
    await db.delete(sessions).where(and(eq(sessions.tokenHash, tokenHash), pulpoSessionFilter()))
  }
  reply.clearCookie(config.SESSION_COOKIE_NAME, { path: '/' })
}

export async function destroyNativeSession(request: FastifyRequest): Promise<void> {
  const token = bearerSessionToken(request.headers.authorization)
  if (token) {
    const tokenHash = hashToken(token)
    await db.delete(sessions).where(and(eq(sessions.tokenHash, tokenHash), pulpoSessionFilter()))
  }
}

export async function revokeOtherSessions(request: FastifyRequest, userId: string): Promise<void> {
  await revokeOtherSessionsById(userId, await currentSessionId(request, userId))
}

export async function currentSessionId(request: FastifyRequest, userId: string): Promise<string> {
  const token = requestSessionToken(request)
  if (!token) throw unauthorized()
  const [current] = await db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.userId, userId),
    eq(sessions.tokenHash, hashToken(token)),
    gt(sessions.expiresAt, new Date()),
    pulpoSessionFilter(),
  )).limit(1)
  if (!current) throw unauthorized()
  return current.id
}

export async function revokeOtherSessionsById(userId: string, currentSessionId: string): Promise<void> {
  await db.delete(sessions).where(and(
    eq(sessions.userId, userId),
    ne(sessions.id, currentSessionId),
  ))
  await publishSessionRevocation(userId)
}

export async function authenticateSession(request: FastifyRequest): Promise<AuthenticatedUser | null> {
  const internal = internalAuthenticatedUser.getStore()
  if (internal) return internal
  return authenticateSessionToken(requestSessionToken(request), resolveClientIp(request.raw, getConfig()))
}

export function runWithAuthenticatedUser<T>(user: AuthenticatedUser, operation: () => T): T {
  return internalAuthenticatedUser.run(user, operation)
}

const SESSION_LAST_SEEN_THROTTLE_MS = 5 * 60_000
const SESSION_TOUCH_CACHE_MAX = 10_000
const recentSessionTouches = new Map<string, number>()

function recordSessionTouch(sessionId: string, nowMs: number): void {
  if (recentSessionTouches.size >= SESSION_TOUCH_CACHE_MAX) {
    const oldestKey = recentSessionTouches.keys().next().value
    if (oldestKey !== undefined) recentSessionTouches.delete(oldestKey)
  }
  recentSessionTouches.set(sessionId, nowMs)
}

export async function authenticateSessionToken(
  token: string | undefined,
  ip?: string | null,
  scope: 'pulpo' | 'search' = 'pulpo',
  options?: AuthenticateSessionOptions,
): Promise<AuthenticatedUser | null> {
  if (!token) return null
  const tokenHash = hashToken(token)
  const now = Date.now()

  // Every API instance must see committed revocations and role changes on the
  // next request, even if it missed a socket revocation notification.
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(
      eq(sessions.tokenHash, tokenHash),
      gt(sessions.expiresAt, new Date(now)),
      scope === 'search' ? eq(sessions.appType, 'search') : pulpoSessionFilter(),
    ))
    .limit(1)
  if (!row || row.user.blocked) return null
  if (!options?.skipLastSeen) {
    const nowMs = Date.now()
    const ipChanged = Boolean(ip && ip !== row.session.latestIpAddress)
    if (ipChanged) {
      recordSessionTouch(row.session.id, nowMs)
      await db.update(sessions).set({
        lastSeenAt: new Date(nowMs),
        latestIpAddress: ip,
      }).where(eq(sessions.id, row.session.id))
    } else {
      const lastTouchedMs = Math.max(
        row.session.lastSeenAt.getTime(),
        recentSessionTouches.get(row.session.id) ?? 0,
      )
      if (nowMs - lastTouchedMs > SESSION_LAST_SEEN_THROTTLE_MS) {
        recordSessionTouch(row.session.id, nowMs)
        void db.update(sessions).set({ lastSeenAt: new Date(nowMs) }).where(eq(sessions.id, row.session.id)).catch((error) => {
          console.warn('[auth] failed to update session lastSeenAt', error)
        })
      }
    }
  }
  return serializeUser(row.user)
}

export function requireUser(request: FastifyRequest): AuthenticatedUser {
  if (!request.user) throw unauthorized()
  if (request.adminChatAccess) return request.user
  if (request.user.role === 'pending') throw forbidden('Your account is pending approval')
  if (request.user.blocked) throw forbidden('Your account is blocked')
  return request.user
}

export function billingUserForRequest(request: FastifyRequest): AuthenticatedUser {
  return request.adminChatAccess?.actorUser ?? requireUser(request)
}

export function requireAdmin(request: FastifyRequest): AuthenticatedUser {
  const user = requireUser(request)
  if (user.role !== 'admin') throw forbidden('Administrator access required')
  return user
}

export { serializeUser }
