import { useSyncExternalStore } from 'react';
import { AppState, Appearance } from 'react-native';
import { getMaterialColors } from '@expo/ui/jetpack-compose';
import type { AppTheme } from '../themePalettes';

type Scheme = 'light' | 'dark';

// Material 3 has no success or warning roles, and tertiary is an arbitrary wallpaper accent (often
// pink or mauve, close to the error red). These stay green and amber on every palette and keep
// 4.5:1 against every Material surface container tone of their scheme.
export const MATERIAL_SEMANTIC_COLORS: Record<Scheme, { green: string; orange: string }> = {
  light: { green: '#0A7233', orange: '#A24B00' },
  dark: { green: '#32D769', orange: '#FF9F3F' },
};

const cachedThemes: { light?: AppTheme; dark?: AppTheme } = {};
const paletteListeners = new Set<() => void>();
let paletteVersion = 0;
let listenersAttached = false;

export function invalidatePlatformThemeCache(): void {
  cachedThemes.light = undefined;
  cachedThemes.dark = undefined;
}

function buildTheme(scheme: Scheme): AppTheme {
  const c = getMaterialColors({ scheme });
  // Remove the opaque alpha suffix so existing tint-opacity helpers remain valid.
  const hex = (value: string) => value.length === 9 && value.endsWith('FF') ? value.slice(0, 7) : value;
  return {
    isDark: scheme === 'dark', background: hex(c.surface), elevated: hex(c.surfaceContainerLow), elevated2: hex(c.surfaceContainerHigh), glass: hex(c.surfaceContainerLow),
    text: hex(c.onSurface), secondary: hex(c.onSurfaceVariant), tertiary: hex(c.outline), separator: hex(c.outlineVariant),
    accent: hex(c.primary), accentText: hex(c.onPrimary), blue: hex(c.primary), ...MATERIAL_SEMANTIC_COLORS[scheme], red: hex(c.error),
    disabledBackground: hex(c.surfaceContainerHighest), disabledText: hex(c.onSurfaceVariant), fill: hex(c.surfaceContainer), fillStrong: hex(c.secondaryContainer), shadow: '#000000',
  };
}

function sameTheme(a: AppTheme, b: AppTheme): boolean {
  return (Object.keys(a) as (keyof AppTheme)[]).every((key) => a[key] === b[key]);
}

/**
 * Re-reads the palettes in use. A new wallpaper or "Wallpaper & style" color gives Android a new
 * dynamic palette with no Appearance event and no activity restart, so the cached themes would
 * otherwise keep the old colors while Compose controls pick up the new ones.
 */
export function refreshPlatformThemes(): void {
  let changed = false;
  for (const scheme of ['light', 'dark'] as const) {
    const cached = cachedThemes[scheme];
    if (!cached) continue;
    const next = buildTheme(scheme);
    if (sameTheme(cached, next)) continue;
    cachedThemes[scheme] = next;
    changed = true;
  }
  if (!changed) return;
  paletteVersion += 1;
  for (const listener of paletteListeners) listener();
}

function ensureSystemListeners(): void {
  if (listenersAttached) return;
  listenersAttached = true;
  Appearance?.addChangeListener?.(() => {
    invalidatePlatformThemeCache();
  });
  // The palette can only change while the user is in system settings or the launcher.
  AppState?.addEventListener?.('change', (state) => {
    if (state === 'active') refreshPlatformThemes();
  });
}

function subscribeToPalette(listener: () => void): () => void {
  paletteListeners.add(listener);
  return () => { paletteListeners.delete(listener); };
}

const getPaletteVersion = () => paletteVersion;

/** Changes whenever the dynamic palette does, so theme consumers re-render with the new colors. */
export function usePlatformThemeVersion(): number {
  return useSyncExternalStore(subscribeToPalette, getPaletteVersion, getPaletteVersion);
}

export function platformTheme(isDark: boolean, _highContrast = false): AppTheme {
  ensureSystemListeners();
  const scheme = isDark ? 'dark' : 'light';
  const cached = cachedThemes[scheme];
  if (cached) return cached;
  const theme = buildTheme(scheme);
  cachedThemes[scheme] = theme;
  return theme;
}
