import { applyResponseEventsToSnapshot, type ResponseEvent, type ResponseSnapshot } from '@pulpo/contracts'
import { toSnapshot, type SnapshotResponseRow } from '../responses/service.js'

const MIN_CHECKPOINT_DELTAS = 64
export const MAX_REPLAY_SNAPSHOT_BYTES = 256 * 1024

// Validate Redis history before paying for a full checkpoint in client.sync.
// Only a single uninterrupted run of targeted assistant text is replaceable.
export function planTextReplay(
  response: Pick<SnapshotResponseRow, 'id' | 'status' | 'lastSequence'>,
  cursor: number,
  events: ResponseEvent[],
): ((row: SnapshotResponseRow) => ResponseSnapshot | undefined) | undefined {
  if (response.status !== 'in_progress' || response.lastSequence - cursor < MIN_CHECKPOINT_DELTAS
    || response.lastSequence > cursor + events.length) return

  const itemId = (events[0]?.payload as { item_id?: unknown } | null)?.item_id
  if (typeof itemId !== 'string' || !itemId) return
  // A UUID, timestamp, type, target and sequence alone exceed 128 bytes per
  // event. Use that conservative budget without re-encoding the whole replay.
  const budget = Math.min(MAX_REPLAY_SNAPSHOT_BYTES, events.length * 128)
  const deltas: string[] = []
  let length = 0
  for (const event of events) {
    if (event.responseId !== response.id || event.sequence !== cursor + deltas.length + 1
      || event.type !== 'response.output_text.delta') return
    const payload = event.payload as Record<string, unknown> | null
    if (payload?.item_id !== itemId || payload.content_index !== 0
      || (payload.output_index !== undefined && payload.output_index !== 0)
      || (payload.type !== undefined && payload.type !== event.type)
      || payload.response !== undefined || typeof payload.delta !== 'string' || !payload.delta) return
    length += payload.delta.length
    if (length >= budget) return
    deltas.push(payload.delta)
  }

  return (row) => {
    // The worker checkpoints output and lastSequence together, after flushing Redis.
    // A later sync lookup may have advanced beyond the history we actually checked.
    const covered = row.lastSequence - cursor
    if (row.id !== response.id || row.status !== 'in_progress' || covered < MIN_CHECKPOINT_DELTAS || covered > events.length
      || row.error != null || !row.firstReplyTextAt || !Array.isArray(row.output) || row.output.length !== 1) return
    const message = row.output[0]
    if (message?.id !== itemId || message.type !== 'message' || message.role !== 'assistant'
      || message.status !== 'in_progress' || !Array.isArray(message.content) || message.content.length !== 1) return
    const part = message.content[0]
    if (part?.type !== 'output_text' || typeof part.text !== 'string' || part.text.length >= budget) return
    const suffix = deltas.slice(0, covered).join('')
    if (cursor === 0 ? part.text !== suffix : !part.text.endsWith(suffix)) return

    // Project only the uncovered suffix with the clients' reducer. A single snapshot
    // works with both web's events-first sync and mobile's snapshots-first sync.
    const snapshot = applyResponseEventsToSnapshot(toSnapshot(row), events.slice(covered))
    return Buffer.byteLength(JSON.stringify(snapshot)) < budget ? snapshot : undefined
  }
}
