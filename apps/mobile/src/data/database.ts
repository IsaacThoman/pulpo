import { shelfComposerCheckpoint, type ComposerCheckpoint, type ShelfHandoff, type ShelfCheckpoint } from '@pulpo/client-core'
import * as SQLite from 'expo-sqlite'
import {
  MOBILE_DATABASE_VERSION,
  MOBILE_FAST_OPEN_PRAGMAS,
  MOBILE_SCHEMA,
  MIGRATE_CHAT_DETAILS_V4,
  MIGRATE_FILE_DOCS_INDEX_V5,
  attachmentEvictionPlan,
  cacheNamespace,
  orderOutbox,
  outboxRetryDelay,
  type AttachmentCacheRecord,
  type OutboxRecord,
} from './schema'
import type { ServerChat } from '../types'
import {
  MAX_CACHED_CHAT_DETAIL_BYTES,
  cachedChatDetailIdsToEvict,
  cachedChatIdsToRemove,
  mergeCachedChat,
  withoutCachedChatDetails,
} from './cache'
import { trackTranscriptWrite } from './transcriptResidency'
import { createOperationQueue } from './operationQueue'
import { rememberCachedChatBytes } from './cachedChatBytes'

let databasePromise: Promise<SQLite.SQLiteDatabase> | undefined
const enqueueDatabaseOperation = createOperationQueue()
const nonEmptyOutboxNamespaces = new Set<string>()
let outboxCountsInitialized = false

export async function mobileDatabase(): Promise<SQLite.SQLiteDatabase> {
  databasePromise ??= SQLite.openDatabaseAsync('pulpo-mobile.db').then(async (database) => {
    const versionRow = await database.getFirstAsync<{ user_version: number }>('PRAGMA user_version')
    if (versionRow?.user_version === MOBILE_DATABASE_VERSION) {
      await database.execAsync(MOBILE_FAST_OPEN_PRAGMAS)
    } else {
      await database.execAsync(MOBILE_SCHEMA)
      const appliedRows = await database.getAllAsync<{ version: number }>('SELECT version FROM migrations')
      const applied = new Set(appliedRows.map((row) => row.version))
      if (!applied.has(4)) {
        await database.withTransactionAsync(async () => {
          await database.execAsync(MIGRATE_CHAT_DETAILS_V4)
          await database.runAsync('INSERT INTO migrations(version, applied_at) VALUES (?, ?)', 4, Date.now())
        })
        const namespaces = await database.getAllAsync<{ namespace: string }>('SELECT DISTINCT namespace FROM chat_details')
        for (const { namespace } of namespaces) await trimOpenedChatDetailsInDatabase(database, namespace, 50)
      }
      if (!applied.has(MOBILE_DATABASE_VERSION)) {
        await database.withTransactionAsync(async () => {
          await database.execAsync(MIGRATE_FILE_DOCS_INDEX_V5)
          await database.runAsync('INSERT INTO migrations(version, applied_at) VALUES (?, ?)', MOBILE_DATABASE_VERSION, Date.now())
        })
      }
      await database.execAsync(`PRAGMA user_version = ${MOBILE_DATABASE_VERSION};`)
    }
    const outboxRows = await database.getAllAsync<{ namespace: string }>('SELECT DISTINCT namespace FROM outbox')
    nonEmptyOutboxNamespaces.clear()
    for (const row of outboxRows) nonEmptyOutboxNamespaces.add(row.namespace)
    outboxCountsInitialized = true
    return database
  })
  return databasePromise
}

