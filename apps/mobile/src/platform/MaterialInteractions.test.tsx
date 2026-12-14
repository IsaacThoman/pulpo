// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Modifier = { name: string; handler?: () => void; selected?: boolean; role?: string }
type LongPressEvent = { absoluteX: number; absoluteY: number }
const native = vi.hoisted(() => ({
  haptic: vi.fn(() => Promise.resolve()),
  longPress: { minDuration: 0, onBegin: () => {}, onStart: (_event: { absoluteX: number; absoluteY: number }) => {}, onFinalize: () => {} },
}))

vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  type ViewProps = { children?: ReactNode; accessible?: boolean; accessibilityRole?: string; accessibilityLabel?: string; accessibilityState?: { checked?: boolean; disabled?: boolean }; importantForAccessibility?: string; pointerEvents?: string; onAccessibilityAction?: () => void }
  return {
    Keyboard: { dismiss: () => {} },
    useWindowDimensions: () => ({ width: 412, height: 915, fontScale: 1 }),
    View: ({ children, accessible, accessibilityRole, accessibilityLabel, accessibilityState, importantForAccessibility, pointerEvents, onAccessibilityAction }: ViewProps) => createElement('div', {
      'data-accessible': accessible, role: accessibilityRole, 'aria-label': accessibilityLabel, 'aria-checked': accessibilityState?.checked, 'aria-disabled': accessibilityState?.disabled,
      'data-important-for-accessibility': importantForAccessibility, 'data-pointer-events': pointerEvents, onDoubleClick: onAccessibilityAction,
    }, children),
  }
})
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: () => null }))
vi.mock('react-native-keyboard-controller', () => ({ KeyboardAvoidingView: () => null }))
vi.mock('react-native-gesture-handler', () => {
  const gesture = {
    minDuration: (ms: number) => { native.longPress.minDuration = ms; return gesture },
    runOnJS: () => gesture,
    onBegin: (callback: () => void) => { native.longPress.onBegin = callback; return gesture },
    onStart: (callback: (event: LongPressEvent) => void) => { native.longPress.onStart = callback; return gesture },
    onFinalize: (callback: () => void) => { native.longPress.onFinalize = callback; return gesture },
  }
  return { Gesture: { LongPress: () => gesture }, GestureDetector: ({ children }: { children: ReactNode }) => children }
})
vi.mock('./materialIcons', () => ({ materialIcon: (name: string) => name }))
vi.mock('./haptics', () => ({ Haptics: { AndroidHaptics: { Long_Press: 'long-press' }, performAndroidHapticsAsync: native.haptic } }))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => ({
  ...Object.fromEntries(['defaultMinSize', 'fillMaxWidth', 'height', 'padding', 'selectableGroup', 'semantics', 'size', 'verticalScroll', 'weight', 'width', 'wrapContentWidth'].map((name) => [name, () => ({ name })])),
  clickable: (handler: () => void) => ({ name: 'clickable', handler }),
  selectable: (selected: boolean, handler: () => void, role?: string) => ({ name: 'selectable', handler, selected, role }),
  toggleable: (_value: boolean, handler: () => void) => ({ name: 'toggleable', handler }),
}))
vi.mock('@expo/ui/jetpack-compose', async () => {
  const { createElement } = await import('react')
  const Container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  const slot = (name: string) => ({ children }: { children?: ReactNode }) => createElement('div', { 'data-slot': name }, children)
  const TextButton = ({ children, onClick, colors }: { children: ReactNode; onClick: () => void; colors?: { contentColor?: string } }) => createElement('button', { onClick, 'data-color': colors?.contentColor }, children)
  const ListItem = ({ children, modifiers }: { children: ReactNode; modifiers?: Modifier[] }) => {
    const action = modifiers?.find((modifier) => modifier.handler)
    return createElement('div', { 'data-row': action?.name ?? 'static', 'data-selected': action?.selected, 'data-role': action?.role, onClick: action?.handler }, children)
  }
  return {
    Host: ({ children, style }: { children?: ReactNode; style?: { left?: number; top?: number } }) => createElement('div', { 'data-host': `${style?.left},${style?.top}` }, children),
    Column: ({ children, modifiers }: { children?: ReactNode; modifiers?: Modifier[] }) => createElement('div', { 'data-modifiers': modifiers?.map((modifier) => modifier.name).join(' ') }, children),
    Text: ({ children }: { children: ReactNode }) => createElement('span', null, children),
    Icon: ({ contentDescription, source }: { contentDescription?: string; source: string }) => createElement('span', { 'data-icon': source }, contentDescription),
    RadioButton: ({ selected }: { selected: boolean }) => createElement('input', { type: 'radio', checked: selected, readOnly: true }),
    Switch: () => createElement('span', { 'data-switch': true }),
    TextButton,
    AlertDialog: Object.assign(({ children, onDismissRequest, properties }: { children: ReactNode; onDismissRequest: () => void; properties?: { dismissOnBackPress?: boolean; dismissOnClickOutside?: boolean } }) => createElement('div', {
      role: 'dialog', 'data-back': properties?.dismissOnBackPress, 'data-outside': properties?.dismissOnClickOutside, onKeyDown: onDismissRequest,
    }, children), { Title: slot('title'), Text: slot('text'), ConfirmButton: slot('confirm'), DismissButton: slot('dismiss') }),
    DropdownMenu: Object.assign(Container, { Trigger: Container, Items: slot('menu') }),
    DropdownMenuItem: Object.assign(({ children, onClick }: { children: ReactNode; onClick: () => void }) => createElement('button', { onClick }, children), { Text: Container, LeadingIcon: Container, TrailingIcon: Container }),
    ListItem: Object.assign(ListItem, { HeadlineContent: Container, SupportingContent: Container, LeadingContent: slot('leading'), TrailingContent: slot('trailing') }),
    useMaterialColors: () => ({ error: '#B3261E', onSurface: '#1D1B20' }),
  }
})

