import { GlassView } from 'expo-glass-effect'
import { useEffect, useState } from 'react'
import { AccessibilityInfo, Platform, StyleSheet, Text, View } from 'react-native'
import { AppPressable } from '../../../platform/AppPressable'
import Reanimated, { FadeInDown, FadeOutDown } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { liquidGlassAvailable } from '../../../platform/glass'
import { useAppTheme } from '../../../theme'
import { filesToastAnnouncement, setFilesToastScreenReaderEnabled, useFilesToasts } from '../toasts'

/** The last toast read out, so a host mounted while it shows (or a second host) doesn't repeat it. */
let announcedToastId = 0

/**
 * The floating confirmation (with Undo) for Files actions, above the screen's bottom edge.
 * `glass: false` draws it opaque, where glass can't show (the drawer, which animates its opacity).
 */
export function FilesToastHost({ bottomOffset = 0, glass = true }: { bottomOffset?: number; glass?: boolean }) {
  const theme = useAppTheme()
  const insets = useSafeAreaInsets()
  const toast = useFilesToasts((state) => state.toast)
  const dismiss = useFilesToasts((state) => state.dismiss)
  const [undoing, setUndoing] = useState(false)
  useEffect(() => {
    let mounted = true
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => { if (mounted) setFilesToastScreenReaderEnabled(enabled) })
    const subscription = AccessibilityInfo.addEventListener('screenReaderChanged', setFilesToastScreenReaderEnabled)
    return () => { mounted = false; subscription.remove() }
  }, [])
  useEffect(() => {
    if (!toast || toast.id === announcedToastId) return
    announcedToastId = toast.id
    AccessibilityInfo.announceForAccessibility(filesToastAnnouncement(toast))
  }, [toast])
  if (!toast) return null
  const content = (
    <View style={styles.row}>
      <Text numberOfLines={2} style={[styles.message, { color: toast.tone === 'error' ? theme.red : theme.text }]}>{toast.message}</Text>
      {toast.undo ? (
        <AppPressable
          accessibilityRole="button"
          disabled={undoing}
          hitSlop={8}
          onPress={() => {
            setUndoing(true)
            void toast.undo!().finally(() => {
              setUndoing(false)
              dismiss(toast.id)
            })
          }}
          style={({ pressed }) => [styles.undo, pressed && { opacity: 0.6 }]}
        >
          <Text style={[styles.undoLabel, { color: theme.blue, opacity: undoing ? 0.5 : 1 }]}>Undo</Text>
        </AppPressable>
      ) : null}
    </View>
  )
  return (
    <Reanimated.View
      key={toast.id}
      entering={FadeInDown.duration(180)}
      exiting={FadeOutDown.duration(150)}
      pointerEvents="box-none"
      style={[styles.host, { bottom: insets.bottom + 12 + bottomOffset }]}
    >
      {Platform.OS === 'ios' && liquidGlassAvailable && glass
        ? <GlassView glassEffectStyle="regular" isInteractive style={styles.capsule}>{content}</GlassView>
        : <View style={[styles.capsule, { backgroundColor: theme.elevated, borderColor: theme.separator, borderWidth: StyleSheet.hairlineWidth }]}>{content}</View>}
    </Reanimated.View>
  )
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  capsule: { maxWidth: 560, width: '100%', borderRadius: 26, overflow: 'hidden', shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 13 },
  message: { flex: 1, fontSize: 15, lineHeight: 20 },
  undo: { paddingHorizontal: 4, paddingVertical: 2 },
  undoLabel: { fontSize: 16, fontWeight: '600' },
})
