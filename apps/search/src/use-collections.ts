import type { SearchCollection, SearchSavedItem } from '@pulpo/contracts/search'
import { useEffect, useRef, useState } from 'react'
import { safeHttpUrl } from './navigation'

type NewItem = Omit<SearchSavedItem, 'savedAt'>
type Change = (collections: SearchCollection[]) => SearchCollection[]

interface Session {
  userId: string
  controller: AbortController
  collections: SearchCollection[]
  aliases: Map<string, string>
  pending: Change[]
  ready: boolean
  error: string | null
  queue: Promise<unknown>
}

const path = '/api/search/collections'
const empty: SearchCollection[] = []

async function request(signal: AbortSignal, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', id?: string, body?: object) {
  const response = await fetch(id ? `${path}/${encodeURIComponent(id)}` : path, {
    method, credentials: 'same-origin', cache: 'no-store', signal,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => undefined)
    throw new Error(response.status < 500 && typeof data?.error?.message === 'string'
      ? data.error.message : 'Could not sync search collections.')
  }
  return response
}

function changeCollection(collections: SearchCollection[], id: string, update: (collection: SearchCollection) => SearchCollection) {
  return collections.map(collection => collection.id === id ? update(collection) : collection)
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Could not sync search collections.'
}

export function useCollections(userId: string | undefined) {
  const active = useRef<Session | undefined>(undefined)
  const [state, setState] = useState<{
    userId: string; collections: SearchCollection[]; ready: boolean; loading: boolean; saving: boolean; error: string | null
  }>()
  const [reloadCount, setReloadCount] = useState(0)
  const current = state?.userId === userId ? state : undefined

  function publish(session: Session) {
    if (session.controller.signal.aborted) return
    setState({
      userId: session.userId,
      collections: session.pending.reduce((collections, update) => update(collections), session.collections),
      ready: session.ready,
      loading: !session.ready && !session.error,
      saving: session.pending.length > 0,
      error: session.error,
    })
  }

  useEffect(() => {
    if (!userId) return
    const session: Session = {
      userId, controller: new AbortController(), collections: [], aliases: new Map(),
      pending: [], ready: false, error: null, queue: Promise.resolve(),
    }
    active.current = session
    publish(session)
    void request(session.controller.signal, 'GET').then(async response => {
      const { collections }: { collections: SearchCollection[] } = await response.json()
      if (!Array.isArray(collections)) throw new Error('Could not load search collections.')
      session.collections = collections
      session.ready = true
      publish(session)
    }).catch(error => {
      session.error = errorMessage(error)
      publish(session)
    })
    return () => {
      session.controller.abort()
      active.current = undefined
    }
  }, [userId, reloadCount])

  function mutate(optimistic: (session: Session) => Change, commit: (session: Session) => Promise<void>) {
    const session = active.current
    if (!session?.ready || session.userId !== userId) return Promise.resolve(false)
    const change = optimistic(session)
    session.pending.push(change)
    session.error = null
    publish(session)

    // Keep writes in user order and replay outstanding changes over each confirmed response.
    const result = session.queue.then(async () => {
      if (session.controller.signal.aborted) return false
      try {
        await commit(session)
        return !session.controller.signal.aborted
      } catch (error) {
        session.error = errorMessage(error)
        return false
      } finally {
        session.pending.shift()
        publish(session)
      }
    })
    session.queue = result
    return result
  }

  function patch(id: string, body: object, update: (collection: SearchCollection) => SearchCollection) {
    return mutate(session => collections => changeCollection(collections, session.aliases.get(id) ?? id, update), async session => {
      const target = session.aliases.get(id) ?? id
      if (target.startsWith('pending:')) throw new Error('Could not create this collection.')
      const response = await request(session.controller.signal, 'PATCH', target, body)
      const { collection }: { collection: SearchCollection } = await response.json()
      if (collection?.id !== target) throw new Error('Could not update this collection.')
      session.collections = changeCollection(session.collections, target, () => collection)
    })
  }

  return {
    collections: current?.collections ?? empty,
    ready: current?.ready ?? false,
    loading: Boolean(userId && (current?.loading ?? true)),
    saving: current?.saving ?? false,
    error: current?.error ?? null,
    reload() {
      const session = active.current
      if (session && session.userId === userId && !session.pending.length) setReloadCount(count => count + 1)
    },
    createCollection(name: string) {
      const id = 'pending:' + crypto.randomUUID()
      const optimistic = { id, name: name.trim(), items: [] }
      return mutate(() => collections => [...collections, optimistic], async session => {
        const response = await request(session.controller.signal, 'POST', undefined, { name: optimistic.name })
        const { collection }: { collection: SearchCollection } = await response.json()
        if (!collection?.id) throw new Error('Could not create this collection.')
        session.aliases.set(id, collection.id)
        session.collections = [...session.collections, collection]
      })
    },
    renameCollection(id: string, name: string) {
      const trimmed = name.trim()
      return patch(id, { name: trimmed }, collection => ({ ...collection, name: trimmed }))
    },
    saveItem(id: string, item: NewItem) {
      const url = safeHttpUrl(item.url)?.href ?? item.url
      const addItem = { url, title: item.title.trim(), snippet: item.snippet?.trim() }
      const savedAt = new Date().toISOString()
      return patch(id, { addItem }, collection => {
        const existing = collection.items.find(entry => entry.url === url)
        const saved = { ...addItem, savedAt: existing?.savedAt ?? savedAt }
        const items = existing ? collection.items.map(entry => entry === existing ? saved : entry) : [...collection.items, saved]
        return { ...collection, items }
      })
    },
    removeItem(id: string, url: string) {
      const removeUrl = safeHttpUrl(url)?.href ?? url
      return patch(id, { removeUrl }, collection => ({
        ...collection, items: collection.items.filter(item => item.url !== removeUrl),
      }))
    },
    deleteCollection(id: string) {
      return mutate(session => collections => collections.filter(collection => collection.id !== (session.aliases.get(id) ?? id)), async session => {
        const target = session.aliases.get(id) ?? id
        if (!target.startsWith('pending:')) await request(session.controller.signal, 'DELETE', target)
        session.collections = session.collections.filter(collection => collection.id !== target)
      })
    },
  }
}

export type SearchCollections = ReturnType<typeof useCollections>
