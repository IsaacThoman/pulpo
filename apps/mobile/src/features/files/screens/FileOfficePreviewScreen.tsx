import type { FileImportPreview } from '@pulpo/contracts'
import { importFormatForName } from '@pulpo/contracts/doc-kinds'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, Modal, Platform, ScrollView, StyleSheet, Text, View, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { PageHeader } from '../../../mockup5/src/components/PrototypeUI'
import type { RootStackParamList } from '../../../mockup5/src/navigation'
import { AppPressable } from '../../../platform/AppPressable'
import { SymbolView } from '../../../platform/SymbolView'
import { useAppTheme } from '../../../theme'
import { downloadFile, fetchOfficeImportPreview, fileContentVersion, importOfficeFile, officeRendition } from '../api'
import { useDocSchemaSupported, useFilesEnabled, useOfficeConversion } from '../availability'
import { forgetStaleDocCopies } from '../cache'
import { FilesTurnedOff } from '../components/FilesTurnedOff'
import { fileKindLabel, filesErrorMessage } from '../display'
import { shareFileItem } from '../open'
import { refreshFiles } from '../operations'
import { fileNodeQuery, filesQueryKeys } from '../queries'
import { useFilesNamespace } from '../useFilesNamespace'

const Preview = requireOptionalNativeModule('PulpoOfficePreview') ? requireNativeViewManager<{
  uri: string
  page?: number
  style: ViewStyle
  onUnavailable(): void
  onPages?(event: { nativeEvent: { count: number } }): void
}>('PulpoOfficePreview') : null

type Props = NativeStackScreenProps<RootStackParamList, 'FileOfficePreview'>

