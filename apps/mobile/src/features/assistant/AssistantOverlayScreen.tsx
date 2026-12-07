import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import * as Haptics from 'expo-haptics'
import { router } from 'expo-router'
import {
  ArrowUp,
  Bookmark,
  Check,
  ExternalLink,
  Mic,
  MicOff,
  MonitorSmartphone,
  RotateCcw,
  Settings,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react-native'
import { deviceTimeZone } from '@pulpo/client-core'
import {
  findCostLimitItem,
  findPhoneConfirmationItems,
  isPhoneTool,
  PHONE_TOOL_CAPABILITY,
  truncateChatTitle,
  type PhonePlatform,
  type ResponseSnapshot,
} from '@pulpo/contracts'
import { apiRequest, mobileApi } from '../../api/client'
import { cacheNamespace } from '../../data/database'
import {
  subscribeToChat,
  subscribeToResponse,
  useRealtimeStore,
} from '../../providers/realtimeStore'
import { usePreferencesStore } from '../../store/preferences'
import { useSessionStore } from '../../store/session'
import { useAppTheme } from '../../theme'
import type { ServerChat } from '../../types'
import { usePrototypeStore } from '../../mockup5/src/store/prototypeStore'
import {
  cancelResponse,
  continuePastCostLimit,
  persistChat,
  uploadAttachment,
} from '../chat/api'
import { toolActivityPresentation } from '../chat/toolActivityPresentation'
import { useDictation } from '../chat/useDictation'
import { readAloud, speechPlayback } from '../speech/playback'
import {
  beginPhoneSession,
  buildPhoneSelection,
  capabilityIcon,
  enabledCapabilities,
  endPhoneSession,
  PHONE_CAPABILITY_META,
  PhoneConfirmationCard,
  phoneToolLabel,
  resolveAssistantChatOptions,
  usePhoneToolsStore,
} from '../phone-tools'
import { getPulpoAssistantBridge, type AssistContext } from './nativeBridge'

export interface AssistantOverlayScreenProps {
  source?: string
  onOpenInApp?: (chatId: string) => void
  onOpenSettings?: () => void
  onDismiss?: () => void
  platformOverride?: PhonePlatform
}

interface OverlayTurn {
  id: string
  responseId: string
  userText: string
  voiceTriggered: boolean
}

interface ToolPillItem {
  id: string
  tool: string
  status: string
  arguments?: unknown
}

function formatUsdMicros(micros: number): string {
  return `$${(micros / 1_000_000).toFixed(2)}`
}

interface OverlayModelInfo {
  id: string
  enabled?: boolean
  agentEnabled?: boolean
}

function detectPlatform(override?: PhonePlatform): PhonePlatform {
  if (override) return override
  return Platform.OS === 'ios' ? 'ios' : 'android'
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part) => {
    if (typeof part === 'string') return part
    const obj = part as { text?: string; content?: string; refusal?: string } | null
    return obj?.text ?? obj?.content ?? obj?.refusal ?? ''
  }).join('')
}

function extractAssistantText(output: readonly unknown[] | undefined): string {
  if (!output?.length) return ''
  return output.flatMap((item) => {
    const obj = item as { type?: string; content?: unknown } | null
    return obj?.type === 'message' ? [extractTextFromContent(obj.content)] : []
  }).filter(Boolean).join('\n\n')
}

function extractToolPills(output: readonly unknown[] | undefined): ToolPillItem[] {
  if (!output?.length) return []
  return output.flatMap((item, index) => {
    const obj = item as {
      type?: string
      id?: string
      tool?: string
      status?: string
      arguments?: unknown
    } | null
    if (obj?.type !== 'pulpo_tool' || typeof obj.tool !== 'string') return []
    return [{
      id: obj.id ?? `tool-${index}`,
      tool: obj.tool,
      status: obj.status ?? 'running',
      arguments: obj.arguments,
    }]
  })
}

function formatScreenContextPrompt(query: string, context: AssistContext, screenshotAttached: boolean): string {
  const sourceLabel = context.title || context.packageName || 'Current screen'
  const lines = [`[Screen context from ${sourceLabel}]`]
  if (context.text?.trim()) {
    lines.push(context.text.trim().slice(0, 8_000))
  }
  if (screenshotAttached) {
    lines.push('A screenshot of the screen is attached to this message.')
  }
  lines.push('[/Screen context]', '', query)
  return lines.join('\n')
}

async function uploadAssistScreenshot(screenshotPath: string, chatId: string | null): Promise<string | null> {
  try {
    const uri = screenshotPath.startsWith('file://') ? screenshotPath : `file://${screenshotPath}`
    let sizeBytes = 1
    try {
      const file = new File(uri)
      if (!file.exists || file.size <= 0) return null
      sizeBytes = file.size
    } catch {
      // Fall back to direct upload if expo-file-system File stat is mocked/unavailable.
    }
    const uploaded = await uploadAttachment(
      {
        localId: Crypto.randomUUID(),
        name: 'screen.jpg',
        mimeType: 'image/jpeg',
        sizeBytes,
        uri,
        state: 'local',
      },
      chatId,
    )
    return uploaded.id
  } catch {
    return null
  }
}

