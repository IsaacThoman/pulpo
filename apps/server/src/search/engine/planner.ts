import { isSearchCalendarDate } from '@pulpo/contracts/search'
import type { DateBounds } from './types.js'

export type QueryField = 'site' | 'filetype' | 'intitle' | 'inurl' | 'before' | 'after'
/** A Boolean expression containing literal terms, phrases, and typed operators. */
export type QueryNode =
  | { kind: 'term'; value: string }
  | { kind: 'phrase'; value: string }
  | { kind: 'filter'; field: QueryField; value: string; quoted: boolean }
  | { kind: 'not'; child: QueryNode }
  | { kind: 'and'; children: QueryNode[] }
  | { kind: 'or'; children: QueryNode[] }

/** A parsed expression retains the exact input for providers with native query syntax. */
export interface ParsedQuery {
  raw: string
  ast?: QueryNode
  verbatim: boolean
}

export type SearchIntent = 'navigational' | 'instant' | 'entity' | 'code' | 'academic' | 'news' | 'local' | 'media' | 'discussions' | 'general'
export type PackageRegistry = 'npm' | 'pypi' | 'crates' | 'github'
export interface PackageTarget { registry: PackageRegistry; name: string }

/** Routing signals and necessary filters derived from the parsed query. */
export interface QueryPlan extends ParsedQuery {
  /** Positive terms for semantic search and vertical adapters. */
  text: string
  intent: SearchIntent
  confidence: 'high' | 'medium' | 'low'
  signals: { package?: PackageTarget; entity?: string; host?: string }
  includeDomains: string[]
  excludeDomains: string[]
  dateRange?: DateBounds
  /** True when required domains or dates have an empty intersection. */
  matchesNothing: boolean
}

type Token = 'AND' | 'OR' | 'NOT' | '(' | ')' | QueryNode
const filters = /^(site|filetype|ext|intitle|inurl|before|after):(.+)$/is
const quote = /^"((?:[^"\\]|\\.)*)"$/

