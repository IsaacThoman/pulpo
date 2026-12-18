import { exportFormatsForKind, type FileExportFormat } from '@pulpo/contracts/doc-kinds'
import * as Sharing from 'expo-sharing'
import type { FileNode } from '@pulpo/contracts'
import { describeHunkSummary } from '@pulpo/client-core/doc-editor/summary'
import { sessionColor, type DocSessionSnapshot, type DocSyncStatus } from '@pulpo/client-core/doc-sync'
import type { NativeStackHeaderItem, NativeStackScreenProps } from '@react-navigation/native-stack'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Haptics } from '../../../platform/haptics'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ActionSheetIOS, ActivityIndicator, Alert, BackHandler, Keyboard, Linking, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { AppPressable } from '../../../platform/AppPressable'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { KeyboardAvoidingView, KeyboardEvents } from 'react-native-keyboard-controller'
import { SafeMarkdown } from '../../../components/SafeMarkdown'
import { openInCustomTab } from '../../../native/customTab'
import { PageHeader } from '../../../mockup5/src/components/PrototypeUI'
import { showActions, showAlert } from '../../../platform/materialActions'
import { MaterialIconButton } from '../../../platform/MaterialUI'
import type { RootStackParamList } from '../../../mockup5/src/navigation'
import { promptText } from '../../../platform/materialActions'
import { SymbolView } from '../../../platform/SymbolView'
import { useSessionStore } from '../../../store/session'
import { useAppTheme } from '../../../theme'
import { useDocSchemaSupported, useFilesEnabled, useOfficeConversion } from '../availability'
import { FilesToastHost } from '../components/FilesToastHost'
import { FilesTurnedOff } from '../components/FilesTurnedOff'
import { FORMATTING_BAR_HEIGHT, FormattingBar } from '../components/FormattingBar'
import { FolderPickerSheet } from '../components/FolderPickerSheet'
import { accountDocSessions } from '../doc/accountSessions'
import type { DocHandle } from '../doc/sessions'
import type { EditorBridgeState } from '../editor/bridge'
import { docEditorAvailable, DocEditorView, type DocEditorHandle } from '../editor/DocEditorView'
import { deviceSessionLabel } from '../editor/presentation'
import { OfficeTop, OfficeBottom, OfficePanel } from '../components/OfficeChrome'
import { toolbarPanel, type Panel } from '../editor/toolbar'
import { officeSuffix, renameBase } from '../docKinds'
import type { NamedItem } from '../editor/protocol'
import { downloadOfficeExport, fetchDocMarkdown, fetchOriginal, restoreOriginal } from '../api'
import { filesErrorMessage } from '../display'
import { openFilesLinkInApp } from '../links'
import { shareFileItem } from '../open'
import { useFileOperations } from '../operations'
import { fileNodeQuery, filesQueryKeys } from '../queries'
import { useFilesNamespace } from '../useFilesNamespace'

type Props = NativeStackScreenProps<RootStackParamList, 'FileDocument'>

const CLOSED: DocSessionSnapshot = { session: null, status: { state: 'connecting' }, peers: [] }
const noSubscription = () => () => {}

/** What keeps a document from being edited, if anything, and what the user can do about it. */
type Problem = { title: string; detail: string; action?: 'restore' | 'retry' | 'back' | 'update' }

function documentProblem(status: DocSyncStatus, node: FileNode | undefined, schemaSupported: boolean): Problem | null {
  if (!schemaSupported || (status.state === 'error' && status.error === 'schema_outdated')) {
    return { title: 'Update Pulpo to edit this document', detail: 'This version of the app can’t edit documents from this server. You can still read it.', action: 'update' }
  }
  if (node?.trashedAt || (status.state === 'closed' && status.reason === 'trashed')) {
    return { title: 'This document is in the trash', detail: 'Restore it to edit it again.', action: 'restore' }
  }
  if (status.state === 'closed' && status.reason === 'deleted') return { title: 'This document was deleted', detail: 'It’s no longer in Files.', action: 'back' }
  if (status.state === 'closed' && status.reason === 'converted') return { title: 'This is now an ordinary file', detail: 'Reopen it in Files to preview it.', action: 'back' }
  if (status.state === 'error') {
    switch (status.error) {
      case 'unauthorized': return { title: 'You can’t edit this document', detail: 'Files may have been turned off.', action: 'back' }
      case 'doc_too_large': return { title: 'This document is too large', detail: 'Edits can’t be saved until some content is removed on another device.', action: 'retry' }
      case 'not_found': return { title: 'This document was deleted', detail: 'It’s no longer in Files.', action: 'back' }
      case 'rate_limited': return null
      default: return { title: 'Changes aren’t being saved', detail: 'Pulpo couldn’t sync this document. Your edits are kept on this device.', action: 'retry' }
    }
  }
  return null
}

