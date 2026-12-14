// Metro selects keyboard.android.ts on Android, the only platform these come from: hardware
// keyboard shortcuts and the attached keyboard, mouse or touchpad are read from its main activity.
export type KeyboardCommand = 'new-chat' | 'search' | 'toggle-sidebar' | 'settings' | 'stop' | 'escape'

export interface InputDevices {
  /** A physical keyboard is attached and in use (a keyboard cover or dock, Bluetooth, USB, a Chromebook). */
  hardwareKeyboard: boolean
  /** A mouse or touchpad is attached. */
  pointer: boolean
}

const NO_INPUT_DEVICES: InputDevices = { hardwareKeyboard: false, pointer: false }

export function listenForKeyboardCommands(_handle: (command: KeyboardCommand) => void): () => void { return () => undefined }
export function setStopShortcutAvailable(_available: boolean): void {}
export function setEscapeShortcutAvailable(_available: boolean): void {}
export function setSendWithEnterShortcut(_sendWithEnter: boolean): void {}
export function showKeyboardShortcuts(): void {}
export function inputDevices(): InputDevices { return NO_INPUT_DEVICES }
export function useInputDevices(): InputDevices { return NO_INPUT_DEVICES }
export function hardwareKeyboardAttached(): boolean { return false }
