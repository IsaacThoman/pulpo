import { requireOptionalNativeModule } from 'expo-modules-core'

interface TextSelectionModule {
  clearTextSelection(): Promise<void>
  selectAllText(viewTag: number): Promise<void>
}
const native = requireOptionalNativeModule<TextSelectionModule>('PulpoShortcuts')

/** Ends the selection in the focused message text, closing its toolbar and handles. */
export function clearNativeTextSelection(): void {
  void native?.clearTextSelection().catch(() => undefined)
}

/** Selects all of the first selectable text inside the view, with handles and the selection toolbar. */
export function selectAllNativeText(viewTag: number): void {
  void native?.selectAllText(viewTag).catch(() => undefined)
}
