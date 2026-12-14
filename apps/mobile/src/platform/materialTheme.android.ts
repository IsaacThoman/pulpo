import { Appearance } from 'react-native';
import { getMaterialColors } from '@expo/ui/jetpack-compose';
import type { AppTheme } from '../themePalettes';

const cachedThemes: { light?: AppTheme; dark?: AppTheme } = {};
let listenerAttached = false;

export function invalidatePlatformThemeCache(): void {
  cachedThemes.light = undefined;
  cachedThemes.dark = undefined;
}

function ensureAppearanceListener(): void {
  if (listenerAttached) return;
  listenerAttached = true;
  Appearance?.addChangeListener?.(() => {
    invalidatePlatformThemeCache();
  });
}

export function platformTheme(isDark: boolean, _highContrast = false): AppTheme {
  ensureAppearanceListener();
  const key = isDark ? 'dark' : 'light';
  const cached = cachedThemes[key];
  if (cached) return cached;
  const c = getMaterialColors({ scheme: key });
  // Remove the opaque alpha suffix so existing tint-opacity helpers remain valid.
  const hex = (value: string) => value.length === 9 && value.endsWith('FF') ? value.slice(0, 7) : value;
  const theme: AppTheme = {
    isDark, background: hex(c.surface), elevated: hex(c.surfaceContainerLow), elevated2: hex(c.surfaceContainerHigh), glass: hex(c.surfaceContainerLow),
    text: hex(c.onSurface), secondary: hex(c.onSurfaceVariant), tertiary: hex(c.outline), separator: hex(c.outlineVariant),
    accent: hex(c.primary), accentText: hex(c.onPrimary), blue: hex(c.primary), green: hex(c.tertiary), orange: hex(c.tertiary), red: hex(c.error),
    disabledBackground: hex(c.surfaceContainerHighest), disabledText: hex(c.onSurfaceVariant), fill: hex(c.surfaceContainer), fillStrong: hex(c.secondaryContainer), shadow: '#000000',
  };
  cachedThemes[key] = theme;
  return theme;
}
