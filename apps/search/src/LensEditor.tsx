import { builtInSearchLenses, searchRegions, type SearchCustomLens } from '@pulpo/contracts/search'
import { useState, type FormEvent } from 'react'
import { normalizeRuleDomain } from './DomainRulesManager'

const maxLenses = 25
const dates = [
  ['', 'Any time'], ['day', 'Past day'], ['week', 'Past week'], ['month', 'Past month'], ['year', 'Past year'],
] as const
const builtInNames: Record<(typeof builtInSearchLenses)[number], string> = {
  all: 'All Web', developer: 'Developer & Docs', discussions: 'Discussions & Forums', academic: 'Academic & Papers',
  smallweb: 'Small Web', reviews: 'Human Reviews', news: 'Quality News', pdfs: 'PDFs & Books',
}

const splitList = (value: string) => value.split(/[,\n]/).map(item => item.trim()).filter(Boolean)
const truncateMessage = 'Enter a name up to 80 characters and a description up to 300 characters.'

function validateDomains(input: unknown, label: string): string[] {
  if (!Array.isArray(input) || input.length > 100) throw new Error(`Enter up to 100 ${label} domains.`)
  const domains = input.map(value => {
    const domain = typeof value === 'string' && normalizeRuleDomain(value)
    if (!domain) throw new Error(`Enter valid ${label} domains such as example.com.`)
    return domain
  })
  return [...new Set(domains)]
}

function validateLens(value: unknown, id: string): SearchCustomLens {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Enter a valid search lens.')
  const { name, description, includeDomains, excludeDomains, keywords, date, region, smallWebBoost } = value as Record<string, unknown>
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 ||
    (description !== undefined && (typeof description !== 'string' || description.trim().length > 300))) {
    throw new Error(truncateMessage)
  }
  if (!Array.isArray(keywords) || keywords.length > 20 || !keywords.every(
    word => typeof word === 'string' && word.trim().length >= 1 && word.trim().length <= 120 && !/\p{Cc}/u.test(word.trim()),
  )) throw new Error('Enter up to 20 keywords, with up to 120 characters each.')
  const defaultDate = dates.find(([value]) => value && value === date)?.[0] || undefined
  if (date !== undefined && !defaultDate) throw new Error('Choose a valid date filter.')
  const defaultRegion = typeof region === 'string' ? region.trim().toLowerCase() : undefined
  if (region !== undefined && (!defaultRegion || !/^[a-z]{2}$/.test(defaultRegion))) throw new Error('Choose a valid region.')
  if (smallWebBoost !== undefined && typeof smallWebBoost !== 'boolean') throw new Error('Small Web boost must be on or off.')
  return {
    id, name: name.trim(), description: description?.trim() || undefined,
    includeDomains: validateDomains(includeDomains, 'included'),
    excludeDomains: validateDomains(excludeDomains, 'excluded'),
    keywords: keywords.map(word => word.trim()), date: defaultDate, region: defaultRegion, smallWebBoost,
  }
}

