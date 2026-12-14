import { createContext, Fragment, memo, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Keyboard, Modal, StyleSheet, Text as RNText, View, useWindowDimensions, type AlertButton } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { KeyboardAvoidingView as FrameSyncedKeyboardAvoidingView, useKeyboardState } from 'react-native-keyboard-controller';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  AlertDialog, Box, Button, Card, Column, DropdownMenu, DropdownMenuItem, ExtendedFloatingActionButton, FilledIconButton,
  FilledTonalButton, FilledTonalIconButton, Host, HorizontalDivider, Icon, IconButton, ListItem, Spacer,
  LoadingIndicator, OutlinedTextField, RadioButton, RNHostView, Row,
  SegmentedButton, Shape, SingleChoiceSegmentedButtonRow, Switch, Text, TextButton, TextField, type TextFieldRef,
  useMaterialColors, useNativeState,
} from '@expo/ui/jetpack-compose';
import { clickable, defaultMinSize, fillMaxSize, fillMaxWidth, imePadding, padding, selectable, selectableGroup, semantics, size, toggleable, verticalScroll, weight, width, wrapContentWidth } from '@expo/ui/jetpack-compose/modifiers';
import { closeAlert, getMaterialAlert, getMaterialOverlay, showActions, showAlert, subscribe, update, type MaterialAlert } from './materialActions.android';
import { androidDialogBodyHeight, clampMenuAnchor } from './androidLayout';
import { AppPressable } from './AppPressable';
import { ContextMenuTarget } from '../native/ContextMenuTarget';
import { Haptics } from './haptics';
import { longPressDuration } from './longPress';
import { windowSizeClass } from '../responsive';
import { materialTint } from './materialTint';
import { materialIcon } from './materialIcons';
import type { Action, ButtonProps, CardProps, ExtendedFabProps, SearchFieldProps, SuggestionButtonProps, NavigationRowProps, ContextMenuProps, FieldProps, IconButtonProps, PromptOptions, RowProps, DialogProps, MenuProps, MenuSection } from './MaterialUI.types';
export type { Action } from './MaterialUI.types';

export function MaterialButton({ label, icon, onPress, disabled, loading, variant = 'primary', compact: compactProp, dense, accessibilityLabel }: ButtonProps) {
  const colors = useMaterialColors();
  const compact = compactProp || dense;
  const Component = variant === 'plain' ? TextButton : variant === 'secondary' ? FilledTonalButton : Button;
  const hostStyle = dense ? undefined : compact ? { minWidth: 124 } : { width: '100%' as const };
  const button = <Host matchContents={dense ? true : { vertical: true }} style={hostStyle} ignoreSafeAreaKeyboardInsets>
    <Component enabled={!disabled && !loading} onClick={onPress} modifiers={dense ? [defaultMinSize({ minWidth: 72, minHeight: 40 })] : [fillMaxWidth(), defaultMinSize({ minHeight: 52 })]}
      contentPadding={dense ? { start: 16, end: 16, top: 8, bottom: 8 } : undefined}
      colors={variant === 'destructive' ? { containerColor: colors.errorContainer, contentColor: colors.onErrorContainer } : undefined}>
      {loading ? <LoadingIndicator modifiers={[size(dense ? 20 : 24, dense ? 20 : 24)]} /> : icon ? <Icon source={materialIcon(icon)} size={dense ? 18 : 24} /> : null}
      {loading || icon ? <Spacer modifiers={[width(8)]} /> : null}
      <Text style={{ fontSize: dense ? 14 : 16, fontWeight: '600', textAlign: 'center' }} maxLines={dense ? 1 : undefined} modifiers={compact ? [] : [weight(1)]}>{label}</Text>
    </Component>
  </Host>;
  if (!accessibilityLabel) return button;
  // The Compose semantics modifier can't set a content description, so a more
  // specific screen-reader label lives on an RN wrapper that hides the native button.
  const inactive = Boolean(disabled || loading);
  return <View style={hostStyle} accessible accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: inactive }}
    accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === 'activate' && !inactive) onPress(); }}>
    <View importantForAccessibility="no-hide-descendants">{button}</View>
  </View>;
}

// Icon buttons and menus are Compose hosts: unchanged props must not reach Compose again.
export const MaterialIconButton = memo(function MaterialIconButton({ label, icon, onPress, disabled, selected, prominent, size: requestedSize = 48, color, containerColor }: IconButtonProps) {
  const colors = useMaterialColors();
  const dimension = Math.max(48, requestedSize);
  const Component = prominent ? FilledIconButton : selected ? FilledTonalIconButton : IconButton;
  return <Host style={{ width: dimension, height: dimension }} ignoreSafeAreaKeyboardInsets>
    <Component enabled={!disabled} onClick={onPress} colors={containerColor ? { containerColor: materialTint(containerColor, colors), contentColor: materialTint(color, colors) } : !prominent && !selected ? { contentColor: colors.onSurface, disabledContentColor: colors.outline } : undefined} modifiers={[size(dimension, dimension)]}>
      <Icon source={materialIcon(icon)} size={24} contentDescription={label} tint={materialTint(color, colors)} />
    </Component>
  </Host>;
});

