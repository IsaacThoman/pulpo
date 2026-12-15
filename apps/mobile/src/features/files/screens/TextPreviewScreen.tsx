import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import * as Clipboard from 'expo-clipboard'
import { File } from 'expo-file-system'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AccessibilityInfo, ActivityIndicator, FlatList, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { SafeMarkdown } from '../../../components/SafeMarkdown'
import { PageHeader } from '../../../mockup5/src/components/PrototypeUI'
import type { RootStackParamList } from '../../../mockup5/src/navigation'
import { AttachmentPreviewError } from '../../../native/attachmentPreview'
import { openAttachmentFile } from '../../../native/openFile'
import { shareLocalFile } from '../../../native/shareFile'
import { showAlert } from '../../../platform/materialActions'
import { MaterialIconButton, MaterialMenu } from '../../../platform/MaterialUI'
import { showSnackbar } from '../../../platform/snackbar'
import { SymbolView } from '../../../platform/SymbolView'
import { useAppTheme } from '../../../theme'
import { displayText, looksBinary, MAX_COPY_CHARACTERS, textChunks, textPreviewKind, wrapsLinesByDefault, type TextPreviewKind } from '../textPreview'

type Props = NativeStackScreenProps<RootStackParamList, 'TextPreview'>

type Content =
  | { status: 'loading' }
  | { status: 'ready'; kind: TextPreviewKind; text: string }
  | { status: 'unreadable'; message: string }

/** Android 13 shows its own confirmation whenever an app copies. */
const SYSTEM_CONFIRMS_COPY = Platform.OS === 'android' && Number(Platform.Version) >= 33

async function readContent(uri: string, name: string, mimeType: string | undefined): Promise<Content> {
  let raw: string
  let kind: TextPreviewKind | null
  try {
    const file = new File(uri)
    kind = textPreviewKind(name, mimeType, file.size)
    if (!kind) return { status: 'unreadable', message: 'This file is too large to show here.' }
    raw = await file.text()
  } catch {
    return { status: 'unreadable', message: 'The file couldn’t be read. It may have been removed.' }
  }
  if (looksBinary(raw)) return { status: 'unreadable', message: 'This file isn’t text, so Pulpo can’t show it.' }
  return { status: 'ready', kind, text: displayText(name, mimeType, raw) }
}

/**
 * A text file from a chat or from Files, shown in Pulpo: Markdown rendered, and code, text, CSV,
 * JSON and HTML as selectable monospace source. Android opens these here instead of in whatever
 * other app claims the type.
 */