function decodeLens(input: string): unknown {
  const text = input.trim()
  if (text.length > 128_000) throw new Error('The shared lens is too large.')
  try {
    if (text.startsWith('{')) return JSON.parse(text)
    const url = /^https?:\/\//i.test(text) ? new URL(text) : undefined
    const fragment = url?.hash ?? text
    const token = url?.searchParams.get('lens')
      ?? (fragment.startsWith('#lens=') ? new URLSearchParams(fragment.slice(1)).get('lens') : fragment.replace(/^#/, ''))
    const bytes = Uint8Array.from(atob((token ?? '').replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('Paste a search lens as JSON or a shared lens token.')
  }
}

export function LensEditor({ lenses, onChange }: {
  lenses: readonly SearchCustomLens[]
  onChange: (lenses: SearchCustomLens[]) => void
}) {
  const [editing, setEditing] = useState<SearchCustomLens | 'new'>()
  const [importText, setImportText] = useState('')
  const [shared, setShared] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const lens = editing === 'new' ? undefined : editing
  const atLimit = lenses.length >= maxLenses

  function save(value: unknown, id?: string) {
    setStatus('')
    if (!id && atLimit) {
      setError('Save up to 25 custom lenses.')
      return false
    }
    try {
      const next = validateLens(value, id ?? crypto.randomUUID())
      onChange(id ? lenses.map(item => item.id === id ? next : item) : [...lenses, next])
      setError('')
      return true
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to save the lens.')
      return false
    }
  }

  function saveForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (save({
      name: data.get('name'), description: data.get('description'),
      includeDomains: splitList(String(data.get('include'))), excludeDomains: splitList(String(data.get('exclude'))),
      keywords: splitList(String(data.get('keywords'))), date: data.get('date') || undefined,
      region: data.get('region') || undefined, smallWebBoost: data.has('smallWebBoost'),
    }, lens?.id)) setEditing(undefined)
  }

  function importLens(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      if (save(decodeLens(importText))) {
        setImportText('')
        setStatus('Lens imported.')
      }
    } catch (failure) {
      setStatus('')
      setError(failure instanceof Error ? failure.message : 'Unable to import the lens.')
    }
  }

  async function share(item: SearchCustomLens) {
    const json = JSON.stringify(item, null, 2)
    setShared(json)
    setError('')
    setStatus('')
    try {
      await navigator.clipboard.writeText(json)
      setStatus('Lens copied.')
    } catch {
      setStatus('Select the lens JSON to copy it.')
    }
  }

  return (
    <section className="settings" aria-label="Search lenses">
      <h2>Search lenses</h2>
      <details>
        <summary>Built-in lenses</summary>
        <ul className="result-sitelinks">{builtInSearchLenses.map(id => <li key={id}>{builtInNames[id]}</li>)}</ul>
      </details>
      <h3>Custom lenses</h3>
      {lenses.length ? <ul className="settings-list">
        {lenses.map(item => <li key={item.id}>
          <span className="settings-site">{item.name}{item.description && <><br /><small>{item.description}</small></>}</span>
          <div className="result-sitelinks">
            <button type="button" className="text-button" aria-label={`Edit ${item.name}`} onClick={() => {
              setError('')
              setEditing(item)
            }}>Edit</button>
            <button type="button" className="text-button" aria-label={`Share ${item.name}`} onClick={() => void share(item)}>Share</button>
            <button type="button" className="text-button" aria-label={`Delete ${item.name}`} onClick={() => {
              onChange(lenses.filter(entry => entry.id !== item.id))
              if (lens?.id === item.id) setEditing(undefined)
              setShared('')
              setError('')
              setStatus('')
            }}>Delete</button>
          </div>
        </li>)}
      </ul> : <p className="hint">No custom lenses yet.</p>}
      {editing ? (
        <form key={lens?.id ?? 'new'} className="custom-bang-form" onSubmit={saveForm}>
          <label className="field-label">Name<input name="name" defaultValue={lens?.name} maxLength={80} required /></label>
          <label className="field-label">Description<input name="description" defaultValue={lens?.description} maxLength={300} /></label>
          <label className="field-label">Included domains<textarea name="include" defaultValue={lens?.includeDomains.join('\n')} /></label>
          <label className="field-label">Excluded domains<textarea name="exclude" defaultValue={lens?.excludeDomains.join('\n')} /></label>
          <label className="field-label">Extra keywords<textarea name="keywords" defaultValue={lens?.keywords.join('\n')} /></label>
          <p className="hint">Separate domains and keywords with commas or line breaks.</p>
          <label className="settings-row">Default date filter
            <span className="filter-select settings-select"><select name="date" defaultValue={lens?.date ?? ''}>
              {dates.map(([date, label]) => <option key={date} value={date}>{label}</option>)}
            </select></span>
          </label>
          <label className="settings-row">Default region
            <span className="filter-select settings-select"><select name="region" defaultValue={lens?.region ?? ''}>
              {lens?.region && !searchRegions.some(([value]) => value === lens.region) && <option value={lens.region}>{lens.region.toUpperCase()}</option>}
              {searchRegions.map(([region, label]) => <option key={region} value={region}>{label}</option>)}
            </select></span>
          </label>
          <label className="settings-row">Small Web boost<input name="smallWebBoost" type="checkbox" role="switch" defaultChecked={lens?.smallWebBoost} /></label>
          <div className="dialog-actions">
            <button type="button" className="secondary-button" onClick={() => {
              setEditing(undefined)
              setError('')
            }}>Cancel</button>
            <button type="submit" className="button">Save lens</button>
          </div>
        </form>
      ) : <button type="button" className="secondary-button" disabled={atLimit} onClick={() => {
        setError('')
        setEditing('new')
      }}>Create lens</button>}
      <details>
        <summary>Import a lens</summary>
        <form className="custom-bang-form" onSubmit={importLens}>
          <label className="field-label">Lens JSON or token
            <textarea rows={4} value={importText} onChange={event => setImportText(event.target.value)} maxLength={128_000} required />
          </label>
          <button type="submit" className="secondary-button" disabled={atLimit}>Import lens</button>
        </form>
      </details>
      {atLimit && <p className="hint">You can save up to 25 custom lenses.</p>}
      {shared && <label className="field-label">Shareable lens JSON<textarea rows={4} readOnly value={shared} /></label>}
      {status && <p className="hint" role="status">{status}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  )
}