function withDatabase<T>(operation: (database: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  return enqueueDatabaseOperation(async () => operation(await mobileDatabase()))
}

/** Runs a read-only query directly on the opened WAL database without waiting behind queued writes. */
async function withReadDatabase<T>(operation: (database: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  return operation(await mobileDatabase())
}

/** Runs an operation in the shared database queue, for feature stores (e.g. Files documents). */
export function withMobileDatabase<T>(operation: (database: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  return withDatabase(operation)
}

export { cacheNamespace }

export function kvLookupKey(namespace: string, key: string): string {
  return `${namespace}\u0000${key}`
}

export async function getValue<T>(namespace: string, key: string): Promise<T | null> {
  return withReadDatabase(async (database) => {
    const row = await database.getFirstAsync<{ value: string }>(
      'SELECT value FROM kv WHERE namespace = ? AND key = ?', namespace, key,
    )
    return row ? JSON.parse(row.value) as T : null
  })
}

/** Batches multiple `(namespace, key)` reads into a single SQLite SELECT. */
export async function getValues(
  pairs: ReadonlyArray<readonly [namespace: string, key: string]>,
): Promise<Map<string, unknown>> {
  const result = new Map<string, unknown>()
  if (pairs.length === 0) return result
  return withReadDatabase(async (database) => {
    const clauses: string[] = []
    const params: string[] = []
    for (const [namespace, key] of pairs) {
      clauses.push('(namespace = ? AND key = ?)')
      params.push(namespace, key)
    }
    const rows = await database.getAllAsync<{ namespace: string; key: string; value: string }>(
      `SELECT namespace, key, value FROM kv WHERE ${clauses.join(' OR ')}`,
      ...params,
    )
    for (const row of rows) {
      result.set(kvLookupKey(row.namespace, row.key), JSON.parse(row.value))
    }
    return result
  })
}

export async function setValue(namespace: string, key: string, value: unknown): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync(
      `INSERT INTO kv(namespace, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      namespace, key, JSON.stringify(value), Date.now(),
    )
  })
}

export async function clearNamespace(namespace: string): Promise<string[]> {
  return withDatabase(async (database) => {
    const files = await database.getAllAsync<{ local_uri: string }>(
      'SELECT local_uri FROM attachment_cache WHERE namespace = ? UNION ALL SELECT local_uri FROM file_cache WHERE namespace = ?', namespace, namespace,
    )
    const shelfRow = await database.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE namespace = ? AND key = ?', namespace, 'shelved-drafts')
    const shelf = shelfRow ? JSON.parse(shelfRow.value) as ShelfCheckpoint : undefined
    const shelfSources = [...Object.values(shelf?.files ?? {}), ...(shelf?.operations ?? []).flatMap((op) => [
      ...(op.action.type === 'save' ? op.action.draft.attachments : op.action.type === 'restore' ? op.action.replacement?.attachments ?? [] : []), ...(op.removed ?? []),
    ])].map((a) => a.source).filter((source): source is string => typeof source === 'string' && source.includes('/shelved-drafts/'))
    const draftRows = await database.getAllAsync<{ attachments: string }>('SELECT attachments FROM drafts WHERE namespace = ?', namespace)
    for (const row of draftRows) for (const a of JSON.parse(row.attachments) as Array<{ uri?: string }>) if (a.uri?.includes('/shelved-drafts/')) shelfSources.push(a.uri)
    await database.withTransactionAsync(async () => {
      for (const table of ['kv', 'drafts', 'response_cursors', 'outbox', 'chat_cache', 'chat_access', 'chat_fts', 'attachment_cache', 'file_docs', 'file_doc_updates', 'file_cache']) {
        await database.runAsync(`DELETE FROM ${table} WHERE namespace = ?`, namespace)
      }
    })
    nonEmptyOutboxNamespaces.delete(namespace)
    return [...new Set([...files.map((file) => file.local_uri), ...shelfSources])]
  })
}

export async function clearDownloadedData(namespace: string): Promise<string[]> {
  return withDatabase(async (database) => {
    const files = await database.getAllAsync<{ local_uri: string }>(
      'SELECT local_uri FROM attachment_cache WHERE namespace = ? UNION ALL SELECT local_uri FROM file_cache WHERE namespace = ?', namespace, namespace,
    )
    await database.withTransactionAsync(async () => {
      for (const table of ['chat_cache', 'chat_access', 'chat_fts', 'attachment_cache', 'file_cache']) {
        await database.runAsync(`DELETE FROM ${table} WHERE namespace = ?`, namespace)
      }
      // Documents with edits not yet uploaded are the user's work, not downloaded data.
      await database.runAsync(`DELETE FROM file_doc_updates WHERE namespace = ? AND doc_id IN
        (SELECT doc_id FROM file_docs WHERE namespace = ? AND dirty = 0)`, namespace, namespace)
      await database.runAsync('DELETE FROM file_docs WHERE namespace = ? AND dirty = 0', namespace)
    })
    return files.map((file) => file.local_uri)
  })
}

export async function recordCachedAttachment(
  namespace: string,
  attachmentId: string,
  localUri: string,
  sizeBytes: number,
  quotaBytes: number,
): Promise<string[]> {
  return withDatabase(async (database) => {
    const now = Date.now()
    await database.runAsync(
      `INSERT INTO attachment_cache(namespace, attachment_id, local_uri, size_bytes, last_accessed)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(namespace, attachment_id) DO UPDATE SET
         local_uri = excluded.local_uri,
         size_bytes = excluded.size_bytes,
         last_accessed = excluded.last_accessed`,
      namespace, attachmentId, localUri, sizeBytes, now,
    )
    const rows = await database.getAllAsync<{
      attachment_id: string
      local_uri: string
      size_bytes: number
      last_accessed: number
    }>('SELECT attachment_id, local_uri, size_bytes, last_accessed FROM attachment_cache WHERE namespace = ?', namespace)
    const records: AttachmentCacheRecord[] = rows.map((row) => ({
      attachmentId: row.attachment_id,
      localUri: row.local_uri,
      sizeBytes: row.size_bytes,
      lastAccessed: row.last_accessed,
    }))
    const evictions = attachmentEvictionPlan(records, quotaBytes)
    if (evictions.length) {
      const placeholders = evictions.map(() => '?').join(', ')
      await database.runAsync(
        `DELETE FROM attachment_cache WHERE namespace = ? AND attachment_id IN (${placeholders})`,
        namespace,
        ...evictions.map((record) => record.attachmentId),
      )
    }
    return evictions.map((record) => record.localUri)
  })
}

export async function cachedAttachmentUri(namespace: string, attachmentId: string): Promise<string | null> {
  return withDatabase(async (database) => {
    const row = await database.getFirstAsync<{ local_uri: string }>(
      'SELECT local_uri FROM attachment_cache WHERE namespace = ? AND attachment_id = ?',
      namespace,
      attachmentId,
    )
    if (!row) return null
    await database.runAsync(
      'UPDATE attachment_cache SET last_accessed = ? WHERE namespace = ? AND attachment_id = ?',
      Date.now(),
      namespace,
      attachmentId,
    )
    return row.local_uri
  })
}

export async function removeCachedAttachment(namespace: string, attachmentId: string): Promise<string | null> {
  return withDatabase(async (database) => {
    const row = await database.getFirstAsync<{ local_uri: string }>(
      'SELECT local_uri FROM attachment_cache WHERE namespace = ? AND attachment_id = ?',
      namespace,
      attachmentId,
    )
    await database.runAsync(
      'DELETE FROM attachment_cache WHERE namespace = ? AND attachment_id = ?',
      namespace,
      attachmentId,
    )
    return row?.local_uri ?? null
  })
}

export async function saveDraft(namespace: string, chatId: string, body: string, attachments: unknown[]): Promise<void> {
  if (chatId.startsWith('temporary:')) return
  await withDatabase(async (database) => {
    if (!body && attachments.length === 0) {
      await database.runAsync('DELETE FROM drafts WHERE namespace = ? AND chat_id = ?', namespace, chatId)
      return
    }
    await database.runAsync(
      `INSERT INTO drafts(namespace, chat_id, body, attachments, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(namespace, chat_id) DO UPDATE SET body = excluded.body, attachments = excluded.attachments, updated_at = excluded.updated_at`,
      namespace, chatId, body, JSON.stringify(attachments), Date.now(),
    )
  })
}

export async function loadDraft<T>(namespace: string, chatId: string): Promise<{ body: string; attachments: T[] } | null> {
  if (chatId.startsWith('temporary:')) return null
  return withReadDatabase(async (database) => {
    const row = await database.getFirstAsync<{ body: string; attachments: string }>(
      'SELECT body, attachments FROM drafts WHERE namespace = ? AND chat_id = ?', namespace, chatId,
    )
    return row ? { body: row.body, attachments: JSON.parse(row.attachments) as T[] } : null
  })
}

async function cacheChatsInDatabase(database: SQLite.SQLiteDatabase, namespace: string, chats: ServerChat[]): Promise<void> {
  await database.withTransactionAsync(async () => {
    // Account refreshes can contain thousands of unchanged summaries. Read their
    // metadata in a single batch instead of one native SQLite round trip per row.
    const ids = chats.length > 1 ? JSON.stringify(chats.map((chat) => chat.id)) : undefined
    const summaries = ids ? new Map((await database.getAllAsync<{ chat_id: string; payload: string }>(
      'SELECT chat_id, payload FROM chat_cache WHERE namespace = ? AND chat_id IN (SELECT value FROM json_each(?))', namespace, ids,
    )).map((row) => [row.chat_id, row])) : undefined
    for (const chat of chats) {
      if (chat.temporary) {
        await database.runAsync('DELETE FROM chat_cache WHERE namespace = ? AND chat_id = ?', namespace, chat.id)
        await database.runAsync('DELETE FROM chat_access WHERE namespace = ? AND chat_id = ?', namespace, chat.id)
        summaries?.delete(chat.id)
        continue
      }
      const current = summaries ? summaries.get(chat.id) : await database.getFirstAsync<{ payload: string }>(
        'SELECT payload FROM chat_cache WHERE namespace = ? AND chat_id = ?', namespace, chat.id,
      )
      const summary = withoutCachedChatDetails(mergeCachedChat(current ? JSON.parse(current.payload) : null, chat))
      const summaryPayload = JSON.stringify(summary)
      if (summaryPayload !== current?.payload) await database.runAsync(
        `INSERT INTO chat_cache(namespace, chat_id, payload, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(namespace, chat_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
        namespace, chat.id, summaryPayload, Date.parse(summary.updatedAt) || Date.now(),
      )
      summaries?.set(chat.id, { chat_id: chat.id, payload: summaryPayload })
      if (chat.responses !== undefined) {
        const detail = await database.getFirstAsync<{ payload: string }>(
          'SELECT payload FROM chat_details WHERE namespace = ? AND chat_id = ?', namespace, chat.id,
        )
        const existingDetail = detail ? JSON.parse(detail.payload) as ServerChat : null
        const merged = mergeCachedChat(existingDetail, chat)
        // Summary metadata is authoritative in chat_cache. Keep its old copy in
        // an existing document so renames and queue updates cannot rewrite bodies.
        const payload = JSON.stringify(existingDetail
          ? { ...existingDetail, responses: merged.responses, attachments: merged.attachments }
          : merged)
        if (payload !== detail?.payload) {
          // SQLite measures the document as it stores it, so a multi-megabyte payload crosses
          // the JS bridge once; an oversized one is dropped again inside this transaction.
          await database.runAsync(`INSERT INTO chat_details(namespace, chat_id, payload, payload_bytes) VALUES (?1, ?2, ?3, length(CAST(?3 AS BLOB)))
            ON CONFLICT(namespace, chat_id) DO UPDATE SET payload = excluded.payload, payload_bytes = excluded.payload_bytes`,
          namespace, chat.id, payload)
          const oversized = await database.runAsync('DELETE FROM chat_details WHERE namespace = ? AND chat_id = ? AND payload_bytes > ?', namespace, chat.id, MAX_CACHED_CHAT_DETAIL_BYTES)
          if (oversized.changes > 0) await database.runAsync('DELETE FROM chat_access WHERE namespace = ? AND chat_id = ?', namespace, chat.id)
        }
      }
    }
  })
}

export function cacheChats(namespace: string, chats: ServerChat[]): Promise<void> {
  const pending = withDatabase((database) => cacheChatsInDatabase(database, namespace, chats))
  for (const chat of chats) trackTranscriptWrite(namespace, chat.id, chat.responses ? 'detail' : 'summary', pending)
  return pending
}

async function trimOpenedChatDetailsInDatabase(database: SQLite.SQLiteDatabase, namespace: string, limit: number): Promise<void> {
  const records = await database.getAllAsync<{ chatId: string; openedAt: number; payloadBytes: number }>(
    `SELECT d.chat_id AS chatId, COALESCE(a.opened_at, c.updated_at) AS openedAt, d.payload_bytes AS payloadBytes
     FROM chat_details d JOIN chat_cache c ON c.namespace = d.namespace AND c.chat_id = d.chat_id
     LEFT JOIN chat_access a ON a.namespace = d.namespace AND a.chat_id = d.chat_id WHERE d.namespace = ?`, namespace,
  )
  const evicted = cachedChatDetailIdsToEvict(records, limit)
  if (!evicted.length) return
  await database.withTransactionAsync(async () => {
    for (const id of evicted) {
      await database.runAsync('DELETE FROM chat_details WHERE namespace = ? AND chat_id = ?', namespace, id)
      await database.runAsync('DELETE FROM chat_access WHERE namespace = ? AND chat_id = ?', namespace, id)
    }
  })
}

export function cacheOpenedChat(
  namespace: string,
  chat: ServerChat,
  limit = 50,
): Promise<void> {
  const pending = withDatabase(async (database) => {
    await cacheChatsInDatabase(database, namespace, [chat])
    if (chat.temporary) return
    await database.runAsync(
      `INSERT INTO chat_access(namespace, chat_id, opened_at) VALUES (?, ?, ?)
       ON CONFLICT(namespace, chat_id) DO UPDATE SET opened_at = excluded.opened_at`,
      namespace, chat.id, Date.now(),
    )
    await trimOpenedChatDetailsInDatabase(database, namespace, limit)
  })
  trackTranscriptWrite(namespace, chat.id, 'detail', pending)
  return pending
}

export async function markCachedChatOpened(namespace: string, chatId: string, limit = 50): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync(
      `INSERT INTO chat_access(namespace, chat_id, opened_at) VALUES (?, ?, ?)
       ON CONFLICT(namespace, chat_id) DO UPDATE SET opened_at = excluded.opened_at`,
      namespace, chatId, Date.now(),
    )
    await trimOpenedChatDetailsInDatabase(database, namespace, limit)
  })
}

