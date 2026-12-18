import { sharedChatSchema } from '@pulpo/contracts'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import type { db } from '../database/client.js'
import { chatShares } from '../database/schema.js'

/** Run inside the message deletion transaction. Live links follow the remaining branch. */
export async function revokeDeletedSnapshots(
  tx: Pick<typeof db, 'select' | 'update'>, chatId: string, deleting: Set<string>, now: Date,
) {
  const snapshots = await tx.select({ id: chatShares.id, snapshot: chatShares.snapshot }).from(chatShares)
    .where(and(eq(chatShares.chatId, chatId), isNotNull(chatShares.snapshot)))
  const affected = snapshots.flatMap(({ id, snapshot }) => {
    const parsed = sharedChatSchema.safeParse(snapshot)
    return !parsed.success || parsed.data.responses.some((turn) => deleting.has(turn.id)) ? [id] : []
  })
  if (affected.length) {
    await tx.update(chatShares).set({ revokedAt: now, snapshot: null }).where(inArray(chatShares.id, affected))
  }
}
