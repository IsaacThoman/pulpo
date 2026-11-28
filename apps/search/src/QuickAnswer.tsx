import { normalizeSearchHandoff, searchHandoffPath, type SearchAccountSummary } from '@pulpo/contracts/search'
import { ChevronDown } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { LimitAction } from './AccountParts'
import {
  api, SearchApiError, type QuickAnswerHistory, type QuickAnswerMode, type QuickAnswerSession, type QuickAnswerSource, type SearchConfig,
} from './api'
import { MAX_QUERY_LENGTH, safeHttpUrl } from './navigation'

const loadAnswerMarkdown = () => import('./QuickAnswerMarkdown')
const AnswerMarkdown = lazy(loadAnswerMarkdown)

type AnswerStatus = 'idle' | 'running' | 'stopping' | 'complete' | 'stopped' | 'error'

interface ActiveAnswer {
  controller: AbortController
  started: Promise<QuickAnswerSession>
}

interface QuickAnswerProps {
  query: string
  automatic: boolean
  onAutomaticStart: () => void
  pulpoOrigin: string
  account?: SearchAccountSummary
  sources?: QuickAnswerSource[]
  grounded?: boolean
  fastModelName?: string
  modelName?: string
  onHighlightSource?: (url: string) => void
  config?: Pick<SearchConfig, 'quickAnswer'>
}

export function QuickAnswer(props: QuickAnswerProps) {
  const grounded = props.grounded ?? (Boolean(props.sources?.length) && props.config?.quickAnswer?.mode === 'grounded')
  return grounded ? <GroundedQuickAnswer key={props.query} {...props} /> : <LegacyQuickAnswer key={props.query} {...props} />
}

