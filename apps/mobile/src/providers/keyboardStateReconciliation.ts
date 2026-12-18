import type { AppStateStatus } from 'react-native'

type Subscription = { remove: () => void }

type KeyboardStateReconciliationDependencies = {
  addAppStateChangeListener: (listener: (state: AppStateStatus) => void) => Subscription
  addKeyboardDidHideListener: (listener: () => void) => Subscription
  /** Omitted where the keyboard library already ends its own show animation on the right height. */
  addKeyboardDidShowListener?: (listener: (height: number) => void) => Subscription
  getKeyboardHeight: () => number | null
  isKeyboardVisible: () => boolean
  reset: () => void
  syncVisible: (height: number) => void
}

/**
 * React Native measures the Android keyboard from the top of the navigation bar, while
 * keyboard-controller's edge-to-edge height (which the composer follows) starts at the bottom of
 * the screen. Converts the former to the latter.
 */
export function edgeToEdgeKeyboardHeight(reactNativeHeight: number | null | undefined, navigationBarInset: number): number | null {
  if (!reactNativeHeight || reactNativeHeight <= 0) return null
  return reactNativeHeight + navigationBarInset
}

export function startKeyboardStateReconciliation({
  addAppStateChangeListener,
  addKeyboardDidHideListener,
  addKeyboardDidShowListener,
  getKeyboardHeight,
  isKeyboardVisible,
  reset,
  syncVisible,
}: KeyboardStateReconciliationDependencies) {
  const reconcile = () => {
    if (!isKeyboardVisible()) {
      reset()
      return
    }

    const height = getKeyboardHeight()
    if (height && height > 0) syncVisible(height)
  }

  const keyboardHideSubscription = addKeyboardDidHideListener(reset)
  const keyboardShowSubscription = addKeyboardDidShowListener?.((height) => {
    if (height > 0) syncVisible(height)
  })
  const appStateSubscription = addAppStateChangeListener((state) => {
    if (state === 'active') reconcile()
  })

  reconcile()

  return () => {
    keyboardHideSubscription.remove()
    keyboardShowSubscription?.remove()
    appStateSubscription.remove()
  }
}