export function AssistantOverlayScreen({
  source,
  onOpenInApp,
  onOpenSettings,
  onDismiss,
  platformOverride,
}: AssistantOverlayScreenProps) {
  const theme = useAppTheme()
  const platform = detectPlatform(platformOverride)

  const sessionStatus = useSessionStore((state) => state.status)
  const user = useSessionStore((state) => state.user)
  const instanceUrl = useSessionStore((state) => state.instanceUrl)

  const settings = usePhoneToolsStore((state) => state.settings)
  const phoneNamespace = usePhoneToolsStore((state) => state.namespace)
  const hydratePhoneTools = usePhoneToolsStore((state) => state.hydrate)

  const automaticChatExpiration = usePreferencesStore((state) => state.automaticChatExpiration)
  const newChatAutoExpire = usePreferencesStore((state) => state.newChatAutoExpire)
  const defaultModelId = usePreferencesStore((state) => state.defaultModelId)
  const dictationEnabled = useSessionStore((state) => state.config?.capabilities.dictation ?? true)

  const storeModels = usePrototypeStore((state) => state.models)
  const storePhoneToolsAccess = usePrototypeStore((state) => state.phoneToolsAccess)
  const snapshots = useRealtimeStore((state) => state.snapshots)
  const speechState = useSyncExternalStore(speechPlayback.subscribe, speechPlayback.getSnapshot)

  const [catalogModels, setCatalogModels] = useState<OverlayModelInfo[]>([])
  const [catalogPhoneToolsAccess, setCatalogPhoneToolsAccess] = useState<boolean | null>(null)
  const [continuingCostLimitIds, setContinuingCostLimitIds] = useState<Record<string, boolean>>({})
  const [inputText, setInputText] = useState('')
  const [turns, setTurns] = useState<OverlayTurn[]>([])
  const [chatId, setChatId] = useState<string | null>(null)
  const [chatIsTemporary, setChatIsTemporary] = useState(false)
  const [chatSaved, setChatSaved] = useState(false)
  const [savingChat, setSavingChat] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [listening, setListening] = useState(false)
  const [speechHint, setSpeechHint] = useState<string | null>(null)
  const [assistContext, setAssistContext] = useState<AssistContext | null>(null)
  const [includeScreenContext, setIncludeScreenContext] = useState(false)

  const phoneSessionIdRef = useRef<string | null>(null)
  const chatUnsubRef = useRef<(() => void) | null>(null)
  const responseUnsubsRef = useRef<Array<() => void>>([])
  const spokenResponseIdsRef = useRef<Set<string>>(new Set())
  const latestTranscriptRef = useRef('')
  const autoListenAttemptedRef = useRef(false)
  const scrollRef = useRef<ScrollView>(null)

  const entranceAnim = useRef(new Animated.Value(0)).current
  const pulseAnim = useRef(new Animated.Value(1)).current

  const isAuthenticated = sessionStatus === 'authenticated' && Boolean(user)
  const activeNamespace = user ? cacheNamespace(instanceUrl, user.id) : null

  // Entrance animation
  useEffect(() => {
    Animated.timing(entranceAnim, {
      toValue: 1,
      duration: 220,
      useNativeDriver: true,
    }).start()
  }, [entranceAnim])

  // Pulsing mic indicator while listening
  useEffect(() => {
    if (!listening) {
      pulseAnim.setValue(1)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.12, duration: 550, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 550, useNativeDriver: true }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [listening, pulseAnim])

  // Hydrate phone-tools settings for the signed-in account if not already hydrated
  useEffect(() => {
    if (activeNamespace && phoneNamespace !== activeNamespace) {
      void hydratePhoneTools(activeNamespace)
    }
  }, [activeNamespace, hydratePhoneTools, phoneNamespace])

  // Cold-launch catalog lookup if prototype store hasn't loaded models/capabilities yet
  useEffect(() => {
    if (!isAuthenticated || storeModels.length > 0) return
    let cancelled = false
    void mobileApi.models()
      .then((catalog) => {
        if (cancelled) return
        setCatalogPhoneToolsAccess(catalog.phoneToolsAccess ?? true)
        setCatalogModels(catalog.data.map((model) => ({
          id: model.id,
          enabled: true,
          agentEnabled: model.agentEnabled,
        })))
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [isAuthenticated, storeModels.length])

  const serverPhoneToolsAccess = storeModels.length > 0
    ? storePhoneToolsAccess
    : (catalogPhoneToolsAccess ?? true)

  const availableModels: OverlayModelInfo[] = storeModels.length > 0 ? storeModels : catalogModels

  // Check pending opt-in screen assist context
  useEffect(() => {
    if (!isAuthenticated) return
    let cancelled = false
    void getPulpoAssistantBridge().getPendingAssistContext()
      .then((context) => {
        if (!cancelled && context && (context.text?.trim() || context.screenshotPath)) {
          setAssistContext(context)
          setIncludeScreenContext(false)
        }
      })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [isAuthenticated])

  // Cleanup active phone session, speech, and realtime subscriptions on unmount
  useEffect(() => {
    return () => {
      if (phoneSessionIdRef.current) {
        endPhoneSession(phoneSessionIdRef.current)
        phoneSessionIdRef.current = null
      }
      chatUnsubRef.current?.()
      chatUnsubRef.current = null
      for (const unsub of responseUnsubsRef.current) unsub()
      responseUnsubsRef.current = []
      void getPulpoAssistantBridge().stopNativeSpeechRecognition()
      speechPlayback.stop()
    }
  }, [])

  const activeCapabilities = useMemo(
    () => enabledCapabilities(settings, platform),
    [platform, settings],
  )

  const pluginsSummary = useMemo(() => {
    if (activeCapabilities.length === 0) return 'No phone plugins'
    return activeCapabilities
      .slice(0, 3)
      .map((cap) => PHONE_CAPABILITY_META[cap].shortLabel)
      .join(' · ')
      + (activeCapabilities.length > 3 ? ` +${activeCapabilities.length - 3}` : '')
  }, [activeCapabilities])

  const resolvedModel = useMemo<OverlayModelInfo | null>(() => {
    const wantsPhoneTools = serverPhoneToolsAccess && activeCapabilities.length > 0
    const firstAgentModel = availableModels.find((m) => m.enabled !== false && m.agentEnabled)
    const firstEnabledModel = availableModels.find((m) => m.enabled !== false)

    if (settings.assistantModelId) {
      if (availableModels.length === 0) {
        return { id: settings.assistantModelId, agentEnabled: true }
      }
      const explicit = availableModels.find((m) => m.id === settings.assistantModelId && m.enabled !== false)
      if (explicit) return explicit
    }

    if (defaultModelId) {
      if (availableModels.length === 0) {
        return { id: defaultModelId, agentEnabled: true }
      }
      const defaultModel = availableModels.find((m) => m.id === defaultModelId && m.enabled !== false)
      if (defaultModel) {
        // When following the current chat model and phone tools are enabled, prefer an
        // agent-capable model so phone tools work instead of failing admission.
        if (wantsPhoneTools && defaultModel.agentEnabled === false && firstAgentModel) {
          return firstAgentModel
        }
        return defaultModel
      }
    }

    return firstAgentModel ?? firstEnabledModel ?? null
  }, [activeCapabilities.length, availableModels, defaultModelId, serverPhoneToolsAccess, settings.assistantModelId])

  const resolvedModelId = resolvedModel?.id ?? null
  const modelSupportsPhoneTools = resolvedModel?.agentEnabled !== false

  const submitQuery = useCallback(async (rawText: string, voiceTriggered: boolean) => {
    const trimmed = rawText.trim()
    if (!trimmed || submitting || !isAuthenticated) return

    const modelId = resolvedModelId
    if (!modelId) {
      setErrorMessage('No model is available yet. Open Pulpo to choose a model.')
      return
    }

    speechPlayback.stop()
    setErrorMessage(null)
    setSpeechHint(null)
    setSubmitting(true)
    setInputText('')
    latestTranscriptRef.current = ''

    const shouldAttachScreen = Boolean(assistContext && includeScreenContext)
    const activeContext = shouldAttachScreen ? assistContext : null
    const existingChatId = chatId
    const attachmentIds: string[] = []
    if (activeContext?.screenshotPath) {
      const uploadedId = await uploadAssistScreenshot(activeContext.screenshotPath, existingChatId)
      if (uploadedId) attachmentIds.push(uploadedId)
    }
    const promptContent = activeContext
      ? formatScreenContextPrompt(trimmed, activeContext, attachmentIds.length > 0)
      : trimmed

    if (shouldAttachScreen) {
      setAssistContext(null)
      setIncludeScreenContext(false)
      void getPulpoAssistantBridge().clearPendingAssistContext()
    }

    const sessionId = phoneSessionIdRef.current ?? Crypto.randomUUID()
    phoneSessionIdRef.current = sessionId
    const phoneSelection = serverPhoneToolsAccess && modelSupportsPhoneTools
      ? buildPhoneSelection(settings, platform, {
          sessionId,
          assistantMode: true,
          voiceReply: voiceTriggered && settings.assistantAutoSpeak,
        })
      : null
    if (phoneSelection) {
      beginPhoneSession(phoneSelection)
    }

    const responseId = Crypto.randomUUID()
    const targetChatId = existingChatId ?? Crypto.randomUUID()
    const parentResponseId = turns.length > 0 ? turns[turns.length - 1]!.responseId : null

    const queuedSnapshot: ResponseSnapshot = {
      responseId,
      status: 'queued',
      sequence: 0,
      output: [],
      usage: null,
      error: null,
      updatedAt: new Date().toISOString(),
    }
    useRealtimeStore.getState().receiveSnapshot(queuedSnapshot)

    setTurns((prev) => [
      ...prev,
      {
        id: responseId,
        responseId,
        userText: trimmed,
        voiceTriggered,
      },
    ])

    try {
      if (!existingChatId) {
        const chatOptions = resolveAssistantChatOptions({
          mode: settings.assistantChatMode,
          automaticChatExpiration,
          defaultNewChatAutoExpire: newChatAutoExpire,
        })
        const result = await apiRequest<{ chat: ServerChat; response: ResponseSnapshot }>(
          '/api/chats/start',
          {
            method: 'POST',
            idempotencyKey: responseId,
            body: {
              chat: {
                clientId: targetChatId,
                modelId,
                title: truncateChatTitle(trimmed) || 'Assistant',
                temporary: chatOptions.temporary,
                autoExpire: chatOptions.autoExpire,
              },
              response: {
                timeZone: deviceTimeZone(),
                clientId: responseId,
                parentResponseId: null,
                input: promptContent,
                modelId,
                presetSelections: {},
                attachmentIds,
                agentMode: false,
                ...(phoneSelection ? { phone: phoneSelection } : {}),
                ...(voiceTriggered ? { usedDictation: true } : {}),
              },
            },
          },
        )
        const resolvedChatId = result.chat?.id ?? targetChatId
        setChatId(resolvedChatId)
        setChatIsTemporary(Boolean(result.chat?.temporary ?? chatOptions.temporary))
        setChatSaved(false)
        useRealtimeStore.getState().receiveSnapshot(result.response)
        chatUnsubRef.current?.()
        chatUnsubRef.current = subscribeToChat(resolvedChatId)
        responseUnsubsRef.current.push(subscribeToResponse(result.response.responseId, result.response.sequence))
      } else {
        const result = await apiRequest<{ response: ResponseSnapshot }>(
          `/api/chats/${encodeURIComponent(existingChatId)}/responses`,
          {
            method: 'POST',
            idempotencyKey: responseId,
            body: {
              timeZone: deviceTimeZone(),
              clientId: responseId,
              parentResponseId,
              input: promptContent,
              modelId,
              presetSelections: {},
              attachmentIds,
              agentMode: false,
              ...(phoneSelection ? { phone: phoneSelection } : {}),
              ...(voiceTriggered ? { usedDictation: true } : {}),
            },
          },
        )
        useRealtimeStore.getState().receiveSnapshot(result.response)
        responseUnsubsRef.current.push(subscribeToResponse(result.response.responseId, result.response.sequence))
      }
    } catch (error) {
      useRealtimeStore.getState().removeSnapshot(responseId)
      setTurns((prev) => prev.filter((turn) => turn.responseId !== responseId))
      setInputText(trimmed)
      setErrorMessage(error instanceof Error ? error.message : 'Could not send request to Pulpo.')
    } finally {
      setSubmitting(false)
    }
  }, [
    assistContext,
    automaticChatExpiration,
    chatId,
    includeScreenContext,
    isAuthenticated,
    modelSupportsPhoneTools,
    newChatAutoExpire,
    platform,
    resolvedModelId,
    serverPhoneToolsAccess,
    settings,
    submitting,
    turns,
  ])

  const submitQueryRef = useRef(submitQuery)
  submitQueryRef.current = submitQuery

  // Fallback Pulpo dictation (used on iOS or when native speech recognition isn't available)
  const dictation = useDictation({
    identity: 'assistant-overlay',
    enabled: isAuthenticated && dictationEnabled,
    canStart: !submitting,
    read: () => ({ text: inputText, selection: { start: inputText.length, end: inputText.length } }),
    apply: (value) => {
      setInputText(value)
      if (value.trim()) {
        void submitQueryRef.current(value, true)
      }
    },
  })

  // Native Android SpeechRecognizer listeners
  useEffect(() => {
    if (!isAuthenticated) return
    const bridge = getPulpoAssistantBridge()
    const subPartial = bridge.addSpeechPartialListener((event) => {
      if (event.text) {
        latestTranscriptRef.current = event.text
        setInputText(event.text)
      }
    })
    const subResult = bridge.addSpeechResultListener((event) => {
      if (event.text) {
        latestTranscriptRef.current = event.text
        setInputText(event.text)
      }
    })
    const subError = bridge.addSpeechErrorListener((event) => {
      setListening(false)
      setSpeechHint(event.message || 'Could not hear clearly. Tap the mic to try again.')
    })
    const subEnd = bridge.addSpeechEndListener(() => {
      setListening(false)
      const finalQuery = latestTranscriptRef.current.trim()
      if (finalQuery) {
        latestTranscriptRef.current = ''
        void submitQueryRef.current(finalQuery, true)
      }
    })
    return () => {
      subPartial.remove()
      subResult.remove()
      subError.remove()
      subEnd.remove()
    }
  }, [isAuthenticated])

  const startListening = useCallback(async () => {
    if (!isAuthenticated || submitting) return
    speechPlayback.stop()
    setSpeechHint(null)
    setErrorMessage(null)
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
    const bridge = getPulpoAssistantBridge()
    if (platform === 'android' && bridge.isAvailable()) {
      latestTranscriptRef.current = ''
      const started = await bridge.startNativeSpeechRecognition()
      if (started) {
        setListening(true)
        return
      }
    }
    if (dictationEnabled) {
      dictation.start()
    } else {
      setSpeechHint('Voice input is unavailable. Type your request below.')
    }
  }, [dictation, dictationEnabled, isAuthenticated, platform, submitting])

  const stopListening = useCallback(async () => {
    if (listening) {
      setListening(false)
      await getPulpoAssistantBridge().stopNativeSpeechRecognition()
      const current = latestTranscriptRef.current.trim()
      if (current) {
        latestTranscriptRef.current = ''
        void submitQueryRef.current(current, true)
      }
      return
    }
    if (dictation.busy) {
      dictation.stop()
    }
  }, [dictation, listening])

  // Auto-listen on open when configured
  useEffect(() => {
    if (!isAuthenticated || autoListenAttemptedRef.current) return
    if (!settings.assistantAutoListen) return
    autoListenAttemptedRef.current = true
    if (platform === 'android' && getPulpoAssistantBridge().isAvailable()) {
      void startListening()
    }
  }, [isAuthenticated, platform, settings.assistantAutoListen, startListening])

  // Auto-speak completed voice-triggered replies
  useEffect(() => {
    if (!settings.assistantAutoSpeak || turns.length === 0) return
    const latest = turns[turns.length - 1]!
    if (!latest.voiceTriggered) return
    if (spokenResponseIdsRef.current.has(latest.responseId)) return
    const snapshot = snapshots[latest.responseId]
    if (!snapshot || snapshot.status !== 'completed') return
    const text = extractAssistantText(snapshot.output).trim()
    if (!text) return
    spokenResponseIdsRef.current.add(latest.responseId)
    void readAloud(`assistant:${latest.responseId}`, text).catch(() => undefined)
  }, [settings.assistantAutoSpeak, snapshots, turns])

  const handleDismiss = useCallback(() => {
    speechPlayback.stop()
    void getPulpoAssistantBridge().stopNativeSpeechRecognition()
    if (onDismiss) {
      onDismiss()
      return
    }
    void getPulpoAssistantBridge().dismissAssistantOverlay()
    if (router.canGoBack()) {
      router.back()
    } else {
      router.replace('/')
    }
  }, [onDismiss])

  const handleOpenSettings = useCallback(() => {
    if (onOpenSettings) {
      onOpenSettings()
      return
    }
    void getPulpoAssistantBridge().dismissAssistantOverlay()
    router.replace('/?openSettings=assistant')
  }, [onOpenSettings])

  const handleOpenInApp = useCallback(() => {
    if (!chatId) return
    speechPlayback.stop()
    if (onOpenInApp) {
      onOpenInApp(chatId)
      return
    }
    void getPulpoAssistantBridge().dismissAssistantOverlay()
    router.replace(`/?chatId=${encodeURIComponent(chatId)}`)
  }, [chatId, onOpenInApp])

  const handleSaveChat = useCallback(async () => {
    if (!chatId || !chatIsTemporary || savingChat) return
    setSavingChat(true)
    setErrorMessage(null)
    try {
      await persistChat(chatId)
      setChatIsTemporary(false)
      setChatSaved(true)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Couldn’t save this chat.')
    } finally {
      setSavingChat(false)
    }
  }, [chatId, chatIsTemporary, savingChat])

  const handleNewConversation = useCallback(() => {
    speechPlayback.stop()
    if (phoneSessionIdRef.current) {
      endPhoneSession(phoneSessionIdRef.current)
      phoneSessionIdRef.current = null
    }
    chatUnsubRef.current?.()
    chatUnsubRef.current = null
    for (const unsub of responseUnsubsRef.current) unsub()
    responseUnsubsRef.current = []
    setTurns([])
    setChatId(null)
    setChatIsTemporary(false)
    setChatSaved(false)
    setInputText('')
    setErrorMessage(null)
    setSpeechHint(null)
  }, [])

  const isVoiceActive = listening || dictation.busy
  const isSpeaking = speechState.phase === 'loading' || speechState.phase === 'playing'

  const sheetTranslateY = entranceAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [44, 0],
  })

  return (
    <View style={styles.root}>
      {/* Translucent Scrim */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Dismiss assistant overlay"
        onPress={handleDismiss}
        style={styles.scrim}
      />

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardWrap}
      >
        <Animated.View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.elevated,
              borderColor: theme.separator,
              opacity: entranceAnim,
              transform: [{ translateY: sheetTranslateY }],
            },
          ]}
        >
          {/* Drag handle */}
          <View style={styles.handleRow}>
            <View style={[styles.handle, { backgroundColor: theme.tertiary }]} />
          </View>

          {/* Header */}
          <View style={[styles.header, { borderBottomColor: theme.separator }]}>
            <View style={styles.headerLeft}>
              <View style={[styles.badgeIcon, { backgroundColor: theme.fillStrong }]}>
                <Sparkles color={theme.blue} size={17} />
              </View>
              <View style={styles.headerTitleCol}>
                <Text accessibilityRole="header" style={[styles.headerTitle, { color: theme.text }]}>
                  Pulpo Assistant
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Active phone plugins"
                  onPress={handleOpenSettings}
                  style={[styles.pluginsChip, { backgroundColor: theme.fill }]}
                >
                  <Text numberOfLines={1} style={[styles.pluginsChipText, { color: theme.secondary }]}>
                    {pluginsSummary}
                  </Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.headerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Assistant settings"
                onPress={handleOpenSettings}
                style={({ pressed }) => [
                  styles.headerIconButton,
                  { backgroundColor: theme.fill, opacity: pressed ? 0.75 : 1 },
                ]}
              >
                <Settings color={theme.text} size={18} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close assistant"
                onPress={handleDismiss}
                style={({ pressed }) => [
                  styles.headerIconButton,
                  { backgroundColor: theme.fill, opacity: pressed ? 0.75 : 1 },
                ]}
              >
                <X color={theme.text} size={18} />
              </Pressable>
            </View>
          </View>

          {!isAuthenticated ? (
            <View style={styles.signedOutBox}>
              <Sparkles color={theme.blue} size={28} />
              <Text style={[styles.signedOutTitle, { color: theme.text }]}>
                Sign in to use Pulpo Assistant
              </Text>
              <Text style={[styles.signedOutDetail, { color: theme.secondary }]}>
                Open Pulpo and sign in to your account to ask questions and use your phone plugins.
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open Pulpo to sign in"
                onPress={() => {
                  void getPulpoAssistantBridge().dismissAssistantOverlay()
                  if (onDismiss) onDismiss()
                  else router.replace('/')
                }}
                style={({ pressed }) => [
                  styles.signedOutButton,
                  { backgroundColor: theme.blue, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Text style={[styles.signedOutButtonText, { color: theme.accentText }]}>
                  Open Pulpo to sign in
                </Text>
              </Pressable>
            </View>
          ) : (
            <>
              {/* Opt-in "Ask about this screen" banner */}
              {assistContext ? (
                <View
                  style={[
                    styles.screenContextBar,
                    {
                      backgroundColor: theme.fill,
                      borderColor: includeScreenContext ? theme.blue : theme.separator,
                    },
                  ]}
                >
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: includeScreenContext }}
                    accessibilityLabel="Ask about this screen"
                    onPress={() => setIncludeScreenContext((prev) => !prev)}
                    style={styles.screenContextToggle}
                  >
                    <MonitorSmartphone
                      color={includeScreenContext ? theme.blue : theme.secondary}
                      size={16}
                    />
                    <View style={styles.screenContextTextCol}>
                      <Text style={[styles.screenContextTitle, { color: theme.text }]}>
                        Ask about this screen
                      </Text>
                      <Text numberOfLines={1} style={[styles.screenContextSource, { color: theme.secondary }]}>
                        {includeScreenContext
                          ? `Including ${assistContext.title || assistContext.packageName || 'screen text'}`
                          : `Optional · ${assistContext.title || assistContext.packageName || 'Current screen'}`}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.checkBox,
                        {
                          borderColor: includeScreenContext ? theme.blue : theme.tertiary,
                          backgroundColor: includeScreenContext ? theme.blue : 'transparent',
                        },
                      ]}
                    >
                      {includeScreenContext ? <Check color={theme.accentText} size={12} /> : null}
                    </View>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Dismiss screen context"
                    onPress={() => {
                      setAssistContext(null)
                      setIncludeScreenContext(false)
                      void getPulpoAssistantBridge().clearPendingAssistContext()
                    }}
                    style={styles.clearContextButton}
                  >
                    <X color={theme.secondary} size={15} />
                  </Pressable>
                </View>
              ) : null}

              {/* Live Transcript / Response Area */}
              <ScrollView
                ref={scrollRef}
                style={styles.transcript}
                contentContainerStyle={styles.transcriptContent}
                keyboardShouldPersistTaps="handled"
                onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
              >
                {turns.length === 0 ? (
                  <View style={styles.emptyPrompt}>
                    <Text style={[styles.emptyHeading, { color: theme.text }]}>
                      {isVoiceActive
                        ? 'Listening…'
                        : source === 'voice'
                          ? 'How can I help?'
                          : 'Ask Pulpo anything'}
                    </Text>
                    <Text style={[styles.emptySub, { color: theme.secondary }]}>
                      {activeCapabilities.length > 0
                        ? 'Set timers, check your calendar, search contacts, or ask any question.'
                        : 'Enable phone plugins in Assistant settings to control timers, calendar, and more.'}
                    </Text>
                  </View>
                ) : (
                  turns.map((turn) => {
                    const snapshot = snapshots[turn.responseId]
                    const toolPills = extractToolPills(snapshot?.output)
                    const confirmations = findPhoneConfirmationItems(snapshot?.output)
                    const costLimit = findCostLimitItem(snapshot?.output)
                    const replyText = extractAssistantText(snapshot?.output)
                    const isStreaming = !snapshot || snapshot.status === 'queued' || snapshot.status === 'in_progress'
                    const awaitingCostLimit = Boolean(costLimit?.status === 'awaiting_confirmation' && isStreaming)
                    const costLimitContinuing = Boolean(continuingCostLimitIds[turn.responseId])
                    const errorObj = snapshot?.error as { message?: string } | null | undefined

                    return (
                      <View key={turn.id} style={styles.turnBlock}>
                        {/* User bubble */}
                        <View style={[styles.userBubble, { backgroundColor: theme.fillStrong }]}>
                          <Text style={[styles.userBubbleText, { color: theme.text }]}>
                            {turn.userText}
                          </Text>
                        </View>

                        {/* Live Tool Activity Pills */}
                        {toolPills.length > 0 ? (
                          <View style={styles.toolPillsRow}>
                            {toolPills.map((pill) => {
                              const running = pill.status !== 'completed' && pill.status !== 'error'
                              const Icon = isPhoneTool(pill.tool)
                                ? capabilityIcon(PHONE_TOOL_CAPABILITY[pill.tool])
                                : toolActivityPresentation(pill.tool, pill.arguments).icon
                              const label = isPhoneTool(pill.tool)
                                ? phoneToolLabel(pill.tool)
                                : toolActivityPresentation(pill.tool, pill.arguments).label
                              return (
                                <View
                                  key={pill.id}
                                  style={[
                                    styles.toolPill,
                                    {
                                      backgroundColor: theme.fill,
                                      borderColor: theme.separator,
                                    },
                                  ]}
                                >
                                  <Icon color={running ? theme.blue : theme.green} size={13} />
                                  <Text style={[styles.toolPillText, { color: theme.text }]}>
                                    {label}
                                  </Text>
                                </View>
                              )
                            })}
                          </View>
                        ) : null}

                        {/* Inline Phone Confirmation Cards */}
                        {confirmations.map((confirmation) => (
                          <PhoneConfirmationCard
                            key={confirmation.id}
                            responseId={turn.responseId}
                            item={confirmation}
                          />
                        ))}

                        {/* Agent Cost Limit Pause Card */}
                        {awaitingCostLimit && costLimit ? (
                          <View
                            style={[
                              styles.costLimitCard,
                              {
                                backgroundColor: theme.fill,
                                borderColor: theme.separator,
                              },
                            ]}
                          >
                            <Text style={[styles.costLimitTitle, { color: theme.text }]}>
                              Paused at {formatUsdMicros(costLimit.limit_micros)} cost limit
                            </Text>
                            <Text style={[styles.costLimitSubtitle, { color: theme.secondary }]}>
                              Spent {formatUsdMicros(costLimit.cost_micros)} so far. Continue for another{' '}
                              {formatUsdMicros(costLimit.threshold_micros)}?
                            </Text>
                            <View style={styles.costLimitActions}>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Cancel response"
                                onPress={() => {
                                  void cancelResponse(turn.responseId).catch((error) => {
                                    setErrorMessage(error instanceof Error ? error.message : 'Could not cancel response.')
                                  })
                                }}
                                style={[styles.costLimitSecondaryBtn, { borderColor: theme.separator }]}
                              >
                                <Text style={[styles.costLimitBtnText, { color: theme.text }]}>
                                  Cancel
                                </Text>
                              </Pressable>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel="Continue past cost limit"
                                disabled={costLimitContinuing}
                                onPress={() => {
                                  setContinuingCostLimitIds((prev) => ({ ...prev, [turn.responseId]: true }))
                                  void continuePastCostLimit(turn.responseId)
                                    .then((updated) => {
                                      if (updated?.responseId) {
                                        useRealtimeStore.getState().receiveSnapshot(updated)
                                      }
                                    })
                                    .catch((error) => {
                                      setErrorMessage(error instanceof Error ? error.message : 'Could not continue response.')
                                    })
                                    .finally(() => {
                                      setContinuingCostLimitIds((prev) => ({ ...prev, [turn.responseId]: false }))
                                    })
                                }}
                                style={[styles.costLimitPrimaryBtn, { backgroundColor: theme.blue }]}
                              >
                                <Text style={[styles.costLimitBtnText, { color: '#ffffff' }]}>
                                  {costLimitContinuing ? 'Continuing…' : 'Continue'}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : null}

                        {/* Streaming / Completed Assistant Reply */}
                        {replyText ? (
                          <View style={styles.assistantReplyBlock}>
                            <Text selectable style={[styles.assistantReplyText, { color: theme.text }]}>
                              {replyText}
                            </Text>
                          </View>
                        ) : isStreaming && confirmations.length === 0 && !awaitingCostLimit ? (
                          <View style={styles.thinkingRow}>
                            <ActivityIndicator size="small" color={theme.blue} />
                            <Text style={[styles.thinkingText, { color: theme.secondary }]}>
                              Thinking…
                            </Text>
                          </View>
                        ) : null}

                        {snapshot?.status === 'failed' ? (
                          <Text style={[styles.errorText, { color: theme.red }]}>
                            {errorObj?.message || 'The assistant ran into an error.'}
                          </Text>
                        ) : null}
                      </View>
                    )
                  })
                )}

                {isSpeaking ? (
                  <View
                    style={[
                      styles.speakingBar,
                      { backgroundColor: theme.fill, borderColor: theme.separator },
                    ]}
                  >
                    <Volume2 color={theme.blue} size={16} />
                    <Text style={[styles.speakingText, { color: theme.text }]}>
                      {speechState.phase === 'loading' ? 'Preparing audio…' : 'Speaking reply…'}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Stop speaking"
                      onPress={() => speechPlayback.stop()}
                      style={[styles.stopSpeakingButton, { backgroundColor: theme.fillStrong }]}
                    >
                      <Square color={theme.text} size={11} />
                      <Text style={[styles.stopSpeakingText, { color: theme.text }]}>Stop</Text>
                    </Pressable>
                  </View>
                ) : null}

                {errorMessage ? (
                  <Text accessibilityRole="alert" style={[styles.errorText, { color: theme.red }]}>
                    {errorMessage}
                  </Text>
                ) : null}
                {speechHint ? (
                  <Text style={[styles.hintText, { color: theme.secondary }]}>
                    {speechHint}
                  </Text>
                ) : null}
              </ScrollView>

              {/* Action Footer once a chat/reply starts */}
              {chatId || turns.length > 0 ? (
                <View style={[styles.actionFooter, { borderTopColor: theme.separator }]}>
                  {chatId ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Open in Pulpo"
                      onPress={handleOpenInApp}
                      style={({ pressed }) => [
                        styles.footerChip,
                        { backgroundColor: theme.fillStrong, opacity: pressed ? 0.75 : 1 },
                      ]}
                    >
                      <ExternalLink color={theme.text} size={14} />
                      <Text style={[styles.footerChipText, { color: theme.text }]}>
                        Open in Pulpo
                      </Text>
                    </Pressable>
                  ) : null}

                  {chatId && chatIsTemporary && !chatSaved ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Save chat"
                      disabled={savingChat}
                      onPress={() => void handleSaveChat()}
                      style={({ pressed }) => [
                        styles.footerChip,
                        { backgroundColor: theme.fillStrong, opacity: savingChat ? 0.6 : pressed ? 0.75 : 1 },
                      ]}
                    >
                      <Bookmark color={theme.blue} size={14} />
                      <Text style={[styles.footerChipText, { color: theme.blue }]}>
                        {savingChat ? 'Saving…' : 'Save chat'}
                      </Text>
                    </Pressable>
                  ) : chatSaved ? (
                    <View style={[styles.footerChip, { backgroundColor: theme.fill }]}>
                      <Check color={theme.green} size={14} />
                      <Text style={[styles.footerChipText, { color: theme.green }]}>
                        Saved
                      </Text>
                    </View>
                  ) : null}

                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="New assistant query"
                    onPress={handleNewConversation}
                    style={({ pressed }) => [
                      styles.footerChip,
                      { backgroundColor: theme.fill, opacity: pressed ? 0.75 : 1 },
                    ]}
                  >
                    <RotateCcw color={theme.secondary} size={14} />
                    <Text style={[styles.footerChipText, { color: theme.secondary }]}>
                      New
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {/* Bottom Input Dock */}
              <View style={[styles.inputDock, { borderTopColor: theme.separator }]}>
                <View
                  style={[
                    styles.inputPill,
                    { backgroundColor: theme.fill, borderColor: theme.separator },
                  ]}
                >
                  <TextInput
                    accessibilityLabel="Ask Pulpo"
                    placeholder={isVoiceActive ? 'Listening…' : 'Ask Pulpo anything…'}
                    placeholderTextColor={theme.secondary}
                    value={inputText}
                    onChangeText={setInputText}
                    onSubmitEditing={() => void submitQuery(inputText, false)}
                    returnKeyType="send"
                    style={[styles.textInput, { color: theme.text }]}
                  />
                  {inputText.trim().length > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Send message"
                      disabled={submitting}
                      onPress={() => void submitQuery(inputText, false)}
                      style={({ pressed }) => [
                        styles.sendButton,
                        { backgroundColor: theme.blue, opacity: submitting ? 0.6 : pressed ? 0.8 : 1 },
                      ]}
                    >
                      <ArrowUp color={theme.accentText} size={18} />
                    </Pressable>
                  ) : null}
                </View>

                <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={isVoiceActive ? 'Stop listening' : 'Start voice input'}
                    onPress={() => {
                      if (isVoiceActive) void stopListening()
                      else void startListening()
                    }}
                    style={({ pressed }) => [
                      styles.micButton,
                      {
                        backgroundColor: isVoiceActive ? theme.red : theme.blue,
                        opacity: pressed ? 0.85 : 1,
                      },
                    ]}
                  >
                    {isVoiceActive ? (
                      <MicOff color={theme.accentText} size={22} />
                    ) : (
                      <Mic color={theme.accentText} size={22} />
                    )}
                  </Pressable>
                </Animated.View>
              </View>
            </>
          )}
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  scrim: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.48)',
  },
  keyboardWrap: {
    justifyContent: 'flex-end',
    maxHeight: '88%',
  },
  sheet: {
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    minHeight: 320,
    maxHeight: '100%',
  },
  handleRow: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 4,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    opacity: 0.55,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    paddingTop: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  badgeIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleCol: {
    flex: 1,
    gap: 3,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  pluginsChip: {
    alignSelf: 'flex-start',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  pluginsChipText: {
    fontSize: 11,
    fontWeight: '600',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerIconButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  signedOutBox: {
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingVertical: 32,
    gap: 10,
  },
  signedOutTitle: {
    fontSize: 17,
    fontWeight: '600',
    textAlign: 'center',
  },
  signedOutDetail: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
  signedOutButton: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 22,
  },
  signedOutButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  screenContextBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginTop: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 8,
    gap: 6,
  },
  screenContextToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  screenContextTextCol: {
    flex: 1,
    gap: 1,
  },
  screenContextTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  screenContextSource: {
    fontSize: 11,
  },
  checkBox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearContextButton: {
    padding: 6,
  },
  transcript: {
    maxHeight: 380,
  },
  transcriptContent: {
    padding: 16,
    gap: 14,
  },
  emptyPrompt: {
    paddingVertical: 20,
    alignItems: 'center',
    gap: 6,
  },
  emptyHeading: {
    fontSize: 20,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    maxWidth: 300,
  },
  turnBlock: {
    gap: 10,
  },
  userBubble: {
    alignSelf: 'flex-end',
    maxWidth: '86%',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 18,
  },
  userBubbleText: {
    fontSize: 15,
    lineHeight: 21,
  },
  toolPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  toolPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  toolPillText: {
    fontSize: 12,
    fontWeight: '500',
  },
  costLimitCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 6,
  },
  costLimitTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  costLimitSubtitle: {
    fontSize: 12,
    lineHeight: 17,
  },
  costLimitActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 4,
  },
  costLimitSecondaryBtn: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  costLimitPrimaryBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
  },
  costLimitBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  assistantReplyBlock: {
    paddingVertical: 2,
  },
  assistantReplyText: {
    fontSize: 15,
    lineHeight: 22,
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  thinkingText: {
    fontSize: 13,
  },
  speakingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  speakingText: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
  },
  stopSpeakingButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  stopSpeakingText: {
    fontSize: 12,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 13,
    lineHeight: 18,
  },
  hintText: {
    fontSize: 12,
    lineHeight: 17,
  },
  actionFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  footerChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  inputDock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 18,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inputPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 16,
    paddingRight: 6,
    minHeight: 48,
    gap: 6,
  },
  textInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 10,
  },
  sendButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  micButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
