import { Check, Copy } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import type { QuickAnswerSource } from './api'
import { safeHttpUrl } from './navigation'

function AnswerCode({ children }: { children: ReactNode }) {
  const code = useRef<HTMLPreElement>(null)
  const [status, setStatus] = useState('')
  return <div className="quick-answer-code">
    <pre ref={code}>{children}</pre>
    {typeof navigator.clipboard?.writeText === 'function' && <button type="button" className="icon-button" aria-label="Copy code" title="Copy code"
      onClick={async () => {
        if (!code.current?.textContent) return
        try {
          await navigator.clipboard.writeText(code.current.textContent)
          setStatus('Code copied.')
        } catch {
          setStatus('Couldn’t copy code.')
        }
      }}>
      {status === 'Code copied.' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
    </button>}
    <span className="sr-only" role="status">{status}</span>
  </div>
}

interface CitationNode {
  type: string
  value?: string
  tagName?: string
  properties?: Record<string, string>
  children?: CitationNode[]
}

function markCitations(parent: CitationNode) {
  if (!parent.children || ['a', 'code', 'pre'].includes(parent.tagName ?? '')) return
  parent.children = parent.children.flatMap(child => {
    if (child.type !== 'text' || !child.value) {
      markCitations(child)
      return [child]
    }
    return child.value.split(/(\[[1-9]\d*\])/).filter(Boolean).map(part => {
      const match = /^\[([1-9]\d*)\]$/.exec(part)
      return match
        ? { type: 'element', tagName: 'button', properties: { 'data-citation': match[1] }, children: [{ type: 'text', value: part }] }
        : { type: 'text', value: part }
    })
  })
}

function citationPlugin() {
  return markCitations
}

function Citation({ source, index, onCitation, chip }: {
  source: QuickAnswerSource; index: number; onCitation?: (url: string) => void; chip?: boolean
}) {
  const url = safeHttpUrl(source.url)
  if (!url || !onCitation) return <span>[{index}]</span>
  const description = [source.title, url.hostname, source.snippet].filter(Boolean).join(' · ')
  return <button type="button" className={chip ? 'secondary-button citation-source' : 'citation-pill'}
    title={description} aria-label={`Source ${index} — ${source.title}`} aria-description={description} onClick={() => onCitation(url.href)}>
    {chip ? url.hostname.replace(/^www\./, '') : `[${index}]`}
  </button>
}

export default function AnswerMarkdown({ text, sources, cited, onCitation }: {
  text: string
  sources?: QuickAnswerSource[]
  cited?: number[]
  onCitation?: (url: string) => void
}) {
  const verified = [...new Set(cited)].filter(index => Number.isInteger(index) && sources?.[index - 1])
  return <div className="quick-answer-markdown">
    <Markdown skipHtml disallowedElements={['img', 'video', 'audio', 'iframe']} urlTransform={url => safeHttpUrl(url)?.href ?? ''}
      rehypePlugins={sources ? [citationPlugin] : []}
      components={{
        pre: ({ children }) => <AnswerCode>{children}</AnswerCode>,
        a: ({ href, children }) => !sources && href
          ? <a href={href} target="_blank" rel="noreferrer">{children}</a>
          : <span>{children}</span>,
        button: ({ node, children }) => {
          const index = Number(node?.properties['data-citation'])
          const source = sources?.[index - 1]
          return source && verified.includes(index)
            ? <Citation source={source} index={index} onCitation={onCitation} />
            : <>{children}</>
        },
      }}>{text}</Markdown>
    {sources && verified.length > 0 && <ul className="result-sitelinks quick-answer-citations" aria-label="Cited sources">
      {verified.map(index => <li key={index}><Citation source={sources[index - 1]} index={index} onCitation={onCitation} chip /></li>)}
    </ul>}
  </div>
}
