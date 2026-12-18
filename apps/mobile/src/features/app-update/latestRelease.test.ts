import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-application', () => ({ nativeApplicationVersion: '0.144.1' }))
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '0.144.1' } } }))
vi.mock('../../../modules/pulpo-device-tools', () => ({ getInstallerPackageName: async () => null }))

import { androidUpdateFromRelease, isNewerVersion } from './latestRelease'

const release = (tag: string, names: string[]) => ({
  tag_name: tag,
  assets: names.map((name) => ({ name, browser_download_url: `https://github.com/IsaacThoman/pulpo/releases/download/${tag}/${name}` })),
})

describe('isNewerVersion', () => {
  it('compares each part as a number', () => {
    expect(isNewerVersion('0.145.0', '0.144.1')).toBe(true)
    expect(isNewerVersion('0.144.10', '0.144.9')).toBe(true)
    expect(isNewerVersion('1.0.0', '0.999.999')).toBe(true)
    expect(isNewerVersion('v0.144.2', '0.144.1')).toBe(true)
  })

  it('is false for the same or an older release', () => {
    expect(isNewerVersion('0.144.1', '0.144.1')).toBe(false)
    expect(isNewerVersion('0.144.0', '0.144.1')).toBe(false)
    expect(isNewerVersion('0.144.1', '1.0.0')).toBe(false)
  })

  it('is false when either version cannot be read', () => {
    expect(isNewerVersion('nightly', '0.144.1')).toBe(false)
    expect(isNewerVersion('0.145.0', '')).toBe(false)
  })
})

describe('androidUpdateFromRelease', () => {
  it('returns the APK of a newer release', () => {
    expect(androidUpdateFromRelease(release('v0.145.0', ['Pulpo-0.145.0-macOS-arm64.dmg', 'Pulpo-0.145.0-Android.apk', 'Pulpo-0.145.0-Android.apk.sha256']), '0.144.1'))
      .toEqual({ version: '0.145.0', url: 'https://github.com/IsaacThoman/pulpo/releases/download/v0.145.0/Pulpo-0.145.0-Android.apk' })
  })

  it('is null when the installed app is current', () => {
    expect(androidUpdateFromRelease(release('v0.144.1', ['Pulpo-0.144.1-Android.apk']), '0.144.1')).toBeNull()
  })

  it('is null while the release has no Android build', () => {
    expect(androidUpdateFromRelease(release('v0.145.0', ['Pulpo-0.145.0-macOS-arm64.dmg']), '0.144.1')).toBeNull()
  })

  it('is null for an answer that is not a release', () => {
    expect(androidUpdateFromRelease(null, '0.144.1')).toBeNull()
    expect(androidUpdateFromRelease({ message: 'API rate limit exceeded' }, '0.144.1')).toBeNull()
    expect(androidUpdateFromRelease({ tag_name: 'v0.145.0', assets: [{ name: 'Pulpo-0.145.0-Android.apk', browser_download_url: 'http://example.com/a.apk' }] }, '0.144.1')).toBeNull()
  })
})