export function MaterialField({ label, error, supportingText, icon, trailingAction, fieldRef, ...props }: FieldProps) {
  const nativeRef = useRef<TextFieldRef>(null);
  useImperativeHandle(fieldRef, () => ({
    focus: async () => {
      // The native handler is unbound until the field is composed and after it is disposed.
      try { await nativeRef.current?.focus(); } catch { /* Moving focus is best effort. */ }
    },
  }), []);
  const value = useNativeState(String(props.value ?? ''));
  const lastNativeText = useRef(String(props.value ?? ''));
  useEffect(() => {
    const next = String(props.value ?? '');
    if (next !== lastNativeText.current) { lastNativeText.current = next; value.set(next); }
  }, [value, props.value]);
  const onValueChange = (next: string) => { lastNativeText.current = next; props.onChangeText?.(next); };
  // Compose reports focus as a boolean, including an unfocused report on first layout, so blur only follows a real focus.
  const focused = useRef(false);
  const onFocusChanged = (next: boolean) => {
    if (next === focused.current) return;
    focused.current = next;
    (next ? props.onFocus : props.onBlur)?.({ nativeEvent: { text: value.get() } } as never);
  };
  const keyboardType = props.secureTextEntry || props.keyboardType === 'visible-password' ? 'password' : props.keyboardType === 'email-address' ? 'email' : props.keyboardType === 'url' ? 'uri' : props.keyboardType === 'number-pad' || props.keyboardType === 'numeric' ? 'number' : props.keyboardType === 'decimal-pad' ? 'decimal' : props.keyboardType === 'phone-pad' ? 'phone' : 'text';
  const submit = () => {
    if (props.onSubmitEditing) props.onSubmitEditing({ nativeEvent: { text: value.get() } } as never);
    else Keyboard.dismiss();
  };
  // Next keeps the keyboard up for whichever field the form focuses through onSubmitEditing.
  const next = () => props.onSubmitEditing?.({ nativeEvent: { text: value.get() } } as never);
  return <Host matchContents={{ vertical: true }} style={{ width: '100%' }} ignoreSafeAreaKeyboardInsets>
    <OutlinedTextField ref={nativeRef} value={value} onValueChange={onValueChange} onFocusChanged={onFocusChanged} enabled={props.editable !== false} autoFocus={props.autoFocus}
      singleLine={!props.multiline} minLines={props.multiline ? 4 : 1} maxLines={props.multiline ? 8 : 1} maxLength={props.maxLength}
      isError={Boolean(error)} visualTransformation={props.secureTextEntry ? 'password' : 'none'} modifiers={[fillMaxWidth(), semantics({ contentType: props.autoComplete })]}
      keyboardOptions={{ keyboardType, capitalization: props.autoCapitalize === 'none' ? 'none' : props.autoCapitalize ?? 'sentences', autoCorrectEnabled: props.autoCorrect !== false, imeAction: props.returnKeyType === 'go' ? 'go' : props.returnKeyType === 'search' ? 'search' : props.returnKeyType === 'next' ? 'next' : 'done' }}
      keyboardActions={{ onDone: submit, onGo: submit, onSearch: submit, onNext: next }}>
      <OutlinedTextField.Label><Text>{label ?? props.accessibilityLabel ?? props.placeholder ?? ''}</Text></OutlinedTextField.Label>
      {props.placeholder ? <OutlinedTextField.Placeholder><Text>{props.placeholder}</Text></OutlinedTextField.Placeholder> : null}
      {icon ? <OutlinedTextField.LeadingIcon><Icon source={materialIcon(icon)} size={24} /></OutlinedTextField.LeadingIcon> : null}
      {trailingAction ? <OutlinedTextField.TrailingIcon><IconButton onClick={trailingAction.onPress}><Icon source={materialIcon(trailingAction.icon)} size={24} contentDescription={trailingAction.label} /></IconButton></OutlinedTextField.TrailingIcon> : null}
      {error || supportingText ? <OutlinedTextField.SupportingText><Text>{error || supportingText}</Text></OutlinedTextField.SupportingText> : null}
    </OutlinedTextField>
  </Host>;
}

export function MaterialSwitch({ label, value, onChange }: {label: string; value: boolean; onChange: (value: boolean) => void}) {
  return <View accessible accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value }}
    accessibilityActions={[{ name: 'activate' }]} onAccessibilityAction={() => onChange(!value)} onAccessibilityTap={() => onChange(!value)}>
    <View importantForAccessibility="no-hide-descendants"><Host style={{ width: 56, height: 48 }}><Switch value={value} onCheckedChange={onChange}>
      <Switch.ThumbContent><Icon source={materialIcon(value ? 'checkmark' : 'xmark')} size={16} /></Switch.ThumbContent>
    </Switch></Host></View>
  </View>;
}

export function MaterialSegmented<T extends string>({ options, value, onChange }: {options: readonly {value: T; label: string}[]; value: T; onChange: (value: T) => void}) {
  return <Host matchContents={{ vertical: true }} style={{ width: '100%' }}><SingleChoiceSegmentedButtonRow modifiers={[fillMaxWidth()]}>
    {options.map((option) => <SegmentedButton key={option.value} selected={value === option.value} onClick={() => onChange(option.value)}><SegmentedButton.Label><Text>{option.label}</Text></SegmentedButton.Label></SegmentedButton>)}
  </SingleChoiceSegmentedButtonRow></Host>;
}

/**
 * Rows take the surface they sit on: settings cards are surfaceContainerLow, while rows in a dialog
 * draw no container of their own, so they don't band against the dialog behind them.
 */
const InDialogContext = createContext(false);
const TRANSPARENT = '#00000000';

