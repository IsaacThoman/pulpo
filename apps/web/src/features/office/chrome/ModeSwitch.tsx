import { ChevronDown } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ui, uit } from '@/i18n/ui'
import { OFFICE_EDIT_MODE_ICONS, officeEditModeDescription, officeEditModeLabel, OFFICE_EDIT_MODES, type OfficeEditMode } from './modes'

/**
 * Editing, Suggesting, or Viewing, in the header as in Google Docs. Lists only the modes the
 * editor supports; while the document can't be edited (offline before its first sync, trashed)
 * it shows Viewing and is disabled.
 */
export function ModeSwitch({ mode, onChange, modes = OFFICE_EDIT_MODES, disabled }: {
  mode: OfficeEditMode
  onChange: (mode: OfficeEditMode) => void
  modes?: readonly OfficeEditMode[]
  disabled?: boolean
}) {
  const Icon = OFFICE_EDIT_MODE_ICONS[mode]
  return (
    <DropdownMenu modal={false}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild disabled={disabled}>
            <button
              type="button"
              aria-label={uit`Mode, ${officeEditModeLabel(mode)}`}
              className="flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-accent [&_svg]:size-4"
            >
              <Icon className={mode === 'suggesting' ? 'text-sky-600 dark:text-sky-400' : undefined} />
              <span className="@max-[40rem]/header:hidden">{officeEditModeLabel(mode)}</span>
              <ChevronDown className="size-3.5!" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">{ui("Mode")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuRadioGroup value={mode} onValueChange={(next) => onChange(next as OfficeEditMode)}>
          {modes.map((candidate) => {
            const ItemIcon = OFFICE_EDIT_MODE_ICONS[candidate]
            return (
              <DropdownMenuRadioItem key={candidate} value={candidate} className="items-start py-2">
                <ItemIcon className="mt-0.5" />
                <span className="flex flex-col">
                  <span className="font-medium">{officeEditModeLabel(candidate)}</span>
                  <span className="text-xs text-muted-foreground">{officeEditModeDescription(candidate)}</span>
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
