import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FastifyReply, FastifyRequest } from 'fastify'

const mocks = vi.hoisted(() => ({
  selectLimit: vi.fn(),
  updateSet: vi.fn(),
  updateWhere: vi.fn(),
  deleteWhere: vi.fn(),
  publishRevocation: vi.fn(),
}))

vi.mock('../config.js', () => ({
  getConfig: () => ({
    SESSION_COOKIE_NAME: 'pulpo_session',
    PUBLIC_URL: 'https://pulpo.example.com',
    SEARCH_PUBLIC_URL: 'https://search.example.com',
    PULPO_CLIENT_IP_MODE: 'direct',
    PULPO_TRUSTED_PROXY_CIDRS: '',
    COOKIE_SECURE: true,
    SESSION_TTL_DAYS: 30,
  }),
}))

vi.mock('../database/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: () => ({
            limit: mocks.selectLimit,
          }),
        }),
      }),
    }),
    update: () => ({
      set: (values: unknown) => {
        mocks.updateSet(values)
        return { where: mocks.updateWhere }
      },
    }),
    delete: () => ({
      where: mocks.deleteWhere,
    }),
  },
}))

vi.mock('../responses/events.js', () => ({
  publishSessionRevocation: mocks.publishRevocation,
}))

import { hashToken } from '../lib/crypto.js'
import { authenticateApplicationRequest } from './search-routes.js'
import {
  authenticateSessionToken,
  bearerSessionToken,
  billingUserForRequest,
  destroyNativeSession,
  destroySession,
  invalidateSessionCache,
  invalidateUserSessionCache,
  requestSessionToken,
  requireUser,
  revokeOtherSessionsById,
  setSessionCacheEnabledForTests,
} from './service.js'

function request(cookie?: string, authorization?: string) {
  return {
    cookies: cookie ? { pulpo_session: cookie } : {},
    headers: { authorization },
  } as Pick<FastifyRequest, 'cookies' | 'headers'>
}

