import { useSyncExternalStore } from 'react'
import { clearNativeTextSelection, clearNativeTextSelectionOutside, onNativeSelectAllEnded, selectAllNativeText } from '../../native/textSelection'

let selectingMessageId: string | null = null
let selectingViewTag: number | null = null
let followingNativeSelection = false
const listeners = new Set<() => void>()

function setSelectingMessage(messageId: string | null, viewTag: number | null = null) {
  selectingViewTag = viewTag
  if (selectingMessageId === messageId) return
  selectingMessageId = messageId
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Ends any text selection in the chat, as Android does when the user moves elsewhere: its toolbar
 * and handles never stay over the drawer, another screen or a scrolled transcript.
 */
export function clearTextSelection(): void {
  clearNativeTextSelection()
  setSelectingMessage(null)
}

/**
 * A touch in the chat at (`x`, `y`) in the app's root view ends a selection it does not land on. A
 * touch on the selected text belongs to the selection, which it can adjust or end itself; a sent
 * message selected in place stays selectable until its selection has ended.
 */
export function endTextSelectionForTouch(x: number, y: number): void {
  clearNativeTextSelectionOutside(x, y)
}

/**
 * Selects a sent message's text where it is. Its bubble keeps its long-press menu, so the text is
 * selectable only from Select text until the selection ends.
 */
export function selectMessageTextInPlace(messageId: string, viewTag: number | null): void {
  if (viewTag === null) return
  if (!followingNativeSelection) {
    followingNativeSelection = true
    onNativeSelectAllEnded((endedTag) => { if (endedTag === selectingViewTag) setSelectingMessage(null) })
  }
  setSelectingMessage(messageId, viewTag)
  selectAllNativeText(viewTag)
}

/** Whether the message's text is selected in place, so it is selectable and its menu waits. */
export function useSelectingMessageText(messageId: string): boolean {
  return useSyncExternalStore(subscribe, () => selectingMessageId === messageId, () => false)
}
