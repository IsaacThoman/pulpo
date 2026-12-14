import { useSyncExternalStore } from 'react'
import { clearNativeTextSelection, selectAllNativeText } from '../../native/textSelection'

let selectingMessageId: string | null = null
const listeners = new Set<() => void>()

function setSelectingMessage(messageId: string | null) {
  if (selectingMessageId === messageId) return
  selectingMessageId = messageId
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/**
 * Ends any text selection in the chat, as Android does when the user touches elsewhere: its toolbar
 * and handles never stay over the drawer, another screen or a scrolled transcript.
 */
export function clearTextSelection(): void {
  clearNativeTextSelection()
  setSelectingMessage(null)
}

/**
 * Selects a sent message's text where it is. Its bubble keeps its long-press menu, so the text is
 * selectable only from Select text until the selection ends.
 */
export function selectMessageTextInPlace(messageId: string, viewTag: number | null): void {
  if (viewTag === null) return
  setSelectingMessage(messageId)
  selectAllNativeText(viewTag)
}

/** Whether the message's text is selected in place, so it is selectable and its menu waits. */
export function useSelectingMessageText(messageId: string): boolean {
  return useSyncExternalStore(subscribe, () => selectingMessageId === messageId, () => false)
}
