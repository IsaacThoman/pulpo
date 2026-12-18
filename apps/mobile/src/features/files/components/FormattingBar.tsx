import type { KindState } from '../editor/protocol'
import { toolbarItems } from '../editor/toolbar'
import { AppPressable } from '../../../platform/AppPressable'
import { Haptics } from '../../../platform/haptics'
import { Platform, ScrollView, StyleSheet, View } from 'react-native'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { showActions } from '../../../platform/materialActions'
import { SymbolView } from '../../../platform/SymbolView'
import { useAppTheme } from '../../../theme'

/** Height of the bar, which the editor keeps clear below the caret. */
export const FORMATTING_BAR_HEIGHT = 52

/**
 * The formatting bar above the keyboard where the platform has no keyboard accessory for web
 * content (Android). iOS shows the native SwiftUI bar inside the editor host instead.
 */
export function FormattingBar({ formatting, visible, onCommand, onDismissKeyboard }: {
  formatting: KindState | null
  visible: boolean
  onCommand: (command: string) => void
  onDismissKeyboard: () => void
}) {
  const theme = useAppTheme()
  const insets = useSafeAreaInsets()
  if (Platform.OS !== 'android' || !visible || !formatting) return null
  const active = new Set(formatting.active)
  const disabled = new Set(formatting.disabled)
  const run = (command: string) => {
    Haptics.selectionAsync()
    onCommand(command)
  }
  return (
    <KeyboardStickyView style={styles.sticky}>
      {/* The bar spans the window; its buttons stay clear of a side navigation bar or cutout. */}
      <View style={[styles.bar, { backgroundColor: theme.elevated, borderTopColor: theme.separator, paddingLeft: 4 + insets.left, paddingRight: 4 + insets.right }]} testID="formatting-bar">
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.items}>
          {toolbarItems(formatting.kind).map((item, index) => {
            if ('separator' in item) return <View key={`separator-${index}`} style={[styles.separator, { backgroundColor: theme.separator }]} />
            if ('menu' in item) {
              const on = item.options.some((option) => option.command !== 'paragraph' && active.has(option.command))
              return (
                <AppPressable
                  key={item.menu}
                  accessibilityLabel={item.label}
                  accessibilityRole="button"
                  onPress={() => showActions(item.label, item.options.map((option) => ({
                    label: option.label,
                    selected: active.has(option.command),
                    onPress: () => run(option.command),
                  })))}
                  style={[styles.button, on && { backgroundColor: theme.fillStrong }]}
                >
                  <SymbolView name={item.symbol as never} size={22} tintColor={on ? theme.blue : theme.text} />
                </AppPressable>
              )
            }
            const on = active.has(item.command)
            const off = disabled.has(item.command)
            return (
              <AppPressable
                key={item.command}
                accessibilityLabel={item.label}
                accessibilityRole="button"
                accessibilityState={{ disabled: off, selected: on }}
                disabled={off}
                onPress={() => run(item.command)}
                style={[styles.button, on && { backgroundColor: theme.fillStrong }, off && { opacity: 0.35 }]}
                testID={`formatting-${item.command}`}
              >
                <SymbolView name={item.symbol as never} size={22} tintColor={on ? theme.blue : theme.text} />
              </AppPressable>
            )
          })}
        </ScrollView>
        <AppPressable accessibilityLabel="Hide keyboard" accessibilityRole="button" onPress={onDismissKeyboard} style={styles.button}>
          <SymbolView name="keyboard.chevron.compact.down" size={22} tintColor={theme.text} />
        </AppPressable>
      </View>
    </KeyboardStickyView>
  )
}

const styles = StyleSheet.create({
  sticky: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  bar: { height: FORMATTING_BAR_HEIGHT, flexDirection: 'row', alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 4 },
  items: { alignItems: 'center', paddingHorizontal: 4, gap: 2 },
  button: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  separator: { width: 1, height: 22, marginHorizontal: 4 },
})
