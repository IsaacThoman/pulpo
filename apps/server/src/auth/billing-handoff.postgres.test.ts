import { randomUUID } from 'node:crypto'
import cookie from '@fastify/cookie'
import { BILLING_HANDOFF_PATH, MAX_SIGNED_IN_ACCOUNTS } from '@pulpo/contracts'
import { eq, sql } from 'drizzle-orm'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'

const mocks = vi.hoisted(() => ({ billingEnabled: true }))

vi.mock('../config.js', async (original) => {
  const config = await original<typeof import('../config.js')>()
  const parsed = config.parseConfig({ ...process.env, PUBLIC_URL: 'https://pulpo.test', SESSION_COOKIE_NAME: 'pulpo_session' })
  return { ...config, getConfig: () => ({ ...parsed, PULPO_BILLING_ENABLED: mocks.billingEnabled }) }
})

import { db, queryClient } from '../database/client.js'
import { billingHandoffCodes, sessions, users } from '../database/schema.js'
import { hashToken, randomToken } from '../lib/crypto.js'
import { AppError } from '../lib/errors.js'
import { registerAccountSwitchingRoutes } from './accounts.js'
import { BILLING_HANDOFF_TTL_MS, registerBillingHandoffRoutes } from './billing-handoff.js'
import { authenticateSession, requireUser } from './service.js'

const enabled = process.env.PULPO_BILLING_HANDOFF_POSTGRES_TEST === '1'
const origin = 'https://pulpo.test'
const mintUrl = '/api/mobile/billing/handoff'
const redeemUrl = '/api/auth/billing-handoff'

let app: FastifyInstance

async function buildApp() {
  const instance = Fastify()
  await instance.register(cookie)
  instance.decorateRequest('user', null)
  instance.addHook('onRequest', async (request) => { request.user = await authenticateSession(request) })
  instance.setErrorHandler((error, _request, reply) => reply
    .code(error instanceof AppError ? error.statusCode : error instanceof ZodError ? 400 : 500)
    .send({ code: error instanceof AppError ? error.code : undefined, message: error instanceof Error ? error.message : undefined }))
  instance.get('/api/test-account', async (request) => ({ id: requireUser(request).id }))
  await registerAccountSwitchingRoutes(instance)
  registerBillingHandoffRoutes(instance)
  return instance
}

function cookies(active?: string, others: string[] = []) {
  return [
    ...(active ? [`pulpo_session=${active}`] : []),
    ...(others.length ? [`pulpo_session_accounts=${others.join('.')}`] : []),
  ].join('; ')
}

function setCookies(response: { cookies: Array<{ name: string; value: string; expires?: Date }> }) {
  const byName = new Map(response.cookies.map((entry) => [entry.name, entry]))
  const read = (name: string) => {
    const entry = byName.get(name)
    if (!entry) return undefined
    return entry.expires && entry.expires.getTime() <= Date.now() ? '' : entry.value
  }
  return { active: read('pulpo_session'), others: read('pulpo_session_accounts') }
}

beforeAll(async () => { app = await buildApp() })
afterEach(() => { mocks.billingEnabled = true })
afterAll(async () => {
  await app?.close()
  await queryClient.end()
})

describe('billing handoff request checks', () => {

  it('hides both routes while billing is off', async () => {
    mocks.billingEnabled = false
    const mint = await app.inject({ method: 'POST', url: mintUrl, payload: {} })
    expect(mint.statusCode).toBe(404)
    const redeem = await app.inject({ method: 'POST', url: redeemUrl, headers: { origin }, payload: { code: randomToken() } })
    expect(redeem.statusCode).toBe(404)
  })

  it('requires a bearer session to mint a code', async () => {
    const response = await app.inject({ method: 'POST', url: mintUrl, payload: { destination: 'topup' } })
    expect(response.statusCode).toBe(401)
  })

  it('accepts redemptions only from the public origin', async () => {
    const payload = { code: randomToken() }
    expect((await app.inject({ method: 'POST', url: redeemUrl, payload })).statusCode).toBe(403)
    const crossOrigin = await app.inject({ method: 'POST', url: redeemUrl, headers: { origin: 'https://evil.test' }, payload })
    expect(crossOrigin.statusCode).toBe(403)
    expect(crossOrigin.json().code).toBe('origin_mismatch')
  })

  it('rejects malformed codes', async () => {
    const response = await app.inject({ method: 'POST', url: redeemUrl, headers: { origin }, payload: { code: 'short' } })
    expect(response.statusCode).toBe(400)
  })
})

