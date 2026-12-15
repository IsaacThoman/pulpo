import { listenForShortcutLinks } from '../shortcuts/inbox'
import { listenForFilesLinks } from '../features/files/links'
import { listenForAssistantLinks } from '../features/assistant/links'
import { MaterialOverlays } from '../platform/MaterialUI'
import { SnackbarHost } from '../platform/SnackbarHost'
import { setNavigationBarTheme } from '../../modules/pulpo-device-tools'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { AppState, Keyboard, Linking, Platform, View } from 'react-native'
import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import * as SplashScreen from 'expo-splash-screen'
import * as SystemUI from 'expo-system-ui'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { usePreferencesStore } from '../store/preferences'
import { useSessionStore } from '../store/session'
import { useAppTheme } from '../theme'
import { RealtimeProvider } from './RealtimeProvider'
import { AppStoreTransactionObserver } from '../features/app-store/AppStoreTransactionObserver'
import { ConnectivityProvider } from './ConnectivityProvider'
import { DisplayGeometryProvider } from './DisplayGeometryProvider'
import { edgeToEdgeKeyboardHeight, startKeyboardStateReconciliation } from './keyboardStateReconciliation'
import { runWhenAppActive } from './runWhenAppActive'
import { hydrateAppStores } from './appStoreHydration'
import { getAppQueryClient } from './queryClient'
import { LAUNCH_CONTENT_WAIT_MS, launchContentReady, launchSplashStep, subscribeLaunchContent } from './launchSplash'

void SplashScreen.preventAutoHideAsync()

function KeyboardStateReconciler({ children }: { children: React.ReactNode }) {
  const { height, progress } = useReanimatedKeyboardAnimation()
  const bottomInset = useSafeAreaInsets().bottom
  const navigationBarInset = useRef(bottomInset)
  useEffect(() => { navigationBarInset.current = bottomInset }, [bottomInset])

  useEffect(() => startKeyboardStateReconciliation({
    addAppStateChangeListener: (listener) => AppState.addEventListener('change', listener),
    addKeyboardDidHideListener: (listener) => Keyboard.addListener('keyboardDidHide', listener),
    // Android's event arrives while keyboard-controller is still animating to the same final
    // height, so writing it there would only make the composer jump ahead of the keyboard.
    addKeyboardDidShowListener: Platform.OS === 'android' ? undefined : (listener) => Keyboard.addListener(
      'keyboardDidShow',
      (event) => listener(event.endCoordinates.height),
    ),
    getKeyboardHeight: () => Platform.OS === 'android'
      ? edgeToEdgeKeyboardHeight(Keyboard.metrics()?.height, navigationBarInset.current)
      : Keyboard.metrics()?.height ?? null,
    isKeyboardVisible: () => Keyboard.isVisible(),
    reset: () => {
      height.value = 0
      progress.value = 0
    },
    syncVisible: (keyboardHeight) => {
      height.value = -keyboardHeight
      progress.value = 1
    },
  }), [height, progress])

  return children
}

function Bootstrap({ children }: { children: React.ReactNode }) {
  useEffect(() => listenForShortcutLinks(Linking), [])
  useEffect(() => listenForFilesLinks(Linking), [])
  useEffect(() => listenForAssistantLinks(Linking), [])
  const sessionStatus = useSessionStore((state) => state.status)
  const preferencesHydrated = usePreferencesStore((state) => state.hydrated)
  const contentReady = useSyncExternalStore(subscribeLaunchContent, launchContentReady)
  const theme = useAppTheme()

  useEffect(() => runWhenAppActive(AppState, () => { void hydrateAppStores() }), [])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      focusManager.setFocused(state === 'active')
    })
    return () => subscription.remove()
  }, [])

  // The system styles the window background and navigation bar buttons from its own theme, which
  // the in-app theme can differ from; React Native only sets the bar once, at activity creation.
  useEffect(() => {
    if (Platform.OS !== 'android') return
    void setNavigationBarTheme(theme.isDark).catch(() => undefined)
  }, [theme.isDark])

  useEffect(() => {
    if (Platform.OS !== 'android') return
    const paintWindow = () => { void SystemUI.setBackgroundColorAsync(theme.background).catch(() => undefined) }
    paintWindow()
    // A font size, display size or language change recreates the activity, and its new window
    // starts from the system background again while this effect has nothing new to react to.
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') paintWindow()
    })
    return () => subscription.remove()
  }, [theme.background])

  useEffect(() => {
    const step = launchSplashStep({ platform: Platform.OS, sessionStatus, preferencesHydrated, contentReady })
    if (step === 'hide') void SplashScreen.hideAsync()
    const failsafe = setTimeout(() => { void SplashScreen.hideAsync() }, step === 'hold' ? LAUNCH_CONTENT_WAIT_MS : 20_000)
    return () => clearTimeout(failsafe)
  }, [contentReady, preferencesHydrated, sessionStatus])

  return <View style={{ flex: 1, backgroundColor: theme.background }}>
    <StatusBar style={theme.isDark ? 'light' : 'dark'} />
    {children}
  </View>
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  const queryClient = getAppQueryClient()
  return <GestureHandlerRootView style={{ flex: 1 }}>
    <KeyboardProvider>
      <SafeAreaProvider>
        <KeyboardStateReconciler>
          <DisplayGeometryProvider>
            <QueryClientProvider client={queryClient}>
              <ConnectivityProvider><Bootstrap><RealtimeProvider>{children}<SnackbarHost /><MaterialOverlays /><AppStoreTransactionObserver /></RealtimeProvider></Bootstrap></ConnectivityProvider>
            </QueryClientProvider>
          </DisplayGeometryProvider>
        </KeyboardStateReconciler>
      </SafeAreaProvider>
    </KeyboardProvider>
  </GestureHandlerRootView>
}
