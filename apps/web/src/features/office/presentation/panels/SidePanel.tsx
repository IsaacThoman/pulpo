import { useRef, useState, type ReactNode } from 'react'
import { FlipHorizontal2, FlipVertical2, ImageUp, Lock, LockOpen, RotateCcw, RotateCw, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { Background, Deck, Slide, SlideElement, Transition } from '@pulpo/office/presentation'
import { partChain, resolveColor, rgbaCss } from '@pulpo/office/presentation/render'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { activeLocale, ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { ColorPicker } from '@/features/office/chrome/ColorPicker'
import { ToolbarSelect } from '@/features/office/chrome/Toolbar'
import { TRANSITIONS, transitionLabel, type TransitionKind } from '../catalog'
import type { PanelKind } from '../controller'
import { useController, useDeck, useWorkspace, useWorkspaceActions } from '../hooks'
import { PICTURE_TYPES } from '../assets'
import { EMU_PER_CM, EMU_PER_INCH, type Box } from '../model/geometry'
import { elementBox, isLine } from '../model/ops'
import { currentThemeKey, deckThemeChoice, presetChoice, THEME_PRESETS, themeKey, type ThemeChoice } from '../model/themes'

function panelTitle(kind: PanelKind): string {
  switch (kind) {
    case 'format': return ui("Format options")
    case 'theme': return ui("Themes")
    case 'transition': return ui("Transition")
    case 'background': return ui("Slide background")
  }
}

/**
 * The side panel beside the stage (Format options, Themes, Transition, Background), as in Google
 * Slides. In a narrow view it covers the stage.
 */
export function SidePanel({ kind, editable, overlay }: { kind: PanelKind; editable: boolean; overlay: boolean }) {
  const controller = useController()
  return (
    <aside
      aria-label={panelTitle(kind)}
      data-side-panel={kind}
      className={cn('flex min-h-0 w-72 shrink-0 flex-col border-l bg-background', overlay && 'absolute inset-y-0 right-0 z-20 w-full max-w-80 shadow-lg')}
    >
      <div className="flex h-11 shrink-0 items-center justify-between border-b pr-1.5 pl-4">
        <h2 className="text-sm font-medium">{panelTitle(kind)}</h2>
        <Button size="icon-sm" variant="ghost" aria-label={ui("Close")} onClick={() => controller.setPanel(null)}><X /></Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {kind === 'format' && <FormatOptions editable={editable} />}
        {kind === 'theme' && <ThemeOptions editable={editable} />}
        {kind === 'transition' && <TransitionOptions editable={editable} />}
        {kind === 'background' && <BackgroundOptions editable={editable} />}
      </div>
    </aside>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-b px-4 py-4 last:border-b-0">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  )
}

/** A number field that commits on Enter or leaving it. */
function NumberField({ label, value, onCommit, unit, step = 0.01, disabled, min }: {
  label: string
  value: number | null
  onCommit: (value: number) => void
  unit?: string
  step?: number
  disabled?: boolean
  min?: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const shown = draft ?? (value === null ? '' : String(Math.round(value * 100) / 100))
  const commit = () => {
    if (draft === null) return
    const parsed = Number.parseFloat(draft.replace(',', '.'))
    setDraft(null)
    if (Number.isFinite(parsed) && (min === undefined || parsed >= min)) onCommit(parsed)
  }
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <span className="relative">
        <Input
          type="text"
          inputMode="decimal"
          value={shown}
          step={step}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
            if (event.key === 'Escape') setDraft(null)
          }}
          className={cn('h-8 text-sm text-foreground', unit && 'pr-8')}
        />
        {unit && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs">{unit}</span>}
      </span>
    </label>
  )
}

/* ------------------------------------------------------------------ format options */

function FormatOptions({ editable }: { editable: boolean }) {
  const controller = useController()
  const actions = useWorkspaceActions()
  const deck = useDeck()
  const { slideId, selection } = useWorkspace(useShallow((state) => ({ slideId: state.slideId, selection: state.selection })))
  const [locked, setLocked] = useState(false)
  const slide = deck.slides.find((item) => item.id === slideId)
  const selected = slide ? slide.elements.filter((element) => selection.includes(element.id)) : []
  if (!slide || !selected.length) {
    return <p className="px-4 py-6 text-sm text-muted-foreground">{ui("Select an object on the slide to format it.")}</p>
  }
  const metric = activeLocale() === 'es-ES'
  const unitSize = metric ? EMU_PER_CM : EMU_PER_INCH
  const unit = metric ? 'cm' : 'in'
  const single = selected.length === 1 ? selected[0]! : undefined
  const box = single ? elementBox(deck, slide, single) : null
  const ro = !editable
  const setBox = (patch: Partial<Box>) => {
    if (!single || !box) return
    let next = { ...box, ...patch }
    if (locked && box.w > 0 && box.h > 0) {
      if (patch.w !== undefined && patch.h === undefined) next = { ...next, h: Math.round(box.h * (patch.w / box.w)) }
      if (patch.h !== undefined && patch.w === undefined) next = { ...next, w: Math.round(box.w * (patch.h / box.h)) }
    }
    controller.setBoxes([{ id: single.id, box: next }])
  }
  const textShape = selected.find((element): element is Extract<SlideElement, { type: 'shape' }> => element.type === 'shape' && !element.connector && !isLine(element))
  const body = textShape?.text?.body
  const autofit = body?.autofit?.kind ?? (textShape?.textBox ? 'shape' : 'none')
  const insets = { l: body?.insets?.l ?? 91_440, t: body?.insets?.t ?? 45_720, r: body?.insets?.r ?? 91_440, b: body?.insets?.b ?? 45_720 }
  return (
    <div data-format-options="">
      {single && box && (
        <Section title={ui("Size & rotation")}>
          <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
            <NumberField label={ui("Width")} unit={unit} value={box.w / unitSize} min={0.01} disabled={ro} onCommit={(value) => setBox({ w: Math.round(value * unitSize) })} />
            <NumberField label={ui("Height")} unit={unit} value={box.h / unitSize} min={0} disabled={ro} onCommit={(value) => setBox({ h: Math.round(value * unitSize) })} />
            <Button size="icon-sm" variant="ghost" aria-pressed={locked} aria-label={ui("Lock aspect ratio")} title={ui("Lock aspect ratio")} onClick={() => setLocked(!locked)} className="mb-0.5">
              {locked ? <Lock /> : <LockOpen />}
            </Button>
          </div>
          <div className="grid grid-cols-[1fr_auto] items-end gap-2">
            <NumberField label={ui("Angle")} unit="°" value={box.rot} step={1} disabled={ro} onCommit={(value) => setBox({ rot: ((value % 360) + 360) % 360 })} />
            <div className="flex gap-0.5">
              <Button size="icon-sm" variant="ghost" aria-label={ui("Rotate counter-clockwise 90°")} title={ui("Rotate counter-clockwise 90°")} disabled={ro} onClick={() => controller.rotate(-90)}><RotateCcw /></Button>
              <Button size="icon-sm" variant="ghost" aria-label={ui("Rotate clockwise 90°")} title={ui("Rotate clockwise 90°")} disabled={ro} onClick={() => controller.rotate(90)}><RotateCw /></Button>
              <Button size="icon-sm" variant="ghost" aria-label={ui("Flip horizontally")} title={ui("Flip horizontally")} disabled={ro} onClick={() => controller.flip('h')}><FlipHorizontal2 /></Button>
              <Button size="icon-sm" variant="ghost" aria-label={ui("Flip vertically")} title={ui("Flip vertically")} disabled={ro} onClick={() => controller.flip('v')}><FlipVertical2 /></Button>
            </div>
          </div>
        </Section>
      )}
      {single && box && (
        <Section title={ui("Position")}>
          <div className="grid grid-cols-2 gap-2">
            <NumberField label={ui("X")} unit={unit} value={box.x / unitSize} disabled={ro} onCommit={(value) => setBox({ x: Math.round(value * unitSize) })} />
            <NumberField label={ui("Y")} unit={unit} value={box.y / unitSize} disabled={ro} onCommit={(value) => setBox({ y: Math.round(value * unitSize) })} />
          </div>
        </Section>
      )}
      {textShape && (
        <Section title={ui("Text fitting")}>
          <div role="radiogroup" aria-label={ui("Autofit")} className="flex flex-col gap-1.5">
            {([['none', ui("Do not autofit")], ['normal', ui("Shrink text on overflow")], ['shape', ui("Resize shape to fit text")]] as const).map(([value, name]) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input type="radio" name="autofit" className="accent-sky-600" checked={autofit === value} disabled={ro} onChange={() => controller.setAutofit(value)} />
                {name}
              </label>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <NumberField label={ui("Padding top")} unit={unit} value={insets.t / unitSize} min={0} disabled={ro} onCommit={(value) => controller.setBodyProps({ insets: { ...insets, t: Math.round(value * unitSize) } })} />
            <NumberField label={ui("Padding bottom")} unit={unit} value={insets.b / unitSize} min={0} disabled={ro} onCommit={(value) => controller.setBodyProps({ insets: { ...insets, b: Math.round(value * unitSize) } })} />
            <NumberField label={ui("Padding left")} unit={unit} value={insets.l / unitSize} min={0} disabled={ro} onCommit={(value) => controller.setBodyProps({ insets: { ...insets, l: Math.round(value * unitSize) } })} />
            <NumberField label={ui("Padding right")} unit={unit} value={insets.r / unitSize} min={0} disabled={ro} onCommit={(value) => controller.setBodyProps({ insets: { ...insets, r: Math.round(value * unitSize) } })} />
          </div>
        </Section>
      )}
      {single && (
        <Section title={ui("Alt text")}>
          <p className="text-sm text-muted-foreground">{single.descr || ui("No description")}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={ro} onClick={() => controller.openDialog({ kind: 'alt', elementId: single.id })}>{ui("Edit alt text")}</Button>
            {single.type === 'picture' && <Button size="sm" variant="outline" disabled={ro} onClick={() => actions.pickReplacement(single.id)}><ImageUp />{ui("Replace image")}</Button>}
          </div>
        </Section>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ background */

function backgroundHex(deck: Deck, slide: Slide | undefined): string | null {
  const fill = slide?.background?.fill
  if (!slide || fill?.kind !== 'solid') return null
  const rgba = resolveColor(fill.color, partChain(deck, { slide }).colors)
  if (!rgba) return null
  const css = rgbaCss([rgba[0], rgba[1], rgba[2], 1])
  return css.startsWith('#') ? css.toUpperCase() : null
}

function BackgroundOptions({ editable }: { editable: boolean }) {
  const controller = useController()
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const slide = deck.slides.find((item) => item.id === slideId)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const ro = !editable
  const own = slide?.background
  const setImage = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    try {
      const asset = await controller.assets.upload(file)
      controller.setBackground({ fill: { kind: 'image', image: asset, stretch: { l: 0, t: 0, r: 0, b: 0 } } })
    } catch {
      // The upload's own notice explains; the background stays as it was.
    } finally {
      setBusy(false)
    }
  }
  return (
    <div data-background-options="">
      <Section title={ui("Color")}>
        <div className="flex items-center gap-2">
          <ColorPicker
            label={ui("Background color")}
            icon={<span className="size-4 rounded-sm ring-1 ring-border" style={{ background: backgroundHex(deck, slide) ?? 'transparent' }} />}
            value={backgroundHex(deck, slide)}
            onChange={(hex) => controller.setBackground(hex ? { fill: { kind: 'solid', color: { kind: 'srgb', hex: hex.slice(1) } } } : undefined)}
            resetLabel={ui("Theme background")}
            disabled={ro}
          />
          <span className="text-sm">{ui("Background color")}</span>
        </div>
      </Section>
      <Section title={ui("Image")}>
        <input ref={input} type="file" accept={PICTURE_TYPES.join(',')} hidden onChange={(event) => { void setImage(event.target.files?.[0]); event.target.value = '' }} />
        <Button size="sm" variant="outline" disabled={ro || busy} onClick={() => input.current?.click()}><ImageUp />{ui("Choose image")}</Button>
      </Section>
      <Section title={ui("Apply")}>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={ro || !own} onClick={() => controller.setBackground(undefined)}>{ui("Reset to theme")}</Button>
          <Button size="sm" variant="outline" disabled={ro} onClick={() => controller.setBackground(own as Background | undefined, true)}>{ui("Apply to all slides")}</Button>
        </div>
      </Section>
    </div>
  )
}

/* ------------------------------------------------------------------ themes */

function themeLabel(choice: ThemeChoice): string {
  switch (choice.name) {
    case 'Pulpo Dark': return ui("Pulpo Dark")
    case 'Forest': return ui("Forest")
    case 'Ocean': return ui("Ocean")
    case 'Paper': return ui("Paper")
    default: return choice.name
  }
}

function ThemeSwatch({ choice }: { choice: ThemeChoice }) {
  const resolve = (name: string) => `#${choice.colors[choice.clrMap[name] ?? name] ?? '888888'}`
  const background = resolve('bg1')
  const text = resolve('tx1')
  return (
    <div className="relative flex aspect-video w-full flex-col justify-center overflow-hidden rounded-[3px] px-3 ring-1 ring-border" style={{ background }} aria-hidden="true">
      <span className="truncate text-base leading-tight" style={{ color: text, fontFamily: `"${choice.major}", sans-serif` }}>{themeLabel(choice)}</span>
      <span className="truncate text-[10px]" style={{ color: text, opacity: 0.75, fontFamily: `"${choice.minor}", sans-serif` }}>{`${choice.major} / ${choice.minor}`}</span>
      <span className="absolute right-0 bottom-0 left-0 flex h-1.5">
        {['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map((name) => <span key={name} className="flex-1" style={{ background: resolve(name) }} />)}
      </span>
    </div>
  )
}

function ThemeOptions({ editable }: { editable: boolean }) {
  const controller = useController()
  const actions = useWorkspaceActions()
  const deck = useDeck()
  const imported = useWorkspace((state) => state.importedThemes)
  const current = currentThemeKey(deck)
  const own = deckThemeChoice(deck)
  const choices: Array<{ id: string; choice: ThemeChoice }> = []
  const seen = new Set<string>()
  const add = (id: string, choice: ThemeChoice) => {
    const key = themeKey(choice)
    if (seen.has(key)) return
    seen.add(key)
    choices.push({ id, choice })
  }
  if (own) add('deck', own)
  imported.forEach((choice, index) => add(`imported-${index}`, choice))
  for (const preset of THEME_PRESETS) add(preset.id, presetChoice(preset))
  return (
    <div className="flex flex-col gap-3 p-4" data-theme-options="">
      <div className="grid grid-cols-2 gap-3">
        {choices.map(({ id, choice }) => {
          const selected = themeKey(choice) === current
          return (
            <button
              key={id}
              type="button"
              data-theme-choice={id}
              aria-pressed={selected}
              disabled={!editable}
              onClick={() => controller.applyTheme(choice)}
              className={cn('flex flex-col gap-1 rounded-md p-1 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60', selected && 'bg-accent ring-2 ring-sky-500')}
            >
              <ThemeSwatch choice={choice} />
              <span className="truncate px-0.5">{themeLabel(choice)}</span>
            </button>
          )
        })}
      </div>
      <Button size="sm" variant="outline" disabled={!editable} onClick={() => actions.pickTheme()}>{ui("Import theme")}</Button>
    </div>
  )
}

/* ------------------------------------------------------------------ transitions */

const DIRECTIONS = ['l', 'r', 'u', 'd'] as const

function directionLabel(direction: (typeof DIRECTIONS)[number]): string {
  switch (direction) {
    case 'l': return ui("From right")
    case 'r': return ui("From left")
    case 'u': return ui("From bottom")
    case 'd': return ui("From top")
  }
}

function TransitionOptions({ editable }: { editable: boolean }) {
  const controller = useController()
  const deck = useDeck()
  const slideId = useWorkspace((state) => state.slideId)
  const slide = deck.slides.find((item) => item.id === slideId)
  const transition = slide?.transition
  const kind = (TRANSITIONS as readonly string[]).includes(transition?.type ?? 'none') ? (transition?.type ?? 'none') as TransitionKind : 'fade'
  const duration = transition?.durationMs ?? (transition?.speed === 'slow' ? 1000 : transition?.speed === 'fast' ? 500 : 700)
  const direction = (transition?.options?.dir ?? 'l') as (typeof DIRECTIONS)[number]
  const ro = !editable
  const write = (patch: Partial<Transition> & { dir?: string }, all = false) => {
    const { dir, ...rest } = patch
    const type = rest.type ?? kind
    if (type === 'none' && !all) {
      controller.setTransition(undefined)
      return
    }
    const options = ['push', 'wipe', 'cover'].includes(type) ? { dir: dir ?? direction } : undefined
    const next: Transition = {
      type,
      durationMs: rest.durationMs ?? duration,
      ...(options ? { options } : {}),
      ...(transition?.advanceAfterMs !== undefined && !('advanceAfterMs' in patch) ? { advanceAfterMs: transition.advanceAfterMs } : {}),
      ...(rest.advanceAfterMs !== undefined ? { advanceAfterMs: rest.advanceAfterMs } : {}),
    }
    controller.setTransition(type === 'none' ? undefined : next, all)
  }
  const after = transition?.advanceAfterMs
  return (
    <div data-transition-options="">
      <Section title={ui("Slide transition")}>
        <div className="flex flex-col gap-1">
          <Label className="text-xs text-muted-foreground">{ui("Effect")}</Label>
          <ToolbarSelect
            label={ui("Transition effect")}
            value={transition ? kind : 'none'}
            options={TRANSITIONS.map((value) => ({ value, label: transitionLabel(value) }))}
            onChange={(value) => write({ type: value })}
            disabled={ro}
            className="w-full border-input"
          />
        </div>
        {['push', 'wipe', 'cover'].includes(kind) && transition && (
          <div className="flex flex-col gap-1">
            <Label className="text-xs text-muted-foreground">{ui("Direction")}</Label>
            <ToolbarSelect label={ui("Direction")} value={direction} options={DIRECTIONS.map((value) => ({ value, label: directionLabel(value) }))} onChange={(value) => write({ dir: value })} disabled={ro} className="w-full border-input" />
          </div>
        )}
        {transition && (
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            {ui("Duration: {{seconds}} s", { seconds: (duration / 1000).toFixed(1) })}
            <input type="range" min={200} max={3000} step={100} value={duration} disabled={ro} onChange={(event) => write({ durationMs: Number(event.target.value) })} className="accent-sky-600" />
          </label>
        )}
      </Section>
      <Section title={ui("Advance")}>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-sky-600" checked={after !== undefined} disabled={ro} onChange={(event) => write(event.target.checked ? { advanceAfterMs: 5000, type: transition?.type ?? 'cut' } : { advanceAfterMs: undefined })} />
          {ui("Advance automatically")}
        </label>
        {after !== undefined && (
          <NumberField label={ui("After (seconds)")} value={after / 1000} min={0} disabled={ro} onCommit={(value) => write({ advanceAfterMs: Math.round(value * 1000) })} />
        )}
      </Section>
      <Section title={ui("Apply")}>
        <Button size="sm" variant="outline" disabled={ro} onClick={() => controller.setTransition(transition, true)}>{ui("Apply to all slides")}</Button>
      </Section>
    </div>
  )
}
