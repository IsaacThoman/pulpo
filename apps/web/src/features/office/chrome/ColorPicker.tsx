import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, ChevronDown, Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { contrastingText, GREY_ROW, HUE_ROW, normalizeHexColor, recentColors, rememberColor, THEME_ROW, themeGrid } from './colors'

function themeNames(): string[] {
  return [ui("Black"), ui("White"), ui("Dark blue"), ui("Light grey"), ui("Blue"), ui("Orange"), ui("Green"), ui("Light blue"), ui("Purple"), ui("Light green")]
}

function greyNames(): string[] {
  return [ui("Black"), ui("Dark grey 4"), ui("Dark grey 3"), ui("Dark grey 2"), ui("Dark grey 1"), ui("Grey"), ui("Light grey 1"), ui("Light grey 2"), ui("Light grey 3"), ui("White")]
}

function hueNames(): string[] {
  return [ui("Red berry"), ui("Red"), ui("Orange"), ui("Yellow"), ui("Green"), ui("Cyan"), ui("Cornflower blue"), ui("Blue"), ui("Purple"), ui("Magenta")]
}

/** Names the theme grid's swatches: the colour, then which tint or shade of it. */
function themeSwatchName(name: string, row: number): string {
  if (row === 0) return name
  if (row <= 3) return uit`${name}, lighter ${4 - row}`
  return uit`${name}, darker ${row - 3}`
}

/** Arrow keys move between swatches in a grid of ten columns, as in Docs and Word. */
function moveInGrid(event: KeyboardEvent<HTMLDivElement>) {
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 10, ArrowUp: -10 }[event.key]
  if (!step) return
  const swatches = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-swatch]')]
  const index = swatches.indexOf(document.activeElement as HTMLButtonElement)
  if (index < 0) return
  event.preventDefault()
  swatches[Math.min(swatches.length - 1, Math.max(0, index + step))]?.focus()
}

function Swatch({ color, name, selected, onPick }: { color: string; name: string; selected: boolean; onPick: (color: string) => void }) {
  return (
    <button
      type="button"
      data-swatch={color}
      aria-label={name}
      aria-pressed={selected}
      title={`${name} (${color})`}
      onClick={() => onPick(color)}
      className={cn(
        'grid size-5 place-items-center rounded-full ring-1 ring-black/10 ring-inset transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:ring-white/15',
        selected && 'ring-2 ring-ring ring-offset-1 ring-offset-popover',
      )}
      style={{ backgroundColor: color }}
    >
      {selected && <Check className="size-3" style={{ color: contrastingText(color) }} />}
    </button>
  )
}

/**
 * A colour for text, highlights, fills, or borders. The button shows `icon` with the current
 * colour underneath; the palette has the document theme's colours with their tints and shades,
 * the standard colours, recent custom colours, and a custom colour field.
 */
export function ColorPicker({ label, icon, value, onChange, resetLabel, resetIcon, disabled }: {
  label: string
  icon: ReactNode
  /** `#RRGGBB`, or null for the default (automatic text colour, no highlight). */
  value: string | null
  onChange: (color: string | null) => void
  /** The first row's choice that clears the colour: "Automatic", "None", "Reset". */
  resetLabel: string
  resetIcon?: ReactNode
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const [custom, setCustom] = useState('')
  const current = value ? normalizeHexColor(value) : null
  const pick = (color: string | null) => {
    onChange(color)
    setOpen(false)
  }
  const pickCustom = (color: string) => {
    const normalized = normalizeHexColor(color)
    if (!normalized) return
    setRecent(rememberColor(normalized))
    pick(normalized)
  }
  const grid = themeGrid()
  const names = themeNames()
  const customValid = normalizeHexColor(custom)

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next)
      if (next) {
        setRecent(recentColors())
        setCustom(current ?? '')
      }
    }}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={label}
          title={label}
          onMouseDown={(event) => event.preventDefault()}
          className="flex h-8 shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 data-[state=open]:bg-accent"
        >
          <span className="relative flex flex-col items-center [&_svg]:size-4">
            {icon}
            <span aria-hidden className="mt-px h-[3px] w-4 rounded-full ring-1 ring-border" style={{ backgroundColor: current ?? 'transparent' }} />
          </span>
          <ChevronDown className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3" onCloseAutoFocus={(event) => event.preventDefault()}>
        <div className="flex flex-col gap-3 text-sm">
          <button
            type="button"
            onClick={() => pick(null)}
            className="flex items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            aria-pressed={current === null}
          >
            <span className="grid size-5 place-items-center rounded-full ring-1 ring-border [&_svg]:size-3.5">{resetIcon ?? <X />}</span>
            {resetLabel}
          </button>

          <section aria-label={ui("Theme colors")} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">{ui("Theme")}</h3>
            <div role="group" className="grid grid-cols-10 gap-1" onKeyDown={moveInGrid}>
              {grid.flatMap((row, rowIndex) => row.map((color, column) => (
                <Swatch key={`${rowIndex}:${column}`} color={color} name={themeSwatchName(names[column]!, rowIndex)} selected={current === color} onPick={pick} />
              )))}
            </div>
          </section>

          <section aria-label={ui("Standard colors")} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-muted-foreground">{ui("Standard")}</h3>
            <div role="group" className="grid grid-cols-10 gap-1" onKeyDown={moveInGrid}>
              {GREY_ROW.map((color, index) => <Swatch key={`grey:${color}`} color={color} name={greyNames()[index]!} selected={current === color} onPick={pick} />)}
              {HUE_ROW.map((color, index) => <Swatch key={`hue:${color}`} color={color} name={hueNames()[index]!} selected={current === color} onPick={pick} />)}
            </div>
          </section>

          <section aria-label={ui("Custom colors")} className="flex flex-col gap-1.5">
            <h3 className="text-xs font-medium text-muted-foreground">{ui("Custom")}</h3>
            {recent.length > 0 && (
              <div role="group" className="grid grid-cols-10 gap-1" onKeyDown={moveInGrid}>
                {recent.map((color) => <Swatch key={`recent:${color}`} color={color} name={color} selected={current === color} onPick={pick} />)}
              </div>
            )}
            <form
              className="flex items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault()
                if (customValid) pickCustom(customValid)
              }}
            >
              <label className="relative grid size-8 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-md border" title={ui("Choose a color")}>
                <span className="sr-only">{ui("Choose a color")}</span>
                <Plus className="size-4 text-muted-foreground" />
                <input
                  type="color"
                  className="absolute inset-0 cursor-pointer opacity-0"
                  value={customValid ?? current ?? THEME_ROW[4]}
                  onChange={(event) => setCustom(event.target.value.toUpperCase())}
                />
              </label>
              <Input
                value={custom}
                onChange={(event) => setCustom(event.target.value)}
                aria-label={ui("Hex color")}
                placeholder="#000000"
                spellCheck={false}
                aria-invalid={custom !== '' && !customValid}
                className="h-8 w-28 font-mono text-xs uppercase"
              />
              <span aria-hidden className="size-6 shrink-0 rounded-full ring-1 ring-border" style={{ backgroundColor: customValid ?? 'transparent' }} />
              <Button type="submit" size="sm" variant="secondary" disabled={!customValid}>{ui("Apply")}</Button>
            </form>
          </section>
        </div>
      </PopoverContent>
    </Popover>
  )
}
