import type { EngineResult } from './types.js'

const tracking = /^(?:utm_.*|fbclid|gclid|msclkid|mc_cid|mc_eid|ref|ref_src|si|feature|yclid|_hsenc|_hsmi|igshid|spm)$/i

/** Remove common presentation subdomains while preserving the publisher's DNS hierarchy. */
export function canonicalHost(host: string): string {
  return host.toLowerCase().replace(/\.$/, '').replace(/^(?:(?:www|m|mobile|amp)\.)+/, '').replace(/^en\.m\./, 'en.')
}

/** Return a stable HTTP(S) URL key, keeping meaningful hash routes and query values. */
export function canonicalUrl(value: string): string | undefined {
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  url.hostname = canonicalHost(url.hostname)
  url.pathname = url.pathname.replace(/\/+$/, '') || '/'
  if (!url.hash.startsWith('#/')) url.hash = ''
  const kept = [...url.searchParams].filter(([key]) => !tracking.test(key))
  const compare = (a: string, b: string) => a === b ? 0 : a < b ? -1 : 1
  kept.sort(([a, av], [b, bv]) => compare(a, b) || compare(av, bv))
  url.search = new URLSearchParams(kept).toString()
  return url.href
}

/** Normalize a title for comparison across publishers and providers. */
export function titleTokens(title: string): Set<string> {
  return new Set(title.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu))
}

/** Jaccard similarity of two token sets. */
export function tokenSimilarity(a: Set<string>, b: Set<string>): number {
  let common = 0
  for (const token of a) if (b.has(token)) common++
  return common / (a.size + b.size - common || 1)
}

export interface DedupGroup<T> { entries: T[]; canonical: string }

/** Group exact URLs before matching titles within a host, tracking every URL alias. */
export function groupDuplicateResults<T extends { result: EngineResult }>(entries: T[], images = false): DedupGroup<T>[] {
  const byUrl = new Map<string, DedupGroup<T>>()
  const byHost = new Map<string, Array<{ group: DedupGroup<T>; tokens: Set<string> }>>()
  const exact: DedupGroup<T>[] = []
  for (const entry of entries) {
    const url = canonicalUrl(images ? entry.result.imageUrl ?? entry.result.url : entry.result.url)
    if (!url) continue
    let group = byUrl.get(url)
    if (!group) {
      group = { entries: [], canonical: url }
      byUrl.set(url, group)
      exact.push(group)
    }
    group.entries.push(entry)
  }
  if (images) return exact

  const groups: DedupGroup<T>[] = []
  for (const group of exact) {
    const host = new URL(group.canonical).hostname
    const tokens = titleTokens(group.entries[0]!.result.title)
    const candidates = byHost.get(host) ?? []
    const duplicate = candidates.find(candidate => tokenSimilarity(candidate.tokens, tokens) > 0.85)
    if (duplicate) duplicate.group.entries.push(...group.entries)
    else {
      candidates.push({ group, tokens })
      byHost.set(host, candidates)
      groups.push(group)
    }
  }
  return groups
}
