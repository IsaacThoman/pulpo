import { History, Search, X } from 'lucide-react'
import { useEffect, useId, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react'
import { api, type SearchSuggestion } from './api'
import { instantAnswer } from './instant-answer'
import { suggestBangs, type CustomBang } from './bangs'
import { MAX_QUERY_LENGTH } from './navigation'
import { queryTokens } from './query-tokens'
import { matchRecentQueries } from './recent-queries'
import { normalizeSuggestion, peekSuggestCache, readSuggestCache, suggestCacheKey, writeSuggestCache } from './suggest-cache'

interface SearchBoxProps {
  value: string
  setValue: (value: string) => void
  onSearch: (query: string) => void
  customBangs: CustomBang[]
  recentQueries?: readonly string[]
  suggestEnabled?: boolean
  region?: string
  fetchSuggestions?: (query: string, signal: AbortSignal) => Promise<SearchSuggestion[]>
  input: RefObject<HTMLInputElement | null>
}

type Suggestion = { kind: 'bang'; trigger: string; label: string }
  | { kind: 'recent' | 'web' | 'preview'; label: string; query: string; description?: string }

const noRecentQueries: readonly string[] = []
const suggestDebounceMs = 75

export function SearchBox({ value, setValue, onSearch, customBangs, recentQueries = noRecentQueries, suggestEnabled, region, fetchSuggestions, input }: SearchBoxProps) {
  const inputId = useId()
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<string>()
  const [remote, setRemote] = useState<{ query: string; region?: string; rows: SearchSuggestion[] }>()
  const tokens = queryTokens(value)
  const lastToken = tokens.at(-1)
  const bangPrefix = lastToken?.end === value.length && lastToken.text.startsWith('!')
    ? /^\s*!([\w-]*)$/.exec(value) ?? /\s!([\w-]*)$/.exec(value) : null
  const query = value.trim()
  const remoteEnabled = Boolean(suggestEnabled ?? fetchSuggestions)
  const hasBang = tokens.some(token => /^![\w-]*$/.test(token.text))
  const canSuggest = remoteEnabled && !hasBang && query.length >= 2 && query.length <= 180
  const cacheKey = !fetchSuggestions && canSuggest ? suggestCacheKey(region, query) : ''
  const cachedRemoteRows = cacheKey ? peekSuggestCache(cacheKey) : undefined
  useEffect(() => {
    if (!open || !canSuggest) return
    if (cacheKey) {
      const cached = readSuggestCache(cacheKey)
      if (cached) {
        setRemote(previous => (previous?.query === query && previous.region === region && previous.rows === cached
          ? previous : { query, region, rows: cached }))
        return
      }
    }
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(async () => {
      try {
        const rows = fetchSuggestions
          ? await fetchSuggestions(query, signal)
          : (await api.suggest(query, region, signal)).suggestions
        if (!signal.aborted) {
          if (cacheKey) writeSuggestCache(cacheKey, rows)
          setRemote({ query, region, rows })
        }
      } catch {
        // Local options remain usable when live suggestions are unavailable.
      }
    }, suggestDebounceMs)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [cacheKey, canSuggest, fetchSuggestions, open, query, region])

  const candidates: Suggestion[] = []
  if (bangPrefix) {
    candidates.push(...suggestBangs(bangPrefix[1], customBangs).slice(0, 6)
      .map(bang => ({ kind: 'bang' as const, trigger: bang.trigger, label: bang.name })))
  } else {
    const preview = instantAnswer(query)
    if (preview) candidates.push({
      kind: 'preview', query, label: preview.result ? (preview.label === 'Calculator' ? '= ' : '') + preview.result : preview.label,
    })
    const seen = new Set(preview ? [normalizeSuggestion(query)] : [])
    for (const recent of matchRecentQueries(recentQueries, value)) {
      const key = normalizeSuggestion(recent)
      if (seen.has(key)) continue
      seen.add(key)
      candidates.push({ kind: 'recent', label: recent, query: recent })
    }
    const remoteRows = cachedRemoteRows ?? (remote?.query === query && remote.region === region ? remote.rows : undefined)
    if (canSuggest && remoteRows) {
      for (const row of remoteRows) {
        const key = normalizeSuggestion(row.text)
        if (!key || seen.has(key)) continue
        seen.add(key)
        candidates.push({ kind: 'web', label: row.text, query: row.text, description: row.description })
      }
    }
  }
  const matches = open ? candidates : []

  function keyOf(suggestion: Suggestion) {
    return suggestion.kind + ':' + (suggestion.kind === 'bang' ? suggestion.trigger : suggestion.query)
  }

  const selected = matches.findIndex(suggestion => keyOf(suggestion) === active)

  function choose(suggestion: Suggestion) {
    setActive(undefined)
    setOpen(false)
    if (suggestion.kind === 'bang') {
      setValue(value.slice(0, value.lastIndexOf('!') + 1) + suggestion.trigger + ' ')
      input.current?.focus()
    } else {
      setValue(suggestion.query)
      onSearch(suggestion.query)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (matches[selected]) {
      choose(matches[selected])
      return
    }
    setOpen(false)
    setActive(undefined)
    onSearch(value)
  }

  function handleKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && matches[selected]) {
      event.preventDefault()
      choose(matches[selected])
      return
    }
    if (event.key === 'Escape') {
      if (matches.length) event.preventDefault()
      setOpen(false)
      setActive(undefined)
      return
    }
    if (candidates.length === 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return
    event.preventDefault()
    setOpen(true)
    if (event.key === 'ArrowDown') {
      setActive(keyOf(candidates[(selected + 1) % candidates.length]))
    } else {
      setActive(keyOf(candidates[selected <= 0 ? candidates.length - 1 : selected - 1]))
    }
  }

  return (
    <form className="search-box" role="search" onSubmit={submit}>
      <label className="sr-only" htmlFor={inputId}>Search the web</label>
      <button className="icon-button search-submit" type="submit" aria-label="Search" title="Search">
        <Search size={19} aria-hidden="true" />
      </button>
      <input
        id={inputId}
        ref={input}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={matches.length > 0}
        aria-controls={matches.length ? listId : undefined}
        aria-activedescendant={selected >= 0 ? listId + '-' + selected : undefined}
        type="text"
        name="q"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        maxLength={MAX_QUERY_LENGTH}
        placeholder="Search the web"
        value={value}
        onChange={event => { setValue(event.target.value); setActive(undefined); setOpen(true) }}
        onKeyDown={handleKey}
        onFocus={() => setOpen(true)}
        onBlur={() => { setOpen(false); setActive(undefined) }}
      />
      {value && (
        <button className="icon-button search-clear" type="button" aria-label="Clear query" onClick={() => {
          setValue('')
          setActive(undefined)
          setOpen(true)
          input.current?.focus()
        }}>
          <X size={17} aria-hidden="true" />
        </button>
      )}
      {matches.length > 0 && (
        <ul className="bang-suggestions" id={listId} role="listbox" aria-label={bangPrefix ? 'Bangs' : matches.every(row => row.kind === 'recent') ? 'Recent searches' : 'Search suggestions'}>
          {matches.map((suggestion, index) => (
            <li
              id={listId + '-' + index}
              role="option"
              key={keyOf(suggestion)}
              aria-selected={index === selected}
              onMouseDown={event => event.preventDefault()}
              onClick={() => choose(suggestion)}
            >
              {suggestion.kind === 'bang' ? (
                <><code>!{suggestion.trigger}</code>{suggestion.label}</>
              ) : (
                <>
                  {suggestion.kind === 'recent' ? <History size={16} className="recent-suggestion-icon" aria-hidden="true" />
                    : suggestion.kind === 'web' ? <Search size={16} className="recent-suggestion-icon" aria-hidden="true" /> : null}
                  <span className="recent-suggestion-text">{suggestion.label}</span>
                  {suggestion.description && <small className="search-suggestion-description">{suggestion.description}</small>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </form>
  )
}
