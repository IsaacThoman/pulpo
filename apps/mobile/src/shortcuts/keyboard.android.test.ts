import { beforeEach, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: never) => void>>(),
  setKeyboardShortcutsEnabled: vi.fn(),
  setStopShortcutAvailable: vi.fn(),
  setEscapeShortcutAvailable: vi.fn(),
  setSendWithEnter: vi.fn(),
  showKeyboardShortcuts: vi.fn(async () => undefined),
  getInputDevices: vi.fn(() => ({ hardwareKeyboard: true, pointer: false })),
  emit(event: string, body: unknown) {
    for (const listener of native.listeners.get(event) ?? []) listener(body as never)
  },
}))
vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => ({
    setKeyboardShortcutsEnabled: native.setKeyboardShortcutsEnabled,
    setStopShortcutAvailable: native.setStopShortcutAvailable,
    setEscapeShortcutAvailable: native.setEscapeShortcutAvailable,
    setSendWithEnter: native.setSendWithEnter,
    showKeyboardShortcuts: native.showKeyboardShortcuts,
    getInputDevices: native.getInputDevices,
    addListener: (event: string, listener: (event: never) => void) => {
      const set = native.listeners.get(event) ?? new Set()
      set.add(listener)
      native.listeners.set(event, set)
      return { remove: () => set.delete(listener) }
    },
  }),
}))
import { hardwareKeyboardAttached, inputDevices, listenForKeyboardCommands, setEscapeShortcutAvailable, setSendWithEnterShortcut, setStopShortcutAvailable, showKeyboardShortcuts } from './keyboard.android'

beforeEach(() => {
  native.listeners.get('keyboardCommand')?.clear()
  native.setKeyboardShortcutsEnabled.mockClear()
  native.setStopShortcutAvailable.mockClear()
  native.setEscapeShortcutAvailable.mockClear()
})

it('takes shortcut keys only while something listens, and hands over known commands', () => {
  const first = vi.fn()
  const second = vi.fn()
  const stopFirst = listenForKeyboardCommands(first)
  const stopSecond = listenForKeyboardCommands(second)
  expect(native.setKeyboardShortcutsEnabled.mock.calls).toEqual([[true]])

  native.emit('keyboardCommand', { command: 'new-chat' })
  native.emit('keyboardCommand', { command: 'print' })
  expect(first.mock.calls).toEqual([['new-chat']])
  expect(second.mock.calls).toEqual([['new-chat']])

  stopFirst()
  stopFirst()
  expect(native.setKeyboardShortcutsEnabled.mock.calls).toEqual([[true]])
  native.emit('keyboardCommand', { command: 'stop' })
  expect(first).toHaveBeenCalledOnce()
  expect(second).toHaveBeenLastCalledWith('stop')

  stopSecond()
  expect(native.setKeyboardShortcutsEnabled.mock.calls).toEqual([[true], [false]])
})

it('passes on whether Escape stops a reply', () => {
  setStopShortcutAvailable(true)
  setStopShortcutAvailable(false)
  expect(native.setStopShortcutAvailable.mock.calls).toEqual([[true], [false]])
})

it('passes on whether Escape belongs to the chat screen, and hands its command over', () => {
  setEscapeShortcutAvailable(true)
  setEscapeShortcutAvailable(false)
  expect(native.setEscapeShortcutAvailable.mock.calls).toEqual([[true], [false]])

  const handle = vi.fn()
  const stop = listenForKeyboardCommands(handle)
  native.emit('keyboardCommand', { command: 'escape' })
  expect(handle.mock.calls).toEqual([['escape']])
  stop()
})

it('passes on the Send with Enter setting and opens the shortcuts helper', () => {
  setSendWithEnterShortcut(false)
  showKeyboardShortcuts()
  expect(native.setSendWithEnter.mock.calls).toEqual([[false]])
  expect(native.showKeyboardShortcuts).toHaveBeenCalledOnce()
})

it('reads attached devices once and follows their changes', () => {
  expect(inputDevices()).toEqual({ hardwareKeyboard: true, pointer: false })
  expect(hardwareKeyboardAttached()).toBe(true)
  const unchanged = inputDevices()
  native.emit('inputDevices', { hardwareKeyboard: true, pointer: false })
  expect(inputDevices()).toBe(unchanged)

  native.emit('inputDevices', { hardwareKeyboard: false, pointer: true })
  expect(inputDevices()).toEqual({ hardwareKeyboard: false, pointer: true })
  expect(hardwareKeyboardAttached()).toBe(false)
  expect(native.getInputDevices).toHaveBeenCalledOnce()
})
