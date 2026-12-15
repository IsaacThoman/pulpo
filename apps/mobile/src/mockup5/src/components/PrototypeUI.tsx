import { MaterialCard, MaterialButton, MaterialField, MaterialIconButton, MaterialLoading, MaterialRow, MaterialSegmented, MaterialSwitch } from '../../../platform/MaterialUI';
import { AppPressable, SCROLL_PRESS_DELAY } from '../../../platform/AppPressable';
import { promptText } from '../../../platform/materialActions';
import { Children, createContext, isValidElement, useContext, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Animated, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent, type TextInputProps, type ViewStyle } from 'react-native';
import { KeyboardAvoidingView as FrameSyncedKeyboardAvoidingView } from 'react-native-keyboard-controller';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { SymbolView } from '../../../platform/SymbolView';
import {
  Button as SwiftUIButton,
  ColorPicker as SwiftUIColorPicker,
  HStack as SwiftUIHStack,
  Host as SwiftUIHost,
  Image as SwiftUIImage,
  Picker as SwiftUIPicker,
  SecureField as SwiftUISecureField,
  Spacer as SwiftUISpacer,
  Text as SwiftUIText,
  TextField as SwiftUITextField,
  Toggle as SwiftUIToggle,
  VStack as SwiftUIVStack,
  useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityLabel as swiftUIAccessibilityLabel,
  autocorrectionDisabled,
  buttonBorderShape,
  buttonStyle,
  controlSize,
  disabled as swiftUIDisabled,
  foregroundStyle,
  font,
  frame,
  keyboardType,
  labelStyle,
  labelsHidden,
  lineLimit,
  padding,
  pickerStyle,
  tag,
  textFieldStyle,
  textInputAutocapitalization,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { glassButtonStyle } from '../../../platform/glass';
import { useAppTheme } from '../theme';
import { SETTINGS_CONTENT_MAX } from '../../../responsive';

type ScreenProps = {
  children: ReactNode; scroll?: boolean; style?: ViewStyle;
  /** Android pull-to-refresh; the indicator shows until the returned promise settles. */
  onRefresh?: () => Promise<unknown>;
};

export function Screen(props: ScreenProps) {
  return Platform.OS === 'android' ? <MaterialScreen {...props} /> : <StackScreen {...props} />;
}

function StackScreen({ children, scroll = true, style }: ScreenProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const content = scroll ? <ScrollView contentContainerStyle={[styles.screenContent, style]} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>{children}</ScrollView> : <View style={[styles.screenContent, styles.flex, style]}>{children}</View>;
  return <SafeAreaView edges={['top', 'bottom', 'left', 'right']} style={[styles.flex, { backgroundColor: theme.background }]}><KeyboardAvoidingView style={styles.flex} keyboardVerticalOffset={insets.top}>{content}</KeyboardAvoidingView></SafeAreaView>;
}

const PinnedHeaderContext = createContext(false);

/**
 * A leading PageHeader becomes a Material top app bar above the scroll view: it stays in place and
 * takes the container tint while content scrolls under it. The keyboard-controller view follows the
 * IME frame by frame; it starts at the window top and ends at the navigation bar, so it needs no offset.
 */
function MaterialScreen({ children, scroll = true, style, onRefresh }: ScreenProps) {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const [scrolled, setScrolled] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [first, ...rest] = Children.toArray(children);
  const header = isValidElement(first) && first.type === PageHeader ? first : null;
  const body = header ? rest : children;
  const refresh = () => {
    if (!onRefresh) return;
    setRefreshing(true);
    void onRefresh().finally(() => setRefreshing(false));
  };
  const trackScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = event.nativeEvent.contentOffset.y > 0;
    if (next !== scrolled) setScrolled(next);
  };
  const contentStyle = [styles.screenContent, header ? styles.pinnedContent : null, style];
  const content = scroll
    ? <ScrollView contentContainerStyle={contentStyle} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} onScroll={header ? trackScroll : undefined} scrollEventThrottle={16}
      refreshControl={onRefresh ? <RefreshControl refreshing={refreshing} onRefresh={refresh} colors={[theme.accent]} progressBackgroundColor={theme.elevated2} /> : undefined}>{body}</ScrollView>
    : <View style={[...contentStyle, styles.flex]}>{body}</View>;
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={[styles.flex, { backgroundColor: theme.background }]}>
    <FrameSyncedKeyboardAvoidingView behavior="padding" style={[styles.flex, header ? null : { paddingTop: insets.top }]}>
      {header ? <TopAppBar scrolled={scrolled} topInset={insets.top}>{header}</TopAppBar> : null}
      {content}
    </FrameSyncedKeyboardAvoidingView>
  </SafeAreaView>;
}

