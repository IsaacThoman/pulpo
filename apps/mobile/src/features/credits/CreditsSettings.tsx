import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native'
import { AppPressable } from '../../platform/AppPressable'
import { Button, LabeledContent, Section, Text as NativeText } from '@expo/ui/swift-ui'
import { disabled, font, foregroundStyle, monospacedDigit } from '@expo/ui/swift-ui/modifiers'
import type { CreditSummary, SignupPromoOffer } from '@pulpo/contracts'
import { useSessionStore } from '../../store/session'
import { useAppTheme, type AppTheme } from '../../mockup5/src/theme'
import { autoTopUpLabel, autoTopUpMonthLabel, autoTopUpNotice, formatUsdMicros, promoResetLabel } from './format'
import { useCreditSummary, useOpenWebBilling, useSignupPromoClaim, useSignupPromoOffer } from './useCredits'

const ON_HOLD_MESSAGE = 'Billing usage is on hold. Contact support so the payment reversal can be reviewed before starting more billable work.'

const POOL_NOTE = 'Pool balance is the combined account balances available to your Pool.'

/** Below the credits: how credits sit beside plans, and that the web handles adding them. */
function creditsFooter(host: string, subscribed: boolean): string {
  const lead = subscribed
    ? 'Credits pay as you go for usage beyond your plan’s limits.'
    : 'Pay as you go with credits, subscribe to a monthly plan, or use both.'
  return `${lead} Add Credits opens ${host} in your browser, where auto top-up is also managed.`
}

function hostname(instanceUrl: string): string {
  try { return new URL(instanceUrl).hostname } catch { return instanceUrl }
}

/**
 * The credit lines under the balance, as the web shows them: what running responses hold, the Pool's
 * available balance and its holds, and auto top-up with its monthly spending.
 */
function balanceDetails(summary: CreditSummary): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = []
  if (summary.balancePendingMicros > 0) rows.push({ label: 'Reserved', value: formatUsdMicros(summary.balancePendingMicros) })
  if (summary.availablePoolBalanceMicros !== null) rows.push({ label: 'Pool balance', value: formatUsdMicros(summary.availablePoolBalanceMicros) })
  if (summary.availablePoolBalanceMicros !== null && summary.poolBalancePendingMicros !== null && summary.poolBalancePendingMicros > 0) {
    rows.push({ label: 'Pool reserved', value: formatUsdMicros(summary.poolBalancePendingMicros) })
  }
  rows.push({ label: 'Auto top-up', value: autoTopUpLabel(summary.autoTopUp) })
  const month = autoTopUpMonthLabel(summary.autoTopUp)
  if (month) rows.push({ label: 'Auto top-up this month', value: month })
  return rows
}

/** What the signup promo shows: a claim button, a confirmation, a used-up budget, or nothing. */
function promoState(offer: SignupPromoOffer | null | undefined, claimedMicros: number | null) {
  if (claimedMicros !== null) return { kind: 'claimed' as const, text: `${formatUsdMicros(claimedMicros)} in credits was added to your balance.` }
  if (!offer) return null
  const amount = formatUsdMicros(offer.amountMicros)
  if (!offer.available) return { kind: 'exhausted' as const, text: `Free credits are all claimed for now. Check back after ${promoResetLabel(offer.resetsAt)}.` }
  return { kind: 'available' as const, text: offer.message || `Welcome! Claim ${amount} in free credits to try things out.`, button: `Claim ${amount}` }
}

function useCreditsScreen() {
  const instanceUrl = useSessionStore((state) => state.instanceUrl)
  const credits = useCreditSummary(true)
  const offer = useSignupPromoOffer(true)
  const claim = useSignupPromoClaim()
  const web = useOpenWebBilling()
  return {
    host: hostname(instanceUrl),
    credits,
    summary: credits.data,
    notice: credits.data ? autoTopUpNotice(credits.data.autoTopUp) : null,
    promo: promoState(offer.data, claim.claimedMicros),
    claim,
    opening: web.opening,
    addCredits: () => void web.open({ addCredits: true }),
    openBilling: () => void web.open(),
  }
}

