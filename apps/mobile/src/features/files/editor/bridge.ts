import type { DocKind, FileExportFormat } from '@pulpo/contracts/doc-kinds'
import { foreignRootNames } from '@pulpo/office/kinds'
import { encodeAwarenessUpdate, type Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import { base64ToBytes, bytesToBase64 } from './base64'
import {
  EDITOR_PROTOCOL_VERSION, CHUNK_SIZE, type KindState, type CommandArgs,
  parseEditorMessage,
  type ActiveSuggestion,
  type EditorMessage,
  type EditorTheme,
  type HostMessage,
  type ReviewAction,
} from './protocol'

/**
 * The origin of edits arriving from one editor page. Each bridge has its own, so edits from one
 * page still reach another page open on the same document; stores and providers treat any of them
 * as local edits.
 */
export interface EditorOrigin {
  readonly editor: true
}

export interface EditorBridgeState {
  /** The editor has loaded the current session's document. */
  loaded: boolean
  formatting: KindState | null
  thumbnails?: Record<string, string>
  error?: string
  focused: boolean
  suggestions: { count: number; index: number | null; active: ActiveSuggestion | null }
  /** The editor's page reported a protocol or schema this app cannot use. */
  incompatible: boolean
}

export interface EditorBridgeOptions {
  kind: DocKind
  asset?: (sha256: string) => Promise<string>
  onNotice?: (message: string) => void
  doc: Y.Doc
  awareness: Awareness
  /** Sends a message into the web view. */
  send: (message: string) => void
  editable: boolean
  placeholder: string
  user: { name: string; color: string }
  theme: EditorTheme
  /** The schema version this app's provider joins with; the page must have been built for it. */
  schemaVersion: number
  onLink?: (href: string) => void
  /** The owner resolved suggestions in the editor; replies' change counts may be stale. */
  onResolved?: () => void
  onError?: (message: string) => void
}

const INITIAL_STATE: EditorBridgeState = {
  loaded: false,
  formatting: null,
  focused: false,
  suggestions: { count: 0, index: null, active: null },
  incompatible: false,
}

/**
 * Connects the app's copy of a document to the editor page: starts a session whenever the page
 * (re)loads, relays updates both ways, carries cursors in and out of awareness, and exposes what
 * the editor reports for the native toolbar and review bar.
 */
export class EditorBridge {
  private session = 0
  private state: EditorBridgeState = INITIAL_STATE
  private readonly listeners = new Set<() => void>()
  private readonly requests = new Map<string, { resolve: (markdown: string) => void; reject: (error: Error) => void }>()
  // Messages travel in order. Drain edits queued before the page confirms read-only mode.
  private awaitingReadOnly = false
  private destroyed = false
  private options: EditorBridgeOptions
  /** Applies this page's edits, which are never sent back to it. */
  readonly origin: EditorOrigin = { editor: true }

  constructor(options: EditorBridgeOptions) {
    this.options = options
    options.doc.on('update', this.onDocUpdate)
    options.awareness.on('update', this.onAwarenessUpdate)
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly getState = (): EditorBridgeState => this.state

  /** Handles a message the page posted. */
  receive(data: string): void {
    if (this.destroyed) return
    const message = parseEditorMessage(data)
    if (!message) return
    if (message.type === 'ready') {
      this.start(message)
      return
    }
    if (message.type === 'error') {
      if (message.session !== null && message.session !== this.session) return
      this.fail(message.message)
      return
    }
    if (!this.session || message.session !== this.session || this.state.incompatible) return
    this.handle(message)
  }

  fail(message: string): void {
    if (this.destroyed) return
    this.setState({ ...this.state, error: message })
    this.options.onError?.(message)
  }

  /** The page went away (its process ended, or it is reloading); a new `ready` starts over. */
  reset(): void {
    this.session += 1
    this.awaitingReadOnly = false
    this.rejectRequests(new Error('The editor reloaded'))
    this.setState({ ...INITIAL_STATE, incompatible: this.state.incompatible })
  }

  setEditable(editable: boolean): void {
    if (this.options.editable === editable) return
    this.awaitingReadOnly = !editable && this.state.formatting?.editable === true
    this.options = { ...this.options, editable }
    this.post({ type: 'editable', session: this.session, editable })
  }

  setTheme(theme: EditorTheme): void {
    this.options = { ...this.options, theme }
    this.post({ type: 'theme', session: this.session, theme })
  }

  format(command: string, href?: string): void {
    this.command(command, { value: href })
  }

  command(command: string, args?: CommandArgs): void {
    this.post({ type: 'command', session: this.session, command, args })
  }

  present(start?: string): void {
    this.post({ type: 'present', session: this.session, start })
  }

  presentEnd(): void {
    this.post({ type: 'presentEnd', session: this.session })
  }

  review(action: ReviewAction): void {
    this.post({ type: 'review', session: this.session, action })
  }

  focus(at?: 'start' | 'end'): void {
    this.post({ type: 'focus', session: this.session, at })
  }

  blur(): void {
    this.post({ type: 'blur', session: this.session })
  }

  /** The editor's Markdown (base view), which includes edits not yet synced. */
  exportMarkdown(timeoutMs = 10_000): Promise<string> {
    return this.exportText('md', timeoutMs)
  }

  exportText(format: FileExportFormat, timeoutMs = 10_000): Promise<string> {
    return this.request((requestId) => ({ type: 'export', session: this.session, requestId, format }), timeoutMs)
  }

  /** Include any changes still buffered by the grid before checking server sync for export. */
  async flush(): Promise<void> {
    await this.request((requestId) => ({
      type: 'sync', requestId, session: this.session, stateVector: bytesToBase64(Y.encodeStateVector(this.options.doc)),
    }), 10_000)
  }

  private request(message: (requestId: string) => HostMessage, timeoutMs: number): Promise<string> {
    if (!this.state.loaded) return Promise.reject(new Error('The editor has not loaded'))
    const requestId = `${this.session}:${Math.random().toString(36).slice(2)}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(requestId)
        reject(new Error('The editor did not answer'))
      }, timeoutMs)
      this.requests.set(requestId, {
        resolve: (markdown) => { clearTimeout(timer); resolve(markdown) },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      this.post(message(requestId))
    })
  }

  /** Merges the page's full state, e.g. pulled by the native host while it tears the view down. */
  mergeFinalState(update: string | null): void {
    if (!update || this.destroyed || (!this.options.editable && !this.awaitingReadOnly) || this.state.incompatible) return
    try {
      const bytes = base64ToBytes(update)
      if (!foreignRootNames(this.options.kind, bytes).length) Y.applyUpdate(this.options.doc, bytes, this.origin)
    } catch {
      this.options.onError?.('Invalid editor update')
    }
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.options.doc.off('update', this.onDocUpdate)
    this.options.awareness.off('update', this.onAwarenessUpdate)
    // This session's cursor leaves with its editor.
    if (this.options.awareness.getLocalState()) this.options.awareness.setLocalStateField('cursor', null)
    this.rejectRequests(new Error('The editor closed'))
    this.listeners.clear()
  }

  private start(message: Extract<EditorMessage, { type: 'ready' }>): void {
    if (message.kind !== this.options.kind || message.protocolVersion !== EDITOR_PROTOCOL_VERSION || message.schemaVersion !== this.options.schemaVersion) {
      this.setState({ ...INITIAL_STATE, incompatible: true })
      return
    }
    this.session += 1
    this.awaitingReadOnly = false
    this.rejectRequests(new Error('The editor reloaded'))
    this.setState(INITIAL_STATE)
    const { doc, awareness, editable, placeholder, user, theme } = this.options
    const others = this.otherClients()
    const update = bytesToBase64(Y.encodeStateAsUpdate(doc))
    const chunks = update.length > CHUNK_SIZE ? Math.ceil(update.length / CHUNK_SIZE) : undefined
    this.post({
      type: 'init',
      session: this.session,
      kind: this.options.kind,
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      update: chunks ? '' : update,
      chunks,
      editable,
      placeholder,
      user,
      theme,
      awareness: others.length ? bytesToBase64(encodeAwarenessUpdate(awareness, others)) : undefined,
    })
    for (let index = 0; index < (chunks ?? 0); index++) {
      this.post({ type: 'initChunk', session: this.session, index, data: update.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE) })
    }
  }

  private async asset(session: number, sha256: string) {
    if (!/^[a-f0-9]{64}$/.test(sha256) || this.options.kind === 'markdown') return
    const data = await this.options.asset?.(sha256).catch(() => null)
    if (this.destroyed || session !== this.session) return
    if (!data) return this.post({ type: 'assetResponse', session, sha256, data: null, done: true })
    for (let i = 0; i < data.length; i += CHUNK_SIZE) {
      this.post({ type: 'assetResponse', session, sha256, data: data.slice(i, i + CHUNK_SIZE), done: i + CHUNK_SIZE >= data.length })
    }
  }

  private handle(message: Exclude<EditorMessage, { type: 'ready' | 'error' }>): void {
    switch (message.type) {
      case 'loaded':
        // Changes between `init` and now reach the editor through the `sync` it sends next.
        this.setState({ ...this.state, loaded: true })
        break
      case 'update':
        this.mergeFinalState(message.update)
        if (message.requestId) {
          this.requests.get(message.requestId)?.resolve('')
          this.requests.delete(message.requestId)
        }
        break
      case 'sync':
        try {
          this.sendUpdate(Y.encodeStateAsUpdate(this.options.doc, base64ToBytes(message.stateVector)))
        } catch {
          this.options.onError?.('Invalid editor state vector')
        }
        break
      case 'state':
        if (message.state.kind !== this.options.kind) break
        if (!message.state.editable) this.awaitingReadOnly = false
        this.setState({ ...this.state, formatting: message.state, focused: message.focused })
        break
      case 'thumbnail':
        if (this.options.kind === 'presentation' && message.uri.startsWith('data:image/jpeg;base64,'))
          this.setState({ ...this.state, thumbnails: { ...this.state.thumbnails, [message.id]: message.uri } })
        break
      case 'assetRequest':
        void this.asset(message.session, message.sha256)
        break
      case 'notice':
        this.options.onNotice?.(message.message)
        break
      case 'presentEnd':
        if (this.state.formatting?.kind === 'presentation') this.setState({ ...this.state, formatting: { ...this.state.formatting, presenting: false } })
        break
      case 'suggestions':
        this.setState({ ...this.state, suggestions: { count: message.count, index: message.index, active: message.active } })
        break
      case 'cursor':
        this.options.awareness.setLocalStateField('cursor', message.cursor)
        break
      case 'resolved':
        this.options.onResolved?.()
        break
      case 'link':
        this.options.onLink?.(message.href)
        break
      case 'export': {
        const pending = this.requests.get(message.requestId)
        this.requests.delete(message.requestId)
        if (message.data === null) pending?.reject(new Error(message.error ?? 'The editor could not export'))
        else pending?.resolve(message.data)
        break
      }
    }
  }

  private otherClients(): number[] {
    return [...this.options.awareness.getStates().keys()].filter((clientId) => clientId !== this.options.doc.clientID)
  }

  private readonly onDocUpdate = (update: Uint8Array, origin: unknown) => {
    // The page already has its own edits.
    if (origin === this.origin || !this.state.loaded) return
    this.sendUpdate(update)
  }

  private sendUpdate(bytes: Uint8Array): void {
    const update = bytesToBase64(bytes)
    const session = this.session
    if (update.length <= CHUNK_SIZE) return this.post({ type: 'update', session, update })
    const chunks = Math.ceil(update.length / CHUNK_SIZE)
    for (let index = 0; index < chunks; index++) {
      this.post({ type: 'updateChunk', session, index, chunks, data: update.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE) })
    }
  }

  private readonly onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }) => {
    if (!this.state.loaded) return
    const own = this.options.doc.clientID
    const changed = [...added, ...updated, ...removed].filter((clientId) => clientId !== own)
    if (changed.length) this.post({ type: 'awareness', session: this.session, update: bytesToBase64(encodeAwarenessUpdate(this.options.awareness, changed)) })
  }

  private post(message: HostMessage): void {
    if (this.destroyed || this.session === 0) return
    this.options.send(JSON.stringify(message))
  }

  private rejectRequests(error: Error): void {
    for (const pending of this.requests.values()) pending.reject(error)
    this.requests.clear()
  }

  private setState(next: EditorBridgeState): void {
    this.state = next
    for (const listener of this.listeners) listener()
  }
}