function TopAppBar({ scrolled, topInset, children }: { scrolled: boolean; topInset: number; children: ReactNode }) {
  const theme = useAppTheme();
  const [progress] = useState(() => new Animated.Value(scrolled ? 1 : 0));
  useEffect(() => {
    const animation = Animated.timing(progress, { toValue: scrolled ? 1 : 0, duration: 150, useNativeDriver: false });
    animation.start();
    return () => animation.stop();
  }, [progress, scrolled]);
  // Behind the status bar too, as an edge-to-edge Material app bar is.
  const backgroundColor = progress.interpolate({ inputRange: [0, 1], outputRange: [theme.background, theme.fill] });
  return <Animated.View style={[styles.appBar, { paddingTop: topInset, backgroundColor }]}>
    <PinnedHeaderContext.Provider value>{children}</PinnedHeaderContext.Provider>
  </Animated.View>;
}

export function PageHeader({ title, subtitle, onBack, backIcon, backLabel = 'Back', right }: {
  title: string; subtitle?: string; onBack?: () => void;
  /** Replaces the back arrow, such as a close icon for a full-screen edit. */
  backIcon?: string; backLabel?: string; right?: ReactNode;
}) {
  const theme = useAppTheme();
  const pinned = useContext(PinnedHeaderContext);
  return <View style={[styles.header, pinned && styles.pinnedHeader]}>
    {onBack ? <GlassIconButton icon={backIcon ?? (Platform.OS === 'ios' ? 'chevron.left' : 'arrow.left')} label={backLabel} onPress={onBack} /> : <View style={pinned ? styles.pinnedTitleInset : styles.iconButtonPlaceholder} />}
    <View style={[styles.headerCenter, pinned && !right && styles.pinnedTitleEnd]}><Text accessibilityRole="header" maxFontSizeMultiplier={2} style={[styles.headerTitle, { color: theme.text }]}>{title}</Text>{subtitle ? <Text numberOfLines={3} style={[styles.headerSubtitle, { color: theme.secondary }]}>{subtitle}</Text> : null}</View>
    {pinned && !right ? null : <View style={styles.headerRight}>{right}</View>}
  </View>;
}

export function GlassIconButton({ icon, label, onPress }: { icon: string; label: string; onPress: () => void }) {
  const theme = useAppTheme();
  if (Platform.OS === 'ios') return <SwiftUIHost matchContents style={styles.iconButton}><SwiftUIButton onPress={onPress} modifiers={[buttonBorderShape('circle'), controlSize('regular'), swiftUIAccessibilityLabel(label), ...glassButtonStyle('glass')]}><SwiftUIImage systemName={icon as never} size={18} modifiers={[frame({ width: 28, height: 28 })]} /></SwiftUIButton></SwiftUIHost>;
  if (Platform.OS === 'android') return <MaterialIconButton icon={icon} label={label} onPress={onPress} />;
  return <AppPressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}><View style={[styles.glassFill, { backgroundColor: theme.fillStrong }]}><SymbolView name={icon as never} size={18} tintColor={theme.text} weight="semibold" /></View></AppPressable>;
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const theme = useAppTheme();
  if (Platform.OS === 'android') return <MaterialCard style={style}>{children}</MaterialCard>;
  return <View style={[styles.card, { backgroundColor: theme.glass, borderColor: theme.separator, shadowColor: theme.shadow }, style]}>{children}</View>;
}

