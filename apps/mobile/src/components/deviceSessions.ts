import type { DeviceSession } from '@pulpo/contracts'
import { spokenTimeAgo } from '../features/chat/format'

export const sessionPlatforms: Record<DeviceSession['platform'], string> = { ios: 'iOS', android: 'Android', windows: 'Windows', macos: 'macOS', linux: 'Linux', unknown: 'Unknown platform' }
export const sessionApps: Record<DeviceSession['appType'], string> = { web: 'Web', mobile: 'Mobile app', desktop: 'Desktop app', cli: 'CLI', search: 'Search', unknown: 'Unknown app' }

/** The symbol for a session's row: the kind of app, or a phone for anything on a mobile platform. */
export function sessionIcon(session: Pick<DeviceSession, 'appType' | 'platform'>): string {
  if (session.appType === 'desktop') return 'desktopcomputer'
  if (session.appType === 'cli') return 'terminal'
  if (session.appType === 'mobile' || session.platform === 'ios' || session.platform === 'android') return 'iphone'
  return 'globe'
}

/** "Mobile app · Android · Active 5 minutes ago"; the current session leads with "This device". */
export function sessionSummary(session: DeviceSession, now = Date.now()): string {
  return [
    session.isCurrent ? 'This device' : null,
    sessionApps[session.appType],
    sessionPlatforms[session.platform],
    session.browser,
    session.isCurrent ? null : `Active ${spokenTimeAgo(Date.parse(session.lastSeenAt), now)}`,
  ].filter(Boolean).join(' · ')
}

/** Everything else known about a session, one fact per line. */
export function sessionDetails(session: DeviceSession, locale?: string): string {
  const date = (iso: string) => new Date(iso).toLocaleString(locale)
  return [
    `Latest IP: ${session.latestIp ?? 'Not yet observed'}`,
    `Sign-in IP: ${session.signInIp ?? 'Unknown'}`,
    `Signed in: ${date(session.createdAt)}`,
    `Last active: ${date(session.lastSeenAt)}`,
  ].join('\n')
}
