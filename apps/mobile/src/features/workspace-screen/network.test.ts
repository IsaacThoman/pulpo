import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NetworkState } from 'expo-network'

const network = vi.hoisted(() => ({
  listener: null as ((state: NetworkState) => void) | null,
  state: {} as NetworkState,
  removed: 0,
}))

vi.mock('expo-network', () => ({
  getNetworkStateAsync: async () => network.state,
  addNetworkStateListener: (listener: (state: NetworkState) => void) => {
    network.listener = listener
    return { remove: () => { network.removed += 1 } }
  },
}))

import { onNetworkReturn } from './network'

const wifi = { type: 'WIFI', isConnected: true, isInternetReachable: true } as NetworkState
const cellular = { type: 'CELLULAR', isConnected: true, isInternetReachable: true } as NetworkState
const none = { type: 'NONE', isConnected: false, isInternetReachable: false } as NetworkState

async function listening() {
  const calls = { count: 0 }
  const stop = onNetworkReturn(() => { calls.count += 1 })
  await Promise.resolve()
  await Promise.resolve()
  return { calls, stop, emit: (state: NetworkState) => network.listener?.(state) }
}

beforeEach(() => {
  network.listener = null
  network.state = wifi
  network.removed = 0
})

describe('onNetworkReturn', () => {
  it('tells when the phone moves to another connected network', async () => {
    const { calls, emit } = await listening()
    emit(cellular)
    expect(calls.count).toBe(1)
  })

  it('does not take the present state for a change', async () => {
    const { calls, emit } = await listening()
    emit(wifi)
    expect(calls.count).toBe(0)
  })

  it('waits for a connection after the network drops', async () => {
    const { calls, emit } = await listening()
    emit(none)
    expect(calls.count).toBe(0)
    emit(wifi)
    expect(calls.count).toBe(1)
  })

  it('tells when the internet is reachable again on the same network', async () => {
    const { calls, emit } = await listening()
    emit({ ...wifi, isInternetReachable: false })
    emit(wifi)
    expect(calls.count).toBe(2)
  })

  it('stops listening', async () => {
    const { stop } = await listening()
    stop()
    expect(network.removed).toBe(1)
  })
})
