import { ArrowUpRight } from 'lucide-react'
import { useState } from 'react'
import { homeLocation, safeHttpUrl, searchPath } from './navigation'
import { ResultImage } from './ResultImage'

interface KnowledgeSource {
  name: string
  url?: string
}

export interface KnowledgeCardData {
  title: string
  summary?: string
  description?: string
  subtitle?: string
  url?: string
  facts?: Array<{ label: string; value: string }>
  thumbnailUrl?: string
  officialUrl?: string
  relatedEntities?: Array<{ title: string; query?: string }>
  sources?: KnowledgeSource[]
}

const thumbnailOrigins = new Set(['https://p.kagi.com', 'https://upload.wikimedia.org', 'https://thumb.wikimedia.org'])

function allowedThumbnail(value: string | undefined) {
  const url = safeHttpUrl(value)
  return url && thumbnailOrigins.has(url.origin) ? url.href : undefined
}

export function KnowledgeCard({ knowledge, url, newTab, thumbnail, onQuery }: {
  knowledge: KnowledgeCardData
  url?: URL
  newTab: boolean
  thumbnail?: string
  onQuery?: (query: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const article = safeHttpUrl(url?.href ?? knowledge.url)
  const official = safeHttpUrl(knowledge.officialUrl)
  const summary = knowledge.summary || (knowledge.description && knowledge.description !== knowledge.subtitle ? knowledge.description : undefined)
  const allFacts = knowledge.facts ?? []
  const hasMoreOnDesktop = (summary?.length ?? 0) > 140 || allFacts.length > 3
  const canExpand = hasMoreOnDesktop || allFacts.length > 0
  const facts = expanded ? allFacts : allFacts.slice(0, 3)
  const target = newTab ? '_blank' : undefined
  const wikipedia = article && /(?:^|\.)wikipedia\.org$/i.test(article.hostname)
  const sources = knowledge.sources ?? (wikipedia ? [
    { name: 'Wikipedia', url: article.href },
    { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
  ] : [])
  return (
    <aside className="answer knowledge-card" aria-label={'About ' + knowledge.title} data-collapsed={!expanded}>
      <div className="knowledge-overview">
        <ResultImage sources={[allowedThumbnail(knowledge.thumbnailUrl), allowedThumbnail(thumbnail)]} alt="" fallback={null} />
        <div>
          <h2>{article ? <a href={article.href} rel="noreferrer" target={target}>{knowledge.title}<ArrowUpRight size={15} aria-hidden="true" /></a>
            : knowledge.title}</h2>
          {knowledge.subtitle && <p className="result-date">{knowledge.subtitle}</p>}
          {summary && <p className={canExpand && !expanded ? 'knowledge-summary-brief' : undefined}>{summary}</p>}
        </div>
      </div>
      {facts.length > 0 && (
        <dl>
          {facts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
      )}
      {canExpand && <button className={hasMoreOnDesktop ? 'text-button' : 'text-button knowledge-mobile-expand'}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show less' : 'Read more'}
      </button>}
      {official && <p><a href={official.href} rel="noreferrer" target={target}>Official website</a></p>}
      {!!knowledge.relatedEntities?.length && <ul className="result-sitelinks" aria-label="Related entities">
        {knowledge.relatedEntities.map(({ title, query = title }) => <li key={query + '\n' + title}>
          {onQuery ? <button className="secondary-button" type="button" onClick={() => onQuery(query)}>{title}</button>
            : <a className="secondary-button" href={searchPath({ ...homeLocation, query })}>{title}</a>}
        </li>)}
      </ul>}
      {sources.length > 0 && <footer className="knowledge-source" aria-label="Sources"
        style={{ width: 'fit-content', padding: '.2rem .5rem', borderRadius: '.5rem', background: 'var(--subtle)' }}>
        {sources.map(({ name, url }, index) => {
          const link = safeHttpUrl(url)
          return <span key={name}>{index > 0 && ' · '}{link ? <a href={link.href} rel="noreferrer" target={target}>{name}</a> : name}</span>
        })}
      </footer>}
    </aside>
  )
}
