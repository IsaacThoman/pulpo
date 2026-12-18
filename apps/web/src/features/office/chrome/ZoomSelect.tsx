import { ChevronDown } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'

const DEFAULT_ZOOM_LEVELS: readonly number[] = [50, 75, 90, 100, 125, 150, 200]

/** A zoom that follows the view instead of a fixed percentage: "Fit width", "Fit page". */
export interface ZoomFit {
  value: string
  label: string
}

const NO_FITS: readonly ZoomFit[] = []

/**
 * The zoom of a page, sheet, or slide. `value` is a percentage, or a fit's value. With a fit, the
 * button shows `percent` (what the fit works out to) when given.
 */
export function ZoomSelect({ value, onChange, levels = DEFAULT_ZOOM_LEVELS, fits = NO_FITS, percent, disabled, className }: {
  value: number | string
  onChange: (value: number | string) => void
  levels?: readonly number[]
  fits?: readonly ZoomFit[]
  /** The percentage a fit currently shows at. */
  percent?: number
  disabled?: boolean
  className?: string
}) {
  const fit = fits.find((candidate) => candidate.value === value)
  const shown = typeof value === 'number' ? `${Math.round(value)}%` : percent ? `${Math.round(percent)}%` : fit?.label ?? ''
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={uit`Zoom, ${shown}`}
          title={ui("Zoom")}
          onMouseDown={(event) => event.preventDefault()}
          className={cn('flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-sm tabular-nums text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 data-[state=open]:bg-accent', className)}
        >
          {shown}
          <ChevronDown className="size-3.5" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-36" onCloseAutoFocus={(event) => event.preventDefault()}>
        <DropdownMenuRadioGroup value={String(value)} onValueChange={(next) => onChange(fits.some((candidate) => candidate.value === next) ? next : Number(next))}>
          {fits.map((candidate) => <DropdownMenuRadioItem key={candidate.value} value={candidate.value}>{candidate.label}</DropdownMenuRadioItem>)}
          {fits.length > 0 && <DropdownMenuSeparator />}
          {levels.map((level) => <DropdownMenuRadioItem key={level} value={String(level)} className="tabular-nums">{level}%</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