import { MaterialContextMenu, MaterialOverlays, MaterialRow, MaterialToggleRow } from './MaterialUI.android'
import { closeAlert, getMaterialAlert, getMaterialOverlay, showActions, showAlert, update } from './materialActions.android'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root, container: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  native.haptic.mockClear()
  container = document.createElement('div'); document.body.append(container); root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  update(null)
  for (let alert = getMaterialAlert(); alert; alert = getMaterialAlert()) closeAlert(alert.id)
  vi.useRealTimers()
})
const highlight = () => container.querySelector('[data-pointer-events=none]')

describe('Android context menu', () => {
  const actions = [{ label: 'Copy', onPress: vi.fn() }]
  it('shows a state layer while pressing, then ticks and stays highlighted while its menu is open', async () => {
    await act(async () => root.render(<MaterialContextMenu title="Message actions" actions={actions}><p>Hello</p></MaterialContextMenu>))
    expect(native.longPress.minDuration).toBe(400)
    expect(container.querySelector('[data-accessible=true]')).toBeNull()
    await act(async () => native.longPress.onBegin())
    expect(highlight()).toBeNull()
    await act(async () => vi.advanceTimersByTime(150))
    expect(highlight()).not.toBeNull()
    await act(async () => native.longPress.onStart({ absoluteX: 120, absoluteY: 300 }))
    expect(native.haptic).toHaveBeenCalledExactlyOnceWith('long-press')
    expect(getMaterialOverlay()).toEqual({ kind: 'actions', title: 'Message actions', actions, anchor: { x: 120, y: 300 } })
    await act(async () => native.longPress.onFinalize())
    expect(highlight()).not.toBeNull()
    await act(async () => update(null))
    expect(highlight()).toBeNull()
  })
  it('drops the state layer when the press ends early', async () => {
    await act(async () => root.render(<MaterialContextMenu title="Message actions" actions={actions}><p>Hello</p></MaterialContextMenu>))
    await act(async () => native.longPress.onBegin())
    await act(async () => native.longPress.onFinalize())
    await act(async () => vi.advanceTimersByTime(400))
    expect(highlight()).toBeNull()
    expect(native.haptic).not.toHaveBeenCalled()
  })
  it('gives no feedback and opens nothing without actions', async () => {
    await act(async () => root.render(<MaterialContextMenu title="Message actions" actions={[]}><p>Hello</p></MaterialContextMenu>))
    await act(async () => { native.longPress.onBegin(); vi.advanceTimersByTime(400); native.longPress.onStart({ absoluteX: 1, absoluteY: 1 }) })
    expect(highlight()).toBeNull()
    expect(native.haptic).not.toHaveBeenCalled()
    expect(getMaterialOverlay()).toBeNull()
  })
  it('keeps an anchored menu clear of the window edges', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Message actions', actions, { x: 411, y: 2 }))
    expect(container.querySelector('[data-host]')!.getAttribute('data-host')).toBe('404,8')
  })
})

