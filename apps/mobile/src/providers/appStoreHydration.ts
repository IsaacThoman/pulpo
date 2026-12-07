import { usePreferencesStore } from '../store/preferences'
import { useSessionStore } from '../store/session'
import { purgeLegacyPrototypeSnapshots } from '../mockup5/src/store/prototypeStore'

let inFlight: Promise<void> | null = null
let completed = false

/**
 * Loads the stored session and preferences. Calls made while a load is running join it, so the app
 * opening while the Android assistant's headless task is loading them does not load them twice.
 */
export function hydrateAppStores(): Promise<void> {
  inFlight ??= Promise.allSettled([
    useSessionStore.getState().hydrate(),
    usePreferencesStore.getState().hydrate(),
    purgeLegacyPrototypeSnapshots(),
  ]).then(() => {
    if (useSessionStore.getState().status === 'hydrating') {
      useSessionStore.setState({ status: 'anonymous', error: 'Could not finish loading the app.' })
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
