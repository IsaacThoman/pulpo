// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Modifier = { name: string; handler?: () => void; selected?: boolean; role?: string }
type LongPressEvent = { absoluteX: number; absoluteY: number }
const native = vi.hoisted(() => ({
  haptic: vi.fn(() => Promise.resolve()),
  longPress: { minDuration: 0, enabled: true, onBegin: () => {}, onStart: (_event: { absoluteX: number; absoluteY: number }) => {}, onFinalize: () => {} },
  contextMenu: { enabled: true, open: (_anchor: { x: number; y: number }) => {} },
  window: { width: 412, height: 915 },
}))

vi.mock('react-native', async () => {
  const { createElement } = await import('react')
  type ViewProps = { children?: ReactNode; accessible?: boolean; accessibilityRole?: string; accessibilityLabel?: string; accessibilityState?: { checked?: boolean; disabled?: boolean }; importantForAccessibility?: string; pointerEvents?: string; onAccessibilityAction?: () => void }
  const Passthrough = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return {
    Keyboard: { dismiss: () => {}, addListener: () => ({ remove: () => {} }) },
    Modal: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-modal': true }, children),
    KeyboardAvoidingView: Passthrough,
    Text: ({ children, accessibilityRole }: { children?: ReactNode; accessibilityRole?: string }) => createElement('span', { role: accessibilityRole }, children),
    Pressable: Passthrough,
    StyleSheet: { absoluteFill: {} },
    useWindowDimensions: () => ({ ...native.window, fontScale: 1 }),
    View: ({ children, accessible, accessibilityRole, accessibilityLabel, accessibilityState, importantForAccessibility, pointerEvents, onAccessibilityAction }: ViewProps) => createElement('div', {
      'data-accessible': accessible, role: accessibilityRole, 'aria-label': accessibilityLabel, 'aria-checked': accessibilityState?.checked, 'aria-disabled': accessibilityState?.disabled,
      'data-important-for-accessibility': importantForAccessibility, 'data-pointer-events': pointerEvents, onDoubleClick: onAccessibilityAction,
    }, children),
  }
})
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: ({ children }: { children?: ReactNode }) => children }))
vi.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
  useKeyboardState: <T,>(select: (state: { isVisible: boolean; height: number }) => T) => select({ isVisible: false, height: 0 }),
}))
vi.mock('react-native-gesture-handler', () => {
  const gesture = {
    minDuration: (ms: number) => { native.longPress.minDuration = ms; return gesture },
    runOnJS: () => gesture,
    enabled: (enabled: boolean) => { native.longPress.enabled = enabled; return gesture },
    onBegin: (callback: () => void) => { native.longPress.onBegin = callback; return gesture },
    onStart: (callback: (event: LongPressEvent) => void) => { native.longPress.onStart = callback; return gesture },
    onFinalize: (callback: () => void) => { native.longPress.onFinalize = callback; return gesture },
  }
  return { Gesture: { LongPress: () => gesture }, GestureDetector: ({ children }: { children: ReactNode }) => children }
})
vi.mock('../native/ContextMenuTarget', () => ({
  ContextMenuTarget: ({ children, enabled = true, onContextMenu }: { children: ReactNode; enabled?: boolean; onContextMenu: (anchor: { x: number; y: number }) => void }) => {
    native.contextMenu.enabled = enabled
    native.contextMenu.open = onContextMenu
    return children
  },
}))
vi.mock('./materialIcons', () => ({ materialIcon: (name: string) => name }))
vi.mock('./haptics', () => ({ Haptics: { AndroidHaptics: { Long_Press: 'long-press' }, performAndroidHapticsAsync: native.haptic } }))
vi.mock('@expo/ui/jetpack-compose/modifiers', () => ({
  ...Object.fromEntries(['defaultMinSize', 'fillMaxSize', 'fillMaxWidth', 'height', 'imePadding', 'padding', 'selectableGroup', 'semantics', 'size', 'verticalScroll', 'weight', 'width', 'wrapContentWidth'].map((name) => [name, () => ({ name })])),
  clickable: (handler: () => void) => ({ name: 'clickable', handler }),
  selectable: (selected: boolean, handler: () => void, role?: string) => ({ name: 'selectable', handler, selected, role }),
  toggleable: (_value: boolean, handler: () => void) => ({ name: 'toggleable', handler }),
}))
vi.mock('@expo/ui/jetpack-compose', async () => {
  const { createElement } = await import('react')
  const Container = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  const slot = (name: string) => ({ children }: { children?: ReactNode }) => createElement('div', { 'data-slot': name }, children)
  const TextButton = ({ children, onClick, colors, enabled = true }: { children: ReactNode; onClick: () => void; colors?: { contentColor?: string }; enabled?: boolean }) => createElement('button', { onClick, disabled: !enabled, 'data-color': colors?.contentColor }, children)
  type TextFieldProps = { children?: ReactNode; value: { get: () => string }; selection?: { get: () => { start: number; end: number } }; autoFocus?: boolean; keyboardOptions?: { imeAction?: string; capitalization?: string }; keyboardActions?: { onDone?: (text: string) => void }; onValueChange: (text: string) => void }
  const TextField = ({ children, value, selection, autoFocus, keyboardOptions, keyboardActions, onValueChange }: TextFieldProps) => createElement('label', null, children,
    createElement('textarea', {
      defaultValue: value.get(), 'data-autofocus': autoFocus, 'data-selection': selection ? `${selection.get().start},${selection.get().end}` : undefined,
      'data-ime-action': keyboardOptions?.imeAction, 'data-capitalization': keyboardOptions?.capitalization,
      onChange: (event: { target: { value: string } }) => onValueChange(event.target.value),
      onKeyDown: (event: { key: string; currentTarget: { value: string }; stopPropagation: () => void }) => { event.stopPropagation(); if (event.key === 'Enter') keyboardActions?.onDone?.(event.currentTarget.value) },
    }))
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
    IconButton: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => createElement('button', { onClick }, children),
    HorizontalDivider: () => createElement('hr'),
    Spacer: () => null,
    OutlinedTextField: Object.assign(TextField, { Label: Container }),
    useNativeState: <T,>(initial: T) => ({ get: () => initial, set: () => {} }),
    AlertDialog: Object.assign(({ children, onDismissRequest, properties }: { children: ReactNode; onDismissRequest: () => void; properties?: { dismissOnBackPress?: boolean; dismissOnClickOutside?: boolean } }) => createElement('div', {
      role: 'dialog', 'data-back': properties?.dismissOnBackPress, 'data-outside': properties?.dismissOnClickOutside, onKeyDown: onDismissRequest,
    }, children), { Title: slot('title'), Text: slot('text'), ConfirmButton: slot('confirm'), DismissButton: slot('dismiss') }),
    DropdownMenu: Object.assign(Container, { Trigger: Container, Items: slot('menu') }),
    DropdownMenuItem: Object.assign(({ children, onClick }: { children: ReactNode; onClick: () => void }) => createElement('button', { onClick }, children), { Text: Container, LeadingIcon: Container, TrailingIcon: Container }),
    ListItem: Object.assign(ListItem, { HeadlineContent: Container, SupportingContent: Container, LeadingContent: slot('leading'), TrailingContent: slot('trailing') }),
    useMaterialColors: () => ({ error: '#B3261E', onSurface: '#1D1B20' }),
  }
})