export function MaterialRow({ title, detail, detailLines, value, image, icon, destructive, selected, disabled, onPress }: RowProps) {
  const colors = useMaterialColors();
  const rowContainer = useContext(InDialogContext) ? TRANSPARENT : colors.surfaceContainerLow;
  const { fontScale, width: windowWidth } = useWindowDimensions();
  const stackedValue = Boolean(value && (value.length > 20 || fontScale >= 1.5 || windowWidth < 360));
  // Material 3 disabled content: onSurface at 38%.
  const disabledColor = `${colors.onSurface.slice(0, 7)}61`;
  const row = <Host matchContents={{ vertical: true }} style={{ width: '100%' }}><ListItem modifiers={!onPress || disabled ? [] : selected === undefined ? [clickable(onPress)] : [selectable(selected, onPress, 'radioButton')]}
    colors={disabled
      ? { containerColor: rowContainer, contentColor: disabledColor, leadingContentColor: disabledColor, supportingContentColor: disabledColor, trailingContentColor: disabledColor }
      : { containerColor: selected ? colors.secondaryContainer : rowContainer, contentColor: destructive ? colors.error : colors.onSurface }}>
    <ListItem.HeadlineContent><Text style={{ typography: 'bodyLarge' }}>{title}</Text></ListItem.HeadlineContent>
    {detail || stackedValue ? <ListItem.SupportingContent><Text maxLines={detailLines} overflow="ellipsis">{[detail, stackedValue ? value : undefined].filter(Boolean).join('\n')}</Text></ListItem.SupportingContent> : null}
    {image || icon ? <ListItem.LeadingContent><Icon source={image ?? materialIcon(icon!)} tint={image ? null : undefined} size={24} /></ListItem.LeadingContent> : null}
    {(value && !stackedValue) || selected ? <ListItem.TrailingContent>{selected ? <Icon source={materialIcon('checkmark')} size={24} contentDescription={onPress ? undefined : 'Selected'} /> : <Text>{value}</Text>}</ListItem.TrailingContent> : null}
  </ListItem></Host>;
  if (!disabled) return row;
  // A ListItem without a click action reads as plain text; say that the action is unavailable.
  return <View accessible accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={[title, detail, value].filter(Boolean).join(', ')} accessibilityState={{ disabled: true }}>
    <View importantForAccessibility="no-hide-descendants">{row}</View>
  </View>;
}

const EMPTY_ACTIONS: Action[] = [];
const EMPTY_SECTIONS: MenuSection[] = [];
export const MaterialMenu = memo(function MaterialMenu({ label, icon, actions = EMPTY_ACTIONS, sections = EMPTY_SECTIONS, text, compact, image, centered, disabled, color }: MenuProps) {
  const [expanded, setExpanded] = useState(false);
  const [submenu, setSubmenu] = useState<Action['submenu']>();
  const colors = useMaterialColors();
  const dismiss = () => { setExpanded(false); setSubmenu(undefined); };
  useEffect(() => { if (disabled) { setExpanded(false); setSubmenu(undefined); } }, [disabled]);
  const select = (action: Action) => {
    if (disabled || action.disabled) return;
    if (action.submenu) { setSubmenu(action.submenu); return; }
    if (action.keepOpen) setSubmenu(undefined);
    else dismiss();
    action.onPress();
  };
  const groups: MenuSection[] = submenu
    ? [{ id: 'back', actions: [{ label: 'Back', icon: 'arrow.left', onPress: () => setSubmenu(undefined), keepOpen: true }] }, { id: 'submenu', title: submenu.title, actions: submenu.actions }]
    : [...sections, ...(actions.length ? [{ id: 'actions', actions }] : [])];
  // The host bounds long labels, but the native button wraps its contents.
  // Reserve the chevron inside the label's intrinsic width: Row weight would
  // stretch short labels, while an unweighted Row could push the chevron out.
  // Let compact labels shrink to the actual row space as composer actions
  // appear (for example, Shelve), keeping every icon button at its full size.
  // Larger text grows the button past its 48 dp minimum rather than clipping the line. A centered
  // or compact trigger also widens its label's slot (still bounded by the parent); one beside a row
  // title keeps its width, so the title keeps its room.
  const { fontScale } = useWindowDimensions();
  const widthScale = centered || compact ? Math.min(Math.max(fontScale, 1), 1.5) : 1;
  const triggerWidth = text ? Math.round((compact ? 200 : 230) * widthScale) : 48;
  const host = <Host matchContents={text ? { vertical: true } : undefined} style={{ width: triggerWidth, maxWidth: '100%', ...(text ? { minHeight: 48 } : { height: 48 }), flexShrink: text && compact ? 1 : 0 }} ignoreSafeAreaKeyboardInsets><DropdownMenu expanded={expanded && !disabled} onDismissRequest={dismiss} modifiers={text ? [wrapContentWidth(centered ? 'centerHorizontally' : 'start')] : undefined}>
    <DropdownMenu.Trigger>{text ? <TextButton enabled={!disabled} onClick={() => setExpanded(true)} modifiers={[defaultMinSize({ minHeight: 48 })]}>
      {image ? <><Icon source={image} tint={null} size={24} /><Spacer modifiers={[width(8)]} /></> : null}
      <Box contentAlignment="centerEnd">
        <Text style={{ typography: 'titleMedium' }} maxLines={1} overflow="ellipsis" modifiers={[padding(0, 0, 26, 0)]}>{text}</Text>
        <Icon source={materialIcon(icon)} size={18} />
      </Box>
    </TextButton> : <IconButton enabled={!disabled} colors={{ contentColor: colors.onSurface, disabledContentColor: colors.outline }} onClick={() => setExpanded(true)}><Icon source={materialIcon(icon)} size={24} contentDescription={label} tint={disabled ? undefined : materialTint(color, colors)} /></IconButton>}</DropdownMenu.Trigger>
    <DropdownMenu.Items>{groups.map((group, index) => <Fragment key={group.id}>
      {index > 0 ? <HorizontalDivider modifiers={[padding(0, 8, 0, 8)]} /> : null}
      {group.title ? <Text color={colors.onSurfaceVariant} style={{ typography: 'labelLarge' }} modifiers={[padding(16, 8, 16, 8)]}>{group.title}</Text> : null}
      <MenuItems actions={group.actions} onSelect={select} />
    </Fragment>)}</DropdownMenu.Items>
  </DropdownMenu></Host>;
  if (!text) return host;
  // Compose merges the label and the chevron into the button and can't say the menu is open, so an
  // RN wrapper speaks for the trigger: its name once, the button role and expanded or collapsed.
  return <View style={{ maxWidth: '100%', flexShrink: compact ? 1 : 0 }} accessible accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ expanded: expanded && !disabled, disabled: Boolean(disabled) }} accessibilityActions={[{ name: 'activate' }]}
    onAccessibilityAction={(event) => { if (event.nativeEvent.actionName === 'activate' && !disabled) setExpanded(true); }}>
    <View importantForAccessibility="no-hide-descendants">{host}</View>
  </View>;
});

