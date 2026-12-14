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

type PageMessage = Exclude<HostMessage, { type: 'init' | 'initChunk' | 'assetResponse' | 'update' | 'updateChunk' | 'sync' | 'awareness' }>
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
  assetUrl(sha256: string): string | null
  lookupAsset(url: string): { sha256: string; mimeType: string } | null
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

interface PendingAsset {
  promise: Promise<string>
  resolve(url: string): void
  reject(): void
  parts: BlobPart[]
  tail: string
  mimeType?: string
  url?: string
}

// Decode each bridge chunk immediately, keeping at most three base64 characters for the next.
function appendAsset(item: PendingAsset, data: string, done: boolean) {
  if (!item.mimeType) {
    const header = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(data)
    if (!header) throw new Error('Invalid image')
    item.mimeType = header[1]
    data = data.slice(header[0].length)
  }
  const encoded = item.tail + data
  const end = done ? encoded.length : encoded.length - encoded.length % 4
  item.parts.push(base64ToBytes(encoded.slice(0, end)))
  item.tail = encoded.slice(end)
  if (done) {
    item.url = URL.createObjectURL(new Blob(item.parts, { type: item.mimeType }))
    item.parts = []
    item.resolve(item.url)
  }
}

export function runPage(kind: Init['kind'], schemaVersion: number, mount: (replica: Replica) => Surface) {
  let pending: { init: Init; parts: string[] } | undefined
  let open: (Replica & { surface: Surface }) | undefined
  let updateParts: string[] = []
  const assets = new Map<string, PendingAsset>()
  const error = (reason: unknown) => post({ type: 'error', session: open?.init.session ?? null, message: String(reason) })
  function destroy() {
    open?.surface.destroy()
    open?.awareness.destroy()
    open?.doc.destroy()
    open = undefined
    updateParts = []
    for (const item of assets.values()) {
      if (item.url) URL.revokeObjectURL(item.url)
      else item.reject()
    }
    assets.clear()
  }
  function start(init: Init) {
    destroy()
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
      assetUrl: (sha256) => assets.get(sha256)?.url ?? null,
      lookupAsset(url) {
        for (const [sha256, item] of assets) {
          if (item.url === url && item.mimeType) return { sha256, mimeType: item.mimeType }
        }
        return null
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
        assets.set(sha256, { promise, resolve: receive, reject: fail, parts: [], tail: '' })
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
        if (!item || item.url) return
        try {
          if (!message.data) throw new Error('Missing image')
          appendAsset(item, message.data, message.done)
        } catch {
          assets.delete(message.sha256)
          item.reject()
        }
        return
      }
      case 'updateChunk': {
        if (message.index === 0) updateParts = []
        if (message.index !== updateParts.length) return
        updateParts.push(message.data)
        if (updateParts.length === message.chunks) {
          const update = updateParts.join('')
          updateParts = []
          Y.applyUpdate(doc, base64ToBytes(update), HOST)
        }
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
      if (message.command === 'fontSize' || message.command === 'spacing' || message.command === 'zoom') {
        const value = Number(message.args?.value)
        if (!Number.isFinite(value) || value <= 0) return
      }
      try { surface.receive(message) } catch { open.notice('This change could not be applied.') }
      return
    }
    surface.receive(message)
  }

  window.pulpoEditor = { receive: (data) => {
    try { receive(JSON.parse(data) as HostMessage) } catch (e) { error(e) }
  } }
  window.addEventListener('pagehide', (event) => { if (!event.persisted) destroy() })
  window.addEventListener('unhandledrejection', (event) => error(event.reason))
  window.addEventListener('error', (event) => error(event.message))
  Object.assign(window, { pulpoEditorState: () => {
    open?.surface.flush?.()
    return open ? bytesToBase64(Y.encodeStateAsUpdate(open.doc)) : null
  } })
  post({ type: 'ready', kind, protocolVersion: EDITOR_PROTOCOL_VERSION, schemaVersion })
}
