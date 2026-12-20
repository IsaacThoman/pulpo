import { CHAT_PRESET_ICON_NAMES } from './chat-preset-icons.generated.js'

export { CHAT_PRESET_ICON_NAMES } from './chat-preset-icons.generated.js'

export type ChatPresetIcon = (typeof CHAT_PRESET_ICON_NAMES)[number]

let lucideIconNameSet: Set<string> | undefined

/** Shared lazy lookup set for canonical Lucide icon names (used by both preset icons and data retention tags). */
export function isLucideIconName(value: unknown): value is ChatPresetIcon {
  if (typeof value !== 'string') return false
  lucideIconNameSet ??= new Set<string>(CHAT_PRESET_ICON_NAMES)
  return lucideIconNameSet.has(value)
}

export function isChatPresetIcon(value: unknown): value is ChatPresetIcon {
  return isLucideIconName(value)
}
