/** Pulpo's help pages, the same site the web app links to. */
export const HELP_URL = 'https://help.pulpo.baby'

/** The installed app's version as people quote it in bug reports, with the build number when there is one. */
export function appVersionLabel(version: string | null | undefined, build: string | null | undefined): string {
  const name = version?.trim()
  if (!name) return 'Unknown'
  const number = build?.trim()
  return number && number !== name ? `${name} (${number})` : name
}