export function SectionTitle({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  const theme = useAppTheme();
  return <View style={styles.sectionTitleRow}><Text style={[styles.sectionTitle, { color: theme.secondary }]}>{children}</Text>{trailing}</View>;
}

/** Help for the card above it, set like supporting text so it reads as part of that section. */
export function SectionFooter({ children }: { children: ReactNode }) {
  const theme = useAppTheme();
  return <Text style={[styles.sectionFooter, { color: theme.secondary }]}>{children}</Text>;
}

export function ListRow({ icon, iconColor, leading, title, detail, value, onPress, destructive = false, disabled = false, last = false, chevron = true, children }: {
  icon?: string; iconColor?: string; leading?: ReactNode; title: string; detail?: string; value?: string; onPress?: () => void; destructive?: boolean;
  /** Android: dimmed and not pressable, for an action that is unavailable right now. */
  disabled?: boolean; last?: boolean;
  /** Rows with their own trailing actions can open on press without the disclosure chevron. */
  chevron?: boolean; children?: ReactNode;
}) {
  const theme = useAppTheme();
  if (Platform.OS === 'ios' && onPress && !leading && !children) {
    const rowHeight = detail ? 66 : 54;
    return <View style={!last ? { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.separator } : undefined}><SwiftUIHost matchContents={{ vertical: true }} style={{ minHeight: rowHeight }}><SwiftUIButton onPress={onPress} role={destructive ? 'destructive' : 'default'} modifiers={[buttonStyle('plain'), foregroundStyle(destructive ? theme.red : 'primary')]}><SwiftUIHStack modifiers={[frame({ maxWidth: Infinity, minHeight: rowHeight }), padding({ horizontal: 14, vertical: 6 })]} spacing={12}>{icon ? <SwiftUIImage systemName={icon as never} size={17} color={iconColor ?? (destructive ? theme.red : theme.secondary)} modifiers={[frame({ width: 22, height: 22 })]} /> : null}<SwiftUIVStack alignment="leading" spacing={3}><SwiftUIText modifiers={[font({ textStyle: 'subheadline', weight: 'medium' }), lineLimit(3)]}>{title}</SwiftUIText>{detail ? <SwiftUIText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary'), lineLimit(3)]}>{detail}</SwiftUIText> : null}</SwiftUIVStack><SwiftUISpacer />{value ? <SwiftUIText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary'), lineLimit(1)]}>{value}</SwiftUIText> : null}<SwiftUIImage systemName="chevron.right" size={11} color={theme.tertiary} /></SwiftUIHStack></SwiftUIButton></SwiftUIHost></View>;
  }
  if (Platform.OS === 'android') {
    if (!leading && !children) return <MaterialRow title={title} detail={detail} value={value} icon={icon} destructive={destructive} disabled={disabled} onPress={onPress} />;
    // Laid out like the Compose rows beside it. Only the leading content and text press: trailing
    // controls are siblings, since a pressable parent would take the gesture from their native views.
    const identity = <>
      {icon ? <SymbolView name={icon as never} size={24} tintColor={iconColor ?? (destructive ? theme.red : theme.secondary)} /> : null}
      {leading}
      <View style={styles.rowText}><Text style={[styles.materialRowTitle, { color: destructive ? theme.red : theme.text }]}>{title}</Text>{detail ? <Text style={[styles.materialRowDetail, { color: theme.secondary }]}>{detail}</Text> : null}</View>
      {value ? <Text style={[styles.materialRowValue, { color: theme.secondary }]}>{value}</Text> : null}
    </>;
    const identityStyle = [styles.materialRowIdentity, detail ? styles.materialRowTwoLine : null, disabled ? styles.disabled : null];
    return <View style={styles.materialRow}>
      {onPress && !disabled
        // Settings scroll: the ripple waits until a touch is not the start of a fling.
        ? <AppPressable accessibilityRole="button" onPress={onPress} style={identityStyle} unstable_pressDelay={SCROLL_PRESS_DELAY}>{identity}</AppPressable>
        : <View accessible={disabled || undefined} accessibilityState={disabled ? { disabled: true } : undefined} style={identityStyle}>{identity}</View>}
      {children ? <View style={styles.materialRowTrailing}>{children}</View> : null}
    </View>;
  }
  const body = <>
    {icon ? <View style={[styles.rowIcon, Platform.OS !== 'ios' && { backgroundColor: `${iconColor ?? theme.secondary}20` }]}><SymbolView name={icon as never} size={17} tintColor={iconColor ?? theme.secondary} /></View> : null}
    {leading}
    <View style={styles.rowText}><Text style={[styles.rowTitle, { color: destructive ? theme.red : theme.text }]}>{title}</Text>{detail ? <Text style={[styles.rowDetail, { color: theme.secondary }]}>{detail}</Text> : null}</View>
    {value ? <Text style={[styles.rowValue, { color: theme.secondary }]}>{value}</Text> : null}
    {children}
    {onPress && chevron ? <SymbolView name="chevron.right" size={13} tintColor={theme.tertiary} weight="semibold" /> : null}
  </>;
  const baseStyle = [styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.separator }];
  if (!onPress) return <View style={baseStyle}>{body}</View>;
  return <AppPressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [baseStyle, pressed && { backgroundColor: theme.fill }]}>{body}</AppPressable>;
}