// Material caps a dialog in place of a full-screen page at this size, on tablets and unfolded foldables.
const LARGE_DIALOG_MAX_WIDTH = 640;
const LARGE_DIALOG_MAX_HEIGHT = 720;
/** Below this height a dialog would leave too little room for a list or a long draft. */
const LARGE_DIALOG_MIN_WINDOW_HEIGHT = 480;
function compactWindow(width: number, height: number) {
  return windowSizeClass(width) === 'compact' || height < LARGE_DIALOG_MIN_WINDOW_HEIGHT;
}

// A dialog with a text field draws edge to edge and pads itself above the keyboard, so it rises
// with the keyboard frame by frame; the system would otherwise move it in one jump afterwards.
const KEYBOARD_AWARE_DIALOG = { decorFitsSystemWindows: false } as const;

// Short forms stay centered; searchable catalogs can use a full-screen page
// when the window or text size leaves too little room for a dialog.
export function MaterialDialog({ visible, title, onClose, children, contentHeight = 320, fullScreen, action, dismissLabel = 'Done' }: DialogProps) {
  const { height: screenHeight, width: screenWidth, fontScale } = useWindowDimensions();
  const colors = useMaterialColors();
  // Known as the keyboard starts to rise, so the body shrinks as the dialog moves rather than after.
  const keyboardHeight = useKeyboardState((state) => state.isVisible ? state.height : 0);
  if (!visible) return null;
  // A page for phones only: a tablet or unfolded foldable gets a bounded dialog with the same top bar.
  if (fullScreen === 'compact' && !compactWindow(screenWidth, screenHeight)) {
    const pageWidth = Math.min(screenWidth - 48, LARGE_DIALOG_MAX_WIDTH);
    // The page shrinks with the space the keyboard leaves (it can open with the search field
    // focused), so its top bar and field stay on screen.
    return <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <AppPressable accessible={false} importantForAccessibility="no" android_ripple={null} onPress={onClose} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.32)' }]} />
      <SafeAreaView edges={['top', 'bottom']} pointerEvents="box-none" style={{ flex: 1 }}><FrameSyncedKeyboardAvoidingView behavior="padding" pointerEvents="box-none" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 24 }}>
        <View style={{ width: pageWidth, height: LARGE_DIALOG_MAX_HEIGHT, flexShrink: 1, borderRadius: 28, overflow: 'hidden', backgroundColor: colors.surfaceContainerHigh }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingHorizontal: 8, gap: 8 }}>
            <MaterialIconButton label={`Close ${title.toLowerCase()}`} icon="xmark" onPress={onClose} />
            <RNText accessibilityRole="header" style={{ flex: 1, color: colors.onSurface, fontSize: 24, paddingVertical: 12 }}>{title}</RNText>
            {action ? <MaterialButton variant="plain" dense label={action.label} disabled={action.disabled} onPress={action.onPress} /> : null}
          </View>
          <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 16, paddingBottom: 16 }}>{children}</View>
        </View>
      </FrameSyncedKeyboardAvoidingView></SafeAreaView>
    </Modal>;
  }
  // Inside the safe area, the keyboard-controller view's frame already ends at the navigation bar.
  if (fullScreen) return <Modal visible animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
    <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.surface }}><FrameSyncedKeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingHorizontal: 8, gap: 8 }}>
        <MaterialIconButton label={`Close ${title.toLowerCase()}`} icon="arrow.left" onPress={onClose} />
        <RNText accessibilityRole="header" style={{ flex: 1, color: colors.onSurface, fontSize: 24, paddingVertical: 12 }}>{title}</RNText>
        {action ? <MaterialButton variant="plain" dense label={action.label} disabled={action.disabled} onPress={action.onPress} /> : null}
      </View>
      <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 16, paddingBottom: 8 }}><InDialogContext.Provider value>{children}</InDialogContext.Provider></View>
    </FrameSyncedKeyboardAvoidingView></SafeAreaView>
  </Modal>;
  const dialogWidth = Math.min(screenWidth - 48, 560);
  return <Host style={{ position: 'absolute', width: 1, height: 1 }}><AlertDialog onDismissRequest={onClose} properties={{ ...KEYBOARD_AWARE_DIALOG, usePlatformDefaultWidth: false }} modifiers={[width(dialogWidth), imePadding()]}>
    <AlertDialog.Title><Text style={{ typography: 'headlineSmall' }}>{title}</Text></AlertDialog.Title>
    <AlertDialog.Text><RNHostView matchContents><View style={{ width: dialogWidth - 48, height: androidDialogBodyHeight(screenHeight - keyboardHeight, contentHeight * Math.min(fontScale, 1.5), fontScale) }}><InDialogContext.Provider value>{children}</InDialogContext.Provider></View></RNHostView></AlertDialog.Text>
    <AlertDialog.ConfirmButton><TextButton onClick={onClose}><Text>{dismissLabel}</Text></TextButton></AlertDialog.ConfirmButton>
  </AlertDialog></Host>;
}
export function MaterialLoading() { return <Host style={{ width: 48, height: 48 }}><LoadingIndicator /></Host>; }

