import { useState } from 'react'
import { Alert, Platform, StyleSheet, Text, View } from 'react-native'
import { Button, HStack, LabeledContent, ProgressView, Section, Spacer, Text as NativeText, VStack } from '@expo/ui/swift-ui'
import { accessibilityElement, accessibilityLabel, accessibilityValue, disabled, font, foregroundStyle, monospacedDigit, tint } from '@expo/ui/swift-ui/modifiers'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { mobileApi } from '../../api/client'
import { cacheNamespace } from '../../data/schema'
import { useSessionStore } from '../../store/session'
import { useAppTheme } from '../../mockup5/src/theme'
import { Card, ListRow, LoadError, LoadingState, SectionTitle } from '../../mockup5/src/components/PrototypeUI'
import { AppPressable } from '../../platform/AppPressable'
import { AppStoreSubscriptionSection } from '../app-store/AppStoreSubscriptionSection'
import { NativeCreditsSections } from '../credits/CreditsSettings'
import { useCreditsAvailable } from '../credits/useCredits'
import { usageLimitsKey, usageLimitsQuery } from './api'
import { planName, remainingLabel, usageLimitRows, type UsageLimitRow } from './format'

function resetSummaryCopy(availableCount: number, nextExpiresAt: string | null): string {
  const countText = availableCount === 1 ? '1 weekly usage reset available' : `${availableCount} weekly usage resets available`
  if (!nextExpiresAt) return countText
  const expiry = new Date(nextExpiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  return `${countText} · ${availableCount === 1 ? 'Expires' : 'Next expires'} ${expiry}`
}

export function NativeUsageLimit({ row }: { row: UsageLimitRow }) {
  const theme = useAppTheme()
  return <VStack alignment="leading" spacing={6} modifiers={[accessibilityElement('combine'), accessibilityLabel(row.label), accessibilityValue(`${remainingLabel(row)}. ${row.reset}`)]}>
    <HStack><NativeText>{row.label}</NativeText><Spacer /><NativeText modifiers={[foregroundStyle('secondary'), monospacedDigit()]}>{remainingLabel(row)}</NativeText></HStack>
    <ProgressView value={row.availableBarPercentage / 100} modifiers={[tint(theme.green)]} />
    {row.hint ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary')]}>{row.hint}</NativeText> : null}
    <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary')]}>{row.reset}</NativeText>
  </VStack>
}

export function UsageLimitCard({ row, last }: { row: UsageLimitRow; last: boolean }) {
  const theme = useAppTheme()
  return <View
    accessible
    accessibilityRole="progressbar"
    accessibilityLabel={row.label}
    accessibilityValue={{ min: 0, max: 100, now: row.remainingPercentage, text: remainingLabel(row) }}
    style={[styles.limit, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.separator }]}
  >
    <View style={styles.line}><Text style={[styles.title, { color: theme.text }]}>{row.label}</Text><Text style={[styles.percent, { color: theme.secondary }]}>{remainingLabel(row)}</Text></View>
    <View style={[styles.track, { backgroundColor: theme.fillStrong }]}>
      <View style={{ backgroundColor: theme.green, width: `${row.availableBarPercentage}%` }} />
      {/* Material maps green and orange to the same tertiary role, so fade the reserved segment to keep it distinct. */}
      <View style={{ backgroundColor: theme.orange, opacity: 0.45, width: `${row.pendingBarPercentage}%` }} />
    </View>
    {row.hint ? <Text style={[styles.helper, { color: theme.secondary }]}>{row.hint}</Text> : null}
    <Text style={[styles.helper, { color: theme.secondary }]}>{row.reset}</Text>
  </View>
}

/**
 * Plan and usage limit sections, embedded in the Usage settings form (iOS) or screen (Android). On the
 * US App Store storefront the iOS form also shows credits (features/credits).
 */
export function UsageLimitsSettings() {
  const instanceUrl = useSessionStore(s => s.instanceUrl)
  const userId = useSessionStore(s => s.user?.id)
  const namespace = userId ? cacheNamespace(instanceUrl, userId) : ''
  const queryClient = useQueryClient()
  const limits = useQuery({ ...usageLimitsQuery(namespace), enabled: Boolean(namespace) })
  const rows = limits.data ? usageLimitRows(limits.data) : []
  const plan = limits.data ? planName(limits.data.plan) : limits.isError ? 'Unavailable' : 'Loading…'
  const credits = useCreditsAvailable()
  const weeklyResets = limits.data?.weeklyResets
  const [resetting, setResetting] = useState(false)
  const theme = useAppTheme()

  const confirmWeeklyReset = () => {
    if (!weeklyResets?.canUse || resetting) return
    const nextSchedule = limits.data?.weekly?.resetsAt
      ? new Date(limits.data.weekly.resetsAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      : null
    const message = nextSchedule
      ? `This resets your weekly usage back to 100% left. Your next scheduled reset on ${nextSchedule} won’t change.`
      : 'This resets your weekly usage back to 100% left without changing your weekly reset schedule.'
    Alert.alert('Reset weekly usage?', message, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Reset weekly usage',
        onPress: () => {
          setResetting(true)
          void mobileApi.useWeeklyUsageReset()
            .then(() => queryClient.invalidateQueries({ queryKey: usageLimitsKey(namespace) }))
            .catch((error: unknown) => {
              Alert.alert('Could not reset weekly usage', error instanceof Error ? error.message : 'Please try again.')
            })
            .finally(() => setResetting(false))
        },
      },
    ])
  }

  const hasResets = Boolean(weeklyResets && weeklyResets.availableCount > 0)
  const resetSummary = hasResets ? resetSummaryCopy(weeklyResets!.availableCount, weeklyResets!.nextExpiresAt) : ''
  const resetBlockedNote = hasResets && !weeklyResets!.canUse
    ? (!limits.data?.weekly ? 'Available on a plan with weekly usage.' : 'Weekly usage is already at 100% left.')
    : null

  if (Platform.OS === 'ios') return <>
    <Section title="Plan">
      <LabeledContent label="Plan"><NativeText modifiers={[foregroundStyle('secondary')]}>{plan}</NativeText></LabeledContent>
      {limits.isError ? <Button label="Usage limits could not be loaded. Tap to retry." onPress={() => void limits.refetch()} /> : null}
    </Section>
    {limits.data ? <AppStoreSubscriptionSection limits={limits.data} /> : null}
    {(rows.length || hasResets) ? <Section title="Usage limits">
      {rows.map(row => <NativeUsageLimit key={row.key} row={row} />)}
      {hasResets ? <VStack alignment="leading" spacing={6}>
        <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary')]}>{resetSummary}</NativeText>
        {resetBlockedNote ? <NativeText modifiers={[font({ textStyle: 'footnote' }), foregroundStyle('secondary')]}>{resetBlockedNote}</NativeText> : null}
        <Button
          label={resetting ? 'Resetting…' : 'Reset weekly usage'}
          modifiers={[disabled(resetting || !weeklyResets?.canUse)]}
          onPress={confirmWeeklyReset}
        />
      </VStack> : null}
    </Section> : null}
    {credits ? <NativeCreditsSections /> : null}
  </>

  return <>
    <SectionTitle>Plan</SectionTitle>
    {limits.data ? <Card><ListRow title="Plan" value={plan} last /></Card>
      : limits.isError ? <LoadError title="Usage limits couldn’t load" message="Check your connection and try again." onRetry={() => void limits.refetch()} />
      : <LoadingState label="Loading usage limits" />}
    {(rows.length || hasResets) ? <>
      <SectionTitle>Usage limits</SectionTitle>
      <Card>
        {rows.map((row, index) => <UsageLimitCard key={row.key} row={row} last={index === rows.length - 1 && !hasResets} />)}
        {hasResets ? <View style={styles.limit}>
          <Text style={[styles.helper, { color: theme.secondary }]}>{resetSummary}</Text>
          {resetBlockedNote ? <Text style={[styles.helper, { color: theme.secondary }]}>{resetBlockedNote}</Text> : null}
          <AppPressable
            accessibilityRole="button"
            accessibilityState={{ disabled: resetting || !weeklyResets?.canUse, busy: resetting }}
            disabled={resetting || !weeklyResets?.canUse}
            onPress={confirmWeeklyReset}
            style={[styles.resetButton, { opacity: resetting || !weeklyResets?.canUse ? 0.5 : 1 }]}
          >
            <Text style={[styles.resetButtonText, { color: theme.blue }]}>{resetting ? 'Resetting…' : 'Reset weekly usage'}</Text>
          </AppPressable>
        </View> : null}
      </Card>
    </> : null}
  </>
}

const styles = StyleSheet.create({
  limit: { padding: 15 },
  line: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  title: { flexShrink: 1, fontSize: 14, fontWeight: '700' },
  percent: { fontSize: 12, fontVariant: ['tabular-nums'] },
  track: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', marginVertical: 11 },
  helper: { fontSize: 12, lineHeight: 18 },
  resetButton: { marginTop: 8, alignSelf: 'flex-start' },
  resetButtonText: { fontSize: 14, fontWeight: '600' },
})
