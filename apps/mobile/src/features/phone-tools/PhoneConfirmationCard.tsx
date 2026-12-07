import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import * as Haptics from 'expo-haptics'
import {
  Check,
  Clock,
  X,
} from 'lucide-react-native'
import type {
  PhoneConfirmationDecision,
  PhoneConfirmationItem,
} from '@pulpo/contracts'
import { useAppTheme } from '../../theme'
import { capabilityIcon } from './icons'
import { PHONE_CAPABILITY_META } from './settings'
import { answerPhoneConfirmation } from './service'

export interface PhoneConfirmationCardProps {
  responseId: string
  item: PhoneConfirmationItem
  onAnswered?: (decision: PhoneConfirmationDecision) => void
}

export function PhoneConfirmationCard({
  responseId,
  item,
  onAnswered,
}: PhoneConfirmationCardProps) {
  const theme = useAppTheme()
  const [pending, setPending] = useState<PhoneConfirmationDecision | null>(null)
  const [error, setError] = useState<string | null>(null)

  const Icon = capabilityIcon(item.capability)
  const capabilityLabel = PHONE_CAPABILITY_META[item.capability]?.label ?? item.capability
  const awaiting = item.status === 'awaiting_decision'

  const handleDecision = (decision: PhoneConfirmationDecision) => {
    if (!awaiting || pending) return
    setPending(decision)
    setError(null)
    void Haptics.selectionAsync().catch(() => undefined)
    void answerPhoneConfirmation(responseId, item.id, decision)
      .then(() => {
        setPending(null)
        onAnswered?.(decision)
      })
      .catch((err) => {
        setPending(null)
        setError(err instanceof Error ? err.message : 'Couldn’t send your decision. Please try again.')
      })
  }

  const badge = item.status === 'allowed'
    ? { label: 'Allowed', color: theme.green, Icon: Check }
    : item.status === 'denied'
      ? { label: 'Cancelled', color: theme.secondary, Icon: X }
      : item.status === 'expired'
        ? { label: 'Expired', color: theme.orange, Icon: Clock }
        : null

  return (
    <View
      accessibilityRole="summary"
      style={[
        styles.card,
        {
          backgroundColor: theme.elevated,
          borderColor: awaiting ? theme.blue : theme.separator,
        },
      ]}
    >
      <View style={styles.header}>
        <View style={[styles.iconBadge, { backgroundColor: theme.fillStrong }]}>
          <Icon color={awaiting ? theme.blue : theme.secondary} size={18} />
        </View>
        <View style={styles.headerText}>
          <Text style={[styles.capabilityText, { color: theme.secondary }]}>
            {capabilityLabel}
          </Text>
          <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>
            {item.title}
          </Text>
        </View>
        {badge ? (
          <View
            style={[
              styles.statusBadge,
              {
                backgroundColor: theme.fill,
                borderColor: badge.color,
              },
            ]}
          >
            <badge.Icon color={badge.color} size={12} />
            <Text style={[styles.statusBadgeText, { color: badge.color }]}>
              {badge.label}
            </Text>
          </View>
        ) : null}
      </View>

      <Text style={[styles.summary, { color: theme.text }]}>
        {item.summary}
      </Text>

      {item.details && item.details.length > 0 ? (
        <View
          style={[
            styles.detailsBox,
            {
              backgroundColor: theme.fill,
              borderColor: theme.separator,
            },
          ]}
        >
          {item.details.map((detail, index) => (
            <View
              key={`${detail.label}-${index}`}
              style={[
                styles.detailRow,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.separator },
              ]}
            >
              <Text style={[styles.detailLabel, { color: theme.secondary }]}>
                {detail.label}
              </Text>
              <Text style={[styles.detailValue, { color: theme.text }]}>
                {detail.value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {error ? (
        <Text accessibilityRole="alert" style={[styles.errorText, { color: theme.red }]}>
          {error}
        </Text>
      ) : null}

      {awaiting ? (
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Cancel ${item.title}`}
            disabled={Boolean(pending)}
            onPress={() => handleDecision('deny')}
            style={({ pressed }) => [
              styles.actionButton,
              {
                backgroundColor: theme.fillStrong,
                borderColor: theme.separator,
                opacity: pending ? 0.6 : pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text style={[styles.cancelText, { color: theme.text }]}>
              {pending === 'deny' ? 'Cancelling…' : 'Cancel'}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Allow ${item.title}`}
            disabled={Boolean(pending)}
            onPress={() => handleDecision('allow')}
            style={({ pressed }) => [
              styles.actionButton,
              styles.allowButton,
              {
                backgroundColor: theme.blue,
                opacity: pending ? 0.6 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text style={[styles.allowText, { color: theme.accentText }]}>
              {pending === 'allow' ? 'Allowing…' : 'Allow'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    marginVertical: 6,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerText: {
    flex: 1,
    gap: 1,
  },
  capabilityText: {
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  summary: {
    fontSize: 14,
    lineHeight: 20,
  },
  detailsBox: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  detailLabel: {
    fontSize: 12,
    fontWeight: '500',
    minWidth: 72,
  },
  detailValue: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
    textAlign: 'right',
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  actionButton: {
    flex: 1,
    minHeight: 40,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 9,
  },
  allowButton: {
    borderWidth: 0,
  },
  cancelText: {
    fontSize: 14,
    fontWeight: '600',
  },
  allowText: {
    fontSize: 14,
    fontWeight: '600',
  },
})
