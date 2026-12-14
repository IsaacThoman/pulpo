import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { ScrollView } from 'react-native-gesture-handler'
import { usePrototypeStore } from '../mockup5/src/store/prototypeStore'
import { TapFocusGuard } from '../native/TapFocusGuard'
import { MaterialIconButton } from '../platform/MaterialUI'
import { materialSelectionColors } from '../platform/selectionColors'
import { TEXT_SIZE_SCALE } from '../store/preferenceMapping'
import { useAppTheme } from '../theme'
import { highlightCode, type CodeTokenKind } from './codeHighlight'
import { copyWithConfirmation } from './markdownActions'

const COPIED_MS = 2_000

/**
 * A fenced code block in a reply: its language and a Copy button above code that scrolls sideways
 * rather than wrapping. Gesture handler's scroll view takes part in gesture arbitration, so a
 * sideways drag scrolls the code instead of opening the chat drawer or the message menu. Like the
 * reply's text around it, the code can be selected with a long press.
 */
export const CodeBlockCard = memo(function CodeBlockCard({ code, language, selectable = true }: {
  code: string
  language: string
  selectable?: boolean
}) {
  const theme = useAppTheme()
  const textScale = usePrototypeStore((state) => TEXT_SIZE_SCALE[state.preferences.textSize] ?? 1)
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  const tokens = useMemo(() => highlightCode(code, language), [code, language])
  const selectionColor = useMemo(() => materialSelectionColors(theme.accent)?.highlight, [theme.accent])
  const tokenColors: Record<Exclude<CodeTokenKind, 'plain'>, string> = {
    keyword: theme.blue, string: theme.green, number: theme.orange, comment: theme.secondary,
  }
  const copy = () => {
    void copyWithConfirmation(code, 'Code copied').then((succeeded) => {
      if (!succeeded) return
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS)
    })
  }
  return (
    <View style={[styles.card, { backgroundColor: theme.elevated, borderColor: theme.separator }]}>
      <View style={[styles.header, { borderBottomColor: theme.separator }]}>
        <Text maxFontSizeMultiplier={2} numberOfLines={1} style={[styles.language, { color: theme.secondary }]}>{language}</Text>
        <MaterialIconButton color={theme.secondary} icon={copied ? 'checkmark' : 'doc.on.doc'} label={copied ? 'Copied' : 'Copy code'} onPress={copy} />
      </View>
      <ScrollView contentContainerStyle={styles.content} horizontal>
        <TapFocusGuard>
          <Text
            maxFontSizeMultiplier={2}
            selectable={selectable}
            selectionColor={selectionColor}
            style={[styles.code, { color: theme.text, fontSize: 14 * textScale, lineHeight: 21 * textScale }]}
          >
            {tokens.map((token, index) => token.kind === 'plain'
              ? token.text
              : <Text key={index} style={[{ color: tokenColors[token.kind] }, token.kind === 'comment' && styles.comment]}>{token.text}</Text>)}
          </Text>
        </TapFocusGuard>
      </ScrollView>
    </View>
  )
})

const styles = StyleSheet.create({
  card: { width: '100%', marginTop: 4, marginBottom: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', paddingStart: 16, borderBottomWidth: StyleSheet.hairlineWidth },
  language: { flex: 1, fontSize: 12, lineHeight: 16, fontWeight: '500', letterSpacing: 0.5 },
  content: { paddingHorizontal: 16, paddingVertical: 12 },
  code: { fontFamily: 'monospace' },
  comment: { fontStyle: 'italic' },
})