export function TextPreviewScreen({ navigation, route }: Props) {
  const { uri, name, mimeType } = route.params
  const theme = useAppTheme()
  const insets = useSafeAreaInsets()
  const [content, setContent] = useState<Content>({ status: 'loading' })
  // Code, CSV and JSON keep their lines and scroll sideways; the menu can wrap them instead.
  const [wrap, setWrap] = useState(() => wrapsLinesByDefault(name, mimeType))
  const window = useWindowDimensions()

  useEffect(() => {
    let cancelled = false
    setContent({ status: 'loading' })
    void readContent(uri, name, mimeType).then((next) => { if (!cancelled) setContent(next) })
    return () => { cancelled = true }
  }, [mimeType, name, uri])

  const chunks = useMemo(() => content.status === 'ready' && content.kind !== 'markdown' ? textChunks(content.text) : [], [content])
  const text = content.status === 'ready' ? content.text : null

  const share = useCallback(() => {
    void shareLocalFile(uri, name, mimeType)
      .catch((error) => showAlert('Couldn’t share file', error instanceof Error ? error.message : undefined))
  }, [mimeType, name, uri])

  const openElsewhere = useCallback(() => {
    void openAttachmentFile(uri, name, mimeType).catch((error) => {
      const noApp = error instanceof AttachmentPreviewError && error.code === 'ERR_ATTACHMENT_PREVIEW_UNSUPPORTED'
      showAlert('Can’t open file', noApp
        ? `No other app on this device can open “${name}”. You can share it instead.`
        : error instanceof Error ? error.message : 'The file couldn’t be opened.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Share', onPress: share },
      ])
    })
  }, [mimeType, name, share, uri])

  const copy = useCallback(() => {
    if (text === null) return
    if (text.length > MAX_COPY_CHARACTERS) {
      showAlert('Too long to copy', 'This file is too long for the clipboard. Share it instead.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Share', onPress: share },
      ])
      return
    }
    void Clipboard.setStringAsync(text).then(() => {
      if (!SYSTEM_CONFIRMS_COPY) showSnackbar({ message: 'Copied to clipboard' })
      else AccessibilityInfo.announceForAccessibility('Copied')
    }, () => showAlert('Couldn’t copy text'))
  }, [share, text])

  const html = content.status === 'ready' && content.kind === 'html'

  return (
    <View style={[styles.flex, { backgroundColor: theme.background, paddingTop: insets.top, paddingLeft: Platform.OS === 'android' ? insets.left : 0, paddingRight: Platform.OS === 'android' ? insets.right : 0 }]}>
      <PageHeader
        title={name}
        onBack={() => navigation.goBack()}
        right={(
          <View style={styles.actions}>
            {text !== null ? <MaterialIconButton icon="doc.on.doc" label="Copy text" onPress={copy} /> : null}
            <MaterialIconButton icon="square.and.arrow.up" label="Share" onPress={share} />
            <MaterialMenu label="More options" icon="ellipsis" actions={[
              ...(content.status === 'ready' && content.kind !== 'markdown' ? [{ label: 'Wrap lines', icon: 'doc.plaintext.fill', selected: wrap, onPress: () => setWrap((value) => !value) }] : []),
              { label: html ? 'Open in browser' : 'Open with…', icon: html ? 'globe' : 'arrow.up.forward.app', onPress: openElsewhere },
            ]} />
          </View>
        )}
      />
      {content.status === 'loading' ? (
        <View style={styles.center}><ActivityIndicator accessibilityLabel="Loading the file" color={theme.secondary} /></View>
      ) : content.status === 'unreadable' ? (
        <View style={styles.center}>
          <SymbolView name="doc.text" size={36} tintColor={theme.tertiary} />
          <Text style={[styles.centerText, { color: theme.secondary }]}>{content.message}</Text>
        </View>
      ) : content.kind === 'markdown' ? (
        <ScrollView contentContainerStyle={[styles.markdown, { paddingBottom: insets.bottom + 24 }]}>
          <SafeMarkdown>{content.text}</SafeMarkdown>
        </ScrollView>
      ) : wrap ? (
        <FlatList
          contentContainerStyle={[styles.source, { paddingBottom: insets.bottom + 24 }]}
          data={chunks}
          initialNumToRender={2}
          keyExtractor={(_, index) => String(index)}
          maxToRenderPerBatch={2}
          renderItem={({ item }) => <Text selectable style={[styles.code, { color: theme.text }]}>{item}</Text>}
          windowSize={5}
        />
      ) : (
        <ScrollView horizontal contentContainerStyle={{ minWidth: window.width - insets.left - insets.right }}>
          <FlatList
            contentContainerStyle={[styles.source, { paddingBottom: insets.bottom + 24 }]}
            data={chunks}
            initialNumToRender={2}
            keyExtractor={(_, index) => String(index)}
            maxToRenderPerBatch={2}
            renderItem={({ item }) => <Text selectable style={[styles.code, { color: theme.text }]}>{item}</Text>}
            windowSize={5}
          />
        </ScrollView>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  actions: { flexDirection: 'row', alignItems: 'center' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 32 },
  centerText: { fontSize: 15, textAlign: 'center' },
  markdown: { paddingHorizontal: 20, paddingTop: 12 },
  source: { paddingHorizontal: 16, paddingTop: 8 },
  code: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13, lineHeight: 19 },
})