function LegacyQuickAnswer({ query, automatic, onAutomaticStart, pulpoOrigin, account }: QuickAnswerProps) {
  const [status, setStatus] = useState<AnswerStatus>('idle')
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState<SearchApiError>()
  const [expanded, setExpanded] = useState(false)
  const [chatId, setChatId] = useState<string>()
  const [showFull, setShowFull] = useState(false)
  const [overflows, setOverflows] = useState(false)
  const active = useRef<ActiveAnswer | null>(null)
  const stopping = useRef(false)
  const requestId = useRef<string | undefined>(undefined)
  const session = useRef<QuickAnswerSession | undefined>(undefined)
  const handedOff = useRef<string | undefined>(undefined)
  const unconfirmed = useRef(false)
  const toggleButton = useRef<HTMLButtonElement>(null)
  const stopButton = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const previewBody = useRef<HTMLDivElement>(null)
  const id = useId()
  const headingId = id + '-title'
  const previewId = id + '-preview'
  const clipped = overflows && !showFull

  const run = useCallback(async () => {
    if (active.current || stopping.current) return
    void loadAnswerMarkdown().catch(() => {})
    requestId.current ??= crypto.randomUUID()
    const attempt: ActiveAnswer = {
      controller: new AbortController(),
      started: session.current ? Promise.resolve(session.current) : api.quickAnswer(query, requestId.current),
    }
    active.current = attempt
    const signal = attempt.controller.signal
    unconfirmed.current = true
    setStatus('running')
    setAnswer('')
    setError(undefined)
    setChatId(session.current?.chatId)
    setShowFull(false)
    try {
      const started = await attempt.started
      session.current = started
      if (signal.aborted) return
      setChatId(started.chatId)
      await api.streamQuickAnswer(started.responseId, delta => {
        if (!signal.aborted) setAnswer(previous => (previous + delta).slice(0, 24_000))
      }, signal)
      if (!signal.aborted) {
        unconfirmed.current = false
        setStatus('complete')
      }
    } catch (caught) {
      if (signal.aborted) return
      if (caught instanceof SearchApiError && (caught.code === 'quick_answer_terminal' || caught.status === 402)) {
        unconfirmed.current = false
        session.current = undefined
        requestId.current = undefined
      }
      setStatus('error')
      setError(caught instanceof SearchApiError ? caught : new SearchApiError('Pulpo couldn’t complete the answer.', 0))
    } finally {
      if (active.current === attempt) active.current = null
      if (!signal.aborted && document.activeElement === stopButton.current) toggleButton.current?.focus()
    }
  }, [query])

  useEffect(() => {
    if (!automatic) return
    const start = window.setTimeout(() => {
      setExpanded(true)
      onAutomaticStart()
      void run()
    }, 0)
    return () => window.clearTimeout(start)
  }, [automatic, onAutomaticStart, run])

  useEffect(() => () => {
    const pending = active.current
    if (pending) {
      pending.controller.abort()
      void pending.started.then(({ responseId }) => {
        if (handedOff.current !== responseId) return api.cancelQuickAnswer(responseId)
      }).catch(() => {})
    } else if (unconfirmed.current && session.current && handedOff.current !== session.current.responseId) {
      void api.cancelQuickAnswer(session.current.responseId).catch(() => {})
    }
  }, [])

  useEffect(() => {
    const body = previewBody.current
    if (!expanded || !body || typeof ResizeObserver === 'undefined') return
    const update = () => {
      const lineHeight = Number.parseFloat(window.getComputedStyle(body).lineHeight)
      setOverflows(body.offsetHeight > 5 * lineHeight + 1)
    }
    const observer = new ResizeObserver(update)
    observer.observe(body)
    update()
    return () => observer.disconnect()
  }, [expanded])

  async function stop() {
    const pending = active.current
    if (!pending) return
    if (document.activeElement === stopButton.current) toggleButton.current?.focus()
    pending.controller.abort()
    active.current = null
    stopping.current = true
    setStatus('stopping')
    try {
      const started = await pending.started
      await api.cancelQuickAnswer(started.responseId)
      unconfirmed.current = false
      session.current = undefined
      requestId.current = undefined
      setStatus('stopped')
    } catch {
      setError(new SearchApiError('Pulpo couldn’t confirm the stop. Reconnect to check the answer.', 0))
      setStatus('error')
    } finally {
      stopping.current = false
    }
  }

  return (
    <section className="quick-answer" aria-labelledby={headingId} data-expanded={expanded || undefined}>
      <div className="quick-answer-heading">
        <h2 id={headingId}>
          <button ref={toggleButton} className="quick-answer-toggle text-button" aria-expanded={expanded} aria-controls={id} onClick={() => {
            setExpanded(!expanded)
            if (status === 'idle') void run()
          }}>
            Quick answer
            {status === 'idle' && <ChevronDown size={14} aria-hidden="true" />}
          </button>
        </h2>
        {(status === 'running' || status === 'stopping') && <button ref={stopButton} className="text-button quick-answer-stop"
          disabled={status === 'stopping'} onClick={() => void stop()}>
          {status === 'stopping' ? 'Stopping…' : 'Stop'}
        </button>}
      </div>
      <span className="sr-only" role="status">{status === 'complete' ? 'Quick answer ready.' : ''}</span>
      <div id={id} className="quick-answer-content" hidden={!expanded}>
        {status === 'running' && !answer && <p className="quick-answer-progress" role="status">Working…</p>}
        <div className="quick-answer-preview" id={previewId} ref={preview} data-clipped={clipped || undefined}
          onFocus={event => {
            if (clipped && preview.current && event.target.getBoundingClientRect().bottom > preview.current.getBoundingClientRect().bottom) {
              setShowFull(true)
            }
          }}>
          <div className="quick-answer-preview-body" ref={previewBody}>
            {answer && <Suspense fallback={<p className="quick-answer-progress" role="status">Formatting answer…</p>}>
              <AnswerMarkdown text={answer} />
            </Suspense>}
          </div>
        </div>
        {overflows && answer && <div className="quick-answer-divider">
          <button className="text-button" type="button" aria-expanded={showFull} aria-controls={previewId} onClick={() => setShowFull(!showFull)}>
            {showFull ? 'Show less' : 'Show more'} <ChevronDown size={14} aria-hidden="true" />
          </button>
        </div>}
        {status === 'error' && <div className="quick-answer-recovery" role="alert">
          <p>{error?.message}</p>
          {error?.status === 402
            ? <LimitAction error={error} account={account} />
            : <button className="secondary-button" onClick={() => void run()}>{session.current ? 'Reconnect' : 'Try again'}</button>}
        </div>}
        {status === 'stopped' && <div className="quick-answer-recovery">
          <p role="status">Answer stopped.</p>
          <button className="secondary-button" onClick={() => void run()}>Try again</button>
        </div>}
        {chatId && <a className="text-button quick-answer-open" href={new URL('/c/' + encodeURIComponent(chatId), pulpoOrigin).href}
          target="_blank" rel="noopener noreferrer" onClick={() => { handedOff.current = session.current?.responseId }}>
          Open in Pulpo
        </a>}
      </div>
    </section>
  )
}

