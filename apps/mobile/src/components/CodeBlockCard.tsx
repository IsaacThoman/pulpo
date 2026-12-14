import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { ScrollView } from 'react-native-gesture-handler'
import { usePrototypeStore } from '../mockup5/src/store/prototypeStore'
import { TapFocusGuard } from '../native/TapFocusGuard'
import { AppPressable } from '../platform/AppPressable'
import { materialSelectionColors } from '../platform/selectionColors'
import { SymbolView } from '../platform/SymbolView'
import { TEXT_SIZE_SCALE } from '../store/preferenceMapping'
import { useAppTheme } from '../theme'
import { highlightCode, streamingCodeChunks, type CodeTokenKind } from './codeHighlight'
import { copyWithConfirmation } from './markdownActions'

const COPIED_MS = 2_000
/** Lines highlighted together while code streams in; finished runs are not highlighted again. */
const STREAMING_CHUNK_LINES = 40
// Material's icon button state layer: a 40 dp circle centred in the 48 dp target.
const COPY_RIPPLE = { borderless: true, radius: 20 } as const

type TokenColors = Record<Exclude<CodeTokenKind, 'plain'>, string>

const HighlightedCode = memo(function HighlightedCode({ code, language, colors }: { code: string; language: string; colors: TokenColors }) {
  const tokens = useMemo(() => highlightCode(code, language), [code, language])
  return <>{tokens.map((token, index) => token.kind === 'plain'
    ? token.text
    : <Text key={index} style={[{ color: colors[token.kind] }, token.kind === 'comment' && styles.comment]}>{token.text}</Text>)}</>
})

/**
 * A fenced code block in a reply: its language and a Copy button above code that scrolls sideways
 * rather than wrapping. Gesture handler's scroll view takes part in gesture arbitration, so a
 * sideways drag scrolls the code instead of opening the chat drawer or the message menu. Like the
 * reply's text around it, the code can be selected with a long press. A reply mounts one card per
 * block, so Copy is a plain view rather than a Compose icon button.
 */
export const CodeBlockCard = memo(function CodeBlockCard({ code, language, selectable = true, streaming = false }: {
  code: string
  language: string
  selectable?: boolean
  /** Code still arriving: highlighted in runs of lines, so an update redoes only the last run. */
  streaming?: boolean
}) {
  const theme = useAppTheme()
  const textScale = usePrototypeStore((state) => TEXT_SIZE_SCALE[state.preferences.textSize] ?? 1)
  const [copied, setCopied] = useState(false)
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  const chunks = useMemo(() => streaming ? streamingCodeChunks(code, STREAMING_CHUNK_LINES) : [code], [code, streaming])
  const selectionColor = useMemo(() => materialSelectionColors(theme.accent)?.highlight, [theme.accent])
  const tokenColors = useMemo<TokenColors>(() => ({
    keyword: theme.blue, string: theme.green, number: theme.orange, comment: theme.secondary,
  }), [theme.blue, theme.green, theme.orange, theme.secondary])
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
        <AppPressable accessibilityLabel={copied ? 'Copied' : 'Copy code'} accessibilityRole="button" android_ripple={COPY_RIPPLE} onPress={copy} style={styles.copy}>
          <SymbolView name={copied ? 'checkmark' : 'doc.on.doc'} size={24} tintColor={theme.secondary} />
        </AppPressable>
      </View>
      <ScrollView contentContainerStyle={styles.content} horizontal>
        <TapFocusGuard>
          <Text
            maxFontSizeMultiplier={2}
            selectable={selectable}
            selectionColor={selectionColor}
            style={[styles.code, { color: theme.text, fontSize: 14 * textScale, lineHeight: 21 * textScale }]}
          >
            {chunks.map((chunk, index) => <HighlightedCode key={index} code={chunk} language={language} colors={tokenColors} />)}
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
  copy: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  content: { paddingHorizontal: 16, paddingVertical: 12 },
  code: { fontFamily: 'monospace' },
  comment: { fontStyle: 'italic' },
})
