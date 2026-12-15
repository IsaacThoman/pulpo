import { useEffect, useRef } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { useMaterialColors } from '@expo/ui/jetpack-compose'
import { connectionNotice, isOneOffSyncFailure, type RealtimeConnectionPhase } from '../../providers/realtimeConnection'
import { showSnackbar } from '../../platform/snackbar'
import { SymbolView } from '../../platform/SymbolView'

const ICONS = { offline: 'wifi.slash', unreachable: 'exclamationmark.triangle', reconnecting: 'arrow.triangle.2.circlepath' } as const

/**
 * The connection status under the chat header. The banner stays for as long as the connection is
 * down; a one-off sync failure is a snackbar instead, shown once until a clean sync clears it, since
 * a failing outbox tries again every few seconds. TalkBack reads changes through the live region.
 */
export function ConnectionStatus({ phase, offline, syncError }: { phase: RealtimeConnectionPhase; offline: boolean; syncError: string | null }) {
  const colors = useMaterialColors()
  const reported = useRef<string | null>(null)
  useEffect(() => {
    if (!syncError) reported.current = null
    if (!isOneOffSyncFailure(syncError) || syncError === reported.current) return
    reported.current = syncError
    showSnackbar({ message: syncError })
  }, [syncError])
  const notice = connectionNotice({ phase, offline, syncError })
  const unreachable = notice?.kind === 'unreachable'
  const foreground = unreachable ? colors.onErrorContainer : colors.onSurfaceVariant
  return (
    <View collapsable={false} accessibilityLiveRegion="polite" style={styles.region}>
      {notice ? (
        <View style={[styles.banner, { backgroundColor: unreachable ? colors.errorContainer : colors.surfaceContainerHigh }]}>
          <SymbolView name={ICONS[notice.kind]} size={18} tintColor={foreground} />
          <Text style={[styles.text, { color: foreground }]}>{notice.message}</Text>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  region: { alignSelf: 'center', maxWidth: '92%' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, marginBottom: 4 },
  // Material labelMedium.
  text: { flexShrink: 1, fontSize: 12, lineHeight: 16, fontWeight: '500', letterSpacing: 0.5 },
})
