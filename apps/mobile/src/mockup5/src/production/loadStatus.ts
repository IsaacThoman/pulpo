import type { FetchStatus } from '@tanstack/react-query'

/** Where a server read stands while the device has nothing of it to show. */
export type ServerLoadStatus = 'loading' | 'offline' | 'error' | 'ready'

/** The model catalog as the composer shows it: a failed first load is not an empty catalog. */
export type ModelCatalogStatus = 'loading' | 'error' | 'ready'

/** Why an opened chat's transcript is not showing. */
export type ChatLoadIssue = { chatId: string; kind: 'error' | 'offline' }

/**
 * A query's state for a screen that has no cached copy to fall back on. A paused fetch is waiting
 * for a connection, and a retry in flight counts as loading again rather than as the last error.
 */
export function serverLoadStatus(query: { hasData: boolean; isError: boolean; fetchStatus: FetchStatus }): ServerLoadStatus {
  if (query.hasData) return 'ready'
  if (query.fetchStatus === 'paused') return 'offline'
  if (query.fetchStatus === 'fetching') return 'loading'
  return query.isError ? 'error' : 'loading'
}

/** A catalog that loaded once (from the server or the device) stays loaded for the account. */
export function nextModelCatalogStatus(current: ModelCatalogStatus, status: ServerLoadStatus): ModelCatalogStatus {
  if (current === 'ready' || status === 'ready') return 'ready'
  return status === 'error' ? 'error' : 'loading'
}

/** The issue to show for an opened chat, or null while it loads or once it has. */
export function chatLoadIssue(chatId: string, status: ServerLoadStatus): ChatLoadIssue | null {
  return status === 'error' || status === 'offline' ? { chatId, kind: status } : null
}
