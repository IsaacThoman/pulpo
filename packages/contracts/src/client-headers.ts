/** Header Pulpo clients send so requests can be attributed to an app surface. */
export const CLIENT_PLATFORM_HEADER = 'x-pulpo-client'

export const CLIENT_PLATFORMS = ['web', 'desktop', 'ios', 'android', 'cli', 'api', 'unknown'] as const
export type ClientPlatform = (typeof CLIENT_PLATFORMS)[number]

const HEADER_CLIENT_PLATFORMS: ReadonlySet<string> = new Set<ClientPlatform>([
  'web',
  'desktop',
  'ios',
  'android',
  'cli',
])

const CLIENT_VERSION_RE = /^[0-9a-z.+-]{1,32}$/

/** Parses `platform` or `platform/version`, e.g. `ios/1.4.2`. Unknown values return null. */
export function parseClientPlatformHeader(value: string | null | undefined): { platform: ClientPlatform; version: string | null } | null {
  if (!value) return null
  const trimmed = value.trim().toLowerCase()
  const slashIndex = trimmed.indexOf('/')
  const rawPlatform = slashIndex === -1 ? trimmed : trimmed.slice(0, slashIndex)
  if (!HEADER_CLIENT_PLATFORMS.has(rawPlatform)) return null
  let rawVersion: string | undefined
  if (slashIndex !== -1) {
    const nextSlash = trimmed.indexOf('/', slashIndex + 1)
    rawVersion = nextSlash === -1 ? trimmed.slice(slashIndex + 1) : trimmed.slice(slashIndex + 1, nextSlash)
  }
  const version = rawVersion && CLIENT_VERSION_RE.test(rawVersion) ? rawVersion : null
  return { platform: rawPlatform as ClientPlatform, version }
}

/**
 * Header listing what this client build can do (comma separated), sent with the platform header.
 * The server reads it so a reply never waits on a prompt the app that sent the message cannot show.
 */
export const CLIENT_FEATURES_HEADER = 'x-pulpo-client-features'
/**
 * `files-permission`: shows and answers an Agent reply's request to browse Files.
 * `computer`: a desktop app that can lend the agent the computer it runs on.
 * `phone-tools`: a mobile app that can execute Play Store–safe native phone tools and confirmations.
 */
export const CLIENT_FEATURES = ['files-permission', 'computer', 'phone-tools'] as const
export type ClientFeature = (typeof CLIENT_FEATURES)[number]
/** What every client built from this code can do. A client adds the features only it has. */
const COMMON_CLIENT_FEATURES: readonly ClientFeature[] = ['files-permission']
/** The header value for a client built from this code. */
export const CLIENT_FEATURES_HEADER_VALUE = COMMON_CLIENT_FEATURES.join(',')
/** The header value for a client that also has `extra` features. */
export function clientFeaturesHeaderValue(extra: readonly ClientFeature[] = []): string {
  return [...new Set([...COMMON_CLIENT_FEATURES, ...extra])].join(',')
}

/** The known features a client listed; unknown ones (from a newer client) are dropped. */
export function parseClientFeaturesHeader(value: string | null | undefined): ClientFeature[] {
  if (!value) return []
  const listed = new Set(value.toLowerCase().split(',').map((feature) => feature.trim()))
  return CLIENT_FEATURES.filter((feature) => listed.has(feature))
}
