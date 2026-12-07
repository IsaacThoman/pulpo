import {
  Button as SwiftUIButton,
  HStack as SwiftUIHStack,
  Image as SwiftUIImage,
  Spacer as SwiftUISpacer,
  Text as SwiftUIText,
  Toggle as SwiftUIToggle,
  VStack as SwiftUIVStack,
} from '@expo/ui/swift-ui';
import { buttonStyle, contentShape, font, foregroundStyle, frame, lineLimit, shapes, tint } from '@expo/ui/swift-ui/modifiers';
import { useAppTheme } from '../theme';

/** A SwiftUI Form switch with a footnote under its title, as Settings rows show them. */
export function NativeToggleRow({ title, detail, value, onChange, icon }: { title: string; detail: string; value: boolean; onChange: (value: boolean) => void; icon?: string }) {
  const theme = useAppTheme();
  return <SwiftUIToggle isOn={value} onIsOnChange={onChange} systemImage={icon as never} modifiers={[tint(theme.green)]}><SwiftUIText>{title}</SwiftUIText><SwiftUIText modifiers={[foregroundStyle('secondary'), font({ textStyle: 'footnote' })]}>{detail}</SwiftUIText></SwiftUIToggle>;
}

/** A SwiftUI Form row that opens another screen. */
export function NativeSettingsLink({ icon, title, detail, value, onPress }: { icon: string; title: string; detail?: string; value?: string; onPress: () => void }) {
  return <SwiftUIButton modifiers={[buttonStyle('plain'), foregroundStyle('primary')]} onPress={onPress}><SwiftUIHStack spacing={12} modifiers={[contentShape(shapes.rectangle())]}><SwiftUIImage systemName={icon as never} size={17} modifiers={[frame({ width: 22, height: 22 })]} /><SwiftUIVStack alignment="leading" spacing={2}><SwiftUIText modifiers={[font({ textStyle: 'subheadline', weight: 'medium' }), lineLimit(2)]}>{title}</SwiftUIText>{detail ? <SwiftUIText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary'), lineLimit(3)]}>{detail}</SwiftUIText> : null}</SwiftUIVStack><SwiftUISpacer />{value ? <SwiftUIText modifiers={[font({ textStyle: 'subheadline' }), foregroundStyle('secondary'), lineLimit(1)]}>{value}</SwiftUIText> : null}<SwiftUIImage systemName="chevron.right" size={11} /></SwiftUIHStack></SwiftUIButton>;
}