async function reconcileCachedChatScopeInternal(
  namespace: string,
  chats: ServerChat[],
  scope: 'active' | 'deleted' | 'all',
  limit: number,
  cacheIncoming: boolean,
): Promise<void> {
  await withDatabase(async (database) => {
    if (cacheIncoming) await cacheChatsInDatabase(database, namespace, chats)
    const incomingIds = new Set(chats.map((chat) => chat.id))
    const removedIds = scope === 'all'
      ? (await database.getAllAsync<{ chat_id: string }>(
        'SELECT chat_id FROM chat_cache WHERE namespace = ?', namespace,
      )).flatMap((row) => incomingIds.has(row.chat_id) ? [] : [row.chat_id])
      : cachedChatIdsToRemove(
        (await database.getAllAsync<{ chat_id: string; deleted_at: string | null }>(
          "SELECT chat_id, json_extract(payload, '$.deletedAt') AS deleted_at FROM chat_cache WHERE namespace = ?", namespace,
        )).map((row) => ({ id: row.chat_id, deletedAt: row.deleted_at })),
        incomingIds,
        scope,
      )
    if (removedIds.length) {
      await database.withTransactionAsync(async () => {
        for (const chatId of removedIds) {
          await database.runAsync('DELETE FROM chat_cache WHERE namespace = ? AND chat_id = ?', namespace, chatId)
          await database.runAsync('DELETE FROM chat_access WHERE namespace = ? AND chat_id = ?', namespace, chatId)
        }
      })
    }
    await trimOpenedChatDetailsInDatabase(database, namespace, limit)
  })
}

