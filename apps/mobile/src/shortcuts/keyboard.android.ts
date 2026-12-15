import { requireOptionalNativeModule } from 'expo-modules-core'
import { useSyncExternalStore } from 'react'
import type { InputDevices, KeyboardCommand } from './keyboard'

export type { InputDevices, KeyboardCommand } from './keyboard'

interface Subscription { remove(): void }
interface KeyboardModule {
  setKeyboardShortcutsEnabled(enabled: boolean): void
  setStopShortcutAvailable(available: boolean): void
  setEscapeShortcutAvailable(available: boolean): void
  setSendWithEnter(sendWithEnter: boolean): void
  showKeyboardShortcuts(): Promise<void>
  getInputDevices(): InputDevices
  addListener(event: 'keyboardCommand', listener: (event: { command: string }) => void): Subscription
  addListener(event: 'inputDevices', listener: (devices: InputDevices) => void): Subscription
}
const native = requireOptionalNativeModule<KeyboardModule>('PulpoShortcuts')

const COMMANDS: ReadonlySet<string> = new Set<KeyboardCommand>(['new-chat', 'search', 'toggle-sidebar', 'settings', 'stop', 'escape'])
const NO_INPUT_DEVICES: InputDevices = { hardwareKeyboard: false, pointer: false }

let commandListeners = 0

/**
 * Ctrl+N, Ctrl+K, Ctrl+B or Ctrl+Shift+S, Ctrl+, and Escape on the chat screen. The native side
 * takes these keys, and lists them in the Keyboard Shortcuts Helper (Meta+/), only while something
 * listens. Ctrl+B is left to the focused view when it uses it (bold in an editor).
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

/**
 * Whether the chat screen is in front, so Escape closes what is open in it ('escape') and never acts
 * as Back, which would leave the chat. A reply being written takes Escape first ('stop').
 */
export function setEscapeShortcutAvailable(available: boolean): void {
  native?.setEscapeShortcutAvailable(available)
}

/** Lets the Keyboard Shortcuts Helper list Enter and Ctrl+Enter the way the composer treats them. */
export function setSendWithEnterShortcut(sendWithEnter: boolean): void {
  native?.setSendWithEnter(sendWithEnter)
}

/** Opens the system Keyboard Shortcuts Helper, which lists the app's shortcuts with the system's. */
export function showKeyboardShortcuts(): void {
  void native?.showKeyboardShortcuts()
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
