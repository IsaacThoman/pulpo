const MAX_CACHED_TIME_ZONES = 1_000
const validTimeZoneCache = new Set<string>()

/** Validates an IANA time zone name using a bounded cache. Rejects numeric offsets unless `allowOffset` is set. */
export function isValidTimeZone(value: string, options?: { allowOffset?: boolean }): boolean {
  if (!options?.allowOffset && /^[+-]/.test(value)) return false
  if (validTimeZoneCache.has(value)) return true
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format()
    if (validTimeZoneCache.size < MAX_CACHED_TIME_ZONES) validTimeZoneCache.add(value)
    return true
  } catch {
    return false
  }
}