describe.skipIf(!enabled)('billing handoff with PostgreSQL', () => {
  const userIds = Array.from({ length: MAX_SIGNED_IN_ACCOUNTS + 1 }, () => randomUUID())
  const [phoneId, otherId] = userIds as [string, string]

  async function session(userId: string, patch: Partial<typeof sessions.$inferInsert> = {}) {
    const id = randomUUID(), token = randomToken()
    await db.insert(sessions).values({ id, userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60_000), ...patch })
    return { id, token }
  }

  async function mint(token: string, payload: unknown = {}) {
    return app.inject({ method: 'POST', url: mintUrl, headers: { authorization: `Bearer ${token}` }, payload: payload as object })
  }

  async function mintCode(token: string, destination?: 'billing' | 'topup') {
    const response = await mint(token, destination ? { destination } : {})
    expect(response.statusCode).toBe(200)
    return new URL(response.json().url).hash.replace('#code=', '')
  }

  function redeem(code: string, cookie?: string) {
    return app.inject({ method: 'POST', url: redeemUrl, headers: { origin, ...(cookie ? { cookie } : {}) }, payload: { code } })
  }

  async function activeAccount(sessionCookie: string) {
    return (await app.inject({ url: '/api/test-account', headers: { cookie: sessionCookie } })).json().id as string
  }

  async function sessionCount(userId: string) {
    return (await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId))).length
  }

  let phone: { id: string; token: string }

  beforeAll(async () => {
    if (!process.env.DATABASE_URL || new URL(process.env.DATABASE_URL).pathname !== '/pulpo_billing_handoff_test') throw new Error('Use a disposable pulpo_billing_handoff_test database')
  })
  beforeEach(async () => {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local client_min_messages = warning`)
      await tx.execute(sql`truncate users cascade`)
    })
    for (const id of userIds) {
      await db.insert(users).values({ id, role: 'user', name: `Account ${id.slice(0, 4)}`, email: `${id}@example.test`, username: `u${id.replaceAll('-', '')}` })
    }
    phone = await session(phoneId, { appType: 'mobile', deviceLabel: 'iPhone', platform: 'ios' })
  })

  it.each([
    [undefined, 'billing'],
    ['billing', 'billing'],
    ['topup', 'topup'],
  ] as const)('mints a one-minute %s code in the URL fragment', async (destination, stored) => {
    const before = Date.now()
    const response = await mint(phone.token, destination ? { destination } : {})
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    const { url, expiresAt } = response.json()
    const parsed = new URL(url)
    expect(parsed.origin + parsed.pathname).toBe(`${origin}${BILLING_HANDOFF_PATH}`)
    expect(parsed.search).toBe('')
    expect(parsed.hash).toMatch(/^#code=[A-Za-z0-9_-]{43}$/)
    const code = parsed.hash.slice('#code='.length)
    const expires = Date.parse(expiresAt)
    expect(expires - before).toBeGreaterThanOrEqual(BILLING_HANDOFF_TTL_MS - 1_000)
    expect(expires - Date.now()).toBeLessThanOrEqual(BILLING_HANDOFF_TTL_MS)
    const [row] = await db.select().from(billingHandoffCodes).where(eq(billingHandoffCodes.tokenHash, hashToken(code)))
    expect(row).toMatchObject({ userId: phoneId, sourceSessionId: phone.id, destination: stored })
  })

  it('never stores the code itself and sweeps expired codes', async () => {
    await db.insert(billingHandoffCodes).values({
      tokenHash: hashToken(randomToken()), userId: phoneId, sourceSessionId: phone.id, destination: 'billing',
      expiresAt: new Date(Date.now() - 1_000),
    })
    const code = await mintCode(phone.token)
    const rows = await db.select().from(billingHandoffCodes)
    expect(rows.map((row) => row.tokenHash)).toEqual([hashToken(code)])
  })

  it('refuses browser cookies, other bearer tokens, pending users and unknown destinations', async () => {
    const browser = await session(phoneId, { appType: 'web' })
    expect((await app.inject({ method: 'POST', url: mintUrl, headers: { cookie: cookies(browser.token) }, payload: {} })).statusCode).toBe(401)
    expect((await mint(randomToken())).statusCode).toBe(401)
    expect((await mint(phone.token, { destination: 'settings' })).statusCode).toBe(400)
    await db.update(users).set({ role: 'pending' }).where(eq(users.id, phoneId))
    expect((await mint(phone.token)).statusCode).toBe(403)
    expect(await db.select().from(billingHandoffCodes)).toEqual([])
  })

  it('signs a fresh browser in once and redirects to the destination', async () => {
    const code = await mintCode(phone.token, 'topup')
    const response = await redeem(code)
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json()).toEqual({ redirectTo: '/billing?topup=1&from=ios' })
    const set = setCookies(response)
    expect(set.active).toBeTruthy()
    expect(set.others).toBe('')
    const sessionCookie = response.cookies.find((entry) => entry.name === 'pulpo_session')!
    expect(sessionCookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' })
    expect(await activeAccount(cookies(set.active))).toBe(phoneId)
    const [created] = await db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(set.active!)))
    expect(created).toMatchObject({ userId: phoneId, appType: 'web', deviceLabel: null })

    const replay = await redeem(code)
    expect(replay.statusCode).toBe(401)
    expect(replay.json().message).toBe('Invalid or expired handoff link')
    expect(await sessionCount(phoneId)).toBe(2)
  })

  it('redirects billing codes to the billing page', async () => {
    expect((await redeem(await mintCode(phone.token))).json()).toEqual({ redirectTo: '/billing?from=ios' })
  })

  it('lets only one of two concurrent redemptions through', async () => {
    const code = await mintCode(phone.token)
    const results = await Promise.all([redeem(code), redeem(code), redeem(code)])
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 401, 401])
    expect(await sessionCount(phoneId)).toBe(2)
  })

  it('rejects expired codes', async () => {
    const code = randomToken()
    await db.insert(billingHandoffCodes).values({
      tokenHash: hashToken(code), userId: phoneId, sourceSessionId: phone.id, destination: 'billing',
      expiresAt: new Date(Date.now() - 1),
    })
    expect((await redeem(code)).statusCode).toBe(401)
    expect(await sessionCount(phoneId)).toBe(1)
  })

  it('rejects codes whose app session expired or was revoked', async () => {
    const expiredCode = await mintCode(phone.token)
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(sessions.id, phone.id))
    expect((await redeem(expiredCode)).statusCode).toBe(401)

    const fresh = await session(phoneId, { appType: 'mobile' })
    const revokedCode = await mintCode(fresh.token)
    await db.delete(sessions).where(eq(sessions.id, fresh.id))
    expect((await redeem(revokedCode)).statusCode).toBe(401)
    expect(await db.select().from(billingHandoffCodes)).toEqual([])
    expect(await sessionCount(phoneId)).toBe(1)
  })

  it('rejects codes for blocked accounts and consumes them', async () => {
    const code = await mintCode(phone.token)
    await db.update(users).set({ blocked: true }).where(eq(users.id, phoneId))
    expect((await redeem(code)).statusCode).toBe(401)
    await db.update(users).set({ blocked: false }).where(eq(users.id, phoneId))
    expect((await redeem(code)).statusCode).toBe(401)
    expect(await sessionCount(phoneId)).toBe(1)
  })

  it('reuses the browser session when Safari already uses the account', async () => {
    const browser = await session(phoneId, { appType: 'web' })
    const other = await session(otherId, { appType: 'web' })
    const response = await redeem(await mintCode(phone.token), cookies(browser.token, [other.token]))
    expect(response.statusCode).toBe(200)
    expect(setCookies(response)).toEqual({ active: undefined, others: undefined })
    expect(await sessionCount(phoneId)).toBe(2)
  })

  it('switches to the account when Safari has it signed in but not active', async () => {
    const browser = await session(phoneId, { appType: 'web' })
    const other = await session(otherId, { appType: 'web' })
    const response = await redeem(await mintCode(phone.token), cookies(other.token, [browser.token]))
    expect(response.statusCode).toBe(200)
    expect(setCookies(response)).toEqual({ active: browser.token, others: other.token })
    expect(await sessionCount(phoneId)).toBe(2)
  })

  it('keeps the account Safari was using signed in alongside the new session', async () => {
    const other = await session(otherId, { appType: 'web' })
    const response = await redeem(await mintCode(phone.token), cookies(other.token))
    expect(response.statusCode).toBe(200)
    const set = setCookies(response)
    expect(set.others).toBe(other.token)
    expect(set.active).not.toBe(other.token)
    expect(await activeAccount(cookies(set.active))).toBe(phoneId)
    const accounts = await app.inject({ url: '/api/auth/accounts', headers: { cookie: cookies(set.active, [set.others!]) } })
    expect(accounts.json().accounts.map((account: { id: string; active: boolean }) => [account.id, account.active]))
      .toEqual([[phoneId, true], [otherId, false]])
  })

  it('signs out the previously active account when Safari is at the account limit', async () => {
    const [, ...rest] = userIds.filter((id) => id !== phoneId)
    const others = await Promise.all(rest.slice(0, MAX_SIGNED_IN_ACCOUNTS - 1).map((id) => session(id, { appType: 'web' })))
    const previous = await session(otherId, { appType: 'web' })
    const response = await redeem(await mintCode(phone.token), cookies(previous.token, others.map((entry) => entry.token)))
    expect(response.statusCode).toBe(200)
    const set = setCookies(response)
    expect(set.others).toBe(others.map((entry) => entry.token).join('.'))
    expect(await activeAccount(cookies(set.active))).toBe(phoneId)
    expect(await sessionCount(otherId)).toBe(0)
  })

  it('drops redundant sessions when it rewrites the account cookies', async () => {
    const other = await session(otherId, { appType: 'web' })
    const duplicate = await session(otherId, { appType: 'web' })
    const response = await redeem(await mintCode(phone.token), cookies(other.token, [duplicate.token]))
    expect(response.statusCode).toBe(200)
    expect(setCookies(response).others).toBe(other.token)
    expect(await db.select().from(sessions).where(eq(sessions.id, duplicate.id))).toEqual([])
  })
})
