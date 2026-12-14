import * as Application from 'expo-application'
import Constants from 'expo-constants'
import { getInstallerPackageName } from '../../../modules/pulpo-device-tools'

// The release the web app's "Get the apps" links resolve to (apps/web/src/lib/downloads.ts).
const LATEST_RELEASE_API = 'https://api.github.com/repos/IsaacThoman/pulpo/releases/latest'
const ANDROID_APK_PATTERN = /-Android\.apk$/
const GOOGLE_PLAY = 'com.android.vending'

export type AppUpdate = { version: string; url: string }

function versionParts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  return match ? match.slice(1).map(Number) : null
}

/** Whether `candidate` is a later release than `installed`. Versions that cannot be read never count. */
export function isNewerVersion(candidate: string, installed: string): boolean {
  const next = versionParts(candidate)
  const current = versionParts(installed)
  if (!next || !current) return false
  for (let index = 0; index < next.length; index += 1) {
    if (next[index] !== current[index]) return next[index]! > current[index]!
  }
  return false
}

/** The Android APK of a GitHub "latest release" answer, when it is newer than the installed app. */
export function androidUpdateFromRelease(release: unknown, installedVersion: string): AppUpdate | null {
  if (!release || typeof release !== 'object') return null
  const { tag_name: tag, assets } = release as { tag_name?: unknown; assets?: unknown }
  if (typeof tag !== 'string' || !Array.isArray(assets)) return null
  const version = tag.replace(/^v/, '')
  if (!isNewerVersion(version, installedVersion)) return null
  for (const asset of assets) {
    const { name, browser_download_url: url } = (asset ?? {}) as { name?: unknown; browser_download_url?: unknown }
    if (typeof name === 'string' && typeof url === 'string' && ANDROID_APK_PATTERN.test(name) && url.startsWith('https://')) return { version, url }
  }
  return null
}

/**
 * A newer sideloadable release, or null. The APK from GitHub never updates itself; a copy installed
 * by Google Play does, and cannot be replaced with the GitHub build.
 */
export async function findAndroidUpdate(): Promise<AppUpdate | null> {
  const installedVersion = Application.nativeApplicationVersion ?? Constants.expoConfig?.version
  if (!installedVersion) return null
  if (await getInstallerPackageName().catch(() => null) === GOOGLE_PLAY) return null
  const response = await fetch(LATEST_RELEASE_API, { headers: { accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`Latest release lookup failed (${response.status})`)
  return androidUpdateFromRelease(await response.json(), installedVersion)
}
