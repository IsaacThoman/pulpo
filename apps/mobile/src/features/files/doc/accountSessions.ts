import type { DocSocket } from '@pulpo/client-core/doc-sync'
import { AppState } from 'react-native'
import { cacheNamespace, withMobileDatabase } from '../../../data/database'
import { EDITOR_SCHEMA_VERSION } from '../editor/editorSchemaVersion.generated'
import { dirtyDocIds } from './dirtyDocIds'
import type { DocSessionRegistry } from './sessions'
import type { DocDatabase, DocStore } from './store'

type SessionsModule = typeof import('./sessions')
type StoreModule = typeof import('./store')

let sessionsModule: SessionsModule | null = null
let storeInstance: DocStore | null = null
const activeRegistries = new Map<string, DocSessionRegistry>()
const boundSockets = new Map<string, DocSocket>()

function createStore(StoreCtor: StoreModule['DocStore']): DocStore {
  return new StoreCtor((operation) => withMobileDatabase((database) => operation(database as unknown as DocDatabase)))
}

function loadModulesSync(): { sessions: SessionsModule; store: DocStore } {
  sessionsModule ??= require('./sessions') as SessionsModule
  if (!storeInstance) {
    const { DocStore } = require('./store') as StoreModule
    storeInstance = createStore(DocStore)
  }
  return { sessions: sessionsModule, store: storeInstance }
}

async function loadModulesAsync(): Promise<{ sessions: SessionsModule; store: DocStore }> {
  if (!sessionsModule || !storeInstance) {
    const [sessions, storeMod] = await Promise.all([
      sessionsModule ? Promise.resolve(sessionsModule) : import('./sessions'),
      storeInstance ? Promise.resolve(null) : import('./store'),
    ])
    sessionsModule ??= sessions
    if (!storeInstance && storeMod) {
      storeInstance = createStore(storeMod.DocStore)
    }
  }
  return { sessions: sessionsModule, store: storeInstance! }
}

function getOrCreateRegistry(namespace: string, sessions: SessionsModule, store: DocStore): DocSessionRegistry {
  let created = false
  const registry = sessions.docSessions(namespace, () => {
    created = true
    return new sessions.DocSessionRegistry(namespace, store, EDITOR_SCHEMA_VERSION)
  })
  activeRegistries.set(namespace, registry)
  if (created) {
    const socket = boundSockets.get(namespace)
    if (socket) registry.attach(socket)
  }
  return registry
}

/** The account's open documents. Their schema is the bundled editor's, which the server checks on join. */
export function accountDocSessions(namespace: string): DocSessionRegistry {
  const existing = activeRegistries.get(namespace)
  if (existing) return existing
  const { sessions, store } = loadModulesSync()
  return getOrCreateRegistry(namespace, sessions, store)
}

/** Async entry point for background flushes so Yjs stays out of startup imports in both Metro and ESM runtimes. */
export async function loadAccountDocSessions(namespace: string): Promise<DocSessionRegistry> {
  const existing = activeRegistries.get(namespace)
  if (existing) return existing
  const { sessions, store } = await loadModulesAsync()
  return getOrCreateRegistry(namespace, sessions, store)
}

/** How many of the account's documents have edits not uploaded yet (signing out deletes them). */
export async function unsyncedDocumentCount(namespace: string): Promise<number> {
  return (await dirtyDocIds(namespace)).length
}

/**
 * What signing these accounts out would delete that the server doesn't have yet, as a sentence for
 * the confirmation (empty when nothing).
 */
export async function unsyncedEditsNote(instanceUrl: string, userIds: readonly string[]): Promise<string> {
  const counts = await Promise.all(userIds.map((id) => unsyncedDocumentCount(cacheNamespace(instanceUrl, id)).catch(() => 0)))
  const total = counts.reduce((sum, count) => sum + count, 0)
  if (!total) return ''
  return `\n\n${total === 1 ? 'A document has edits' : `${total} documents have edits`} that haven’t been uploaded yet. Signing out deletes them from this device.`
}

/**
 * Connects the account's documents to its realtime socket, and uploads edits made offline to
 * documents that are not open whenever the socket (re)connects or the app returns. Leaving the
 * app writes what open documents have pending at once, in case it is ended in the background.
 * Defers loading Yjs and document session modules until a document is opened or dirty docs exist.
 */
export function bindMobileDocSocket(namespace: string, socket: DocSocket & { on(event: 'connect', listener: () => void): unknown; off(event: 'connect', listener: () => void): unknown }): () => void {
  let disposed = false
  boundSockets.set(namespace, socket)
  activeRegistries.get(namespace)?.attach(socket)

  const flush = () => {
    if (disposed) return
    const existing = activeRegistries.get(namespace)
    if (existing) {
      void existing.flushDirty()
      return
    }
    void dirtyDocIds(namespace, EDITOR_SCHEMA_VERSION).then(async (ids) => {
      if (disposed || ids.length === 0) return
      if (boundSockets.get(namespace) !== socket || !socket.connected) return
      const registry = await loadAccountDocSessions(namespace)
      if (disposed || boundSockets.get(namespace) !== socket || !socket.connected) return
      void registry.flushDirty()
    }).catch(() => undefined)
  }

  socket.on('connect', flush)
  const appState = AppState.addEventListener('change', (state) => {
    if (state === 'active' && socket.connected) flush()
    else if (state === 'background') {
      void activeRegistries.get(namespace)?.flushOpen().catch(() => undefined)
    }
  })
  if (socket.connected) flush()
  return () => {
    disposed = true
    socket.off('connect', flush)
    appState.remove()
    if (boundSockets.get(namespace) === socket) boundSockets.delete(namespace)
    activeRegistries.get(namespace)?.attach(null)
  }
}

/** Signs an account out of its documents without loading Yjs if no sessions were created. */
export async function closeDocSessions(namespace: string): Promise<void> {
  boundSockets.delete(namespace)
  const existed = activeRegistries.delete(namespace)
  if (!existed || !sessionsModule) return
  await sessionsModule.closeDocSessions(namespace)
}
