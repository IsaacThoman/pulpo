import { describe, expect, it } from 'vitest'
import { connectionNotice, isOneOffSyncFailure, phaseAfterDisconnect, REALTIME_UNAVAILABLE_MESSAGE, shouldShowConnectionBanner, visibleSyncError } from './realtimeConnection'

describe('mobile realtime connection presentation', () => {
  it('keeps initial and resume connections silent', () => {
    expect(phaseAfterDisconnect(false, true)).toBe('connecting')
    expect(phaseAfterDisconnect(true, false)).toBe('idle')
    expect(shouldShowConnectionBanner({ phase: 'connecting', offline: false, syncError: null })).toBe(false)
    expect(shouldShowConnectionBanner({ phase: 'idle', offline: false, syncError: null })).toBe(false)
  })

  it('shows a reconnect only after an active connection has synchronized', () => {
    expect(phaseAfterDisconnect(false, true)).toBe('connecting')
    expect(phaseAfterDisconnect(true, true, false)).toBe('connecting')
    expect(phaseAfterDisconnect(true, true)).toBe('reconnecting')
    expect(shouldShowConnectionBanner({ phase: 'reconnecting', offline: false, syncError: null })).toBe(true)
  })

  it('always surfaces confirmed offline state and actionable sync errors', () => {
    expect(shouldShowConnectionBanner({ phase: 'connecting', offline: true, syncError: null })).toBe(true)
    expect(shouldShowConnectionBanner({ phase: 'connecting', offline: false, syncError: 'Sync failed' })).toBe(true)
  })

  it('prefers the offline notice to an unavailable socket while the device is offline', () => {
    expect(visibleSyncError(REALTIME_UNAVAILABLE_MESSAGE, true)).toBeNull()
    expect(visibleSyncError(REALTIME_UNAVAILABLE_MESSAGE, false)).toBe(REALTIME_UNAVAILABLE_MESSAGE)
    expect(visibleSyncError('1 offline change could not be synced.', true)).toBe('1 offline change could not be synced.')
  })

  it('keeps the Android banner for the connection and leaves other failures to a snackbar', () => {
    expect(connectionNotice({ phase: 'connecting', offline: true, syncError: REALTIME_UNAVAILABLE_MESSAGE })).toMatchObject({ kind: 'offline' })
    expect(connectionNotice({ phase: 'connecting', offline: false, syncError: REALTIME_UNAVAILABLE_MESSAGE })).toEqual({ kind: 'unreachable', message: 'Can’t reach Pulpo. Retrying…' })
    expect(connectionNotice({ phase: 'reconnecting', offline: false, syncError: null })).toMatchObject({ kind: 'reconnecting' })
    expect(connectionNotice({ phase: 'connected', offline: false, syncError: 'Sync failed' })).toBeNull()
    expect(isOneOffSyncFailure('Sync failed')).toBe(true)
    expect(isOneOffSyncFailure(REALTIME_UNAVAILABLE_MESSAGE)).toBe(false)
    expect(isOneOffSyncFailure(null)).toBe(false)
  })
})
