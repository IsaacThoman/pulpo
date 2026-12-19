import { and, eq, gte, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import type { ResponseUsage } from '@pulpo/contracts'
import { getConfig } from '../config.js'
import { db } from '../database/client.js'
import {
  agentRuns,
  apiKeys,
  budgetReservationAllowanceFunders,
  budgetReservationCustomFunders,
  budgetReservations,
  budgetReservationFunders,
  creditLedger,
  fiveHourUsagePeriods,
  generationAttempts,
  modelPricingVersions,
  requestLogs,
  responses,
  usageEvents,
  users,
  weeklyUsagePeriods,
  poolMembers,
  billingAccounts,
  toolExecutions,
} from '../database/schema.js'
import { AppError } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import {
  bumpAccountRevisions,
  publishScopedStateChanges,
} from '../friends/sync.js'
import { usageNotificationFriendIds } from '../usage/visibility.js'
import {
  calculateCostMicros,
  budgetOutputReservation,
  type Pricing,
} from './pricing.js'
import { itemizeUsageCost } from './cost-breakdown.js'
import { loadBillingEntitlements, loadPendingUserReservations, type BillingEntitlements } from '../billing/entitlements.js'
import { addDailyUsage, DAILY_SPEND_LIMIT_CODE, dailySpendLimitMessage, loadDailySpend, type DailySpendPreloaded } from '../billing/usage-tiers.js'
import { queueAutoTopUpChecks } from '../billing/auto-top-up.js'
import {
  allocateCustomSettlementMicros,
  customFundingKey,
  loadCustomFunding,
  recordCustomLimitSpend,
  responseLimitModelIds,
  type CustomFundingSource,
} from '../billing/custom-limits.js'
import {
  allocateReservationMicros,
  allocateResizedReservationMicros,
  allocateSettlementMicros,
  availableAccountBalanceMicros,
  allocatePoolBalanceMicros,
  allocateProportionallyMicros,
  allocateSharedAllowanceMicros,
  allocateSharedSettlementMicros,
  allocateInOrderMicros,
  totalMicros,
} from '../billing/allocation.js'
import { emptyPoolAllowance, loadBillingSettingsTx, loadPoolAllowance, recordSharedUsage } from '../billing/shared-allowance.js'
import { activePoolMembers, activePoolMembership, pendingFundingByUser } from '../pools/service.js'
import { scheduleAnalyticsFinalization } from '../analytics/capture.js'

export interface ActivePricing extends Pricing {
  id: string
}

export async function getActivePricing(modelId: string): Promise<ActivePricing> {
  const now = new Date()
  const [row] = await db
    .select()
    .from(modelPricingVersions)
    .where(and(
      eq(modelPricingVersions.modelId, modelId),
      lte(modelPricingVersions.effectiveFrom, now),
      or(isNull(modelPricingVersions.effectiveTo), gte(modelPricingVersions.effectiveTo, now)),
    ))
    .orderBy(sql`${modelPricingVersions.effectiveFrom} desc`)
    .limit(1)
  if (!row) throw new AppError(409, 'pricing_not_configured', 'The selected model has no active pricing')
  return row
}

export async function reserveBudget(input: {
  responseId: string
  userId: string
  apiKeyId?: string | null
  requestInput: unknown
  maxOutputTokens: number
  minimumOutputReservationTokens?: number
  pricing: ActivePricing
  /** Optional known model IDs for custom limit matching to skip querying the response row. */
  modelIds?: readonly string[]
}): Promise<{ amountMicros: number; maxOutputTokens: number }> {
  const fundingUserIds = new Set([input.userId])
  try {
    return await reserveBudgetTransaction(input, fundingUserIds)
  } finally {
    // Pending reservations lower the available balance, and a refused request may be
    // the first sign it fell below the threshold.
    void queueAutoTopUpChecks(fundingUserIds)
  }
}

/** Holds subscription usage and credits for a fixed-price action without a chat response. */
export async function reserveMeteredBudget(input: { userId: string; costMicros: number }): Promise<string> {
  if (!Number.isSafeInteger(input.costMicros) || input.costMicros <= 0) throw new AppError(400, 'invalid_metered_cost', 'Metered usage cost is invalid')
  const reservationId = newId()
  const fundingUserIds = new Set([input.userId])
  try {
    await reserveBudgetTransaction({ ...input, reservationId }, fundingUserIds)
    return reservationId
  } finally {
    void queueAutoTopUpChecks(fundingUserIds)
  }
}

function reserveBudgetTransaction(
  input: Parameters<typeof reserveBudget>[0] | { reservationId: string; userId: string; costMicros: number },
  fundingUserIds: Set<string>,
): Promise<{ amountMicros: number; maxOutputTokens: number }> {
  return db.transaction(async (tx) => {
    const response = 'responseId' in input ? input : null
    const membership = await activePoolMembership(tx, input.userId)
    if (membership) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pool:${membership.pool.id}`}))`)
    const poolRows = membership ? await activePoolMembers(tx, membership.pool.id) : []
    const participantIds = membership ? poolRows.map((row) => row.user.id).sort() : [input.userId]
    const lockedUsers = await tx.select().from(users).where(inArray(users.id, participantIds)).orderBy(users.id).for('update')
    const user = lockedUsers.find((row) => row.id === input.userId)
    if (!user || user.blocked) throw new AppError(403, 'account_blocked', 'The account cannot make requests')
    const now = new Date()
    const billingEnabled = getConfig().PULPO_BILLING_ENABLED
    const [billingSettings, accountRows, pendingByUser, pendingReservations] = await Promise.all([
      billingEnabled ? loadBillingSettingsTx(tx) : Promise.resolve(undefined),
      tx.select().from(billingAccounts).where(inArray(billingAccounts.userId, participantIds)),
      pendingFundingByUser(tx, participantIds),
      billingEnabled ? loadPendingUserReservations(tx, input.userId) : Promise.resolve(undefined),
    ])
    const accountsByUserId = new Map(accountRows.map((row) => [row.userId, row]))
    const callerAccount = accountsByUserId.get(input.userId)
    const entitlements = await loadBillingEntitlements(tx, input.userId, now, {
      billingSettings,
      account: callerAccount,
      pendingBalanceMicros: pendingByUser.get(input.userId) ?? 0,
      pendingReservations,
    })
    if (entitlements.onHold) throw new AppError(403, 'billing_hold', 'Billing access is temporarily on hold')
    const held = new Set(accountRows.filter((row) => row.holdAt && !row.holdClearedAt).map((row) => row.userId))
    const balances = lockedUsers.filter((row) => !row.blocked && (row.id === input.userId || !held.has(row.id))).map((row) => ({
      userId: row.id,
      availableMicros: Math.max(0, availableAccountBalanceMicros({ balanceMicros: row.balanceMicros, pendingBalanceMicros: pendingByUser.get(row.id) ?? 0 })),
    }))
    const sharingOwnerIds = sharingCandidates(lockedUsers, held, input.userId)
    const peerEntitlements = new Map<string, BillingEntitlements>()
    const poolAllowance = sharingOwnerIds.length > 0
      ? await loadPoolAllowance(tx, input.userId, sharingOwnerIds, now, {
        billingSettings,
        pendingReservations,
        accountsByUserId,
        pendingBalanceByUserId: pendingByUser,
        peerEntitlements,
      })
      : emptyPoolAllowance()
    const modelIds = response
      ? (response.modelIds ?? await responseLimitModelIds(tx, response.responseId))
      : []
    const eligibleCustomSources = await loadCustomFunding(tx, {
      userId: user.id,
      plan: entitlements.plan,
      modelIds,
      sharingOwnerIds,
      now,
      peerEntitlements,
    })
    const customSources = response ? eligibleCustomSources : eligibleCustomSources.filter((source) => source.coversExtras)
    const capacity = await reservationCapacity(tx, { userId: user.id, role: user.role, apiKeyId: response?.apiKeyId, weeklyLimitMicros: entitlements.weeklyLimitMicros }, {
      ...customCapacity(customSources),
      otherMicros: Math.min(entitlements.weeklyRemainingMicros, entitlements.fiveHourRemainingMicros)
        + poolAllowance.availableMicros
        + balances.reduce((sum, row) => sum + row.availableMicros, 0),
      extraMicros: 0,
    }, { amountMicros: 0, customMicros: 0 }, {
      billingSettings,
      dailyLimitOverrideMicros: callerAccount?.dailyLimitOverrideMicros ?? null,
      pendingReservations,
    })
    const reservation = 'costMicros' in input
      ? (input.costMicros <= capacity.amountMicros ? { amountMicros: input.costMicros, maxOutputTokens: 0 } : null)
      : budgetOutputReservation({ ...input, capacityMicros: capacity.amountMicros })
    if (!reservation) {
      const message = !response && capacity.code === 'insufficient_balance'
        ? 'Insufficient balance for this request'
        : capacity.message
      throw new AppError(402, capacity.code, message)
    }
    const amount = reservation.amountMicros
    // Custom limit allowances are spent first; the rest is funded as before.
    const custom = allocateCustomFunding(amount, customSources)
    const customMicros = totalMicros(custom)
    const allocation = allocateReservationMicros(amount - customMicros, entitlements.weeklyRemainingMicros, entitlements.fiveHourRemainingMicros)
    const fiveHourPeriodStart = allocation.fiveHourMicros > 0 ? entitlements.fiveHourPeriodStart ?? new Date() : null
    const shared = allocateSharedAllowanceMicros(allocation.balanceMicros, poolAllowance.fiveHour.remainingMicros,
      poolAllowance.owners.map((owner) => ({ userId: owner.ownerUserId, availableMicros: owner.availableMicros })))
    const sharedMicros = totalMicros(shared)
    const balanceMicros = allocation.balanceMicros - sharedMicros
    const funding = allocatePoolBalanceMicros({ amountMicros: balanceMicros, callerUserId: input.userId, balances })
    for (const userId of funding.keys()) fundingUserIds.add(userId)
    if (balanceMicros > 0 && !funding.size) throw new AppError(402, 'insufficient_balance', 'Insufficient balance for the request')
    const reservationId = 'reservationId' in input ? input.reservationId : newId()
    await tx.insert(budgetReservations).values({
      id: reservationId,
      responseId: response?.responseId ?? null,
      userId: input.userId,
      apiKeyId: response?.apiKeyId,
      poolId: membership?.pool.id,
      amountMicros: amount,
      customReservedMicros: customMicros,
      weeklyPeriodStart: allocation.weeklyMicros > 0 ? entitlements.weeklyPeriodStart : null,
      weeklyReservedMicros: allocation.weeklyMicros,
      fiveHourPeriodStart,
      fiveHourReservedMicros: allocation.fiveHourMicros,
      sharedReservedMicros: sharedMicros,
      sharedFiveHourPeriodStart: sharedMicros > 0 ? poolAllowance.fiveHour.periodStart ?? new Date() : null,
      balanceReservedMicros: balanceMicros,
      extraReservedMicros: response ? 0 : amount,
    })
    if (funding.size) await tx.insert(budgetReservationFunders).values([...funding].map(([userId, reservedMicros]) => ({ reservationId, userId, reservedMicros })))
    if (shared.size) await tx.insert(budgetReservationAllowanceFunders).values(poolAllowance.owners.filter((owner) => shared.has(owner.ownerUserId)).map((owner) => ({
      reservationId, ownerUserId: owner.ownerUserId, weeklyPeriodStart: owner.weeklyPeriodStart, reservedMicros: shared.get(owner.ownerUserId)!,
    })))
    await insertCustomFunders(tx, reservationId, customSources, custom)
    if (response) await tx.update(responses).set({ pricingVersionId: response.pricing.id }).where(eq(responses.id, response.responseId))
    return reservation
  })
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Allowances that don't cover extras fund at most `inferenceMicros` of the amount. */
function allocateCustomFunding(amountMicros: number, sources: CustomFundingSource[], inferenceMicros = amountMicros): Map<string, number> {
  return allocateInOrderMicros(amountMicros, sources.map((source) => ({ key: customFundingKey(source), availableMicros: source.availableMicros, coversExtras: source.coversExtras })), inferenceMicros)
}

/** What the allowances can fund in total, split by whether they cover extras. */
function customCapacity(sources: CustomFundingSource[]): { coveringMicros: number; inferenceOnlyMicros: number } {
  return {
    coveringMicros: totalMicros(allocateCustomFunding(Number.MAX_SAFE_INTEGER, sources.filter((source) => source.coversExtras))),
    inferenceOnlyMicros: totalMicros(allocateCustomFunding(Number.MAX_SAFE_INTEGER, sources.filter((source) => !source.coversExtras))),
  }
}

async function insertCustomFunders(tx: Transaction, reservationId: string, sources: CustomFundingSource[], allocation: Map<string, number>): Promise<void> {
  const rows = sources.filter((source) => (allocation.get(customFundingKey(source)) ?? 0) > 0).map((source) => ({
    reservationId, limitId: source.limitId, ownerUserId: source.ownerUserId, periodStart: source.periodStart, coversExtras: source.coversExtras, reservedMicros: allocation.get(customFundingKey(source))!,
  }))
  if (rows.length) await tx.insert(budgetReservationCustomFunders).values(rows)
}

/**
 * Allowances a resized reservation can draw on, in spend order. What it already holds
 * stays available; fresh draws come only from the periods it drew in, so crossing a
 * reset never acquires a new allowance.
 */
function resizedCustomSources(
  current: Array<typeof budgetReservationCustomFunders.$inferSelect>,
  fresh: CustomFundingSource[],
): CustomFundingSource[] {
  const held = new Map(current.map((row) => [customFundingKey(row), row]))
  const freshKeys = new Set(fresh.map(customFundingKey))
  const heldOnly = current.filter((row) => !freshKeys.has(customFundingKey(row)))
    .map((row) => ({ limitId: row.limitId, ownerUserId: row.ownerUserId, periodStart: row.periodStart, coversExtras: row.coversExtras, availableMicros: row.reservedMicros }))
  return [...heldOnly, ...fresh.map((source) => {
    const row = held.get(customFundingKey(source))
    if (!row) return source
    const samePeriod = row.periodStart?.getTime() === source.periodStart?.getTime()
    return { ...source, periodStart: row.periodStart, availableMicros: row.reservedMicros + (samePeriod ? source.availableMicros : 0) }
  })]
}

/** Other pool members whose shared allowance the caller may draw on. */
function sharingCandidates(lockedUsers: Array<{ id: string; blocked: boolean }>, held: Set<string>, callerUserId: string): string[] {
  return lockedUsers.filter((row) => row.id !== callerUserId && !row.blocked && !held.has(row.id)).map((row) => row.id)
}

async function addWeeklyUsage(tx: Transaction, userId: string, periodStart: Date, micros: number): Promise<void> {
  await tx.insert(weeklyUsagePeriods).values({ userId, periodStart, spentMicros: micros }).onConflictDoUpdate({
    target: [weeklyUsagePeriods.userId, weeklyUsagePeriods.periodStart],
    set: { spentMicros: sql`${weeklyUsagePeriods.spentMicros} + ${micros}`, updatedAt: new Date() },
  })
}

/**
 * Called only after locking the billing users, so pending holds cannot race.
 * `funding` splits what the account can fund into custom limit allowances, by whether
 * they cover extras, and the rest; `extraMicros` is the part held for extras.
 */
async function reservationCapacity(tx: Transaction, caller: {
  userId: string
  role: string
  apiKeyId: string | null | undefined
  weeklyLimitMicros: number
}, funding: { coveringMicros: number; inferenceOnlyMicros: number; otherMicros: number; extraMicros: number }, current = { amountMicros: 0, customMicros: 0 }, dailyPreloaded?: DailySpendPreloaded) {
  const currentReservationMicros = current.amountMicros
  let capacity = { amountMicros: funding.otherMicros, code: 'insufficient_balance', message: 'Insufficient balance for input and the minimum output allowance' }
  // Like the API key budgets, capacity is the reservation's total size, so the
  // daily remainder excludes the reservation being resized. Custom limit
  // allowances are included usage, so the daily cap only limits the rest.
  const daily = await loadDailySpend(tx, {
    ...caller,
    currentReservationMicros: current.amountMicros - current.customMicros,
    preloaded: dailyPreloaded,
  })
  if (daily?.remainingMicros != null && daily.remainingMicros < capacity.amountMicros) {
    capacity = { amountMicros: daily.remainingMicros, code: DAILY_SPEND_LIMIT_CODE, message: dailySpendLimitMessage(daily) }
  }
  // Allowances that don't cover extras add capacity only once the extras are funded otherwise.
  const extrasFunded = funding.extraMicros - funding.coveringMicros <= Math.max(0, capacity.amountMicros)
  capacity = { ...capacity, amountMicros: capacity.amountMicros + funding.coveringMicros + (extrasFunded ? funding.inferenceOnlyMicros : 0) }
  const apiKeyId = caller.apiKeyId
  if (!apiKeyId) return capacity
  const [key] = await tx.select().from(apiKeys).where(eq(apiKeys.id, apiKeyId)).for('update')
  if (!key || key.status !== 'active') throw new AppError(401, 'invalid_api_key', 'Invalid API key', 'authentication_error')
  const now = new Date()
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const [spent] = await tx.select({
    monthly: sql<number>`coalesce(sum(${usageEvents.costMicros}) filter (where ${gte(usageEvents.createdAt, monthStart)}), 0)::bigint`,
    lifetime: sql<number>`coalesce(sum(${usageEvents.costMicros}), 0)::bigint`,
  }).from(usageEvents).where(eq(usageEvents.apiKeyId, apiKeyId))
  const [reserved] = await tx.select({ total: sql<number>`coalesce(sum(${budgetReservations.amountMicros}), 0)::bigint` })
    .from(budgetReservations).where(and(eq(budgetReservations.apiKeyId, apiKeyId), eq(budgetReservations.status, 'pending')))
  const otherPending = Math.max(0, Number(reserved?.total ?? 0) - currentReservationMicros)
  for (const [limit, spentMicros, code, message] of [
    [key.monthlyBudgetMicros, Number(spent?.monthly ?? 0), 'monthly_budget_exceeded', 'API key monthly budget exceeded'],
    [key.lifetimeBudgetMicros, Number(spent?.lifetime ?? 0), 'lifetime_budget_exceeded', 'API key lifetime budget exceeded'],
  ] as const) {
    if (limit !== null && limit - spentMicros - otherPending < capacity.amountMicros) {
      capacity = { amountMicros: limit - spentMicros - otherPending, code, message }
    }
  }
  return capacity
}

export async function chargeMeteredUsage(input: {
  userId: string
  costMicros: number
  type: string
  metadata?: Record<string, unknown>
}): Promise<void> {
  if (!Number.isSafeInteger(input.costMicros) || input.costMicros < 0) throw new AppError(400, 'invalid_metered_cost', 'Metered usage cost is invalid')
  if (input.costMicros === 0) return
  const changes = await db.transaction(async (tx) => {
    const membership = await activePoolMembership(tx, input.userId)
    if (membership) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pool:${membership.pool.id}`}))`)
    const poolRows = membership ? await activePoolMembers(tx, membership.pool.id) : []
    const participantIds = membership ? poolRows.map((row) => row.user.id).sort() : [input.userId]
    const lockedUsers = await tx.select().from(users).where(inArray(users.id, participantIds)).orderBy(users.id).for('update')
    const caller = lockedUsers.find((row) => row.id === input.userId)
    if (!caller || caller.blocked) throw new AppError(403, 'account_blocked', 'The account cannot make requests')
    const now = new Date()
    const billingEnabled = getConfig().PULPO_BILLING_ENABLED
    const [billingSettings, accountRows, pendingByUser, pendingReservations] = await Promise.all([
      billingEnabled ? loadBillingSettingsTx(tx) : Promise.resolve(undefined),
      tx.select().from(billingAccounts).where(inArray(billingAccounts.userId, participantIds)),
      pendingFundingByUser(tx, participantIds),
      billingEnabled ? loadPendingUserReservations(tx, input.userId) : Promise.resolve(undefined),
    ])
    const accountsByUserId = new Map(accountRows.map((row) => [row.userId, row]))
    const entitlements = await loadBillingEntitlements(tx, input.userId, now, {
      billingSettings,
      account: accountsByUserId.get(input.userId),
      pendingBalanceMicros: pendingByUser.get(input.userId) ?? 0,
      pendingReservations,
    })
    if (entitlements.onHold) throw new AppError(403, 'billing_hold', 'Billing access is temporarily on hold')
    const allocation = allocateReservationMicros(input.costMicros, entitlements.weeklyRemainingMicros, entitlements.fiveHourRemainingMicros)
    const fiveHourPeriodStart = allocation.fiveHourMicros > 0
      ? entitlements.fiveHourPeriodStart ?? new Date()
      : null
    const held = new Set(accountRows.filter((row) => row.holdAt && !row.holdClearedAt).map((row) => row.userId))
    const balances = lockedUsers.filter((row) => !row.blocked && (row.id === input.userId || !held.has(row.id))).map((row) => ({
      userId: row.id,
      availableMicros: availableAccountBalanceMicros({ balanceMicros: row.balanceMicros, pendingBalanceMicros: pendingByUser.get(row.id) ?? 0 }),
    }))
    const sharingOwnerIds = sharingCandidates(lockedUsers, held, input.userId)
    const poolAllowance = allocation.balanceMicros > 0 && membership && sharingOwnerIds.length > 0
      ? await loadPoolAllowance(tx, input.userId, sharingOwnerIds, now, {
        billingSettings,
        pendingReservations,
        accountsByUserId,
        pendingBalanceByUserId: pendingByUser,
      })
      : null
    const shared = poolAllowance
      ? allocateSharedAllowanceMicros(allocation.balanceMicros, poolAllowance.fiveHour.remainingMicros,
        poolAllowance.owners.map((owner) => ({ userId: owner.ownerUserId, availableMicros: owner.availableMicros })))
      : new Map<string, number>()
    const sharedMicros = totalMicros(shared)
    const balanceMicros = allocation.balanceMicros - sharedMicros
    const funding = allocatePoolBalanceMicros({ amountMicros: balanceMicros, callerUserId: input.userId, balances })
    if (balanceMicros > 0 && !funding.size) throw new AppError(402, 'insufficient_balance', 'Insufficient balance for metered usage')

    const ownChanges: Array<{ userId: string; revision: number }> = []
    for (const fundingUser of lockedUsers) {
      const debit = funding.get(fundingUser.id) ?? 0
      if (debit <= 0) continue
      const balanceAfter = fundingUser.balanceMicros - debit
      const [updated] = await tx.update(users).set({ balanceMicros: balanceAfter, stateRevision: sql`${users.stateRevision} + 1` })
        .where(eq(users.id, fundingUser.id)).returning({ userId: users.id, revision: users.stateRevision })
      if (updated) ownChanges.push(updated)
      await tx.insert(creditLedger).values({
        id: newId(), userId: fundingUser.id, responseId: null, type: input.type, amountMicros: -debit, balanceAfterMicros: balanceAfter,
        metadata: { ...input.metadata, totalCostMicros: input.costMicros, weeklyCostMicros: allocation.weeklyMicros, fiveHourCostMicros: allocation.fiveHourMicros, sharedCostMicros: sharedMicros, balanceCostMicros: debit, callerUserId: input.userId, poolId: membership?.pool.id ?? null },
      })
    }
    if (balanceMicros === 0) await tx.insert(creditLedger).values({
      id: newId(), userId: caller.id, responseId: null, type: input.type, amountMicros: 0, balanceAfterMicros: caller.balanceMicros,
      metadata: { ...input.metadata, totalCostMicros: input.costMicros, weeklyCostMicros: allocation.weeklyMicros, fiveHourCostMicros: allocation.fiveHourMicros, sharedCostMicros: sharedMicros, balanceCostMicros: 0, poolId: membership?.pool.id ?? null },
    })
    if (allocation.weeklyMicros > 0) await addWeeklyUsage(tx, caller.id, entitlements.weeklyPeriodStart, allocation.weeklyMicros)
    await addDailyUsage(tx, caller.id, input.costMicros)
    if (poolAllowance && sharedMicros > 0) {
      await recordSharedUsage(tx, {
        userId: caller.id,
        fiveHourPeriodStart: poolAllowance.fiveHour.periodStart ?? new Date(),
        draws: poolAllowance.owners.map((owner) => ({ ownerUserId: owner.ownerUserId, weeklyPeriodStart: owner.weeklyPeriodStart, micros: shared.get(owner.ownerUserId) ?? 0 })),
      }, (ownerUserId, periodStart, micros) => addWeeklyUsage(tx, ownerUserId, periodStart, micros))
    }
    if (allocation.fiveHourMicros > 0 && fiveHourPeriodStart) {
      await tx.insert(fiveHourUsagePeriods).values({
        userId: caller.id, periodStart: fiveHourPeriodStart, spentMicros: allocation.fiveHourMicros,
      }).onConflictDoUpdate({
        target: [fiveHourUsagePeriods.userId, fiveHourUsagePeriods.periodStart],
        set: { spentMicros: sql`${fiveHourUsagePeriods.spentMicros} + ${allocation.fiveHourMicros}`, updatedAt: new Date() },
      })
    }
    if (!ownChanges.some((change) => change.userId === caller.id)) {
      const [updated] = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` }).where(eq(users.id, caller.id)).returning({ userId: users.id, revision: users.stateRevision })
      if (updated) ownChanges.push(updated)
    }
    const peers = await usageNotificationFriendIds(tx, caller)
    const poolIds = membership ? poolRows.map((row) => row.user.id).filter((id) => !ownChanges.some((change) => change.userId === id)) : []
    return {
      ownChanges,
      friendChanges: await bumpAccountRevisions(tx, peers),
      poolChanges: await bumpAccountRevisions(tx, poolIds),
    }
  })
  await Promise.all([
    publishScopedStateChanges(changes.ownChanges, ['usage', 'billing']),
    publishScopedStateChanges(changes.friendChanges, ['friends']),
    publishScopedStateChanges(changes.poolChanges, ['pool', 'usage', 'billing']),
  ])
  void queueAutoTopUpChecks(changes.ownChanges.map((change) => change.userId))
}

interface ResponseBudgetSettlement {
  responseId: string
  usage: ResponseUsage
  latencyMs: number
  requestCount?: number
  costMicrosOverride?: number
  additionalCostMicros?: number
  inferenceReferenceCostMicros?: number
  /** Billed workspace time, which is folded into `additionalCostMicros`. */
  workspace?: { minutes: number; costMicros: number }
}

interface MeteredBudgetSettlement {
  reservationId: string
  costMicros: number
  type: string
  metadata?: Record<string, unknown>
}

export async function settleBudget(input: ResponseBudgetSettlement): Promise<number> {
  const cost = await settleReservedBudget(input)
  scheduleAnalyticsFinalization(input.responseId)
  return cost
}

export async function settleMeteredBudget(input: MeteredBudgetSettlement): Promise<number> {
  if (!Number.isSafeInteger(input.costMicros) || input.costMicros <= 0) throw new AppError(400, 'invalid_metered_cost', 'Metered usage cost is invalid')
  return settleReservedBudget(input)
}

export async function releaseMeteredBudget(reservationId: string): Promise<void> {
  await db.delete(budgetReservations).where(and(
    eq(budgetReservations.id, reservationId), isNull(budgetReservations.responseId), eq(budgetReservations.status, 'pending'),
  ))
}

async function settleReservedBudget(input: ResponseBudgetSettlement | MeteredBudgetSettlement): Promise<number> {
  const responseInput = 'responseId' in input ? input : null
  const meteredInput = 'reservationId' in input ? input : null
  const settlement = await db.transaction(async (tx) => {
    const [lockedReservation] = await tx
      .select()
      .from(budgetReservations)
      .where('reservationId' in input
        ? and(eq(budgetReservations.id, input.reservationId), isNull(budgetReservations.responseId))
        : eq(budgetReservations.responseId, input.responseId))
      .for('update')
    if (!lockedReservation) throw new AppError(409, 'reservation_missing', 'Budget reservation is missing')
    if (lockedReservation.status === 'settled') return {
      cost: lockedReservation.settledAmountMicros ?? 0,
      ownChanges: [],
      friendChanges: [],
      poolChanges: [],
    }
    if (meteredInput && (lockedReservation.status !== 'pending' || meteredInput.costMicros > lockedReservation.amountMicros)) {
      throw new AppError(409, 'metered_reservation_invalid', 'The metered cost could not be settled')
    }
    const [response] = responseInput ? await tx.select().from(responses).where(eq(responses.id, responseInput.responseId)).limit(1) : []
    const [pricing] = response?.pricingVersionId
      ? await tx.select().from(modelPricingVersions).where(eq(modelPricingVersions.id, response.pricingVersionId)).limit(1)
      : []
    if (responseInput && (!response || !pricing)) throw new AppError(409, 'pricing_snapshot_missing', 'Pricing snapshot is missing')
    const generationCost = responseInput && pricing
      ? responseInput.costMicrosOverride ?? (calculateCostMicros(responseInput.usage, pricing) + Math.max(0, (responseInput.requestCount ?? 1) - 1) * pricing.perRequestPriceMicros)
      : 0
    const incurredCost = meteredInput?.costMicros ?? generationCost + Math.max(0, responseInput?.additionalCostMicros ?? 0)
    const [toolCharges, taskCharges] = response ? await Promise.all([
      tx.select({ name: toolExecutions.toolName, calls: sql<number>`count(*)::int`, costMicros: sql<number>`sum(${toolExecutions.billedCostMicros})::bigint` })
        .from(toolExecutions).innerJoin(agentRuns, eq(agentRuns.id, toolExecutions.agentRunId))
        .where(and(eq(agentRuns.responseId, response.id), gt(toolExecutions.billedCostMicros, 0)))
        .groupBy(toolExecutions.toolName),
      tx.select({ name: generationAttempts.purpose, calls: sql<number>`count(*)::int`, costMicros: sql<number>`sum(${generationAttempts.costMicros})::bigint` })
        .from(generationAttempts).innerJoin(requestLogs, eq(requestLogs.id, generationAttempts.requestLogId))
        .where(and(eq(requestLogs.responseId, response.id), eq(generationAttempts.source, 'tool'), gt(generationAttempts.costMicros, 0)))
        .groupBy(generationAttempts.purpose),
    ]) : [[], []]
    const numeric = (rows: Array<{ name: string; calls: number; costMicros: number }>) => rows.map((row) => ({ ...row, calls: Number(row.calls), costMicros: Number(row.costMicros) }))
    const tools = numeric(toolCharges), tasks = numeric(taskCharges)
    // Extras are what the usage record itemizes apart from the model: tools, background
    // model calls, and workspace time. Allowances that don't cover extras fund only the rest.
    const extraCost = meteredInput ? incurredCost : Math.min(incurredCost,
      [...tools, ...tasks].reduce((sum, row) => sum + row.costMicros, 0) + Math.max(0, responseInput?.workspace?.costMicros ?? 0))
    const inferenceCost = incurredCost - extraCost
    // Reservations are estimates. Actual usage above the estimate is funded from
    // whatever the account can still cover; only the unfundable rest is absorbed.
    // Extras above what was held for them are refunded the same way, so allowances
    // that don't cover them are not charged for them.
    const pendingCustomFunders = lockedReservation.status === 'pending' && lockedReservation.customReservedMicros > 0
      ? await tx.select().from(budgetReservationCustomFunders).where(eq(budgetReservationCustomFunders.reservationId, lockedReservation.id))
      : []
    const reservation = lockedReservation.status === 'pending' && (incurredCost > lockedReservation.amountMicros
      || customSettlementShortfall(lockedReservation, pendingCustomFunders, Math.min(incurredCost, lockedReservation.amountMicros), inferenceCost) > 0)
      ? await coverReservationOverrun(tx, lockedReservation, incurredCost, extraCost)
      : lockedReservation
    const cost = Math.min(incurredCost, reservation.amountMicros)
    const uncoveredCostMicros = incurredCost - cost
    if (uncoveredCostMicros > 0) {
      console.warn(JSON.stringify({ level: 'warn', service: 'pulpo-accounting', event: 'settlement.overrun_absorbed', responseId: response?.id, incurredCostMicros: incurredCost, chargedCostMicros: cost, uncoveredCostMicros }))
    }
    const overrun = uncoveredCostMicros > 0 ? { uncoveredCostMicros } : {}
    const funders = await tx.select().from(budgetReservationFunders).where(eq(budgetReservationFunders.reservationId, reservation.id))
    const allowanceFunders = await tx.select().from(budgetReservationAllowanceFunders).where(eq(budgetReservationAllowanceFunders.reservationId, reservation.id))
    const customFunders = await tx.select().from(budgetReservationCustomFunders).where(eq(budgetReservationCustomFunders.reservationId, reservation.id))
    // Subscription-only settlement must lock the caller too: otherwise another
    // reservation can observe old spent usage and newly released pending usage.
    // Shared and custom allowance owners are locked for the same reason.
    const funderIds = [...new Set([reservation.userId, ...funders.map((row) => row.userId), ...allowanceFunders.map((row) => row.ownerUserId), ...customFunders.map((row) => row.ownerUserId)])].sort()
    const fundingUsers = funderIds.length ? await tx.select().from(users).where(inArray(users.id, funderIds)).orderBy(users.id).for('update') : []
    const user = fundingUsers.find((row) => row.id === reservation.userId) ?? (await tx.select().from(users).where(eq(users.id, reservation.userId)).limit(1))[0]
    if (!user) throw new AppError(409, 'user_missing', 'User is missing')
    // If the reservation could not be refunded, allowances that don't cover extras pay
    // for the extras that outran their hold rather than leaving them unfunded.
    const shortfall = customSettlementShortfall(reservation, customFunders, cost, inferenceCost)
    const customFunding = allocateCustomSettlementMicros(cost, inferenceCost + shortfall, customFunders)
    const customCost = totalMicros(customFunding)
    const allocation = allocateSettlementMicros(cost - customCost, reservation.weeklyReservedMicros, reservation.fiveHourReservedMicros)
    const weeklyCost = allocation.weeklyMicros
    const fiveHourCost = allocation.fiveHourMicros
    const sharedFunding = allocateSharedSettlementMicros(allocation.balanceMicros,
      allowanceFunders.map((row) => ({ userId: row.ownerUserId, reservedMicros: row.reservedMicros })))
    const sharedCost = totalMicros(sharedFunding)
    const balanceCost = allocation.balanceMicros - sharedCost
    const callerReserved = funders.find((row) => row.userId === reservation.userId)?.reservedMicros ?? 0
    const settledFunding = new Map<string, number>()
    const ownCost = Math.min(balanceCost, callerReserved)
    if (ownCost > 0) settledFunding.set(reservation.userId, ownCost)
    const poolCost = balanceCost - ownCost
    if (poolCost > 0) {
      const shared = allocateProportionallyMicros(poolCost, funders.filter((row) => row.userId !== reservation.userId).map((row) => ({ userId: row.userId, availableMicros: row.reservedMicros })))
      if (!shared.size) throw new AppError(409, 'reservation_funding_missing', 'Pool reservation funding is missing')
      for (const [userId, amount] of shared) settledFunding.set(userId, amount)
    }
    const ownChanges: Array<{ userId: string; revision: number }> = []
    const ledgerType = meteredInput?.type ?? 'usage'
    const ledgerMetadata = {
      ...meteredInput?.metadata,
      ...(meteredInput ? { reservationId: reservation.id } : {}),
      reservationMicros: reservation.amountMicros, totalCostMicros: cost, customCostMicros: customCost,
      weeklyCostMicros: weeklyCost, fiveHourCostMicros: fiveHourCost, sharedCostMicros: sharedCost, poolId: reservation.poolId, ...overrun,
    }
    for (const fundingUser of fundingUsers) {
      const debit = settledFunding.get(fundingUser.id) ?? 0
      if (debit <= 0) continue
      const balanceAfter = fundingUser.balanceMicros - debit
      const [updated] = await tx.update(users).set({ balanceMicros: balanceAfter, stateRevision: sql`${users.stateRevision} + 1` })
        .where(eq(users.id, fundingUser.id)).returning({ userId: users.id, revision: users.stateRevision })
      if (updated) ownChanges.push(updated)
      await tx.insert(creditLedger).values({
        id: newId(), userId: fundingUser.id, responseId: response?.id ?? null, type: ledgerType, amountMicros: -debit,
        balanceAfterMicros: balanceAfter,
        metadata: { ...ledgerMetadata, balanceCostMicros: debit, callerUserId: reservation.userId },
      })
    }
    if (balanceCost === 0 || (meteredInput && ownCost === 0)) await tx.insert(creditLedger).values({
      id: newId(), userId: user.id, responseId: response?.id ?? null, type: ledgerType, amountMicros: 0,
      balanceAfterMicros: user.balanceMicros,
      metadata: { ...ledgerMetadata, balanceCostMicros: 0 },
    })
    if (!ownChanges.some((change) => change.userId === user.id)) {
      const [updatedCaller] = await tx.update(users).set({ stateRevision: sql`${users.stateRevision} + 1` }).where(eq(users.id, user.id)).returning({ userId: users.id, revision: users.stateRevision })
      if (updatedCaller) ownChanges.push(updatedCaller)
    }
    await tx.update(budgetReservations).set({
      status: 'settled',
      settledAmountMicros: cost,
      settledWeeklyMicros: weeklyCost,
      settledFiveHourMicros: fiveHourCost,
      settledBalanceMicros: balanceCost,
      settledSharedMicros: sharedCost,
      settledCustomMicros: customCost,
      settledAt: new Date(),
    }).where(eq(budgetReservations.id, reservation.id))
    for (const [userId, settledMicros] of settledFunding) await tx.update(budgetReservationFunders).set({ settledMicros }).where(and(eq(budgetReservationFunders.reservationId, reservation.id), eq(budgetReservationFunders.userId, userId)))
    for (const row of allowanceFunders) await tx.update(budgetReservationAllowanceFunders).set({ settledMicros: sharedFunding.get(row.ownerUserId) ?? 0 })
      .where(and(eq(budgetReservationAllowanceFunders.reservationId, reservation.id), eq(budgetReservationAllowanceFunders.ownerUserId, row.ownerUserId)))
    for (const row of customFunders) await tx.update(budgetReservationCustomFunders).set({ settledMicros: customFunding.get(customFundingKey(row)) ?? 0 })
      .where(and(eq(budgetReservationCustomFunders.reservationId, reservation.id), eq(budgetReservationCustomFunders.limitId, row.limitId), eq(budgetReservationCustomFunders.ownerUserId, row.ownerUserId)))
    await recordCustomLimitSpend(tx, {
      userId: user.id,
      draws: customFunders.map((row) => ({ limitId: row.limitId, ownerUserId: row.ownerUserId, periodStart: row.periodStart, micros: customFunding.get(customFundingKey(row)) ?? 0 })),
    })
    if (weeklyCost > 0 && reservation.weeklyPeriodStart) await addWeeklyUsage(tx, user.id, reservation.weeklyPeriodStart, weeklyCost)
    // Custom limit allowances are included usage, outside the daily usage tier cap.
    await addDailyUsage(tx, user.id, cost - customCost)
    if (sharedCost > 0) {
      await recordSharedUsage(tx, {
        userId: user.id,
        fiveHourPeriodStart: reservation.sharedFiveHourPeriodStart,
        draws: allowanceFunders.map((row) => ({ ownerUserId: row.ownerUserId, weeklyPeriodStart: row.weeklyPeriodStart, micros: sharedFunding.get(row.ownerUserId) ?? 0 })),
      }, (ownerUserId, periodStart, micros) => addWeeklyUsage(tx, ownerUserId, periodStart, micros))
    }
    if (fiveHourCost > 0 && reservation.fiveHourPeriodStart) {
      await tx.insert(fiveHourUsagePeriods).values({
        userId: user.id,
        periodStart: reservation.fiveHourPeriodStart,
        spentMicros: fiveHourCost,
      }).onConflictDoUpdate({
        target: [fiveHourUsagePeriods.userId, fiveHourUsagePeriods.periodStart],
        set: {
          spentMicros: sql`${fiveHourUsagePeriods.spentMicros} + ${fiveHourCost}`,
          updatedAt: new Date(),
        },
      })
    }
    if (responseInput && response && pricing) {
      const [poolSnapshot] = reservation.poolId ? await tx.select({ total: sql<number>`coalesce(sum(${users.balanceMicros}), 0)::bigint` })
        .from(poolMembers).innerJoin(users, eq(users.id, poolMembers.userId)).where(and(
          eq(poolMembers.poolId, reservation.poolId), lte(poolMembers.joinedAt, reservation.createdAt),
          or(isNull(poolMembers.leftAt), gt(poolMembers.leftAt, reservation.createdAt)),
        )) : []
      const [requestLog] = await tx.select({ requestedModelId: requestLogs.requestedModelId })
        .from(requestLogs).where(eq(requestLogs.responseId, response.id)).limit(1)
      const costBreakdown = itemizeUsageCost({
        incurredMicros: incurredCost,
        chargedMicros: cost,
        tokens: responseInput.usage.inputTokens + responseInput.usage.outputTokens,
        tools,
        tasks,
        workspace: responseInput.workspace,
      })
      await tx.insert(usageEvents).values({
        id: newId(),
        userId: user.id,
        apiKeyId: reservation.apiKeyId,
        responseId: response.id,
        modelId: response.actualModelId ?? response.modelId,
        requestedModelId: requestLog?.requestedModelId ?? response.modelId,
        pricingVersionId: pricing.id,
        inputTokens: responseInput.usage.inputTokens,
        cachedInputTokens: responseInput.usage.cachedInputTokens,
        cacheWriteTokens: responseInput.usage.cacheWriteTokens,
        outputTokens: responseInput.usage.outputTokens,
        reasoningTokens: responseInput.usage.reasoningTokens,
        costMicros: cost,
        inferenceReferenceCostMicros: Math.max(0, responseInput.inferenceReferenceCostMicros ?? 0),
        weeklyCostMicros: weeklyCost,
        fiveHourCostMicros: fiveHourCost,
        balanceCostMicros: balanceCost,
        sharedCostMicros: sharedCost,
        customCostMicros: customCost,
        costBreakdown,
        poolBalanceAfterMicros: reservation.poolId ? Number(poolSnapshot?.total ?? 0) : null,
        weeklyPeriodStart: reservation.weeklyPeriodStart,
        fiveHourPeriodStart: reservation.fiveHourPeriodStart,
        latencyMs: responseInput.latencyMs,
      }).onConflictDoNothing()
    }
    const peers = await usageNotificationFriendIds(tx, user)
    const poolMemberIds = reservation.poolId ? (await activePoolMembers(tx, reservation.poolId)).map((row) => row.user.id) : []
    // Owners who left the pool mid-request still see their shared usage change.
    const poolChanges = [...new Set([...poolMemberIds, ...allowanceFunders.map((row) => row.ownerUserId), ...customFunders.map((row) => row.ownerUserId)])]
    return {
      cost,
      ownChanges,
      friendChanges: await bumpAccountRevisions(tx, peers),
      poolChanges: await bumpAccountRevisions(tx, poolChanges.filter((id) => !ownChanges.some((change) => change.userId === id))),
    }
  })
  const publish = Promise.all([
    publishScopedStateChanges(settlement.ownChanges, ['usage', 'billing']),
    publishScopedStateChanges(settlement.friendChanges, ['friends']),
    publishScopedStateChanges(settlement.poolChanges, ['pool', 'usage', 'billing']),
  ])
  if (meteredInput) {
    void publish.catch(() => console.warn(JSON.stringify({
      level: 'warn', service: 'pulpo-accounting', event: 'metered_usage.publish_failed', reservationId: meteredInput.reservationId,
    })))
  } else await publish
  void queueAutoTopUpChecks(settlement.ownChanges.map((change) => change.userId))
  return settlement.cost
}

/**
 * How much of `costMicros` neither the custom limit allowances, held to inference
 * where they don't cover extras, nor the reservation's other funding could pay.
 */
function customSettlementShortfall(
  reservation: typeof budgetReservations.$inferSelect,
  customFunders: Array<typeof budgetReservationCustomFunders.$inferSelect>,
  costMicros: number,
  inferenceMicros: number,
): number {
  const customMicros = totalMicros(allocateCustomSettlementMicros(costMicros, inferenceMicros, customFunders))
  return Math.max(0, costMicros - customMicros - (reservation.amountMicros - reservation.customReservedMicros))
}

async function lockReservationBalances(
  tx: Transaction,
  reservation: typeof budgetReservations.$inferSelect,
) {
  if (reservation.poolId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pool:${reservation.poolId}`}))`)
  const [existing, allowanceFunders, customFunders, active] = await Promise.all([
    tx.select().from(budgetReservationFunders).where(eq(budgetReservationFunders.reservationId, reservation.id)),
    tx.select().from(budgetReservationAllowanceFunders).where(eq(budgetReservationAllowanceFunders.reservationId, reservation.id)),
    tx.select().from(budgetReservationCustomFunders).where(eq(budgetReservationCustomFunders.reservationId, reservation.id)),
    reservation.poolId ? activePoolMembers(tx, reservation.poolId) : Promise.resolve([]),
  ])
  const activeIds = new Set(active.map((row) => row.user.id))
  const ids = [...new Set([reservation.userId, ...activeIds, ...existing.map((row) => row.userId), ...allowanceFunders.map((row) => row.ownerUserId), ...customFunders.map((row) => row.ownerUserId)])].sort()
  const lockedUsers = await tx.select().from(users).where(inArray(users.id, ids)).orderBy(users.id).for('update')
  const caller = lockedUsers.find(row => row.id === reservation.userId)
  if (!caller || caller.blocked) throw new AppError(403, 'account_blocked', 'The account cannot make requests')
  const billingEnabled = getConfig().PULPO_BILLING_ENABLED
  const [billingSettings, accountRows, pending, pendingReservations] = await Promise.all([
    billingEnabled ? loadBillingSettingsTx(tx) : Promise.resolve(undefined),
    tx.select().from(billingAccounts).where(inArray(billingAccounts.userId, ids)),
    pendingFundingByUser(tx, ids),
    billingEnabled ? loadPendingUserReservations(tx, reservation.userId) : Promise.resolve(undefined),
  ])
  const accountsByUserId = new Map(accountRows.map((row) => [row.userId, row]))
  const held = new Set(accountRows.filter((row) => row.holdAt && !row.holdClearedAt).map((row) => row.userId))
  const current = new Map(existing.map((row) => [row.userId, row.reservedMicros]))
  const balances = lockedUsers.filter((row) => !row.blocked && (row.id === reservation.userId || !held.has(row.id))).map((row) => {
    const available = Math.max(0, availableAccountBalanceMicros({ balanceMicros: row.balanceMicros, pendingBalanceMicros: pending.get(row.id) ?? 0, currentBalanceReservedMicros: current.get(row.id) ?? 0 }))
    return { userId: row.id, availableMicros: activeIds.has(row.id) || row.id === reservation.userId ? available : Math.min(available, current.get(row.id) ?? 0) }
  })
  const sharingOwnerIds = sharingCandidates(lockedUsers.filter((row) => activeIds.has(row.id)), held, reservation.userId)
  return {
    caller,
    balances,
    allowanceFunders,
    customFunders,
    sharingOwnerIds,
    billingSettings,
    accountsByUserId,
    pendingByUser: pending,
    pendingReservations,
  }
}

/** `extraMicros` is the part of the new amount held for extras. */
async function resizeLockedReservation<T extends { amountMicros: number }>(
  tx: Transaction,
  reservation: typeof budgetReservations.$inferSelect,
  calculate: (capacityMicros: number, currentAmountMicros: number) => T | null,
  extraMicros = reservation.extraReservedMicros,
): Promise<T> {
  const {
    caller,
    balances,
    allowanceFunders,
    customFunders,
    sharingOwnerIds,
    billingSettings,
    accountsByUserId,
    pendingByUser,
    pendingReservations,
  } = await lockReservationBalances(tx, reservation)
  const now = new Date()
  const callerAccount = accountsByUserId.get(reservation.userId)
  const entitlements = await loadBillingEntitlements(tx, reservation.userId, now, {
    billingSettings,
    account: callerAccount,
    pendingBalanceMicros: pendingByUser.get(reservation.userId) ?? 0,
    pendingReservations,
  })
  if (entitlements.onHold) throw new AppError(403, 'billing_hold', 'Billing access is temporarily on hold')
  const peerEntitlements = new Map<string, BillingEntitlements>()
  const poolAllowance = reservation.poolId && sharingOwnerIds.length > 0
    ? await loadPoolAllowance(tx, reservation.userId, sharingOwnerIds, now, {
      billingSettings,
      pendingReservations,
      accountsByUserId,
      pendingBalanceByUserId: pendingByUser,
      peerEntitlements,
    })
    : null
  // Shared draws already reserved stay available; fresh draws come only from the
  // windows the reservation started in, so crossing a reset never acquires a new allowance.
  const sharedFiveHourAvailable = reservation.sharedReservedMicros + (poolAllowance
    && (reservation.sharedFiveHourPeriodStart === null || reservation.sharedFiveHourPeriodStart.getTime() === poolAllowance.fiveHour.periodStart?.getTime())
    ? poolAllowance.fiveHour.remainingMicros : 0)
  const sharedOwners = [...new Set([...allowanceFunders.map((row) => row.ownerUserId), ...(poolAllowance?.owners.map((owner) => owner.ownerUserId) ?? [])])].sort().map((ownerUserId) => {
    const current = allowanceFunders.find((row) => row.ownerUserId === ownerUserId)
    const owner = poolAllowance?.owners.find((row) => row.ownerUserId === ownerUserId)
    const fresh = owner && (!current || current.weeklyPeriodStart.getTime() === owner.weeklyPeriodStart.getTime()) ? owner.availableMicros : 0
    return {
      userId: ownerUserId,
      availableMicros: (current?.reservedMicros ?? 0) + fresh,
      weeklyPeriodStart: current?.weeklyPeriodStart ?? owner!.weeklyPeriodStart,
    }
  })
  const allocateShared = (amountMicros: number) => allocateSharedAllowanceMicros(amountMicros, sharedFiveHourAvailable, sharedOwners)
  const allocate = (amountMicros: number) => allocateResizedReservationMicros({
    amountMicros,
    weeklyRemainingMicros: entitlements.weeklyRemainingMicros,
    currentWeeklyReservedMicros: reservation.weeklyReservedMicros,
    reservationWeeklyPeriodStart: reservation.weeklyPeriodStart,
    currentWeeklyPeriodStart: entitlements.weeklyPeriodStart,
    fiveHourRemainingMicros: entitlements.fiveHourRemainingMicros,
    currentFiveHourReservedMicros: reservation.fiveHourReservedMicros,
    reservationFiveHourPeriodStart: reservation.fiveHourPeriodStart,
    currentFiveHourPeriodStart: entitlements.fiveHourPeriodStart,
  })
  const customSources = resizedCustomSources(customFunders, await loadCustomFunding(tx, {
    userId: reservation.userId,
    plan: entitlements.plan,
    modelIds: reservation.responseId ? await responseLimitModelIds(tx, reservation.responseId) : [],
    sharingOwnerIds,
    now,
    peerEntitlements,
  }))
  const subscriptionCapacity = allocate(Number.MAX_SAFE_INTEGER).weeklyMicros
  const sharedCapacity = totalMicros(allocateShared(Number.MAX_SAFE_INTEGER))
  const capacity = await reservationCapacity(tx, { userId: caller.id, role: caller.role, apiKeyId: reservation.apiKeyId, weeklyLimitMicros: entitlements.weeklyLimitMicros }, {
    ...customCapacity(customSources),
    otherMicros: subscriptionCapacity + sharedCapacity + balances.reduce((sum, row) => sum + row.availableMicros, 0),
    extraMicros: Math.max(0, extraMicros),
  }, { amountMicros: reservation.amountMicros, customMicros: reservation.customReservedMicros }, {
    billingSettings,
    dailyLimitOverrideMicros: callerAccount?.dailyLimitOverrideMicros ?? null,
    pendingReservations,
  })
  const result = calculate(capacity.amountMicros, reservation.amountMicros)
  if (!result || result.amountMicros > capacity.amountMicros) throw new AppError(402, capacity.code, capacity.message)
  const extra = Math.min(Math.max(0, extraMicros), result.amountMicros)
  const custom = allocateCustomFunding(result.amountMicros, customSources, result.amountMicros - extra)
  const customMicros = totalMicros(custom)
  const allocation = allocate(result.amountMicros - customMicros)
  const shared = allocateShared(allocation.balanceMicros)
  const sharedMicros = totalMicros(shared)
  const balanceMicros = allocation.balanceMicros - sharedMicros
  const funding = allocatePoolBalanceMicros({ amountMicros: balanceMicros, callerUserId: reservation.userId, balances })
  if (balanceMicros > 0 && !funding.size) throw new AppError(402, 'insufficient_balance', 'Insufficient balance for the request')
  await tx.delete(budgetReservationFunders).where(eq(budgetReservationFunders.reservationId, reservation.id))
  if (funding.size) await tx.insert(budgetReservationFunders).values([...funding].map(([userId, reservedMicros]) => ({ reservationId: reservation.id, userId, reservedMicros })))
  await tx.delete(budgetReservationAllowanceFunders).where(eq(budgetReservationAllowanceFunders.reservationId, reservation.id))
  if (shared.size) await tx.insert(budgetReservationAllowanceFunders).values(sharedOwners.filter((owner) => shared.has(owner.userId)).map((owner) => ({
    reservationId: reservation.id, ownerUserId: owner.userId, weeklyPeriodStart: owner.weeklyPeriodStart, reservedMicros: shared.get(owner.userId)!,
  })))
  await tx.delete(budgetReservationCustomFunders).where(eq(budgetReservationCustomFunders.reservationId, reservation.id))
  await insertCustomFunders(tx, reservation.id, customSources, custom)
  await tx.update(budgetReservations).set({
    amountMicros: result.amountMicros,
    customReservedMicros: customMicros,
    extraReservedMicros: extra,
    weeklyReservedMicros: allocation.weeklyMicros,
    fiveHourReservedMicros: allocation.fiveHourMicros,
    sharedReservedMicros: sharedMicros,
    balanceReservedMicros: balanceMicros,
    weeklyPeriodStart: reservation.weeklyPeriodStart ?? (allocation.weeklyMicros > 0 ? entitlements.weeklyPeriodStart : null),
    fiveHourPeriodStart: reservation.fiveHourPeriodStart ?? (allocation.fiveHourMicros > 0 ? entitlements.fiveHourPeriodStart ?? new Date() : null),
    sharedFiveHourPeriodStart: reservation.sharedFiveHourPeriodStart ?? (sharedMicros > 0 ? poolAllowance?.fiveHour.periodStart ?? new Date() : null),
  }).where(eq(budgetReservations.id, reservation.id))
  return result
}

async function updateReservationAmount<T extends { amountMicros: number }>(
  responseId: string,
  calculate: (capacityMicros: number, currentAmountMicros: number) => T | null,
  extraMicros?: (currentExtraMicros: number) => number,
): Promise<T> {
  return db.transaction(async tx => {
    const [reservation] = await tx.select().from(budgetReservations).where(eq(budgetReservations.responseId, responseId)).for('update')
    if (!reservation || reservation.status !== 'pending') throw new AppError(409, 'reservation_missing', 'Budget reservation is unavailable')
    return resizeLockedReservation(tx, reservation, calculate, extraMicros?.(reservation.extraReservedMicros))
  })
}

/**
 * Grow a locked pending reservation toward the actual cost, as far as the
 * subscription allowance, balances, and API-key limits permit, and refund it with
 * the actual extras held apart. Settlement must not fail over an estimate, so an
 * unfundable overrun leaves it unchanged.
 */
async function coverReservationOverrun(
  tx: Transaction,
  reservation: typeof budgetReservations.$inferSelect,
  costMicros: number,
  extraMicros: number,
): Promise<typeof budgetReservations.$inferSelect> {
  try {
    await resizeLockedReservation(tx, reservation, (capacityMicros, currentAmountMicros) => ({
      amountMicros: Math.max(currentAmountMicros, Math.min(costMicros, capacityMicros)),
    }), extraMicros)
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    return reservation
  }
  const [updated] = await tx.select().from(budgetReservations).where(eq(budgetReservations.id, reservation.id)).limit(1)
  return updated ?? reservation
}

export async function resizeBudgetReservation(input: {
  responseId: string
  accruedCostMicros: number
  /** The part of `accruedCostMicros` spent or held on extras; unchanged when omitted. */
  accruedExtraCostMicros?: number
  requestInput: unknown
  maxOutputTokens: number
  minimumOutputReservationTokens?: number
  pricing: ActivePricing
}): Promise<{ amountMicros: number; maxOutputTokens: number }> {
  return updateReservationAmount(input.responseId, capacityMicros => budgetOutputReservation({ ...input, capacityMicros }),
    input.accruedExtraCostMicros === undefined ? undefined : () => input.accruedExtraCostMicros!)
}

/**
 * Release unused generation capacity only once its provider call has finished.
 * `extraMicros` is the part of the retained amount spent or held on extras.
 */
export async function retainBudgetReservation(responseId: string, amountMicros: number, extraMicros?: number): Promise<void> {
  if (!Number.isSafeInteger(amountMicros) || amountMicros < 0) throw new AppError(400, 'invalid_reservation_amount', 'Retained reservation must be a non-negative integer')
  await db.transaction(async tx => {
    const [reservation] = await tx.select().from(budgetReservations).where(eq(budgetReservations.responseId, responseId)).for('update')
    if (!reservation || reservation.status !== 'pending') throw new AppError(409, 'reservation_missing', 'Budget reservation is unavailable')
    await shrinkLockedReservation(tx, reservation, amountMicros, extraMicros ?? reservation.extraReservedMicros)
  })
}

/**
 * Lower a locked pending reservation to `amountMicros` among its existing funders.
 * The part held for extras can only shrink, so what the remaining funders cover
 * always fits what they reserved.
 */
async function shrinkLockedReservation(
  tx: Transaction,
  reservation: typeof budgetReservations.$inferSelect,
  amountMicros: number,
  extraMicros: number,
): Promise<void> {
  // Nothing to release when usage outran the estimate; settlement covers the overrun.
  if (amountMicros >= reservation.amountMicros) return
  if (reservation.poolId) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pool:${reservation.poolId}`}))`)
  const funders = await tx.select().from(budgetReservationFunders).where(eq(budgetReservationFunders.reservationId, reservation.id))
  const allowanceFunders = await tx.select().from(budgetReservationAllowanceFunders).where(eq(budgetReservationAllowanceFunders.reservationId, reservation.id))
  const customFunders = await tx.select().from(budgetReservationCustomFunders).where(eq(budgetReservationCustomFunders.reservationId, reservation.id))
  const ids = [...new Set([reservation.userId, ...funders.map(row => row.userId), ...allowanceFunders.map(row => row.ownerUserId), ...customFunders.map(row => row.ownerUserId)])].sort()
  await tx.select({ id: users.id }).from(users).where(inArray(users.id, ids)).orderBy(users.id).for('update')
  // This only returns unused funds; revoked keys and billing holds must not
  // prevent retaining already incurred costs or change the original funders.
  // Custom limit allowances are kept first, so balances are released first.
  const extra = Math.min(Math.max(0, extraMicros), reservation.extraReservedMicros, amountMicros)
  const custom = allocateCustomSettlementMicros(amountMicros, amountMicros - extra, customFunders)
  const customMicros = totalMicros(custom)
  const allocation = allocateSettlementMicros(amountMicros - customMicros, reservation.weeklyReservedMicros, reservation.fiveHourReservedMicros)
  const shared = allocateSharedSettlementMicros(allocation.balanceMicros, allowanceFunders.map(row => ({ userId: row.ownerUserId, reservedMicros: row.reservedMicros })))
  const sharedMicros = totalMicros(shared)
  const balanceMicros = allocation.balanceMicros - sharedMicros
  const funding = allocatePoolBalanceMicros({ amountMicros: balanceMicros, callerUserId: reservation.userId,
    balances: funders.map(row => ({ userId: row.userId, availableMicros: row.reservedMicros })) })
  for (const funder of funders) await tx.update(budgetReservationFunders).set({ reservedMicros: funding.get(funder.userId) ?? 0 })
    .where(and(eq(budgetReservationFunders.reservationId, reservation.id), eq(budgetReservationFunders.userId, funder.userId)))
  for (const funder of allowanceFunders) await tx.update(budgetReservationAllowanceFunders).set({ reservedMicros: shared.get(funder.ownerUserId) ?? 0 })
    .where(and(eq(budgetReservationAllowanceFunders.reservationId, reservation.id), eq(budgetReservationAllowanceFunders.ownerUserId, funder.ownerUserId)))
  for (const funder of customFunders) await tx.update(budgetReservationCustomFunders).set({ reservedMicros: custom.get(customFundingKey(funder)) ?? 0 })
    .where(and(eq(budgetReservationCustomFunders.reservationId, reservation.id), eq(budgetReservationCustomFunders.limitId, funder.limitId), eq(budgetReservationCustomFunders.ownerUserId, funder.ownerUserId)))
  await tx.update(budgetReservations).set({ amountMicros, customReservedMicros: customMicros, extraReservedMicros: extra, weeklyReservedMicros: allocation.weeklyMicros,
    fiveHourReservedMicros: allocation.fiveHourMicros, sharedReservedMicros: sharedMicros, balanceReservedMicros: balanceMicros,
  }).where(eq(budgetReservations.id, reservation.id))
}

/** Hold a known cost for an extra: a tool call, workspace time, or a background model call. */
export async function extendBudgetReservationFixedCost(responseId: string, additionalMicros: number): Promise<void> {
  if (!Number.isSafeInteger(additionalMicros) || additionalMicros < 0) throw new AppError(400, 'invalid_reservation_amount', 'Additional reservation must be a non-negative integer')
  if (additionalMicros === 0) return
  await updateReservationAmount(responseId, (_capacity, amountMicros) => ({ amountMicros: amountMicros + additionalMicros }), (extra) => extra + additionalMicros)
}

/**
 * Give back a fixed-cost extension whose call failed without incurring cost.
 * Subtracts from the current hold so extensions other calls made meanwhile stay
 * funded, and does nothing once the reservation is settled, released, or gone.
 */
export async function releaseBudgetReservationFixedCost(responseId: string, releasedMicros: number): Promise<void> {
  if (!Number.isSafeInteger(releasedMicros) || releasedMicros < 0) throw new AppError(400, 'invalid_reservation_amount', 'Released reservation must be a non-negative integer')
  if (releasedMicros === 0) return
  await db.transaction(async tx => {
    const [reservation] = await tx.select().from(budgetReservations).where(eq(budgetReservations.responseId, responseId)).for('update')
    if (!reservation || reservation.status !== 'pending') return
    await shrinkLockedReservation(tx, reservation, Math.max(0, reservation.amountMicros - releasedMicros), Math.max(0, reservation.extraReservedMicros - releasedMicros))
  })
}

export async function releaseBudget(responseId: string): Promise<void> {
  await db
    .update(budgetReservations)
    .set({ status: 'released', settledAmountMicros: 0, settledAt: new Date() })
    .where(and(eq(budgetReservations.responseId, responseId), eq(budgetReservations.status, 'pending')))
}

const NO_USAGE: ResponseUsage = { inputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0 }

/**
 * Closes the pending reservation of a response whose generation ended without settling
 * it, for example after a cancel before the job started or a worker crash. Recorded
 * usage, model calls and tool runs are charged; the rest of the hold is released.
 * Callers must make sure no generation job still owns the reservation.
 */
export async function closeAbandonedReservation(responseId: string): Promise<'settled' | 'released' | undefined> {
  const [row] = await db.select({ status: budgetReservations.status, usage: responses.usage, pricingVersionId: responses.pricingVersionId, createdAt: responses.createdAt, completedAt: responses.completedAt })
    .from(budgetReservations).innerJoin(responses, eq(responses.id, budgetReservations.responseId))
    .where(eq(budgetReservations.responseId, responseId)).limit(1)
  if (row?.status !== 'pending') return undefined
  const [[attempts], [tools]] = await Promise.all([
    db.select({
      generation: sql<string>`coalesce(sum(${generationAttempts.costMicros}) filter (where ${generationAttempts.source} <> 'tool'), 0)::bigint`,
      tasks: sql<string>`coalesce(sum(${generationAttempts.costMicros}) filter (where ${generationAttempts.source} = 'tool'), 0)::bigint`,
    }).from(generationAttempts).innerJoin(requestLogs, eq(requestLogs.id, generationAttempts.requestLogId))
      .where(eq(requestLogs.responseId, responseId)),
    db.select({ total: sql<string>`coalesce(sum(${toolExecutions.billedCostMicros}), 0)::bigint` })
      .from(toolExecutions).innerJoin(agentRuns, eq(agentRuns.id, toolExecutions.agentRunId))
      .where(eq(agentRuns.responseId, responseId)),
  ])
  const generationMicros = Number(attempts?.generation ?? 0)
  const extraMicros = Number(attempts?.tasks ?? 0) + Number(tools?.total ?? 0)
  const usage = row.usage as ResponseUsage | null
  const hasUsage = Boolean(usage && usage.totalTokens > 0)
  if (!row.pricingVersionId || (generationMicros <= 0 && extraMicros <= 0 && !hasUsage)) {
    await releaseBudget(responseId)
    return 'released'
  }
  await settleBudget({
    responseId,
    usage: hasUsage ? usage! : NO_USAGE,
    latencyMs: Math.max(0, (row.completedAt ?? new Date()).getTime() - row.createdAt.getTime()),
    // Attempts carry the provider's cost once generation got that far; otherwise the
    // response's recorded usage is priced.
    costMicrosOverride: generationMicros > 0 ? generationMicros : undefined,
    additionalCostMicros: extraMicros,
  })
  return 'settled'
}
