import { readCustomBangs, type CustomBang } from './bang-resolver'
import { extension } from './extension-api'
import { defaultOrigin, parseOrigin } from './instance'

export type Theme = 'system' | 'light' | 'dark'
export type SyncStatus = 'synced' | 'signed-out' | 'offline'

export interface Snapshot {
  origin: string
  accountId: string | null
  bangs: CustomBang[]
  theme: Theme
  updatedAt: number
}

interface SyncSnapshotMeta {
  origin: string
  accountId: string | null
  theme: unknown
  updatedAt: number
  version: string
  count: number
}

const bangKeys = Array.from({ length: 30 }, (_, index) => 'bang' + index)

function snapshot(value: unknown, origin: string): Snapshot | undefined {
  if (!value || typeof value !== 'object'
    || !('origin' in value && 'accountId' in value && 'updatedAt' in value && 'bangs' in value && 'theme' in value)
    || value.origin !== origin || (value.accountId !== null && typeof value.accountId !== 'string')
    || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)) return
  return {
    origin,
    accountId: value.accountId,
    updatedAt: value.updatedAt,
    bangs: value.accountId ? readCustomBangs(value.bangs) : [],
    theme: value.accountId ? themePreference(value.theme) : 'system',
  }
}

function readSyncMeta(value: unknown, origin: string): SyncSnapshotMeta | undefined {
  if (!value || typeof value !== 'object'
    || !('origin' in value && 'accountId' in value && 'updatedAt' in value && 'theme' in value && 'count' in value && 'version' in value)
    || value.origin !== origin
    || (value.accountId !== null && typeof value.accountId !== 'string')
    || typeof value.updatedAt !== 'number' || !Number.isFinite(value.updatedAt)
    || typeof value.count !== 'number' || !Number.isInteger(value.count)
    || value.count < 0 || value.count > bangKeys.length
    || typeof value.version !== 'string') return
  return value as SyncSnapshotMeta
}

function readSyncCount(value: unknown): number {
  if (!value || typeof value !== 'object' || !('count' in value)
    || typeof value.count !== 'number' || !Number.isInteger(value.count)
    || value.count < 0 || value.count > bangKeys.length) return 0
  return value.count
}

function syncedSnapshot(metadata: SyncSnapshotMeta, items: Record<string, unknown>, origin: string) {
  // Browser sync can deliver items independently. Only apply a complete, matching snapshot.
  const bangs = bangKeys.slice(0, metadata.count).flatMap(key => {
    const item = items[key]
    return item && typeof item === 'object' && 'version' in item && 'bang' in item && item.version === metadata.version
      ? readCustomBangs([item.bang]) : []
  })
  if (bangs.length === metadata.count) return snapshot({ ...metadata, bangs }, origin)
}

export function readLocalOrigin(value: unknown): string {
  return (typeof value === 'string' ? parseOrigin(value)?.origin : undefined) ?? defaultOrigin
}

export async function readSettings(): Promise<Snapshot> {
  const [local, syncMetaResult] = await Promise.all([
    extension.storage.local.get(['origin', 'snapshot']).catch(() => ({} as Record<string, unknown>)),
    extension.storage.sync?.get('snapshot').catch(() => undefined),
  ])
  const origin = readLocalOrigin(local.origin)
  const localCopy = snapshot(local.snapshot, origin)
  const syncMeta = readSyncMeta(syncMetaResult?.snapshot, origin)
  if (syncMeta && (!localCopy || (localCopy.accountId === syncMeta.accountId && syncMeta.updatedAt > localCopy.updatedAt))) {
    const syncBangs = syncMeta.count === 0
      ? {}
      : await extension.storage.sync?.get(bangKeys.slice(0, syncMeta.count)).catch(() => undefined)
    const syncCopy = syncBangs ? syncedSnapshot(syncMeta, syncBangs, origin) : undefined
    if (syncCopy) return syncCopy
  }
  return localCopy ?? { origin, accountId: null, bangs: [], theme: 'system', updatedAt: 0 }
}

function themePreference(value: unknown): Theme {
  return value === 'light' || value === 'dark' ? value : 'system'
}

async function touchLocalSnapshot(current: Snapshot) {
  const local = await extension.storage.local.get('origin').catch(() => ({} as Record<string, unknown>))
  if (readLocalOrigin(local.origin) !== current.origin) return
  await extension.storage.local.set({
    snapshot: {
      origin: current.origin,
      accountId: current.accountId,
      theme: current.theme,
      updatedAt: Date.now(),
      bangs: current.bangs,
    },
  })
}

