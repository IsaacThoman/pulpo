import {
  BILLING_HANDOFF_PATH,
  billingHandoffInputSchema,
  billingHandoffRedeemInputSchema,
  MAX_SIGNED_IN_ACCOUNTS,
  type BillingHandoffDestination,
  type BillingHandoffRedeemResponse,
  type BillingHandoffResponse,
} from '@pulpo/contracts'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import { billingHandoffCodes, sessions, users } from '../database/schema.js'
import { hashToken, randomToken } from '../lib/crypto.js'
import { AppError, notFound, unauthorized } from '../lib/errors.js'
import {
  deleteSessions,
  readSignedInAccounts,
  setActiveAccount,
  writeOtherAccounts,
  type ResolvedAccount,
} from './accounts.js'
import { bearerSessionToken, newSessionCredentials, pulpoSessionFilter, requireUser } from './service.js'

// The iOS app cannot sell credits itself, so it opens the web billing page in Safari. It asks for a
// one-time code here with its bearer session, and the web page trades the code for a browser session
// of the same account. The code travels in the URL fragment, so it never reaches server logs.

export const BILLING_HANDOFF_TTL_MS = 60_000

const INVALID_HANDOFF = 'Invalid or expired handoff link'

function publicOrigin(): string {
  return new URL(getConfig().PUBLIC_URL).origin
}

function requireBilling(): void {
  if (!getConfig().PULPO_BILLING_ENABLED) throw notFound('Billing')
}

function redirectFor(destination: BillingHandoffDestination | string): BillingHandoffRedeemResponse['redirectTo'] {
  return destination === 'topup' ? '/billing?topup=1&from=ios' : '/billing?from=ios'
}

/** The redeeming page lives on the public origin, and a POST from a browser always names its origin. */
function verifyPublicOrigin(request: FastifyRequest): void {
  if (request.headers.origin !== publicOrigin()) {
    throw new AppError(403, 'origin_mismatch', 'Request origin is not allowed', 'permission_error')
  }
}

/** Only the native app's bearer session may mint a code, never a browser cookie. */
async function bearerSessionId(request: FastifyRequest, userId: string): Promise<string> {
  const token = bearerSessionToken(request.headers.authorization)
  if (!token) throw unauthorized()
  const [session] = await db.select({ id: sessions.id }).from(sessions).where(and(
    eq(sessions.userId, userId),
    eq(sessions.tokenHash, hashToken(token)),
    gt(sessions.expiresAt, new Date()),
    pulpoSessionFilter(),
  )).limit(1)
  if (!session) throw unauthorized()
  return session.id
}

export function registerBillingHandoffRoutes(app: FastifyInstance): void {
  app.post('/api/mobile/billing/handoff', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    requireBilling()
    if (!bearerSessionToken(request.headers.authorization)) throw unauthorized()
    const user = requireUser(request)
    const sourceSessionId = await bearerSessionId(request, user.id)
    const { destination } = billingHandoffInputSchema.parse(request.body ?? {})

    const now = new Date()
    const code = randomToken()
    const expiresAt = new Date(now.getTime() + BILLING_HANDOFF_TTL_MS)
    await db.delete(billingHandoffCodes).where(lte(billingHandoffCodes.expiresAt, now))
    await db.insert(billingHandoffCodes).values({
      tokenHash: hashToken(code),
      userId: user.id,
      sourceSessionId,
      destination,
      expiresAt,
    })
    reply.header('cache-control', 'no-store')
    return {
      url: `${publicOrigin()}${BILLING_HANDOFF_PATH}#code=${code}`,
      expiresAt: expiresAt.toISOString(),
    } satisfies BillingHandoffResponse
  })

  app.post('/api/auth/billing-handoff', {
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    verifyPublicOrigin(request)
    requireBilling()
    const input = billingHandoffRedeemInputSchema.parse(request.body)
    const { active, others, redundant } = await readSignedInAccounts(request)

    const result = await db.transaction(async (tx) => {
      const now = new Date()
      // Deleting the row claims it, so a replayed or concurrent redemption finds nothing.
      const [handoff] = await tx.delete(billingHandoffCodes).where(and(
        eq(billingHandoffCodes.tokenHash, hashToken(input.code)),
        gt(billingHandoffCodes.expiresAt, now),
      )).returning()
      if (!handoff) return null

      // Signing out of the app, or a revoked session, ends what it handed off.
      const [row] = await tx.select({ user: users }).from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(and(
          eq(sessions.id, handoff.sourceSessionId),
          eq(sessions.userId, handoff.userId),
          gt(sessions.expiresAt, now),
          pulpoSessionFilter(),
        )).limit(1)
      if (!row || row.user.blocked || row.user.role === 'pending') return null

      const signedIn = active?.user.id === row.user.id
        || others.some((account) => account.user.id === row.user.id)
      if (signedIn) return { handoff, user: row.user, created: null }

      const { token, session } = newSessionCredentials(row.user.id, request)
      await tx.insert(sessions).values({ ...session, appType: 'web' })
      const created: ResolvedAccount = { token, sessionId: session.id, expiresAt: session.expiresAt, user: row.user }
      return { handoff, user: row.user, created }
    })
    if (!result) throw unauthorized(INVALID_HANDOFF)

    if (active?.user.id !== result.user.id) {
      const target = result.created ?? others.find((account) => account.user.id === result.user.id)!
      const remaining = others.filter((account) => account !== target)
      // Keep the account Safari was using signed in too, while there is room for it.
      const keepPrevious = active && remaining.length + 1 < MAX_SIGNED_IN_ACCOUNTS
      await deleteSessions([...redundant, ...(active && !keepPrevious ? [active.sessionId] : [])])
      writeOtherAccounts(reply, keepPrevious ? [active, ...remaining] : remaining)
      setActiveAccount(reply, target)
    }

    reply.header('cache-control', 'no-store')
    return { redirectTo: redirectFor(result.handoff.destination) } satisfies BillingHandoffRedeemResponse
  })
}
