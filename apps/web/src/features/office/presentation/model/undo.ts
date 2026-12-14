import * as Y from 'yjs'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import { deckRoots } from '@pulpo/office/presentation'
import { LOCAL_ORIGIN } from './ops'

/** Where the editor was when a change was made, so undo brings the view back to it. */
export interface UndoPlace {
  slideId: string | null
  selection: readonly string[]
}

/**
 * One undo history for the whole deck: slide and element edits (`LOCAL_ORIGIN`) and typing in
 * any text box or the notes (y-tiptap's origin). Peers' changes are never undone. Changes within
 * half a second merge into one step, as typing does in PowerPoint.
 */
export function createUndoManager(doc: Y.Doc, place: () => UndoPlace, restore: (place: UndoPlace) => void): Y.UndoManager {
  const roots = deckRoots(doc)
  const manager = new Y.UndoManager([roots.slides, roots.deck, roots.themes, roots.masters, roots.layouts], {
    trackedOrigins: new Set<unknown>([LOCAL_ORIGIN, ySyncPluginKey]),
    captureTimeout: 500,
  })
  // The place is taken as a change starts (the selection that was deleted, not the empty one after).
  let before: UndoPlace | null = null
  const onBefore = (transaction: Y.Transaction) => {
    if (manager.trackedOrigins.has(transaction.origin)) before = place()
  }
  doc.on('beforeTransaction', onBefore)
  manager.on('stack-item-added', (event: { stackItem: { meta: Map<string, unknown> }; type: 'undo' | 'redo' }) => {
    if (!event.stackItem.meta.has('place')) event.stackItem.meta.set('place', event.type === 'undo' && before ? before : place())
  })
  const destroy = manager.destroy.bind(manager)
  manager.destroy = () => {
    doc.off('beforeTransaction', onBefore)
    destroy()
  }
  manager.on('stack-item-popped', (event: { stackItem: { meta: Map<string, unknown> } }) => {
    const saved = event.stackItem.meta.get('place') as UndoPlace | undefined
    if (saved) restore(saved)
  })
  return manager
}