export function Field({ label, error, supportingText, ...props }: TextInputProps & { label?: string; error?: string; /** Help under the field while there is no error. */ supportingText?: string }) {
  const theme = useAppTheme();
  if (Platform.OS === 'android') return <View style={{ marginBottom: 16 }}><MaterialField label={label} error={error} supportingText={supportingText} {...props} /></View>;
  return <View style={styles.fieldWrap}>{label ? <Text style={[styles.fieldLabel, { color: theme.secondary }]}>{label}</Text> : null}{Platform.OS === 'ios' ? <NativeField {...props} accessibilityLabel={props.accessibilityLabel ?? label} /> : <TextInput placeholderTextColor={theme.secondary} {...props} style={[styles.field, { color: theme.text, backgroundColor: theme.elevated, borderColor: error ? theme.red : theme.separator }, props.style]} />}{error ? <Text style={[styles.fieldError, { color: theme.red }]}>{error}</Text> : supportingText ? <Text style={[styles.fieldError, { color: theme.secondary }]}>{supportingText}</Text> : null}</View>;
}

export function PasswordField({ label, value, onChangeText, placeholder, revealed, onToggleVisibility }: {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  revealed: boolean;
  onToggleVisibility: () => void;
}) {
  const theme = useAppTheme();
  const nativeText = useNativeState(value);
  useEffect(() => { if (nativeText.get() !== value) nativeText.set(value); }, [nativeText, value]);
  if (Platform.OS === 'android') return <MaterialField label={label} value={value} onChangeText={onChangeText} placeholder={placeholder} secureTextEntry={!revealed} autoCapitalize="none" autoCorrect={false} autoComplete="new-password" trailingAction={{ label: revealed ? 'Hide password' : 'Show password', icon: revealed ? 'eye.slash' : 'eye', onPress: onToggleVisibility }} />;
  if (Platform.OS === 'ios') return <View style={styles.fieldWrap}>
    <Text style={[styles.fieldLabel, { color: theme.secondary }]}>{label}</Text>
    <SwiftUIHost matchContents={{ vertical: true }} style={styles.nativePasswordField}>
      <SwiftUIHStack spacing={8}>
        {revealed
          ? <SwiftUITextField text={nativeText} placeholder={placeholder} onTextChange={onChangeText} modifiers={[textFieldStyle('roundedBorder'), controlSize('large'), frame({ maxWidth: Infinity, minHeight: 50 })]} />
          : <SwiftUISecureField text={nativeText} placeholder={placeholder} onTextChange={onChangeText} modifiers={[textFieldStyle('roundedBorder'), controlSize('large'), frame({ maxWidth: Infinity, minHeight: 50 })]} />}
        <SwiftUIButton
          label={revealed ? 'Hide password' : 'Show password'}
          systemImage={revealed ? 'eye.slash' : 'eye'}
          onPress={onToggleVisibility}
          modifiers={[buttonStyle('plain'), labelStyle('iconOnly'), frame({ width: 44, height: 44 }), swiftUIAccessibilityLabel(revealed ? 'Hide password' : 'Show password')]}
        />
      </SwiftUIHStack>
    </SwiftUIHost>
  </View>;
  return <View style={styles.fieldWrap}>
    <Text style={[styles.fieldLabel, { color: theme.secondary }]}>{label}</Text>
    <View><TextInput secureTextEntry={!revealed} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={theme.secondary} style={[styles.field, { color: theme.text, backgroundColor: theme.elevated, borderColor: theme.separator, paddingRight: 54 }]} /><AppPressable accessibilityRole="button" accessibilityLabel={revealed ? 'Hide password' : 'Show password'} onPress={onToggleVisibility} style={styles.passwordEye}><SymbolView name={revealed ? 'eye.slash' : 'eye'} size={17} tintColor={theme.secondary} /></AppPressable></View>
  </View>;
}

