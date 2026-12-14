import { useContext, type ReactNode } from 'react'
import { citationKey } from '@pulpo/contracts'
import { ExternalLink, BookOpen } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { activeLocale, ui } from '@/i18n/ui'
import { WebSources } from './web-sources'

/** Only a URL actually returned by a successful web tool gets an evidence control. */
export function WebCitation({ href, children }: { href?: string; children: ReactNode }) {
  const sources = useContext(WebSources)
  const source = href && sources.size ? sources.get(citationKey(href)) : undefined
  const link = <a href={href} target="_blank" rel="noreferrer"
    className="font-medium [overflow-wrap:anywhere] underline underline-offset-2 hover:text-muted-foreground">{children}</a>
  if (!source) return link

  const host = new URL(source.url).hostname
  return <>{link}<Popover>
    <PopoverTrigger asChild>
      <button type="button" aria-label={`${ui('View source')} · ${host}`}
        className="ml-1 inline-flex size-5 items-center justify-center rounded-md bg-muted align-text-bottom text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <BookOpen className="size-3" />
      </button>
    </PopoverTrigger>
    <PopoverContent className="w-80 space-y-2 text-sm [overflow-wrap:anywhere]" collisionPadding={10}>
      <div className="text-xs text-muted-foreground">{host} · {source.kind === 'page' ? ui('Fetched page') : ui('Search snippet')}</div>
      <a href={href} target="_blank" rel="noreferrer" className="block font-medium hover:underline">
        {source.title} <ExternalLink className="inline size-3" />
      </a>
      {source.excerpt && <p className="max-h-44 overflow-y-auto leading-relaxed">{source.excerpt}</p>}
      <div className="text-xs text-muted-foreground">
        {source.date && <span>{source.date} · </span>}
        {ui('Retrieved')} {new Date(source.retrievedAt).toLocaleDateString(activeLocale())}
      </div>
    </PopoverContent>
  </Popover></>
}
