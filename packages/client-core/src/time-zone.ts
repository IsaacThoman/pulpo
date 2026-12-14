import { timeZoneSchema } from '@pulpo/contracts'

const MAX_CACHED_TIME_ZONES = 128
const validatedTimeZones = new Set<string>()

/** Resolve at request creation so timezone changes are picked up without restarting. */
export function deviceTimeZone(): string | undefined {
  try {
    const raw = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof raw !== 'string') return undefined
    const trimmed = raw.trim()
    if (validatedTimeZones.has(trimmed)) return trimmed
    const result = timeZoneSchema.safeParse(trimmed)
    if (!result.success) return undefined
    if (validatedTimeZones.size < MAX_CACHED_TIME_ZONES) validatedTimeZones.add(result.data)
    return result.data
  } catch {
    return undefined
  }
}