/** Credits in the iOS Usage form, for accounts whose plan the App Store can't sell. */
export function NativeCreditsSections() {
  const theme = useAppTheme()
  const { host, credits, summary, notice, promo, claim, opening, addCredits, openBilling } = useCreditsScreen()
  const balance = summary ? formatUsdMicros(summary.availableBalanceMicros) : credits.isError ? 'Unavailable' : 'Loading…'
  return <Section title="Credits" footer={<NativeText modifiers={[foregroundStyle('secondary')]}>{creditsFooter(host, true)}</NativeText>}>
    <LabeledContent label="Balance"><NativeText modifiers={[foregroundStyle('secondary'), monospacedDigit()]}>{balance}</NativeText></LabeledContent>
    {summary ? balanceDetails(summary).map((row) => <LabeledContent key={row.label} label={row.label}><NativeText modifiers={[foregroundStyle('secondary'), monospacedDigit()]}>{row.value}</NativeText></LabeledContent>) : null}
    {summary?.availablePoolBalanceMicros != null ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary')]}>{POOL_NOTE}</NativeText> : null}
    {notice ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(notice.tone === 'error' ? theme.red : theme.orange)]}>{notice.text}</NativeText> : null}
    {summary?.onHold ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(theme.red)]}>{ON_HOLD_MESSAGE}</NativeText> : null}
    {credits.isError ? <Button label="Credits could not be loaded. Tap to retry." onPress={() => void credits.refetch()} /> : null}
    {promo ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(promo.kind === 'claimed' ? theme.green : 'secondary')]}>{promo.text}</NativeText> : null}
    {promo?.kind === 'available' ? <Button label={claim.claiming ? 'Claiming…' : promo.button} systemImage="gift" modifiers={[disabled(claim.claiming)]} onPress={() => void claim.claim()} /> : null}
    {claim.error ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle(theme.red)]}>{claim.error}</NativeText> : null}
    <Button label={opening === 'topup' ? 'Opening…' : 'Add Credits'} systemImage="plus.circle" modifiers={[disabled(opening !== null)]} onPress={addCredits} />
    <Button label={opening === 'billing' ? 'Opening…' : 'Manage Billing on Web'} systemImage="arrow.up.right.square" modifiers={[disabled(opening !== null)]} onPress={openBilling} />
  </Section>
}

/**
 * Credits on the App Store plans screen (`AppStorePlans`), which is built from React Native cards.
 * `subscribed` frames credits as beyond a plan's limits rather than an alternative to one.
 */
export function CreditsCard({ surface, subscribed }: { surface: string; subscribed: boolean }) {
  const theme = useAppTheme()
  const { host, credits, summary, notice, promo, claim, opening, addCredits, openBilling } = useCreditsScreen()
  const cardStyle = [styles.card, { backgroundColor: surface, borderColor: theme.separator }]
  return <View style={styles.group}>
    <Text accessibilityRole="header" style={[styles.heading, { color: theme.secondary }]}>Credits</Text>
    <View style={cardStyle}>
      <Text style={[styles.label, { color: theme.secondary }]}>Balance</Text>
      {summary
        ? <Text style={[styles.balance, { color: theme.text }]}>{formatUsdMicros(summary.availableBalanceMicros)}</Text>
        : credits.isError
          ? <AppPressable accessibilityRole="button" onPress={() => void credits.refetch()} style={styles.linkTarget}><Text style={[styles.link, { color: theme.blue }]}>Credits couldn’t be loaded. Try Again</Text></AppPressable>
          : <ActivityIndicator style={styles.loading} />}
      {summary ? <View style={styles.details}>
        {balanceDetails(summary).map((row) => <View key={row.label} style={styles.detailLine} accessible accessibilityLabel={`${row.label}: ${row.value}`}>
          <Text style={[styles.detail, { color: theme.secondary }]}>{row.label}</Text>
          <Text style={[styles.detail, styles.amount, { color: theme.secondary }]}>{row.value}</Text>
        </View>)}
      </View> : null}
      {summary?.availablePoolBalanceMicros != null ? <Text style={[styles.detail, styles.poolNote, { color: theme.secondary }]}>{POOL_NOTE}</Text> : null}
      {notice ? <Text accessibilityRole="alert" style={[styles.note, { color: notice.tone === 'error' ? theme.red : theme.orange }]}>{notice.text}</Text> : null}
      {summary?.onHold ? <Text accessibilityRole="alert" style={[styles.note, { color: theme.red }]}>{ON_HOLD_MESSAGE}</Text> : null}
      {promo ? <Text accessibilityRole={promo.kind === 'claimed' ? 'alert' : undefined} style={[styles.note, { color: promo.kind === 'claimed' ? theme.green : theme.secondary }]}>{promo.text}</Text> : null}
      {claim.error ? <Text accessibilityRole="alert" style={[styles.note, { color: theme.red }]}>{claim.error}</Text> : null}
      {promo?.kind === 'available'
        ? <CardButton theme={theme} label={promo.button} busy={claim.claiming} prominent onPress={() => void claim.claim()} />
        : null}
      <CardButton theme={theme} label="Add Credits" prominent={promo?.kind !== 'available'} busy={opening === 'topup'} disabled={opening !== null} hint={`Opens ${host} in your browser`} onPress={addCredits} />
      <AppPressable
        accessibilityRole="link"
        accessibilityHint={`Opens ${host} in your browser`}
        accessibilityState={{ disabled: opening !== null, busy: opening === 'billing' }}
        disabled={opening !== null}
        onPress={openBilling}
        style={[styles.linkTarget, styles.centered, opening !== null && styles.dimmed]}
      >
        <Text style={[styles.link, { color: theme.blue }]}>{opening === 'billing' ? 'Opening…' : 'Manage Billing on Web'}</Text>
      </AppPressable>
    </View>
    <Text style={[styles.footer, { color: theme.secondary }]}>{creditsFooter(host, subscribed)}</Text>
  </View>
}

