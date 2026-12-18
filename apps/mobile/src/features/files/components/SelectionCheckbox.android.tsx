import { useMaterialColors } from '@expo/ui/jetpack-compose'
import { StyleSheet, View } from 'react-native'
import { SymbolView } from '../../../platform/SymbolView'

/**
 * A Material checkbox that only shows whether an item is picked: the row or button around it takes
 * the touch and tells screen readers its state. Drawn in React Native, as lists show one per row.
 */
export function SelectionCheckbox({ checked, disabled }: { checked: boolean; disabled?: boolean }) {
  const colors = useMaterialColors()
  // Material 3 disabled content: onSurface at 38%.
  const disabledColor = `${colors.onSurface.slice(0, 7)}61`
  const tone = disabled ? disabledColor : checked ? colors.primary : colors.onSurfaceVariant
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={styles.target}>
      <View style={[styles.box, checked ? { backgroundColor: tone, borderColor: tone } : { borderColor: tone }]}>
        {checked ? <SymbolView name="checkmark" size={16} tintColor={disabled ? colors.surface : colors.onPrimary} /> : null}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  target: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  box: { width: 18, height: 18, borderRadius: 2, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
})
