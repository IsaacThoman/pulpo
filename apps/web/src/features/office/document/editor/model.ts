import * as Y from 'yjs'
import {
  DOCUMENT_ROOTS,
  readCommentThreads,
  readDocumentSettings,
  readLists,
  readSectionRecords,
  readStyleSheet,
  type CommentThread,
  type DocumentSettings,
  type ListDefinition,
  type SectionPatch,
  type StyleSheet,
} from '@pulpo/office/document'

/**
 * Origin of the editor's own changes to the document's side maps (styles, lists, sections,
 * settings). The editor's undo manager tracks it next to the ProseMirror binding's, so "Restart
 * numbering" or a page setup change is undone with the typing around it.
 */
export const LOCAL_ORIGIN = Symbol('pulpo-document-local')

/** Everything outside the body fragment the editor renders from. */
export interface DocumentModelSnapshot {
  styles: StyleSheet
  lists: Readonly<Record<string, ListDefinition>>
  sections: Readonly<Record<string, SectionPatch>>
  settings: DocumentSettings
  comments: readonly CommentThread[]
  /** Bumped on every change, for cheap equality checks. */
  version: number
}

type Part = 'styles' | 'lists' | 'sections' | 'settings' | 'comments'

function read(doc: Y.Doc, version: number): DocumentModelSnapshot {
  return {
    styles: readStyleSheet(doc),
    lists: readLists(doc),
    sections: readSectionRecords(doc),
    settings: readDocumentSettings(doc),
    comments: readCommentThreads(doc),
    version,
  }
}

/**
 * The side maps of a document as one snapshot that changes identity when they change: React
 * subscribes with `useSyncExternalStore`, editor plugins read `getSnapshot()` and redraw when it
 * moves on. Only the parts that changed are read again.
 */
export class DocumentModelStore {
  private snapshot: DocumentModelSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly dirty = new Set<Part>()
  private scheduled = false
  private readonly cleanups: Array<() => void> = []
  private readonly doc: Y.Doc

  constructor(doc: Y.Doc) {
    this.doc = doc
    this.snapshot = read(doc, 0)
    const watch = (root: string, part: Part) => {
      const map = doc.getMap<unknown>(root)
      const observer = () => this.invalidate(part)
      map.observeDeep(observer)
      this.cleanups.push(() => map.unobserveDeep(observer))
    }
    watch(DOCUMENT_ROOTS.styles, 'styles')
    watch(DOCUMENT_ROOTS.lists, 'lists')
    watch(DOCUMENT_ROOTS.sections, 'sections')
    watch(DOCUMENT_ROOTS.meta, 'settings')
    watch(DOCUMENT_ROOTS.comments, 'comments')
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): DocumentModelSnapshot => {
    if (this.dirty.size) this.flush()
    return this.snapshot
  }

  private invalidate(part: Part): void {
    this.dirty.add(part)
    if (this.scheduled) return
    this.scheduled = true
    // One notification for a transaction that touches several maps. A `getSnapshot` before
    // then may already have read the change; listeners still hear about it.
    queueMicrotask(() => {
      this.scheduled = false
      if (this.dirty.size) this.flush()
      for (const listener of this.listeners) listener()
    })
  }

  private flush(): void {
    const next = { ...this.snapshot, version: this.snapshot.version + 1 }
    for (const part of this.dirty) {
      switch (part) {
        case 'styles': next.styles = readStyleSheet(this.doc); break
        case 'lists': next.lists = readLists(this.doc); break
        case 'sections': next.sections = readSectionRecords(this.doc); break
        case 'settings': next.settings = readDocumentSettings(this.doc); break
        case 'comments': next.comments = readCommentThreads(this.doc); break
      }
    }
    this.dirty.clear()
    this.snapshot = next
  }

  destroy(): void {
    for (const cleanup of this.cleanups) cleanup()
    this.listeners.clear()
  }
}

/** Runs side-map changes as one local, undoable transaction. */
export function transactLocal(doc: Y.Doc, change: () => void): void {
  doc.transact(change, LOCAL_ORIGIN)
}

/** A fresh id for comments, notes, lists, sections, and header/footer bodies. */
export function newId(): string {
  return crypto.randomUUID()
}

/**
 * A paragraph id in Word's `w14:paraId` form: eight hex digits below 0x80000000, so exports can
 * write it unchanged and agent diffs can match paragraphs by it.
 */
export function newBlockId(): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0]! & 0x7fffffff
  return Math.max(1, value).toString(16).toUpperCase().padStart(8, '0')
}
