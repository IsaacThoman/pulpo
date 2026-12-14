import { addNetworkStateListener, getNetworkStateAsync, type NetworkState } from 'expo-network'

const signature = (state: NetworkState) => `${state.type ?? ''}:${state.isConnected ?? ''}:${state.isInternetReachable ?? ''}`

/**
 * Calls `listener` when the phone's network changes to one that is connected: Wi-Fi handing over
 * to mobile data, or coming out of a tunnel. A request made on the network before it is likely
 * stuck, so the viewer asks again instead of waiting for it to time out. Returns how to stop.
 */
export function onNetworkReturn(listener: () => void): () => void {
  // What the network was, once known. The system may report the present state on subscribing,
  // which is not a change.
  let last: string | null = null
  void getNetworkStateAsync().then((state) => { last ??= signature(state) }, () => undefined)
  const subscription = addNetworkStateListener((state) => {
    const next = signature(state)
    const changed = last !== null && next !== last
    last = next
    if (changed && state.isConnected !== false) listener()
  })
  return () => subscription.remove()
}