export function reconcileCachedChatScope(
  namespace: string,
  chats: ServerChat[],
  scope: 'active' | 'deleted' | 'all',
  limit: number,
): Promise<void> {
  return reconcileCachedChatScopeInternal(namespace, chats, scope, limit, true)
}

/** Remove stale summaries after list queries have already queued their writes. */
export function pruneCachedChatScope(
  namespace: string,
  chats: ServerChat[],
  scope: 'active' | 'deleted' | 'all',
  limit: number,
): Promise<void> {
  return reconcileCachedChatScopeInternal(namespace, chats, scope, limit, false)
}

const maintenance = new Map<string, { limit: number; promise: Promise<void> }>()

export function trimCachedChats(namespace: string, limit: number): Promise<void> {
  const existing = maintenance.get(namespace)
  if (existing) { existing.limit = limit; return existing.promise }
  const entry = { limit, promise: Promise.resolve() }
  entry.promise = withDatabase(async (database) => {
    let applied: number
    do {
      applied = entry.limit
      await trimOpenedChatDetailsInDatabase(database, namespace, applied)
    } while (applied !== entry.limit)
  })
  maintenance.set(namespace, entry)
  const cleanup = () => { if (maintenance.get(namespace) === entry) maintenance.delete(namespace) }
  void entry.promise.then(cleanup, cleanup)
  return entry.promise
}

