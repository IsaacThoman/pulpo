import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, Minus, Plus } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { DEFAULT_FONT_FAMILIES, fontStack, FONT_SIZES, stepFontSize } from './fonts'
import { normalizeMenuText } from './menu-model'

/**
 * The font of the selection, from a searchable list that shows each family in its own face. The
 * list holds fonts every Pulpo app can draw (and their Office names, drawn with metric-compatible
 * faces), so text lays out the same for everyone editing.
 */
export function FontPicker({ value, onChange, fonts = DEFAULT_FONT_FAMILIES, disabled, className }: {
  /** The family at the selection; empty for a selection mixing several. */
  value: string
  onChange: (family: string) => void
  fonts?: readonly string[]
  disabled?: boolean
  className?: string
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const matches = fonts.filter((font) => normalizeMenuText(font).includes(normalizeMenuText(query)))
  const pick = (font: string) => {
    onChange(font)
    setOpen(false)
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = Math.min(matches.length - 1, Math.max(0, active + (event.key === 'ArrowDown' ? 1 : -1)))
      setActive(next)
      list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const font = matches[active]
      if (font) pick(font)
    }
  }

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next)
      setQuery('')
      setActive(Math.max(0, fonts.indexOf(value)))
    }}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={ui("Font")}
          title={ui("Font")}
          onMouseDown={(event) => event.preventDefault()}
          className={cn('flex h-8 w-32 shrink-0 cursor-pointer items-center justify-between gap-1 rounded-md px-2 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 data-[state=open]:bg-accent', className)}
        >
          <span className="truncate" style={{ fontFamily: value ? fontStack(value) : undefined }}>{value || '—'}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5" onCloseAutoFocus={(event) => event.preventDefault()}>
        <Input
          autoFocus
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0) }}
          onKeyDown={onKeyDown}
          placeholder={ui("Search fonts")}
          aria-label={ui("Search fonts")}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={matches[active] ? `${listId}-${active}` : undefined}
          className="mb-1.5 h-8"
        />
        <div ref={list} id={listId} role="listbox" aria-label={ui("Fonts")} className="max-h-72 overflow-y-auto">
          {matches.length === 0 && <p className="px-2 py-3 text-center text-sm text-muted-foreground">{ui("No fonts found")}</p>}
          {matches.map((font, index) => (
            <div
              key={font}
              id={`${listId}-${index}`}
              data-index={index}
              role="option"
              aria-selected={font === value}
              onPointerMove={() => setActive(index)}
              onClick={() => pick(font)}
              className={cn('flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-[15px]', index === active && 'bg-accent text-accent-foreground')}
            >
              <Check className={cn('size-4 shrink-0', font === value ? 'opacity-100' : 'opacity-0')} />
              <span className="truncate" style={{ fontFamily: fontStack(font) }}>{font}</span>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The size of the selection's text in points: smaller and larger by the usual steps, a field to
 * type any size, and a list of common sizes.
 */
export function FontSizeInput({ value, onChange, min = 1, max = 400, disabled }: {
  /** Null for a selection mixing several sizes. */
  value: number | null
  onChange: (size: number) => void
  min?: number
  max?: number
  disabled?: boolean
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const shown = draft ?? (value === null ? '' : String(value))
  const commit = (text: string) => {
    setDraft(null)
    const size = Number.parseFloat(text.replace(',', '.'))
    if (Number.isFinite(size)) onChange(Math.min(max, Math.max(min, Math.round(size * 2) / 2)))
  }
  const step = (direction: 1 | -1) => onChange(stepFontSize(value ?? 11, direction, min, max))
  const button = 'grid size-6 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-3.5'
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <button type="button" className={button} aria-label={ui("Decrease font size")} title={ui("Decrease font size")} disabled={disabled || (value !== null && value <= min)} onMouseDown={(event) => event.preventDefault()} onClick={() => step(-1)}><Minus /></button>
      <Popover open={open} onOpenChange={setOpen}>
        {/* An anchor, not a trigger: a trigger would make the field a button you can't type in. */}
        <PopoverAnchor asChild>
          <input
            ref={field}
            type="text"
            value={shown}
            disabled={disabled}
            inputMode="decimal"
            aria-label={ui("Font size")}
            aria-haspopup="listbox"
            aria-expanded={open}
            title={ui("Font size")}
            onChange={(event) => setDraft(event.target.value)}
            onClick={() => setOpen(true)}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={() => { if (draft !== null) commit(draft) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); commit(shown); setOpen(false) }
              if (event.key === 'Escape') { setDraft(null); setOpen(false) }
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); step(event.key === 'ArrowUp' ? 1 : -1) }
            }}
            className="h-7 w-10 rounded-md border bg-transparent text-center text-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40"
          />
        </PopoverAnchor>
        <PopoverContent
          align="center"
          className="w-20 p-1"
          // Typing stays in the field; a press on the field is not a click outside.
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => { if (field.current?.contains(event.target as Node)) event.preventDefault() }}
        >
          <div role="listbox" aria-label={ui("Font sizes")} className="max-h-64 overflow-y-auto">
            {FONT_SIZES.map((size) => (
              <div
                key={size}
                role="option"
                aria-selected={size === value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { onChange(size); setDraft(null); setOpen(false) }}
                className={cn('cursor-pointer rounded-sm px-2 py-1 text-center text-sm tabular-nums hover:bg-accent', size === value && 'bg-accent font-medium')}
              >
                {size}
              </div>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <button type="button" className={button} aria-label={ui("Increase font size")} title={ui("Increase font size")} disabled={disabled || (value !== null && value >= max)} onMouseDown={(event) => event.preventDefault()} onClick={() => step(1)}><Plus /></button>
    </span>
  )
}
