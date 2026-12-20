export const DEFAULT_EXPIRY_DAYS = 30

/** Local YYYY-MM-DD string `days` calendar days from `now`. */
export function addDaysDateInput(days: number, now = new Date()): string {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function defaultExpiryDateInput(now = new Date()): string {
  return addDaysDateInput(DEFAULT_EXPIRY_DAYS, now)
}

/** Converts a YYYY-MM-DD local date into an end-of-day ISO timestamp, or null when invalid or in the past. */
export function expiryDateInputToIso(value: string, now = new Date()): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const endOfDay = new Date(year, month - 1, day, 23, 59, 59, 999)
  if (
    Number.isNaN(endOfDay.getTime())
    || endOfDay.getFullYear() !== year
    || endOfDay.getMonth() !== month - 1
    || endOfDay.getDate() !== day
  ) {
    return null
  }
  if (endOfDay.getTime() <= now.getTime()) return null
  return endOfDay.toISOString()
}