describe('Android alerts', () => {
  it('lays out a destructive confirmation with cancel first and cannot be dismissed without a button', async () => {
    const remove = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showAlert('Delete chat?', 'This cannot be undone.', [{ text: 'Delete', style: 'destructive', onPress: remove }, { text: 'Cancel', style: 'cancel' }]))
    const dialog = container.querySelector('[role=dialog]')!
    expect(dialog.getAttribute('data-back')).toBe('false')
    expect(dialog.getAttribute('data-outside')).toBe('false')
    expect(dialog.querySelector('[data-slot=title]')!.textContent).toBe('Delete chat?')
    expect(dialog.querySelector('[data-slot=text]')!.textContent).toBe('This cannot be undone.')
    expect(dialog.querySelector('[data-slot=dismiss]')!.textContent).toBe('Cancel')
    const confirm = dialog.querySelector<HTMLButtonElement>('[data-slot=confirm] button')!
    expect(confirm.textContent).toBe('Delete')
    expect(confirm.getAttribute('data-color')).toBe('#B3261E')
    await act(async () => confirm.click())
    expect(remove).toHaveBeenCalledOnce()
    expect(container.querySelector('[role=dialog]')).toBeNull()
  })
  it('reports a cancelable alert dismissed from outside through onDismiss only', async () => {
    const ok = vi.fn(), onDismiss = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showAlert('Saved', undefined, [{ text: 'OK', onPress: ok }], { cancelable: true, onDismiss }))
    const dialog = container.querySelector('[role=dialog]')!
    expect(dialog.getAttribute('data-back')).toBe('true')
    expect(dialog.querySelector('[data-slot=text]')).toBeNull()
    expect(dialog.querySelector('[data-slot=dismiss]')).toBeNull()
    await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true })))
    expect(onDismiss).toHaveBeenCalledOnce()
    expect(ok).not.toHaveBeenCalled()
    expect(container.querySelector('[role=dialog]')).toBeNull()
  })
  it('shows an alert raised by a menu action after the menu closes', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Chat', [{ label: 'Delete', onPress: () => showAlert('Delete chat?') }]))
    await act(async () => container.querySelector<HTMLElement>('[data-row=clickable]')!.click())
    expect(getMaterialOverlay()).toBeNull()
    expect(container.querySelector('[role=dialog] [data-slot=title]')!.textContent).toBe('Delete chat?')
  })
})

