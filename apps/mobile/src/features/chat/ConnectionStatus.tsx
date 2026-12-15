import type { RealtimeConnectionPhase } from '../../providers/realtimeConnection'

/** Android only (ConnectionStatus.android.tsx); iOS keeps the chat screen's own banner. */
export function ConnectionStatus(_props: { phase: RealtimeConnectionPhase; offline: boolean; syncError: string | null }) {
  return null
}
