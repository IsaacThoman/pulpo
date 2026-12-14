import type { ReactNode, Ref } from 'react';
import type { ColorValue, ImageSourcePropType, StyleProp, TextInputProps, ViewStyle } from 'react-native';
export type Action = { id?: string; image?: ImageSourcePropType; keepOpen?: boolean; submenu?: { title: string; actions: Action[] }; label: string; icon?: string; onPress: () => void; destructive?: boolean; disabled?: boolean; selected?: boolean; detail?: string };
export type ButtonProps = { label: string; icon?: string; onPress: () => void; disabled?: boolean; loading?: boolean; variant?: 'primary' | 'secondary' | 'destructive' | 'plain'; compact?: boolean; /** Standard 40dp height for buttons inside list rows; implies compact. */ dense?: boolean; /** Screen-reader label when the visible label needs more context. */ accessibilityLabel?: string };
export type IconButtonProps = { label: string; icon: string; onPress: () => void; disabled?: boolean; selected?: boolean; prominent?: boolean; size?: number; color?: ColorValue; containerColor?: ColorValue };
export type FieldHandle = { focus: () => void };
export type FieldProps = TextInputProps & { label?: string; error?: string; /** Help shown under the field while there is no error. */ supportingText?: string; icon?: string; trailingAction?: { label: string; icon: string; onPress: () => void }; /** Lets a form move focus here, e.g. from the previous field's Next key. */ fieldRef?: Ref<FieldHandle> };
export type DialogProps = { visible: boolean; title: string; onClose: () => void; children: ReactNode; contentHeight?: number; /** A full-screen page; `'compact'` only in a phone-sized window, with a bounded dialog of the same content on larger ones. */ fullScreen?: boolean | 'compact'; /** The button that closes a centered dialog: 'Done' by default, 'Cancel' for a list that applies a choice when tapped. */ dismissLabel?: string; /** A full-screen dialog's confirming action, at the end of its top bar. */ action?: { label: string; onPress: () => void; disabled?: boolean } };
export type RowProps = { title: string; detail?: string; detailLines?: number; value?: string; image?: ImageSourcePropType; icon?: string; destructive?: boolean; selected?: boolean; /** Shown dimmed and not pressable, for an action that is unavailable right now. */ disabled?: boolean; onPress?: () => void };
export type ContextMenuProps = { children: ReactNode; title: string; actions: Action[]; style?: StyleProp<ViewStyle> };
export type PromptOptions = { title: string; message?: string; value?: string; multiline?: boolean; confirmLabel?: string; fieldLabel?: string; /** Allows submitting an empty value. */ optional?: boolean; /** A web address keyboard, without capitals or autocorrection. */ keyboardType?: 'url'; onSubmit: (value: string) => void };

export type MenuAnchor = { x: number; y: number };

export type MenuSection = { id: string; title?: string; actions: Action[] };
export type MenuProps = { label: string; icon: string; actions?: Action[]; sections?: MenuSection[]; text?: string; compact?: boolean; image?: ImageSourcePropType; centered?: boolean; disabled?: boolean; color?: ColorValue };

export type SuggestionButtonProps = { label: string; onPress: () => void; fullWidth?: boolean; containerColor: ColorValue; contentColor: ColorValue };
export type CardProps = { children: ReactNode; style?: StyleProp<ViewStyle> };
export type ExtendedFabProps = { label: string; icon: string; onPress: () => void };
/** Hardware-keyboard search (Ctrl+K) focuses the field; dismissing it blurs. */
export type SearchFieldHandle = { blur: () => Promise<void>; focus: () => Promise<void> };
export type SearchFieldProps = { value: string; onChange: (value: string) => void; onFocusChange?: (focused: boolean) => void; fieldRef?: Ref<SearchFieldHandle>; placeholder?: string; /** Shows a progress indicator at the end of the field while results load. */ loading?: boolean; style?: StyleProp<ViewStyle> };
export type NavigationRowProps = { title: string; icon?: string; value?: string; expanded?: boolean; onPress: () => void };