import { MaterialContextMenu, MaterialDialog, MaterialOverlays, MaterialRow, MaterialToggleRow } from './MaterialUI.android'
import { closeAlert, getMaterialAlert, getMaterialOverlay, promptText, showActions, showAlert, update } from './materialActions.android'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let root: Root, container: HTMLDivElement
beforeEach(() => {
  vi.useFakeTimers()
  native.haptic.mockClear()
  native.window = { width: 412, height: 915 }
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
    expect(native.longPress.enabled).toBe(true)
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
  it('opens the menu at the pointer on a right-click, without the long-press tick', async () => {
    await act(async () => root.render(<MaterialContextMenu title="Message actions" actions={actions}><p>Hello</p></MaterialContextMenu>))
    expect(native.contextMenu.enabled).toBe(true)
    await act(async () => native.contextMenu.open({ x: 40, y: 220 }))
    expect(getMaterialOverlay()).toEqual({ kind: 'actions', title: 'Message actions', actions, anchor: { x: 40, y: 220 } })
    expect(highlight()).not.toBeNull()
    expect(native.haptic).not.toHaveBeenCalled()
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
    // The gesture is off, so a long press reaches selectable text inside.
    expect(native.longPress.enabled).toBe(false)
    expect(native.contextMenu.enabled).toBe(false)
    await act(async () => { native.longPress.onBegin(); vi.advanceTimersByTime(400); native.longPress.onStart({ absoluteX: 1, absoluteY: 1 }) })
    expect(highlight()).toBeNull()
    expect(native.haptic).not.toHaveBeenCalled()
    expect(getMaterialOverlay()).toBeNull()
  })
  it('opens a submenu in place, goes back, and runs a submenu action', async () => {
    const reply = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Message actions', [
      { label: 'Copy', onPress: vi.fn() },
      { label: 'More', onPress: vi.fn(), submenu: { title: 'More actions', actions: [{ label: 'Reply', onPress: reply }] } },
    ], { x: 100, y: 100 }))
    const items = () => [...container.querySelectorAll('[data-slot=menu] button')].map((item) => item.textContent)
    expect(items()).toEqual(['Copy', 'More'])
    await act(async () => container.querySelectorAll<HTMLElement>('[data-slot=menu] button')[1]!.click())
    expect(items()).toEqual(['Back', 'Reply'])
    expect(container.querySelector('[data-slot=menu]')!.textContent).toContain('More actions')
    expect(getMaterialOverlay()).not.toBeNull()
    await act(async () => container.querySelectorAll<HTMLElement>('[data-slot=menu] button')[0]!.click())
    expect(items()).toEqual(['Copy', 'More'])
    await act(async () => container.querySelectorAll<HTMLElement>('[data-slot=menu] button')[1]!.click())
    await act(async () => container.querySelectorAll<HTMLElement>('[data-slot=menu] button')[1]!.click())
    expect(reply).toHaveBeenCalledOnce()
    expect(getMaterialOverlay()).toBeNull()
  })
  it('keeps an anchored menu clear of the window edges', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showActions('Message actions', actions, { x: 411, y: 2 }))
    expect(container.querySelector('[data-host]')!.getAttribute('data-host')).toBe('404,8')
  })
})

