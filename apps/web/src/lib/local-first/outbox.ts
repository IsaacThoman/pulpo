import { webChatStarted } from '../chat-started'
import { apiRequest, ApiError, isNetworkError } from '@/lib/api'
import { localAccountKey, localDb, type OutboxMutation } from './database'

const flushing = new Map<string, Promise<string[]>>()

export async function enqueueMutation(
  mutation: Omit<OutboxMutation, 'id' | 'createdAt' | 'attempts' | 'nextAttemptAt' | 'idempotencyKey'> & {
    id?: string
    idempotencyKey?: string
  },
): Promise<OutboxMutation> {
  const record: OutboxMutation = {
    ...mutation,
    userId: localAccountKey(mutation.userId),
    id: mutation.id ?? crypto.randomUUID(),
    idempotencyKey: mutation.idempotencyKey ?? crypto.randomUUID(),
    createdAt: Date.now(),
    attempts: 0,
    nextAttemptAt: Date.now(),
  }
  await localDb.outbox.put(record)
  return record
}

async function runOutbox(userId: string, isCurrent: () => boolean): Promise<string[]> {
  if (!navigator.onLine) return []
  const settledPaths: string[] = []
  const accountKey = localAccountKey(userId)
  const due = await localDb.outbox
    .where('[userId+nextAttemptAt]')
    .between([accountKey, DexieMinKey], [accountKey, Date.now()])
    .sortBy('createdAt')
  for (const mutation of due) {
    if (!isCurrent() || localAccountKey(userId) !== accountKey) break
    try {
      if (mutation.path === '/api/chats/start') {
        const body = mutation.body as { chat?: { clientId?: string } } | undefined
        if (body?.chat?.clientId) webChatStarted.ignoreLocal(accountKey, body.chat.clientId)
      }
      await apiRequest(mutation.path, {
        method: mutation.method,
        body: mutation.body,
        // A browser cookie can switch before the auth store or another tab notices.
        headers: { 'x-pulpo-outbox-user': userId },
        idempotencyKey: mutation.idempotencyKey,
      })
      await localDb.outbox.delete(mutation.id)
      settledPaths.push(mutation.path)
    } catch (error) {
      if (!isCurrent() || (error instanceof ApiError && (error.status === 401 || error.code === 'outbox_account_changed'))) break
      if (error instanceof ApiError && error.status < 500 && error.status !== 408 && error.status !== 429) {
        await localDb.outbox.delete(mutation.id)
        settledPaths.push(mutation.path)
        continue
      }
      const attempts = mutation.attempts + 1
      await localDb.outbox.update(mutation.id, {
        attempts,
        lastError: error instanceof Error ? error.message : 'Network request failed',
        nextAttemptAt: Date.now() + Math.min(60_000, 1_000 * 2 ** attempts),
      })
      if (isNetworkError(error) || (error instanceof ApiError && error.status === 429)) break
    }
  }
  return settledPaths
}

const DexieMinKey = -Infinity

export function flushOutbox(userId: string, isCurrent: () => boolean): Promise<string[]> {
  const key = localAccountKey(userId)
  let pending = flushing.get(key)
  if (!pending) {
    pending = runOutbox(userId, isCurrent).finally(() => { flushing.delete(key) })
    flushing.set(key, pending)
  }
  return pending
}
