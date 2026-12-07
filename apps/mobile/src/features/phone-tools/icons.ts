import type { PhoneCapability } from '@pulpo/contracts'
import type { PhoneExtraPermission } from './nativeBridge'

/** SF Symbols for the capability rows in Settings; Android draws them through platform/symbolNames. */
export const PHONE_CAPABILITY_SYMBOLS: Record<PhoneCapability, string> = {
  calendar: 'calendar',
  clock: 'clock',
  contacts: 'person.crop.circle',
  device: 'iphone',
  actions: 'arrow.up.forward.app',
  reminders: 'checklist',
  custom_shortcuts: 'bolt.fill',
  media: 'music.note',
  health: 'heart',
  screen_time: 'hourglass',
  notification_access: 'bell.badge',
}

/** SF Symbols for the extra permission rows under a capability in Settings. */
export const PHONE_EXTRA_PERMISSION_SYMBOLS: Record<PhoneExtraPermission, string> = {
  calls: 'phone',
  dnd: 'moon',
  write_settings: 'sun.max',
}
