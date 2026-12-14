import { useEffect } from 'react'
import { AccessibilityInfo, StyleSheet, Text } from 'react-native'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import Reanimated, { FadeIn, FadeOut } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMaterialColors } from '@expo/ui/jetpack-compose'
import { announce } from './accessibilityAnnouncement'
import { AppPressable } from './AppPressable'
import {
  dismissSnackbar, setSnackbarScreenReaderEnabled, setSnackbarSurfaceMounted, snackbarAnnouncement, useCurrentSnackbar, useSnackbarClearance,
} from './snackbar'

const EDGE_MARGIN = 12

/**
 * The Material snackbar, rendered once at the app root: above the navigation bar and any bottom
 * bar reported through `useSnackbarBottomInset`, and lifted with the keyboard as the chat composer is.
 */
export function SnackbarHost() {
  const colors = useMaterialColors()
  const insets = useSafeAreaInsets()
  const snackbar = useCurrentSnackbar()
  const clearance = useSnackbarClearance()
  useEffect(() => {
    let mounted = true
    setSnackbarSurfaceMounted(true)
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => { if (mounted) setSnackbarScreenReaderEnabled(enabled) })
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', setSnackbarScreenReaderEnabled)
    return () => { mounted = false; setSnackbarSurfaceMounted(false); subscription.remove() }
  }, [])
  useEffect(() => {
    if (snackbar) announce(snackbarAnnouncement(snackbar))
  }, [snackbar])
  return (
    <KeyboardStickyView
      offset={{ closed: 0, opened: Math.max(insets.bottom, 10) - 8 }}
      pointerEvents="box-none"
      style={[styles.host, { bottom: Math.max(insets.bottom, clearance) + EDGE_MARGIN, paddingLeft: insets.left + EDGE_MARGIN, paddingRight: insets.right + EDGE_MARGIN }]}
    >
      {snackbar ? (
        <Reanimated.View
          key={snackbar.id}
          entering={FadeIn.duration(150)}
          exiting={FadeOut.duration(75)}
          style={[styles.surface, { backgroundColor: colors.inverseSurface }, snackbar.actionLabel ? styles.surfaceWithAction : null]}
          testID="snackbar"
        >
          <Text numberOfLines={2} style={[styles.message, { color: colors.inverseOnSurface }]}>{snackbar.message}</Text>
          {snackbar.actionLabel ? (
            <AppPressable
              accessibilityRole="button"
              android_ripple={{ color: colors.inverseOnSurface, alpha: 0.12 }}
              onPress={() => { dismissSnackbar(snackbar.id); snackbar.onAction?.() }}
              style={styles.action}
            >
              <Text numberOfLines={1} style={[styles.actionLabel, { color: colors.inversePrimary }]}>{snackbar.actionLabel}</Text>
            </AppPressable>
          ) : null}
        </Reanimated.View>
      ) : null}
    </KeyboardStickyView>
  )
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  surface: { width: '100%', maxWidth: 600, minHeight: 48, flexDirection: 'row', alignItems: 'center', borderRadius: 4, paddingLeft: 16, paddingRight: 16, elevation: 6 },
  surfaceWithAction: { paddingRight: 4 },
  message: { flex: 1, fontSize: 14, lineHeight: 20, letterSpacing: 0.25, paddingVertical: 14 },
  action: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 20, paddingHorizontal: 12, marginLeft: 4 },
  actionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '500', letterSpacing: 0.1 },
})
