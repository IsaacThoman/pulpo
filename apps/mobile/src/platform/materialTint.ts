import type { ColorValue } from 'react-native';
import type { MaterialColors } from '@expo/ui/jetpack-compose';

const resources: Record<string, keyof MaterialColors> = {
  '@color/pulpo_text': 'onSurface', '@color/pulpo_secondary': 'onSurfaceVariant',
  '@color/pulpo_primary': 'primary', '@color/pulpo_on_primary': 'onPrimary',
  '@color/pulpo_error': 'error', '@color/pulpo_outline': 'outlineVariant',
  '@color/pulpo_surface': 'surface', '@color/pulpo_container': 'surfaceContainer',
};
// Compose's Expo color converter accepts concrete colors, not RN resource maps.
export function materialTint(value: ColorValue | undefined, colors: MaterialColors): ColorValue | undefined {
  if (!value || typeof value !== 'object') return value;
  const names = (value as { resource_paths?: string[] }).resource_paths ?? [];
  const key = names.map((name) => resources[name]).find(Boolean);
  return key ? colors[key] : colors.onSurface;
}

/**
 * A processed (ARGB) color as an opaque fill and the opacity to draw the whole icon with. Compose
 * tints an icon after drawing its paths, so a translucent tint doesn't darken where paths overlap.
 */
export function splitTintAlpha(argb: number): { color: string; opacity: number } {
  const unsigned = argb >>> 0;
  return { color: `#${(unsigned & 0xffffff).toString(16).padStart(6, '0')}`, opacity: (unsigned >>> 24) / 255 };
}