interface GroundedTurn {
  query: string
  answer: string
  sources: QuickAnswerSource[]
  cited: number[]
  modelName?: string
}

function prepareSources(sources: QuickAnswerSource[] | undefined) {
  const unique = new Map<string, QuickAnswerSource>()
  for (const source of sources ?? []) {
    const url = safeHttpUrl(source.url)
    if (!url || url.href.length > 2048) continue
    const host = url.hostname.replace(/\.$/, '')
    if (!host.includes('.') || host.length > 253 || /^\d+(?:\.\d+){3}$/.test(host)
      || !host.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))
      || /\.(?:localhost|localdomain|local|internal|intranet|private|lan|home|onion|test|invalid|example|arpa|corp)$/.test(host)) continue
    const canonical = new URL(url)
    canonical.hash = ''
    if (unique.has(canonical.href)) continue
    const publishedAt = source.publishedAt?.trim().slice(0, 80)
    unique.set(canonical.href, {
      url: url.href,
      title: source.title.trim().slice(0, 300) || host,
      snippet: source.snippet.trim().slice(0, 1200),
      ...(publishedAt ? { publishedAt } : {}),
    })
    if (unique.size === 12) break
  }
  return [...unique.values()]
}

function turnHistory(turns: GroundedTurn[], input: object): QuickAnswerHistory {
  const bytes = new TextEncoder()
  let history: QuickAnswerHistory = []
  for (const { query, answer } of turns.slice(-6).reverse()) {
    const next: QuickAnswerHistory = [
      { role: 'user', content: query },
      { role: 'assistant', content: answer.trim().slice(0, 4000) },
      ...history,
    ]
    if (bytes.encode(JSON.stringify({ ...input, history: next })).length > 64 * 1024) break
    history = next
  }
  return history
}

function focusCitation(url: string) {
  const source = safeHttpUrl(url)
  if (!source) return
  const links = [...document.querySelectorAll<HTMLAnchorElement>('.results-list .result-link')]
  const link = links.find(item => item.href === source.href)
    ?? links.find(item => item.href.split('#')[0] === source.href.split('#')[0])
  if (!link) {
    window.open(source.href, '_blank', 'noopener,noreferrer')
    return
  }
  document.querySelector('[data-source-highlighted]')?.removeAttribute('data-source-highlighted')
  const result = link.closest('.result')
  result?.setAttribute('data-source-highlighted', 'true')
  link.focus({ preventScroll: true })
  result?.scrollIntoView?.({
    block: 'center', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
  })
}

