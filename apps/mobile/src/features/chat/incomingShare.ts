import type { IncomingShare } from '../../../modules/pulpo-file-import'
import type { IncomingFileQueue } from './incomingFileQueue'

/**
 * Queues what another app shared for the new-chat composer: the text first, then the files in the
 * order they were shared. Resolves to how many of them could not be kept.
 */
export async function queueIncomingShare(
  share: IncomingShare,
  queue: Pick<IncomingFileQueue, 'enqueue' | 'enqueueText'> & Partial<Pick<IncomingFileQueue, 'captureScope'>>,
): Promise<number> {
  const scope = queue.captureScope?.()
  let failed = 0
  const text = share.text?.trim()
  if (text) await queue.enqueueText(text, scope).catch(() => { failed += 1 })
  for (const uri of share.uris) await queue.enqueue(uri, scope).catch(() => { failed += 1 })
  return failed
}
