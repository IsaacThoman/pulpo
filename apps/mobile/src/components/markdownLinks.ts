/**
 * How a link in a reply opens on Android: web pages in a Custom Tab, contact and map links in
 * whichever app handles them. Anything else (`javascript:`, `intent:`, `file:`, app-internal
 * schemes) is not opened from untrusted Markdown.
 */
export type MarkdownLinkTarget =
  | { kind: 'web'; url: string }
  | { kind: 'app'; url: string; scheme: 'mailto' | 'tel' | 'sms' | 'geo' }
  | { kind: 'unsupported' }

const APP_SCHEMES = new Set(['mailto', 'tel', 'sms', 'geo'])

export function markdownLinkTarget(url: string): MarkdownLinkTarget {
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url.trim())?.[1]?.toLowerCase()
  if (scheme === 'http' || scheme === 'https') return { kind: 'web', url: url.trim() }
  if (scheme && APP_SCHEMES.has(scheme)) return { kind: 'app', url: url.trim(), scheme: scheme as 'mailto' | 'tel' | 'sms' | 'geo' }
  return { kind: 'unsupported' }
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const MAX_TITLE_LENGTH = 80

/** The link as its menu names it: the address without its scheme, shortened in the middle when long. */
export function linkMenuTitle(target: Exclude<MarkdownLinkTarget, { kind: 'unsupported' }>): string {
  const address = target.kind === 'web'
    ? target.url.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '')
    : decoded(target.url.slice(target.scheme.length + 1).replace(/^\/\//, '').split('?')[0]!)
  if (address.length <= MAX_TITLE_LENGTH) return address
  const half = Math.floor((MAX_TITLE_LENGTH - 1) / 2)
  return `${address.slice(0, half)}…${address.slice(-half)}`
}

/** What Copy puts on the clipboard, and what the action is called. */
export function linkCopyAction(target: Exclude<MarkdownLinkTarget, { kind: 'unsupported' }>): { label: string; text: string; confirmation: string } {
  if (target.kind === 'app' && (target.scheme === 'mailto' || target.scheme === 'tel' || target.scheme === 'sms')) {
    const text = decoded(target.url.slice(target.scheme.length + 1).replace(/^\/\//, '').split('?')[0]!)
    return target.scheme === 'mailto'
      ? { label: 'Copy email address', text, confirmation: 'Email address copied' }
      : { label: 'Copy phone number', text, confirmation: 'Phone number copied' }
  }
  return { label: 'Copy link', text: target.url, confirmation: 'Link copied' }
}

const OPEN_ACTIONS = {
  mailto: { label: 'Send email', icon: 'envelope' },
  tel: { label: 'Call', icon: 'phone' },
  sms: { label: 'Send message', icon: 'bubble.left' },
  geo: { label: 'Open in maps', icon: 'arrow.up.right.square' },
} as const

/** What opening the link does, as its menu offers it. */
export function linkOpenAction(target: Exclude<MarkdownLinkTarget, { kind: 'unsupported' }>): { label: string; icon: string } {
  return target.kind === 'web' ? { label: 'Open link', icon: 'arrow.up.right.square' } : OPEN_ACTIONS[target.scheme]
}
