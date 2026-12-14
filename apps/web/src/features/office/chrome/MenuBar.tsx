import { useEffect, useId, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { Menu as MenuIcon, Search } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { searchMenus, type OfficeMenu, type OfficeMenuEntry } from './menu-model'
import { matchesShortcut, officeShortcutLabel, type OfficeShortcut } from './use-office-shortcuts'

/** Alt+/ (Option+/ on a Mac) opens the menu search, as in Google Docs. */
const SEARCH_SHORTCUT: OfficeShortcut = { key: '/', alt: true, run: () => undefined }

/**
 * Runs an item's action after its menu has closed, and keeps the menu from taking focus back to
 * its trigger: the action (formatting, inserting) usually moves focus into the document.
 */
function useSelection(): { chose: MutableRefObject<boolean>; choose: (run: () => void) => () => void } {
  const chose = useRef(false)
  return {
    chose,
    choose: (run) => () => {
      chose.current = true
      run()
    },
  }
}

/**
 * A menu's entries. `inline` (the folded menu of a narrow view) lists a submenu's items under its
 * name instead of in a flyout, which has no room to open beside the menu there.
 */
export function MenuEntries({ entries, choose, inline = false, disabled = false }: {
  entries: readonly OfficeMenuEntry[]
  choose: (run: () => void) => () => void
  inline?: boolean
  /** Set for the items of a disabled submenu shown inline. */
  disabled?: boolean
}) {
  return entries.map((entry, index) => {
    if (entry.type === 'separator') return <DropdownMenuSeparator key={`separator:${index}`} />
    if (entry.type === 'submenu') {
      const Icon = entry.icon
      if (inline) {
        return (
          <DropdownMenuGroup key={entry.id} aria-label={entry.label}>
            <DropdownMenuLabel inset className="pt-2 pb-1 text-xs font-normal text-muted-foreground">{entry.label}</DropdownMenuLabel>
            <MenuEntries entries={entry.items} choose={choose} inline disabled={disabled || entry.disabled} />
          </DropdownMenuGroup>
        )
      }
      return (
        <DropdownMenuSub key={entry.id}>
          <DropdownMenuSubTrigger disabled={disabled || entry.disabled} data-menu-item={entry.id}>
            {Icon ? <Icon /> : <span className="size-4" />}
            {entry.label}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-56">
            <MenuEntries entries={entry.items} choose={choose} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )
    }
    const Icon = entry.icon
    if (entry.checked !== undefined) {
      return (
        <DropdownMenuCheckboxItem key={entry.id} data-menu-item={entry.id} checked={entry.checked} disabled={disabled || entry.disabled} onSelect={choose(entry.onSelect)}>
          {entry.label}
          {entry.shortcut && <DropdownMenuShortcut>{entry.shortcut}</DropdownMenuShortcut>}
        </DropdownMenuCheckboxItem>
      )
    }
    return (
      <DropdownMenuItem key={entry.id} data-menu-item={entry.id} disabled={disabled || entry.disabled} onSelect={choose(entry.onSelect)}>
        {Icon ? <Icon /> : <span className="size-4" />}
        {entry.label}
        {entry.shortcut && <DropdownMenuShortcut>{entry.shortcut}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    )
  })
}

/** Search the menus: type part of a command's name and run it, from anywhere in the editor. */
function MenuSearch({ menus, open, onOpenChange }: { menus: readonly OfficeMenu[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const { chose, choose } = useSelection()
  const results = searchMenus(menus, query)
  const runAt = (index: number) => {
    const result = results[index]
    if (!result || result.item.disabled) return
    onOpenChange(false)
    choose(result.item.onSelect)()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (results.length) setActive((current) => (current + (event.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      runAt(active)
    }
  }
  const shortcut = officeShortcutLabel(SEARCH_SHORTCUT)
  const hideSearchText = menus.length >= 8 ? '@max-[52rem]/menubar:hidden' : '@max-[44rem]/menubar:hidden'

  return (
    <Popover open={open} onOpenChange={(next) => { onOpenChange(next); setQuery(''); setActive(0) }}>
      <PopoverAnchor asChild>
        <button
          ref={anchor}
          type="button"
          onClick={() => onOpenChange(!open)}
          aria-label={ui("Search the menus")}
          aria-keyshortcuts="Alt+/"
          title={`${ui("Search the menus")} (${shortcut})`}
          aria-expanded={open}
          className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-expanded:bg-accent"
        >
          <Search className="size-3.5" />
          <span className={hideSearchText}>{ui("Search the menus")}</span>
          <kbd className={cn('font-sans text-xs tracking-widest text-muted-foreground/80', hideSearchText)}>{shortcut}</kbd>
        </button>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-80 p-1.5"
        // The button toggles the search itself; a press on it is not a click outside.
        onInteractOutside={(event) => { if (anchor.current?.contains(event.target as Node)) event.preventDefault() }}
        onCloseAutoFocus={(event) => {
          if (chose.current) event.preventDefault()
          chose.current = false
        }}
      >
        <Input
          autoFocus
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0) }}
          onKeyDown={onKeyDown}
          placeholder={ui("Search the menus")}
          aria-label={ui("Search the menus")}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
          className="h-8"
        />
        <div id={listId} role="listbox" aria-label={ui("Menu commands")} className="mt-1 max-h-80 overflow-y-auto empty:hidden">
          {query.trim() && results.length === 0 && <p className="px-2 py-3 text-center text-sm text-muted-foreground">{ui("No matching commands")}</p>}
          {results.map((result, index) => {
            const Icon = result.item.icon
            return (
              <div
                key={`${result.path.join('/')}/${result.item.id}`}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === active}
                aria-disabled={result.item.disabled || undefined}
                onPointerMove={() => setActive(index)}
                onClick={() => runAt(index)}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground',
                  index === active && 'bg-accent text-accent-foreground',
                  result.item.disabled && 'cursor-default opacity-50',
                )}
              >
                {Icon ? <Icon /> : <span className="size-4 shrink-0" />}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{result.item.label}</span>
                  <span className="truncate text-xs text-muted-foreground">{result.path.join(' › ')}</span>
                </span>
                {result.item.shortcut && <span className="ml-auto text-xs tracking-widest text-muted-foreground">{result.item.shortcut}</span>}
              </div>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * An editor's menu bar (File, Edit, View, Insert, Format…) with a "Search the menus" box, as in
 * Google Docs. It behaves as a menu bar: arrow keys move between menus, and once one is open,
 * hovering or arrowing to another opens that one. In a narrow view (the side panel, a phone) the
 * menus fold into one Menus button listing every menu's commands, and the search keeps only its
 * icon.
 */
export function MenuBar({ menus, className }: { menus: readonly OfficeMenu[]; className?: string }) {
  // Leave room for all eight menu titles in Spanish, including Herramientas.
  const fullBar = menus.length >= 8
  const [openId, setOpenId] = useState<string | null>(null)
  const [focused, setFocused] = useState(0)
  const [searching, setSearching] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const triggers = useRef<Array<HTMLButtonElement | null>>([])
  // Set while switching menus (arrow keys, pointing), so the closing one doesn't take focus back.
  const switching = useRef(false)
  const { chose, choose } = useSelection()

  // Alt+/ anywhere in this editor (not another view's) opens the search.
  useEffect(() => {
    const scope: HTMLElement | Document = root.current?.closest<HTMLElement>('[data-office-editor]') ?? document
    const onKeyDown = (event: Event) => {
      const key = event as globalThis.KeyboardEvent
      if (key.defaultPrevented || !matchesShortcut(key, SEARCH_SHORTCUT)) return
      key.preventDefault()
      setOpenId(null)
      setSearching(true)
    }
    scope.addEventListener('keydown', onKeyDown)
    return () => scope.removeEventListener('keydown', onKeyDown)
  }, [])

  const focusTrigger = (index: number) => {
    const count = menus.length
    const next = (index + count) % count
    setFocused(next)
    triggers.current[next]?.focus()
    return next
  }
  const onTriggerKeyDown = (index: number) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowRight') { event.preventDefault(); focusTrigger(index + 1) }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); focusTrigger(index - 1) }
    else if (event.key === 'Home') { event.preventDefault(); focusTrigger(0) }
    else if (event.key === 'End') { event.preventDefault(); focusTrigger(menus.length - 1) }
  }
  const onContentKeyDown = (index: number) => (event: KeyboardEvent<HTMLDivElement>) => {
    // Submenus handle their own arrows (Right opens one, Left closes it) and mark the key handled.
    if (event.defaultPrevented || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return
    event.preventDefault()
    switching.current = true
    const next = focusTrigger(index + (event.key === 'ArrowRight' ? 1 : -1))
    setOpenId(menus[next]!.id)
  }

  return (
    <div ref={root} className={cn('@container/menubar flex min-w-0 flex-1 items-center gap-0.5', className)}>
      <div role="menubar" aria-label={ui("Menu bar")} className={cn('flex min-w-0 items-center gap-0.5', fullBar ? '@max-[41rem]/menubar:hidden' : '@max-[30rem]/menubar:hidden')}>
        {menus.map((menu, index) => (
          <DropdownMenu
            key={menu.id}
            modal={false}
            open={openId === menu.id}
            onOpenChange={(open) => setOpenId((current) => open ? menu.id : current === menu.id ? null : current)}
          >
            <DropdownMenuTrigger asChild>
              <button
                ref={(element) => { triggers.current[index] = element }}
                type="button"
                role="menuitem"
                tabIndex={index === focused ? 0 : -1}
                data-menu={menu.id}
                onFocus={() => setFocused(index)}
                onKeyDown={onTriggerKeyDown(index)}
                // Once a menu is open, pointing at another opens that one, as in a desktop menu bar.
                onPointerEnter={() => {
                  if (!openId || openId === menu.id) return
                  // The closing menu must not take focus back to its trigger, which would close this one.
                  switching.current = true
                  setOpenId(menu.id)
                }}
                className="h-7 shrink-0 cursor-pointer rounded-md px-2 text-sm text-foreground/90 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-accent"
              >
                {menu.label}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={2}
              className="min-w-60"
              onKeyDown={onContentKeyDown(index)}
              onCloseAutoFocus={(event) => {
                if (switching.current || chose.current) event.preventDefault()
                switching.current = false
                chose.current = false
              }}
            >
              <MenuEntries entries={menu.items} choose={choose} />
            </DropdownMenuContent>
          </DropdownMenu>
        ))}
      </div>

      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={ui("Menus")}
            className={cn('flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[state=open]:bg-accent', fullBar ? '@[41rem]/menubar:hidden' : '@[30rem]/menubar:hidden')}
          >
            <MenuIcon className="size-4" />
            {ui("Menus")}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          sideOffset={2}
          className="w-64"
          onCloseAutoFocus={(event) => {
            if (chose.current) event.preventDefault()
            chose.current = false
          }}
        >
          {/* Every menu in one list, under its name: flyouts have no room beside a narrow menu. */}
          {menus.map((menu, index) => (
            <DropdownMenuGroup key={menu.id} aria-label={menu.label} data-menu={menu.id}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs text-muted-foreground">{menu.label}</DropdownMenuLabel>
              <MenuEntries entries={menu.items} choose={choose} inline />
            </DropdownMenuGroup>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      <MenuSearch menus={menus} open={searching} onOpenChange={setSearching} />
    </div>
  )
}
