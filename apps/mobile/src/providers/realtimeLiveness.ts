import type { NetworkState } from 'expo-network'

/** How long `client.sync` may go unacknowledged before the socket is treated as dead. */
export const SYNC_ACK_TIMEOUT_MS = 8_000
/** The longest acknowledgement wait, reached after repeated timeouts against a slow but live server. */
export const MAX_SYNC_ACK_TIMEOUT_MS = 32_000
/** A response still running with no event for this long gets a liveness check. */
export const RESPONSE_STALL_MS = 15_000

/** The acknowledgement wait after `consecutiveTimeouts` syncs in a row went unanswered. */
export function syncAckTimeout(consecutiveTimeouts: number): number {
  return Math.min(MAX_SYNC_ACK_TIMEOUT_MS, SYNC_ACK_TIMEOUT_MS * 2 ** Math.max(0, consecutiveTimeouts))
}

const hasNoInternet = (state: NetworkState) => state.isConnected === false || state.isInternetReachable === false

/**
 * Whether the phone now reaches the internet another way (a new network type, or back from no
 * internet), so a socket that still looks open may have died without a close.
 */
export function networkPathChanged(previous: NetworkState | undefined, next: NetworkState): boolean {
  if (!previous || hasNoInternet(next)) return false
  if (hasNoInternet(previous)) return true
  return previous.type !== undefined && next.type !== undefined && previous.type !== next.type
}
