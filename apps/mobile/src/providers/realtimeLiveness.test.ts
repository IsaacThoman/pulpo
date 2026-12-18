import { describe, expect, it } from 'vitest'
import { MAX_SYNC_ACK_TIMEOUT_MS, networkPathChanged, SYNC_ACK_TIMEOUT_MS, syncAckTimeout } from './realtimeLiveness'

describe('syncAckTimeout', () => {
  it('doubles after each unanswered sync up to a cap', () => {
    expect([0, 1, 2, 3, 8].map(syncAckTimeout)).toEqual([SYNC_ACK_TIMEOUT_MS, 16_000, MAX_SYNC_ACK_TIMEOUT_MS, MAX_SYNC_ACK_TIMEOUT_MS, MAX_SYNC_ACK_TIMEOUT_MS])
  })
})

describe('networkPathChanged', () => {
  const wifi = { type: 'WIFI', isConnected: true, isInternetReachable: true } as const
  const cellular = { type: 'CELLULAR', isConnected: true, isInternetReachable: true } as const

  it('flags a switch to another network type', () => {
    expect(networkPathChanged(wifi as never, cellular as never)).toBe(true)
  })

  it('flags internet coming back', () => {
    expect(networkPathChanged({ ...wifi, isInternetReachable: false } as never, wifi as never)).toBe(true)
    expect(networkPathChanged({ ...cellular, isConnected: false } as never, cellular as never)).toBe(true)
  })

  it('ignores the first report, repeats, losing the internet, and unknown types', () => {
    expect(networkPathChanged(undefined, wifi as never)).toBe(false)
    expect(networkPathChanged(wifi as never, wifi as never)).toBe(false)
    expect(networkPathChanged(wifi as never, { ...cellular, isConnected: false } as never)).toBe(false)
    expect(networkPathChanged({ isConnected: true } as never, cellular as never)).toBe(false)
  })
})
