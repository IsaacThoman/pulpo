import { Box, Checkbox, Host } from '@expo/ui/jetpack-compose'
import { size } from '@expo/ui/jetpack-compose/modifiers'
import { View } from 'react-native'

/**
 * A Material checkbox that only shows whether an item is picked: the row or button around it takes
 * the touch and tells screen readers its state.
 */
export function SelectionCheckbox({ checked, disabled }: { checked: boolean; disabled?: boolean }) {
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" style={{ width: 48, height: 48 }}>
      <Host style={{ width: 48, height: 48 }} pointerEvents="none" ignoreSafeAreaKeyboardInsets>
        <Box contentAlignment="center" modifiers={[size(48, 48)]}>
          <Checkbox value={checked} enabled={!disabled} />
        </Box>
      </Host>
    </View>
  )
}
