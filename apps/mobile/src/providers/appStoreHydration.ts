import { getValue, setValue } from '../data/database'
import { usePreferencesStore } from '../store/preferences'
import { useSessionStore } from '../store/session'
import { SESSION_LOAD_ERROR } from '../store/sessionErrors'
import { purgeLegacyPrototypeSnapshots } from '../mockup5/src/store/prototypeStore'

const LEGACY_PROTOTYPE_PURGED_KEY = 'legacyPrototypePurged'

let inFlight: Promise<void> | null = null
let completed = false

async function purgeLegacyPrototypeSnapshotsOnce(): Promise<void> {
  const alreadyPurged = await getValue<boolean>('global', LEGACY_PROTOTYPE_PURGED_KEY).catch(() => false)
  if (alreadyPurged) return
  await purgeLegacyPrototypeSnapshots()
  await setValue('global', LEGACY_PROTOTYPE_PURGED_KEY, true).catch(() => undefined)
}

/**
 * Loads the stored session and preferences. Calls made while a load is running join it, so the app
 * opening while the Android assistant's headless task is loading them does not load them twice.
 */
export function hydrateAppStores(): Promise<void> {
  inFlight ??= Promise.allSettled([
    useSessionStore.getState().hydrate(),
    usePreferencesStore.getState().hydrate(),
    purgeLegacyPrototypeSnapshotsOnce(),
  ]).then(() => {
    if (useSessionStore.getState().status === 'hydrating') {
      useSessionStore.setState({ status: 'anonymous', error: SESSION_LOAD_ERROR })
    }
    if (!usePreferencesStore.getState().hydrated) usePreferencesStore.setState({ hydrated: true })
  }).finally(() => {
    inFlight = null
    completed = true
  })
  return inFlight
}

/** Loads the stored session and preferences unless they already were (by the app or an earlier call). */
export function ensureAppStoresHydrated(): Promise<void> {
  return completed ? Promise.resolve() : hydrateAppStores()
}
