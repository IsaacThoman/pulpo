import { and, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requireAdmin } from '../auth/service.js'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import {
  applicationSettings,
  auditEvents,
  billingAccounts,
  billingCustomLimits,
  billingOrders,
  billingSubscriptions,
  billingUsageResets,
  billingWebhookEvents,
  budgetReservations,
  dailyUsagePeriods,
  fiveHourUsagePeriods,
  models,
  users,
  weeklyUsagePeriods,
} from '../database/schema.js'
import { maintenanceQueue } from '../jobs.js'
import { AppError } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { publishStateChange } from '../responses/events.js'
import { parseAuthSettings, parseBillingSettings, SIGNUP_PROMO_BUDGET_PERIODS, signupPromoSettingsSchema, usageTiersSchema, type BillingSettings } from '../settings/application-settings.js'
import { invalidateApplicationSetting } from '../settings/cache.js'
import { loadSignupPromoSettings, loadSignupPromoUsage, SIGNUP_PROMO_SETTINGS_KEY } from './signup-promo.js'
import { getBillingEntitlements, loadBillingEntitlements } from './entitlements.js'
import { resolveUsageTier } from './usage-tiers.js'
import { planForPriceId, stripeMode } from './stripe.js'
import { APP_STORE_COMMISSION_BASIS_POINTS, APP_STORE_PLAN_PRICE_CENTS, BILLING_PLANS, FIVE_HOURS_MS, fiveHourEnd, isPaidPlan, PLAN_MONTHLY_PRICE_CENTS, resolvePlanEntitlement, utcDayStart, utcWeekStart } from './plans.js'
import { acceptedAppStoreEnvironments, appStorePlanForProduct, getAppStoreGateway } from './app-store.js'
import { revokeSandboxSubscriptions } from './app-store-sync.js'
import { CUSTOM_LIMIT_PERIODS, CUSTOM_LIMIT_TARGETS, customLimitResetAt, loadCustomLimitUserUsage, sharedCustomLimitMicros, type CustomLimit } from './custom-limits.js'
import { refreshStorageLimit, storageDefaultForPlan } from './storage-entitlements.js'
import {
  grantUsageResets,
  listAdminUsageResetGrantRecipients,
  listAdminUsageResetGrants,
  MAX_USAGE_RESET_QUANTITY,
  revokeUsageReset,
  revokeUsageResetGrant,
  USAGE_RESET_PLANS,
  USAGE_RESET_TARGETS,
} from './usage-resets.js'

export const settingsPatchSchema = z.object({
  eightWeeklyLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  fatWeeklyLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  eightFiveHourLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  fatFiveHourLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  fatSharedWeeklyPercent: z.number().int().min(0).max(100).optional(),
  sharedFiveHourLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  babyStorageLimitBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  eightStorageLimitBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  fatStorageLimitBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  usageTiers: usageTiersSchema.optional(),
}).refine((patch) => Object.keys(patch).length > 0, 'Provide at least one billing setting')

// Explicit optionals: a partial of the stored schema would fill omitted fields with defaults.
export const signupPromoPatchSchema = z.object({
  enabled: z.boolean().optional(),
  amountMicros: z.number().int().positive().max(1_000_000_000).optional(),
  message: z.string().trim().max(500).optional(),
  eligibleDays: z.number().int().min(1).max(365).optional(),
  budgetMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  budgetPeriod: z.enum(SIGNUP_PROMO_BUDGET_PERIODS).optional(),
}).strict()

const uniqueStrings = <T extends string>(values: T[]): T[] => [...new Set(values)]

const customLimitSchema = z.object({
  name: z.string().trim().min(1).max(80),
  period: z.enum(CUSTOM_LIMIT_PERIODS),
  limitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  modelIds: z.array(z.string().min(1).max(200)).max(500).transform(uniqueStrings),
  target: z.enum(CUSTOM_LIMIT_TARGETS),
  plans: z.array(z.enum(BILLING_PLANS)).max(BILLING_PLANS.length).default([]).transform(uniqueStrings),
  userIds: z.array(z.string().uuid()).max(5_000).default([]).transform(uniqueStrings),
  sharePercent: z.number().int().min(0).max(100).default(0),
  coversExtras: z.boolean().default(true),
  enabled: z.boolean().default(true),
}).superRefine((value, context) => {
  if (value.target === 'plans' && !value.plans.length) context.addIssue({ code: 'custom', path: ['plans'], message: 'Choose at least one plan' })
  if (value.target === 'users' && !value.userIds.length) context.addIssue({ code: 'custom', path: ['userIds'], message: 'Choose at least one user' })
}).transform((value) => ({
  ...value,
  // Only the chosen audience is stored, so switching targets cannot leave a stale list behind.
  plans: value.target === 'plans' ? value.plans : [],
  userIds: value.target === 'users' ? value.userIds : [],
}))

const grantUsageResetsSchema = z.object({
  target: z.enum(USAGE_RESET_TARGETS),
  userId: z.string().uuid().optional(),
  plans: z.array(z.enum(USAGE_RESET_PLANS)).max(USAGE_RESET_PLANS.length).default([]).transform(uniqueStrings),
  quantityPerUser: z.number().int().min(1).max(MAX_USAGE_RESET_QUANTITY).default(1),
  expiresAt: z.string().datetime().optional(),
  note: z.string().trim().max(200).optional(),
}).superRefine((value, context) => {
  if (value.target === 'user' && !value.userId) {
    context.addIssue({ code: 'custom', path: ['userId'], message: 'Choose a user' })
  }
  if (value.target === 'plans' && !value.plans.length) {
    context.addIssue({ code: 'custom', path: ['plans'], message: 'Choose at least one subscription plan' })
  }
})

type CustomLimitInput = z.infer<typeof customLimitSchema>

function customLimitResponse(limit: CustomLimit) {
  return { ...limit, createdAt: limit.createdAt.toISOString(), updatedAt: limit.updatedAt.toISOString() }
}

