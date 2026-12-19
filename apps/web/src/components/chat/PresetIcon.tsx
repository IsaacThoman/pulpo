import type { ChatPresetIcon } from '@pulpo/contracts/preset-icons'
import { useEffect, useReducer } from 'react'
import {
  Bot,
  Brain,
  ChartNoAxesColumn,
  Circle,
  CodeXml,
  Flame,
  Gauge,
  Globe,
  Image,
  MessageCircle,
  Rocket,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Timer,
  WandSparkles,
  Zap,
  ZapOff,
  type LucideIcon,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  getLoadedLucideIcon,
  isLucideBundleLoaded,
  loadLucideBundle,
  resolvePresetIconName,
} from './preset-icon-options'

// Default data-retention tag icons and popular preset icons render synchronously without loading the full Lucide bundle.
const STATIC_ICONS: Partial<Record<ChatPresetIcon, LucideIcon>> = {
  bot: Bot,
  brain: Brain,
  'chart-no-axes-column': ChartNoAxesColumn,
  circle: Circle,
  'code-xml': CodeXml,
  flame: Flame,
  gauge: Gauge,
  globe: Globe,
  image: Image,
  'message-circle': MessageCircle,
  rocket: Rocket,
  search: Search,
  shield: Shield,
  'shield-alert': ShieldAlert,
  'shield-check': ShieldCheck,
  sparkles: Sparkles,
  timer: Timer,
  'wand-sparkles': WandSparkles,
  zap: Zap,
  'zap-off': ZapOff,
}

export function PresetIcon({
  name,
  className,
}: {
  name?: ChatPresetIcon | string
  className?: string
}) {
  const resolvedName = resolvePresetIconName(name)
  const iconClassName = cn('size-3.5', className)
  const StaticIcon = STATIC_ICONS[resolvedName]
  const ResolvedIcon = StaticIcon ?? getLoadedLucideIcon(resolvedName)
  const needsLoad = !StaticIcon && !isLucideBundleLoaded()
  const [, refresh] = useReducer((revision: number) => revision + 1, 0)

  useEffect(() => {
    if (!needsLoad) return
    if (isLucideBundleLoaded()) {
      refresh()
      return
    }
    let active = true
    void loadLucideBundle().then(() => {
      if (active) refresh()
    }).catch((error: unknown) => {
      console.error('Unable to load preset icon', resolvedName, error)
    })
    return () => { active = false }
  }, [needsLoad, resolvedName])

  const IconComponent = ResolvedIcon ?? Circle
  return <IconComponent className={iconClassName} />
}
