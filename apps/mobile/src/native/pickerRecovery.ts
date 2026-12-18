import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Crypto from 'expo-crypto'
import * as ImagePicker from 'expo-image-picker'
import { AppState, Platform } from 'react-native'

/** Where a camera or photo-picker result goes. */
export type PickerTarget =
  | { kind: 'composer'; scope: string; source: 'camera' | 'photos' }
  | { kind: 'files'; namespace: string; folderId: string | null }

export interface PickerRecovery {
  accepts: (target: PickerTarget) => boolean
  deliver: (target: PickerTarget, assets: ImagePicker.ImagePickerAsset[]) => void
}

type StoredPick = { id: string; target: PickerTarget; at: number }

const STORAGE_KEY = 'pulpo:picker-in-progress:v1'
/** A pick older than this is not offered again, like the last chat after 30 minutes. */
export const PICKER_RECOVERY_MAX_AGE_MS = 30 * 60_000

const inProgress = new Set<string>()
const recoveries = new Set<PickerRecovery>()
let checks: Promise<void> = Promise.resolve()
let watchingAppState = false

async function readPick(): Promise<StoredPick | null> {
  try {
    const stored = JSON.parse(await AsyncStorage.getItem(STORAGE_KEY) ?? 'null') as StoredPick | null
    return stored?.id && stored.target ? stored : null
  } catch {
    return null
  }
}

async function forgetPick(id: string): Promise<void> {
  if ((await readPick())?.id === id) await AsyncStorage.removeItem(STORAGE_KEY).catch(() => undefined)
}

async function check(now: number): Promise<void> {
  const stored = await readPick()
  if (!stored) return
  if (now - stored.at > PICKER_RECOVERY_MAX_AGE_MS) {
    await forgetPick(stored.id)
    return
  }
  const recovery = [...recoveries].find((candidate) => candidate.accepts(stored.target))
  if (!recovery) return
  const result = await ImagePicker.getPendingResultAsync().catch(() => null)
  const assets = result && 'canceled' in result && !result.canceled ? result.assets : null
  if (assets?.length) {
    await forgetPick(stored.id)
    const recipient = recoveries.has(recovery) && recovery.accepts(stored.target)
      ? recovery
      : [...recoveries].find((candidate) => candidate.accepts(stored.target))
    recipient?.deliver(stored.target, assets)
    return
  }
  // Nothing was left behind: the picker is still open in this session, or it was cancelled.
  if (!inProgress.has(stored.id)) await forgetPick(stored.id)
}

/** Looks for a result the picker delivered after Android recreated the app, one check at a time. */
export function recoverPickerResult(now = Date.now()): Promise<void> {
  checks = checks.then(() => check(now)).catch(() => undefined)
  return checks
}

/**
 * Android: notes where the result of `launch` (the camera or photo picker) belongs while the picker
 * is in front. If Android ends Pulpo meanwhile, expo-image-picker keeps the result for
 * `getPendingResultAsync`, and a registered recovery that accepts the target receives it.
 */
export async function withPickerRecovery<T>(target: PickerTarget, launch: () => Promise<T>): Promise<T> {
  if (Platform.OS !== 'android') return launch()
  const id = Crypto.randomUUID()
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ id, target, at: Date.now() } satisfies StoredPick)).catch(() => undefined)
  inProgress.add(id)
  try {
    return await launch()
  } finally {
    inProgress.delete(id)
    await forgetPick(id)
  }
}

/**
 * Receives picker results meant for `recovery`'s targets, now (after a restart) and whenever the
 * app comes back to the front (after only the activity was recreated). Returns the unregister.
 */
export function registerPickerRecovery(recovery: PickerRecovery): () => void {
  if (Platform.OS !== 'android') return () => undefined
  recoveries.add(recovery)
  if (!watchingAppState) {
    watchingAppState = true
    AppState.addEventListener('change', (state) => {
      if (state === 'active' && recoveries.size) void recoverPickerResult()
    })
  }
  void recoverPickerResult()
  return () => { recoveries.delete(recovery) }
}
