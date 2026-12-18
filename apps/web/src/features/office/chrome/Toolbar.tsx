import type { ComponentProps, ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

/** How a toolbar control names its shortcut: shown in the tooltip, announced through `aria-keyshortcuts`. */
export interface ToolbarShortcut {
  /** For people: "⌘B" or "Ctrl+B". */
  label: string
  /** For assistive technology: "Meta+B" or "Control+B". */
  aria?: string
}

const buttonClass = 'grid size-8 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0'

/** Keeps the editor's selection when a control is clicked; keyboard focus still reaches it. */
const keepEditorFocus = (event: { preventDefault: () => void }) => event.preventDefault()

/**
 * A formatting toolbar: one row that scrolls sideways when the view is narrow (the side panel, a
 * phone), so its controls keep their order and size. Matches the Markdown editor's toolbar.
 */
export function Toolbar({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className={cn('flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}
    >
      {children}
    </div>
  )
}

/** A thin rule between groups of controls. */
export function ToolbarSeparator() {
  return <span role="separator" aria-orientation="vertical" className="mx-1 h-5 w-px shrink-0 bg-border" />
}

/** An icon button; with `active` it is a toggle, announced as pressed or not. */
export function ToolbarButton({ label, shortcut, active, disabled, onClick, className, children }: {
  label: string
  shortcut?: ToolbarShortcut
  /** Undefined for actions; true or false for toggles. */
  active?: boolean
  disabled?: boolean
  onClick: () => void
  className?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-keyshortcuts={shortcut?.aria}
      title={shortcut ? `${label} (${shortcut.label})` : label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={keepEditorFocus}
      onClick={onClick}
      className={cn(buttonClass, active && 'bg-accent text-foreground', className)}
    >
      {children}
    </button>
  )
}

/**
 * A button with a menu beside it, as for text colour or bullet styles: the button repeats the
 * last choice, the arrow opens the others. `menu` is the dropdown's content (menu items).
 */
export function ToolbarSplitButton({ label, menuLabel, shortcut, active, disabled, onClick, menu, menuClassName, children }: {
  label: string
  /** Names the arrow, e.g. "Bullet styles". */
  menuLabel: string
  shortcut?: ToolbarShortcut
  active?: boolean
  disabled?: boolean
  onClick: () => void
  menu: ReactNode
  menuClassName?: string
  children: ReactNode
}) {
  return (
    <span className={cn('flex shrink-0 items-center rounded-md', active && 'bg-accent')}>
      <ToolbarButton label={label} shortcut={shortcut} active={active} disabled={disabled} onClick={onClick} className="w-7 rounded-r-none">{children}</ToolbarButton>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <button type="button" aria-label={menuLabel} title={menuLabel} onMouseDown={keepEditorFocus} className={cn(buttonClass, 'w-4 rounded-l-none [&_svg]:size-3')}>
            <ChevronDown />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className={menuClassName} onCloseAutoFocus={keepEditorFocus}>{menu}</DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

/** A button that only opens a menu, shown with an arrow: alignment, line spacing, insert. */
export function ToolbarMenuButton({ label, disabled, menu, menuClassName, align = 'start', children }: {
  label: string
  disabled?: boolean
  menu: ReactNode
  menuClassName?: string
  align?: ComponentProps<typeof DropdownMenuContent>['align']
  children: ReactNode
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button type="button" aria-label={label} title={label} onMouseDown={keepEditorFocus} className={cn(buttonClass, 'flex w-auto gap-0.5 px-1.5 [&_svg:last-child]:size-3')}>
          {children}
          <ChevronDown />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className={menuClassName} onCloseAutoFocus={keepEditorFocus}>{menu}</DropdownMenuContent>
    </DropdownMenu>
  )
}

export interface ToolbarSelectOption {
  value: string
  label: string
  /** Shown in the list only, e.g. each style in its own look. */
  preview?: ComponentProps<'span'>['style']
}

/** A compact choice from a list: paragraph style, number format, slide layout. */
export function ToolbarSelect({ label, value, options, onChange, onClose, disabled, placeholder, className }: {
  label: string
  value: string | undefined
  options: readonly ToolbarSelectOption[]
  onChange: (value: string) => void
  onClose?: () => void
  disabled?: boolean
  /** Shown when the value is none of the options, e.g. a mixed selection. */
  placeholder?: string
  className?: string
}) {
  return (
    <Select value={value ?? ''} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        aria-label={label}
        title={label}
        size="sm"
        onMouseDown={keepEditorFocus}
        className={cn('h-8 w-32 shrink-0 gap-1 border-transparent bg-transparent px-2 text-sm shadow-none hover:bg-accent focus-visible:border-transparent dark:bg-transparent dark:hover:bg-accent', className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent onCloseAutoFocus={(event) => { keepEditorFocus(event); onClose?.() }}>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span style={option.preview}>{option.label}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
