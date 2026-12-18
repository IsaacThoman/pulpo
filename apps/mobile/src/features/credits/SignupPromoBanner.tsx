import { useEffect, useState } from 'react'
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native'
import { AppPressable } from '../../platform/AppPressable'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { SymbolView } from '../../platform/SymbolView'
import { useAppTheme } from '../../mockup5/src/theme'
import { formatUsdMicros, promoResetLabel } from './format'
import { useCreditsAvailable, useCreditsNamespace, useSignupPromoClaim, useSignupPromoOffer } from './useCredits'

const DISMISSED_KEY = 'pulpo:signup-promo-banner-dismissed:v1'
// Read once per account, so new chats don't flash the banner while storage loads.
const dismissedCache = new Map<string, boolean>()

/** Whether this account closed the banner on this device; undefined while that loads. */
function useDismissed(namespace: string) {
  const [dismissed, setDismissed] = useState<boolean | undefined>(() => dismissedCache.get(namespace))
  useEffect(() => {
    if (!namespace) return
    const cached = dismissedCache.get(namespace)
    if (cached !== undefined) { setDismissed(cached); return }
    let active = true
    setDismissed(undefined)
    void AsyncStorage.getItem(`${DISMISSED_KEY}:${namespace}`)
      .then((value) => value === '1', () => false)
      .then((value) => {
        dismissedCache.set(namespace, value)
        if (active) setDismissed(value)
      })
    return () => { active = false }
  }, [namespace])
  const dismiss = () => {
    dismissedCache.set(namespace, true)
    setDismissed(true)
    void AsyncStorage.setItem(`${DISMISSED_KEY}:${namespace}`, '1').catch(() => {})
  }
  return { dismissed, dismiss }
}

/**
 * Free credits a new account can claim, above the composer of a new chat, like the web's banner.
 * Only where the app shows credits (`useCreditsAvailable`): elsewhere it never asks for the offer.
 * Closing it hides it on this device for this account; the offer stays under Usage & Billing.
 */
export function SignupPromoBanner() {
  const credits = useCreditsAvailable()
  return credits ? <SignupPromoBannerContent /> : null
}

function SignupPromoBannerContent() {
  const theme = useAppTheme()
  const namespace = useCreditsNamespace()
  const offer = useSignupPromoOffer(true)
  const { claim, claiming, claimedMicros, error } = useSignupPromoClaim()
  const { dismissed, dismiss } = useDismissed(namespace)
  if (dismissed !== false) return null

  if (claimedMicros !== null) {
    return <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: theme.fillStrong }]}>
      <SymbolView name="checkmark.circle.fill" size={18} tintColor={theme.green} />
      <Text style={[styles.message, styles.body, { color: theme.text }]}>{`${formatUsdMicros(claimedMicros)} in credits was added to your balance.`}</Text>
    </View>
  }
  const data = offer.data
  if (!data) return null
  const amount = formatUsdMicros(data.amountMicros)
  const text = data.available
    ? data.message || `Welcome! Claim ${amount} in free credits to try things out.`
    : `Free credits are all claimed for now. Check back after ${promoResetLabel(data.resetsAt)}.`

  return <View style={[styles.banner, { backgroundColor: theme.fillStrong }]}>
    <SymbolView name="gift" size={18} tintColor={theme.green} />
    <View style={styles.body}>
      <Text style={[styles.message, { color: theme.text }]}>{text}</Text>
      {error ? <Text accessibilityRole="alert" style={[styles.error, { color: theme.red }]}>{error}</Text> : null}
      {data.available ? <AppPressable
        accessibilityRole="button"
        accessibilityState={{ disabled: claiming, busy: claiming }}
        disabled={claiming}
        hitSlop={6}
        onPress={() => void claim()}
        style={({ pressed }) => [styles.claim, { backgroundColor: theme.green, opacity: pressed ? 0.8 : 1 }]}
      >
        {claiming
          ? <ActivityIndicator size="small" color={theme.isDark ? '#000000' : '#FFFFFF'} />
          : <Text style={[styles.claimText, { color: theme.isDark ? '#000000' : '#FFFFFF' }]}>{`Claim ${amount}`}</Text>}
      </AppPressable> : null}
    </View>
    <AppPressable accessibilityLabel="Dismiss free credits" accessibilityRole="button" android_ripple={{ borderless: true }} hitSlop={8} onPress={dismiss} style={styles.dismiss}>
      <SymbolView name="xmark" size={14} tintColor={theme.secondary} weight="semibold" />
    </AppPressable>
  </View>
}

const styles = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 14, paddingLeft: 12, paddingRight: 6, paddingVertical: 10, marginBottom: 8 },
  body: { flex: 1, minWidth: 0, gap: 8 },
  message: { fontSize: 15, lineHeight: 20 },
  error: { fontSize: 13, lineHeight: 18 },
  claim: { alignSelf: 'flex-start', borderRadius: 999, paddingHorizontal: 14, minHeight: 32, minWidth: 96, alignItems: 'center', justifyContent: 'center' },
  claimText: { fontSize: 15, fontWeight: '700' },
  // A 28-point glyph box; Android gives it real 48 dp bounds without taking more room.
  dismiss: Platform.OS === 'android'
    ? { width: 48, height: 48, margin: -10, alignItems: 'center', justifyContent: 'center' }
    : { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
})
