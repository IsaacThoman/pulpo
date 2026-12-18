import type { DocKind } from '@pulpo/contracts'

/** IndexedDB databases that y-indexeddb keeps per collaborative document. */
const DOC_CACHE_PREFIX = 'pulpo-doc:'

/**
 * Markdown keeps the name it had before document kinds; other kinds include theirs, so a copy of
 * one kind is never loaded into another kind's document with the same id.
 */
export function docCacheName(accountKey: string, docId: string, kind: DocKind = 'markdown'): string {
  return kind === 'markdown' ? `${DOC_CACHE_PREFIX}${accountKey}:${docId}` : `${DOC_CACHE_PREFIX}${accountKey}:${kind}:${docId}`
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = request.onerror = request.onblocked = () => resolve()
  })
}

export async function clearDocCache(accountKey: string, docId: string, kind: DocKind = 'markdown'): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  await deleteDatabase(docCacheName(accountKey, docId, kind))
  if (kind === 'spreadsheet') await deleteDatabase(`${DOC_CACHE_PREFIX}${accountKey}:spreadsheet-assets:${docId}`)
}

/** Removes every cached document for an account, e.g. on sign-out. */
export async function clearDocCaches(accountKey: string): Promise<void> {
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return
  const prefix = `${DOC_CACHE_PREFIX}${accountKey}:`
  const databases = await indexedDB.databases().catch(() => [])
  await Promise.all(databases.flatMap((database) => database.name?.startsWith(prefix) ? [deleteDatabase(database.name)] : []))
}
