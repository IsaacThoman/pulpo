import type { AppSymbolViewProps } from './symbolNames';
import { I18nManager, processColor, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { useMaterialColors } from '@expo/ui/jetpack-compose';
import { materialTint, splitTintAlpha } from './materialTint';
import { materialIconPaths } from './materialIcons';

// Vector symbols keep their geometry when the user enlarges text. They also
// avoid exposing icon-font code points as spoken labels to accessibility tools.
// A static icon draws the bundled Material drawable's paths as SVG: a Compose host per glyph
// costs a whole composition, and list rows mount many icons. SVG ignores the drawable's
// autoMirrored flag, so directional icons (arrows, chevrons) are flipped here in RTL layouts.
export function SymbolView({ name, size = 24, tintColor, style, accessibilityLabel, ...props }: AppSymbolViewProps) {
  const colors = useMaterialColors();
  const symbol = typeof name === 'string' ? name : name.android ?? name.ios ?? 'info';
  const icon = materialIconPaths(symbol);
  const tint = materialTint(tintColor, colors) ?? colors.onSurface;
  const processed = processColor(tint);
  const { color, opacity } = typeof processed === 'number' ? splitTintAlpha(processed) : { color: tint, opacity: 1 };
  const mirrored = icon.autoMirrored && I18nManager.isRTL;
  return <View pointerEvents="none" style={[{ width: size, height: size, flexShrink: 0 }, style]} accessible={Boolean(accessibilityLabel)} accessibilityLabel={accessibilityLabel} importantForAccessibility={accessibilityLabel ? 'yes' : 'no-hide-descendants'} testID={props.testID}>
    <Svg width={size} height={size} viewBox={icon.viewBox} style={[opacity < 1 && { opacity }, mirrored && MIRRORED]}>
      {icon.paths.map((path, index) => <Path key={index} d={path} fill={color} />)}
    </Svg>
  </View>;
}

const MIRRORED = { transform: [{ scaleX: -1 }] };
