import { normalizeSearchHandoff, searchHandoffPath, type SearchCollection } from '@pulpo/contracts/search'
import { useState, type FormEvent } from 'react'
import { pulpoOrigin } from './auth'
import { safeHttpUrl } from './navigation'
import type { SearchCollections } from './use-collections'

function markdownText(value: string) {
  return value.replace(/\s*\r?\n\s*/g, ' ').replace(/[\\`*_{}[\]()#!<>|~]/g, '\\$&')
}

function markdownCollection(collection: SearchCollection) {
  const items = collection.items.map(item => {
    const url = safeHttpUrl(item.url)
    const title = markdownText(item.title)
    const link = url ? `[${title}](<${url.href}>)` : title
    return `- ${link}${item.snippet ? '\n  ' + markdownText(item.snippet) : ''}`
  })
  return [`# ${markdownText(collection.name)}`, '', ...items, ''].join('\n')
}

function CollectionDetails({ collection, actions }: {
  collection: SearchCollection
  actions: Pick<SearchCollections, 'renameCollection' | 'removeItem' | 'deleteCollection'>
}) {
  const [rename, setRename] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const { id, name, items } = collection
  const question = normalizeSearchHandoff(`Summarize the sources in my “${name}” collection.`, items.map(item => item.url))
  const askUrl = question && new URL(searchHandoffPath(question), pulpoOrigin).href

  function renameCollection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = String(new FormData(event.currentTarget).get('name')).trim()
    if (value) {
      setRename(false)
      void actions.renameCollection(id, value).then(success => { if (!success) setRename(true) })
    }
  }

  function exportCollection(format: 'md' | 'json') {
    const filename = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'collection'
    const text = format === 'json' ? JSON.stringify(collection, null, 2) : markdownCollection(collection)
    const url = URL.createObjectURL(new Blob([text], { type: format === 'json' ? 'application/json' : 'text/markdown' }))
    const link = document.createElement('a')
    link.href = url
    link.download = filename + '.' + format
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  return (
    <details>
      <summary>{name} <small className="hint">({items.length} {items.length === 1 ? 'item' : 'items'})</small></summary>
      <div className="settings">
        {items.length ? <ul className="settings-list">
          {items.map(item => {
            const url = safeHttpUrl(item.url)
            return <li key={item.url}>
              <div className="settings-site">
                {url ? <a href={url.href}>{item.title}</a> : item.title}
                {item.snippet && <p className="hint">{item.snippet}</p>}
              </div>
              <button className="text-button" type="button" aria-label={`Remove ${item.title}`}
                onClick={() => void actions.removeItem(id, item.url)}>Remove</button>
            </li>
          })}
        </ul> : <p className="hint">No saved items yet.</p>}
        <div className="result-sitelinks">
          {askUrl && <a className="secondary-button" href={askUrl}>Ask Pulpo with this collection</a>}
          <button className="text-button" type="button" onClick={() => exportCollection('md')}>Export Markdown</button>
          <button className="text-button" type="button" onClick={() => exportCollection('json')}>Export JSON</button>
          <button className="text-button" type="button" onClick={() => {
            setRename(!rename)
            setConfirmDelete(false)
          }}>Rename</button>
          <button className="text-button" type="button" onClick={() => {
            setConfirmDelete(true)
            setRename(false)
          }}>Delete</button>
        </div>
        {rename && <form className="custom-bang-form" onSubmit={renameCollection}>
          <label className="field-label">Collection name<input name="name" defaultValue={name} maxLength={80} required /></label>
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={() => setRename(false)}>Cancel</button>
            <button className="button" type="submit">Save name</button>
          </div>
        </form>}
        {confirmDelete && <div>
          <p>Delete “{name}” and its saved items?</p>
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={() => setConfirmDelete(false)}>Cancel</button>
            <button className="button" type="button" onClick={() => {
              setConfirmDelete(false)
              void actions.deleteCollection(id)
            }}>Delete collection</button>
          </div>
        </div>}
      </div>
    </details>
  )
}

function SignedInCollections({ state }: { state: SearchCollections }) {
  const [name, setName] = useState('')
  const { collections, ready, loading, saving, error, reload, createCollection } = state
  const atLimit = collections.length >= 20

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) return
    setName('')
    void createCollection(trimmed).then(success => {
      if (!success) setName(current => current || trimmed)
    })
  }

  return (
    <>
      <form className="custom-bang-form" onSubmit={create}>
        <label className="field-label">New collection name
          <input value={name} onChange={event => setName(event.target.value)} maxLength={80} required />
        </label>
        <button className="button" type="submit" disabled={!ready || atLimit || !name.trim()}>Create collection</button>
      </form>
      {atLimit && <p className="hint">You can save up to 20 collections.</p>}
      {loading && <p className="hint" role="status">Loading collections…</p>}
      {saving && <p className="hint" role="status">Syncing collections…</p>}
      {error && <p className="form-error" role="alert">{error} <button type="button" className="text-button" disabled={saving} onClick={reload}>Reload collections</button></p>}
      {ready && !error && !collections.length && <p className="hint">No collections yet.</p>}
      {collections.map(collection => <CollectionDetails key={collection.id} collection={collection} actions={state} />)}
    </>
  )
}

export function CollectionsPanel({ userId, state }: { userId: string | undefined; state: SearchCollections }) {
  return (
    <section className="settings" aria-label="Collections">
      <h2>Collections</h2>
      {userId ? <SignedInCollections key={userId} state={state} /> : <p className="hint">Sign in to sync your saved collections.</p>}
    </section>
  )
}
