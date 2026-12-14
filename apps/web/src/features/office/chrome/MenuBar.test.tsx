// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MenuBar } from './MenuBar'
import type { OfficeMenu } from './menu-model'

const actions = { rename: vi.fn(), bold: vi.fn(), table: vi.fn(), pdf: vi.fn() }
const menus: OfficeMenu[] = [
  { id: 'file', label: 'File', items: [{ id: 'rename', label: 'Rename', onSelect: actions.rename }, { type: 'submenu', id: 'download', label: 'Download', items: [{ id: 'pdf', label: 'PDF document', onSelect: actions.pdf }] }] },
  { id: 'format', label: 'Format', items: [{ id: 'bold', label: 'Bold', shortcut: 'Ctrl+B', onSelect: actions.bold }, { id: 'clear', label: 'Clear formatting', disabled: true, onSelect: vi.fn() }] },
  { id: 'insert', label: 'Insert', items: [{ id: 'table', label: 'Table', onSelect: actions.table }] },
]

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const mount = () => render(<div data-office-editor="document"><MenuBar menus={menus} /><textarea aria-label="Body" /></div>)
const trigger = (name: string) => screen.getAllByRole('menuitem', { name }).find((element) => element.dataset.menu)!

describe('MenuBar', () => {
  it('is a menu bar with one tab stop, moved with the arrow keys', () => {
    mount()
    const bar = screen.getByRole('menubar', { name: 'Menu bar' })
    expect([...bar.querySelectorAll('[data-menu]')].map((element) => [element.textContent, element.getAttribute('tabindex')])).toEqual([['File', '0'], ['Format', '-1'], ['Insert', '-1']])
    trigger('File').focus()
    fireEvent.keyDown(trigger('File'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(trigger('Format'))
    expect(trigger('Format').getAttribute('tabindex')).toBe('0')
    fireEvent.keyDown(trigger('Format'), { key: 'End' })
    expect(document.activeElement).toBe(trigger('Insert'))
    fireEvent.keyDown(trigger('Insert'), { key: 'ArrowRight' })
    expect(document.activeElement).toBe(trigger('File'))
    fireEvent.keyDown(trigger('File'), { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(trigger('Insert'))
  })

  it('opens a menu and runs its commands', async () => {
    mount()
    fireEvent.keyDown(trigger('Format'), { key: 'Enter' })
    const bold = await screen.findByRole('menuitem', { name: /Bold/ })
    expect(bold.textContent).toContain('Ctrl+B')
    expect(screen.getByRole('menuitem', { name: /Clear formatting/ }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(bold)
    expect(actions.bold).toHaveBeenCalledOnce()
  })

  it('moves to the next menu with the arrow keys while one is open', async () => {
    mount()
    fireEvent.keyDown(trigger('Format'), { key: 'Enter' })
    const bold = await screen.findByRole('menuitem', { name: /Bold/ })
    fireEvent.keyDown(bold, { key: 'ArrowRight' })
    expect(await screen.findByRole('menuitem', { name: 'Table' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /Bold/ })).toBeNull()
  })

  it('searches the menus from Alt+/ and runs the chosen command', async () => {
    mount()
    fireEvent.keyDown(screen.getByLabelText('Body'), { key: '÷', code: 'Slash', altKey: true })
    const search = await screen.findByRole('combobox', { name: 'Search the menus' })
    fireEvent.change(search, { target: { value: 'pdf' } })
    const option = screen.getByRole('option', { name: /PDF document/ })
    expect(option.textContent).toContain('File › Download')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(actions.pdf).toHaveBeenCalledOnce()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('moves through search results with the arrow keys and says when nothing matches', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Search the menus' }))
    const search = await screen.findByRole('combobox', { name: 'Search the menus' })
    fireEvent.change(search, { target: { value: 'a' } })
    const first = screen.getAllByRole('option')[0]!
    expect(first.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true')
    expect(search.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1]!.id)
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No matching commands')).toBeTruthy()
  })

  it('does not run disabled commands from the search', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Search the menus' }))
    const search = await screen.findByRole('combobox')
    fireEvent.change(search, { target: { value: 'clear' } })
    expect(screen.getByRole('option', { name: /Clear formatting/ }).getAttribute('aria-disabled')).toBe('true')
    act(() => { fireEvent.keyDown(search, { key: 'Enter' }) })
    expect(screen.getByRole('combobox')).toBeTruthy()
  })

  it('keeps a folded Menus button for narrow views, listing every command under its menu', async () => {
    mount()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Menus' }), { key: 'Enter' })
    const menu = await screen.findByRole('menu')
    const groups = within(menu).getAllByRole('group').filter((group) => group.dataset.menu)
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['File', 'Format', 'Insert'])
    // Submenus are listed inline, under their names.
    const download = within(groups[0]!).getByRole('group', { name: 'Download' })
    fireEvent.click(within(download).getByRole('menuitem', { name: 'PDF document' }))
    expect(actions.pdf).toHaveBeenCalledOnce()
  })
})
