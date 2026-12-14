import { Alert, type AlertButton, type AlertOptions } from 'react-native';
import type { Action, MenuAnchor, PromptOptions } from './MaterialUI.types';
export function showActions(title: string, actions: Action[], _anchor?: MenuAnchor) { Alert.alert(title, undefined, actions.map((action) => ({text: action.label, onPress: action.onPress}))); }
export function promptText(options: PromptOptions) {
  const buttons: AlertButton[] | ((value: string) => void) = options.confirmLabel
    ? [{ text: 'Cancel', style: 'cancel' }, { text: options.confirmLabel, isPreferred: true, onPress: (value?: string) => options.onSubmit(value ?? '') }]
    : options.onSubmit;
  Alert.prompt(options.title, options.message, buttons, 'plain-text', options.value, options.keyboardType === 'url' ? 'url' : undefined);
}

export function selectText(text: string) { Alert.alert('Select text', text); }

/** `Alert.alert`; Android presents it as a Material 3 dialog instead. */
export function showAlert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) { Alert.alert(title, message, buttons, options); }
