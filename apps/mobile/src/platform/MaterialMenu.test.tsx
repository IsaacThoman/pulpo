// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const windowSize = vi.hoisted(() => ({ width: 412, fontScale: 1 }))
vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  type ViewProps = { children?: ReactNode; accessible?: boolean; accessibilityRole?: string; accessibilityLabel?: string; accessibilityState?: { expanded?: boolean; disabled?: boolean }; importantForAccessibility?: string; onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void }
  return {
    useWindowDimensions: () => windowSize,
    View: ({ children, accessible, accessibilityRole, accessibilityLabel, accessibilityState, importantForAccessibility, onAccessibilityAction }: ViewProps) => createElement('div', {
      'data-accessible': accessible, role: accessibilityRole, 'aria-label': accessibilityLabel, 'aria-expanded': accessibilityState?.expanded, 'aria-disabled': accessibilityState?.disabled,
      'data-important-for-accessibility': importantForAccessibility, onDoubleClick: onAccessibilityAction ? () => onAccessibilityAction({ nativeEvent: { actionName: 'activate' } }) : undefined,
    }, children),
  }
})
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: () => null }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: () => null }))
vi.mock('react-native-gesture-handler', () => ({ Gesture: {}, GestureDetector: () => null }))
vi.mock('./materialIcons', () => ({ materialIcon: (name: string) => name }))
vi.mock('./haptics', () => ({ Haptics: {} }))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => Object.fromEntries(['clickable', 'defaultMinSize', 'fillMaxWidth', 'height', 'padding', 'semantics', 'size', 'verticalScroll', 'weight', 'width', 'wrapContentWidth'].map(name => [name, () => ({})])))
vi.mock('@expo/ui/jetpack-compose', async () => {
  const { createElement, createContext, useContext } = await import('react')
  const Expanded = createContext(false)
  const Container = ({ children }: { children: ReactNode }) => createElement('div', null, children)
  const Button = ({ children, onClick, enabled = true }: { children: ReactNode; onClick: () => void; enabled?: boolean }) => createElement('button', { onClick, disabled: !enabled }, children)
  const Dropdown = Object.assign(({ children, expanded }: { children: ReactNode; expanded: boolean }) => createElement(Expanded.Provider, { value: expanded }, children), {
    Trigger: Container,
    Items: ({ children }: { children: ReactNode }) => useContext(Expanded) ? createElement('div', { role: 'menu' }, children) : null,
  })
  return {
    Host: ({ children, style }: { children: ReactNode; style?: object }) => createElement('div', { 'data-host-style': JSON.stringify(style ?? null) }, children), Box: Container, Column: Container, Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
    Icon: ({ contentDescription, source, tint }: { contentDescription?: string; source: string; tint?: string }) => createElement('span', { 'data-icon': source, 'data-tint': tint }, contentDescription),
    Spacer: () => null, HorizontalDivider: () => createElement('hr'), TextButton: Button, IconButton: Button,
    DropdownMenu: Dropdown, DropdownMenuItem: Object.assign(Button, { Text: Container, LeadingIcon: Container, TrailingIcon: Container }),
    useMaterialColors: () => ({}),
  }
})
import { MaterialMenu } from './MaterialUI.android'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root, container: HTMLDivElement
beforeEach(() => { windowSize.fontScale = 1; container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(async () => { await act(async () => root.unmount()); container.remove() })
async function click(label: string) {
  const target = [...container.querySelectorAll('button')].find(button => button.textContent === label)
  expect(target, label).toBeDefined()
  await act(async () => target!.click())
}
describe('native Android menu interactions', () => {
  it('opens agent choices without selecting, then dispatches the choice and closes', async () => {
    const enable = vi.fn(), disable = vi.fn()
    await act(async () => root.render(<MaterialMenu label="Agent options, Pulpo Agent" icon="bot" color="#AF52DE" actions={[
      { label: 'Pulpo Agent', icon: 'bot', selected: true, onPress: enable },
      { label: 'Disabled', icon: 'bot-off', onPress: disable },
    ]} />))
    expect(container.querySelector('[data-icon=bot]')?.getAttribute('data-tint')).toBe('#AF52DE')
    await click('Agent options, Pulpo Agent')
    expect(enable).not.toHaveBeenCalled(); expect(disable).not.toHaveBeenCalled()
    const choices = container.querySelectorAll('[role=menu] button')
    expect(choices[0]!.querySelector('[data-icon=checkmark]')).not.toBeNull()
    expect(choices[1]!.querySelector('[data-icon=bot-off]')).not.toBeNull()
    await click('Disabled')
    expect(disable).toHaveBeenCalledOnce(); expect(enable).not.toHaveBeenCalled()
    expect(container.querySelector('[role=menu]')).toBeNull()
  })
  it('disables the trigger and dismisses an open menu when availability changes', async () => {
    const select = vi.fn()
    const menu = (disabled: boolean) => <MaterialMenu label="Agent options, Disabled" icon="bot-off" disabled={disabled} actions={[{ label: 'Pulpo Agent', onPress: select }]} />
    await act(async () => root.render(menu(false)))
    await click('Agent options, Disabled')
    expect(container.querySelector('[role=menu]')).not.toBeNull()
    await act(async () => root.render(menu(true)))
    expect(container.querySelector('[role=menu]')).toBeNull()
    expect(container.querySelector('button')!.disabled).toBe(true)
    await click('Agent options, Disabled')
    expect(select).not.toHaveBeenCalled()
    await act(async () => root.render(menu(false)))
    expect(container.querySelector('[role=menu]')).toBeNull()
  })
  it('preserves preset sections and dispatches identical choice labels to their own preset', async () => {
    const reasoning = vi.fn(), verbosity = vi.fn()
    await act(async () => root.render(<MaterialMenu label="Options" text="High · High" icon="chevron.down" sections={[
      { id: 'reasoning', title: 'Reasoning', actions: [{ id: 'high', label: 'High', onPress: reasoning }] },
      { id: 'verbosity', title: 'Verbosity', actions: [{ id: 'high', label: 'High', onPress: verbosity }] },
    ]} />))
    await click('High · High')
    const menu = container.querySelector('[role=menu]')!
    expect(menu.textContent).toBe('ReasoningHighVerbosityHigh')
    const choices = menu.querySelectorAll('button')
    await act(async () => choices[1]!.click())
    expect(verbosity).toHaveBeenCalledOnce(); expect(reasoning).not.toHaveBeenCalled()
    expect(container.querySelector('[role=menu]')).toBeNull()
  })
  it('keeps the selector open when changing labs and supports returning without selecting a model', async () => {
    const selectLab = vi.fn()
    await act(async () => root.render(<MaterialMenu label="Model" icon="chevron.down" actions={[
      { label: 'Labs', onPress: () => {}, submenu: { title: 'Labs', actions: [{ label: 'OpenAI', keepOpen: true, onPress: selectLab }] } },
    ]} />))
    await click('Model'); await click('Labs'); await click('Back')
    expect(selectLab).not.toHaveBeenCalled()
    await click('Labs'); await click('OpenAI')
    expect(selectLab).toHaveBeenCalledOnce()
    expect(container.querySelector('[role=menu]')).not.toBeNull()
    expect(container.querySelector('[role=menu]')!.textContent).toBe('Labs')
  })
  it('names a text trigger once, as a button that reports whether its menu is open', async () => {
    await act(async () => root.render(<MaterialMenu label="Model, GPT-5" text="GPT-5" centered icon="chevron.down" actions={[{ label: 'GPT-5', selected: true, onPress: () => {} }]} />))
    const trigger = container.querySelector<HTMLElement>('[data-accessible=true]')!
    expect(trigger.getAttribute('role')).toBe('button')
    expect(trigger.getAttribute('aria-label')).toBe('Model, GPT-5')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.querySelector('[data-important-for-accessibility=no-hide-descendants]')).not.toBeNull()
    expect(trigger.querySelector('[data-icon="chevron.down"]')!.textContent).toBe('')
    await act(async () => trigger.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(container.querySelector('[role=menu]')).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })
  it('lets text triggers grow with the font size instead of clipping them at 48 dp', async () => {
    const hostStyle = () => JSON.parse(container.querySelector('[data-host-style]')!.getAttribute('data-host-style')!)
    await act(async () => root.render(<MaterialMenu label="Model" text="GPT-5" icon="chevron.down" />))
    expect(hostStyle()).toMatchObject({ width: 230, minHeight: 48 })
    expect(hostStyle().height).toBeUndefined()
    windowSize.fontScale = 2
    await act(async () => root.render(<MaterialMenu label="Options" text="Low · Fast" compact icon="chevron.down" />))
    expect(hostStyle()).toMatchObject({ width: 300, maxWidth: '100%', minHeight: 48, flexShrink: 1 })
    await act(async () => root.render(<MaterialMenu label="Model" text="GPT-5" centered icon="chevron.down" />))
    expect(hostStyle()).toMatchObject({ width: 345, minHeight: 48 })
    await act(async () => root.render(<MaterialMenu label="Voice" text="Alloy" icon="chevron.down" />))
    expect(hostStyle()).toMatchObject({ width: 230, minHeight: 48 })
    await act(async () => root.render(<MaterialMenu label="Add attachment" icon="plus" />))
    expect(hostStyle()).toMatchObject({ width: 48, height: 48 })
  })
})