// Long enough that a tap on a button inside the wrapped view shows only its own ripple.
const CONTEXT_PRESS_FEEDBACK_DELAY_MS = 150;
// Mounted only while shown, so the many wrapped views of a transcript never resolve colors.
function ContextStateLayer() {
  const colors = useMaterialColors();
  return <View pointerEvents="none" style={{ position: 'absolute', top: -4, right: -4, bottom: -4, left: -4, borderRadius: 20, backgroundColor: colors.onSurface, opacity: 0.12 }} />;
}
export function MaterialContextMenu({ title, actions, children, style }: ContextMenuProps) {
  const menu = useRef({ title, actions });
  menu.current = { title, actions };
  const [pressed, setPressed] = useState(false);
  const [shown, setShown] = useState<Action[] | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // A Pressable would take the JS responder on touch down, and on Fabric the
  // responder view then intercepts every later move from its native children.
  // That cancels horizontal scrollers inside messages (display math, tables)
  // unless the drag outruns the responder grant. A native long-press gesture
  // yields to those scrollers instead, so the press feedback a native
  // long-clickable view gives is supplied here: a state layer and the tick.
  // Without actions the gesture stays out of the way, so a long press reaches the native view.
  const enabled = actions.length > 0;
  const open = useCallback((anchor: { x: number; y: number }) => {
    const current = menu.current;
    if (!current.actions.length) return false;
    setShown(current.actions);
    setPressed(false);
    showActions(current.title, current.actions, anchor);
    return true;
  }, []);
  const longPress = useMemo(() => Gesture.LongPress().minDuration(longPressDuration(400)).runOnJS(true).enabled(enabled)
    .onBegin(() => { if (menu.current.actions.length) pressTimer.current = setTimeout(() => setPressed(true), CONTEXT_PRESS_FEEDBACK_DELAY_MS); })
    .onStart((event) => {
      if (open({ x: event.absoluteX, y: event.absoluteY })) void Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press);
    })
    .onFinalize(() => { clearTimeout(pressTimer.current); setPressed(false); }), [enabled, open]);
  useEffect(() => () => clearTimeout(pressTimer.current), []);
  // The wrapped view stays highlighted for as long as its own menu is open.
  useEffect(() => {
    if (!shown) return;
    const sync = () => { const overlay = getMaterialOverlay(); if (overlay?.kind !== 'actions' || overlay.actions !== shown) setShown(null); };
    sync();
    return subscribe(sync);
  }, [shown]);
  // The wrapper is deliberately not an accessibility element: TalkBack would
  // read everything inside it as one item and hide its links. Screen reader
  // users reach the same actions on an accessible child, or by double-tap-and-hold.
  // A mouse's right-click (or a touchpad's two-finger click) and the Menu key open the same menu,
  // natively: a gesture handler can't tell a finger's tap from a secondary click.
  return <GestureDetector gesture={longPress}>
    <ContextMenuTarget enabled={enabled} style={style} onContextMenu={open}>
      {children}
      {pressed || shown ? <ContextStateLayer /> : null}
    </ContextMenuTarget>
  </GestureDetector>;
}
function MenuItems({ actions, onSelect }: { actions: Action[]; onSelect: (action: Action) => void }) {
  const colors = useMaterialColors();
  return <>{actions.map((action) => <DropdownMenuItem key={action.id ?? action.label} modifiers={[defaultMinSize({ minWidth: 200 })]} enabled={!action.disabled} onClick={() => onSelect(action)}>
    <DropdownMenuItem.Text><Column><Text style={{ typography: 'bodyLarge' }} color={action.destructive ? colors.error : undefined}>{action.label}</Text>{action.detail ? <Text color={colors.onSurfaceVariant} style={{ typography: 'bodySmall' }}>{action.detail}</Text> : null}</Column></DropdownMenuItem.Text>
    {action.image || action.icon ? <DropdownMenuItem.LeadingIcon><Icon source={action.image ?? materialIcon(action.icon!)} tint={action.image ? null : undefined} size={24} /></DropdownMenuItem.LeadingIcon> : null}
    {action.selected || action.submenu ? <DropdownMenuItem.TrailingIcon><Icon source={materialIcon(action.submenu ? 'chevron.right' : 'checkmark')} size={20} contentDescription={action.submenu ? undefined : 'Selected'} /></DropdownMenuItem.TrailingIcon> : null}
  </DropdownMenuItem>)}</>;
}

// Long text gets a page of its own: the field fills the space above the keyboard, and the
// confirming action stays in the top bar where the keyboard can't cover it.
function FullScreenPrompt({ options }: { options: PromptOptions }) {
  const colors = useMaterialColors();
  const initial = options.value ?? '';
  const [text, setText] = useState(initial);
  const value = useNativeState(initial);
  const selection = useNativeState({ start: initial.length, end: initial.length });
  const canSubmit = Boolean(text.trim()) || Boolean(options.optional);
  const submit = () => { if (canSubmit) { update(null); options.onSubmit(text.trim()); } };
  // Back, a back swipe or the arrow would otherwise drop an edit in progress.
  const close = () => {
    if (text === initial) { update(null); return; }
    showAlert('Discard changes?', undefined, [{ text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => update(null) }]);
  };
  return <MaterialDialog visible fullScreen title={options.title} onClose={close} action={{ label: options.confirmLabel ?? 'Save', disabled: !canSubmit, onPress: submit }}>
    {options.message ? <RNText style={{ color: colors.onSurfaceVariant, fontSize: 14, lineHeight: 20, paddingBottom: 12 }}>{options.message}</RNText> : null}
    <Host style={{ flex: 1, minHeight: 120 }} ignoreSafeAreaKeyboardInsets>
      <OutlinedTextField value={value} selection={selection} onValueChange={setText} autoFocus keyboardOptions={{ capitalization: 'sentences', autoCorrectEnabled: true }} modifiers={[fillMaxSize()]}>
        <OutlinedTextField.Label><Text>{options.fieldLabel ?? 'Message'}</Text></OutlinedTextField.Label>
      </OutlinedTextField>
    </Host>
  </MaterialDialog>;
}