describe('Android selection semantics', () => {
  it('presents a list of plain choices as radio buttons that report the selected one', async () => {
    const recent = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Chat order', [{ label: 'Default', selected: true, onPress: vi.fn() }, { label: 'Recent', selected: false, onPress: recent }]))
    const rows = [...container.querySelectorAll<HTMLElement>('[data-row=selectable]')]
    expect(rows.map((row) => [row.getAttribute('data-selected'), row.getAttribute('data-role')])).toEqual([['true', 'radioButton'], ['false', 'radioButton']])
    expect(rows.map((row) => row.querySelector<HTMLInputElement>('[data-slot=leading] input')!.checked)).toEqual([true, false])
    expect(container.querySelector('[data-modifiers~=selectableGroup]')).not.toBeNull()
    await act(async () => rows[1]!.click())
    expect(recent).toHaveBeenCalledOnce()
    expect(getMaterialOverlay()).toBeNull()
  })
  it('keeps icons and the checkmark when choices are mixed with other actions', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Files', [{ label: 'Select', icon: 'checkmark.circle', onPress: vi.fn() }, { label: 'Sort by name', selected: true, onPress: vi.fn() }]))
    expect(container.querySelector('input')).toBeNull()
    expect(container.querySelector('[data-modifiers~=selectableGroup]')).toBeNull()
    expect(container.querySelector('[data-row=clickable] [data-icon="checkmark.circle"]')).not.toBeNull()
    const choice = container.querySelector('[data-row=selectable]')!
    expect(choice.getAttribute('data-selected')).toBe('true')
    expect(choice.getAttribute('data-role')).toBeNull()
    expect(choice.querySelector('[data-slot=trailing] [data-icon=checkmark]')).not.toBeNull()
  })
  it('labels the checkmark of a selected popup menu item', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Sort by', [{ label: 'Name', selected: true, onPress: vi.fn() }, { label: 'Date', onPress: vi.fn() }], { x: 100, y: 100 }))
    expect([...container.querySelectorAll('[data-slot=menu] button')].map((item) => item.textContent)).toEqual(['NameSelected', 'Date'])
  })
  it('reports the selected row of a single-choice list', async () => {
    const move = vi.fn()
    await act(async () => root.render(<><MaterialRow title="No folder" selected={false} onPress={move} /><MaterialRow title="Work" selected onPress={move} /><MaterialRow title="Open" onPress={move} /></>))
    expect([...container.querySelectorAll('[data-row]')].map((row) => [row.getAttribute('data-row'), row.getAttribute('data-selected'), row.getAttribute('data-role')]))
      .toEqual([['selectable', 'false', 'radioButton'], ['selectable', 'true', 'radioButton'], ['clickable', null, null]])
  })
  it('dims an unavailable action, drops its click and says it is disabled', async () => {
    const generate = vi.fn()
    await act(async () => root.render(<MaterialRow title="Generate invite code" detail="No invite codes remaining" disabled onPress={generate} />))
    const row = container.querySelector('[data-row]') as HTMLElement
    expect(row.getAttribute('data-row')).toBe('static')
    row.click()
    expect(generate).not.toHaveBeenCalled()
    const stop = container.querySelector('[data-accessible=true]')!
    expect([stop.getAttribute('role'), stop.getAttribute('aria-label'), stop.getAttribute('aria-disabled')]).toEqual(['button', 'Generate invite code, No invite codes remaining', 'true'])
    expect(stop.querySelector('[data-important-for-accessibility=no-hide-descendants]')).not.toBeNull()
  })
})

describe('Android toggle row', () => {
  it('is one switch for screen readers, hiding the row and Switch it stands in for', async () => {
    const onChange = vi.fn()
    await act(async () => root.render(<MaterialToggleRow title="Haptics" detail="Vibrate on some actions." value onChange={onChange} />))
    const stops = container.querySelectorAll('[data-accessible=true]')
    expect(stops).toHaveLength(1)
    expect(stops[0]!.getAttribute('role')).toBe('switch')
    expect(stops[0]!.getAttribute('aria-label')).toBe('Haptics, Vibrate on some actions.')
    expect(stops[0]!.getAttribute('aria-checked')).toBe('true')
    expect(container.querySelector('[data-switch]')!.closest('[data-important-for-accessibility=no-hide-descendants]')).not.toBeNull()
    await act(async () => stops[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(onChange).toHaveBeenCalledExactlyOnceWith(false)
  })
})
