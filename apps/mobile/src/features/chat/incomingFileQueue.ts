import type { ImportedFile } from '../../../modules/pulpo-file-import'
import { createOperationQueue } from '../../data/operationQueue'

export interface IncomingFile {
  id: string
  source: string
  namespace: string | null
  file?: ImportedFile
  /** Text another app shared (Android); it joins the draft instead of becoming an attachment. */
  text?: string
  error?: string
}

/** Owns files, and text shared along with them, until a hydrated composer durably accepts them. */
export class IncomingFileQueue {
  private items: IncomingFile[] = []
  private listeners = new Set<() => void>()
  private identity: string | null | undefined
  /** Identifies the current account lifetime; leaving a signed-in account replaces it. */
  private sessionScope: { namespace: string | null } = { namespace: null }
  private loading?: Promise<void>
  private write = createOperationQueue()

  constructor(private deps: {
    uuid: () => string
    load: () => Promise<IncomingFile[]>
    save: (items: IncomingFile[]) => Promise<void>
    copy: (source: string) => Promise<ImportedFile>
    release: (file: ImportedFile) => void
  }) {}

  getSnapshot = () => this.items
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private publish() { for (const listener of this.listeners) listener() }
  private persist() {
    // Read at execution time: a slower disk write must not resurrect consumed entries.
    return this.write(() => this.deps.save(this.items.filter((item) => item.file || item.error || item.text !== undefined)))
  }
  hydrate() {
    this.loading ??= this.deps.load().then((items) => {
      this.items = items
      this.reconcileIdentity()
      this.publish()
    }).catch((error) => {
      this.loading = undefined
      throw error
    })
    return this.loading
  }
  private reconcileIdentity() {
    const identity = this.identity
    if (identity === undefined) return
    this.items = this.items.flatMap((item) => {
      if (item.namespace && item.namespace !== identity) {
        if (item.file) this.deps.release(item.file)
        return []
      }
      return [{ ...item, namespace: item.namespace ?? identity }]
    })
  }
  /** Captures the active account scope so a multi-item share cannot spill into another account. */
  captureScope(): object { return this.sessionScope }
  async setIdentity(namespace: string | null | undefined) {
    if (this.identity && namespace !== this.identity) {
      this.sessionScope = { namespace: namespace ?? null }
    } else if (namespace && !this.sessionScope.namespace) {
      this.sessionScope.namespace = namespace
    }
    this.identity = namespace
    this.reconcileIdentity()
    this.publish()
    await this.hydrate()
    this.reconcileIdentity()
    this.publish()
    await this.persist()
  }
  async enqueue(source: string, scope: object = this.sessionScope) {
    await this.hydrate()
    if (scope !== this.sessionScope) return
    if (this.items.some((item) => item.source === source)) return
    const id = this.deps.uuid()
    this.items = [...this.items, { id, source, namespace: this.identity ?? null }]
    this.publish()
    let file: ImportedFile | undefined
    let error: string | undefined
    try { file = await this.deps.copy(source) }
    catch (cause) { error = cause instanceof Error ? cause.message : 'The file could not be imported.' }
    if (scope !== this.sessionScope || !this.items.some((item) => item.id === id)) {
      if (file) this.deps.release(file)
      return
    }
    this.items = this.items.map((item) => item.id === id ? { ...item, file, error } : item)
    try { await this.persist() }
    catch (cause) {
      this.items = this.items.filter((item) => item.id !== id)
      if (file) this.deps.release(file)
      this.publish()
      throw cause
    }
    this.publish()
  }
  /** Shared text waits for the composer as a file does, through startup and sign-in. */
  async enqueueText(text: string, scope: object = this.sessionScope) {
    await this.hydrate()
    if (scope !== this.sessionScope) return
    const id = this.deps.uuid()
    this.items = [...this.items, { id, source: `text:${id}`, namespace: this.identity ?? null, text }]
    try { await this.persist() }
    catch (cause) {
      this.items = this.items.filter((item) => item.id !== id)
      throw cause
    }
    this.publish()
  }
  /** Call only after saving the destination draft. Rejected files are released. */
  async finish(id: string, accepted: boolean) {
    const item = this.items.find((candidate) => candidate.id === id)
    this.items = this.items.filter((candidate) => candidate.id !== id)
    await this.persist()
    if (!accepted && item?.file) this.deps.release(item.file)
    this.publish()
  }
}