async function saveSnapshot(
  origin: string,
  accountId: string | null,
  bangs: CustomBang[],
  theme: Theme,
  previousBangCount = 0,
) {
  const local = await extension.storage.local.get('origin')
  if (readLocalOrigin(local.origin) !== origin) return
  const metadata = { origin, accountId, theme, updatedAt: Date.now() }
  await extension.storage.local.set({ snapshot: { ...metadata, bangs } })
  const sync = extension.storage.sync
  if (accountId && sync) {
    // Separate items keep valid 2 KB templates within storage.sync's per-item byte quota.
    try {
      const existing = await sync.get('snapshot').catch(() => undefined)
      const previousCount = Math.min(bangKeys.length, Math.max(readSyncCount(existing?.snapshot), previousBangCount))
      const version = crypto.randomUUID()
      const items: Record<string, unknown> = { snapshot: { ...metadata, version, count: bangs.length } }
      for (let index = 0; index < bangs.length; index += 1) {
        items[bangKeys[index]] = { version, bang: bangs[index] }
      }
      // Keep the local copy when browser sync is disabled or has reached its quota.
      await sync.set(items)
      if (bangs.length < previousCount) {
        await sync.remove?.(bangKeys.slice(bangs.length, previousCount))
      }
    } catch {
      // Keep the local copy when browser sync is disabled or has reached its quota.
    }
  }
}

async function accountResponse(origin: string, path: string): Promise<Response> {
  return fetch(new URL(path, origin), {
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
}

async function accountRequest(origin: string, path: string): Promise<unknown> {
  const response = await accountResponse(origin, path)
  if (!response.ok) throw new Error('Could not read Search account settings.')
  return response.json()
}

async function applySyncedAccount(
  current: Snapshot,
  accountId: string,
  bangs: CustomBang[],
  theme: Theme,
  fullSync: boolean,
): Promise<SyncStatus> {
  const changed = current.accountId !== accountId
    || current.theme !== theme
    || JSON.stringify(current.bangs) !== JSON.stringify(bangs)
  if (changed) {
    await saveSnapshot(current.origin, accountId, bangs, theme, current.bangs.length)
  } else if (fullSync) {
    await touchLocalSnapshot(current)
  }
  return fullSync ? 'synced' : 'offline'
}

async function refreshPreferencesLegacy(current: Snapshot): Promise<SyncStatus> {
  const { origin } = current
  const session = await accountRequest(origin, '/api/search/auth/session') as { user?: { id: string } | null }
  if (session.user === null) {
    if (current.accountId) await saveSnapshot(origin, null, [], 'system', current.bangs.length)
    return 'signed-out'
  }
  const accountId = session.user?.id
  if (typeof accountId !== 'string' || !accountId) return 'offline'
  if (current.accountId && current.accountId !== accountId) {
    await saveSnapshot(origin, null, [], 'system', current.bangs.length)
  }

  const [preferences, appearance] = await Promise.allSettled([
    accountRequest(origin, '/api/search/preferences?' + new URLSearchParams({ accountId })),
    accountRequest(origin, '/api/search/appearance'),
  ])
  if (preferences.status === 'rejected') return 'offline'
  const saved = preferences.value as { preferences?: { bangs?: unknown } | null }
  const bangs = readCustomBangs(saved.preferences?.bangs).slice(0, bangKeys.length)
  const theme = appearance.status === 'fulfilled'
    ? themePreference((appearance.value as { theme?: unknown })?.theme)
    : current.accountId === accountId ? current.theme : 'system'
  return applySyncedAccount(current, accountId, bangs, theme, appearance.status === 'fulfilled')
}

export async function refreshPreferences(current: Snapshot): Promise<SyncStatus> {
  const { origin } = current
  try {
    const response = await accountResponse(origin, '/api/search/bootstrap')
    if (response.status === 404) {
      return await refreshPreferencesLegacy(current)
    }
    if (!response.ok) return 'offline'
    const bootstrap = await response.json() as {
      user?: { id?: unknown } | null
      preferences?: { bangs?: unknown } | null
      appearance?: { theme?: unknown } | null
    }
    if (bootstrap?.user === null) {
      if (current.accountId) await saveSnapshot(origin, null, [], 'system', current.bangs.length)
      return 'signed-out'
    }
    const accountId = bootstrap?.user?.id
    if (typeof accountId !== 'string' || !accountId) return 'offline'
    const bangs = readCustomBangs(bootstrap.preferences?.bangs).slice(0, bangKeys.length)
    const theme = themePreference(bootstrap.appearance?.theme)
    return await applySyncedAccount(current, accountId, bangs, theme, true)
  } catch {
    return 'offline'
  }
}
