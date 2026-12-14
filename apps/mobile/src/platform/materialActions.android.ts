import { Keyboard, type AlertButton, type AlertOptions } from 'react-native';
import type { Action, MenuAnchor, PromptOptions } from './MaterialUI.types';

// Anchored actions use a native popup; settings choices and prompts use dialogs.
// Clear before invoking an action so a menu can safely open another surface.
export type Overlay = { kind: 'actions'; title: string; actions: Action[]; anchor?: MenuAnchor } | { kind: 'selection'; text: string } | { kind: 'prompt'; options: PromptOptions } | null;
let overlay: Overlay = null;
const listeners = new Set<() => void>();
function notify() { listeners.forEach((listener) => listener()); }
export function update(next: Overlay) { overlay = next; notify(); }
export function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function showActions(title: string, actions: Action[], anchor?: MenuAnchor) { Keyboard.dismiss(); update({kind: 'actions', title, actions, anchor}); }
export function promptText(options: PromptOptions) { Keyboard.dismiss(); update({kind: 'prompt', options}); }
export function getMaterialOverlay() { return overlay; }

export function selectText(text: string) { Keyboard.dismiss(); update({ kind: 'selection', text }); }

// Alerts queue apart from the overlay above: a confirmation or an error is
// often raised by a menu action or while a prompt is still open.
export type MaterialAlert = { id: number; title: string; message?: string; buttons: AlertButton[]; cancelable: boolean; onDismiss?: () => void };
let alerts: MaterialAlert[] = [];
let nextAlertId = 0;

/** At most three buttons, laid out as Material dialogs read: the dismissive action first and the confirming action last. */
export function materialAlertButtons(buttons?: AlertButton[]): AlertButton[] {
  const valid = buttons?.length ? buttons.slice(0, 3) : [{ text: 'OK' }];
  const cancel = valid.find((button) => button.style === 'cancel');
  return cancel ? [cancel, ...valid.filter((button) => button !== cancel)] : valid;
}

/** `Alert.alert` with a Material 3 dialog. As with React Native's Android alert, only `cancelable: true` lets Back or a tap outside dismiss it, and that calls `onDismiss` rather than a button. */
export function showAlert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
  Keyboard.dismiss();
  alerts = [...alerts, { id: nextAlertId++, title, message, buttons: materialAlertButtons(buttons), cancelable: options?.cancelable === true, onDismiss: options?.onDismiss }];
  notify();
}
export function getMaterialAlert() { return alerts[0] ?? null; }
export function closeAlert(id: number) { alerts = alerts.filter((alert) => alert.id !== id); notify(); }
