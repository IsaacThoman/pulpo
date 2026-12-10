import type { ChatPresetIcon } from '@pulpo/contracts'
import { useEffect, useReducer } from 'react'
import { Circle, Icon, Shield, ShieldAlert, ShieldCheck, type IconNode, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { resolvePresetIconName } from './preset-icon-options'

// Default data-retention tag icons render synchronously without ever loading the 1,500-icon dynamic map.
const STATIC_ICONS: Partial<Record<ChatPresetIcon, LucideIcon>> = {
  circle: Circle,
  shield: Shield,
  'shield-check': ShieldCheck,
  'shield-alert': ShieldAlert,
}

// Keep resolved SVG data across composer remounts, not just the imported module.
const iconNodes = new Map<ChatPresetIcon, IconNode>()
const pendingIcons = new Map<ChatPresetIcon, Promise<IconNode>>()
let dynamicImportsPromise: Promise<typeof import('lucide-react/dynamic.js')> | null = null

function loadDynamicImports() {
  return (dynamicImportsPromise ??= import('lucide-react/dynamic.js'))
}

function loadIcon(name: ChatPresetIcon): Promise<IconNode> {
  const pending = pendingIcons.get(name)
  if (pending) return pending
  const request = loadDynamicImports()
    .then(({ dynamicIconImports }) => dynamicIconImports[name]())
    .then(({ __iconNode }) => {
      iconNodes.set(name, __iconNode)
      return __iconNode
    })
    .finally(() => pendingIcons.delete(name))
  pendingIcons.set(name, request)
  return request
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
  const [, refresh] = useReducer((revision: number) => revision + 1, 0)

  useEffect(() => {
    if (StaticIcon) return
    if (iconNodes.has(resolvedName)) {
      refresh()
      return
    }
    let active = true
    void loadIcon(resolvedName).then(() => {
      if (active) refresh()
    }).catch((error: unknown) => {
      console.error('Unable to load preset icon', resolvedName, error)
    })
    return () => { active = false }
  }, [StaticIcon, resolvedName])

  if (StaticIcon) return <StaticIcon className={iconClassName} />
  const iconNode = iconNodes.get(resolvedName)
  return iconNode
    ? <Icon iconNode={iconNode} className={iconClassName} />
    : <Circle className={iconClassName} />
}
