import type { ReactNode } from 'react'
import { Modal, StyleSheet, Text, View, useWindowDimensions } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { AppPressable } from '../../../platform/AppPressable'
import { MaterialButton, MaterialIconButton } from '../../../platform/MaterialUI'
import { useAppTheme } from '../../../theme'
import { sheetLayout } from '../materialFiles'

interface Props {
  title: string
  /** The close button and a tap outside the dialog. */
  onClose: () => void
  /** The system Back gesture, when it should step back inside the page before closing it. */
  onBack?: () => void
  /** The confirming action, a text button at the end of the top app bar. */
  action?: { label: string; onPress: () => void; disabled?: boolean; loading?: boolean; testID?: string }
  children: ReactNode
}

/**
 * The Android presentation of a Files sheet: a Material full-screen dialog (close button, title
 * and confirming action in a top app bar) on phones, and a centered dialog no wider than 640 dp on
 * larger windows. The window is edge to edge, so every inset is kept clear here.
 */
export function FilesSheetPage({ title, onClose, onBack, action, children }: Props) {
  const theme = useAppTheme()
  const window = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const layout = sheetLayout(window, insets)
  const bar = (
    <View style={styles.bar}>
      <MaterialIconButton icon="xmark" label="Close" onPress={onClose} />
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: theme.text }]}>{title}</Text>
      {action ? (
        <View style={styles.action} testID={action.testID}>
          <MaterialButton dense variant="plain" label={action.label} disabled={action.disabled} loading={action.loading} onPress={action.onPress} />
        </View>
      ) : null}
    </View>
  )

  if (layout.kind === 'dialog') {
    return (
      <Modal visible transparent animationType="fade" onRequestClose={onBack ?? onClose} statusBarTranslucent navigationBarTranslucent>
        <View style={styles.scrimArea}>
          <AppPressable accessible={false} android_ripple={null} importantForAccessibility="no" onPress={onClose} style={[StyleSheet.absoluteFill, styles.scrim]} />
          <View onAccessibilityEscape={onClose} style={[styles.dialog, { width: layout.width, height: layout.height, backgroundColor: theme.elevated2 }]}>
            {bar}
            <View style={styles.body}>{children}</View>
          </View>
        </View>
      </Modal>
    )
  }

  return (
    <Modal visible animationType="fade" onRequestClose={onBack ?? onClose} statusBarTranslucent navigationBarTranslucent>
      <SafeAreaView onAccessibilityEscape={onClose} edges={['top', 'bottom', 'left', 'right']} style={[styles.body, { backgroundColor: theme.background }]}>
        {bar}
        <View style={styles.body}>{children}</View>
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingHorizontal: 4, gap: 4 },
  title: { flex: 1, fontSize: 22, lineHeight: 28 },
  action: { paddingRight: 8 },
  body: { flex: 1, minHeight: 0 },
  scrimArea: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  scrim: { backgroundColor: 'rgba(0,0,0,0.32)' },
  dialog: { borderRadius: 28, overflow: 'hidden' },
})