function Prompt({ options }: {options: PromptOptions}) {
  const initial = options.value ?? '';
  const [text, setText] = useState(initial);
  const value = useNativeState(initial);
  // The field opens focused with the whole value selected, so typing replaces it, as platform rename dialogs do.
  const selection = useNativeState({ start: 0, end: initial.length });
  // The keyboard's action reports the field's text itself, which can be ahead of the last change event.
  const submit = (current = text) => { const next = current.trim(); if (next || options.optional) { update(null); options.onSubmit(next); } };
  const keyboardOptions = options.keyboardType === 'url'
    ? { keyboardType: 'uri', capitalization: 'none', autoCorrectEnabled: false, imeAction: 'done' } as const
    : { capitalization: 'sentences', imeAction: options.multiline ? 'default' : 'done' } as const;
  return <AlertDialog onDismissRequest={() => update(null)} properties={KEYBOARD_AWARE_DIALOG} modifiers={[imePadding()]}>
    <AlertDialog.Title><Text style={{ typography: 'headlineSmall' }}>{options.title}</Text></AlertDialog.Title>
    <AlertDialog.Text><Column>{options.message ? <Text>{options.message}</Text> : null}<OutlinedTextField value={value} selection={selection} onValueChange={setText} autoFocus keyboardOptions={keyboardOptions} keyboardActions={{ onDone: submit }} singleLine={!options.multiline} minLines={options.multiline ? 4 : 1} maxLines={options.multiline ? 10 : 1} modifiers={[fillMaxWidth()]}><OutlinedTextField.Label><Text>{options.fieldLabel ?? (options.multiline ? 'Message' : 'Name')}</Text></OutlinedTextField.Label></OutlinedTextField></Column></AlertDialog.Text>
    <AlertDialog.DismissButton><TextButton onClick={() => update(null)}><Text>Cancel</Text></TextButton></AlertDialog.DismissButton>
    <AlertDialog.ConfirmButton><TextButton enabled={Boolean(text.trim()) || Boolean(options.optional)} onClick={() => submit()}><Text>{options.confirmLabel ?? 'Save'}</Text></TextButton></AlertDialog.ConfirmButton>
  </AlertDialog>;
}
function AlertOverlay({ alert }: { alert: MaterialAlert }) {
  const colors = useMaterialColors();
  const button = (item: AlertButton, index: number) => <TextButton key={index} colors={item.style === 'destructive' ? { contentColor: colors.error } : undefined} onClick={() => { closeAlert(alert.id); item.onPress?.(); }}><Text>{item.text || 'OK'}</Text></TextButton>;
  const dismissive = alert.buttons.slice(0, -1);
  return <Host style={{ position: 'absolute', width: 1, height: 1 }} ignoreSafeAreaKeyboardInsets>
    <AlertDialog onDismissRequest={() => { closeAlert(alert.id); alert.onDismiss?.(); }} properties={{ dismissOnBackPress: alert.cancelable, dismissOnClickOutside: alert.cancelable }}>
      {alert.title ? <AlertDialog.Title><Text style={{ typography: 'headlineSmall' }}>{alert.title}</Text></AlertDialog.Title> : null}
      {alert.message ? <AlertDialog.Text><Column modifiers={[verticalScroll()]}><Text>{alert.message}</Text></Column></AlertDialog.Text> : null}
      {dismissive.length ? <AlertDialog.DismissButton>{dismissive.map(button)}</AlertDialog.DismissButton> : null}
      <AlertDialog.ConfirmButton>{alert.buttons.slice(-1).map(button)}</AlertDialog.ConfirmButton>
    </AlertDialog>
  </Host>;
}
// A long-press menu keeps its secondary actions under a submenu entry, as MaterialMenu does.
function AnchoredActions({ actions, anchor, onDismiss }: { actions: Action[]; anchor: { x: number; y: number }; onDismiss: () => void }) {
  const [open, setOpen] = useState<{ actions: Action[]; submenu: NonNullable<Action['submenu']> }>();
  const submenu = open?.actions === actions ? open.submenu : undefined;
  const select = (action: Action) => {
    if (action.disabled) return;
    if (action.submenu) { setOpen({ actions, submenu: action.submenu }); return; }
    if (action.keepOpen) setOpen(undefined);
    else onDismiss();
    action.onPress();
  };
  const groups: MenuSection[] = submenu
    ? [{ id: 'back', actions: [{ label: 'Back', icon: 'arrow.left', onPress: () => setOpen(undefined), keepOpen: true }] }, { id: 'submenu', title: submenu.title, actions: submenu.actions }]
    : [{ id: 'actions', actions }];
  const colors = useMaterialColors();
  return <Host style={{ position: 'absolute', left: anchor.x, top: anchor.y, width: 1, height: 1 }} ignoreSafeAreaKeyboardInsets>
    <DropdownMenu expanded onDismissRequest={onDismiss}>
      <DropdownMenu.Trigger><Column modifiers={[size(1, 1)]} /></DropdownMenu.Trigger>
      <DropdownMenu.Items>{groups.map((group, index) => <Fragment key={group.id}>
        {index > 0 ? <HorizontalDivider modifiers={[padding(0, 8, 0, 8)]} /> : null}
        {group.title ? <Text color={colors.onSurfaceVariant} style={{ typography: 'labelLarge' }} modifiers={[padding(16, 8, 16, 8)]}>{group.title}</Text> : null}
        <MenuItems actions={group.actions} onSelect={select} />
      </Fragment>)}</DropdownMenu.Items>
    </DropdownMenu>
  </Host>;
}
function ActionsOverlay() {
  const state = useSyncExternalStore(subscribe, getMaterialOverlay);
  const colors = useMaterialColors();
  const window = useWindowDimensions();
  if (!state) return null;
  const dismiss = () => update(null);
  if (state.kind === 'actions' && state.anchor) return <AnchoredActions key="anchored-actions" actions={state.actions} anchor={clampMenuAnchor(state.anchor, window)} onDismiss={dismiss} />;
  if (state.kind === 'prompt' && state.options.multiline) return <FullScreenPrompt key="full-screen-prompt" options={state.options} />;
  // A list made only of plain choices is a single-choice dialog, with radio buttons.
  const choices = state.kind === 'actions' && state.actions.every((action) => action.selected !== undefined && !action.icon && !action.image);
  // Separate host identities prevent Compose props from being reset to null when
  // React batches dismissal of an anchored menu with opening its prompt.
  return <Host key={state.kind} style={{ position: 'absolute', width: 1, height: 1 }} ignoreSafeAreaKeyboardInsets>{state.kind === 'prompt' ? <Prompt options={state.options} /> : <AlertDialog onDismissRequest={dismiss}>
    <AlertDialog.Title><Text style={{ typography: 'headlineSmall' }}>{state.title}</Text></AlertDialog.Title>
    <AlertDialog.Text><Column modifiers={[fillMaxWidth(), verticalScroll(), ...(choices ? [selectableGroup()] : [])]}>
      {state.actions.map((action) => {
        const press = () => { dismiss(); action.onPress(); };
        return <ListItem key={action.label} modifiers={action.disabled ? [] : action.selected === undefined ? [clickable(press)] : [selectable(action.selected, press, choices ? 'radioButton' : undefined)]} colors={{ containerColor: colors.surfaceContainerHigh, contentColor: action.disabled ? colors.outline : action.destructive ? colors.error : colors.onSurface }}>
          <ListItem.HeadlineContent><Text style={{ typography: 'bodyLarge' }}>{action.label}</Text></ListItem.HeadlineContent>
          {action.detail ? <ListItem.SupportingContent><Text>{action.detail}</Text></ListItem.SupportingContent> : null}
          {choices ? <ListItem.LeadingContent><RadioButton selected={Boolean(action.selected)} /></ListItem.LeadingContent> : null}
          {action.image || action.icon ? <ListItem.LeadingContent><Icon source={action.image ?? materialIcon(action.icon!)} tint={action.image ? null : undefined} size={24} /></ListItem.LeadingContent> : null}
          {action.selected && !choices ? <ListItem.TrailingContent><Icon source={materialIcon('checkmark')} size={24} /></ListItem.TrailingContent> : null}
        </ListItem>;
      })}
    </Column></AlertDialog.Text>
    <AlertDialog.ConfirmButton><TextButton onClick={dismiss}><Text>Cancel</Text></TextButton></AlertDialog.ConfirmButton>
  </AlertDialog>}</Host>;
}
export function MaterialOverlays() {
  const alert = useSyncExternalStore(subscribe, getMaterialAlert);
  return <><ActionsOverlay />{alert ? <AlertOverlay key={alert.id} alert={alert} /> : null}</>;
}

