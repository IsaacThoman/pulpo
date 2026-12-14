import { requireOptionalNativeModule } from 'expo-modules-core'
import { parseLauncherShortcutURL, type ShortcutDestination } from './links'

interface LauncherShortcutsModule {
  takePendingNavigation(): string[]
  addListener(event: 'navigation', listener: () => void): { remove(): void }
}
const native = requireOptionalNativeModule<LauncherShortcutsModule>('PulpoShortcuts')

/**
 * New chat and Temporary chat from the launcher's app shortcuts. The native side queues each tap
 * once, including one that starts the app, so a request is never repeated when the activity returns.
 */
export function listenForLauncherShortcuts(deliver: (destination: ShortcutDestination) => void): () => void {
  if (!native) return () => undefined
  const drain = () => {
    for (const url of native.takePendingNavigation()) {
      const destination = parseLauncherShortcutURL(url)
      if (destination) deliver(destination)
    }
  }
  // Subscribe before draining: a tap during startup cannot fall into a gap.
  const subscription = native.addListener('navigation', drain)
  drain()
  return () => subscription.remove()
}