async function assertCustomLimitReferences(input: CustomLimitInput): Promise<void> {
  const [modelRows, userRows] = await Promise.all([
    input.modelIds.length ? db.select({ id: models.id }).from(models).where(inArray(models.id, input.modelIds)) : [],
    input.userIds.length ? db.select({ id: users.id }).from(users).where(inArray(users.id, input.userIds)) : [],
  ])
  if (modelRows.length !== input.modelIds.length) throw new AppError(400, 'model_not_found', 'One or more models do not exist')
  if (userRows.length !== input.userIds.length) throw new AppError(400, 'user_not_found', 'One or more users do not exist')
}

/** Refresh the billing pages of everyone a limit covered before or covers now. */
async function notifyCustomLimitChange(...limits: Array<Pick<CustomLimit, 'target' | 'userIds'> | undefined>): Promise<void> {
  const present = limits.filter((limit) => limit !== undefined)
  if (!present.length) return
  const everyone = present.some((limit) => limit.target !== 'users')
  const ids = uniqueStrings(present.flatMap((limit) => limit.userIds))
  if (!everyone && !ids.length) return
  const changes = await db.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
    .where(everyone ? undefined : inArray(users.id, ids)).returning({ userId: users.id, revision: users.stateRevision })
  await Promise.all(changes.map((change) => publishStateChange({ ...change, scopes: ['billing', 'usage'] })))
}

async function billingSettings() {
  const [row] = await db.select({ value: applicationSettings.value }).from(applicationSettings)
    .where(eq(applicationSettings.key, 'billing')).limit(1)
  return parseBillingSettings(row?.value)
}

function productKind(provider: string, priceId: string): 'eight' | 'fat' | 'credits' | 'unknown' {
  if (provider === 'app_store') return appStorePlanForProduct(priceId) ?? 'unknown'
  if (provider !== 'stripe') return 'unknown'
  const plan = planForPriceId(priceId)
  if (plan) return plan
  if (priceId === getConfig().STRIPE_CREDIT_PRODUCT_ID) return 'credits'
  return 'unknown'
}

/**
 * Subscriber counts and monthly recurring revenue after store fees. App Store revenue is Apple's
 * price less its commission; Stripe revenue is the list price.
 */
export function subscriberTotals(rows: Array<{ plan: string; provider: string; count: number; canceling: number; pastDue: number }>) {
  const totals = { eight: 0, fat: 0, appStore: 0, canceling: 0, pastDue: 0, monthlyRecurringCents: 0 }
  for (const row of rows) {
    if (!isPaidPlan(row.plan)) continue
    const count = Number(row.count)
    const appStore = row.provider === 'app_store'
    totals[row.plan] += count
    if (appStore) totals.appStore += count
    totals.canceling += Number(row.canceling)
    totals.pastDue += Number(row.pastDue)
    totals.monthlyRecurringCents += count * (appStore
      ? Math.round(APP_STORE_PLAN_PRICE_CENTS[row.plan] * (10_000 - APP_STORE_COMMISSION_BASIS_POINTS) / 10_000)
      : PLAN_MONTHLY_PRICE_CENTS[row.plan])
  }
  return totals
}

export interface AdminBillingUsersSnapshot {
  now: Date
  settings: BillingSettings
  users: Array<{ id: string; role: string }>
  accounts: Array<{
    userId: string
    planOverride: string | null
    weeklyLimitOverrideMicros: number | null
    fiveHourLimitOverrideMicros: number | null
    dailyLimitOverrideMicros: number | null
    storageLimitOverrideBytes: number | null
    holdAt: Date | null
    holdClearedAt: Date | null
    holdReason: string | null
    holdReference: string | null
    appStoreSandboxAllowed: boolean
  }>
  subscriptions: Array<{
    userId: string
    plan: string
    paidPlan: string | null
    status: string
    paidThrough: Date | null
  }>
  weeklyPeriods: Array<{ userId: string; spentMicros: number }>
  fiveHourPeriods: Array<{ userId: string; periodStart: Date; spentMicros: number }>
  pendingFiveHourReservations: Array<{ userId: string; fiveHourPeriodStart: Date | null; fiveHourReservedMicros: number }>
  dailyPeriods: Array<{ userId: string; spentMicros: number }>
  payments: Array<{ userId: string; paidCents: number; firstPaidAt: Date | null }>
  availableWeeklyResets?: Array<{ userId: string; count: number }>
}

