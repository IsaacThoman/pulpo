import { Slider } from '@expo/ui/community/slider'
import { calculate, calculatorMessage, quantity, type Calculator, type CalculatorEdits } from '@pulpo/client-core/calculator'
import { useContext, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { AppPressable } from '../../platform/AppPressable'
import { PrimaryButton } from '../../mockup5/src/components/PrototypeUI'
import { useAppTheme } from '../../theme'
import { CalculatorSendContext } from './send'

export function CalculatorCard({ calculator }: { calculator: Calculator }) {
  const theme = useAppTheme()
  const send = useContext(CalculatorSendContext)
  const [edits, setEdits] = useState<CalculatorEdits>({})
  const computed = calculate(calculator, edits)
  const message = calculatorMessage(calculator, edits)
  const changed = Boolean(Object.keys(edits).length)
  const text = { color: theme.text }
  const secondary = { color: theme.secondary }
  return (
    <View style={[styles.card, { backgroundColor: theme.fill, borderColor: theme.separator }]}>
      <View style={styles.row}>
        <Text accessibilityRole="header" style={[styles.title, text]}>{calculator.title}</Text>
        <AppPressable accessibilityRole="button" disabled={!changed} hitSlop={8} onPress={() => setEdits({})}>
          <Text style={[styles.reset, { color: changed ? theme.blue : theme.secondary }]}>Reset</Text>
        </AppPressable>
      </View>
      <View style={styles.inputs}>
        {calculator.inputs.map(({ id, label, unit, value, min, max, step }) => {
          const current = edits[id] ?? value
          const display = quantity(current, unit)
          // Native sliders use floating point. Pass small integer tick indexes even for fractional inputs.
          const change = (tick: number) => {
            const next = Math.round((min + Math.round(tick) * step) * 1000) / 1000
            setEdits((previous) => ({ ...previous, [id]: next }))
          }
          return (
            <View key={id} style={styles.input}>
              <View style={styles.row}>
                <Text style={[styles.label, text]}>{label}</Text>
                <Text style={[styles.number, text]}>{display}</Text>
              </View>
              <View accessible accessibilityRole="adjustable" accessibilityLabel={label}
                accessibilityValue={{ min, max, now: current, text: display }}
                accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                onAccessibilityAction={({ nativeEvent }) => {
                  const next = current + (nativeEvent.actionName === 'increment' ? step : -step)
                  change((Math.max(min, Math.min(next, max)) - min) / step)
                }}>
                <Slider style={styles.slider} minimumTrackTintColor={theme.blue}
                  minimumValue={0} maximumValue={Math.round((max - min) / step)} step={1}
                  value={Math.round((current - min) / step)} onValueChange={change} />
              </View>
            </View>
          )
        })}
      </View>
      <View accessibilityLiveRegion="polite" style={[styles.results, { backgroundColor: theme.elevated }]}>
        {computed ? <>
          <View style={styles.row}>
            <Text style={[styles.title, text]}>{computed.comparison.label}</Text>
            <Text style={[styles.metric, text]}>{quantity(computed.comparison.value, computed.comparison.unit)}</Text>
          </View>
          {computed.targets.length > 0 && <>
            <View style={[styles.track, { backgroundColor: theme.fillStrong }]}>
              <View style={{ backgroundColor: theme.blue, width: `${computed.comparison.percent}%`, height: '100%' }} />
              {computed.targets.map(({ percent }, index) => (
                <View key={index} style={[styles.marker, { left: `${percent}%`, backgroundColor: theme.text }]} />
              ))}
            </View>
            <View style={styles.row}>
              {computed.targets.map(({ label, value }, index) => (
                <Text key={index} style={[styles.caption, secondary]}>{label} · {quantity(value, computed.comparison.unit)}</Text>
              ))}
            </View>
          </>}
          {computed.metrics.length > 0 && <View style={[styles.metrics, { borderColor: theme.separator }]}>
            {computed.metrics.map(({ id, label, value, unit }) => (
              <View key={id} style={styles.cell}>
                <Text style={[styles.caption, secondary]}>{label}</Text>
                <Text style={[styles.metric, text]}>{value === null ? 'No payback' : quantity(value, unit)}</Text>
              </View>
            ))}
          </View>}
        </> : <Text style={secondary}>Cannot calculate with these values. Adjust the inputs or reset.</Text>}
      </View>
      {send && <>
        <Text style={[styles.caption, secondary]}>Only changed inputs will be sent to this chat.</Text>
        <PrimaryButton icon="paperplane.fill" label="Use these numbers" disabled={!message} onPress={() => { if (message) send(message) }} />
      </>}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { width: '100%', marginVertical: 4, padding: 14, gap: 12, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  title: { fontSize: 16, fontWeight: '600', flex: 1 },
  reset: { fontSize: 14, fontWeight: '500', paddingVertical: 5 },
  inputs: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 24, rowGap: 8 },
  input: { flexBasis: 230, flexGrow: 1, flexShrink: 1, maxWidth: '100%' },
  label: { fontSize: 14, flexShrink: 1 },
  number: { fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] },
  slider: { width: '100%', minHeight: 36 },
  results: { padding: 12, borderRadius: 12, gap: 8 },
  track: { height: 12, borderRadius: 4, overflow: 'hidden' },
  marker: { position: 'absolute', width: 2, marginLeft: -2, height: '100%' },
  caption: { fontSize: 12, flexShrink: 1 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
  cell: { flexBasis: 100, flexGrow: 1, gap: 2 },
  metric: { fontSize: 17, fontWeight: '600', fontVariant: ['tabular-nums'], flexShrink: 1 },
})