export async function cachedChatSummaries(namespace: string): Promise<ServerChat[]> {
  return withReadDatabase(async (database) => {
    const rows = await database.getAllAsync<{ payload: string }>(
      'SELECT payload FROM chat_cache WHERE namespace = ? ORDER BY updated_at DESC', namespace,
    )
    return rows.map((row) => JSON.parse(row.payload) as ServerChat).filter((chat) => !chat.temporary)
  })
}

export async function cachedChat(namespace: string, chatId: string, beforeDecode?: () => Promise<void>): Promise<ServerChat | undefined> {
  const row = await withReadDatabase((database) => database.getFirstAsync<{ summary: string; detail: string | null; detailBytes: number | null }>(
    `SELECT c.payload AS summary, d.payload AS detail, d.payload_bytes AS detailBytes FROM chat_cache c
     LEFT JOIN chat_details d ON d.namespace = c.namespace AND d.chat_id = c.chat_id
     WHERE c.namespace = ? AND c.chat_id = ?`, namespace, chatId,
  ))
  await beforeDecode?.()
  if (!row) return undefined
  const chat = mergeCachedChat(row.detail ? JSON.parse(row.detail) : null, JSON.parse(row.summary))
  if (chat.temporary) return undefined
  if (row.detailBytes !== null && row.detailBytes !== undefined) rememberCachedChatBytes(chat, row.detailBytes)
  return chat
}

