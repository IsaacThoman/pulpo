import { Text, type Insets, type StyleProp, type TextStyle, type ViewStyle } from 'react-native'
import { AppPressable } from '../../platform/AppPressable'
import { formatUsdMicros } from './format'
import { useSignupPromoClaim, useSignupPromoOffer } from './useCredits'

/**
 * Beside an out-of-usage error in chat, like the web: Claim while the signup promo can be claimed.
 * Once the credits are in, `onClaimed` retries the response, so the stale error goes away. Render it
 * only where `useCreditsAvailable` allows.
 */
export function SignupPromoChatAction({ style, textStyle, hitSlop, onClaimed }: { style?: StyleProp<ViewStyle>; textStyle: StyleProp<TextStyle>; hitSlop?: Insets; onClaimed?: () => void }) {
  const offer = useSignupPromoOffer(true)
  const { claim, claiming, claimedMicros, error } = useSignupPromoClaim()
  const press = () => void claim().then((claimed) => { if (claimed) onClaimed?.() })
  if (claimedMicros !== null) return <Text accessibilityRole="alert" style={textStyle}>{`${formatUsdMicros(claimedMicros)} added`}</Text>
  if (error) return <AppPressable accessibilityRole="button" accessibilityHint={error} hitSlop={hitSlop} onPress={press} style={style}><Text style={textStyle}>Claim failed. Retry</Text></AppPressable>
  if (!offer.data?.available) return null
  return <AppPressable accessibilityRole="button" accessibilityState={{ disabled: claiming, busy: claiming }} disabled={claiming} hitSlop={hitSlop} onPress={press} style={style}>
    <Text style={textStyle}>{claiming ? 'Claiming…' : `Claim ${formatUsdMicros(offer.data.amountMicros)}`}</Text>
  </AppPressable>
}
