import { normalizeSearchDomainRule, type SearchDomainRule } from '@pulpo/contracts/search'
import { canonicalHost, titleTokens } from './canonical.js'
import { domainSignals } from './domain-signals.js'
import type { RankedResult } from './fusion.js'
import { matchesDomain, normalizeDomain, type QueryPlan } from './planner.js'

export type DomainRule = Exclude<SearchDomainRule, 'hide'>
export type DomainRules = Readonly<Record<string, SearchDomainRule>>

const rulePattern = /^(pin|boost|lower|block|hide):\s*(.+)$/i
const blacklistPattern = /^(?:\*|https?):\/\/(?:\*\.)?([^/]+)\/\*$/i

/** Import plain domains, uBlacklist host patterns, and prefixed rules, capped at 1,000 unique domains. */
export function parseDomainRuleList(input: string): Record<string, DomainRule> {
  const rules = new Map<string, DomainRule>()
  for (const line of input.split(/\r?\n/)) {
    const text = line.trim()
    if (!text || /^[#!]/.test(text)) continue
    const prefixed = rulePattern.exec(text)
    const value = prefixed?.[2] ?? text
    const domain = normalizeDomain(blacklistPattern.exec(value)?.[1] ?? value)
    if (!domain || (!rules.has(domain) && rules.size >= 1000)) continue
    const rule = (prefixed?.[1]?.toLowerCase() ?? 'block') as DomainRule | 'hide'
    rules.set(domain, normalizeSearchDomainRule(rule))
  }
  return Object.fromEntries(rules)
}

/** Export all four tiers, or export only block rules for uBlacklist. */
export function exportDomainRuleList(rules: DomainRules, format: 'kagi' | 'ublacklist' = 'kagi'): string {
  return Object.entries(rules).sort(([a], [b]) => a.localeCompare(b)).flatMap(([value, rule]) => {
    const domain = normalizeDomain(value)
    if (!domain) return []
    const tier = normalizeSearchDomainRule(rule)
    if (format === 'ublacklist') return tier === 'block' ? ['*://*.' + domain + '/*'] : []
    return [tier + ':' + domain]
  }).join('\n')
}

export interface RerankOptions {
  plan: QueryPlan
  rules?: DomainRules
  smallWebBoost?: boolean
  boostDomains?: readonly string[]
  domainRule?: ReturnType<typeof createDomainRuleLookup>
}

function quality(result: RankedResult, url: URL, options: RerankOptions): number {
  const { plan, smallWebBoost } = options
  const host = canonicalHost(url.hostname)
  const on = (domains: readonly string[]) => domains.some(domain => matchesDomain(host, domain))
  const requested = plan.includeDomains.some(domain => matchesDomain(host, domain))
    || [...titleTokens(plan.text)].some(term => host.split('.').includes(term))
  const words = result.title.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  let factor = 1
  if (on(domainSignals.scraper)) factor *= 0.45
  if (on(domainSignals.contentMill)) factor *= 0.55
  if (!requested && on(domainSignals.clutter)) factor *= 0.58
  if (plan.intent === 'code' && on(domainSignals.secondaryDocs)) factor *= 0.78
  if (on(domainSignals.officialDocs)) factor *= plan.intent === 'code' ? 1.32 : 1.12
  if (on(domainSignals.primary) || /\.(?:gov|edu)(?:\.[a-z]{2})?$/.test(host)) factor *= 1.16
  if (on(domainSignals.smallWeb)) factor *= smallWebBoost ? 1.36 : 1.06
  if (smallWebBoost && on(domainSignals.largePlatforms)) factor *= 0.7
  if (options.boostDomains && on(options.boostDomains)) factor *= 1.23
  if (words.length >= 10 && new Set(words).size / words.length < 0.6) factor *= 0.7
  if (/\b(?:top|best)\s+\d{2,}\b|\b(?:you won.t believe|you need to see)\b/i.test(result.title)) factor *= 0.76
  const params = [...url.searchParams.keys()]
  if (params.length >= 9 || params.filter(key => /^(?:aff|affiliate|tag|affid|partner|ref|utm_)/i.test(key)).length >= 3) factor *= 0.72
  if (plan.intent !== 'navigational' && result.snippet.length < 35) factor *= 0.84
  return factor
}

/** Match the most specific host rule, giving a block on any parent precedence. */
export function createDomainRuleLookup(rules: DomainRules) {
  const normalized = new Map<string, DomainRule>()
  for (const [value, rule] of Object.entries(rules)) {
    const domain = normalizeDomain(value)
    if (!domain || normalized.get(domain) === 'block') continue
    normalized.set(domain, normalizeSearchDomainRule(rule))
  }
  function matchHost(host: string) {
    let suffix = host
    let match: { rule: DomainRule; specificity: number } | undefined
    while (suffix) {
      const rule = normalized.get(suffix)
      if (rule === 'block') return { rule, specificity: suffix.length }
      if (rule && !match) match = { rule, specificity: suffix.length }
      const dot = suffix.indexOf('.')
      if (dot < 0) break
      suffix = suffix.slice(dot + 1)
    }
    return match
  }
  return (host: string): DomainRule | undefined => {
    const original = host.toLowerCase().replace(/\.$/, '')
    const match = matchHost(original)
    const canonical = canonicalHost(original)
    if (match?.rule === 'block' || original === canonical) return match?.rule
    const alternate = matchHost(canonical)
    return alternate && (alternate.rule === 'block' || alternate.specificity > (match?.specificity ?? 0))
      ? alternate.rule : match?.rule
  }
}

/** Apply quality and user preference scores, removing blocked hosts before slicing the result pool. */
export function rerankSearchResults(results: readonly RankedResult[], options: RerankOptions): RankedResult[] {
  const domainRule = options.domainRule ?? createDomainRuleLookup(options.rules ?? {})
  return results.flatMap(result => {
    const url = URL.parse(result.url)
    if (!url) return []
    const rule = domainRule(url.hostname)
    if (rule === 'block') return []
    const factor = rule === 'boost' ? 1.35 : rule === 'lower' ? 0.45 : 1
    return [{ result: { ...result, score: result.score * quality(result, url, options) * factor }, pinned: rule === 'pin' }]
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.result.score - a.result.score).map(row => row.result)
}