/** Compute per-user billing summaries in O(N) memory from set-based bulk queries. */
export function buildAdminBillingUserSummaries(snapshot: AdminBillingUsersSnapshot) {
  const { now, settings } = snapshot
  const accountsByUser = new Map(snapshot.accounts.map((row) => [row.userId, row]))
  const subsByUser = new Map<string, AdminBillingUsersSnapshot['subscriptions']>()
  for (const sub of snapshot.subscriptions) {
    const list = subsByUser.get(sub.userId)
    if (list) list.push(sub)
    else subsByUser.set(sub.userId, [sub])
  }
  const weeklySpentByUser = new Map(snapshot.weeklyPeriods.map((row) => [row.userId, row.spentMicros]))
  const latestFiveHourByUser = new Map<string, { periodStart: Date; spentMicros: number }>()
  for (const row of snapshot.fiveHourPeriods) {
    const existing = latestFiveHourByUser.get(row.userId)
    if (!existing || row.periodStart.getTime() > existing.periodStart.getTime()) {
      latestFiveHourByUser.set(row.userId, { periodStart: row.periodStart, spentMicros: row.spentMicros })
    }
  }
  const latestPendingFiveHourStartByUser = new Map<string, Date>()
  const pendingFiveHourByUserAndStart = new Map<string, Map<number, number>>()
  for (const row of snapshot.pendingFiveHourReservations) {
    if (!row.fiveHourPeriodStart) continue
    const startMs = row.fiveHourPeriodStart.getTime()
    const currentLatest = latestPendingFiveHourStartByUser.get(row.userId)
    if (!currentLatest || startMs > currentLatest.getTime()) {
      latestPendingFiveHourStartByUser.set(row.userId, row.fiveHourPeriodStart)
    }
    let perStart = pendingFiveHourByUserAndStart.get(row.userId)
    if (!perStart) {
      perStart = new Map()
      pendingFiveHourByUserAndStart.set(row.userId, perStart)
    }
    perStart.set(startMs, (perStart.get(startMs) ?? 0) + row.fiveHourReservedMicros)
  }
  const dailySpentByUser = new Map(snapshot.dailyPeriods.map((row) => [row.userId, row.spentMicros]))
  const paymentsByUser = new Map(snapshot.payments.map((row) => [row.userId, row]))
  const resetsByUser = new Map((snapshot.availableWeeklyResets ?? []).map((row) => [row.userId, Number(row.count)]))

  return snapshot.users.map(({ id, role }) => {
    const account = accountsByUser.get(id)
    const { subscriptionPlan, plan, planOverridden } = resolvePlanEntitlement(subsByUser.get(id) ?? [], account?.planOverride, now)
    const defaultWeeklyLimit = plan === 'eight'
      ? settings.eightWeeklyLimitMicros
      : plan === 'fat'
        ? settings.fatWeeklyLimitMicros
        : 0
    const weeklyLimitMicros = account?.weeklyLimitOverrideMicros ?? defaultWeeklyLimit
    const weeklySpentMicros = weeklySpentByUser.get(id) ?? 0
    const defaultFiveHourLimit = plan === 'eight'
      ? settings.eightFiveHourLimitMicros
      : plan === 'fat'
        ? settings.fatFiveHourLimitMicros
        : 0
    const fiveHourLimitMicros = account?.fiveHourLimitOverrideMicros ?? defaultFiveHourLimit
    const activeFiveHourPeriod = latestFiveHourByUser.get(id)
    const activePendingFiveHourStart = latestPendingFiveHourStartByUser.get(id)
    const fiveHourPeriodStart = activePendingFiveHourStart
      && (!activeFiveHourPeriod || activePendingFiveHourStart.getTime() > activeFiveHourPeriod.periodStart.getTime())
      ? activePendingFiveHourStart
      : activeFiveHourPeriod?.periodStart ?? null
    const fiveHourSpentMicros = activeFiveHourPeriod && fiveHourPeriodStart?.getTime() === activeFiveHourPeriod.periodStart.getTime()
      ? activeFiveHourPeriod.spentMicros
      : 0
    const fiveHourPendingMicros = fiveHourPeriodStart
      ? pendingFiveHourByUserAndStart.get(id)?.get(fiveHourPeriodStart.getTime()) ?? 0
      : 0
    const fiveHourRemainingMicros = Math.max(0, fiveHourLimitMicros - fiveHourSpentMicros - fiveHourPendingMicros)
    const fiveHourResetAt = fiveHourPeriodStart ? fiveHourEnd(fiveHourPeriodStart).toISOString() : null
    const storageLimitBytes = account?.storageLimitOverrideBytes ?? storageDefaultForPlan(settings, plan)
    const payment = paymentsByUser.get(id)
    const progress = resolveUsageTier({
      tiers: settings.usageTiers,
      paidCents: Number(payment?.paidCents ?? 0),
      firstPaidAt: payment?.firstPaidAt ?? null,
      now,
    })
    const dailyOverride = account?.dailyLimitOverrideMicros ?? null
    const dailyLimitMicros = role === 'admin'
      ? null
      : dailyOverride ?? Math.max(settings.usageTiers[progress.tier]!.dailyLimitMicros, weeklyLimitMicros)
    const onHold = Boolean(account?.holdAt && !account.holdClearedAt)
    return {
      userId: id,
      subscriptionPlan,
      plan,
      planOverridden,
      weeklyLimitMicros,
      weeklySpentMicros,
      weeklyRemainingMicros: Math.max(0, weeklyLimitMicros - weeklySpentMicros),
      weeklyLimitOverridden: account?.weeklyLimitOverrideMicros !== null && account?.weeklyLimitOverrideMicros !== undefined,
      fiveHourLimitMicros,
      fiveHourSpentMicros,
      fiveHourRemainingMicros,
      fiveHourResetAt,
      fiveHourLimitOverridden: account?.fiveHourLimitOverrideMicros !== null && account?.fiveHourLimitOverrideMicros !== undefined,
      storageLimitBytes,
      storageLimitOverridden: account?.storageLimitOverrideBytes !== null && account?.storageLimitOverrideBytes !== undefined,
      usageTier: progress.tier,
      dailyLimitMicros,
      dailySpentMicros: dailySpentByUser.get(id) ?? 0,
      dailyLimitOverridden: dailyOverride !== null,
      hold: onHold && account ? {
        holdAt: account.holdAt,
        holdReason: account.holdReason,
        holdReference: account.holdReference,
      } : null,
      availableWeeklyResets: resetsByUser.get(id) ?? 0,
      appStoreSandboxAllowed: Boolean(account?.appStoreSandboxAllowed),
    }
  })
}

async function notifyBillingChange(userId: string): Promise<void> {
  const [change] = await db.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
    .where(eq(users.id, userId)).returning({ userId: users.id, revision: users.stateRevision })
  if (change) await publishStateChange({ ...change, scopes: ['billing', 'usage'] })
}