function CardButton({ theme, label, onPress, prominent, busy = false, disabled: inactive = busy, hint }: {
  theme: AppTheme
  label: string
  onPress: () => void
  prominent: boolean
  busy?: boolean
  disabled?: boolean
  hint?: string
}) {
  const background = prominent ? theme.blue : theme.isDark ? 'rgba(10,132,255,0.22)' : 'rgba(0,122,255,0.12)'
  const color = prominent ? '#FFFFFF' : theme.blue
  return <AppPressable
    accessibilityRole="button"
    accessibilityHint={hint}
    accessibilityState={{ disabled: inactive, busy }}
    disabled={inactive}
    onPress={onPress}
    style={({ pressed }) => [styles.button, { backgroundColor: background, opacity: inactive && !busy ? 0.5 : pressed ? 0.8 : 1 }]}
  >
    {busy ? <ActivityIndicator color={color} /> : <Text style={[styles.buttonText, { color }]}>{label}</Text>}
  </AppPressable>
}

const styles = StyleSheet.create({
  group: { gap: 8 },
  heading: { fontSize: 17, fontWeight: '700', marginLeft: 4, marginBottom: 4 },
  card: { borderRadius: 22, padding: 20, borderWidth: StyleSheet.hairlineWidth },
  label: { fontSize: 14, fontWeight: '600' },
  balance: { fontSize: 34, fontWeight: '800', letterSpacing: -0.5, fontVariant: ['tabular-nums'], marginTop: 2 },
  loading: { alignSelf: 'flex-start', marginVertical: 12 },
  details: { gap: 4, marginTop: 10 },
  detailLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  detail: { fontSize: 13, lineHeight: 18 },
  poolNote: { marginTop: 8 },
  dimmed: { opacity: 0.5 },
  amount: { fontVariant: ['tabular-nums'] },
  note: { fontSize: 14, lineHeight: 20, marginTop: 12 },
  button: { marginTop: 14, borderRadius: 14, paddingVertical: 15, minHeight: 52, alignItems: 'center', justifyContent: 'center' },
  buttonText: { fontSize: 17, fontWeight: '700' },
  linkTarget: { minHeight: Platform.OS === 'android' ? 48 : 44, justifyContent: 'center', borderRadius: Platform.OS === 'android' ? 24 : undefined },
  centered: { alignSelf: 'center', paddingHorizontal: 4 },
  link: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
  footer: { fontSize: 12, lineHeight: 17, marginHorizontal: 4 },
})
