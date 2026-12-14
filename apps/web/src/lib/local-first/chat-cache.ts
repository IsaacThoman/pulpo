import { localComposerDraftId } from '@pulpo/client-core'
import type { TrashListing } from '@pulpo/contracts'
import { queryClient } from '@/lib/query-client'
import { discardDeferredChats, localAccountKey, localDb } from './database'
import { clearRuntimeComposerDrafts } from './composer-drafts'

interface LocallyCachedChat {
  attachments?: Array<{ id: string }>
  responses?: Array<{ id: string }>
}

/** Remove recoverable local data for chats that are being permanently discarded. */
export async function clearLocalChats(userId: string, chatIds: string[]): Promise<void> {
  const ids = [...new Set(chatIds)]
  if (!ids.length) return

  const idSet = new Set(ids)
  const deferredKvKeys = discardDeferredChats(userId, ids)
  const draftIds = new Set(ids.flatMap((id) => [id, localComposerDraftId(id, true)]))
  clearRuntimeComposerDrafts(userId, draftIds)
  const attachmentIds = new Set<string>()
  const responseIds = new Set<string>()
  for (const chatId of ids) {
    const chat = queryClient.getQueryData<LocallyCachedChat>(['chat', userId, chatId])
    for (const attachment of chat?.attachments ?? []) attachmentIds.add(attachment.id)
    for (const response of chat?.responses ?? []) responseIds.add(response.id)
    queryClient.removeQueries({ queryKey: ['chat', userId, chatId], exact: true })
  }
  queryClient.setQueryData<TrashListing>(['trash', userId], (listing) =>
    listing && { ...listing, items: listing.items.filter((item) => !idSet.has(item.id)) },
  )

  await localDb.transaction('rw', localDb.drafts, localDb.attachmentBlobs, localDb.responseCursors, localDb.kv, async () => {
    await localDb.drafts.where('userId').equals(localAccountKey(userId)).filter((draft) => draftIds.has(draft.chatId)).delete()
    if (attachmentIds.size) await localDb.attachmentBlobs.bulkDelete([...attachmentIds])
    if (responseIds.size) {
      await localDb.responseCursors.filter((cursor) => responseIds.has(cursor.responseId)).delete()
    }
    if (deferredKvKeys.length) await localDb.kv.bulkDelete(deferredKvKeys)
  })
}
