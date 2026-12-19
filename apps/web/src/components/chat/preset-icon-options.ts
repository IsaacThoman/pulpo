import { CHAT_PRESET_ICON_NAMES, isChatPresetIcon, type ChatPresetIcon } from '@pulpo/contracts/preset-icons'
import type { LucideIcon } from 'lucide-react'

export const PRESET_ICON_SEARCH_LIMIT = 60

export const POPULAR_PRESET_ICON_NAMES = [
  'brain',
  'zap',
  'zap-off',
  'gauge',
  'sparkles',
  'rocket',
  'circle',
  'flame',
  'timer',
  'bot',
  'code-xml',
  'image',
  'search',
  'globe',
  'shield',
  'wand-sparkles',
  'chart-no-axes-column',
  'message-circle',
] as const satisfies readonly ChatPresetIcon[]

export interface PresetIconOption {
  id: ChatPresetIcon
  label: string
}

export function resolvePresetIconName(name: unknown): ChatPresetIcon {
  return isChatPresetIcon(name) ? name : 'circle'
}

export function formatPresetIconLabel(name: string): string {
  return name.split('-').map((part) => part ? `${part[0]!.toUpperCase()}${part.slice(1)}` : '').join(' ')
}

export function toLucideExportName(name: string): string {
  return name.split('-').map((part) => (part ? `${part[0]!.toUpperCase()}${part.slice(1)}` : '')).join('')
}

export function filterPresetIconOptions(query: string): PresetIconOption[] {
  const normalized = query.trim().toLowerCase()
  const names = normalized
    ? CHAT_PRESET_ICON_NAMES.filter((name) => name.includes(normalized)).slice(0, PRESET_ICON_SEARCH_LIMIT)
    : POPULAR_PRESET_ICON_NAMES
  return names.map((id) => ({ id, label: formatPresetIconLabel(id) }))
}

type LucideBundle = Record<string, unknown>
type LucideBundleLoader = () => Promise<LucideBundle>

const defaultBundleLoader: LucideBundleLoader = () =>
  import('lucide-react/dist/cjs/lucide-react.js') as Promise<LucideBundle>

let bundleLoader: LucideBundleLoader = defaultBundleLoader
let lucideBundle: LucideBundle | null = null
let lucideBundlePromise: Promise<LucideBundle> | null = null

function isRenderableIcon(value: unknown): value is LucideIcon {
  return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value)
}

export function isLucideBundleLoaded(): boolean {
  return lucideBundle !== null
}

export function getLoadedLucideIcon(name: ChatPresetIcon): LucideIcon | null {
  if (!lucideBundle) return null
  const key = toLucideExportName(name)
  const direct = lucideBundle[key]
  if (isRenderableIcon(direct)) return direct
  const fallbackExports = lucideBundle.default
  if (fallbackExports && typeof fallbackExports === 'object') {
    const nested = (fallbackExports as LucideBundle)[key]
    if (isRenderableIcon(nested)) return nested
  }
  return null
}

export function loadLucideBundle(): Promise<LucideBundle> {
  if (lucideBundle) return Promise.resolve(lucideBundle)
  if (lucideBundlePromise) return lucideBundlePromise
  const request = bundleLoader()
    .then((bundle) => {
      lucideBundle = bundle
      return bundle
    })
    .finally(() => {
      if (lucideBundlePromise === request) lucideBundlePromise = null
    })
  lucideBundlePromise = request
  return request
}

/** Test hook: resets the cached Lucide bundle and optionally replaces the lazy loader. */
export function resetPresetIconBundleForTests(loader: LucideBundleLoader = defaultBundleLoader): void {
  lucideBundle = null
  lucideBundlePromise = null
  bundleLoader = loader
}