export async function cachedChatBytes(namespace: string, chatId: string): Promise<number | undefined> {
  return withReadDatabase(async (database) => (await database.getFirstAsync<{ payload_bytes: number }>(
    'SELECT payload_bytes FROM chat_details WHERE namespace = ? AND chat_id = ?', namespace, chatId,
  ))?.payload_bytes)
}

/** Lightweight title search over indexed `chat_cache(namespace, updated_at DESC)` without FTS5 write amplification. */
export async function searchCachedChats(namespace: string, query: string): Promise<string[]> {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return []
  return withReadDatabase(async (database) => {
    const pattern = `%${trimmed.replace(/[\\%_]/g, '\\$&')}%`
    const rows = await database.getAllAsync<{ chat_id: string }>(
      `SELECT chat_id FROM chat_cache
       WHERE namespace = ? AND lower(json_extract(payload, '$.title')) LIKE ? ESCAPE '\\'
       ORDER BY updated_at DESC LIMIT 50`,
      namespace, pattern,
    )
    return rows.map((row) => row.chat_id)
  })
}

export async function enqueueOutbox(record: OutboxRecord): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync(
      `INSERT INTO outbox(id, namespace, entity_key, method, path, body, created_at, attempts, next_attempt_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      record.id, record.namespace, record.entityKey, record.method, record.path, record.body,
      record.createdAt, record.attempts, record.nextAttemptAt,
    )
    nonEmptyOutboxNamespaces.add(record.namespace)
  })
}

export async function pendingOutbox(namespace: string): Promise<OutboxRecord[]> {
  return withReadDatabase(async (database) => {
    if (outboxCountsInitialized && !nonEmptyOutboxNamespaces.has(namespace)) return []
    const rows = await database.getAllAsync<{
      id: string; namespace: string; entity_key: string; method: OutboxRecord['method']; path: string;
      body: string | null; created_at: number; attempts: number; next_attempt_at: number;
    }>('SELECT * FROM outbox WHERE namespace = ?', namespace)
    if (rows.length === 0) nonEmptyOutboxNamespaces.delete(namespace)
    else nonEmptyOutboxNamespaces.add(namespace)
    return orderOutbox(rows.map((row) => ({
      id: row.id, namespace: row.namespace, entityKey: row.entity_key, method: row.method,
      path: row.path, body: row.body, createdAt: row.created_at, attempts: row.attempts,
      nextAttemptAt: row.next_attempt_at,
    })))
  })
}

export async function completeOutbox(id: string): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync('DELETE FROM outbox WHERE id = ?', id)
  })
}

export async function completeOutboxEntity(namespace: string, entityKey: string): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync('DELETE FROM outbox WHERE namespace = ? AND entity_key = ?', namespace, entityKey)
  })
}

export async function failOutbox(id: string, attempts: number, message: string): Promise<void> {
  const delay = outboxRetryDelay(attempts)
  await withDatabase(async (database) => {
    await database.runAsync(
      'UPDATE outbox SET attempts = ?, next_attempt_at = ?, last_error = ? WHERE id = ?',
      attempts, Date.now() + delay, message.slice(0, 500), id,
    )
  })
}

export async function saveResponseCursor(namespace: string, responseId: string, sequence: number): Promise<void> {
  await saveResponseCursors(namespace, { [responseId]: sequence })
}

export async function saveResponseCursors(namespace: string, cursors: Record<string, number>): Promise<void> {
  const entries = Object.entries(cursors)
  if (entries.length === 0) return
  await withDatabase(async (database) => {
    const now = Date.now()
    await database.withTransactionAsync(async () => {
      for (const [responseId, sequence] of entries) {
        await database.runAsync(
          `INSERT INTO response_cursors(namespace, response_id, sequence, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(namespace, response_id) DO UPDATE SET sequence = max(sequence, excluded.sequence), updated_at = excluded.updated_at`,
          namespace, responseId, sequence, now,
        )
      }
    })
  })
}

export async function deleteResponseCursor(namespace: string, responseId: string): Promise<void> {
  await withDatabase(async (database) => {
    await database.runAsync(
      'DELETE FROM response_cursors WHERE namespace = ? AND response_id = ?', namespace, responseId,
    )
  })
}

export async function responseCursors(namespace: string): Promise<Record<string, number>> {
  return withReadDatabase(async (database) => {
    const rows = await database.getAllAsync<{ response_id: string; sequence: number }>(
      'SELECT response_id, sequence FROM response_cursors WHERE namespace = ?', namespace,
    )
    return Object.fromEntries(rows.map((row) => [row.response_id, row.sequence]))
  })
}

/** Commit an explicit shelf transfer together with the new-chat draft. */
export async function saveShelfCheckpoint(namespace: string, value: unknown, composer?: { body: string; attachments: unknown[]; syncKey?: string; handoff?: ShelfHandoff }): Promise<void> {
  await withDatabase(async (database) => {
    await database.withTransactionAsync(async () => {
      await database.runAsync(`INSERT INTO kv(namespace, key, value, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        namespace, 'shelved-drafts', JSON.stringify(value), Date.now())
      if (composer?.handoff?.isCurrent && !composer.handoff.isCurrent()) throw new Error('The composer changed. Please try again.')
      if (composer) await database.runAsync(`INSERT INTO drafts(namespace, chat_id, body, attachments, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(namespace, chat_id) DO UPDATE SET body = excluded.body, attachments = excluded.attachments, updated_at = excluded.updated_at`,
        namespace, 'new', composer.body, JSON.stringify(composer.attachments), Date.now())
      if (composer?.syncKey && composer.handoff) {
        const row = await database.getFirstAsync<{ value: string }>('SELECT value FROM kv WHERE namespace = ? AND key = ?', namespace, composer.syncKey)
        const checkpoint = shelfComposerCheckpoint(row ? JSON.parse(row.value) as ComposerCheckpoint : null, composer.handoff)
        await database.runAsync(`INSERT INTO kv(namespace, key, value, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
          namespace, composer.syncKey, JSON.stringify(checkpoint), Date.now())
      }
    })
  })
}

export async function shelfFileIsUsedByDraft(namespace: string, localId: string, serverId?: string): Promise<boolean> {
  return withReadDatabase(async (database) => {
    const rows = await database.getAllAsync<{ attachments: string }>('SELECT attachments FROM drafts WHERE namespace = ?', namespace)
    return rows.some((row) => (JSON.parse(row.attachments) as Array<{ localId?: string; serverId?: string }>).some((a) => a.localId === localId || serverId && a.serverId === serverId))
  })
}
