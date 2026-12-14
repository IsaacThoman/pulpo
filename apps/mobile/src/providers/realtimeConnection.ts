export type RealtimeConnectionPhase = 'idle' | 'connecting' | 'connected' | 'reconnecting'

export const REALTIME_UNAVAILABLE_MESSAGE = 'Realtime is temporarily unavailable. Retrying…'
export const INITIAL_CONNECTION_FAILURE_DELAY_MS = 10_000
export const FOREGROUND_CONNECTION_GRACE_MS = 10_000

export function phaseAfterDisconnect(
  hasSynchronized: boolean,
  appIsActive: boolean,
  foregroundGraceElapsed = true,
): RealtimeConnectionPhase {
  if (!appIsActive) return 'idle'
  return hasSynchronized && foregroundGraceElapsed ? 'reconnecting' : 'connecting'
}

export function shouldShowConnectionBanner(input: {
  phase: RealtimeConnectionPhase
  offline: boolean
  syncError: string | null
}): boolean {
  return input.offline || input.phase === 'reconnecting' || Boolean(input.syncError)
}

/**
 * The sync error the connection banner shows. While the device is offline, the offline notice
 * explains a socket that can't connect better than the unavailable notice does.
 */
export function visibleSyncError(syncError: string | null, offline: boolean): string | null {
  return offline && syncError === REALTIME_UNAVAILABLE_MESSAGE ? null : syncError
}

export type ConnectionNotice = { kind: 'offline' | 'unreachable' | 'reconnecting'; message: string }

/** Android's connection banner, which is about the connection alone: one-off sync failures are snackbars there. */
export function connectionNotice(input: { phase: RealtimeConnectionPhase; offline: boolean; syncError: string | null }): ConnectionNotice | null {
  if (input.offline) return { kind: 'offline', message: 'Offline · messages will send when Pulpo reconnects' }
  if (input.syncError === REALTIME_UNAVAILABLE_MESSAGE) return { kind: 'unreachable', message: 'Can’t reach Pulpo. Retrying…' }
  if (input.phase === 'reconnecting') return { kind: 'reconnecting', message: 'Reconnecting to Pulpo…' }
  return null
}

/** A sync failure that is not about the connection itself, which Android reports once in a snackbar. */
export function isOneOffSyncFailure(syncError: string | null): syncError is string {
  return Boolean(syncError) && syncError !== REALTIME_UNAVAILABLE_MESSAGE
}
