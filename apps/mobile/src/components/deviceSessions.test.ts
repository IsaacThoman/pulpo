import { describe, expect, it } from 'vitest'
import type { DeviceSession } from '@pulpo/contracts'
import { sessionDetails, sessionIcon, sessionSummary } from './deviceSessions'

const now = Date.parse('2026-12-14T12:00:00.000Z')
const session: DeviceSession = {
  id: 'other', deviceLabel: 'My computer', appType: 'web', platform: 'windows', browser: 'Firefox',
  latestIp: '198.51.100.1', signInIp: '192.0.2.1', createdAt: '2026-12-01T09:00:00.000Z', lastSeenAt: '2026-12-14T11:55:00.000Z', expiresAt: '2027-01-14T11:55:00.000Z', isCurrent: false,
}

describe('device sessions', () => {
  it('picks an icon for the kind of app, with a phone for anything on a mobile platform', () => {
    expect(sessionIcon({ appType: 'desktop', platform: 'macos' })).toBe('desktopcomputer')
    expect(sessionIcon({ appType: 'cli', platform: 'linux' })).toBe('terminal')
    expect(sessionIcon({ appType: 'mobile', platform: 'unknown' })).toBe('iphone')
    expect(sessionIcon({ appType: 'web', platform: 'android' })).toBe('iphone')
    expect(sessionIcon({ appType: 'web', platform: 'windows' })).toBe('globe')
  })

  it('summarizes a session on one line, saying when another device was last active', () => {
    expect(sessionSummary(session, now)).toBe('Web · Windows · Firefox · Active 5 minutes ago')
    expect(sessionSummary({ ...session, appType: 'mobile', platform: 'android', browser: null, isCurrent: true }, now)).toBe('This device · Mobile app · Android')
  })

  it('lists the IP addresses and dates one per line, with fallbacks for missing addresses', () => {
    const lines = sessionDetails({ ...session, latestIp: null, signInIp: null }, 'en-US').split('\n')
    expect(lines.slice(0, 2)).toEqual(['Latest IP: Not yet observed', 'Sign-in IP: Unknown'])
    expect(lines[2]).toMatch(/^Signed in: 12\/1\/2026/)
    expect(lines[3]).toMatch(/^Last active: 12\/14\/2026/)
    expect(sessionDetails(session).split('\n').slice(0, 2)).toEqual(['Latest IP: 198.51.100.1', 'Sign-in IP: 192.0.2.1'])
  })
})
