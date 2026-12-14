import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { MenuEntries } from '@/features/office/chrome/MenuBar'
import type { OfficeMenuEntry } from '@/features/office/chrome/menu-model'

export interface ContextMenuState {
  /** Where it opens, in client coordinates. */
  x: number
  y: number
}

/**
 * A right-click menu at a point, with the same items and look as the menu bar's menus. Focus goes
 * back to `returnFocus` (the stage or the filmstrip) when it closes.
 */
export function ContextMenu({ state, entries, onClose, returnFocus }: {
  state: ContextMenuState
  entries: readonly OfficeMenuEntry[]
  onClose: () => void
  returnFocus?: () => void
}) {
  return (
    <DropdownMenu open modal={false} onOpenChange={(open) => { if (!open) onClose() }}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden="true" className="pointer-events-none fixed size-0" style={{ left: state.x, top: state.y }} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={2}
        data-presentation-context-menu=""
        className="max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height))] min-w-56 overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus?.()
        }}
      >
        <MenuEntries entries={entries} choose={(run) => () => { onClose(); run() }} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
