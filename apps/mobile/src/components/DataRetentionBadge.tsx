import type { DataRetentionTag } from '@pulpo/contracts'
import { StyleSheet } from 'react-native'
import { AppPressable } from '../platform/AppPressable'
import { showAlert } from '../platform/materialActions'
import { Circle, type LucideIcon } from 'lucide-react-native'
import * as LucideIcons from 'lucide-react-native/icons'
import { lucideComponentName } from './data-retention-badge'

type BadgeTag = Pick<DataRetentionTag, 'name' | 'description' | 'icon' | 'color'>

const icons = LucideIcons as unknown as Record<string, LucideIcon | undefined>

/** Native counterpart to web's hover badge; touch has no hover, so a tap shows the description. */
export function DataRetentionBadge({ tag }: { tag: BadgeTag }) {
  const Icon = icons[lucideComponentName(tag.icon)] ?? Circle
  return (
    <AppPressable
      accessibilityRole="button"
      android_ripple={{ borderless: true }}
      accessibilityLabel={tag.description ? `${tag.name}. ${tag.description}` : tag.name}
      hitSlop={10}
      onPress={() => showAlert(tag.name, tag.description || undefined)}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <Icon color={tag.color} size={16} strokeWidth={2} />
    </AppPressable>
  )
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
})