export function FileOfficePreviewScreen({ navigation, route }: Props) {
  const theme = useAppTheme()
  const client = useQueryClient()
  const namespace = useFilesNamespace()
  const enabled = useFilesEnabled()
  const conversion = useOfficeConversion()
  const { fileId } = route.params
  const lookup = useQuery({ ...fileNodeQuery(namespace, fileId), enabled: enabled && Boolean(namespace) })
  const node = lookup.data?.node
  const name = node?.name ?? route.params.name ?? 'Preview'
  const format = importFormatForName(name)
  const supported = useDocSchemaSupported(format?.kind)
  const [failed, setFailed] = useState(false)
  const [pdf, setPdf] = useState(false)
  const [page, setPage] = useState(0)
  const [pages, setPages] = useState(0)
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState<{ preview: FileImportPreview; checksum?: string | null }>()
  const leaving = useRef(false)
  const direct = !format || (Platform.OS === 'ios' && !pdf && !/\.(odt|ods|odp|wpd)$/i.test(name))
  const preview = useQuery({
    queryKey: [...filesQueryKeys.node(namespace, fileId), 'preview', node && fileContentVersion(node), direct, retry],
    queryFn: async ({ signal }) => direct
      ? { uri: (await downloadFile(node!)).uri, truncated: false }
      : officeRendition(node!, signal, retry > 0),
    enabled: enabled && node?.kind === 'blob' && Boolean(Preview),
    retry: false, staleTime: 0,
  })
  useLayoutEffect(() => { navigation.setOptions({ title: name }) }, [navigation, name])
  useEffect(() => {
    if (node?.kind === 'doc' && !leaving.current) {
      leaving.current = true
      navigation.replace('FileDocument', { fileId, name })
    }
  }, [fileId, name, navigation, node?.kind])
  const edit = async () => {
    if (!node || busy) return
    setBusy(true)
    try {
      if (!report) {
        const result = await fetchOfficeImportPreview(fileId)
        setReport({ preview: result, checksum: node.contentChecksum })
      } else {
        leaving.current = true
        // A previous document with this id must never merge into the new import.
        await forgetStaleDocCopies(namespace, [node]).catch(() => undefined)
        const result = await importOfficeFile(fileId, report.checksum)
        setReport(undefined)
        client.setQueryData(filesQueryKeys.node(namespace, fileId), { ...lookup.data, node: result.node })
        void refreshFiles(client, namespace)
        navigation.replace('FileDocument', { fileId, name: result.node.name, created: true })
      }
    } catch (error) {
      leaving.current = false
      setReport(undefined)
      Alert.alert('Couldn’t import this file', filesErrorMessage(error, name))
    } finally { setBusy(false) }
  }
  const share = () => { if (node) void shareFileItem(node).catch((error) => Alert.alert('Couldn’t share', filesErrorMessage(error))) }
  const problem = lookup.error ?? preview.error
  const unavailable = failed || !Preview || Boolean(problem)
  const message = !supported || !Preview ? 'Update Pulpo to edit this file.' : format?.needsConverter && !conversion ? 'Editing this format requires Office conversion on your server.' : null
  const cancel = () => { if (!busy) setReport(undefined) }
  if (!enabled) return <FilesTurnedOff />
  return (
    <SafeAreaView style={[styles.flex, { backgroundColor: theme.background }]} edges={Platform.OS === 'android' ? ['top', 'bottom'] : ['bottom']}>
      {Platform.OS === 'android' && <PageHeader title={name} onBack={() => navigation.goBack()} />}
      {unavailable ? (
        <View style={styles.center}>
          <SymbolView name="doc.text" size={48} tintColor={theme.secondary} />
          <Text style={[styles.title, { color: theme.text }]}>Preview unavailable</Text>
          <Text style={[styles.message, { color: theme.secondary }]}>{format && !direct && !conversion ? 'This server can’t generate a PDF preview. Share the file to open it in another app.' : problem ? filesErrorMessage(problem, name) : 'Share the file to open it in another app.'}</Text>
          {Preview && <AppPressable accessibilityRole="button" onPress={() => { setFailed(false); setPage(0); setPages(0); setRetry((n) => n + 1); void lookup.refetch() }}><Text style={{ color: theme.blue }}>Try again</Text></AppPressable>}
        </View>
      ) : preview.data && Preview ? (
        <Preview key={preview.data.uri} style={styles.flex} uri={preview.data.uri}
          {...(Platform.OS === 'android' ? { page, onPages: (e: { nativeEvent: { count: number } }) => setPages(e.nativeEvent.count) } : {})}
          onUnavailable={() => { if (format && direct) setPdf(true); else setFailed(true) }} />
      ) : <ActivityIndicator color={theme.secondary} style={styles.flex} />}
      {pages > 1 && <View style={styles.row}>
        <AppPressable accessibilityRole="button" disabled={!page} onPress={() => setPage(page - 1)}><Text style={{ color: page ? theme.blue : theme.tertiary }}>Previous</Text></AppPressable>
        <Text style={{ color: theme.text }}>{page + 1} / {pages}</Text>
        <AppPressable accessibilityRole="button" disabled={page + 1 >= pages} onPress={() => setPage(page + 1)}><Text style={{ color: page + 1 < pages ? theme.blue : theme.tertiary }}>Next</Text></AppPressable>
      </View>}
      {preview.data?.truncated && <Text style={[styles.message, { color: theme.secondary }]}>Only the first pages are shown.</Text>}
      {format && message && <Text style={[styles.message, { color: theme.secondary }]}>{message}</Text>}
      <View style={[styles.row, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: theme.separator }]}>
        <AppPressable accessibilityRole="button" onPress={share} disabled={!node} style={styles.row}>
          <SymbolView name="square.and.arrow.up" size={20} tintColor={theme.blue} /><Text style={{ color: theme.blue }}>Share</Text>
        </AppPressable>
        {format && direct && conversion && <AppPressable accessibilityRole="button" onPress={() => { setPdf(true); setFailed(false) }}><Text style={{ color: theme.blue }}>View PDF</Text></AppPressable>}
        {format && !message && <AppPressable accessibilityRole="button" disabled={busy || !node || Boolean(node.trashedAt)} style={[styles.edit, { backgroundColor: theme.blue }]} onPress={() => { void edit() }}>
          {busy ? <ActivityIndicator color="white" /> : <Text style={styles.editText}>Edit in Pulpo</Text>}
        </AppPressable>}
      </View>
      {report && <Modal animationType="slide" presentationStyle="pageSheet" onRequestClose={cancel}>
        <SafeAreaView edges={['bottom']} style={[styles.flex, { backgroundColor: theme.elevated }]}>
          <View style={styles.row}>
            <AppPressable accessibilityRole="button" onPress={cancel}><Text style={{ color: theme.blue }}>Cancel</Text></AppPressable>
            <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>Review import</Text>
            <AppPressable accessibilityRole="button" disabled={busy} onPress={() => { void edit() }}>{busy ? <ActivityIndicator /> : <Text style={{ color: theme.blue, fontWeight: '600' }}>Import</Text>}</AppPressable>
          </View>
          <ScrollView contentContainerStyle={styles.report}>
            <Text style={{ color: theme.secondary }}>{node && fileKindLabel(node)}</Text>
            <Text style={[styles.title, { color: theme.text }]}>{name}</Text>
            <Text style={{ color: theme.text }}>{report.preview.summary}</Text>
            {report.preview.targetName !== name && <Text style={{ color: theme.text }}>Will be renamed to {report.preview.targetName}</Text>}
            {report.preview.warnings.filter((item) => item.code !== 'renamed').map((item, i) => <Text key={i} style={{ color: theme.text }}>• {item.message} {item.count ? '(' + item.count + ')' : ''}</Text>)}
            {report.preview.unsupported.length > 0 && <Text style={[styles.title, { color: theme.orange }]}>Unsupported features</Text>}
            {report.preview.unsupported.map((item, i) => <Text key={i} style={{ color: theme.text }}>• {item.message} {item.count ? '(' + item.count + ')' : ''}</Text>)}
            <Text style={[styles.note, { color: theme.secondary, backgroundColor: theme.fill }]}>Pulpo will keep the original file for 30 days. You can download it or restore a separate copy from the editor menu.</Text>
          </ScrollView>
        </SafeAreaView>
      </Modal>}
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },
  title: { fontSize: 18, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12, gap: 8 },
  message: { textAlign: 'center', paddingHorizontal: 14, lineHeight: 20 },
  edit: { borderRadius: 24, minWidth: 128, alignItems: 'center', padding: 13 },
  editText: { color: 'white', fontSize: 16, fontWeight: '600' },
  report: { padding: 22, gap: 16 },
  note: { padding: 16, borderRadius: 14, lineHeight: 21 },
})
