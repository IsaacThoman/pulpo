import { resultText, resultUrl } from '../../../agent/search-results.js'
import { cached, requestSignal, untilAborted, type AdapterOptions, type EngineKnowledge, type SearchCache } from '../types.js'

interface Summary {
  title?: string; displaytitle?: string; extract?: string; description?: string; type?: string; wikibase_item?: string
  thumbnail?: { source?: string }
  content_urls?: { desktop?: { page?: string } }
}
interface Claim {
  rank?: string
  mainsnak?: { datavalue?: { value: unknown } }
}
interface Entity {
  labels?: { en?: { value?: string } }
  sitelinks?: { enwiki?: { title?: string } }
  claims?: Record<string, Claim[]>
}

const factProperties = {
  P31: 'Instance of', P106: 'Occupation', P27: 'Citizenship', P17: 'Country', P159: 'Headquarters',
  P50: 'Author', P57: 'Director', P569: 'Born', P570: 'Died', P571: 'Founded', P577: 'Published',
}
const entityId = /^Q\d{1,18}$/

function claimValues(claims: Claim[] | undefined): unknown[] {
  return (claims ?? []).filter(claim => claim.rank !== 'deprecated')
    .sort((a, b) => Number(b.rank === 'preferred') - Number(a.rank === 'preferred'))
    .map(claim => claim.mainsnak?.datavalue?.value).slice(0, 3)
}

function linkedId(value: unknown): string | undefined {
  if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && entityId.test(value.id)) return value.id
}

const wikimediaThumbnailHosts = new Set(['upload.wikimedia.org', 'thumb.wikimedia.org'])

/** Resolve an English Wikipedia summary and augment it with Wikidata claims and linked entities. */
export function createWikimediaResolver(options: AdapterOptions & { cache?: SearchCache; userAgent?: string; wikidataTimeoutMs?: number } = {}) {
  const fetcher = options.fetch ?? globalThis.fetch
  const headers = { Accept: 'application/json', 'User-Agent': options.userAgent ?? 'PulpoSearch/1.0 (https://search.pulpo.baby)' }
  const wikidataBudgetMs = options.wikidataTimeoutMs ?? 400
  return async (query: string, signal?: AbortSignal): Promise<EngineKnowledge | undefined> => {
    const title = query.trim().replace(/\s+/g, ' ').normalize('NFC')
    if (!/[\p{L}\p{N}]/u.test(title) || title.length > 180) return
    const key = 'search:wikimedia:v2:' + title
    const deadline = requestSignal(signal, options.timeoutMs ?? 1_200)
    const work = cached<EngineKnowledge | null>(options.cache, key, 86_400, async () => {
      deadline.throwIfAborted()
      const endpoint = 'https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replaceAll(' ', '_').replace(/\p{Cs}/gu, '\ufffd'))
      const response = await untilAborted(fetcher(endpoint, { signal: deadline, headers }), deadline)
      if (response.status === 404) return null
      if (!response.ok) throw new Error('Wikipedia returned HTTP ' + response.status)
      const summary = await untilAborted(response.json() as Promise<Summary>, deadline)
      const name = resultText(summary.title ?? summary.displaytitle, 200)
      const extract = resultText(summary.extract, 1_200)
      const url = resultUrl(summary.content_urls?.desktop?.page) ?? 'https://en.wikipedia.org/wiki/' + encodeURIComponent(name.replaceAll(' ', '_').replace(/\p{Cs}/gu, '\ufffd'))
      if (!name || !extract || ['disambiguation', 'no-extract'].includes(summary.type ?? '')) return null
      const thumbnail = resultUrl(summary.thumbnail?.source, true)
      const description = resultText(summary.description, 250) || undefined
      const result: EngineKnowledge = {
        title: name, url, summary: extract, facts: [], description, subtitle: description,
        thumbnailUrl: thumbnail && wikimediaThumbnailHosts.has(new URL(thumbnail).hostname) ? thumbnail : undefined,
      }
      const id = summary.wikibase_item
      if (!id || !entityId.test(id)) return result

      const wikidataDeadline = AbortSignal.any([deadline, AbortSignal.timeout(wikidataBudgetMs)])
      async function entities(ids: string[], props: string): Promise<Record<string, Entity>> {
        wikidataDeadline.throwIfAborted()
        const url = new URL('https://www.wikidata.org/w/api.php')
        url.search = new URLSearchParams({ action: 'wbgetentities', ids: ids.join('|'), props, languages: 'en', sitefilter: 'enwiki', format: 'json' }).toString()
        const response = await untilAborted(fetcher(url, { signal: wikidataDeadline, headers }), wikidataDeadline)
        if (!response.ok) throw new Error('Wikidata returned HTTP ' + response.status)
        return (await untilAborted(response.json() as Promise<{ entities?: Record<string, Entity> }>, wikidataDeadline)).entities ?? {}
      }
      const source = await entities([id], 'claims').catch((): Record<string, Entity> => ({}))
      const claims = source[id]?.claims ?? {}
      result.officialUrl = claimValues(claims.P856).map(value => resultUrl(value)).find(Boolean)
      const facts = Object.entries(factProperties).flatMap(([property, label]) => {
        const values = claimValues(claims[property])
        return values.length ? [{ label, values }] : []
      })
      const ids = [...new Set(facts.flatMap(fact => fact.values.map(linkedId)).filter((value): value is string => Boolean(value)))].slice(0, 25)
      const linked = ids.length ? await entities(ids, 'labels|sitelinks').catch((): Record<string, Entity> => ({})) : {}
      result.facts = facts.flatMap(({ label, values }) => {
        const clean = values.flatMap(value => {
          const id = linkedId(value)
          if (id) return resultText(linked[id]?.labels?.en?.value, 200) || []
          if (value && typeof value === 'object' && 'time' in value && typeof value.time === 'string') {
            const date = /^([+-])(\d{4,})-(\d{2})-(\d{2})T/.exec(value.time)
            if (date) {
              const year = date[1] === '-' ? date[2] + ' BCE' : date[2]
              if (date[1] === '-' || date[3] === '00' || ('precision' in value && Number(value.precision) < 10)) return year ?? []
              if (date[4] === '00' || ('precision' in value && Number(value.precision) < 11)) return [date[2], date[3]].join('-')
              return date.slice(2, 5).join('-')
            }
          }
          return resultText(value, 200) || []
        })
        return clean.length ? [{ label, value: clean.join(', ') }] : []
      })
      const related = ids.filter(value => value !== id).flatMap(value => {
        const title = resultText(linked[value]?.sitelinks?.enwiki?.title, 200)
        return title ? [{ title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(title.replaceAll(' ', '_').replace(/\p{Cs}/gu, '\ufffd')) }] : []
      }).slice(0, 6)
      if (related.length) result.relatedEntities = related
      return result
    }, { negativeTtl: 21_600 })
    const resolved = await untilAborted(work, deadline)
    return resolved ?? undefined
  }
}
