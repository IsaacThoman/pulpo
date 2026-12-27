import { splitReservationMicros } from './plans.js'

export interface FundingAllocation {
  weeklyMicros: number
  fiveHourMicros: number
  balanceMicros: number
}

export function allocateReservationMicros(amountMicros: number, weeklyAvailableMicros: number, fiveHourAvailableMicros: number): FundingAllocation {
  return splitReservationMicros(amountMicros, weeklyAvailableMicros, fiveHourAvailableMicros)
}

export function allocateResizedReservationMicros(input: {
  amountMicros: number
  weeklyRemainingMicros: number
  currentWeeklyReservedMicros: number
  reservationWeeklyPeriodStart: Date | null
  currentWeeklyPeriodStart: Date
  fiveHourRemainingMicros: number
  currentFiveHourReservedMicros: number
  reservationFiveHourPeriodStart: Date | null
  currentFiveHourPeriodStart: Date | null
}): FundingAllocation {
  // A reservation that has not drawn on an allowance yet (another source funded it) is bound
  // to no window, so it draws on the current one like a new reservation would.
  const sameWeek = input.reservationWeeklyPeriodStart === null
    || input.reservationWeeklyPeriodStart.getTime() === input.currentWeeklyPeriodStart.getTime()
  const weeklyAvailableMicros = sameWeek
    ? input.weeklyRemainingMicros + input.currentWeeklyReservedMicros
    : input.currentWeeklyReservedMicros
  const sameFiveHourPeriod = input.reservationFiveHourPeriodStart === null
    || input.reservationFiveHourPeriodStart.getTime() === input.currentFiveHourPeriodStart?.getTime()
  const fiveHourAvailableMicros = sameFiveHourPeriod
    ? input.fiveHourRemainingMicros + input.currentFiveHourReservedMicros
    : input.currentFiveHourReservedMicros
  return allocateReservationMicros(input.amountMicros, weeklyAvailableMicros, fiveHourAvailableMicros)
}

export function allocateSettlementMicros(costMicros: number, weeklyReservedMicros: number, fiveHourReservedMicros: number): FundingAllocation {
  const coveredMicros = Math.min(costMicros, weeklyReservedMicros, fiveHourReservedMicros)
  return { weeklyMicros: coveredMicros, fiveHourMicros: coveredMicros, balanceMicros: costMicros - coveredMicros }
}

export function availableAccountBalanceMicros(input: {
  balanceMicros: number
  pendingBalanceMicros: number
  currentBalanceReservedMicros?: number
}): number {
  return input.balanceMicros - input.pendingBalanceMicros + (input.currentBalanceReservedMicros ?? 0)
}

export function allocateProportionallyMicros(amountMicros: number, balances: Array<{ userId: string; availableMicros: number }>): Map<string, number> {
  const positive = balances.filter((row) => row.availableMicros > 0).sort((a, b) => a.userId.localeCompare(b.userId))
  const total = positive.reduce((sum, row) => sum + row.availableMicros, 0)
  if (amountMicros > total) return new Map()
  if (amountMicros <= 0) return new Map()
  const totalBig = BigInt(total)
  const exact = positive.map((row) => {
    const product = BigInt(amountMicros) * BigInt(row.availableMicros)
    return { ...row, value: Number(product / totalBig), remainder: product % totalBig }
  })
  let remaining = amountMicros - exact.reduce((sum, row) => sum + row.value, 0)
  exact.sort((a, b) => a.remainder === b.remainder ? a.userId.localeCompare(b.userId) : a.remainder > b.remainder ? -1 : 1)
  for (const row of exact) {
    if (remaining <= 0) break
    row.value += 1
    remaining -= 1
  }
  return new Map(exact.filter((row) => row.value > 0).map((row) => [row.userId, row.value]))
}

export function allocatePoolBalanceMicros(input: {
  amountMicros: number
  callerUserId: string
  balances: Array<{ userId: string; availableMicros: number }>
}): Map<string, number> {
  const caller = input.balances.find((row) => row.userId === input.callerUserId)?.availableMicros ?? 0
  const own = Math.min(input.amountMicros, Math.max(0, caller))
  const remainder = input.amountMicros - own
  const result = new Map<string, number>()
  if (own > 0) result.set(input.callerUserId, own)
  if (remainder <= 0) return result
  const shared = allocateProportionallyMicros(remainder, input.balances.filter((row) => row.userId !== input.callerUserId))
  if (!shared.size) return new Map()
  for (const [userId, amount] of shared) result.set(userId, amount)
  return result
}

