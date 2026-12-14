import { requireOptionalNativeModule } from 'expo-modules-core'
import { useSyncExternalStore } from 'react'
import type { InputDevices, KeyboardCommand } from './keyboard'

export type { InputDevices, KeyboardCommand } from './keyboard'

interface Subscription { remove(): void }
interface KeyboardModule {
  setKeyboardShortcutsEnabled(enabled: boolean): void
  setStopShortcutAvailable(available: boolean): void
  getInputDevices(): InputDevices
  addListener(event: 'keyboardCommand', listener: (event: { command: string }) => void): Subscription
  addListener(event: 'inputDevices', listener: (devices: InputDevices) => void): Subscription
}
const native = requireOptionalNativeModule<KeyboardModule>('PulpoShortcuts')

const COMMANDS: ReadonlySet<string> = new Set<KeyboardCommand>(['new-chat', 'search', 'toggle-sidebar', 'settings', 'stop'])
const NO_INPUT_DEVICES: InputDevices = { hardwareKeyboard: false, pointer: false }

let commandListeners = 0

/**
 * Ctrl+N, Ctrl+K, Ctrl+Shift+S, Ctrl+, and Escape while a reply is written. The native side takes
 * these keys, and lists them in the Keyboard Shortcuts Helper (Meta+/), only while something listens.
 */
export function listenForKeyboardCommands(handle: (command: KeyboardCommand) => void): () => void {
  if (!native) return () => undefined
  const subscription = native.addListener('keyboardCommand', ({ command }) => {
    if (COMMANDS.has(command)) handle(command as KeyboardCommand)
  })
  commandListeners += 1
  if (commandListeners === 1) native.setKeyboardShortcutsEnabled(true)
  let listening = true
  return () => {
    if (!listening) return
    listening = false
    subscription.remove()
    commandListeners -= 1
    if (commandListeners === 0) native.setKeyboardShortcutsEnabled(false)
  }
}

/** Whether Escape should stop the reply being written in the chat on screen, rather than go back. */
export function setStopShortcutAvailable(available: boolean): void {
  native?.setStopShortcutAvailable(available)
}

let devices: InputDevices | null = null
const deviceSubscribers = new Set<() => void>()

function sameDevices(a: InputDevices, b: InputDevices): boolean {
  return a.hardwareKeyboard === b.hardwareKeyboard && a.pointer === b.pointer
}

/** What is attached now. Read once from the native side, then kept current by its change events. */
export function inputDevices(): InputDevices {
  if (devices) return devices
  if (!native) return NO_INPUT_DEVICES
  native.addListener('inputDevices', (next) => {
    const value = { hardwareKeyboard: Boolean(next.hardwareKeyboard), pointer: Boolean(next.pointer) }
    if (devices && sameDevices(devices, value)) return
    devices = value
    for (const notify of deviceSubscribers) notify()
  })
  const initial = native.getInputDevices()
  devices = { hardwareKeyboard: Boolean(initial.hardwareKeyboard), pointer: Boolean(initial.pointer) }
  return devices
}

function subscribeToInputDevices(notify: () => void): () => void {
  deviceSubscribers.add(notify)
  return () => { deviceSubscribers.delete(notify) }
}

export function useInputDevices(): InputDevices {
  return useSyncExternalStore(subscribeToInputDevices, inputDevices, inputDevices)
}

export function hardwareKeyboardAttached(): boolean {
  return inputDevices().hardwareKeyboard
}
