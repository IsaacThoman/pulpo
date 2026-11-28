import { normalizeSearchDomainRule, type SearchDomainRule } from '@pulpo/contracts/search'
import { useState, type FormEvent } from 'react'

type Tier = ReturnType<typeof normalizeSearchDomainRule>
type DomainRules = Record<string, SearchDomainRule>
type ExportFormat = 'kagi' | 'ublacklist'

const maxRules = 1_000
const tiers = [
  ['pin', 'Pin', 'Pinned'],
  ['boost', 'Boost (+)', 'Boosted'],
  ['lower', 'Lower (−)', 'Lowered'],
  ['block', 'Block', 'Blocked'],
] as const

// Match the search engine's DNS domain normalization, including internationalized names.
// oxlint-disable-next-line react/only-export-components -- Keep domain validation shared with the lens editor.
export function normalizeRuleDomain(value: string): string | undefined {
  const host = value.trim().replace(/\.$/, '')
  if (host.length > 253 || !host.includes('.') || !/^[\p{L}\p{N}\p{M}.-]+$/u.test(host)) return
  try {
    const normalized = new URL('https://' + host).hostname
    if (normalized.length <= 253 && !/^\d+(?:\.\d+){3}$/.test(normalized)
      && normalized.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return normalized
  } catch {
    return undefined
  }
}

function tierFrom(value: string) {
  return tiers.find(([tier]) => tier === value)?.[0]
}

function parseRules(text: string) {
  const rules: DomainRules = {}
  let skipped = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('!')) continue
    const match = /^(pin|boost|lower|block)\s*:\s*(.+)$/i.exec(line)
    const pattern = /^(?:\*|https?):\/\/(?:\*\.)?([^/]+)\/\*$/i.exec(line)
    const domain = normalizeRuleDomain(match?.[2] ?? pattern?.[1] ?? line)
    if (domain) rules[domain] = tierFrom(match?.[1].toLowerCase() ?? '') ?? 'block'
    else skipped++
  }
  return { rules, skipped }
}

function formatRules(entries: Array<[string, Tier]>, format: ExportFormat) {
  return entries.flatMap(([domain, tier]) => {
    if (format === 'kagi') return [`${tier}:${domain}`]
    return tier === 'block' ? [`*://*.${domain}/*`] : []
  }).join('\n')
}

function TierSelect({ label, value, onChange }: { label: string; value: Tier; onChange: (tier: Tier) => void }) {
  return (
    <span className="filter-select settings-select">
      <select aria-label={label} value={value} onChange={event => {
        const tier = tierFrom(event.target.value)
        if (tier) onChange(tier)
      }}>
        {tiers.map(([tier, name]) => <option key={tier} value={tier}>{name}</option>)}
      </select>
    </span>
  )
}

export function DomainRulesManager({ domains, onChange }: { domains: DomainRules; onChange: (domains: DomainRules) => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Tier | 'all'>('all')
  const [tier, setTier] = useState<Tier>('block')
  const [input, setInput] = useState('')
  const [format, setFormat] = useState<ExportFormat>('kagi')
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const entries = Object.entries(domains).sort(([a], [b]) => a.localeCompare(b))
    .map(([domain, value]): [string, Tier] => [domain, normalizeSearchDomainRule(value)])
  const search = query.trim().toLowerCase()
  const visible = entries.filter(([domain, value]) => (filter === 'all' || value === filter) && domain.includes(search))
  const exported = formatRules(entries, format)

  function merge(rules: DomainRules) {
    const next = { ...domains, ...rules }
    setStatus('')
    if (Object.keys(next).length > maxRules) {
      setError('Save up to 1,000 domain rules.')
      return false
    }
    setError('')
    onChange(next)
    return true
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const domain = normalizeRuleDomain(String(new FormData(form).get('domain') ?? ''))
    if (!domain) {
      setStatus('')
      setError('Enter a domain such as example.com.')
      return
    }
    if (merge({ [domain]: tier })) form.reset()
  }

  function importRules(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const { rules, skipped } = parseRules(input)
    const count = Object.keys(rules).length
    if (!count) {
      setStatus('')
      setError('Enter at least one valid domain rule.')
      return
    }
    if (merge(rules)) {
      setInput('')
      const summary = `Imported ${count} ${count === 1 ? 'rule' : 'rules'}.`
      setStatus(skipped ? `${summary} Skipped ${skipped} unsupported ${skipped === 1 ? 'line' : 'lines'}.` : summary)
    }
  }

  async function copyExport() {
    setStatus('')
    setError('')
    try {
      await navigator.clipboard.writeText(exported)
      setStatus('Domain rules copied.')
    } catch {
      setError('Clipboard unavailable. Select the export text to copy it.')
    }
  }

  return (
    <section className="settings" aria-label="Domain rules">
      <h2>Domain rules</h2>
      <form className="custom-bang-form" onSubmit={add}>
        <label className="field-label">Domain<input name="domain" placeholder="example.com" required /></label>
        <div className="settings-row">
          <TierSelect label="New rule tier" value={tier} onChange={setTier} />
          <button className="button" type="submit">Add rule</button>
        </div>
      </form>
      <label className="field-label">
        Find a domain<input type="search" value={query} onChange={event => setQuery(event.target.value)} />
      </label>
      <div className="result-sitelinks" role="group" aria-label="Filter domain rules">
        <button className="category-button" type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
        {tiers.map(([value, , label]) => (
          <button key={value} className="category-button" type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
        ))}
      </div>
      {visible.length ? (
        <ul className="settings-list bang-list">
          {visible.map(([domain, value]) => <li key={domain}>
            <span className="settings-site">{domain}</span>
            <TierSelect label={`Rule for ${domain}`} value={value} onChange={next => merge({ [domain]: next })} />
            <button className="text-button" type="button" aria-label={`Remove rule for ${domain}`} onClick={() => {
              const next = { ...domains }
              delete next[domain]
              setError('')
              setStatus('')
              onChange(next)
            }}>Remove</button>
          </li>)}
        </ul>
      ) : <p className="hint">No matching domain rules.</p>}
      <details>
        <summary>Import domain rules</summary>
        <form className="custom-bang-form" onSubmit={importRules}>
          <label className="field-label">
            Rules to import
            <textarea value={input} onChange={event => setInput(event.target.value)} rows={5} required
              placeholder={'pin:docs.rs\n*://*.example.com/*'} />
          </label>
          <p className="hint">Paste Kagi rules, uBlacklist patterns, or one domain per line. Plain domains are blocked.</p>
          <button className="secondary-button" type="submit">Import rules</button>
        </form>
      </details>
      <details>
        <summary>Export domain rules</summary>
        <label className="field-label">Export format
          <select value={format} onChange={event => setFormat(event.target.value === 'ublacklist' ? 'ublacklist' : 'kagi')}>
            <option value="kagi">Kagi (all tiers)</option>
            <option value="ublacklist">uBlacklist (blocked domains)</option>
          </select>
        </label>
        <label className="field-label">Exported rules<textarea rows={5} value={exported} readOnly /></label>
        <button className="secondary-button" type="button" disabled={!exported} onClick={() => void copyExport()}>Copy rules</button>
      </details>
      {status && <p className="hint" role="status">{status}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  )
}
