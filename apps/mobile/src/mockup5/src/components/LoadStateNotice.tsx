import type { ComponentProps } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { MaterialButton, MaterialLoading } from '../../../platform/MaterialUI';
import { SymbolView } from '../../../platform/SymbolView';
import { useAppTheme } from '../theme';

/**
 * Android's loading, offline and failure states for content that has nothing cached to show: a
 * Material progress indicator or an icon, a short explanation, and an optional retry. The text is
 * a polite live region, so TalkBack reads a state as it replaces another.
 */
export function LoadStateNotice({ icon, title, message, loading, actionLabel, onAction, style }: {
  icon?: ComponentProps<typeof SymbolView>['name'];
  title: string;
  message?: string;
  loading?: boolean;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useAppTheme();
  return (
    <View style={[styles.notice, style]}>
      {loading ? <MaterialLoading /> : icon ? <SymbolView name={icon} size={32} tintColor={theme.secondary} /> : null}
      <View
        accessible
        accessibilityLabel={message ? `${title}. ${message}` : title}
        accessibilityLiveRegion="polite"
        accessibilityRole={loading ? 'progressbar' : 'text'}
        style={styles.text}
      >
        <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
        {message ? <Text style={[styles.message, { color: theme.secondary }]}>{message}</Text> : null}
      </View>
      {actionLabel && onAction ? <MaterialButton label={actionLabel} icon="arrow.clockwise" variant="secondary" dense onPress={onAction} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { alignItems: 'center', gap: 12, paddingHorizontal: 24, paddingVertical: 24 },
  text: { alignItems: 'center', gap: 4, maxWidth: 360 },
  title: { fontSize: 16, lineHeight: 24, fontWeight: '500', textAlign: 'center' },
  message: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
});
