import { useCallback, useEffect, useMemo } from 'react'
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import Reanimated, { FadeIn, FadeOut, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMaterialColors } from '@expo/ui/jetpack-compose'
import { AppPressable } from './AppPressable'
import {
  dismissSnackbar, pressSnackbarAction, setSnackbarScreenReaderEnabled, setSnackbarSurfaceMounted, useCurrentSnackbar, useSnackbarClearance,
  type Snackbar,
} from './snackbar'

const EDGE_MARGIN = 12
/** A swipe past this share of the snackbar's width, or a fling, sends it off the side. */
const SWIPE_DISMISS_FRACTION = 0.35
const SWIPE_DISMISS_VELOCITY = 800

/**
 * The Material snackbar, rendered once at the app root: above the navigation bar and any bottom
 * bar reported through `useSnackbarBottomInset`, and lifted with the keyboard as the chat composer is.
 * TalkBack reads each one as it appears, through the polite live region around it.
 */
export function SnackbarHost() {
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
  return (
    <KeyboardStickyView
      offset={{ closed: 0, opened: Math.max(insets.bottom, 10) - 8 }}
      pointerEvents="box-none"
      style={[styles.host, { bottom: Math.max(insets.bottom, clearance) + EDGE_MARGIN, paddingLeft: insets.left + EDGE_MARGIN, paddingRight: insets.right + EDGE_MARGIN }]}
    >
      <View collapsable={false} accessibilityLiveRegion="polite" pointerEvents="box-none" style={styles.region}>
        {snackbar ? <SnackbarSurface key={snackbar.id} snackbar={snackbar} /> : null}
      </View>
    </KeyboardStickyView>
  )
}

/** One snackbar, which can be swiped away sideways. */
function SnackbarSurface({ snackbar }: { snackbar: Snackbar }) {
  const colors = useMaterialColors()
  const reduceMotion = useReducedMotion()
  const width = useSharedValue(0)
  const offset = useSharedValue(0)
  const dismiss = useCallback(() => dismissSnackbar(snackbar.id), [snackbar.id])
  const swipe = useMemo(() => Gesture.Pan()
    .activeOffsetX([-12, 12])
    .failOffsetY([-12, 12])
    .onUpdate((event) => { offset.value = event.translationX })
    .onEnd((event) => {
      const flung = Math.abs(event.velocityX) > SWIPE_DISMISS_VELOCITY
      const direction = flung ? Math.sign(event.velocityX) : Math.abs(offset.value) > width.value * SWIPE_DISMISS_FRACTION ? Math.sign(offset.value) : 0
      if (direction === 0) {
        offset.value = reduceMotion ? 0 : withSpring(0, { damping: 24, stiffness: 300 })
        return
      }
      if (reduceMotion) {
        runOnJS(dismiss)()
        return
      }
      offset.value = withTiming(direction * width.value, { duration: 150 }, (finished) => { if (finished) runOnJS(dismiss)() })
    }), [dismiss, offset, reduceMotion, width])
  const swipeStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.value }],
    opacity: width.value > 0 ? 1 - Math.min(1, Math.abs(offset.value) / width.value) : 1,
  }))
  return (
    <GestureDetector gesture={swipe}>
      <Reanimated.View
        entering={FadeIn.duration(150)}
        exiting={FadeOut.duration(75)}
        onLayout={(event) => { width.value = event.nativeEvent.layout.width }}
        style={[styles.surface, { backgroundColor: colors.inverseSurface }, snackbar.actionLabel ? styles.surfaceWithAction : null, swipeStyle]}
        testID="snackbar"
      >
        <Text numberOfLines={2} style={[styles.message, { color: colors.inverseOnSurface }]}>{snackbar.message}</Text>
        {snackbar.actionLabel ? (
          <AppPressable
            accessibilityRole="button"
            android_ripple={{ color: colors.inverseOnSurface, alpha: 0.12 }}
            onPress={() => pressSnackbarAction(snackbar.id)}
            style={styles.action}
          >
            <Text numberOfLines={1} style={[styles.actionLabel, { color: colors.inversePrimary }]}>{snackbar.actionLabel}</Text>
          </AppPressable>
        ) : null}
      </Reanimated.View>
    </GestureDetector>
  )
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  region: { width: '100%', maxWidth: 600, alignItems: 'center' },
  surface: { width: '100%', maxWidth: 600, minHeight: 48, flexDirection: 'row', alignItems: 'center', borderRadius: 4, paddingLeft: 16, paddingRight: 16, elevation: 6 },
  surfaceWithAction: { paddingRight: 4 },
  message: { flex: 1, fontSize: 14, lineHeight: 20, letterSpacing: 0.25, paddingVertical: 14 },
  action: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 20, paddingHorizontal: 12, marginLeft: 4 },
  actionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '500', letterSpacing: 0.1 },
})