export async function registerAdminBillingRoutes(app: FastifyInstance): Promise<void> {
  if (!getConfig().PULPO_BILLING_ENABLED) return

  app.get('/api/admin/billing/dashboard', async (request) => {
    requireAdmin(request)
    const { range } = z.object({ range: z.enum(['7d', '30d', '90d', 'all']).default('30d') }).parse(request.query)
    const days = range === 'all' ? null : Number.parseInt(range, 10)
    const start = days ? new Date(Date.now() - days * 86_400_000) : null
    const orderFilter = start ? gte(billingOrders.paidAt, start) : isNotNull(billingOrders.paidAt)
    const [totals, subscriberCounts, holds, failedEvents, recentOrders, recentSubscriptions, trend, settings, failedWebhookRows, holdRows] = await Promise.all([
      db.select({
        grossCollectedCents: sql<number>`coalesce(sum(${billingOrders.totalAmountCents}), 0)::bigint`,
        salesBeforeTaxCents: sql<number>`coalesce(sum(${billingOrders.netAmountCents}), 0)::bigint`,
        taxCollectedCents: sql<number>`coalesce(sum(${billingOrders.taxAmountCents}), 0)::bigint`,
        platformFeesCents: sql<number>`coalesce(sum(${billingOrders.platformFeeAmountCents}), 0)::bigint`,
        processingFeesCents: sql<number>`coalesce(sum(${billingOrders.processingFeeAmountCents}), 0)::bigint`,
        refundedCents: sql<number>`coalesce(sum(${billingOrders.refundedAmountCents}), 0)::bigint`,
        creditsGrantedMicros: sql<number>`coalesce(sum(${billingOrders.grantedCreditMicros}), 0)::bigint`,
        payments: sql<number>`count(*)::int`,
        topUps: sql<number>`count(*) filter (where ${billingOrders.billingReason} in ('purchase', 'auto_top_up'))::int`,
      }).from(billingOrders).where(orderFilter),
      db.select({
        plan: billingSubscriptions.plan,
        provider: billingSubscriptions.provider,
        count: sql<number>`count(distinct ${billingSubscriptions.userId})::int`,
        canceling: sql<number>`count(distinct ${billingSubscriptions.userId}) filter (where ${billingSubscriptions.cancelAtPeriodEnd})::int`,
        pastDue: sql<number>`count(distinct ${billingSubscriptions.userId}) filter (where ${billingSubscriptions.status} = 'past_due')::int`,
      }).from(billingSubscriptions).where(and(
        inArray(billingSubscriptions.status, ['active', 'past_due']),
        gte(billingSubscriptions.paidThrough, new Date()),
        // Sandbox App Store subscriptions are test purchases.
        or(isNull(billingSubscriptions.providerEnvironment), ne(billingSubscriptions.providerEnvironment, 'sandbox')),
      )).groupBy(billingSubscriptions.plan, billingSubscriptions.provider),
      db.select({ count: sql<number>`count(*)::int` }).from(billingAccounts)
        .where(and(isNotNull(billingAccounts.holdAt), isNull(billingAccounts.holdClearedAt))),
      db.select({ count: sql<number>`count(*)::int` }).from(billingWebhookEvents)
        .where(eq(billingWebhookEvents.status, 'failed')),
      db.select({
        paymentId: billingOrders.providerPaymentId,
        provider: billingOrders.provider,
        userId: billingOrders.userId,
        userName: users.name,
        userEmail: users.email,
        productId: billingOrders.providerProductId,
        subscriptionId: billingOrders.providerSubscriptionId,
        billingReason: billingOrders.billingReason,
        status: billingOrders.status,
        totalAmountCents: billingOrders.totalAmountCents,
        taxAmountCents: billingOrders.taxAmountCents,
        refundedAmountCents: billingOrders.refundedAmountCents,
        grantedCreditMicros: billingOrders.grantedCreditMicros,
        createdAt: billingOrders.createdAt,
      }).from(billingOrders).innerJoin(users, eq(users.id, billingOrders.userId))
        .orderBy(desc(billingOrders.createdAt)).limit(20),
      db.select({
        userId: billingSubscriptions.userId,
        userName: users.name,
        userEmail: users.email,
        subscriptionId: billingSubscriptions.providerSubscriptionId,
        provider: billingSubscriptions.provider,
        plan: billingSubscriptions.plan,
        status: billingSubscriptions.status,
        cancelAtPeriodEnd: billingSubscriptions.cancelAtPeriodEnd,
        currentPeriodEnd: billingSubscriptions.currentPeriodEnd,
        paidThrough: billingSubscriptions.paidThrough,
        updatedAt: billingSubscriptions.updatedAt,
      }).from(billingSubscriptions).innerJoin(users, eq(users.id, billingSubscriptions.userId))
        .orderBy(desc(billingSubscriptions.updatedAt)).limit(20),
      db.select({
        day: sql<string>`date_trunc('day', ${billingOrders.paidAt})::text`,
        totalCents: sql<number>`sum(${billingOrders.totalAmountCents})::bigint`,
        payments: sql<number>`count(*)::int`,
      }).from(billingOrders).where(orderFilter)
        .groupBy(sql`date_trunc('day', ${billingOrders.paidAt})`)
        .orderBy(sql`date_trunc('day', ${billingOrders.paidAt})`),
      billingSettings(),
      db.select({
        providerEventId: billingWebhookEvents.providerEventId,
        provider: billingWebhookEvents.provider,
        type: billingWebhookEvents.type,
        resourceId: billingWebhookEvents.resourceId,
        error: billingWebhookEvents.error,
        receivedAt: billingWebhookEvents.receivedAt,
      }).from(billingWebhookEvents).where(eq(billingWebhookEvents.status, 'failed'))
        .orderBy(desc(billingWebhookEvents.receivedAt)).limit(20),
      db.select({
        userId: billingAccounts.userId,
        userName: users.name,
        userEmail: users.email,
        holdAt: billingAccounts.holdAt,
        holdReason: billingAccounts.holdReason,
        holdReference: billingAccounts.holdReference,
      }).from(billingAccounts).innerJoin(users, eq(users.id, billingAccounts.userId))
        .where(and(isNotNull(billingAccounts.holdAt), isNull(billingAccounts.holdClearedAt)))
        .orderBy(desc(billingAccounts.holdAt)),
    ])
    const subscribers = subscriberTotals(subscriberCounts)
    const orderTotals = totals[0]
    return {
      range,
      stripe: { mode: stripeMode() },
      appStore: acceptedAppStoreEnvironments().length ? { environments: acceptedAppStoreEnvironments() } : null,
      totals: {
        grossCollectedCents: Number(orderTotals?.grossCollectedCents ?? 0),
        salesBeforeTaxCents: Number(orderTotals?.salesBeforeTaxCents ?? 0),
        taxCollectedCents: Number(orderTotals?.taxCollectedCents ?? 0),
        platformFeesCents: Number(orderTotals?.platformFeesCents ?? 0),
        processingFeesCents: Number(orderTotals?.processingFeesCents ?? 0),
        refundedCents: Number(orderTotals?.refundedCents ?? 0),
        creditsGrantedMicros: Number(orderTotals?.creditsGrantedMicros ?? 0),
        payments: Number(orderTotals?.payments ?? 0),
        topUps: Number(orderTotals?.topUps ?? 0),
        activeSubscribers: subscribers.eight + subscribers.fat,
        monthlyRecurringCents: subscribers.monthlyRecurringCents,
        canceling: subscribers.canceling,
        pastDue: subscribers.pastDue,
        holds: Number(holds[0]?.count ?? 0),
        failedWebhooks: Number(failedEvents[0]?.count ?? 0),
      },
      subscribers: { eight: subscribers.eight, fat: subscribers.fat, appStore: subscribers.appStore },
      trend: trend.map((item) => ({ ...item, totalCents: Number(item.totalCents), payments: Number(item.payments) })),
      recentOrders: recentOrders.map((order) => ({ ...order, product: productKind(order.provider, order.productId) })),
      recentSubscriptions,
      failedEvents: failedWebhookRows,
      holds: holdRows,
      reconciliation: {
        lastReconciledAt: settings.lastReconciledAt,
        lastError: settings.lastReconcileError,
      },
    }
  })

  app.get('/api/admin/billing/settings', async (request) => {
    requireAdmin(request)
    return billingSettings()
  })

  app.patch('/api/admin/billing/settings', async (request) => {
    const admin = requireAdmin(request)
    const patch = settingsPatchSchema.parse(request.body)
    const current = await billingSettings()
    const next = { ...current, ...patch }
    const { saved, changes } = await db.transaction(async (tx) => {
      const [saved] = await tx.insert(applicationSettings).values({ key: 'billing', value: next, updatedBy: admin.id })
        .onConflictDoUpdate({
          target: applicationSettings.key,
          set: { value: sql`${applicationSettings.value} || ${JSON.stringify(patch)}::jsonb`, updatedBy: admin.id, updatedAt: new Date() },
        }).returning({ value: applicationSettings.value })
      if (patch.babyStorageLimitBytes !== undefined) {
        const storage = { defaultStorageLimitBytes: patch.babyStorageLimitBytes }
        await tx.insert(applicationSettings).values({ key: 'auth', value: parseAuthSettings(storage), updatedBy: admin.id })
          .onConflictDoUpdate({
            target: applicationSettings.key,
            set: { value: sql`${applicationSettings.value} || ${JSON.stringify(storage)}::jsonb`, updatedBy: admin.id, updatedAt: new Date() },
          })
      }
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.defaults.update', targetType: 'billing', targetId: 'defaults',
        metadata: { previous: current, next: patch },
      })
      if (patch.babyStorageLimitBytes === undefined && patch.eightStorageLimitBytes === undefined && patch.fatStorageLimitBytes === undefined) {
        return { saved, changes: [] }
      }
      const userRows = await tx.select({ id: users.id }).from(users)
      const changedIds: string[] = []
      for (const { id } of userRows) {
        if (await refreshStorageLimit(tx, id)) changedIds.push(id)
      }
      const changes = changedIds.length > 0
        ? await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
          .where(inArray(users.id, changedIds)).returning({ userId: users.id, revision: users.stateRevision })
        : []
      return { saved, changes }
    })
    invalidateApplicationSetting(['billing', 'auth'])
    await Promise.all(changes.map((change) => publishStateChange({ ...change, scopes: ['billing', 'usage'] })))
    return parseBillingSettings(saved!.value)
  })

  app.get('/api/admin/billing/signup-promo', async (request) => {
    requireAdmin(request)
    const settings = await loadSignupPromoSettings()
    return { settings, usage: await loadSignupPromoUsage(settings) }
  })

  app.patch('/api/admin/billing/signup-promo', async (request) => {
    const admin = requireAdmin(request)
    const patch = signupPromoPatchSchema.parse(request.body)
    const current = await loadSignupPromoSettings()
    const next = signupPromoSettingsSchema.parse({ ...current, ...patch })
    await db.transaction(async (tx) => {
      await tx.insert(applicationSettings).values({ key: SIGNUP_PROMO_SETTINGS_KEY, value: next, updatedBy: admin.id })
        .onConflictDoUpdate({
          target: applicationSettings.key,
          set: { value: next, updatedBy: admin.id, updatedAt: new Date() },
        })
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.signup_promo.update', targetType: 'billing', targetId: 'signup_promo',
        metadata: { previous: current, next: patch },
      })
    })
    invalidateApplicationSetting(SIGNUP_PROMO_SETTINGS_KEY)
    return { settings: next, usage: await loadSignupPromoUsage(next) }
  })

  app.get('/api/admin/billing/users', async (request) => {
    requireAdmin(request)
    const now = new Date()
    const weekStart = utcWeekStart(now)
    const dayStart = utcDayStart(now)
    const fiveHourCutoff = new Date(now.getTime() - FIVE_HOURS_MS)
    const [
      userRows,
      accountRows,
      settings,
      subscriptionRows,
      weeklyRows,
      fiveHourRows,
      pendingFiveHourRows,
      dailyRows,
      paymentRows,
      availableResetRows,
    ] = await Promise.all([
      db.select({ id: users.id, role: users.role }).from(users),
      db.select({
        userId: billingAccounts.userId,
        planOverride: billingAccounts.planOverride,
        weeklyLimitOverrideMicros: billingAccounts.weeklyLimitOverrideMicros,
        fiveHourLimitOverrideMicros: billingAccounts.fiveHourLimitOverrideMicros,
        dailyLimitOverrideMicros: billingAccounts.dailyLimitOverrideMicros,
        storageLimitOverrideBytes: billingAccounts.storageLimitOverrideBytes,
        holdAt: billingAccounts.holdAt,
        holdClearedAt: billingAccounts.holdClearedAt,
        holdReason: billingAccounts.holdReason,
        holdReference: billingAccounts.holdReference,
        appStoreSandboxAllowed: billingAccounts.appStoreSandboxAllowed,
      }).from(billingAccounts),
      billingSettings(),
      db.select({
        userId: billingSubscriptions.userId,
        plan: billingSubscriptions.plan,
        paidPlan: billingSubscriptions.paidPlan,
        status: billingSubscriptions.status,
        paidThrough: billingSubscriptions.paidThrough,
      }).from(billingSubscriptions),
      db.select({
        userId: weeklyUsagePeriods.userId,
        spentMicros: weeklyUsagePeriods.spentMicros,
      }).from(weeklyUsagePeriods).where(eq(weeklyUsagePeriods.periodStart, weekStart)),
      db.select({
        userId: fiveHourUsagePeriods.userId,
        periodStart: fiveHourUsagePeriods.periodStart,
        spentMicros: fiveHourUsagePeriods.spentMicros,
      }).from(fiveHourUsagePeriods).where(gt(fiveHourUsagePeriods.periodStart, fiveHourCutoff)),
      db.select({
        userId: budgetReservations.userId,
        fiveHourPeriodStart: budgetReservations.fiveHourPeriodStart,
        fiveHourReservedMicros: budgetReservations.fiveHourReservedMicros,
      }).from(budgetReservations).where(and(
        eq(budgetReservations.status, 'pending'),
        gt(budgetReservations.fiveHourPeriodStart, fiveHourCutoff),
      )),
      db.select({
        userId: dailyUsagePeriods.userId,
        spentMicros: dailyUsagePeriods.spentMicros,
      }).from(dailyUsagePeriods).where(eq(dailyUsagePeriods.periodStart, dayStart)),
      db.select({
        userId: billingOrders.userId,
        paidCents: sql<number>`coalesce(sum(greatest(${billingOrders.netAmountCents} - ${billingOrders.refundedAmountCents}, 0)), 0)::bigint`,
        firstPaidAt: sql<Date | null>`min(${billingOrders.paidAt}) filter (where ${billingOrders.netAmountCents} > ${billingOrders.refundedAmountCents})`
          .mapWith(billingOrders.paidAt),
      }).from(billingOrders).where(and(
        isNotNull(billingOrders.paidAt),
        inArray(billingOrders.status, ['paid', 'refunded']),
      )).groupBy(billingOrders.userId),
      db.select({
        userId: billingUsageResets.userId,
        count: sql<number>`count(*)::int`,
      }).from(billingUsageResets).where(and(
        isNull(billingUsageResets.usedAt),
        isNull(billingUsageResets.revokedAt),
        gt(billingUsageResets.expiresAt, now),
      )).groupBy(billingUsageResets.userId),
    ])
    const data = buildAdminBillingUserSummaries({
      now,
      settings,
      users: userRows,
      accounts: accountRows,
      subscriptions: subscriptionRows,
      weeklyPeriods: weeklyRows,
      fiveHourPeriods: fiveHourRows,
      pendingFiveHourReservations: pendingFiveHourRows,
      dailyPeriods: dailyRows,
      payments: paymentRows,
      availableWeeklyResets: availableResetRows,
    })
    // Whether this server accepts App Store sandbox purchases, which the per-account flag gates.
    return { data, appStoreSandbox: acceptedAppStoreEnvironments().includes('sandbox') }
  })

  app.patch('/api/admin/billing/users/:id/plan', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { plan } = z.object({ plan: z.enum(['baby', 'eight', 'fat']).nullable() }).parse(request.body)
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1)
    if (!user) throw new AppError(404, 'user_not_found', 'User not found')
    const result = await db.transaction(async (tx) => {
      const [account] = await tx.select({ planOverride: billingAccounts.planOverride })
        .from(billingAccounts).where(eq(billingAccounts.userId, id)).limit(1)
      await tx.insert(billingAccounts).values({ userId: id, planOverride: plan })
        .onConflictDoUpdate({
          target: billingAccounts.userId,
          set: { planOverride: plan, updatedAt: new Date() },
        })
      await refreshStorageLimit(tx, id)
      const entitlements = await loadBillingEntitlements(tx, id)
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id,
        action: plan === null ? 'billing.plan.reset' : 'billing.plan.update',
        targetType: 'user', targetId: id,
        metadata: {
          previousPlanOverride: account?.planOverride ?? null,
          planOverride: plan,
          subscriptionPlan: entitlements.subscriptionPlan,
          effectivePlan: entitlements.plan,
        },
      })
      const [revision] = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
        .where(eq(users.id, id)).returning({ userId: users.id, revision: users.stateRevision })
      return { revision, entitlements }
    })
    if (result.revision) await publishStateChange({ ...result.revision, scopes: ['billing', 'usage'] })
    return {
      subscriptionPlan: result.entitlements.subscriptionPlan,
      plan: result.entitlements.plan,
      planOverridden: result.entitlements.planOverridden,
    }
  })

  app.patch('/api/admin/billing/users/:id/weekly-limit', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { weeklyLimitMicros } = z.object({
      weeklyLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    }).parse(request.body)
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1)
    if (!user) throw new AppError(404, 'user_not_found', 'User not found')
    await db.transaction(async (tx) => {
      await tx.insert(billingAccounts).values({ userId: id, weeklyLimitOverrideMicros: weeklyLimitMicros })
        .onConflictDoUpdate({
          target: billingAccounts.userId,
          set: { weeklyLimitOverrideMicros: weeklyLimitMicros, updatedAt: new Date() },
        })
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id,
        action: weeklyLimitMicros === null ? 'billing.weekly_limit.reset' : 'billing.weekly_limit.update',
        targetType: 'user', targetId: id, metadata: { weeklyLimitMicros },
      })
    })
    await notifyBillingChange(id)
    return { weeklyLimitMicros }
  })

  app.patch('/api/admin/billing/users/:id/daily-limit', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { dailyLimitMicros } = z.object({
      dailyLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    }).parse(request.body)
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1)
    if (!user) throw new AppError(404, 'user_not_found', 'User not found')
    await db.transaction(async (tx) => {
      await tx.insert(billingAccounts).values({ userId: id, dailyLimitOverrideMicros: dailyLimitMicros })
        .onConflictDoUpdate({
          target: billingAccounts.userId,
          set: { dailyLimitOverrideMicros: dailyLimitMicros, updatedAt: new Date() },
        })
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id,
        action: dailyLimitMicros === null ? 'billing.daily_limit.reset' : 'billing.daily_limit.update',
        targetType: 'user', targetId: id, metadata: { dailyLimitMicros },
      })
    })
    await notifyBillingChange(id)
    return { dailyLimitMicros }
  })

  app.patch('/api/admin/billing/users/:id/five-hour-limit', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { fiveHourLimitMicros } = z.object({
      fiveHourLimitMicros: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    }).parse(request.body)
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1)
    if (!user) throw new AppError(404, 'user_not_found', 'User not found')
    await db.transaction(async (tx) => {
      await tx.insert(billingAccounts).values({ userId: id, fiveHourLimitOverrideMicros: fiveHourLimitMicros })
        .onConflictDoUpdate({
          target: billingAccounts.userId,
          set: { fiveHourLimitOverrideMicros: fiveHourLimitMicros, updatedAt: new Date() },
        })
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id,
        action: fiveHourLimitMicros === null ? 'billing.five_hour_limit.reset' : 'billing.five_hour_limit.update',
        targetType: 'user', targetId: id, metadata: { fiveHourLimitMicros },
      })
    })
    await notifyBillingChange(id)
    return { fiveHourLimitMicros }
  })

  app.patch('/api/admin/billing/users/:id/storage-limit', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { storageLimitBytes } = z.object({
      storageLimitBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    }).parse(request.body)
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1)
    if (!user) throw new AppError(404, 'user_not_found', 'User not found')
    const change = await db.transaction(async (tx) => {
      await tx.insert(billingAccounts).values({ userId: id, storageLimitOverrideBytes: storageLimitBytes })
        .onConflictDoUpdate({
          target: billingAccounts.userId,
          set: { storageLimitOverrideBytes: storageLimitBytes, updatedAt: new Date() },
        })
      await refreshStorageLimit(tx, id)
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id,
        action: storageLimitBytes === null ? 'billing.storage_limit.reset' : 'billing.storage_limit.update',
        targetType: 'user', targetId: id, metadata: { storageLimitBytes },
      })
      const [revision] = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
        .where(eq(users.id, id)).returning({ userId: users.id, revision: users.stateRevision })
      return revision
    })
    if (change) await publishStateChange({ ...change, scopes: ['billing', 'usage'] })
    const entitlements = await getBillingEntitlements(id)
    return {
      storageLimitBytes: entitlements.storageLimitBytes,
      storageLimitOverridden: entitlements.storageLimitOverridden,
    }
  })

  // Confirms the App Store notification URL for an environment reaches this server's webhook.
  app.post('/api/admin/billing/app-store/test-notification', async (request, reply) => {
    const admin = requireAdmin(request)
    const { environment } = z.object({ environment: z.enum(['production', 'sandbox']) }).parse(request.body)
    if (!acceptedAppStoreEnvironments().includes(environment)) {
      throw new AppError(409, 'app_store_environment_not_supported', 'This server does not accept that App Store environment')
    }
    try {
      await getAppStoreGateway().requestTestNotification(environment)
    } catch (error) {
      throw new AppError(502, 'app_store_unavailable', `The App Store refused the request: ${error instanceof Error ? error.message : String(error)}`)
    }
    await db.insert(auditEvents).values({
      id: newId(), actorUserId: admin.id, action: 'billing.app_store.test_notification', targetType: 'billing', targetId: environment, metadata: {},
    })
    reply.code(202)
    return { requested: true }
  })

  // Lets an account's App Store sandbox purchases (TestFlight, App Review) grant a plan.
  app.patch('/api/admin/billing/users/:id/app-store-sandbox', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { allowed } = z.object({ allowed: z.boolean() }).parse(request.body)
    const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, id)).limit(1)
    if (!user) throw new AppError(404, 'user_not_found', 'User not found')
    const revision = await db.transaction(async (tx) => {
      const [account] = await tx.select({ allowed: billingAccounts.appStoreSandboxAllowed })
        .from(billingAccounts).where(eq(billingAccounts.userId, id)).limit(1).for('update')
      await tx.insert(billingAccounts).values({ userId: id, appStoreSandboxAllowed: allowed })
        .onConflictDoUpdate({
          target: billingAccounts.userId,
          set: { appStoreSandboxAllowed: allowed, updatedAt: new Date() },
        })
      const revoked = allowed ? false : await revokeSandboxSubscriptions(tx, id)
      if (revoked) await refreshStorageLimit(tx, id)
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.app_store_sandbox.update', targetType: 'user', targetId: id,
        metadata: { previous: account?.allowed ?? false, allowed, revokedSubscriptions: revoked },
      })
      const [change] = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` })
        .where(eq(users.id, id)).returning({ userId: users.id, revision: users.stateRevision })
      return change
    })
    if (revision) await publishStateChange({ ...revision, scopes: ['billing', 'usage'] })
    return { appStoreSandboxAllowed: allowed }
  })

  app.post('/api/admin/billing/users/:id/clear-hold', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const { note } = z.object({ note: z.string().trim().min(1).max(1_000) }).parse(request.body)
    const [account] = await db.select().from(billingAccounts).where(eq(billingAccounts.userId, id)).limit(1)
    if (!account?.holdAt || account.holdClearedAt) throw new AppError(409, 'billing_hold_missing', 'This user is not on billing hold')
    await db.transaction(async (tx) => {
      await tx.update(billingAccounts).set({
        holdClearedAt: new Date(), holdClearedBy: admin.id, updatedAt: new Date(),
      }).where(eq(billingAccounts.userId, id))
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.hold.clear', targetType: 'user', targetId: id,
        metadata: { note, reason: account.holdReason, reference: account.holdReference },
      })
    })
    await notifyBillingChange(id)
    return { cleared: true }
  })

  app.get('/api/admin/billing/custom-limits', async (request) => {
    requireAdmin(request)
    const rows = await db.select().from(billingCustomLimits).orderBy(billingCustomLimits.createdAt)
    return { data: rows.map(customLimitResponse) }
  })

  app.get('/api/admin/billing/custom-limits/:id/usage', async (request) => {
    requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const [limit] = await db.select().from(billingCustomLimits).where(eq(billingCustomLimits.id, id)).limit(1)
    if (!limit) throw new AppError(404, 'custom_limit_not_found', 'Custom limit not found')
    const now = new Date()
    const usage = await db.transaction((tx) => loadCustomLimitUserUsage(tx, limit, now))
    const people = usage.length
      ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, usage.map((row) => row.userId)))
      : []
    const byId = new Map(people.map((person) => [person.id, person]))
    const data = usage.flatMap((row) => {
      const person = byId.get(row.userId)
      if (!person) return []
      const usedMicros = row.ownSpentMicros + row.sharedSpentMicros
      return [{ ...row, name: person.name, email: person.email, usedMicros, remainingMicros: Math.max(0, limit.limitMicros - usedMicros - row.pendingMicros) }]
    }).sort((a, b) => b.usedMicros + b.pendingMicros - (a.usedMicros + a.pendingMicros) || a.name.localeCompare(b.name))
    return {
      limitMicros: limit.limitMicros,
      sharedLimitMicros: sharedCustomLimitMicros(limit),
      resetsAt: customLimitResetAt(limit.period, now)?.toISOString() ?? null,
      data,
    }
  })

  app.post('/api/admin/billing/custom-limits', async (request, reply) => {
    const admin = requireAdmin(request)
    const input = customLimitSchema.parse(request.body)
    await assertCustomLimitReferences(input)
    const limit = await db.transaction(async (tx) => {
      const [created] = await tx.insert(billingCustomLimits).values({ id: newId(), ...input, createdBy: admin.id }).returning()
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.custom_limit.create', targetType: 'billing_custom_limit', targetId: created!.id,
        metadata: { next: input },
      })
      return created!
    })
    await notifyCustomLimitChange(limit)
    reply.code(201)
    return customLimitResponse(limit)
  })

  app.patch('/api/admin/billing/custom-limits/:id', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const input = customLimitSchema.parse(request.body)
    await assertCustomLimitReferences(input)
    const result = await db.transaction(async (tx) => {
      const [previous] = await tx.select().from(billingCustomLimits).where(eq(billingCustomLimits.id, id)).for('update')
      if (!previous) throw new AppError(404, 'custom_limit_not_found', 'Custom limit not found')
      const [updated] = await tx.update(billingCustomLimits).set({ ...input, updatedAt: new Date() })
        .where(eq(billingCustomLimits.id, id)).returning()
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.custom_limit.update', targetType: 'billing_custom_limit', targetId: id,
        metadata: { previous: customLimitResponse(previous), next: input },
      })
      return { previous, updated: updated! }
    })
    await notifyCustomLimitChange(result.previous, result.updated)
    return customLimitResponse(result.updated)
  })

  app.delete('/api/admin/billing/custom-limits/:id', async (request, reply) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const previous = await db.transaction(async (tx) => {
      const [deleted] = await tx.delete(billingCustomLimits).where(eq(billingCustomLimits.id, id)).returning()
      if (!deleted) throw new AppError(404, 'custom_limit_not_found', 'Custom limit not found')
      await tx.insert(auditEvents).values({
        id: newId(), actorUserId: admin.id, action: 'billing.custom_limit.delete', targetType: 'billing_custom_limit', targetId: id,
        metadata: { previous: customLimitResponse(deleted) },
      })
      return deleted
    })
    await notifyCustomLimitChange(previous)
    reply.code(204)
  })

  app.get('/api/admin/billing/usage-resets', async (request) => {
    requireAdmin(request)
    return listAdminUsageResetGrants()
  })

  app.post('/api/admin/billing/usage-resets', async (request, reply) => {
    const admin = requireAdmin(request)
    const input = grantUsageResetsSchema.parse(request.body)
    const grant = await grantUsageResets({
      actorUserId: admin.id,
      target: input.target,
      userId: input.userId,
      plans: input.plans,
      quantityPerUser: input.quantityPerUser,
      expiresAt: input.expiresAt ? new Date(input.expiresAt) : undefined,
      note: input.note,
    })
    reply.code(201)
    return grant
  })

  app.get('/api/admin/billing/usage-resets/:id/recipients', async (request) => {
    requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    return listAdminUsageResetGrantRecipients(id)
  })

  app.post('/api/admin/billing/usage-resets/:id/revoke', async (request) => {
    const admin = requireAdmin(request)
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    return revokeUsageResetGrant(id, admin.id)
  })

  app.post('/api/admin/billing/usage-resets/items/:resetId/revoke', async (request) => {
    const admin = requireAdmin(request)
    const { resetId } = z.object({ resetId: z.string().uuid() }).parse(request.params)
    return revokeUsageReset(resetId, admin.id)
  })

  app.post('/api/admin/billing/reconcile', async (request, reply) => {
    requireAdmin(request)
    await maintenanceQueue.add('billing-reconcile', { type: 'billing-reconcile' }, {
      jobId: `billing-reconcile-manual-${Date.now()}`,
      attempts: 3,
      removeOnComplete: 20,
      removeOnFail: 100,
    })
    reply.code(202)
    return { queued: true }
  })
}
