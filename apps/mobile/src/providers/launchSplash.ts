/**
 * When the launch splash may hide. On Android a signed-in launch holds it until the chat screen
 * has laid out with the account's cached models and chats, so the first frame is the real one
 * rather than placeholders that swap in a moment later. That hold is bounded by
 * LAUNCH_CONTENT_WAIT_MS, so a screen that never reports in cannot keep the splash up.
 */
export const LAUNCH_CONTENT_WAIT_MS = 1_500

let contentReady = false
const listeners = new Set<() => void>()

/** The chat screen calls this once it has laid out with the signed-in account's cached data. */
export function markLaunchContentReady(): void {
  if (contentReady) return
  contentReady = true
  for (const listener of listeners) listener()
}

export function launchContentReady(): boolean {
  return contentReady
}

export function subscribeLaunchContent(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export type LaunchSplashStep = 'wait' | 'hold' | 'hide'

/** 'hold' hides the splash once content is ready, or after LAUNCH_CONTENT_WAIT_MS at the latest. */
export function launchSplashStep(input: {
  platform: string
  sessionStatus: string
  preferencesHydrated: boolean
  contentReady: boolean
}): LaunchSplashStep {
  if (input.sessionStatus === 'hydrating' || !input.preferencesHydrated) return 'wait'
  if (input.platform === 'android' && input.sessionStatus === 'authenticated' && !input.contentReady) return 'hold'
  return 'hide'
}
