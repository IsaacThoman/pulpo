import { forgetFilesTabs } from '@/features/files/tabs/store'
import { forgetPanelTabs } from '@/features/side-panel/store'
import { clearRuntimeComposerDrafts } from '@/lib/local-first/composer-drafts'
import { clearWebComposerSync } from '@/lib/local-first/composer-sync'
import { clearLocalUserData, indexedDbPersister } from '@/lib/local-first/database'
import { clearWebShelves } from '@/lib/local-first/shelf-registry'
import { queryClient } from '@/lib/query-client'
import { runtimeAccountKey } from '@/lib/runtime'
import { resetSessionMemory } from '@/lib/session-memory'

/** Clears the shared query cache, persisted query snapshot, and in-memory session data across account switches. */
export async function forgetActiveAccountQueries(): Promise<void> {
  await queryClient.cancelQueries()
  queryClient.clear()
  await indexedDbPersister.removeClient()
  await resetSessionMemory()
}

/** Clears persisted and in-memory state owned by the active signed-out user. */
export async function clearActiveLogoutState(
  userId: string | undefined,
  options?: { cancelQueries?: boolean },
): Promise<void> {
  if (options?.cancelQueries !== false) await queryClient.cancelQueries()
  queryClient.clear()
  await resetSessionMemory()
  if (userId) {
    clearRuntimeComposerDrafts(userId)
    clearWebShelves()
    clearWebComposerSync()
    await clearLocalUserData(userId)
    forgetFilesTabs(runtimeAccountKey(userId))
    forgetPanelTabs(runtimeAccountKey(userId))
  }
}

/** Clears local caches and tabs belonging to a secondary signed-out account. */
export async function clearSignedOutAccountState(userId: string): Promise<void> {
  clearRuntimeComposerDrafts(userId)
  await clearLocalUserData(userId)
  forgetFilesTabs(runtimeAccountKey(userId))
  forgetPanelTabs(runtimeAccountKey(userId))
}