// Compose owns the button shape, ripple, semantics and text measurement.
export function MaterialSuggestionButton({ label, onPress, fullWidth, containerColor, contentColor }: SuggestionButtonProps) {
  const { fontScale } = useWindowDimensions();
  return <Host matchContents={{ vertical: true }} style={{ width: fullWidth ? '100%' : '48.7%' }} ignoreSafeAreaKeyboardInsets>
    <FilledTonalButton onClick={onPress} shape={Shape.RoundedCorner({ cornerRadii: { topStart: 16, topEnd: 16, bottomStart: 16, bottomEnd: 16 } })} colors={{ containerColor, contentColor }} contentPadding={{ start: 20, end: 20, top: 12, bottom: 12 }} modifiers={[fillMaxWidth(), defaultMinSize({ minHeight: 68 })]}>
      <Box contentAlignment="centerStart" modifiers={[weight(1), defaultMinSize({ minHeight: fullWidth ? 44 : 60 * fontScale })]}>
        <Text style={{ typography: 'bodyMedium', textAlign: 'start' }} modifiers={[fillMaxWidth()]}>{label}</Text>
      </Box>
    </FilledTonalButton>
  </Host>;
}

export function MaterialSearchField({ value: query, onChange, onFocusChange, fieldRef, placeholder = 'Search chats', loading, style }: SearchFieldProps) {
  const nativeRef = useRef<TextFieldRef>(null);
  const focused = useRef(false);
  const blur = async () => {
    // Hidden drawer fields may not have a bound native handler yet, or may
    // have been disposed between dismissal and this asynchronous call.
    if (!focused.current) return;
    try { await nativeRef.current?.blur(); } catch { /* Dismissal is best effort. */ }
  };
  const focus = async () => {
    try { await nativeRef.current?.focus(); } catch { /* A field disposed meanwhile stays unfocused. */ }
  };
  useImperativeHandle(fieldRef, () => ({ blur, focus }));
  const value = useNativeState(query);
  const lastNativeText = useRef(query);
  useEffect(() => {
    if (lastNativeText.current !== query) { lastNativeText.current = query; value.set(query); }
  }, [query, value]);
  const change = (text: string) => { lastNativeText.current = text; onChange(text); };
  const clear = () => { value.set(''); change(''); };
  const colors = useMaterialColors();
  // A Material 3 search bar: a full pill on surfaceContainerHigh, with no form-field underline.
  const barColors = { focusedContainerColor: colors.surfaceContainerHigh, unfocusedContainerColor: colors.surfaceContainerHigh, focusedIndicatorColor: 'transparent', unfocusedIndicatorColor: 'transparent' };
  return <Host matchContents={{ vertical: true }} style={[{ marginHorizontal: 10, marginTop: 6 }, style]} ignoreSafeAreaKeyboardInsets>
    <TextField ref={nativeRef} value={value} onValueChange={change} onFocusChanged={(next) => { focused.current = next; onFocusChange?.(next); }} singleLine
      shape={Shape.Pill({})} colors={barColors}
      keyboardOptions={{ capitalization: 'none', autoCorrectEnabled: false, imeAction: 'search' }}
      keyboardActions={{ onSearch: () => { Keyboard.dismiss(); void blur(); } }} modifiers={[fillMaxWidth()]}>
      <TextField.Placeholder><Text>{placeholder}</Text></TextField.Placeholder>
      <TextField.LeadingIcon><Icon source={materialIcon('magnifyingglass')} size={24} /></TextField.LeadingIcon>
      {loading || query.length > 0 ? <TextField.TrailingIcon><Row verticalAlignment="center">
        {loading ? <LoadingIndicator modifiers={[size(24, 24)]} /> : null}
        {query.length > 0 ? <IconButton onClick={clear}><Icon source={materialIcon('xmark')} size={24} contentDescription="Clear search" /></IconButton> : null}
      </Row></TextField.TrailingIcon> : null}
    </TextField>
  </Host>;
}

