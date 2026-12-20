import { lazy, Suspense, useMemo, useState } from 'react'
import {
  Database,
  LayoutGrid,
  Loader2,
  Lock,
  FileSearch,
  ScrollText,
  SlidersHorizontal,
  Bot,
  Sparkles,
  Ticket,
  Mic,
  BrainCircuit,
  Megaphone,
  Palette,
} from 'lucide-react'
import { AuthenticationSection, GeneralSection, InterfaceSection } from './sections-general'
import { DatabaseSection } from './sections-data'
import { OcrSection } from './sections-ocr'
import { LoggingSection } from './sections-logging'
import { AgentSection } from './sections-agent'
import { PersonalizationSection } from './sections-personalization'
import { InviteCodesSection } from './sections-invites'
import { DictationSection } from './sections-dictation'
import { BannersSection } from './sections-banners'
import { ColorThemesSection } from './sections-color-themes'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { ui } from '@/i18n/ui'

const EpisodicMemorySection = lazy(() => import('./sections-episodic-memory').then((module) => ({ default: module.EpisodicMemorySection })))

const SECTIONS = [
  { id: 'general', label: "General", icon: SlidersHorizontal, component: GeneralSection },
  { id: 'auth', label: "Authentication", icon: Lock, component: AuthenticationSection },
  { id: 'interface', label: "Interface", icon: LayoutGrid, component: InterfaceSection },
  { id: 'color-themes', label: "Color themes", icon: Palette, component: ColorThemesSection },
  { id: 'personalization', label: "Personalization", icon: Sparkles, component: PersonalizationSection },
  { id: 'banners', label: "Banners", icon: Megaphone, component: BannersSection },
  { id: 'ocr', label: "OCR", icon: FileSearch, component: OcrSection },
  { id: 'dictation', label: "Dictation", icon: Mic, component: DictationSection },
  { id: 'agent', label: "Agent", icon: Bot, component: AgentSection },
  { id: 'episodic-memory', label: "Episodic Memory", icon: BrainCircuit, component: EpisodicMemorySection },
  { id: 'logging', label: "Logging", icon: ScrollText, component: LoggingSection },
  { id: 'database', label: "Database", icon: Database, component: DatabaseSection },
] as const

type SectionId = (typeof SECTIONS)[number]['id'] | 'invites'

export function AdminSettingsPage() {
  const billingEnabled = useAuth((state) => state.billingEnabled)
  const sections = useMemo(() => billingEnabled
    ? [...SECTIONS, { id: 'invites' as const, label: "Invite Codes", icon: Ticket, component: InviteCodesSection }]
    : [...SECTIONS], [billingEnabled])
  const [active, setActive] = useState<SectionId>('general')
  const current = sections.find((s) => s.id === active) ?? sections[0]!
  const CurrentSection = current.component

  return (
    <div className="@container">
      <div className="flex min-w-0 flex-col gap-6 @[46rem]:flex-row">
        <nav aria-label={ui("Settings sections")} className="settings-section-nav flex min-w-0 shrink-0 gap-1 overflow-x-auto @[46rem]:block @[46rem]:w-44 @[46rem]:space-y-0.5">
          {sections.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-current={active === s.id ? 'page' : undefined}
              onClick={() => setActive(s.id)}
              className={cn(
                'flex shrink-0 cursor-pointer whitespace-nowrap @[46rem]:w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm transition-colors',
                active === s.id
                  ? 'bg-accent font-medium'
                  : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
              )}
            >
              <s.icon className="size-4" aria-hidden />
              {ui(s.label)}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">
          {/* Section cards use h3 titles; this keeps the outline h1 (Admin panel) → h2 → h3. */}
          <h2 className="sr-only">{ui(current.label)}</h2>
          <Suspense fallback={<div className="grid h-40 place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}>
            <CurrentSection />
          </Suspense>
        </div>
      </div>
    </div>
  )
}
