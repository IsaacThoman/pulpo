import type { DataRetentionTag } from '@pulpo/contracts'
import { StyleSheet } from 'react-native'
import type { LucideIcon } from 'lucide-react-native'
import Circle from 'lucide-react-native/icons/circle'
import Shield from 'lucide-react-native/icons/shield'
import ShieldAlert from 'lucide-react-native/icons/shield-alert'
import ShieldCheck from 'lucide-react-native/icons/shield-check'
import { AppPressable } from '../platform/AppPressable'
import { showAlert } from '../platform/materialActions'
import { lucideComponentName } from './data-retention-badge'

type BadgeTag = Pick<DataRetentionTag, 'name' | 'description' | 'icon' | 'color'>

// Default retention icons render synchronously without evaluating the full lucide icon map at startup.
const DEFAULT_ICONS: Record<string, LucideIcon> = {
  circle: Circle,
  shield: Shield,
  'shield-check': ShieldCheck,
  'shield-alert': ShieldAlert,
}

let allIcons: Record<string, LucideIcon | undefined> | null = null

function resolveBadgeIcon(name: string): LucideIcon {
  const preset = DEFAULT_ICONS[name]
  if (preset) return preset
  if (!allIcons) {
    allIcons = require('lucide-react-native/icons') as unknown as Record<string, LucideIcon | undefined>
  }
  return allIcons[lucideComponentName(name)] ?? Circle
}

/** Native counterpart to web's hover badge; touch has no hover, so a tap shows the description. */
export function DataRetentionBadge({ tag }: { tag: BadgeTag }) {
  const Icon = resolveBadgeIcon(tag.icon)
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
