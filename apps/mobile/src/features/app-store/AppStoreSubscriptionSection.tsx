import { Button, Section, Text } from '@expo/ui/swift-ui'
import { disabled, foregroundStyle } from '@expo/ui/swift-ui/modifiers'
import type { UsageLimits } from '@pulpo/contracts'
import { useCreditsAvailable, useOpenWebBilling } from '../credits/useCredits'
import { storeKit } from './storeKit'
import { useAppStoreOffer } from './useAppStoreOffer'

/**
 * A note on the Usage form (iOS, hosted Pulpo) for a subscription billed on the web, which the App
 * Store can't change. Where the app shows credits (the US storefront), it also links to Billing on the
 * web, where that subscription is managed. Pulpo Baby and App Store subscribers see the plan cards
 * (`AppStorePlans`) instead, and plans an administrator set show nothing.
 */
export function AppStoreSubscriptionSection({ limits }: { limits: UsageLimits }) {
  const offer = useAppStoreOffer()
  const credits = useCreditsAvailable()
  const web = useOpenWebBilling()
  if (!offer || !storeKit || limits.subscription?.provider !== 'stripe') return null
  return <Section title="Subscription">
    <Text modifiers={[foregroundStyle('secondary')]}>Your subscription is managed outside the App Store.</Text>
    {credits ? <Button
      label={web.opening === 'billing' ? 'Opening…' : 'Manage Subscription on Web'}
      systemImage="arrow.up.right.square"
      modifiers={[disabled(web.opening !== null)]}
      onPress={() => void web.open()}
    /> : null}
  </Section>
}
