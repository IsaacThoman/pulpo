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

import { authenticateApplicationRequest } from './search-routes.js'
import {
  authenticateSessionToken,
  bearerSessionToken,
  billingUserForRequest,
  destroyNativeSession,
  destroySession,
  requireAdmin,
  requestSessionToken,
  requireUser,
  revokeOtherSessionsById,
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
      lastSeenAt: new Date(),
      latestIpAddress: null,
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

describe('session authentication and lastSeenAt throttling', () => {
  const token = 't'.repeat(43)

  it.each(['pulpo', 'search'] as const)('rejects a revoked or blocked %s session on the next request', async (scope) => {
    mocks.selectLimit
      .mockResolvedValueOnce([makeDbRow()])
      .mockResolvedValueOnce([makeDbRow({ blocked: true })])
      .mockResolvedValueOnce([makeDbRow()])
      .mockResolvedValueOnce([])
    const authenticate = () => authenticateSessionToken(token, null, scope, { skipLastSeen: true })
    expect((await authenticate())?.id).toBe('user-1')
    expect(await authenticate()).toBeNull()
    expect((await authenticate())?.id).toBe('user-1')
    expect(await authenticate()).toBeNull()
    expect(mocks.updateWhere).not.toHaveBeenCalled()
  })

  it('checks administrator privileges again without relying on a local revocation event', async () => {
    const admin = makeDbRow()
    admin.user.role = 'admin'
    mocks.selectLimit.mockResolvedValueOnce([admin]).mockResolvedValueOnce([makeDbRow()])
    const first = await authenticateSessionToken(token)
    expect(requireAdmin({ user: first } as FastifyRequest).id).toBe('user-1')
    const next = await authenticateSessionToken(token)
    expect(() => requireAdmin({ user: next } as FastifyRequest)).toThrow('Administrator access required')
  })

  it('does not let an earlier in-flight lookup authenticate a later request', async () => {
    let resolveDb!: (rows: unknown[]) => void
    mocks.selectLimit.mockImplementationOnce(() => new Promise(resolve => { resolveDb = resolve }))
    const first = authenticateSessionToken(token)
    const next = authenticateSessionToken(token)
    resolveDb([makeDbRow()])
    expect((await first)?.id).toBe('user-1')
    expect(await next).toBeNull()
    expect(await authenticateSessionToken(token)).toBeNull()
  })

  it('throttles background activity writes for five minutes and records IP changes immediately', async () => {
    vi.useFakeTimers()
    const row = makeDbRow({ sessionId: 's-activity' })
    mocks.selectLimit.mockResolvedValue([row])
    const authenticate = (ip?: string) => authenticateSessionToken(token, ip, 'search')
    await authenticate()
    expect(mocks.updateWhere).not.toHaveBeenCalled()
    vi.advanceTimersByTime(300_001)
    mocks.updateWhere.mockImplementationOnce(() => new Promise(() => {}))
    expect((await authenticate())?.id).toBe('user-1')
    vi.advanceTimersByTime(60_000)
    await authenticate()
    expect(mocks.updateWhere).toHaveBeenCalledTimes(1)
    await authenticate('198.51.100.2')
    expect(mocks.updateSet).toHaveBeenLastCalledWith(expect.objectContaining({ latestIpAddress: '198.51.100.2' }))
    expect(mocks.updateWhere).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(300_001)
    await authenticate()
    expect(mocks.updateWhere).toHaveBeenCalledTimes(3)
  })

  it('deletes browser and native sessions and publishes revocation when signing out other devices', async () => {
    const reply = { clearCookie: vi.fn() } as unknown as FastifyReply
    await destroySession(request(token) as FastifyRequest, reply)
    expect(reply.clearCookie).toHaveBeenCalledWith('pulpo_session', { path: '/' })
    await destroyNativeSession(request(undefined, `Bearer ${token}`) as FastifyRequest)
    await revokeOtherSessionsById('user-1', 's-keep')
    expect(mocks.deleteWhere).toHaveBeenCalledTimes(3)
    expect(mocks.publishRevocation).toHaveBeenCalledWith('user-1')
  })

  it('rejects queued writes after a browser session switch, even before the client notices', async () => {
    const queued = {
      ...request(token), routeOptions: { url: '/api/chats/start' },
      headers: { 'x-pulpo-outbox-user': 'user-1' },
      raw: { headers: {}, socket: { remoteAddress: '198.51.100.10' } },
    } as unknown as FastifyRequest
    mocks.selectLimit.mockResolvedValueOnce([makeDbRow()]).mockResolvedValueOnce([makeDbRow({ userId: 'user-2' })])
    await expect(authenticateApplicationRequest(queued)).resolves.toMatchObject({ id: 'user-1' })
    await expect(authenticateApplicationRequest(queued)).rejects.toMatchObject({ code: 'outbox_account_changed' })
  })

  it('skips lastSeenAt writes in authenticateApplicationRequest for favicon and suggest routes', async () => {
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
    expect(mocks.selectLimit).toHaveBeenCalledTimes(2)

    // Regular search route triggers lastSeenAt update
    expect((await authenticateApplicationRequest(makeSearchRequest('/api/search/query')))?.id).toBe('user-1')
    expect(mocks.updateWhere).toHaveBeenCalledTimes(1)
  })
})
