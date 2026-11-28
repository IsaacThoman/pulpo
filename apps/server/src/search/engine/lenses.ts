import { isSearchCalendarDate } from '@pulpo/contracts/search'
import { z } from 'zod'
import { domainSignals } from './domain-signals.js'
import { intersectDomains, matchesDomain, normalizeDomain, type QueryPlan } from './planner.js'
import type { DateBounds, SearchFreshness } from './types.js'

/** A shareable, user-specified set of search constraints and ranking preferences. */
export interface CustomLens {
  id: string
  name: string
  description?: string
  includeDomains: string[]
  excludeDomains: string[]
  keywords: string[]
  date?: SearchFreshness
  region?: string
  smallWebBoost?: boolean
}

const lens = (id: string, name: string, includeDomains: string[] = []): CustomLens =>
  ({ id, name, includeDomains, excludeDomains: [], keywords: [] })

/** Curated lenses can constrain the search pool or favor selected publishers. */
export const builtInLenses = {
  all: lens('all', 'All Web'),
  developer: lens('developer', 'Developer & Docs', [...domainSignals.officialDocs, 'github.com', 'stackoverflow.com', 'devdocs.io']),
  discussions: lens('discussions', 'Discussions & Forums', [
    'reddit.com', 'news.ycombinator.com', 'lobste.rs', 'stackexchange.com', 'stackoverflow.com', 'lemmy.world', 'lemmy.ml',
    'discourse.org', 'discuss.python.org', 'community.openai.com', 'forums.macrumors.com',
  ]),
  academic: lens('academic', 'Academic & Papers', [
    'arxiv.org', 'openalex.org', 'pubmed.ncbi.nlm.nih.gov', 'doi.org', 'nature.com', 'science.org', 'acm.org',
    'ieee.org', 'jstor.org', 'openreview.net', 'biorxiv.org', 'aclanthology.org', 'journals.plos.org',
  ]),
  smallweb: { ...lens('smallweb', 'Small Web'), smallWebBoost: true },
  reviews: {
    ...lens('reviews', 'Human Reviews', ['reddit.com', 'nytimes.com', 'rtings.com', 'notebookcheck.net', 'dpreview.com', 'ifixit.com', 'head-fi.org']),
    excludeDomains: [...domainSignals.contentMill],
  },
  news: lens('news', 'Quality News & Journalism', [
    'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'npr.org', 'ft.com', 'bloomberg.com', 'theguardian.com',
    'arstechnica.com', 'theverge.com', 'propublica.org', 'aljazeera.com', 'pbs.org',
  ]),
  pdfs: lens('pdfs', 'PDFs & Books'),
} satisfies Record<string, CustomLens>

export type BuiltInLensId = keyof typeof builtInLenses
export type LensSelection = BuiltInLensId | CustomLens

const domains = z.array(z.string().max(253).transform(value => normalizeDomain(value) ?? '')
  .refine(Boolean, 'Enter a valid domain')).max(100).transform(values => [...new Set(values)])
const day = z.string().refine(isSearchCalendarDate, 'Enter a valid calendar date')
const freshness = z.union([
  z.enum(['day', 'week', 'month', 'year']),
  z.object({ from: day.optional(), to: day.optional() }).refine(date => Boolean((date.from || date.to) && (!date.from || !date.to || date.from <= date.to))),
])
export const customLensSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).refine(id => !Object.hasOwn(builtInLenses, id), 'Choose an unused lens ID'),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  includeDomains: domains,
  excludeDomains: domains,
  keywords: z.array(z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u)).max(20),
  date: freshness.optional(),
  region: z.string().trim().toLowerCase().regex(/^[a-z]{2}$/).optional(),
  smallWebBoost: z.boolean().optional(),
})

/** Validate and normalize custom lenses received from storage or an untrusted share link. */
export function validateCustomLens(input: unknown) {
  return customLensSchema.safeParse(input)
}

/** Encode a validated custom lens as JSON or a URL query parameter value. */
export function serializeCustomLens(lens: CustomLens, format: 'url' | 'json' = 'url'): string {
  const json = JSON.stringify(customLensSchema.parse(lens))
  return format === 'json' ? json : Buffer.from(json).toString('base64url')
}

/** Accept both share formats and reject malformed or oversized input. */
export function deserializeCustomLens(value: string): CustomLens | undefined {
  if (value.length > 128_000) return
  try {
    const json = value.trimStart().startsWith('{') ? value : Buffer.from(value, 'base64url').toString('utf8')
    const result = validateCustomLens(JSON.parse(json))
    if (result.success) return result.data
  } catch {
    return
  }
}

/** Provider query and server-side constraints produced by a selected lens. */
export interface CompiledLens {
  query: string
  text: string
  includeDomains: string[]
  excludeDomains: string[]
  boostDomains: string[]
  freshness?: SearchFreshness
  region?: string
  smallWebBoost: boolean
  filetype?: 'pdf'
  matchesNothing: boolean
}

function dateIntersection(a: DateBounds, b: DateBounds): DateBounds {
  return {
    from: [a.from, b.from].filter(Boolean).sort().at(-1),
    to: [a.to, b.to].filter(Boolean).sort()[0],
  }
}

const relativeDays = { day: 1, week: 7, month: 31, year: 365 }
/** Convert relative filters to deterministic UTC bounds for providers that require dates. */
export function freshnessBounds(value: SearchFreshness, now = Date.now()): DateBounds {
  if (typeof value !== 'string') return value
  return { from: new Date(now - relativeDays[value] * 86_400_000).toISOString().slice(0, 10), to: new Date(now).toISOString().slice(0, 10) }
}

/** Combine lens constraints with typed query filters without widening either scope. */
export function compileLens(plan: QueryPlan, selection: LensSelection = 'all', now = Date.now(), requestedDate?: SearchFreshness): CompiledLens {
  const selected = typeof selection === 'string' ? builtInLenses[selection] : customLensSchema.parse(selection)
  const excluded = [...new Set([...plan.excludeDomains, ...selected.excludeDomains])]
  const included = intersectDomains(plan.includeDomains, selected.includeDomains)
    .filter(domain => !excluded.some(block => matchesDomain(domain, block)))
  const date = selected.date
  const freshness = [plan.dateRange, date, requestedDate].reduce<SearchFreshness | undefined>((current, next) =>
    current && next ? dateIntersection(freshnessBounds(current, now), freshnessBounds(next, now)) : current ?? next, undefined)
  const filetype = selection === 'pdfs' ? 'pdf' : undefined
  const suffix = [...selected.keywords.map(value => JSON.stringify(value)), ...(filetype ? ['filetype:pdf'] : [])]
  return {
    query: suffix.length && plan.raw.trim() ? ['(' + plan.raw + ')', ...suffix].join(' ') : [plan.raw, ...suffix].filter(Boolean).join(' '),
    text: [plan.text, ...selected.keywords].filter(Boolean).join(' '),
    includeDomains: included, excludeDomains: excluded, freshness, region: selected.region,
    boostDomains: filetype ? ['archive.org', 'gutenberg.org', 'openlibrary.org', 'arxiv.org'] : [],
    filetype, smallWebBoost: selected.smallWebBoost ?? false,
    matchesNothing: Boolean(plan.matchesNothing || ((plan.includeDomains.length || selected.includeDomains.length) && !included.length)
      || (typeof freshness === 'object' && freshness.from && freshness.to && freshness.from > freshness.to)),
  }
}