function SyncIndicator({ status }: { status: DocSyncStatus }) {
  const theme = useAppTheme()
  const state = status.state
  const { symbol, label, color } = state === 'synced'
    ? { symbol: 'checkmark.icloud', label: 'Saved', color: theme.secondary }
    : state === 'syncing' || state === 'connecting'
      ? { symbol: 'arrow.triangle.2.circlepath.icloud', label: 'Saving…', color: theme.secondary }
      : state === 'offline'
        ? { symbol: 'icloud.slash', label: 'Offline: edits are saved on this device', color: theme.orange }
        : { symbol: 'exclamationmark.icloud', label: 'Not saving', color: theme.red }
  return (
    <View accessible accessibilityLabel={label} accessibilityRole="text" style={styles.syncIndicator} testID={`doc-sync-${state}`}>
      <SymbolView name={symbol as never} size={20} tintColor={color} />
    </View>
  )
}

export function FileDocumentScreen({ navigation, route }: Props) {
  const theme = useAppTheme()
  const insets = useSafeAreaInsets()
  const queryClient = useQueryClient()
  const namespace = useFilesNamespace()
  const filesEnabled = useFilesEnabled()
  const conversion = useOfficeConversion()
  const { width } = useWindowDimensions()
  const [reading, setReading] = useState(!route.params.created && width < 600)
  const [panel, setPanel] = useState<{ panel: Panel; target?: NamedItem }>()
  const operations = useFileOperations(namespace)
  const fileId = route.params.fileId
  const nodeQuery = useQuery({ ...fileNodeQuery(namespace, fileId), enabled: Boolean(namespace) && filesEnabled })
  const node = nodeQuery.data?.node
  const kind = node?.docKind ?? 'markdown'
  const schemaSupported = useDocSchemaSupported(kind)
  const original = useQuery({
    queryKey: [...filesQueryKeys.node(namespace, fileId), 'original'],
    queryFn: () => fetchOriginal(fileId),
    enabled: Boolean(namespace) && filesEnabled && node?.kind === 'doc' && kind !== 'markdown',
    staleTime: 60_000,
    retry: false,
  }).data
  const editor = useRef<DocEditorHandle>(null)
  const [handle, setHandle] = useState<DocHandle | null>(null)
  const [editorState, setEditorState] = useState<EditorBridgeState | null>(null)
  const [keyboardVisible, setKeyboardVisible] = useState(false)
  const [moving, setMoving] = useState(false)
  const recountPending = useRef(false)

  // One hold on the session for this screen's status and presence; the editor takes its own.
  // `generation` starts a fresh session (after a restore, or to retry a failed one).
  const [generation, setGeneration] = useState(0)
  useEffect(() => {
    setEditorState(null)
    setPanel(undefined)
    if (!namespace || !filesEnabled || node?.kind !== 'doc' || !schemaSupported || !docEditorAvailable) return
    const held = accountDocSessions(namespace).acquire(fileId, { kind })
    setHandle(held)
    return () => {
      held.release()
      setHandle(null)
    }
  }, [fileId, filesEnabled, generation, namespace, kind, node?.kind, schemaSupported])
  const restartSession = useCallback(() => {
    accountDocSessions(namespace).restart(fileId)
    setEditorState(null)
    setGeneration((current) => current + 1)
  }, [fileId, namespace])
  const snapshot = useSyncExternalStore(handle?.controller.subscribe ?? noSubscription, handle?.controller.getSnapshot ?? (() => CLOSED))
  const { status, peers, session } = snapshot

  useEffect(() => {
    // React Native's Keyboard only reports the end of the keyboard's animation on Android; the
    // keyboard controller reports its start there, so the formatting bar rides up with it.
    const show = Platform.OS === 'ios'
      ? Keyboard.addListener('keyboardWillShow', () => setKeyboardVisible(true))
      : KeyboardEvents.addListener('keyboardWillShow', () => setKeyboardVisible(true))
    const hide = Platform.OS === 'ios'
      ? Keyboard.addListener('keyboardWillHide', () => setKeyboardVisible(false))
      : KeyboardEvents.addListener('keyboardWillHide', () => setKeyboardVisible(false))
    return () => { show.remove(); hide.remove() }
  }, [])

  // A review in the editor changes replies' suggestion counts once the server has it.
  useEffect(() => {
    if (status.state !== 'synced' || !recountPending.current) return
    recountPending.current = false
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.changes(namespace) })
  }, [namespace, queryClient, status])
  const onResolved = useCallback(() => {
    recountPending.current = true
  }, [])

  // A document just created opens ready to type in, once.
  const focusedNew = useRef(false)
  useEffect(() => {
    if (!route.params.created || focusedNew.current || !editorState?.loaded || !editorState.formatting?.editable) return
    focusedNew.current = true
    editor.current?.focus('start')
  }, [editorState?.formatting?.editable, editorState?.loaded, route.params.created])

  // A document turned into an ordinary file opens as one.
  useEffect(() => {
    if (status.state === 'closed' && status.reason === 'converted') void nodeQuery.refetch()
  }, [nodeQuery, status])

  // Once this session has the document (from the server or this device's copy), it stays usable
  // through disconnects: edits made meanwhile are kept on the device and uploaded later.
  const [loadedOnce, setLoadedOnce] = useState(false)
  useEffect(() => {
    if (session && (status.state === 'synced' || status.state === 'syncing' || session.hasCachedContent)) setLoadedOnce(true)
  }, [session, status.state])
  useEffect(() => { setLoadedOnce(false) }, [handle])
  const compatible = docEditorAvailable && schemaSupported && !editorState?.incompatible && !(handle && session && !handle.persistence.ready)
  const problem: Problem | null = documentProblem(status, node, compatible || status.state === 'closed')
    ?? (node && node.kind !== 'doc' ? { title: 'This file has changed', detail: 'Reopen it in Files.', action: 'back' } : null)
    ?? (editorState?.error ? { title: 'Couldn’t load the editor', detail: editorState.error, action: 'retry' } : null)
  // A session still in memory from earlier (e.g. lingering after closing) holds the document too.
  const inMemory = Boolean(handle && handle.controller.layout.hasContent(handle.controller.doc))
  const usable = handle?.controller.layout.kind === kind && handle.docId === fileId.toLowerCase() && Boolean(session) && (loadedOnce || inMemory || status.state === 'synced' || status.state === 'syncing' || session?.hasCachedContent === true)
  const canEdit = filesEnabled && !problem && usable && node?.kind === 'doc' && docEditorAvailable
  const editable = canEdit && !(kind === 'document' && reading)
  const state = !editorState?.error && compatible && editorState?.formatting?.kind === kind && editorState.loaded ? editorState.formatting : null
  const presenting = state?.kind === 'presentation' && state.presenting
  const openPanel = (panel: Panel, target?: NamedItem) => {
    if (panel === 'slides' && target) editor.current?.command('slide', { id: target.id })
    editor.current?.dismissKeyboard()
    setPanel({ panel, target })
  }
  useEffect(() => {
    if (!presenting) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { editor.current?.presentEnd(); return true })
    return () => subscription.remove()
  }, [presenting])
  const title = node?.name ?? route.params.name ?? 'Document'
  // Without a usable copy (an outdated app, or offline before the first sync) the server's Markdown is shown.
  const readOnlyFallback = !docEditorAvailable || problem?.action === 'update' || Boolean(editorState?.error) || (!usable && (Boolean(problem) || status.state === 'offline'))
  const fallback = useQuery({
    queryKey: [...filesQueryKeys.node(namespace, fileId), 'markdown'],
    queryFn: () => fetchDocMarkdown(fileId),
    enabled: readOnlyFallback && Boolean(namespace) && filesEnabled,
    retry: false,
  })

  const rename = useCallback(() => {
    if (!node) return
    const suffix = officeSuffix(node) || node.name.match(/\.(md|markdown)$/i)?.[0] || '.md'
    promptText({
      title: 'Rename', message: `The ${suffix} extension will be kept.`, confirmLabel: 'Rename',
      value: kind === 'markdown' ? node.name.replace(/\.(md|markdown)$/i, '') : renameBase(node),
      onSubmit: (value) => {
        const name = value.trim()
        if (name) void operations.rename(node, kind === 'markdown' && !/\.(md|markdown)$/i.test(name) ? name + suffix : name)
      },
    })
  }, [kind, node, operations])
  const share = async (format: FileExportFormat) => {
    if (!node) return
    try {
      if (kind === 'markdown') {
        await shareFileItem(node, editorState?.loaded ? await editor.current?.exportMarkdown() : undefined)
        return
      }
      // Binary exports are generated on the server. Never silently share an older revision.
      if (editable) await editor.current?.flush()
      if (handle && handle.controller.getSnapshot().status.state !== 'synced') {
        Alert.alert('Waiting for changes to sync', 'Export again once the cloud shows a checkmark.')
        return
      }
      const sheet = state?.kind === 'spreadsheet' ? state.sheets.find((item) => item.id === state.sheetId)?.name : undefined
      await shareFileItem(node, undefined, format, sheet)
    } catch (error) { operations.fail(error, node.name) }
  }
  const exportDocument = () => {
    if (kind === 'markdown') return void share('md')
    const formats = exportFormatsForKind(kind).filter((format) => format !== 'native' && (conversion || format !== 'pdf'))
    const actions = formats.map((format) => ({ label: format === 'csv' ? 'CSV (current sheet)' : format.toUpperCase(), onPress: () => { void share(format) } }))
    if (Platform.OS === 'ios') ActionSheetIOS.showActionSheetWithOptions({
      title: 'Export as', options: [...actions.map((action) => action.label), 'Cancel'], cancelButtonIndex: actions.length,
    }, (index) => actions[index]?.onPress())
    else showActions('Export as', actions)
  }
  const officeActions = [
    ...(state?.kind === 'spreadsheet' ? [
      { label: 'Find and replace', onPress: () => openPanel('find') },
      ...(editable ? [
        { label: 'Freeze or unfreeze top row', onPress: () => editor.current?.command('freeze') },
        { label: 'Toggle filter', onPress: () => editor.current?.command('filter') },
        { label: 'Sort sheet A to Z', onPress: () => editor.current?.command('sortAsc') },
        { label: 'Sort sheet Z to A', onPress: () => editor.current?.command('sortDesc') },
      ] : []),
    ] : []),
    ...(state?.kind === 'document' ? [
      { label: state.print ? 'Mobile layout' : 'Print layout', onPress: () => editor.current?.command('print') },
      { label: 'Word count', onPress: () => Alert.alert('Word count', state.wordCount.toLocaleString()) },
      ...(editable ? [{ label: 'Reading mode', onPress: async () => {
        const view = editor.current
        view?.dismissKeyboard()
        await view?.flush().catch(() => undefined)
        if (editor.current === view) setReading(true)
      } }] : []),
    ] : []),
    ...(original ? [{ label: 'Original file…', onPress: () => Alert.alert(original.name, `Available until ${new Date(original.expiresAt).toLocaleDateString()}.`, [
      { text: 'Share', onPress: () => { void downloadOfficeExport(fileId, original.name, 'original').then((file) => Sharing.shareAsync(file.uri)).catch((error) => operations.fail(error, original.name)) } },
      { text: 'Restore a copy', onPress: () => { void restoreOriginal(fileId).then((copy) => {
        void operations.refresh()
        Alert.alert('Original restored', `“${copy.name}” was saved in Files.`)
      }).catch((error) => operations.fail(error, original.name)) } },
      { text: 'Cancel', style: 'cancel' },
    ]) }] : []),
  ]
  const trash = useCallback(() => {
    if (!node) return
    showAlert(`Move “${node.name}” to the trash?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Move to Trash', style: 'destructive', onPress: () => {
        void operations.trash([node]).then((done) => {
          if (!done) return
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
          navigation.goBack()
        })
      } },
    ])
  }, [navigation, operations, node])

  const menu: NativeStackHeaderItem = {
    type: 'menu',
    label: 'Document',
    icon: { type: 'sfSymbol', name: 'ellipsis' },
    identifier: 'doc-menu',
    menu: {
      items: [
        ...(kind === 'markdown' ? [{ type: 'action' as const, label: 'Find in Document', disabled: !editorState?.loaded, onPress: () => editor.current?.showFind() }] : []),
        ...officeActions.map((action) => ({ ...action, type: 'action' as const })),
        { type: 'action', label: 'Export…', icon: { type: 'sfSymbol', name: 'square.and.arrow.up' }, disabled: !node, onPress: () => { void exportDocument() } },
        {
          type: 'submenu',
          label: 'Organize',
          inline: true,
          items: [
            { type: 'action', label: 'Rename', icon: { type: 'sfSymbol', name: 'pencil' }, disabled: !node || Boolean(node.trashedAt), onPress: rename },
            { type: 'action', label: 'Move…', icon: { type: 'sfSymbol', name: 'folder' }, disabled: !node || Boolean(node.trashedAt), onPress: () => setMoving(true) },
            { type: 'action', label: 'Duplicate', icon: { type: 'sfSymbol', name: 'plus.square.on.square' }, disabled: !node, onPress: () => { if (node) void operations.duplicate([node], node.parentId) } },
            { type: 'action', label: node?.pinned ? 'Unpin' : 'Pin', icon: { type: 'sfSymbol', name: node?.pinned ? 'pin.slash' : 'pin' }, disabled: !node, onPress: () => { if (node) void operations.setPinned([node], !node.pinned) } },
            { type: 'action', label: 'Show in Folder', icon: { type: 'sfSymbol', name: 'folder.badge.questionmark' }, disabled: !node, onPress: () => { if (node) navigation.push('FilesFolder', { folderId: node.parentId, name: nodeQuery.data?.ancestors.at(-1)?.name }) } },
          ],
        },
        { type: 'action', label: 'Move to Trash', icon: { type: 'sfSymbol', name: 'trash' }, destructive: true, disabled: !node || Boolean(node.trashedAt), onPress: trash },
      ],
    },
  }

  useLayoutEffect(() => {
    navigation.setOptions({
      title: title.replace(/\.(md|markdown|docx|xlsx|pptx)$/i, ''),
      headerShown: Platform.OS === 'ios' && !presenting,
      statusBarHidden: presenting,
      orientation: 'default',
      gestureEnabled: !presenting,
      headerLargeTitle: false,
      headerBackTitle: 'Back',
      unstable_headerRightItems: Platform.OS === 'ios' && filesEnabled ? () => [
        ...(peers.length ? [{
          type: 'custom' as const,
          hidesSharedBackground: true,
          element: (
            <View accessible accessibilityLabel={`Also open on ${peers.map((peer) => peer.name).join(', ')}`} style={styles.peers}>
              {peers.slice(0, 3).map((peer) => <View key={peer.clientId} style={[styles.peer, { backgroundColor: peer.color, borderColor: theme.background }]} />)}
              {peers.length > 3 ? <Text style={[styles.peerMore, { color: theme.secondary }]}>+{peers.length - 3}</Text> : null}
            </View>
          ),
        }] : []),
        { type: 'custom', hidesSharedBackground: true, element: <SyncIndicator status={status} /> },
        menu,
      ] : undefined,
    })
  })

  const suggestions = editorState?.suggestions
  const reviewVisible = Boolean(suggestions?.count) && !keyboardVisible && editorState?.loaded
  const reviewBarHeight = reviewVisible ? 116 : 0
  // Android draws its formatting bar above the keyboard; the editor keeps the caret clear of it.
  const formattingBarVisible = Platform.OS === 'android' && keyboardVisible && editable && !panel && Boolean(editorState?.loaded && editorState.focused)
  const editorBottomPadding = reviewBarHeight + (formattingBarVisible ? FORMATTING_BAR_HEIGHT : 0)
  const showAndroidMenu = () => showActions(title, [
    ...officeActions,
    { label: 'Export', icon: 'square.and.arrow.up', onPress: () => { void exportDocument() } },
    { label: 'Rename', icon: 'pencil', onPress: rename },
    { label: 'Move', icon: 'folder', onPress: () => setMoving(true) },
    { label: 'Duplicate', icon: 'plus.square.on.square', onPress: () => { if (node) void operations.duplicate([node], node.parentId) } },
    { label: node?.pinned ? 'Unpin' : 'Pin', icon: node?.pinned ? 'pin.slash' : 'pin', onPress: () => { if (node) void operations.setPinned([node], !node.pinned) } },
    { label: 'Show in folder', icon: 'folder.badge.questionmark', onPress: () => { if (node) navigation.push('FilesFolder', { folderId: node.parentId, name: nodeQuery.data?.ancestors.at(-1)?.name }) } },
    { label: 'Move to trash', icon: 'trash', destructive: true, onPress: trash },
  ])

  const banner = (() => {
    if (problem) {
      return (
        <View style={[styles.banner, { backgroundColor: theme.fill }]} testID="doc-problem">
          <View style={styles.flex}>
            <Text style={[styles.bannerTitle, { color: theme.text }]}>{problem.title}</Text>
            <Text style={[styles.bannerDetail, { color: theme.secondary }]}>{problem.detail}</Text>
          </View>
          {problem.action === 'restore' && node ? <AppPressable accessibilityRole="button" onPress={() => { void operations.restore([node]).then(() => nodeQuery.refetch()).then(restartSession) }} style={styles.bannerTarget}><Text style={[styles.bannerAction, { color: theme.blue }]}>Restore</Text></AppPressable> : null}
          {problem.action === 'retry' ? <AppPressable accessibilityRole="button" onPress={restartSession} style={styles.bannerTarget}><Text style={[styles.bannerAction, { color: theme.blue }]}>Retry</Text></AppPressable> : null}
          {problem.action === 'back' ? <AppPressable accessibilityRole="button" onPress={() => navigation.goBack()} style={styles.bannerTarget}><Text style={[styles.bannerAction, { color: theme.blue }]}>Close</Text></AppPressable> : null}
        </View>
      )
    }
    if (node?.suggestion) {
      return (
        <View style={[styles.banner, { backgroundColor: theme.fill }]}>
          <SymbolView name="sparkles" size={16} tintColor={theme.green} />
          <Text style={[styles.flex, styles.bannerDetail, { color: theme.text }]}>The agent suggested this document.</Text>
          <AppPressable accessibilityRole="button" onPress={() => { void operations.resolveSuggestion(node, 'accept').then(() => nodeQuery.refetch()) }} style={styles.bannerTarget}><Text style={[styles.bannerAction, { color: theme.blue }]}>Keep</Text></AppPressable>
          <AppPressable accessibilityRole="button" onPress={() => showAlert(`Remove “${node.name}”?`, 'The agent suggested this document. Removing it deletes it.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Remove', style: 'destructive', onPress: () => { void operations.resolveSuggestion(node, 'reject').then((result) => { if (result === null) navigation.goBack() }) } },
          ])} style={styles.bannerTarget}><Text style={[styles.bannerAction, { color: theme.red }]}>Remove</Text></AppPressable>
        </View>
      )
    }
    return null
  })()

  const body = nodeQuery.isError && !node ? (
    <View style={styles.center}>
      <Text style={[styles.centerBody, { color: theme.secondary }]}>{filesErrorMessage(nodeQuery.error)}</Text>
      <AppPressable accessibilityRole="button" onPress={() => { void nodeQuery.refetch() }}><Text style={{ color: theme.blue }}>Retry</Text></AppPressable>
    </View>
  ) : readOnlyFallback ? (
    fallback.data ? (
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={[styles.fallback, { paddingBottom: insets.bottom + 24 }]}>
        <SafeMarkdown>{fallback.data.markdown}</SafeMarkdown>
      </ScrollView>
    ) : fallback.isError || (!fallback.isFetching && !fallback.data) ? (
      <View style={styles.center}>
        <SymbolView name="icloud.slash" size={40} tintColor={theme.tertiary} />
        <Text style={[styles.centerTitle, { color: theme.text }]}>Not available offline</Text>
        <Text style={[styles.centerBody, { color: theme.secondary }]}>Open this document once while connected to keep a copy on this device.</Text>
      </View>
    ) : <View style={styles.center}><ActivityIndicator color={theme.secondary} /></View>
  ) : handle && session && usable ? (
    <DocEditorView
      key={`${namespace}:${fileId}:${kind}:${generation}`}
      ref={editor}
      acquire={() => accountDocSessions(namespace).acquire(fileId, { kind })}
      editable={editable}
      placeholder="Start writing…"
      sessionLabel={deviceSessionLabel()}
      sessionColor={sessionColor(handle.controller.doc.clientID)}
      bottomPadding={editorBottomPadding}
      style={styles.flex}
      onStateChange={setEditorState}
      onResolved={onResolved}
      onToolbar={(command) => {
        const next = toolbarPanel(kind, command)
        if (!next) return false
        openPanel(next)
        return true
      }}
      onLink={(href) => {
        // Files links on this instance open here, as on the web.
        if (openFilesLinkInApp(href, useSessionStore.getState().instanceUrl)) return
        if (/^https?:/i.test(href)) void openInCustomTab(href).catch(() => undefined)
        else if (/^mailto:/i.test(href)) void Linking.openURL(href).catch(() => undefined)
      }}
    />
  ) : (
    <View style={styles.center}><ActivityIndicator color={theme.secondary} /></View>
  )

  const reviewBar = reviewVisible && suggestions ? (
    <View style={[styles.reviewBar, { bottom: insets.bottom + 10, backgroundColor: theme.elevated, borderColor: theme.separator }]} testID="doc-review-bar">
      <View style={styles.reviewHeader}>
        <Text style={[styles.reviewCount, { color: theme.secondary }]}>
          {suggestions.index !== null ? `Suggestion ${suggestions.index + 1} of ${suggestions.count}` : `${suggestions.count} ${suggestions.count === 1 ? 'suggestion' : 'suggestions'}`}
        </Text>
        <View style={styles.reviewNav}>
          <AppPressable accessibilityLabel="Previous suggestion" accessibilityRole="button" android_ripple={{ borderless: true }} hitSlop={8} onPress={() => editor.current?.review('previous')}><SymbolView name="chevron.up" size={17} tintColor={theme.blue} /></AppPressable>
          <AppPressable accessibilityLabel="Next suggestion" accessibilityRole="button" android_ripple={{ borderless: true }} hitSlop={8} onPress={() => editor.current?.review('next')}><SymbolView name="chevron.down" size={17} tintColor={theme.blue} /></AppPressable>
        </View>
      </View>
      <Text numberOfLines={2} style={[styles.reviewDescription, { color: theme.text }]}>
        {suggestions.active ? describeHunkSummary(suggestions.active.summary) : 'Tap a suggestion, or step through them.'}
      </Text>
      {editable ? (
        <View style={styles.reviewActions}>
          <AppPressable accessibilityRole="button" disabled={!suggestions.active} onPress={() => { Haptics.selectionAsync(); editor.current?.review('reject') }} style={[styles.reviewButton, { backgroundColor: theme.fill, opacity: suggestions.active ? 1 : 0.4 }]} testID="doc-review-reject">
            <SymbolView name="xmark" size={14} tintColor={theme.red} /><Text style={[styles.reviewButtonLabel, { color: theme.red }]}>Reject</Text>
          </AppPressable>
          <AppPressable accessibilityRole="button" disabled={!suggestions.active} onPress={() => { Haptics.selectionAsync(); editor.current?.review('accept') }} style={[styles.reviewButton, { backgroundColor: theme.fill, opacity: suggestions.active ? 1 : 0.4 }]} testID="doc-review-accept">
            <SymbolView name="checkmark" size={14} tintColor={theme.green} /><Text style={[styles.reviewButtonLabel, { color: theme.green }]}>Accept</Text>
          </AppPressable>
          <AppPressable accessibilityLabel="Review all suggestions" accessibilityRole="button" onPress={() => showAlert('All suggestions', `${suggestions.count} ${suggestions.count === 1 ? 'suggestion' : 'suggestions'} in this document.`, [
            { text: 'Accept All', onPress: () => editor.current?.review('acceptAll') },
            { text: 'Reject All', style: 'destructive', onPress: () => editor.current?.review('rejectAll') },
            { text: 'Cancel', style: 'cancel' },
          ])} style={[styles.reviewButton, { backgroundColor: theme.fill }]} testID="doc-review-all">
            <SymbolView name="checklist" size={14} tintColor={theme.blue} /><Text style={[styles.reviewButtonLabel, { color: theme.blue }]}>All…</Text>
          </AppPressable>
        </View>
      ) : null}
    </View>
  ) : null

  if (!filesEnabled) {
    return (
      <View style={[styles.flex, { backgroundColor: theme.background, paddingTop: Platform.OS === 'android' ? insets.top : 0, paddingLeft: Platform.OS === 'android' ? insets.left : 0, paddingRight: Platform.OS === 'android' ? insets.right : 0 }]}>
        {Platform.OS === 'android' ? <PageHeader title={title.replace(/\.(md|markdown|docx|xlsx|pptx)$/i, '')} onBack={() => navigation.goBack()} /> : null}
        <FilesTurnedOff />
      </View>
    )
  }

  return (
    <View style={[styles.flex, { backgroundColor: theme.isDark ? theme.background : theme.elevated, paddingTop: Platform.OS === 'android' && !presenting ? insets.top : 0, paddingLeft: Platform.OS === 'android' && !presenting ? insets.left : 0, paddingRight: Platform.OS === 'android' && !presenting ? insets.right : 0 }]}>
      {Platform.OS === 'android' && !presenting ? (
        <PageHeader
          title={title.replace(/\.(md|markdown|docx|xlsx|pptx)$/i, '')}
          onBack={() => navigation.goBack()}
          right={<View style={styles.androidActions}>
            <SyncIndicator status={status} />
            <MaterialIconButton icon="ellipsis" label="Document" onPress={showAndroidMenu} />
          </View>}
        />
      ) : null}
      {!presenting && banner}
      {state && !readOnlyFallback && <OfficeTop state={state} editor={editor} open={openPanel} />}
      {Platform.OS === 'android' ? <KeyboardAvoidingView behavior="padding" style={styles.flex}>{body}</KeyboardAvoidingView> : body}
      <FormattingBar
        formatting={editorState?.formatting ?? null}
        visible={formattingBarVisible}
        onCommand={(command) => editor.current?.toolbar(command)}
        onDismissKeyboard={() => editor.current?.dismissKeyboard()}
      />
      {state && !readOnlyFallback && !keyboardVisible && <OfficeBottom state={state} editor={editor} thumbnails={editorState?.thumbnails} open={openPanel} />}
      {state && panel && !readOnlyFallback && <OfficePanel {...panel} fileId={fileId} state={state} editor={editor} close={() => setPanel(undefined)} />}
      {state?.kind === 'document' && canEdit && reading && <AppPressable accessibilityLabel="Edit document" accessibilityRole="button"
        onPress={() => setReading(false)} style={[styles.floating, { backgroundColor: theme.blue, bottom: insets.bottom + reviewBarHeight + 16, right: 18 }]}>
        <SymbolView name="pencil" size={20} tintColor="#fff" /><Text style={styles.edit}>Edit</Text>
      </AppPressable>}
      {presenting && <AppPressable accessibilityRole="button" accessibilityLabel="End presentation" onPress={() => editor.current?.presentEnd()}
        style={[styles.floating, { backgroundColor: '#0009', top: insets.top + 8, left: insets.left + 12 }]}>
        <SymbolView name="xmark" size={18} tintColor="#fff" />
      </AppPressable>}
      {reviewBar}
      <FilesToastHost bottomOffset={reviewBarHeight} />
      {moving && node ? (
        <FolderPickerSheet
          namespace={namespace}
          mode="destination"
          title={`Move “${node.name}”`}
          confirmLabel="Move Here"
          initialFolderId={node.parentId}
          excludeIds={[node.id]}
          sourceFolderIds={[node.parentId]}
          onCancel={() => setMoving(false)}
          onConfirm={(destination) => {
            setMoving(false)
            void operations.move([node], destination).then(() => nodeQuery.refetch())
          }}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  floating: { position: 'absolute', borderRadius: 24, minHeight: 46, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6, elevation: 5, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } },
  edit: { fontSize: 16, fontWeight: '600', color: '#fff' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 },
  centerTitle: { fontSize: 20, fontWeight: '600', textAlign: 'center' },
  centerBody: { fontSize: 15, lineHeight: 21, textAlign: 'center' },
  fallback: { paddingHorizontal: 20, paddingTop: 12 },
  syncIndicator: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center' },
  androidActions: { flexDirection: 'row', alignItems: 'center' },
  peers: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  peer: { width: 14, height: 14, borderRadius: 7, borderWidth: 2, marginLeft: -4 },
  peerMore: { fontSize: 12, marginLeft: 4 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 12, marginTop: 8, marginBottom: 4, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 11 },
  bannerTitle: { fontSize: 15, fontWeight: '600' },
  bannerDetail: { fontSize: 14, lineHeight: 19 },
  bannerAction: { fontSize: 15, fontWeight: '600', paddingHorizontal: 4 },
  // Android: a banner action's own bounds reach 48 dp; the negative margins keep the banner's layout.
  bannerTarget: Platform.OS === 'android' ? { minHeight: 48, justifyContent: 'center', paddingVertical: 14, marginVertical: -14, paddingHorizontal: 4, marginHorizontal: -4, borderRadius: 24 } : {},
  reviewBar: { position: 'absolute', left: 12, right: 12, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 12, gap: 8, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 6 } },
  reviewHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reviewCount: { fontSize: 13, fontWeight: '500' },
  reviewNav: { flexDirection: 'row', gap: 18 },
  reviewDescription: { fontSize: 15, lineHeight: 20 },
  reviewActions: { flexDirection: 'row', gap: 8 },
  reviewButton: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 14, paddingVertical: 9 },
  reviewButtonLabel: { fontSize: 15, fontWeight: '600' },
})