function makeDbRow(overrides?: {
  sessionId?: string
  userId?: string
  expiresAt?: Date
  blocked?: boolean
}) {
  return {
    session: {
      id: overrides?.sessionId ?? 'session-1',
      userId: overrides?.userId ?? 'user-1',
      expiresAt: overrides?.expiresAt ?? new Date(Date.now() + 3_600_000),
    },
    user: {
      id: overrides?.userId ?? 'user-1',
      email: 'user@example.com',
      name: 'User',
      username: 'user',
      avatarObjectKey: null,
      avatarVersion: 0,
      profileColor: null,
      usageVisibility: 'all',
      role: 'user',
      balanceMicros: 0,
      storageLimitBytes: 0,
      blocked: overrides?.blocked ?? false,
      stateRevision: 1,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.selectLimit.mockResolvedValue([])
  mocks.updateWhere.mockResolvedValue(undefined)
  mocks.deleteWhere.mockResolvedValue(undefined)
  mocks.publishRevocation.mockResolvedValue(undefined)
})

afterEach(() => {
  setSessionCacheEnabledForTests(null)
  vi.useRealTimers()
})

describe('session transports', () => {
  const bearer = 'b'.repeat(43)
  const cookie = 'c'.repeat(43)

  it('accepts a strict native bearer token', () => {
    expect(bearerSessionToken(`Bearer ${bearer}`)).toBe(bearer)
    expect(bearerSessionToken(`Basic ${bearer}`)).toBeUndefined()
    expect(bearerSessionToken(`bearer ${bearer}`)).toBeUndefined()
    expect(bearerSessionToken('Bearer short')).toBeUndefined()
  })

  it('uses browser cookies before authorization headers', () => {
    expect(requestSessionToken(request(cookie, `Bearer ${bearer}`))).toBe(cookie)
    expect(requestSessionToken(request(undefined, `Bearer ${bearer}`))).toBe(bearer)
  })
})

describe('administrator chat identity', () => {
  it('uses the owner for content authorization and the administrator for billing', () => {
    const owner = { id: 'owner', role: 'user', blocked: true }
    const actor = { id: 'admin', role: 'admin', blocked: false }
    const scoped = {
      user: owner,
      adminChatAccess: {
        accessId: 'access', actorUser: actor, ownerUser: owner, chatId: 'chat', expiresAt: new Date().toISOString(),
      },
    } as unknown as FastifyRequest

    expect(requireUser(scoped).id).toBe(owner.id)
    expect(billingUserForRequest(scoped).id).toBe(actor.id)
  })
})

describe('session authentication cache and lastSeenAt throttling', () => {
  const token = 't'.repeat(43)

  it('caches authenticated sessions for 30s, coalesces concurrent reads, scopes by pulpo/search, and respects session.expiresAt', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    setSessionCacheEnabledForTests(true)

    let resolveDb!: (rows: unknown[]) => void
    mocks.selectLimit.mockImplementationOnce(() => new Promise(resolve => { resolveDb = resolve }))

    // Concurrent cold-cache lookups coalesce into 1 DB select
    const [p1, p2, p3] = [
      authenticateSessionToken(token, '198.51.100.1', 'search', { skipLastSeen: true }),
      authenticateSessionToken(token, '198.51.100.1', 'search', { skipLastSeen: true }),
      authenticateSessionToken(token, '198.51.100.1', 'search', { skipLastSeen: true }),
    ]
    expect(mocks.selectLimit).toHaveBeenCalledTimes(1)
    resolveDb([makeDbRow({ expiresAt: new Date(Date.now() + 60_000) })])
    const users = await Promise.all([p1, p2, p3])
    expect(users.map(u => u?.id)).toEqual(['user-1', 'user-1', 'user-1'])
    expect(mocks.updateWhere).not.toHaveBeenCalled()

    // Cached hit within 30s does not query DB
    expect((await authenticateSessionToken(token, '198.51.100.1', 'search', { skipLastSeen: true }))?.id).toBe('user-1')
    expect(mocks.selectLimit).toHaveBeenCalledTimes(1)

    // Different scope ('pulpo') does not share 'search' cache key
    mocks.selectLimit.mockResolvedValueOnce([])
    expect(await authenticateSessionToken(token, '198.51.100.1', 'pulpo')).toBeNull()
    expect(mocks.selectLimit).toHaveBeenCalledTimes(2)

    // Advancing past 30s TTL forces a fresh DB read, capped at session.expiresAt (5s left)
    vi.advanceTimersByTime(30_001)
    mocks.selectLimit.mockResolvedValueOnce([makeDbRow({ expiresAt: new Date(Date.now() + 5_000) })])
    expect((await authenticateSessionToken(token, '198.51.100.1', 'search', { skipLastSeen: true }))?.id).toBe('user-1')
    expect(mocks.selectLimit).toHaveBeenCalledTimes(3)

    // After 5s (session.expiresAt), cache entry expires even though < 30s TTL
    vi.advanceTimersByTime(5_001)
    mocks.selectLimit.mockResolvedValueOnce([])
    expect(await authenticateSessionToken(token, '198.51.100.1', 'search', { skipLastSeen: true })).toBeNull()
    expect(mocks.selectLimit).toHaveBeenCalledTimes(4)
  })

  it('throttles lastSeenAt writes to once per 5 minutes unless IP changes, and executes asynchronously', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    setSessionCacheEnabledForTests(true)

    mocks.selectLimit.mockResolvedValue([makeDbRow()])
    // Even if DB update never resolves (or fails), authenticateSessionToken resolves immediately
    mocks.updateWhere.mockImplementationOnce(() => new Promise(() => {}))

    const first = await authenticateSessionToken(token, '198.51.100.1', 'search')
    expect(first?.id).toBe('user-1')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(1)
    expect(mocks.updateSet).toHaveBeenLastCalledWith(expect.objectContaining({ latestIpAddress: '198.51.100.1' }))

    // Same IP within 5 minutes -> skipped
    vi.advanceTimersByTime(10_000)
    await authenticateSessionToken(token, '198.51.100.1', 'search')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(1)

    // Changed IP within 5 minutes -> updates immediately (and swallows rejection)
    mocks.updateWhere.mockRejectedValueOnce(new Error('lock timeout'))
    await authenticateSessionToken(token, '198.51.100.2', 'search')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(2)
    expect(mocks.updateSet).toHaveBeenLastCalledWith(expect.objectContaining({ latestIpAddress: '198.51.100.2' }))

    // Same new IP within 5 minutes -> skipped
    vi.advanceTimersByTime(60_000)
    await authenticateSessionToken(token, '198.51.100.2', 'search')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(2)

    // After 5 minutes -> updates again
    vi.advanceTimersByTime(5 * 60_000)
    mocks.updateWhere.mockResolvedValueOnce(undefined)
    await authenticateSessionToken(token, '198.51.100.2', 'search')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(3)
  })

  it('invalidates cached sessions on explicit invalidation, logout, and revocation', async () => {
    setSessionCacheEnabledForTests(true)
    const tokenA = 'a'.repeat(43)
    const tokenB = 'b'.repeat(43)

    mocks.selectLimit.mockResolvedValueOnce([makeDbRow({ sessionId: 's-a', userId: 'user-1' })])
    expect((await authenticateSessionToken(tokenA, null, 'pulpo', { skipLastSeen: true }))?.id).toBe('user-1')
    expect(mocks.selectLimit).toHaveBeenCalledTimes(1)

    // invalidateSessionCache(tokenHash) evicts that token
    invalidateSessionCache(hashToken(tokenA))
    mocks.selectLimit.mockResolvedValueOnce([makeDbRow({ sessionId: 's-a', userId: 'user-1' })])
    await authenticateSessionToken(tokenA, null, 'pulpo', { skipLastSeen: true })
    expect(mocks.selectLimit).toHaveBeenCalledTimes(2)

    // destroySession evicts cookie token
    const reply = { clearCookie: vi.fn() } as unknown as FastifyReply
    await destroySession({ cookies: { pulpo_session: tokenA } } as unknown as FastifyRequest, reply)
    mocks.selectLimit.mockResolvedValueOnce([])
    expect(await authenticateSessionToken(tokenA, null, 'pulpo', { skipLastSeen: true })).toBeNull()
    expect(mocks.selectLimit).toHaveBeenCalledTimes(3)

    // destroyNativeSession evicts bearer token
    mocks.selectLimit.mockResolvedValueOnce([makeDbRow({ sessionId: 's-b', userId: 'user-1' })])
    await authenticateSessionToken(tokenB, null, 'pulpo', { skipLastSeen: true })
    await destroyNativeSession({ headers: { authorization: `Bearer ${tokenB}` } } as unknown as FastifyRequest)
    mocks.selectLimit.mockResolvedValueOnce([])
    expect(await authenticateSessionToken(tokenB, null, 'pulpo', { skipLastSeen: true })).toBeNull()
    expect(mocks.selectLimit).toHaveBeenCalledTimes(5)

    // revokeOtherSessionsById / invalidateUserSessionCache evicts all sessions for that user
    mocks.selectLimit
      .mockResolvedValueOnce([makeDbRow({ sessionId: 's-a', userId: 'user-1' })])
      .mockResolvedValueOnce([makeDbRow({ sessionId: 's-other', userId: 'user-2' })])
    await authenticateSessionToken(tokenA, null, 'search', { skipLastSeen: true })
    await authenticateSessionToken(tokenB, null, 'search', { skipLastSeen: true })
    await revokeOtherSessionsById('user-1', 's-keep')
    invalidateUserSessionCache('user-1')

    // user-2 stays cached, user-1 re-queries DB
    expect((await authenticateSessionToken(tokenB, null, 'search', { skipLastSeen: true }))?.id).toBe('user-2')
    expect(mocks.selectLimit).toHaveBeenCalledTimes(7)
    mocks.selectLimit.mockResolvedValueOnce([])
    expect(await authenticateSessionToken(tokenA, null, 'search', { skipLastSeen: true })).toBeNull()
    expect(mocks.selectLimit).toHaveBeenCalledTimes(8)
  })

  it('skips lastSeenAt writes in authenticateApplicationRequest for favicon and suggest routes', async () => {
    setSessionCacheEnabledForTests(true)
    const searchToken = 's'.repeat(43)
    const cookieName = '__Host-pulpo_session_search'
    const makeSearchRequest = (url: string) => ({
      routeOptions: { url },
      method: 'GET',
      headers: { host: 'search.example.com' },
      cookies: { [cookieName]: searchToken },
      raw: { headers: {}, socket: { remoteAddress: '198.51.100.10' } },
    }) as unknown as FastifyRequest

    mocks.selectLimit.mockResolvedValue([makeDbRow({ sessionId: 's-search' })])

    expect((await authenticateApplicationRequest(makeSearchRequest('/api/search/favicon/:host')))?.id).toBe('user-1')
    expect((await authenticateApplicationRequest(makeSearchRequest('/api/search/suggest')))?.id).toBe('user-1')
    expect(mocks.updateWhere).not.toHaveBeenCalled()
    expect(mocks.selectLimit).toHaveBeenCalledTimes(1)

    // Regular search route triggers lastSeenAt update
    expect((await authenticateApplicationRequest(makeSearchRequest('/api/search/query')))?.id).toBe('user-1')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(1)
  })
})