describe('Android alerts', () => {
  it('lays out a destructive confirmation with cancel first', async () => {
    const remove = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showAlert('Delete chat?', 'This cannot be undone.', [{ text: 'Delete', style: 'destructive', onPress: remove }, { text: 'Cancel', style: 'cancel' }]))
    const dialog = container.querySelector('[role=dialog]')!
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
  it('closes a confirmation on Back or a tap outside through its cancel button', async () => {
    const remove = vi.fn(), cancel = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showAlert('Trash all chats?', undefined, [{ text: 'Cancel', style: 'cancel', onPress: cancel }, { text: 'Trash all', style: 'destructive', onPress: remove }]))
    const dialog = container.querySelector('[role=dialog]')!
    expect(dialog.getAttribute('data-back')).toBe('true')
    expect(dialog.getAttribute('data-outside')).toBe('true')
    await act(async () => dialog.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true })))
    expect(cancel).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
    expect(container.querySelector('[role=dialog]')).toBeNull()
  })
  it('keeps a choice without a cancel button open until it is answered', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => showAlert('Open the link?', undefined, [{ text: 'Copy link' }, { text: 'Open link' }]))
    const dialog = container.querySelector('[role=dialog]')!
    expect(dialog.getAttribute('data-back')).toBe('false')
    expect(dialog.getAttribute('data-outside')).toBe('false')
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

