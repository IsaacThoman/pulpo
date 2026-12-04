import { readCustomBangs, type CustomBang } from './bang-resolver'
import { extension } from './extension-api'
import { defaultOrigin, parseOrigin } from './instance'

export type Theme = 'system' | 'light' | 'dark'
type SyncStatus = 'synced' | 'signed-out' | 'offline'

interface Snapshot {
  origin: string
  accountId: string | null
  bangs: CustomBang[]
  theme: Theme
  updatedAt: number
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

function syncedSnapshot(items: Record<string, unknown> | undefined, origin: string) {
  const metadata = items?.snapshot
  if (!metadata || typeof metadata !== 'object' || !('count' in metadata && 'version' in metadata)
    || typeof metadata.count !== 'number' || !Number.isInteger(metadata.count)
    || metadata.count < 0 || metadata.count > bangKeys.length || typeof metadata.version !== 'string') return

  // Browser sync can deliver items independently. Only apply a complete, matching snapshot.
  const bangs = bangKeys.slice(0, metadata.count).flatMap(key => {
    const item = items?.[key]
    return item && typeof item === 'object' && 'version' in item && 'bang' in item && item.version === metadata.version
      ? readCustomBangs([item.bang]) : []
  })
  if (bangs.length === metadata.count) return snapshot({ ...metadata, bangs }, origin)
}

export function readLocalOrigin(value: unknown): string {
  return (typeof value === 'string' ? parseOrigin(value)?.origin : undefined) ?? defaultOrigin
}

export async function readSettings(): Promise<Snapshot> {
  const [local, sync] = await Promise.all([
    extension.storage.local.get(['origin', 'snapshot']).catch(() => ({} as Record<string, unknown>)),
    extension.storage.sync?.get(['snapshot', ...bangKeys]).catch(() => undefined),
  ])
  const origin = readLocalOrigin(local.origin)
  const localCopy = snapshot(local.snapshot, origin)
  const syncCopy = syncedSnapshot(sync, origin)
  if (syncCopy && (!localCopy || (localCopy.accountId === syncCopy.accountId && syncCopy.updatedAt > localCopy.updatedAt))) {
    return syncCopy
  }
  return localCopy ?? { origin, accountId: null, bangs: [], theme: 'system', updatedAt: 0 }
}

function themePreference(value: unknown): Theme {
  return value === 'light' || value === 'dark' ? value : 'system'
}

async function saveSnapshot(origin: string, accountId: string | null, bangs: CustomBang[], theme: Theme) {
  const local = await extension.storage.local.get('origin')
  if (readLocalOrigin(local.origin) !== origin) return
  const metadata = { origin, accountId, theme, updatedAt: Date.now() }
  await extension.storage.local.set({ snapshot: { ...metadata, bangs } })
  if (accountId) {
    // Separate items keep valid 2 KB templates within storage.sync's per-item byte quota.
    const version = crypto.randomUUID()
    const items = Object.fromEntries(bangKeys.map((key, index) => [key, index < bangs.length
      ? { version, bang: bangs[index] } : null]))
    // Keep the local copy when browser sync is disabled or has reached its quota.
    await extension.storage.sync?.set({ ...items, snapshot: { ...metadata, version, count: bangs.length } })
      .catch(() => undefined)
  }
}

async function accountRequest(origin: string, path: string): Promise<unknown> {
  const response = await fetch(new URL(path, origin), {
    credentials: 'include',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error('Could not read Search account settings.')
  return response.json()
}

export async function refreshPreferences(current: Snapshot): Promise<SyncStatus> {
  const { origin } = current
  try {
    const session = await accountRequest(origin, '/api/search/auth/session') as { user?: { id: string } | null }
    if (session.user === null) {
      if (current.accountId) await saveSnapshot(origin, null, [], 'system')
      return 'signed-out'
    }
    const accountId = session.user?.id
    if (typeof accountId !== 'string' || !accountId) return 'offline'
    if (current.accountId && current.accountId !== accountId) await saveSnapshot(origin, null, [], 'system')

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
    if (current.accountId !== accountId || current.theme !== theme || JSON.stringify(current.bangs) !== JSON.stringify(bangs)) {
      await saveSnapshot(origin, accountId, bangs, theme)
    }
    return appearance.status === 'fulfilled' ? 'synced' : 'offline'
  } catch {
    return 'offline'
  }
}