/**
 * Split what the caller's own allowance left uncovered across pool owners' shared
 * allowances, within the caller's shared five-hour window. Owners contribute in
 * proportion to what they have available.
 */
export function allocateSharedAllowanceMicros(
  amountMicros: number,
  fiveHourAvailableMicros: number,
  owners: Array<{ userId: string; availableMicros: number }>,
): Map<string, number> {
  const ownersAvailable = owners.reduce((sum, owner) => sum + Math.max(0, owner.availableMicros), 0)
  const sharedMicros = Math.min(amountMicros, Math.max(0, fiveHourAvailableMicros), ownersAvailable)
  if (sharedMicros <= 0) return new Map()
  return allocateProportionallyMicros(sharedMicros, owners)
}

/**
 * Draw on custom limit allowances in the given spend order, each up to what it has
 * available. Allowances that don't cover extras fund at most `inferenceMicros` between
 * them; the others are counted against the extras first, so any split is fundable.
 */
export function allocateInOrderMicros(
  amountMicros: number,
  sources: Array<{ key: string; availableMicros: number; coversExtras?: boolean }>,
  inferenceMicros = amountMicros,
): Map<string, number> {
  const result = new Map<string, number>()
  let remaining = Math.max(0, amountMicros)
  let inferenceRemaining = Math.max(0, inferenceMicros)
  for (const source of sources) {
    if (remaining <= 0) break
    const coversExtras = source.coversExtras ?? true
    const micros = Math.min(remaining, Math.max(0, source.availableMicros), coversExtras ? remaining : inferenceRemaining)
    if (micros <= 0) continue
    result.set(source.key, (result.get(source.key) ?? 0) + micros)
    remaining -= micros
    if (!coversExtras) inferenceRemaining -= micros
  }
  return result
}

/**
 * Charge settled or retained cost to the custom limit allowances a reservation drew on,
 * never beyond what each reserved. Allowances that don't cover extras are charged at
 * most `inferenceMicros` between them, and the rest falls to those that do.
 */
export function allocateCustomSettlementSplit<T extends { key: string; reservedMicros: number; coversExtras: boolean }>(
  amountMicros: number,
  inferenceMicros: number,
  funders: T[],
): Map<string, number> {
  const inferenceOnly = funders.filter((row) => !row.coversExtras)
  const inferenceOnlyReserved = inferenceOnly.reduce((sum, row) => sum + Math.max(0, row.reservedMicros), 0)
  const inferenceOnlyMicros = Math.min(Math.max(0, amountMicros), Math.max(0, inferenceMicros), inferenceOnlyReserved)
  const result = allocateSharedSettlementMicros(inferenceOnlyMicros, inferenceOnly.map((row) => ({ userId: row.key, reservedMicros: row.reservedMicros })))
  const covering = allocateSharedSettlementMicros(Math.max(0, amountMicros) - inferenceOnlyMicros,
    funders.filter((row) => row.coversExtras).map((row) => ({ userId: row.key, reservedMicros: row.reservedMicros })))
  for (const [key, micros] of covering) result.set(key, micros)
  return result
}

/** Charge settled or retained cost to shared allowances, never beyond what each owner reserved. */
export function allocateSharedSettlementMicros(amountMicros: number, funders: Array<{ userId: string; reservedMicros: number }>): Map<string, number> {
  const reserved = funders.reduce((sum, row) => sum + Math.max(0, row.reservedMicros), 0)
  const coveredMicros = Math.min(Math.max(0, amountMicros), reserved)
  if (coveredMicros <= 0) return new Map()
  return allocateProportionallyMicros(coveredMicros, funders.map((row) => ({ userId: row.userId, availableMicros: row.reservedMicros })))
}

export function totalMicros(allocation: Map<string, number>): number {
  let total = 0
  for (const micros of allocation.values()) total += micros
  return total
}