function operand(token: string): QueryNode {
  const match = filters.exec(token)
  const phrase = quote.exec(match?.[2] ?? token)
  const value = (phrase?.[1] ?? match?.[2] ?? token).replace(/\\(["\\])/g, '$1')
  if (match) {
    const key = match[1]!.toLowerCase()
    return { kind: 'filter', field: (key === 'ext' ? 'filetype' : key) as QueryField, value, quoted: Boolean(phrase) }
  }
  return { kind: phrase ? 'phrase' : 'term', value }
}

function tokenize(raw: string): Token[] {
  const tokens: Token[] = []
  for (const [word] of raw.matchAll(/[()]|(?:[^\s()"\\]+|\\.|"(?:[^"\\]|\\.)*(?:"|$))+/g)) {
    if (word === 'AND' || word === 'OR' || word === 'NOT' || word === '(' || word === ')') tokens.push(word)
    else if (word.startsWith('-') && word.length > 1) tokens.push('NOT', operand(word.slice(1)))
    else tokens.push(operand(word))
  }
  return tokens
}

function combine(kind: 'and' | 'or', children: QueryNode[]): QueryNode | undefined {
  return children.length > 1 ? { kind, children } : children[0]
}

/** Parse explicit Boolean operators with NOT > AND (including whitespace) > OR precedence. */
export function parseQuery(raw: string, options: { verbatim?: boolean } = {}): ParsedQuery {
  const tokens = tokenize(raw)
  let offset = 0

  function group(depth: number): QueryNode | undefined {
    const alternatives: QueryNode[] = []
    let terms: QueryNode[] = []
    let negate = false
    while (offset < tokens.length) {
      const token = tokens[offset++]!
      if (token === ')' && depth) break
      if (token === 'OR') {
        const branch = combine('and', terms)
        if (branch) alternatives.push(branch)
        terms = []
        negate = false
      } else if (token === 'NOT') negate = !negate
      else {
        const child = token === '(' && depth < 64 ? group(depth + 1) : typeof token === 'object' ? token : undefined
        if (child) {
          terms.push(negate ? { kind: 'not', child } : child)
          negate = false
        }
      }
    }
    const last = combine('and', terms)
    if (last) alternatives.push(last)
    return combine('or', alternatives)
  }

  return { raw, ast: group(0), verbatim: options.verbatim ?? false }
}

/** Normalize a domain used in a filter or user rule, including internationalized domains. */
export function normalizeDomain(value: string): string | undefined {
  const host = value.trim().replace(/\.$/, '')
  if (!host.includes('.') || !/^(?:[\p{L}\p{N}.-]|\p{M})+$/u.test(host)) return
  const normalized = URL.parse('https://' + host)?.hostname
  if (normalized && normalized.length <= 253 && !/^\d+(?:\.\d+){3}$/.test(normalized)
    && normalized.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return normalized
}

/** Match a DNS label boundary so example.com never matches otherexample.com. */
export function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain)
}

/** Intersect two domain sets that can each contain subdomain scopes. */
export function intersectDomains(left: string[], right: string[]): string[] {
  if (!left.length || !right.length) return [...(left.length ? left : right)]
  return [...new Set(left.flatMap(a => right.flatMap(b => matchesDomain(a, b) ? [a] : matchesDomain(b, a) ? [b] : [])))]
}

interface Constraints {
  includeDomains: string[]
  excludeDomains: string[]
  dateRange?: DateBounds
  impossible?: boolean
}

function constraints(node?: QueryNode, negated = false): Constraints {
  const empty: Constraints = { includeDomains: [], excludeDomains: [] }
  if (!node) return empty
  if (node.kind === 'not') return constraints(node.child, !negated)
  if (node.kind === 'filter') {
    const domain = node.field === 'site' ? normalizeDomain(node.value) : undefined
    if (domain) (negated ? empty.excludeDomains : empty.includeDomains).push(domain)
    if (!negated && isSearchCalendarDate(node.value)) {
      if (node.field === 'before') empty.dateRange = { to: node.value }
      if (node.field === 'after') empty.dateRange = { from: node.value }
    }
  }
  if (node.kind !== 'and' && node.kind !== 'or') return empty
  const and = (node.kind === 'and') !== negated
  const children = node.children.map(child => constraints(child, negated))
  return children.reduce((a, b): Constraints => {
    if (!and && (a.impossible || b.impossible)) return a.impossible && b.impossible ? a : a.impossible ? b : a
    const includeDomains = and ? intersectDomains(a.includeDomains, b.includeDomains)
      : a.includeDomains.length && b.includeDomains.length ? [...new Set([...a.includeDomains, ...b.includeDomains])] : []
    const aDate = a.dateRange ?? {}
    const bDate = b.dateRange ?? {}
    const from = and ? [aDate.from, bDate.from].filter(Boolean).sort().at(-1)
      : aDate.from && bDate.from ? [aDate.from, bDate.from].sort()[0] : undefined
    const to = and ? [aDate.to, bDate.to].filter(Boolean).sort()[0]
      : aDate.to && bDate.to ? [aDate.to, bDate.to].sort().at(-1) : undefined
    return {
      includeDomains,
      excludeDomains: and ? [...new Set([...a.excludeDomains, ...b.excludeDomains])]
        : [...new Set([...a.excludeDomains, ...b.excludeDomains])]
          .filter(d => a.excludeDomains.some(x => matchesDomain(d, x)) && b.excludeDomains.some(x => matchesDomain(d, x))),
      dateRange: from || to ? { from, to } : undefined,
      impossible: and && Boolean(a.impossible || b.impossible
        || (a.includeDomains.length && b.includeDomains.length && !includeDomains.length) || (from && to && from > to)),
    }
  })
}

function positiveTerms(node?: QueryNode, negated = false): string[] {
  if (!node) return []
  if (node.kind === 'and' || node.kind === 'or') return node.children.flatMap(child => positiveTerms(child, negated))
  if (node.kind === 'not') return positiveTerms(node.child, !negated)
  return negated || node.kind === 'filter' ? [] : [node.value]
}

/** Extract package references and enforce registry-specific identifier syntax. */
export function packageTarget(text: string): PackageTarget | undefined {
  const match = /^(npm|pypi|pip|crates|cargo|github)\s+(?:(?:install|add)\s+)?(\S+)$/i.exec(text)
  if (!match) return
  const prefix = match[1]!.toLowerCase()
  const registry = prefix === 'pip' ? 'pypi' : prefix === 'cargo' ? 'crates' : prefix as PackageRegistry
  const name = match[2]!
  const segment = '[a-z0-9_][a-z0-9._-]*'
  const patterns = { npm: `(?:@${segment}/)?${segment}`, pypi: segment, crates: '[a-z0-9_][a-z0-9_-]*', github: `${segment}/${segment}` }
  if (name.length <= 214 && new RegExp(`^${patterns[registry]}$`, 'i').test(name)) return { registry, name }
}

function intentFor(text: string, domains: string[]): Pick<QueryPlan, 'intent' | 'confidence' | 'signals'> {
  const query = text.trim().slice(0, 512)
  const result = (intent: SearchIntent, confidence: QueryPlan['confidence'] = 'high', signals: QueryPlan['signals'] = {}) =>
    ({ intent, confidence, signals })
  const pkg = packageTarget(query)
  if (pkg) return result('code', 'high', { package: pkg })
  if (/^(?:https?:\/\/)?(?:[a-z\d-]+\.)+[a-z]{2,}(?:[/?#]\S*)?$/i.test(query)) {
    const host = URL.parse(/^https?:/i.test(query) ? query : 'https://' + query)?.hostname
    return result('navigational', 'high', { host })
  }
  if (/^(?:[\d.\s()+*/%^-]+|(?:time|weather) in .+|\d+(?:\.\d+)?\s*\w+\s+(?:in|to)\s+\w+)$/i.test(query)
    || /^(?:define |weather$|calculator$|what time is it\b)/i.test(query)) return result('instant')
  if (/\b(?:near me|nearby|directions to|open now|restaurants? in|hotels? in)\b/i.test(query)) return result('local')
  if (/\b(?:arxiv|pubmed|doi|research papers?|systematic review|peer.reviewed|meta.analysis)\b/i.test(query)) return result('academic')
  if (/\b(?:reddit|hacker news|lobsters|stackexchange|forums?|discussions?)\b/i.test(query)
    || domains.some(domain => matchesDomain(domain, 'reddit.com') || domain === 'news.ycombinator.com')) return result('discussions')
  if (/\b(?:latest news|breaking news|news today|headlines|news about)\b|^news\b|\bnews$/i.test(query)) return result('news')
  if (/\b(?:videos?|podcasts?|photos?|images?|youtube|trailers?)\b/i.test(query)) return result('media', 'medium')
  if (/\b(?:api|npm|pypi|cargo|typescript|python|javascript|sql|stack ?overflow|github|regex|compiler)\b|^(?:how to code|docs for)/i.test(query)) return result('code', 'medium')
  if (/^(?:who is|who was|what is|wikipedia|wiki)\s+\S/i.test(query)) {
    return result('entity', 'high', { entity: query.replace(/^(?:who is|who was|what is|wikipedia|wiki)\s+/i, '').replace(/\?$/, '') })
  }
  if (/\b(?:official (?:site|website)|login|sign in)\b/i.test(query)) return result('navigational', 'medium')
  if (/^\p{Lu}[\p{L}\p{M}.'’-]+(?: \p{Lu}[\p{L}\p{M}.'’-]+){1,4}$/u.test(query)) return result('entity', 'medium', { entity: query })
  return result('general', 'low', query && query.split(/\s+/).length <= 5 ? { entity: query } : {})
}

/** Plan an AST and derive only filters safe to push down through its Boolean structure. */
export function planQuery(input: string | ParsedQuery, options?: { verbatim?: boolean }): QueryPlan {
  const parsed = typeof input === 'string' ? parseQuery(input, options) : input
  const { impossible, ...filters } = constraints(parsed.ast)
  const text = positiveTerms(parsed.ast).join(' ')
  return { ...parsed, ...filters, text, ...intentFor(text, filters.includeDomains), matchesNothing: Boolean(impossible) }
}

type Match = boolean | undefined

/** Evaluate search operators on returned metadata. Unknown values leave the provider's match intact. */
export function matchesQueryFilters(node: QueryNode | undefined, result: { url: string; title: string; snippet?: string; publishedAt?: string }): boolean {
  const url = URL.parse(result.url)
  if (!url) return false

  function evaluate(input: QueryNode, negated = false): Match {
    if (input.kind === 'not') {
      const match = evaluate(input.child, !negated)
      return match === undefined ? undefined : !match
    }
    if (input.kind === 'and' || input.kind === 'or') {
      const matches = input.children.map(child => evaluate(child, negated))
      const decisive = input.kind === 'or'
      if (matches.includes(decisive)) return decisive
      return matches.includes(undefined) ? undefined : !decisive
    }
    if (input.kind !== 'filter') {
      if (!negated || !input.value) return
      // An excerpt can prove a term is present, but cannot prove it is absent from the page.
      const escaped = input.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const matcher = new RegExp('(?:^|[^\\p{L}\\p{N}])' + escaped + '(?=$|[^\\p{L}\\p{N}])', 'iu')
      if (matcher.test(result.title) || matcher.test(result.snippet ?? '')) return true
      return
    }
    const value = input.value.toLowerCase()
    switch (input.field) {
      case 'site': {
        const domain = normalizeDomain(value)
        return domain ? matchesDomain(url!.hostname.replace(/\.$/, ''), domain) : undefined
      }
      case 'filetype':
        return /^[a-z0-9]{1,12}$/.test(value) ? url!.pathname.toLowerCase().endsWith('.' + value)
          || (value === 'pdf' && /\/pdf(?:\/|$)/i.test(url!.pathname)) : undefined
      case 'intitle':
        return result.title.toLowerCase().includes(value)
      case 'inurl':
        return url!.href.toLowerCase().includes(value)
      case 'before':
      case 'after': {
        if (!isSearchCalendarDate(value) || !result.publishedAt) return
        const day = result.publishedAt.slice(0, 10)
        if (!isSearchCalendarDate(day)) return
        return input.field === 'before' ? day <= value : day >= value
      }
    }
  }

  return !node || evaluate(node) !== false
}
