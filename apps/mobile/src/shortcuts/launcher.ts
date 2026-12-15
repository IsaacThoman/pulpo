import type { ShortcutDestination } from './links'

// Metro selects launcher.android.ts on Android. Only Android's launcher has app shortcuts
// (long-press the app icon); iOS and JS-only tests have nothing to listen to.
export function listenForLauncherShortcuts(_deliver: (destination: ShortcutDestination) => void): () => void { return () => undefined }