// Room around a floating action button for its shadow, which the host would otherwise clip.
const FAB_SHADOW_ROOM = 8;
/** A Material 3 extended floating action button; place it as the visible button should sit. */
export function MaterialExtendedFab({ label, icon, onPress }: ExtendedFabProps) {
  return <Host matchContents style={{ margin: -FAB_SHADOW_ROOM }} ignoreSafeAreaKeyboardInsets>
    <ExtendedFloatingActionButton onClick={onPress} modifiers={[padding(FAB_SHADOW_ROOM, FAB_SHADOW_ROOM, FAB_SHADOW_ROOM, FAB_SHADOW_ROOM)]}>
      <ExtendedFloatingActionButton.Icon><Icon source={materialIcon(icon)} size={24} /></ExtendedFloatingActionButton.Icon>
      <ExtendedFloatingActionButton.Text><Text style={{ typography: 'labelLarge' }}>{label}</Text></ExtendedFloatingActionButton.Text>
    </ExtendedFloatingActionButton>
  </Host>;
}

export function MaterialCard({ children, style }: CardProps) {
  const colors = useMaterialColors();
  const { margin, marginTop, marginBottom, marginLeft, marginRight, marginStart, marginEnd, marginHorizontal, marginVertical, ...contentStyle } = StyleSheet.flatten(style) ?? {};
  const spacing = { margin, marginTop, marginBottom, marginLeft, marginRight, marginStart, marginEnd, marginHorizontal, marginVertical };
  return <Host matchContents={{ vertical: true }} style={[{ width: '100%' }, spacing]} ignoreSafeAreaKeyboardInsets>
    <Card colors={{ containerColor: colors.surfaceContainerLow }} modifiers={[fillMaxWidth()]}>
      <RNHostView matchContents modifiers={[fillMaxWidth()]}><View style={contentStyle}>{children}</View></RNHostView>
    </Card>
  </Host>;
}

export function MaterialNavigationRow({ title, icon, value, expanded, onPress }: NavigationRowProps) {
  const colors = useMaterialColors();
  return <Host matchContents={{ vertical: true }} style={{ width: '100%' }} ignoreSafeAreaKeyboardInsets>
    <ListItem colors={{ containerColor: colors.surfaceContainerLow }} modifiers={[clickable(onPress)]}>
      <ListItem.HeadlineContent><Text maxLines={2} overflow="ellipsis">{title}</Text></ListItem.HeadlineContent>
      {icon ? <ListItem.LeadingContent><Icon source={materialIcon(icon)} size={24} /></ListItem.LeadingContent> : null}
      {expanded !== undefined || value ? <ListItem.TrailingContent><Row horizontalArrangement={{ spacedBy: 8 }} verticalAlignment="center">
        {value ? <Text>{value}</Text> : null}
        {expanded !== undefined ? <Icon source={materialIcon(expanded ? 'chevron.down' : 'chevron.right')} size={20} contentDescription={expanded ? 'Expanded' : 'Collapsed'} /> : null}
      </Row></ListItem.TrailingContent> : null}
    </ListItem>
  </Host>;
}

export function MaterialToggleRow({ title, detail, value, onChange, disabled }: { title: string; detail?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  const colors = useMaterialColors();
  // Material 3 disabled content: onSurface at 38%.
  const disabledColor = `${colors.onSurface.slice(0, 7)}61`;
  const toggle = () => { if (!disabled) onChange(!value); };
  const inDialog = useContext(InDialogContext);
  // The row and its Switch are separate Compose toggles, which TalkBack would
  // visit one after the other; this view stands in for both as one switch.
  return <View accessible accessibilityRole="switch" accessibilityLabel={detail ? `${title}, ${detail}` : title} accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
    accessibilityActions={disabled ? undefined : [{ name: 'activate' }]} onAccessibilityAction={toggle} onAccessibilityTap={toggle}>
    <View importantForAccessibility="no-hide-descendants"><Host matchContents={{ vertical: true }} style={{ width: '100%' }} ignoreSafeAreaKeyboardInsets>
      <ListItem colors={disabled ? { containerColor: inDialog ? TRANSPARENT : colors.surfaceContainerLow, contentColor: disabledColor } : { containerColor: inDialog ? TRANSPARENT : colors.surfaceContainerLow }} modifiers={disabled ? [] : [toggleable(value, toggle, { role: 'switch' })]}>
        <ListItem.HeadlineContent><Text style={{ typography: 'bodyLarge' }}>{title}</Text></ListItem.HeadlineContent>
        {detail ? <ListItem.SupportingContent><Text color={disabled ? disabledColor : colors.onSurfaceVariant} style={{ typography: 'bodyMedium' }}>{detail}</Text></ListItem.SupportingContent> : null}
        <ListItem.TrailingContent><Switch value={value} enabled={!disabled} onCheckedChange={onChange} /></ListItem.TrailingContent>
      </ListItem>
    </Host></View>
  </View>;
}
