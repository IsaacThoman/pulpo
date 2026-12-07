import {
  AlarmClock,
  Bell,
  Calendar,
  Compass,
  Smartphone,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react-native'
import type { PhoneCapability } from '@pulpo/contracts'

const CAPABILITY_ICONS: Record<PhoneCapability, LucideIcon> = {
  calendar: Calendar,
  clock: AlarmClock,
  contacts: Users,
  device: Smartphone,
  actions: Compass,
  reminders: Bell,
  custom_shortcuts: Zap,
}

export function capabilityIcon(capability: PhoneCapability): LucideIcon {
  return CAPABILITY_ICONS[capability] ?? Smartphone
}
