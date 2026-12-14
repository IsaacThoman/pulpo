import { requireOptionalNativeModule } from 'expo-modules-core'

interface TextSelectionModule {
  clearTextSelection(): Promise<void>
  clearTextSelectionOutside(x: number, y: number): Promise<void>
  selectAllText(viewTag: number): Promise<void>
  addListener(event: 'textSelectionEnd', listener: (event: { viewTag: number }) => void): { remove(): void }
}
const native = requireOptionalNativeModule<TextSelectionModule>('PulpoShortcuts')

/** Ends the selection in the focused message text, closing its toolbar and handles. */
export function clearNativeTextSelection(): void {
  void native?.clearTextSelection().catch(() => undefined)
}

/**
 * Ends the selection for a touch at (`x`, `y`) in the app's root view, unless the touch is on the
 * selected text. Focus goes back to the text field that had it before the selection.
 */
export function clearNativeTextSelectionOutside(x: number, y: number): void {
  void native?.clearTextSelectionOutside(x, y).catch(() => undefined)
}

/** Selects all of the first selectable text inside the view, with handles and the selection toolbar. */
export function selectAllNativeText(viewTag: number): void {
  void native?.selectAllText(viewTag).catch(() => undefined)
}

/** Calls `listener` with the view tag given to `selectAllNativeText` once that selection ends. */
export function onNativeSelectAllEnded(listener: (viewTag: number) => void): () => void {
  const subscription = native?.addListener('textSelectionEnd', ({ viewTag }) => listener(viewTag))
  return () => subscription?.remove()
}