function NativeField(props: TextInputProps) {
  const nativeText = useNativeState(String(props.value ?? ''));
  useEffect(() => { if (nativeText.get() !== String(props.value ?? '')) nativeText.set(String(props.value ?? '')); }, [nativeText, props.value]);
  const fieldHeight = props.multiline ? 130 : 50;
  const modifiers = [
    textFieldStyle('roundedBorder'), frame({ maxWidth: Infinity, minHeight: fieldHeight }), controlSize('large'),
    ...(props.accessibilityLabel ? [swiftUIAccessibilityLabel(props.accessibilityLabel)] : []),
    ...(props.keyboardType ? [keyboardType(props.keyboardType as never)] : []),
    ...(props.autoCapitalize === 'none' ? [textInputAutocapitalization('never')] : []),
    ...(props.autoCorrect === false ? [autocorrectionDisabled()] : []),
  ];
  const common = { text: nativeText, placeholder: props.placeholder, autoFocus: props.autoFocus, maxLength: props.maxLength, onTextChange: props.onChangeText, modifiers };
  return <SwiftUIHost matchContents={{ vertical: true }} style={[styles.nativeField, { minHeight: fieldHeight }]}>{props.secureTextEntry ? <SwiftUISecureField {...common} /> : <SwiftUITextField {...common} axis={props.multiline ? 'vertical' : 'horizontal'} />}</SwiftUIHost>;
}

export function PrimaryButton({ label, onPress, disabled = false, loading = false, variant = 'primary', icon }: { label: string; onPress: () => void; disabled?: boolean; loading?: boolean; variant?: 'primary' | 'secondary' | 'destructive' | 'plain'; icon?: string }) {
  const theme = useAppTheme();
  if (Platform.OS === 'ios' && !loading) return <SwiftUIHost matchContents={{ vertical: true }} style={styles.nativeButton}><SwiftUIButton label={label} systemImage={icon as never} role={variant === 'destructive' ? 'destructive' : 'default'} onPress={onPress} modifiers={[controlSize('large'), frame({ maxWidth: Infinity, minHeight: 48 }), ...(variant === 'destructive' ? [tint(theme.red)] : variant === 'plain' ? [foregroundStyle(theme.blue)] : []), swiftUIDisabled(disabled), swiftUIAccessibilityLabel(label), ...(variant === 'plain' ? [buttonStyle('plain')] : glassButtonStyle(variant === 'primary' ? 'glassProminent' : 'glass'))]} /></SwiftUIHost>;
  if (Platform.OS === 'android') return <MaterialButton label={label} onPress={onPress} disabled={disabled} loading={loading} variant={variant} icon={icon} />;
  const colors = variant === 'primary' ? { bg: theme.accent, text: theme.accentText } : variant === 'destructive' ? { bg: `${theme.red}18`, text: theme.red } : variant === 'plain' ? { bg: 'transparent', text: theme.blue } : { bg: theme.fillStrong, text: theme.text };
  return <AppPressable accessibilityRole="button" accessibilityState={{ disabled, busy: loading }} disabled={disabled || loading} onPress={onPress} style={({ pressed }) => [styles.button, { backgroundColor: colors.bg, opacity: disabled ? 0.42 : pressed ? 0.72 : 1 }]}>{loading ? <ActivityIndicator color={colors.text} /> : <>{icon ? <SymbolView name={icon as never} size={16} tintColor={colors.text} weight="semibold" /> : null}<Text style={[styles.buttonText, { color: colors.text }]}>{label}</Text></>}</AppPressable>;
}

export function Segmented<T extends string>({ label, options, value, onChange }: { label: string; options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void }) {
  const theme = useAppTheme();
  if (Platform.OS === 'ios') return <SwiftUIHost matchContents={{ vertical: true }} style={styles.nativeSegmented}><SwiftUIPicker label={label} selection={value} onSelectionChange={(selection) => onChange(selection as T)} modifiers={[pickerStyle('segmented'), frame({ maxWidth: Infinity })]}>{options.map((option) => <SwiftUIText key={option.value} modifiers={[tag(option.value)]}>{option.label}</SwiftUIText>)}</SwiftUIPicker></SwiftUIHost>;
  if (Platform.OS === 'android') return <MaterialSegmented options={options} value={value} onChange={onChange} />;
  return <View accessibilityLabel={label} accessibilityRole="tablist" style={[styles.segmented, { backgroundColor: theme.fillStrong }]}>{options.map((option) => <AppPressable accessibilityRole="tab" accessibilityState={{ selected: value === option.value }} key={option.value} onPress={() => onChange(option.value)} style={[styles.segment, value === option.value && { backgroundColor: theme.elevated }]}><Text style={[styles.segmentText, { color: value === option.value ? theme.text : theme.secondary }]}>{option.label}</Text></AppPressable>)}</View>;
}

