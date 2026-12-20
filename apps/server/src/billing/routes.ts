import { desc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { usageLimitsSchema, useWeeklyUsageResetResponseSchema, type UsageLimits } from '@pulpo/contracts'
import { requireUser } from '../auth/service.js'
import { appStoreBillingEnabled, getConfig } from '../config.js'
import { db } from '../database/client.js'
import {
  billingCheckouts,
  billingOrders,
  billingSubscriptions,
} from '../database/schema.js'
import { AppError } from '../lib/errors.js'
import { parseBillingSettings } from '../settings/application-settings.js'
import { getApplicationSetting } from '../settings/cache.js'
import { getBillingEntitlements, type BillingEntitlements } from './entitlements.js'
import { loadDailySpend, type DailySpend } from './usage-tiers.js'
import { customLimitModelNames, loadCustomAllowances, type CustomAllowance } from './custom-limits.js'
import { loadOwnerSharedAllowance, sharedAllowanceBar } from './shared-allowance.js'
import { getAutoTopUpSummary, removeAutoTopUpPaymentMethod, updateAutoTopUpSettings } from './auto-top-up.js'
import {
  AUTO_TOP_UP_MAX_MONTHLY_LIMIT_CENTS,
  AUTO_TOP_UP_MAX_THRESHOLD_CENTS,
  chargeCentsForCredits,
  MAX_TOP_UP_CENTS,
  MIN_TOP_UP_CENTS,
  subscriptionPaidPlan,
  subscriptionPendingPlan,
} from './plans.js'
import {
  changeSubscription,
  createCreditCheckout,
  createCustomerPortalUrl,
  createPaymentMethodCheckout,
  createSubscriptionCheckout,
  planForPriceId,
  verifyStripeWebhookSignature,
} from './stripe.js'
import { appStorePlanForProduct } from './app-store.js'
import { appStoreAccountToken, hasRenewingAppStoreSubscription, processAppStoreNotification, syncAppStorePurchase } from './app-store-sync.js'
import { processStripeWebhookEvent } from './webhooks.js'
import { activePoolMembers, activePoolMembership, pendingFundingByUser } from '../pools/service.js'
import { publishStateChange } from '../responses/events.js'
import { claimSignupPromo, loadSignupPromoOffer } from './signup-promo.js'
import { loadUserUsageResetSummary, useWeeklyUsageReset } from './usage-resets.js'

const creditAmountSchema = z.number().int().min(MIN_TOP_UP_CENTS).max(MAX_TOP_UP_CENTS)
const checkoutInputSchema = z.object({
  idempotencyKey: z.string().uuid(),
  creditCents: creditAmountSchema,
  saveForAutoTopUp: z.boolean().optional(),
})
export const autoTopUpSettingsSchema = z.object({
  enabled: z.boolean(),
  thresholdCents: z.number().int().min(0).max(AUTO_TOP_UP_MAX_THRESHOLD_CENTS),
  amountCents: creditAmountSchema,
  monthlyLimitCents: z.number().int().min(MIN_TOP_UP_CENTS).max(AUTO_TOP_UP_MAX_MONTHLY_LIMIT_CENTS),
}).refine((value) => !creditAmountSchema.safeParse(value.amountCents).success
  || value.monthlyLimitCents >= chargeCentsForCredits(value.amountCents), {
  message: 'The monthly limit must cover at least one top-up including the platform fee',
  path: ['monthlyLimitCents'],
})
const paymentMethodCheckoutSchema = z.object({
  idempotencyKey: z.string().uuid(),
  enableAutoTopUp: z.boolean().optional(),
})
const subscriptionCheckoutSchema = z.object({
  idempotencyKey: z.string().uuid(),
  plan: z.enum(['eight', 'fat']),
})

export function isCreditOrderReason(billingReason: string): boolean {
  return billingReason === 'purchase' || billingReason === 'auto_top_up'
}

export function resolvedCheckoutStatus(
  checkoutStatus: string | null | undefined,
  orderStatus: string | null | undefined,
): string | null {
  if (orderStatus === 'paid') return 'succeeded'
  return checkoutStatus ?? null
}

/**
 * The subscription the billing page shows. Stripe rows come first because Stripe plan changes act
 * on the Stripe subscription; App Store subscriptions are managed in the iOS app instead.
 */
export function selectSummarySubscription<T extends { plan: string; paidPlan?: string | null; status: string; provider?: string }>(
  subscriptions: T[],
  entitlementPlan: string,
): T | null {
  const actionable = subscriptions.filter((item) => item.status === 'active' || item.status === 'past_due')
  const stripe = actionable.filter((item) => item.provider !== 'app_store')
  const candidates = stripe.length ? stripe : actionable
  return candidates.find((item) => subscriptionPaidPlan(item) === entitlementPlan)
    ?? candidates[0]
    ?? null
}

/** The subscription the native apps show: who bills it and when, never its price. */
export function usageLimitsSubscription<T extends {
  plan: string
  paidPlan?: string | null
  status: string
  provider?: string
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: Date | null
}>(subscriptions: T[], entitlementPlan: string): UsageLimits['subscription'] {
  const subscription = selectSummarySubscription(subscriptions, entitlementPlan)
  if (!subscription) return null
  return {
    provider: subscription.provider === 'app_store' ? 'app_store' : 'stripe',
    plan: subscriptionPaidPlan(subscription) === 'fat' ? 'fat' : 'eight',
    pendingPlan: subscriptionPendingPlan(subscription),
    status: subscription.status === 'past_due' ? 'past_due' : 'active',
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
  }
}

export function availableBillingBalanceMicros(balanceMicros: number, pendingMicros: number): number {
  return Math.max(0, balanceMicros - pendingMicros)
}

export function billingLimitPercentage(amountMicros: number, limitMicros: number): number {
  if (limitMicros <= 0) return 0
  return Math.max(0, Math.min(100, (amountMicros / limitMicros) * 100))
}

export function fiveHourSummaryPercentages(input: {
  fiveHourLimitMicros: number
  fiveHourSpentMicros: number
  fiveHourPendingMicros: number
  fiveHourRemainingMicros: number
  weeklyLimitMicros: number
  weeklySpentMicros: number
  weeklyRemainingMicros: number
}): { remainingPercentage: number; availableBarPercentage: number; pendingMicros: number; pendingBarPercentage: number } {
  const availableMicros = Math.min(input.fiveHourRemainingMicros, input.weeklyRemainingMicros)
  const pendingMicros = Math.min(
    input.fiveHourPendingMicros,
    Math.max(0, input.fiveHourLimitMicros - input.fiveHourSpentMicros),
    Math.max(0, input.weeklyLimitMicros - input.weeklySpentMicros),
  )
  return {
    remainingPercentage: Math.round(billingLimitPercentage(availableMicros, input.fiveHourLimitMicros)),
    availableBarPercentage: billingLimitPercentage(availableMicros, input.fiveHourLimitMicros),
    pendingMicros,
    pendingBarPercentage: billingLimitPercentage(pendingMicros, input.fiveHourLimitMicros),
  }
}

export function dailySpendSummary(spend: DailySpend | null) {
  if (!spend || spend.limitMicros === null) return null
  return {
    tier: spend.tier,
    limitOverridden: spend.limitOverridden,
    limitMicros: spend.limitMicros,
    spentMicros: spend.spentMicros,
    pendingMicros: spend.pendingMicros,
    remainingMicros: spend.remainingMicros ?? 0,
    remainingPercentage: Math.round(billingLimitPercentage(spend.remainingMicros ?? 0, spend.limitMicros)),
    availableBarPercentage: billingLimitPercentage(spend.remainingMicros ?? 0, spend.limitMicros),
    pendingBarPercentage: billingLimitPercentage(Math.min(spend.pendingMicros, Math.max(0, spend.limitMicros - spend.spentMicros)), spend.limitMicros),
    resetsAt: spend.resetAt.toISOString(),
    paidCents: spend.paidCents,
    firstPaidAt: spend.firstPaidAt?.toISOString() ?? null,
    next: spend.next ? { ...spend.next, availableAt: spend.next.availableAt?.toISOString() ?? null } : null,
  }
}

export function customLimitSummary(limit: CustomAllowance, modelNames: Map<string, string>) {
  const pendingMicros = Math.min(limit.pendingMicros, Math.max(0, limit.limitMicros - limit.spentMicros))
  return {
    id: limit.limitId,
    name: limit.name,
    period: limit.period,
    sharePercent: limit.sharePercent,
    coversExtras: limit.coversExtras,
    // Empty when the limit covers every model.
    models: limit.modelIds.map((id) => modelNames.get(id) ?? id),
    remainingPercentage: Math.round(billingLimitPercentage(limit.remainingMicros, limit.limitMicros)),
    availableBarPercentage: billingLimitPercentage(limit.remainingMicros, limit.limitMicros),
    pendingMicros,
    pendingBarPercentage: billingLimitPercentage(pendingMicros, limit.limitMicros),
    resetsAt: limit.resetAt?.toISOString() ?? null,
  }
}

type WeeklyLimitInput = Pick<BillingEntitlements, 'weeklyRemainingPercentage' | 'weeklyRemainingMicros' | 'weeklyLimitMicros' | 'weeklyPendingMicros' | 'weeklyResetAt'>
type FiveHourLimitInput = Parameters<typeof fiveHourSummaryPercentages>[0] & Pick<BillingEntitlements, 'fiveHourRemainingPercentage' | 'fiveHourResetAt'>

export function weeklyLimitSummary(entitlements: WeeklyLimitInput) {
  if (entitlements.weeklyRemainingPercentage === null) return null
  return {
    remainingPercentage: entitlements.weeklyRemainingPercentage,
    availableBarPercentage: billingLimitPercentage(entitlements.weeklyRemainingMicros, entitlements.weeklyLimitMicros),
    pendingMicros: entitlements.weeklyPendingMicros,
    pendingBarPercentage: billingLimitPercentage(entitlements.weeklyPendingMicros, entitlements.weeklyLimitMicros),
    resetsAt: entitlements.weeklyResetAt.toISOString(),
  }
}

export function fiveHourLimitSummary(entitlements: FiveHourLimitInput) {
  if (entitlements.fiveHourRemainingPercentage === null) return null
  return {
    ...fiveHourSummaryPercentages(entitlements),
    resetsAt: entitlements.fiveHourResetAt?.toISOString() ?? null,
  }
}

/** Plan usage limits as percentages only, for native apps that must not show balances or prices. */
export function usageLimitsResponse(
  entitlements: WeeklyLimitInput & FiveHourLimitInput & Pick<BillingEntitlements, 'plan'>,
  customLimits: ReturnType<typeof customLimitSummary>[],
  { subscription = null, plans = null, weeklyResets }: Partial<Pick<UsageLimits, 'subscription' | 'plans' | 'weeklyResets'>> = {},
): UsageLimits {
  const bar = <T extends { remainingPercentage: number; availableBarPercentage: number; pendingBarPercentage: number; resetsAt: string | null }>(limit: T) => ({
    remainingPercentage: limit.remainingPercentage,
    availableBarPercentage: limit.availableBarPercentage,
    pendingBarPercentage: limit.pendingBarPercentage,
    resetsAt: limit.resetsAt,
  })
  const weekly = weeklyLimitSummary(entitlements)
  const fiveHour = fiveHourLimitSummary(entitlements)
  return usageLimitsSchema.parse({
    plan: entitlements.plan,
    subscription,
    plans,
    weekly: weekly ? bar(weekly) : null,
    fiveHour: fiveHour ? bar(fiveHour) : null,
    ...(weeklyResets ? { weeklyResets } : {}),
    custom: customLimits.map((limit) => ({
      ...bar(limit),
      id: limit.id,
      name: limit.name,
      period: limit.period,
      coversExtras: limit.coversExtras,
      models: limit.models,
    })),
  })
}

/** Plan storage and the Fat Pool share, which the native apps use to describe the plans they sell. */
export function usageLimitsPlans(settings: Pick<ReturnType<typeof parseBillingSettings>, 'babyStorageLimitBytes' | 'eightStorageLimitBytes' | 'fatStorageLimitBytes' | 'fatSharedWeeklyPercent'>): NonNullable<UsageLimits['plans']> {
  return {
    storageLimitBytes: {
      baby: settings.babyStorageLimitBytes,
      eight: settings.eightStorageLimitBytes,
      fat: settings.fatStorageLimitBytes,
    },
    fatSharedWeeklyPercent: settings.fatSharedWeeklyPercent,
  }
}

type ReadDb = Parameters<typeof loadDailySpend>[0]

export async function loadCustomLimitSummaries(userId: string, plan: BillingEntitlements['plan']) {
  const readDb = db as unknown as ReadDb
  const usage = await loadCustomAllowances(readDb, { userId, plan })
  const modelNames = await customLimitModelNames(readDb, usage)
  return usage.map((limit) => customLimitSummary(limit, modelNames))
}

export async function registerBillingRoutes(app: FastifyInstance): Promise<void> {
  const config = getConfig()
  if (!config.PULPO_BILLING_ENABLED) return

  app.get('/api/billing/summary', async (request) => {
    const user = requireUser(request)
    const readDb = db as unknown as ReadDb
    const [entitlements, subscriptions, orders, poolBalance, autoTopUp, billingSettingValue] = await Promise.all([
      getBillingEntitlements(user.id),
      db.select().from(billingSubscriptions).where(eq(billingSubscriptions.userId, user.id))
        .orderBy(desc(billingSubscriptions.updatedAt)),
      db.select().from(billingOrders).where(eq(billingOrders.userId, user.id))
        .orderBy(desc(billingOrders.createdAt)).limit(50),
      (async () => {
        const membership = await activePoolMembership(readDb, user.id)
        if (!membership) return null
        const members = await activePoolMembers(readDb, membership.pool.id)
        const pending = await pendingFundingByUser(readDb, members.map((row) => row.user.id))
        const balanceMicros = members.reduce((sum, row) => sum + row.user.balanceMicros, 0)
        const pendingMicros = members.reduce((sum, row) => sum + (pending.get(row.user.id) ?? 0), 0)
        return {
          balanceMicros,
          pendingMicros,
          availableMicros: availableBillingBalanceMicros(balanceMicros, pendingMicros),
        }
      })(),
      getAutoTopUpSummary(user.id),
      getApplicationSetting('billing'),
    ])
    const settings = parseBillingSettings(billingSettingValue)
    const [dailySpend, sharedAllowance, customLimits, weeklyResets] = await Promise.all([
      loadDailySpend(readDb, { userId: user.id, role: user.role, weeklyLimitMicros: entitlements.weeklyLimitMicros }),
      poolBalance ? loadOwnerSharedAllowance(readDb, user.id, entitlements, settings) : Promise.resolve(null),
      loadCustomLimitSummaries(user.id, entitlements.plan),
      loadUserUsageResetSummary(readDb, user.id, entitlements),
    ])
    const subscription = selectSummarySubscription(subscriptions, entitlements.subscriptionPlan)
    return {
      plan: entitlements.plan,
      planOverridden: entitlements.planOverridden,
      balanceMicros: user.balanceMicros,
      balancePendingMicros: entitlements.balancePendingMicros,
      availableBalanceMicros: availableBillingBalanceMicros(user.balanceMicros, entitlements.balancePendingMicros),
      poolBalanceMicros: poolBalance?.balanceMicros ?? null,
      poolBalancePendingMicros: poolBalance?.pendingMicros ?? null,
      availablePoolBalanceMicros: poolBalance?.availableMicros ?? null,
      weekly: weeklyLimitSummary(entitlements),
      fiveHour: fiveHourLimitSummary(entitlements),
      weeklyResets,
      // How much of this user's weekly usage pool members can still draw on.
      shared: sharedAllowance ? sharedAllowanceBar(sharedAllowance) : null,
      sharedWeeklyPercent: settings.fatSharedWeeklyPercent,
      daily: dailySpendSummary(dailySpend),
      customLimits,
      usageTiers: settings.usageTiers,
      onHold: entitlements.onHold,
      planStorageLimitBytes: {
        baby: settings.babyStorageLimitBytes,
        eight: settings.eightStorageLimitBytes,
        fat: settings.fatStorageLimitBytes,
      },
      subscription: subscription ? {
        provider: subscription.provider,
        // The plan whose benefits apply now; `pendingPlan` is the price the next renewal bills.
        plan: subscriptionPaidPlan(subscription) === 'fat' ? 'fat' : 'eight',
        pendingPlan: subscriptionPendingPlan(subscription),
        status: subscription.status,
        cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
        currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
      } : null,
      appStoreSubscriptionRenews: hasRenewingAppStoreSubscription(subscriptions),
      autoTopUp,
      payments: orders.map((order) => ({
        id: order.providerPaymentId,
        provider: order.provider,
        kind: isCreditOrderReason(order.billingReason) ? 'credits' : 'subscription',
        automatic: order.billingReason === 'auto_top_up',
        plan: order.provider === 'app_store'
          ? appStorePlanForProduct(order.providerProductId)
          : planForPriceId(order.providerProductId),
        requestedCreditCents: order.requestedCreditCents,
        amountCents: order.totalAmountCents,
        taxCents: order.taxAmountCents,
        status: order.refundedAmountCents > 0 ? 'refunded' : order.status,
        createdAt: order.createdAt.toISOString(),
      })),
    }
  })

  // The native apps show plan limits from here: it carries no balances, prices, or payments. Where the
  // mobile config's `credits` capability allows, the iOS app also reads balances from /summary.
  app.get('/api/billing/limits', async (request) => {
    const user = requireUser(request)
    const readDb = db as unknown as ReadDb
    const [entitlements, subscriptions, billingSettingValue] = await Promise.all([
      getBillingEntitlements(user.id),
      db.select().from(billingSubscriptions).where(eq(billingSubscriptions.userId, user.id))
        .orderBy(desc(billingSubscriptions.updatedAt)),
      getApplicationSetting('billing'),
    ])
    const [customLimits, weeklyResets] = await Promise.all([
      loadCustomLimitSummaries(user.id, entitlements.plan),
      loadUserUsageResetSummary(readDb, user.id, entitlements),
    ])
    return usageLimitsResponse(
      entitlements,
      customLimits,
      {
        subscription: usageLimitsSubscription(subscriptions, entitlements.subscriptionPlan),
        plans: usageLimitsPlans(parseBillingSettings(billingSettingValue)),
        weeklyResets: {
          availableCount: weeklyResets.availableCount,
          nextExpiresAt: weeklyResets.nextExpiresAt,
          canUse: weeklyResets.canUse,
        },
      },
    )
  })

  app.post('/api/billing/usage-resets/use', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    if (request.adminChatAccess) {
      throw new AppError(403, 'admin_chat_access_forbidden', 'Cannot use a weekly usage reset in admin chat view')
    }
    const { resetId } = z.object({ resetId: z.string().uuid().optional() }).parse(request.body ?? {})
    const result = await useWeeklyUsageReset(user.id, { resetId })
    return useWeeklyUsageResetResponseSchema.parse(result)
  })

  app.post('/api/billing/credit-quote', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request) => {
    requireUser(request)
    const { creditCents } = z.object({ creditCents: creditAmountSchema }).parse(request.body)
    return { creditCents, chargeCents: chargeCentsForCredits(creditCents), currency: 'usd', taxExclusive: true }
  })

  app.post('/api/billing/checkouts/credits', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const user = requireUser(request)
    const input = checkoutInputSchema.parse(request.body)
    const result = await createCreditCheckout({ userId: user.id, ...input })
    reply.code(201)
    return result
  })

  app.post('/api/billing/checkouts/payment-method', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const user = requireUser(request)
    const input = paymentMethodCheckoutSchema.parse(request.body)
    const result = await createPaymentMethodCheckout({ userId: user.id, ...input })
    reply.code(201)
    return result
  })

  app.put('/api/billing/auto-top-up', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    return updateAutoTopUpSettings(user.id, autoTopUpSettingsSchema.parse(request.body))
  })

  app.delete('/api/billing/payment-method', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    return removeAutoTopUpPaymentMethod(user.id)
  })

  app.post('/api/billing/checkouts/subscription', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const user = requireUser(request)
    const input = subscriptionCheckoutSchema.parse(request.body)
    const result = await createSubscriptionCheckout({ userId: user.id, ...input })
    reply.code(201)
    return result
  })

  app.patch('/api/billing/subscription', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    const { plan } = z.object({ plan: z.enum(['baby', 'eight', 'fat']) }).parse(request.body)
    return changeSubscription({ userId: user.id, plan })
  })

  app.post('/api/billing/portal', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    return { url: await createCustomerPortalUrl(user.id) }
  })

  // The iOS app claims this too, on the US storefront when the `credits` capability is on.
  app.get('/api/billing/signup-promo', async (request) => {
    const user = requireUser(request)
    if (request.adminChatAccess) return { offer: null }
    return { offer: await loadSignupPromoOffer(user.id) }
  })

  app.post('/api/billing/signup-promo/claim', {
    config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    if (request.adminChatAccess) throw new AppError(403, 'signup_promo_not_eligible', 'This promotion is for new accounts')
    const result = await claimSignupPromo(user.id)
    await publishStateChange({ userId: user.id, revision: result.revision, scopes: ['billing', 'usage'] })
    return { amountMicros: result.amountMicros, balanceMicros: result.balanceMicros }
  })

  app.get('/api/billing/checkouts/:id', async (request) => {
    const user = requireUser(request)
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params)
    const [[checkout], [order]] = await Promise.all([
      db.select({ status: billingCheckouts.status, userId: billingCheckouts.userId })
        .from(billingCheckouts).where(eq(billingCheckouts.stripeCheckoutSessionId, id)).limit(1),
      db.select({ status: billingOrders.status, userId: billingOrders.userId })
        .from(billingOrders).where(eq(billingOrders.stripeCheckoutSessionId, id)).limit(1),
    ])
    if (checkout && order && checkout.userId !== order.userId) {
      throw new AppError(409, 'checkout_identity_mismatch', 'Checkout ownership does not match its payment')
    }
    const ownerId = checkout?.userId ?? order?.userId
    const status = resolvedCheckoutStatus(checkout?.status, order?.status)
    if (!ownerId || ownerId !== user.id || !status) throw new AppError(404, 'checkout_not_found', 'Checkout not found')
    return { status }
  })

  // The app sends this as `appAccountToken` with every purchase, so Apple's records name the account.
  app.get('/api/billing/app-store/account-token', async (request) => {
    const user = requireUser(request)
    if (!appStoreBillingEnabled(config)) throw new AppError(404, 'app_store_billing_disabled', 'App Store billing is not available')
    return { token: await appStoreAccountToken(user.id) }
  })

  // The app reports purchases, renewals it sees, and restored purchases here.
  app.post('/api/billing/app-store/transactions', {
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request) => {
    const user = requireUser(request)
    if (!appStoreBillingEnabled(config)) throw new AppError(404, 'app_store_billing_disabled', 'App Store billing is not available')
    const { signedTransaction } = z.object({ signedTransaction: z.string().min(1).max(20_000) }).parse(request.body)
    return syncAppStorePurchase(user.id, signedTransaction)
  })

  // App Store Server Notifications V2. Apple retries anything but a 2xx response.
  app.post('/api/billing/webhooks/app-store', async (request, reply) => {
    if (!appStoreBillingEnabled(config)) throw new AppError(404, 'app_store_billing_disabled', 'App Store billing is not available')
    const parsed = z.object({ signedPayload: z.string().min(1).max(100_000) }).safeParse(request.body)
    if (!parsed.success) throw new AppError(400, 'invalid_webhook', 'Invalid webhook request')
    await processAppStoreNotification(parsed.data.signedPayload)
    reply.code(200)
    return { received: true }
  })

  app.post('/api/billing/webhooks/stripe', async (request, reply) => {
    const rawBody = request.rawBody
    const signature = request.headers['stripe-signature']
    if (!rawBody || typeof signature !== 'string') throw new AppError(400, 'invalid_webhook', 'Invalid webhook request')
    try {
      const event = verifyStripeWebhookSignature(rawBody, signature, config.STRIPE_WEBHOOK_SECRET!)
      await processStripeWebhookEvent(event)
    } catch (error) {
      if (error instanceof Error && error.name === 'StripeSignatureVerificationError') {
        throw new AppError(400, 'invalid_webhook_signature', 'Invalid webhook signature')
      }
      throw error
    }
    reply.code(204)
  })
}
