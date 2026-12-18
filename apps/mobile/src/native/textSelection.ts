// Metro selects textSelection.android.ts on Android, where selectable message text keeps its
// selection, handles and toolbar until the app ends it.
export function clearNativeTextSelection(): void {}
export function clearNativeTextSelectionOutside(_x: number, _y: number): void {}
export function selectAllNativeText(_viewTag: number): void {}
export function onNativeSelectAllEnded(_listener: (viewTag: number) => void): () => void {
  return () => undefined
}