export function NativeSwitch({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  const theme = useAppTheme();
  if (Platform.OS === 'ios') return <SwiftUIHost matchContents style={styles.nativeSwitch}><SwiftUIToggle label={label} isOn={value} onIsOnChange={onChange} modifiers={[labelsHidden(), tint(theme.green), swiftUIAccessibilityLabel(label)]} /></SwiftUIHost>;
  return <MaterialSwitch label={label} value={value} onChange={onChange} />;
}

export function NativeColorPicker({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  if (Platform.OS === 'ios') return <SwiftUIHost style={styles.nativeColorPicker}><SwiftUIColorPicker label={label} selection={value} supportsOpacity={false} onSelectionChange={onChange} modifiers={[frame({ maxWidth: Infinity, minHeight: 44 })]} /></SwiftUIHost>;
  return <AppPressable accessibilityRole="button" accessibilityLabel={label} onPress={() => promptText({ title: label, message: 'Enter a hex color, such as #10B981.', value, onSubmit: (next) => { if (/^#[0-9a-f]{6}$/i.test(next)) onChange(next); } })} style={[styles.colorFallback, { backgroundColor: value }]} />;
}

export function Badge({ label, color }: { label: string; color?: string }) {
  const theme = useAppTheme(); const tint = color ?? theme.secondary;
  return <View style={[styles.badge, { backgroundColor: `${tint}18` }]}><Text style={[styles.badgeText, { color: tint }]}>{label}</Text></View>;
}

/** Content that is still loading: Material's loading indicator on Android. */
export function LoadingState({ label }: { label: string }) {
  const theme = useAppTheme();
  return <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={styles.loading}>{Platform.OS === 'android' ? <MaterialLoading /> : <ActivityIndicator color={theme.secondary} />}</View>;
}

/** Content that could not be loaded: what failed, why, and a way to try again. */
export function LoadError({ title, message, onRetry }: { title: string; message?: string; onRetry: () => void }) {
  const theme = useAppTheme();
  return <Card style={styles.loadError}>
    <View accessible accessibilityRole="alert" style={styles.loadErrorBody}>
      <SymbolView name="exclamationmark.circle" size={24} tintColor={theme.red} />
      <View style={styles.rowText}>
        <Text style={[styles.materialRowTitle, { color: theme.text }]}>{title}</Text>
        {message ? <Text style={[styles.materialRowDetail, { color: theme.secondary }]}>{message}</Text> : null}
      </View>
    </View>
    <View style={styles.loadErrorActions}>{Platform.OS === 'android' ? <MaterialButton dense variant="plain" label="Retry" onPress={onRetry} /> : <PrimaryButton label="Retry" variant="plain" onPress={onRetry} />}</View>
  </Card>;
}

export function EmptyState({ icon, title, detail, action }: { icon: string; title: string; detail: string; action?: ReactNode }) {
  const theme = useAppTheme();
  return <View style={styles.empty}><View style={[styles.emptyIcon, Platform.OS !== 'ios' && { backgroundColor: theme.fillStrong }]}><SymbolView name={icon as never} size={28} tintColor={theme.secondary} /></View><Text style={[styles.emptyTitle, { color: theme.text }]}>{title}</Text><Text style={[styles.emptyDetail, { color: theme.secondary }]}>{detail}</Text>{action}</View>;
}

const styles = StyleSheet.create({
  flex: { flex: 1 }, screenContent: { width: '100%', maxWidth: SETTINGS_CONTENT_MAX, alignSelf: 'center', paddingHorizontal: 18, paddingBottom: 32 }, header: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 14 }, iconButton: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }, iconButtonPlaceholder: { width: 44 }, headerCenter: { flex: 1, alignItems: Platform.OS === 'android' ? 'flex-start' : 'center' }, headerTitle: Platform.OS === 'android' ? { fontSize: 22, lineHeight: 28, fontWeight: '400' } : { fontSize: 18, fontWeight: '700', letterSpacing: -0.35 }, headerSubtitle: Platform.OS === 'android' ? { fontSize: 12, lineHeight: 16, marginTop: 2, textAlign: 'left' } : { fontSize: 11, marginTop: 1, textAlign: 'center' }, headerRight: { minWidth: 48, alignItems: 'flex-end' },
  // Material 3 small top app bar: 64dp, the navigation icon 4dp from the edge and the title at 56dp (16dp without one).
  appBar: { paddingHorizontal: 4, zIndex: 1 }, pinnedHeader: { gap: 4, marginBottom: 0 }, pinnedTitleInset: { width: 8 }, pinnedTitleEnd: { paddingEnd: 12 }, pinnedContent: { paddingTop: 8 },
  glassFill: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }, pressed: { opacity: 0.7, transform: [{ scale: 0.96 }] },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 20, overflow: 'hidden', shadowOpacity: 0.08, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } }, sectionTitleRow: { marginTop: 22, marginBottom: 8, paddingHorizontal: 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, sectionTitle: { fontSize: Platform.OS === 'android' ? 14 : 12, fontWeight: '700', letterSpacing: Platform.OS === 'android' ? 0 : 0.8, textTransform: Platform.OS === 'android' ? 'none' : 'uppercase' },
  row: { minHeight: 72, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 11 },
  // Compose ListItem metrics and type: 16dp insets and gaps, 56dp (72dp two-line) rows, bodyLarge over bodyMedium, labelSmall values.
  materialRow: { flexDirection: 'row', alignItems: 'center' }, materialRowIdentity: { flex: 1, minWidth: 0, minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingVertical: 8 }, materialRowTwoLine: { minHeight: 72 }, materialRowTrailing: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingEnd: 16 },
  materialRowTitle: { fontSize: 16, lineHeight: 24, letterSpacing: 0.5 }, materialRowDetail: { fontSize: 14, lineHeight: 20, letterSpacing: 0.25 }, sectionFooter: { paddingHorizontal: 16, paddingTop: 8, fontSize: 14, lineHeight: 20, letterSpacing: 0.25 }, materialRowValue: { fontSize: 11, lineHeight: 16, letterSpacing: 0.5, fontWeight: '500' }, disabled: { opacity: 0.38 },
  loading: { paddingVertical: 24, alignItems: 'center' }, loadError: { marginTop: 8, paddingTop: 16, paddingStart: 16, paddingEnd: 8, paddingBottom: 8 }, loadErrorBody: { flexDirection: 'row', gap: 16, paddingEnd: 8 }, loadErrorActions: { alignItems: 'flex-end' }, rowIcon: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' }, rowText: { minWidth: 0, flex: 1 }, rowTitle: { fontSize: Platform.OS === 'android' ? 16 : 15, fontWeight: Platform.OS === 'android' ? '500' : '600' }, rowDetail: { fontSize: Platform.OS === 'android' ? 14 : 12, marginTop: 2, lineHeight: Platform.OS === 'android' ? 20 : 16 }, rowValue: { fontSize: 14 },
  fieldWrap: { gap: 6 }, fieldLabel: { marginLeft: 3, fontSize: 12, fontWeight: '600' }, field: { minHeight: 50, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, fontSize: 16 }, nativeField: { width: '100%', minHeight: 50 }, nativePasswordField: { width: '100%', minHeight: 52 }, passwordEye: { position: 'absolute', right: 6, top: 3, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, fieldError: { fontSize: 12, marginLeft: 3 }, nativeButton: { width: '100%', minHeight: 50 }, button: { minHeight: 48, borderRadius: 15, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, gap: 8 }, buttonText: { fontSize: 15, fontWeight: '700' },
  nativeSegmented: { width: '100%', minHeight: 38 }, nativeSwitch: { minWidth: 52, minHeight: 34 }, nativeColorPicker: { width: '100%', height: 48 }, colorFallback: { width: 44, height: 44, borderRadius: 22 }, segmented: { flexDirection: 'row', borderRadius: 11, padding: 3 }, segment: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 34, borderRadius: 8 }, segmentText: { fontSize: 12, fontWeight: '700' }, badge: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999 }, badgeText: { fontSize: 11, fontWeight: '700' },
  empty: { paddingVertical: 58, alignItems: 'center', paddingHorizontal: 24 }, emptyIcon: { width: 58, height: 58, borderRadius: 19, alignItems: 'center', justifyContent: 'center', marginBottom: 15 }, emptyTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center' }, emptyDetail: { fontSize: 14, lineHeight: 20, textAlign: 'center', marginTop: 6, marginBottom: 18, maxWidth: 300 },
});