function GroundedQuickAnswer({
  query, automatic, onAutomaticStart, pulpoOrigin, account, sources, fastModelName, modelName, onHighlightSource, config,
}: QuickAnswerProps) {
  const id = useId()
  const heading = useRef<HTMLButtonElement>(null)
  const stopButton = useRef<HTMLButtonElement>(null)
  const active = useRef<AbortController | null>(null)
  const continuing = useRef(false)
  const autoStarted = useRef(false)
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState<QuickAnswerMode>('fast')
  const [turns, setTurns] = useState<GroundedTurn[]>([])
  const [draft, setDraft] = useState<GroundedTurn>()
  const [status, setStatus] = useState<AnswerStatus>('idle')
  const [error, setError] = useState<SearchApiError>()
  const [followUp, setFollowUp] = useState('')
  const [handoff, setHandoff] = useState<{ turn: GroundedTurn; href: string }>()
  const [handoffError, setHandoffError] = useState(false)
  const [materializing, setMaterializing] = useState(false)
  const prepared = useMemo(() => prepareSources(sources), [sources])
  const firstSources = turns[0]?.sources ?? prepared
  const latest = turns.at(-1)
  const deepResearch = normalizeSearchHandoff(query, firstSources.map(source => source.url))
  const configuredModel = mode === 'fast'
    ? fastModelName ?? config?.quickAnswer?.fastModelName ?? modelName ?? config?.quickAnswer?.modelName
    : modelName ?? config?.quickAnswer?.modelName

  const run = useCallback(async (question: string) => {
    if (active.current || !firstSources.length) return
    void loadAnswerMarkdown().catch(() => {})
    const controller = new AbortController()
    active.current = controller
    let turn: GroundedTurn = { query: question, answer: '', cited: [], sources: firstSources, modelName: configuredModel }
    function update(change: Partial<GroundedTurn>) {
      if (controller.signal.aborted) return
      turn = { ...turn, ...change }
      setDraft(turn)
    }
    setExpanded(true)
    setDraft(turn)
    setStatus('running')
    setError(undefined)
    setHandoffError(false)
    try {
      const input = { query: question, sources: firstSources, mode }
      await api.streamGroundedQuickAnswer({ ...input, history: turnHistory(turns, input) }, {
        onText: text => update({ answer: (turn.answer + text).slice(0, 24_000) }),
        onMeta: meta => update({ modelName: meta.modelName, sources: meta.sources }),
        onCitations: cited => update({ cited }),
      }, controller.signal)
      if (controller.signal.aborted) return
      if (!turn.answer.trim()) throw new SearchApiError('Pulpo returned an empty answer. Try again.', 0)
      setTurns(previous => [...previous, turn])
      setDraft(undefined)
      setStatus('complete')
      setFollowUp('')
    } catch (caught) {
      if (controller.signal.aborted) return
      setStatus('error')
      setError(caught instanceof SearchApiError ? caught : new SearchApiError('Pulpo couldn’t complete the answer.', 0))
    } finally {
      if (active.current === controller) {
        active.current = null
        if (document.activeElement === stopButton.current) heading.current?.focus()
      }
    }
  }, [configuredModel, firstSources, mode, turns])

  useEffect(() => {
    if (!automatic || autoStarted.current) return
    const start = window.setTimeout(() => {
      setExpanded(true)
      if (!firstSources.length || active.current || autoStarted.current) return
      autoStarted.current = true
      onAutomaticStart()
      void run(query)
    }, 0)
    return () => window.clearTimeout(start)
  }, [automatic, firstSources.length, onAutomaticStart, query, run])

  useEffect(() => () => active.current?.abort(), [])

  function stop() {
    if (!active.current) return
    active.current.abort()
    active.current = null
    setStatus('stopped')
    if (document.activeElement === stopButton.current) heading.current?.focus()
  }

  function submitFollowUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const question = followUp.trim()
    if (question) void run(question)
  }

  async function continueInPulpo(turn: GroundedTurn) {
    if (continuing.current) return
    continuing.current = true
    setMaterializing(true)
    setHandoffError(false)
    let popup: Window | null = null
    try {
      popup = window.open('about:blank', '_blank')
      if (popup) popup.opener = null
    } catch {
      // Keep the saved chat link available when the browser prevents a new window.
    }
    try {
      const input = { query: turn.query, answer: turn.answer, sources: turn.sources }
      const { chatId } = await api.materializeQuickAnswer({ ...input, history: turnHistory(turns.slice(0, -1), input) })
      const href = new URL('/c/' + encodeURIComponent(chatId), pulpoOrigin).href
      setHandoff({ turn, href })
      if (popup && !popup.closed) popup.location.replace(href)
    } catch {
      popup?.close()
      setHandoffError(true)
    } finally {
      continuing.current = false
      setMaterializing(false)
    }
  }

  const cite = onHighlightSource ?? focusCitation
  return <section className="quick-answer" aria-labelledby={id + '-title'} data-expanded={expanded || undefined}>
    <div className="quick-answer-heading">
      <h2 id={id + '-title'}>
        <button ref={heading} className="quick-answer-toggle text-button" aria-expanded={expanded} aria-controls={id}
          onClick={() => setExpanded(!expanded)}>
          Quick answer <ChevronDown size={14} aria-hidden="true" />
        </button>
      </h2>
      {status === 'running' && <button ref={stopButton} className="text-button quick-answer-stop" type="button" onClick={stop}>Stop</button>}
    </div>
    <div id={id} className="quick-answer-content" hidden={!expanded}>
      <fieldset className="quick-answer-modes" disabled={status === 'running'}>
        <legend className="sr-only">Answer mode</legend>
        {(['fast', 'thorough'] as const).map(option => <label key={option}>
          <input name={id + '-mode'} type="radio" value={option} checked={mode === option} onChange={() => setMode(option)} />
          {option === 'fast' ? 'Fast' : 'Thorough'}
        </label>)}
      </fieldset>
      {status === 'idle' && <button type="button" className="secondary-button" disabled={!firstSources.length} onClick={() => void run(query)}>
        Generate answer
      </button>}
      {!firstSources.length && <p role="status">Quick Answer needs search results.</p>}
      {[...turns, ...(draft ? [draft] : [])].map((turn, index) => (
        <div className="quick-answer-turn" key={index}>
          {index > 0 && <h3>{turn.query}</h3>}
          {turn.modelName && <p className="quick-answer-model">{turn.modelName}</p>}
          {turn === draft && status === 'running' && !turn.answer && <p role="status">Working…</p>}
          {turn.answer && <Suspense fallback={<p role="status">Formatting answer…</p>}>
            <AnswerMarkdown text={turn.answer} sources={turn.sources} cited={turn.cited} onCitation={cite} />
          </Suspense>}
        </div>
      ))}
      {status === 'complete' && <span className="sr-only" role="status">Quick answer ready.</span>}
      {status === 'error' && <div role="alert"><p>{error?.message}</p>
        {error?.status === 402 ? <LimitAction error={error} account={account} /> : <button type="button" className="secondary-button"
          onClick={() => void run(draft?.query ?? query)}>Try again</button>}
      </div>}
      {status === 'stopped' && <div><p role="status">Answer stopped.</p><button type="button" className="secondary-button"
        onClick={() => void run(draft?.query ?? query)}>Try again</button></div>}
      {latest && <form className="quick-answer-follow-up" onSubmit={submitFollowUp}>
        <input aria-label="Ask a follow-up" placeholder="Ask a follow-up…" maxLength={MAX_QUERY_LENGTH}
          value={followUp} onChange={event => setFollowUp(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={!followUp.trim() || status === 'running'}>Ask</button>
      </form>}
      <div className="quick-answer-handoff">
        {latest && (handoff?.turn === latest
          ? <a className="text-button" href={handoff.href} target="_blank" rel="noopener noreferrer">Continue in Pulpo</a>
          : <button className="text-button" type="button" disabled={materializing || status === 'running'} onClick={() => void continueInPulpo(latest)}>
            {materializing ? 'Opening Pulpo…' : 'Continue in Pulpo'}
          </button>)}
        {handoffError && <p role="alert">Couldn’t open the answer in Pulpo. Try again.</p>}
        {deepResearch && <a className="text-button" href={new URL(searchHandoffPath(deepResearch), pulpoOrigin).href}
          target="_blank" rel="noopener noreferrer">Deep Research in Pulpo</a>}
      </div>
    </div>
  </section>
}