describe('Android prompts', () => {
  const type = async (text: string) => {
    const field = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent === label)!
  it('edits long text on a full-screen page with its confirming action in the top bar', async () => {
    const onSubmit = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => promptText({ title: 'Edit response', message: 'Saving creates a response branch.', value: 'Old', multiline: true, onSubmit }))
    expect(container.querySelector('[data-modal]')).not.toBeNull()
    expect(container.querySelector('[role=dialog]')).toBeNull()
    expect(container.querySelector('[role=header]')!.textContent).toBe('Edit response')
    expect(container.textContent).toContain('Saving creates a response branch.')
    await type('  ')
    expect(button('Save').disabled).toBe(true)
    await type(' New text ')
    expect(button('Save').disabled).toBe(false)
    await act(async () => button('Save').click())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('New text')
    expect(getMaterialOverlay()).toBeNull()
  })
  it('lets an optional full-screen prompt submit empty and keeps single-line prompts in a dialog', async () => {
    const onSubmit = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => promptText({ title: 'Report message', multiline: true, optional: true, confirmLabel: 'Share with admin', onSubmit }))
    await act(async () => button('Share with admin').click())
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('')
    await act(async () => promptText({ title: 'Rename chat', value: 'Chat', onSubmit }))
    expect(container.querySelector('[data-modal]')).toBeNull()
    expect(container.querySelector('[role=dialog] [data-slot=title]')!.textContent).toBe('Rename chat')
  })
  it('opens a rename prompt focused with the name selected and saves from the keyboard', async () => {
    const onSubmit = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => promptText({ title: 'Rename chat', value: 'Trip plans', onSubmit }))
    const field = container.querySelector('textarea')!
    expect(field.getAttribute('data-autofocus')).toBe('true')
    expect(field.getAttribute('data-selection')).toBe('0,10')
    expect(field.getAttribute('data-ime-action')).toBe('done')
    expect(field.getAttribute('data-capitalization')).toBe('sentences')
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Trip plans')
    expect(getMaterialOverlay()).toBeNull()
  })
  it('ignores the keyboard action while a required name is empty', async () => {
    const onSubmit = vi.fn()
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => promptText({ title: 'New folder', onSubmit }))
    await type('   ')
    await act(async () => container.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(getMaterialOverlay()).not.toBeNull()
  })
  it('asks before a full-screen edit with changes is discarded', async () => {
    await act(async () => root.render(<MaterialOverlays />))
    await act(async () => promptText({ title: 'Edit response', value: 'Old', multiline: true, onSubmit: vi.fn() }))
    expect(container.querySelector('textarea')!.getAttribute('data-capitalization')).toBe('sentences')
    await act(async () => button('Close edit response').click())
    expect(getMaterialOverlay()).toBeNull()
    await act(async () => promptText({ title: 'Edit response', value: 'Old', multiline: true, onSubmit: vi.fn() }))
    await type('New')
    await act(async () => button('Close edit response').click())
    expect(getMaterialOverlay()).not.toBeNull()
    expect(getMaterialAlert()).toMatchObject({ title: 'Discard changes?' })
    await act(async () => button('Discard').click())
    expect(getMaterialOverlay()).toBeNull()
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

describe('Android catalog dialog', () => {
  // A full page closes with the back arrow; the bounded page of a larger window with a close icon.
  const closeIcon = () => container.querySelector('[data-icon]')!.getAttribute('data-icon')
  const render = () => root.render(<MaterialDialog visible fullScreen="compact" title="Models" onClose={() => undefined}><p>Rows</p></MaterialDialog>)
  it('is a full page on a phone, upright or on its side', async () => {
    await act(async () => render())
    expect(closeIcon()).toBe('arrow.left')
    native.window = { width: 915, height: 412 }
    await act(async () => render())
    expect(closeIcon()).toBe('arrow.left')
  })
  it('is a bounded page on a tablet or an unfolded foldable', async () => {
    native.window = { width: 1280, height: 800 }
    await act(async () => render())
    expect(closeIcon()).toBe('xmark')
    expect(container.textContent).toContain('Rows')
  })
})
