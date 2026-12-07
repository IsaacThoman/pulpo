import type { PhoneCapability } from '@pulpo/contracts'

/** SF Symbols for the capability rows in Settings; Android draws them through platform/symbolNames. */
export const PHONE_CAPABILITY_SYMBOLS: Record<PhoneCapability, string> = {
  calendar: 'calendar',
  clock: 'clock',
  contacts: 'person.crop.circle',
  device: 'iphone',
  actions: 'arrow.up.forward.app',
  reminders: 'checklist',
  custom_shortcuts: 'bolt.fill',
}
