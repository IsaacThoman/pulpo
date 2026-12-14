import { applyAwarenessUpdate, Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { base64ToBytes, bytesToBase64 } from '../src/features/files/editor/base64'
import { EDITOR_PROTOCOL_VERSION, type EditorMessage, type EditorTheme, type HostMessage, type Init, type KindState } from '../src/features/files/editor/protocol'

declare global {
  interface Window {
    webkit?: { messageHandlers?: { pulpoEditor?: { postMessage(message: string): void } } }
    pulpoEditorAndroid?: { postMessage(message: string): void }
    pulpoEditor: { receive(message: string): void }
  }
}

/** Updates from the app; never sent back to it. */
const HOST = 'host'
const REMOTE = 'remote'

function post(message: EditorMessage): void {
  const data = JSON.stringify(message)
  if (window.webkit?.messageHandlers?.pulpoEditor) window.webkit.messageHandlers.pulpoEditor.postMessage(data)
  else window.pulpoEditorAndroid?.postMessage(data)
}

export const root = document.getElementById('editor')!

function applyTheme(theme: EditorTheme): void {
  const style = document.documentElement.style
  style.setProperty('--background', theme.background)
  style.setProperty('--foreground', theme.foreground)
  style.setProperty('--muted', theme.muted)
  style.setProperty('--muted-foreground', theme.mutedForeground)
  style.setProperty('--border', theme.border)
  style.setProperty('--primary', theme.primary)
  style.setProperty('--code', theme.code)
  style.setProperty('--code-foreground', theme.codeForeground)
  style.setProperty('--font-size', `${theme.fontSize}px`)
  style.setProperty('--bottom-padding', `${theme.bottomPadding}px`)
  document.documentElement.classList.toggle('dark', theme.dark)
  document.documentElement.style.colorScheme = theme.dark ? 'dark' : 'light'
}

type PageMessage = Exclude<HostMessage, { type: 'init' | 'initChunk' | 'assetResponse' | 'update' | 'sync' | 'awareness' }>
export interface Surface {
  receive(message: PageMessage): void
  destroy(): void
  flush?(): void
}

export interface Replica {
  init: Init
  doc: Y.Doc
  awareness: Awareness
  asset(sha256: string): Promise<string>
  state(state: KindState, focused: boolean): void
  notice(message: string): void
  post: typeof post
}

// WebKit custom schemes may not expose secure-context-only randomUUID.
if (!crypto.randomUUID) {
  crypto.randomUUID = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (key) => {
    const n = crypto.getRandomValues(new Uint8Array(1))[0]! & 15
    return (key === 'x' ? n : (n & 3) | 8).toString(16)
  }) as ReturnType<Crypto['randomUUID']>
}

export function runPage(kind: Init['kind'], schemaVersion: number, mount: (replica: Replica) => Surface) {
  let pending: { init: Init; parts: string[] } | undefined
  let open: (Replica & { surface: Surface }) | undefined
  const assets = new Map<string, { promise: Promise<string>; resolve: (url: string) => void; reject: () => void; parts: string[] }>()
  const error = (reason: unknown) => post({ type: 'error', session: open?.init.session ?? null, message: String(reason) })
  function start(init: Init) {
    open?.surface.destroy()
    open?.awareness.destroy()
    open?.doc.destroy()
    open = undefined
    assets.clear()
    root.replaceChildren()
    applyTheme(init.theme)
    const { session } = init
    const doc = new Y.Doc()
    Y.applyUpdate(doc, base64ToBytes(init.update), HOST)
    init.update = ''
    const awareness = new Awareness(doc)
    if (init.awareness) applyAwarenessUpdate(awareness, base64ToBytes(init.awareness), REMOTE)
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== HOST && init.editable) post({ type: 'update', session, update: bytesToBase64(update) })
    })
    awareness.on('update', ({ added, updated }: { added: number[]; updated: number[] }, origin: unknown) => {
      if (origin === REMOTE || ![...added, ...updated].includes(doc.clientID)) return
      post({ type: 'cursor', session, cursor: awareness.getLocalState()?.cursor ?? null })
    })
    let previous = ''
    const replica: Replica = {
      init, doc, awareness, post,
      notice: (message) => post({ type: 'notice', session, message }),
      state(state, focused) {
        const key = JSON.stringify([state, focused])
        if (key !== previous) post({ type: 'state', session, state, focused })
        previous = key
      },
      asset(sha256) {
        if (!/^[a-f0-9]{64}$/.test(sha256)) return Promise.reject(new Error('Invalid image'))
        const existing = assets.get(sha256)
        if (existing) return existing.promise
        let receive!: (url: string) => void
        let fail!: () => void
        const promise = new Promise<string>((resolve, reject) => {
          receive = resolve
          fail = () => reject(new Error('Image unavailable'))
          queueMicrotask(() => {
            if (open?.doc !== doc) return
            post({ type: 'assetRequest', session, sha256 })
          })
        })
        assets.set(sha256, { promise, resolve: receive, reject: fail, parts: [] })
        return promise
      },
    }
    open = { ...replica, surface: mount(replica) }
    post({ type: 'loaded', session })
    post({ type: 'sync', session, stateVector: bytesToBase64(Y.encodeStateVector(doc)) })
  }

  function receive(message: HostMessage) {
    if (message.type === 'init') {
      if (message.kind !== kind || message.session <= (pending?.init.session ?? open?.init.session ?? 0)) return
      pending = message.chunks ? { init: message, parts: [] } : undefined
      if (!pending) start(message)
      return
    }
    if (message.type === 'initChunk') {
      if (!pending || message.session !== pending.init.session || message.index !== pending.parts.length) return
      pending.parts.push(message.data)
      if (pending.parts.length === pending.init.chunks) {
        const { init, parts } = pending
        pending = undefined
        start({ ...init, update: parts.join('') })
      }
      return
    }
    if (pending && pending.init.session === message.session) {
      if (message.type === 'theme') pending.init.theme = message.theme
      if (message.type === 'editable') pending.init.editable = message.editable
      return
    }
    if (!open || message.session !== open.init.session) return
    const { doc, awareness, init, surface } = open
    switch (message.type) {
      case 'assetResponse': {
        const item = assets.get(message.sha256)
        if (!item) return
        if (!message.data) {
          assets.delete(message.sha256)
          item.reject()
          return
        }
        item.parts.push(message.data)
        if (message.done) item.resolve(item.parts.splice(0).join(''))
        return
      }
      case 'update': return Y.applyUpdate(doc, base64ToBytes(message.update), HOST)
      case 'awareness': return applyAwarenessUpdate(awareness, base64ToBytes(message.update), REMOTE)
      case 'sync':
        surface.flush?.()
        return post({ type: 'update', session: message.session, requestId: message.requestId, update: bytesToBase64(Y.encodeStateAsUpdate(doc, base64ToBytes(message.stateVector))) })
      case 'editable': init.editable = message.editable; break
      case 'theme': applyTheme(message.theme); break
    }
    if (message.type === 'command') {
      try { surface.receive(message) } catch { open.notice('This change could not be applied.') }
      return
    }
    surface.receive(message)
  }

  window.pulpoEditor = { receive: (data) => {
    try { receive(JSON.parse(data) as HostMessage) } catch (e) { error(e) }
  } }
  window.addEventListener('error', (event) => error(event.message))
  Object.assign(window, { pulpoEditorState: () => {
    open?.surface.flush?.()
    return open ? bytesToBase64(Y.encodeStateAsUpdate(open.doc)) : null
  } })
  post({ type: 'ready', kind, protocolVersion: EDITOR_PROTOCOL_VERSION, schemaVersion })
}
