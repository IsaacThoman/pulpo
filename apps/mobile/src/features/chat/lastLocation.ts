import { setValue, withMobileDatabase } from '../../data/database'

const KEY = 'ui:lastLocation'

/** How long after leaving the app it still reopens where the user was; later it starts fresh. */
export const LAST_LOCATION_WINDOW_MS = 30 * 60_000
/** How soon after launch a location must be ready to reopen; by then the user has started elsewhere. */
export const LAST_LOCATION_RESTORE_DEADLINE_MS = 2_000

/** The screens above the chat that are reopened: Settings, and the top of My files. */
export type LastLocationScreen = 'Settings' | 'Files'

/** Where the user was: the open chat (never a temporary one) and the screen above it. */
export type LastLocation = { chatId: string | null; screen: LastLocationScreen | null }

/** The reopenable screen above the chat, from the root stack's route names (bottom first). */
export function lastLocationScreen(routeNames: readonly string[]): LastLocationScreen | null {
  const above = routeNames[1]
  if (above === 'Settings') return 'Settings'
  if (above === 'FilesFolder') return 'Files'
  return null
}

/** A kept location still worth reopening at `now`, or null. */
export function restorableLastLocation(value: unknown, now: number): LastLocation | null {
  if (!value || typeof value !== 'object') return null
  const { chatId, screen, leftAt } = value as { chatId?: unknown; screen?: unknown; leftAt?: unknown }
  if (typeof leftAt !== 'number' || leftAt > now || now - leftAt > LAST_LOCATION_WINDOW_MS) return null
  const location: LastLocation = {
    chatId: typeof chatId === 'string' && chatId ? chatId : null,
    screen: screen === 'Settings' || screen === 'Files' ? screen : null,
  }
  return location.chatId || location.screen ? location : null
}

/** Keeps the account's location as the app leaves the foreground at `leftAt`. */
export function rememberLastLocation(namespace: string, location: LastLocation, leftAt: number): Promise<void> {
  const value = location.chatId || location.screen ? { ...location, leftAt } : null
  return setValue(namespace, KEY, value).catch(() => undefined)
}

/** Drops the account's location once the app is back in the foreground. */
export function forgetLastLocation(namespace: string): Promise<void> {
  return setValue(namespace, KEY, null).catch(() => undefined)
}

/**
 * Takes the account's kept location: removes it, and returns it if it is still worth reopening at
 * `now`. Runs behind queued writes, so a location kept just before the activity was recreated is
 * seen, and one kept after it is not removed.
 */
export function takeLastLocation(namespace: string, now: number): Promise<LastLocation | null> {
  return withMobileDatabase(async (database) => {
    const row = await database.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE namespace = ? AND key = ?', namespace, KEY)
    if (!row) return null
    await database.runAsync('DELETE FROM kv WHERE namespace = ? AND key = ?', namespace, KEY)
    return restorableLastLocation(JSON.parse(row.value), now)
  }).catch(() => null)
}
