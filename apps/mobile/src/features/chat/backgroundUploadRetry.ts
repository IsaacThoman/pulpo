import { AppState, Platform } from 'react-native'

type AppStateSource = {
  readonly currentState: string | null
  addEventListener(event: 'change', listener: (state: string) => void): { remove(): void }
}

/**
 * Android freezes a backgrounded app, so an upload in flight when the user switches away comes
 * back stalled or disconnected even on a good connection. Such an upload is sent once more when
 * the app is in the foreground again, instead of failing until the user taps retry.
 *
 * Only uploads started from the open app qualify: the assistant's headless uploads never see a
 * foreground to wait for.
 */
export async function retryUploadInterruptedInBackground<T>(
  upload: () => Promise<T>,
  isInterrupted: (error: unknown) => boolean,
  appState: AppStateSource = AppState,
): Promise<T> {
  if (Platform.OS !== 'android' || appState.currentState !== 'active') return upload()
  let leftForeground = false
  let foregrounded: (() => void) | undefined
  const subscription = appState.addEventListener('change', (state) => {
    if (state === 'active') foregrounded?.()
    else leftForeground = true
  })
  try {
    try {
      return await upload()
    } catch (error) {
      if (!leftForeground || !isInterrupted(error)) throw error
    }
    if (appState.currentState !== 'active') await new Promise<void>((resolve) => { foregrounded = resolve })
    return await upload()
  } finally {
    subscription.remove()
  }
}
