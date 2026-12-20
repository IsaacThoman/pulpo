import type { ComposerState } from '@pulpo/contracts'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from '@/i18n/useAppTranslation'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Ghost, Hourglass, Loader2, Save, SquarePen } from 'lucide-react'
import { useChat, type ResponseGenerationSelection } from '@/stores/chat'
import { chatById } from '@/lib/chat-index'
import { filterCodexModels, getCatalogModel, useCatalog } from '@/stores/catalog'
import { ModelSelector } from '@/components/chat/ModelSelector'
import { Composer, type ComposerMessageEdit } from '@/components/chat/Composer'
import { ExpiryCountdown } from '@/components/chat/ExpiryCountdown'
import { CalculatorSendContext } from '@/components/chat/calculator-send'
import { MessageList } from '@/components/chat/MessageList'
import { GenerationStatus } from '@/components/chat/GenerationStatus'
import { useCodePreview } from '@/stores/codePreview'

const CodePreviewPanel = lazy(() => import('@/components/chat/CodePreviewPanel').then((module) => ({ default: module.CodePreviewPanel })))

/** Registers this page as a code preview host without eagerly loading the preview sandbox bundle. */
function LazyCodePreviewPanel() {
  const hasPreview = useCodePreview((state) => Boolean(state.preview))
  useEffect(() => useCodePreview.getState().attachHost(), [])
  if (!hasPreview) return null
  return <Suspense fallback={null}><CodePreviewPanel manageHost={false} /></Suspense>
}
import { ModelIcon } from '@/components/ModelIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useSettings } from '@/stores/settings'
import { apiRequest } from '@/lib/api'
import { queryClient } from '@/lib/query-client'
import { resolveDefaultModelId } from '@/lib/default-model'
import { newChatLocationState, type NewChatLocationState } from '@/lib/new-chat-navigation'
import { modelSubtitle } from '@/lib/catalog-model'
import { DataRetentionBadge } from '@/components/chat/DataRetentionBadge'
import {
  resolveConfiguredChatExpirationPeriod,
  resolveChatLandingBadge,
  type ChatExpirationPeriod,
  type ChatLandingBadge,
} from '@/lib/chat-expiration'
import type { Message } from '@/lib/types'
import { useDesktopChrome } from '@/stores/desktopChrome'
import { useAuth } from '@/stores/auth'
import { isDesktopRuntime } from '@/lib/runtime'
import { ui } from '@/i18n/ui'
import { DesktopActionsTitleBarSlot, DesktopModelTitleBarSlot } from '@/components/desktop/DesktopSidebarTitleBar'
import { useDocumentTitle } from '@/lib/document-title'
import { usePublishChatTarget } from '@/features/side-panel/agent'

const DEFAULT_SUGGESTED_PROMPTS = [
  { id: '1', translationKey: 'chat.suggestedPrompts.build' },
  { id: '2', translationKey: 'chat.suggestedPrompts.cache' },
  { id: '3', translationKey: 'chat.suggestedPrompts.commit' },
  { id: '4', translationKey: 'chat.suggestedPrompts.models' },
] as const

type SuggestedPrompt = {
  id: string
  label?: string
  message?: string
  translationKey?: (typeof DEFAULT_SUGGESTED_PROMPTS)[number]['translationKey']
}

type SuggestedPromptConfig = {
  enabled: boolean
  count: number
  prompts: SuggestedPrompt[]
}

const DEFAULT_PROMPT_CONFIG: SuggestedPromptConfig = {
  enabled: true,
  count: 4,
  prompts: [...DEFAULT_SUGGESTED_PROMPTS],
}


function ChatHeaderActions({ children, desktop }: { children: ReactNode; desktop: boolean }) {
  return desktop ? <DesktopActionsTitleBarSlot>{children}</DesktopActionsTitleBarSlot> : children
}

function pickSuggestedPrompts(items: SuggestedPrompt[], count: number): SuggestedPrompt[] {
  if (count <= 0 || items.length === 0) return []
  const pool = [...items]
  const out: SuggestedPrompt[] = []
  const unique = Math.min(count, pool.length)
  for (let i = 0; i < unique; i++) {
    const j = Math.floor(Math.random() * pool.length)
    out.push(pool.splice(j, 1)[0]!)
  }
  while (out.length < count) {
    out.push(items[Math.floor(Math.random() * items.length)]!)
  }
  return out
}

function Placeholder({
  modelId,
  suggestions,
  onPick,
  badge,
  expirationPeriod,
}: {
  modelId: string
  suggestions: SuggestedPrompt[]
  onPick: (message: string) => void
  badge: ChatLandingBadge
  expirationPeriod: ChatExpirationPeriod | null
}) {
  const { t } = useTranslation()
  const model = getCatalogModel(modelId)
  return (
    <div className="flex h-full select-none flex-col items-center justify-center px-4">
      <div className="relative flex items-center gap-3">
        <div
          aria-hidden={badge?.kind !== 'temporary'}
          aria-label={t('chat.temporaryChatLabel')}
          data-visible={badge?.kind === 'temporary'}
          role="status"
          className="chat-landing-badge-transition absolute inset-x-0 bottom-full mb-3 flex items-center justify-center gap-1.5 px-2 text-center text-xs font-medium text-temporary-foreground"
        >
          <Ghost className="size-3.5" />
          {t('chat.temporary')}
        </div>
        <div
          aria-hidden={badge?.kind !== 'expiration'}
          aria-label={badge?.kind === 'expiration' && expirationPeriod ? t('chat.expirationBadgeLabel', { period: expirationPeriod }) : undefined}
          data-visible={badge?.kind === 'expiration'}
          role="status"
          className="chat-landing-badge-transition absolute inset-x-0 bottom-full mb-3 flex items-center justify-center gap-1.5 px-2 text-center text-xs font-medium text-expiring-foreground"
        >
          <Hourglass className="size-3.5" />
          {expirationPeriod ? t('chat.expiresIn', { period: expirationPeriod }) : null}
        </div>
        <ModelIcon model={model} className="size-12" boxed={false} />
        <h1 className="text-3xl font-semibold tracking-tight">{model.name}</h1>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5 text-sm text-muted-foreground">
        <p>{modelSubtitle(model)}</p>
        {model.dataRetention && <DataRetentionBadge tag={model.dataRetention} />}
      </div>
      {suggestions.length > 0 && (
        <div className="mt-8 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
          {suggestions.map((s, i) => (
            <button
              key={`${s.id}-${i}`}
              onClick={() => onPick(s.message ?? '')}
              className={cn(
                'cursor-pointer rounded-xl border bg-card px-4 py-3 text-left text-sm text-foreground/90 transition-colors hover:bg-accent',
                badge?.kind === 'temporary' && 'border-dashed !border-temporary-card-border bg-temporary-card hover:bg-temporary-card-hover',
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function ChatPage({ adminMode = false }: { adminMode?: boolean }) {
  const { t } = useTranslation()
  const { chatId: routeChatId } = useParams()
  const [params] = useSearchParams()
  const location = useLocation()
  const navigate = useNavigate()
  const activeTemporaryChatId = useChat((state) => state.activeTemporaryChatId)
  // Saving a temporary chat stops it being the active one before the route reaches /c/:id
  // (navigation renders as a transition), so keep showing it until the route changes.
  const [savedTemporaryChatId, setSavedTemporaryChatId] = useState<string | null>(null)
  // Bumped when the user leaves a temporary chat, so a save still in flight does not navigate back to it.
  const temporaryViewVersionRef = useRef(0)
  useEffect(() => {
    temporaryViewVersionRef.current += 1
    setSavedTemporaryChatId(null)
  }, [location.key])
  const chatId = routeChatId ?? activeTemporaryChatId ?? savedTemporaryChatId ?? undefined
  const chat = useChat(useShallow((state) => {
    const current = chatById(state.chats, chatId)
    return current ? {
      id: current.id, title: current.title, modelId: current.modelId,
      temporary: current.temporary, expired: current.expired, expiresAt: current.expiresAt,
      responding: current.messages.at(-1)?.role === 'assistant' && !current.messages.at(-1)?.done,
    } : null
  }))
  useDocumentTitle(adminMode ? null : chat?.title)
  const adminAccessRequiredChatId = useChat((state) => state.adminAccessRequiredChatId)
  const unavailableChatId = useChat((state) => state.unavailableChatId)
  const showPromptSuggestions = useSettings((s) => s.showPromptSuggestions)
  const chatWidth = useSettings((s) => s.chatWidth)
  const defaultModelId = useSettings((s) => s.defaultModelId)
  const automaticChatExpiration = useSettings((s) => s.automaticChatExpiration)
  const defaultNewChatAutoExpire = useSettings((s) => s.newChatAutoExpire)
  const [syncedAutoExpire, setSyncedAutoExpire] = useState<boolean | null>(null)
  const newChatAutoExpire = syncedAutoExpire ?? defaultNewChatAutoExpire
  const instanceReady = useAuth((s) => s.instanceReady)
  const userId = useAuth((s) => s.user?.id)
  const userRole = useAuth((s) => s.user?.role)
  const networkReady = !isDesktopRuntime() || instanceReady
  const codexEnabled = useAuth((state) => state.codexEnabled)
  const models = useCatalog((state) => state.models)
  const routeModelId = params.get('model')
  const navigationState = location.state as NewChatLocationState | null
  const carriedModelId = navigationState?.selectedModelId
  const temporaryComposerRef = useRef<{ toggle: () => Promise<void> } | null>(null)
  const suggestionComposerRef = useRef<{ submit: (message: string) => void } | null>(null)
  const focusComposerRef = useRef<{ focus: () => void } | null>(null)
  const generationControlRef = useRef<{ getSelection: () => ResponseGenerationSelection } | null>(null)
  const regenerateResponse = useCallback((messageId: string) => {
    const selection = generationControlRef.current?.getSelection()
    if (chatId && selection) useChat.getState().regenerate(chatId, messageId, selection)
  }, [chatId])
  const focusComposer = () => focusComposerRef.current?.focus()
  // Previews belong to the chat they were opened from.
  useEffect(() => () => useCodePreview.getState().close(), [chatId])
  const [temporary, setTemporary] = useState(() => Boolean(navigationState?.temporary))
  const [savingTemporary, setSavingTemporary] = useState(false)
  const [temporaryError, setTemporaryError] = useState<string | null>(null)
  const setDesktopTemporaryChat = useDesktopChrome((state) => state.setTemporaryChat)
  const [messageEdit, setMessageEdit] = useState<ComposerMessageEdit | null>(null)
  const [composerEditActive, setComposerEditActive] = useState(false)
  const isEmpty = !chat
  const { data: remotePromptConfig } = useQuery({
    queryKey: ['suggested-prompts'],
    queryFn: ({ signal }) => apiRequest<SuggestedPromptConfig>('/api/interface/suggested-prompts', { signal }),
    enabled: Boolean(networkReady && isEmpty && showPromptSuggestions),
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  }, queryClient)
  const promptConfig = remotePromptConfig ?? DEFAULT_PROMPT_CONFIG

  const chatModelId = chat?.modelId
  const shouldApplyDefaultRef = useRef(!chatId && !routeModelId && !carriedModelId)
  const handledResetRef = useRef<unknown>(null)
  const [modelId, setModelId] = useState(
    () => routeModelId ?? chatModelId ?? carriedModelId ?? resolveDefaultModelId(models, defaultModelId)
  )
  useEffect(() => {
    useChat.getState().setComposerModel(modelId)
  }, [modelId])
  useEffect(() => {
    if (chat || models.length === 0 || models.some((model) => model.id === modelId)) return
    setModelId(resolveDefaultModelId(models, defaultModelId))
  }, [chat, defaultModelId, modelId, models])
  useEffect(() => {
    if (chatModelId) {
      shouldApplyDefaultRef.current = false
      setModelId(chatModelId)
    } else if (routeModelId) {
      shouldApplyDefaultRef.current = false
      setModelId(routeModelId)
    } else if (carriedModelId) {
      shouldApplyDefaultRef.current = false
      setModelId(carriedModelId)
    }
  }, [carriedModelId, chatId, chatModelId, routeModelId])

  const resetDefaultToken = navigationState?.resetDefaultModel
  useEffect(() => {
    if (!resetDefaultToken || handledResetRef.current === resetDefaultToken) return
    handledResetRef.current = resetDefaultToken
    setTemporary(false)
    setTemporaryError(null)
    shouldApplyDefaultRef.current = true
    const next = resolveDefaultModelId(models, defaultModelId)
    if (next) setModelId(next)
  }, [defaultModelId, models, resetDefaultToken])

  // After the reset above, which turns temporary mode off. The request is then dropped from the
  // history entry, so going back or reloading does not start another temporary chat.
  useEffect(() => {
    if (!navigationState?.temporary) return
    setTemporary(true)
    setTemporaryError(null)
    navigate(`${location.pathname}${location.search}`, { replace: true, state: { ...navigationState, temporary: undefined } })
  }, [location.pathname, location.search, navigate, navigationState])

  useEffect(() => {
    if (chatId || routeModelId || !shouldApplyDefaultRef.current) return
    const next = resolveDefaultModelId(models, defaultModelId)
    if (next && next !== modelId) setModelId(next)
  }, [chatId, defaultModelId, modelId, models, routeModelId])

  useEffect(() => {
    if (!codexEnabled && modelId.startsWith('codex:')) {
      setModelId(resolveDefaultModelId(filterCodexModels(models, false), defaultModelId))
    }
  }, [codexEnabled, defaultModelId, modelId, models])

  const selectModel = (id: string) => {
    shouldApplyDefaultRef.current = false
    useChat.getState().setComposerModel(id)
    setModelId(id)
  }

  const applyComposerControls = (state: ComposerState) => {
    if (state.model && models.some((model) => model.id === state.model!.id)) selectModel(state.model.id)
    if (!chatId) { setSyncedAutoExpire(state.autoExpire) }
  }

  const [viewport, setViewport] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    setMessageEdit(null)
    setComposerEditActive(false)
  }, [chatId])

  const beginMessageEdit = useCallback((message: Message) => {
    setMessageEdit({
      messageId: message.id,
      content: message.content,
      attachments: message.attachments ?? [],
    })
  }, [])
  const openChat = useCallback((sourceChatId: string) => navigate(`/c/${sourceChatId}`), [navigate])

  const effectiveNewChatAutoExpire = automaticChatExpiration !== 'disabled' && newChatAutoExpire
  const suggestions = useMemo(
    () => (showPromptSuggestions && promptConfig.enabled ? pickSuggestedPrompts(promptConfig.prompts.map((prompt) => {
      if (!prompt.translationKey) return prompt
      const value = t(prompt.translationKey)
      return { ...prompt, label: value, message: value }
    }), promptConfig.count) : []),
    // Re-roll when opening a new empty chat
    // oxlint-disable-next-line react/exhaustive-deps -- chat identity intentionally re-rolls suggestions
    [chatId, isEmpty, promptConfig, showPromptSuggestions, t],
  )

  const sendSuggestion = useCallback((s: string) => {
    suggestionComposerRef.current?.submit(s)
  }, [])

  const handleTemporaryControl = async () => {
    setTemporaryError(null)
    if (!chat) {
      try { await temporaryComposerRef.current?.toggle() }
      catch (error) { setTemporaryError(error instanceof Error ? error.message : t('chat.temporarySaveError')) }
      return
    }
    if (!chat.temporary || chat.expired || savingTemporary) return
    const viewVersion = temporaryViewVersionRef.current
    setSavingTemporary(true)
    if (!routeChatId) setSavedTemporaryChatId(chat.id)
    try {
      await useChat.getState().persistTemporaryChat(chat.id)
      if (temporaryViewVersionRef.current !== viewVersion) {
        setSavedTemporaryChatId(null)
        return
      }
      setTemporary(false)
      if (!routeChatId) navigate(`/c/${chat.id}`)
    } catch (error) {
      setSavedTemporaryChatId(null)
      if (temporaryViewVersionRef.current !== viewVersion) return
      setTemporaryError(error instanceof Error ? error.message : t('chat.temporarySaveError'))
    } finally {
      setSavingTemporary(false)
    }
  }

  const startNewChat = (temporaryByDefault = false) => {
    if (chat?.temporary) {
      temporaryViewVersionRef.current += 1
      useChat.getState().abandonTemporaryChat(chat.id)
    }
    setTemporary(temporaryByDefault)
    setTemporaryError(null)
    setMessageEdit(null)
    setComposerEditActive(false)
    shouldApplyDefaultRef.current = false
    navigate('/', { state: newChatLocationState(true, modelId) })
  }

  // The page stays mounted across routes, so the new-chat toggle must not tint a saved chat.
  const temporaryMode = Boolean(chat?.temporary) || (temporary && !routeChatId)
  // Files beside the page add to this chat; temporary chats and admin views take no files.
  usePublishChatTarget(adminMode || temporaryMode || (routeChatId && !chat)
    ? null : chat ? { kind: 'chat', id: chat.id } : { kind: 'new' })
  const desktopSidebarVisible = useDesktopChrome((state) => state.desktopSidebarVisible)
  useEffect(() => {
    setDesktopTemporaryChat(temporaryMode)
    return () => setDesktopTemporaryChat(false)
  }, [setDesktopTemporaryChat, temporaryMode])
  const showTemporaryControl = !adminMode && (chat?.temporary || (!routeChatId && !chat))
  const expirationEnabled = chat ? chat.expiresAt !== null : effectiveNewChatAutoExpire
  const showExpirationControl = !temporaryMode && (chat
    ? automaticChatExpiration !== 'disabled' || chat.expiresAt !== null
    : !routeChatId && automaticChatExpiration !== 'disabled')
  const expirationPeriodLabel = resolveConfiguredChatExpirationPeriod(automaticChatExpiration)
  const landingBadge = resolveChatLandingBadge(temporaryMode, effectiveNewChatAutoExpire, automaticChatExpiration)
  const toggleExpiration = () => {
    if (chat) {
      useChat.getState().setChatAutoExpiration(chat.id, !expirationEnabled)
      return
    }
    setSyncedAutoExpire(!expirationEnabled)
  }
  // Leaving a loaded saved chat that disappears (e.g. trashed from the sidebar, Files, or another
  // device) lands on a new chat instead of an unavailable-chat screen.
  const loadedRouteChatIdRef = useRef<string | null>(null)
  const chatRemoved = !adminMode && Boolean(userId && routeChatId) && !chat && loadedRouteChatIdRef.current === routeChatId
  useEffect(() => {
    if (!adminMode && userId && routeChatId && chat && !chat.temporary) {
      loadedRouteChatIdRef.current = routeChatId
    } else if (!userId || !routeChatId || loadedRouteChatIdRef.current !== routeChatId) {
      loadedRouteChatIdRef.current = null
    }
  }, [adminMode, chat, routeChatId, userId])
  useEffect(() => {
    if (!chatRemoved) return
    navigate('/', { replace: true, state: newChatLocationState(false, null) })
  }, [chatRemoved, navigate])

  if (routeChatId && !chat && !adminMode) {
    if (chatRemoved) return null
    if (userRole === 'admin' && adminAccessRequiredChatId === routeChatId) {
      return <div className="grid h-full place-items-center p-6"><div className="max-w-md space-y-3 text-center"><h2 className="text-lg font-semibold">{ui('Chat is not in your account')}</h2><p className="text-sm text-muted-foreground">{ui('If this is a user chat, open the administrator access gate.')}</p><button className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground" onClick={() => navigate(`/admin/chats/${routeChatId}`)}>{ui('Open with admin access')}</button></div></div>
    }
    return <div role="status" className="grid h-full place-items-center text-sm text-muted-foreground">
      {unavailableChatId === routeChatId ? ui('Unable to load this chat.') : t('common.loading')}
    </div>
  }

  return (
    <div className="flex h-full min-w-0">
      <div className="chat-page-surface flex h-full min-w-0 flex-1 flex-col" data-desktop-temporary-chat={temporaryMode ? 'true' : undefined}>
        {/* header */}
        <header className="chat-header relative z-20 flex h-12 min-w-0 shrink-0 items-center gap-1 px-3">
          {chat && <h1 className="sr-only">{chat.title || t('chat.newChat')}</h1>}
          {desktopSidebarVisible ? (
            <DesktopModelTitleBarSlot>
              <ModelSelector value={modelId} onChange={selectModel} onSelectClose={focusComposer} />
            </DesktopModelTitleBarSlot>
          ) : (
            <ModelSelector value={modelId} onChange={selectModel} onSelectClose={focusComposer} />
          )}
          <div className="flex-1" />
          <ChatHeaderActions desktop={desktopSidebarVisible}>
            {showExpirationControl && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label={ui('Chat expiry')}
                  aria-pressed={expirationEnabled}
                  onClick={toggleExpiration}
                >
                  <Hourglass className={cn('size-4', expirationEnabled && 'text-teal-500 dark:text-teal-400')} />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {expirationEnabled
                  ? chat?.expiresAt
                    ? <>{t('chat.disableExpiry')} <ExpiryCountdown expiresAt={chat.expiresAt} /></>
                    : t('chat.disableChatExpiry')
                  : expirationPeriodLabel ? t('chat.expireChatIn', { period: expirationPeriodLabel }) : t('chat.enableChatExpiry')}
              </TooltipContent>
            </Tooltip>
            )}
            {showTemporaryControl && (chat?.temporary ? (
            <div className="flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label={t('chat.saveChat')}
                    onClick={() => void handleTemporaryControl()}
                    disabled={savingTemporary || Boolean(chat.expired)}
                  >
                    {savingTemporary
                      ? <Loader2 className="size-4 animate-spin" />
                      : <Save className="size-4 text-primary" />}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{chat.expired ? t('chat.temporaryExpired') : t('chat.saveChat')}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                    aria-label={t('chat.newTemporaryChat')}
                    onClick={() => startNewChat(true)}
                  >
                    <SquarePen className="size-4 text-primary" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{t('chat.newTemporaryChat')}</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label={temporaryMode ? t('chat.disableTemporary') : t('chat.enableTemporary')}
                  onClick={() => void handleTemporaryControl()}
                  data-active={temporaryMode}
                >
                  <Ghost className={cn('size-4', temporaryMode && 'text-temporary-toggle')} />
                </button>
              </TooltipTrigger>
              <TooltipContent>{temporaryMode ? t('chat.disableTemporary') : t('chat.enableTemporary')}</TooltipContent>
            </Tooltip>
            ))}
            {!adminMode && chat && !chat.temporary && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  className="flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label={t('chat.newChat')}
                  onClick={() => startNewChat()}
                >
                  <SquarePen className="size-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent>{t('chat.newChat')}</TooltipContent>
            </Tooltip>
            )}
          </ChatHeaderActions>
        </header>
        <GenerationStatus chatId={chat?.id ?? null} />

        {temporaryError && (
          <div role="alert" className="mx-auto w-full max-w-5xl px-4 pb-2 text-sm text-destructive">
            {temporaryError}
          </div>
        )}

        {/* body */}
        {isEmpty ? (
          <>
            <div className="min-h-0 flex-1">
              <Placeholder
                modelId={modelId}
                suggestions={suggestions}
                onPick={sendSuggestion}
                badge={landingBadge}
                expirationPeriod={expirationPeriodLabel}
              />
            </div>
            <div
              className={cn(
                'mx-auto w-full shrink-0 px-4 pb-4',
                chatWidth === 'narrow' ? 'max-w-5xl' : 'max-w-[min(100%,90rem)]'
              )}
            >
              <Composer syncEnabled={!adminMode} onSyncControls={applyComposerControls} key="new" temporaryControlRef={temporaryComposerRef} suggestionControlRef={suggestionComposerRef} focusControlRef={focusComposerRef} onTemporaryChange={setTemporary} chatId={null} modelId={modelId} onSelectModel={selectModel} temporary={temporaryMode} autoExpire={effectiveNewChatAutoExpire} canReferenceFiles={!adminMode} />
            </div>
          </>
        ) : (
          <>
            <ScrollArea className="-mt-12 min-h-0 flex-1" viewportRef={setViewport}>
              <div
                className={cn(
                  'mx-auto w-full min-w-0 px-4',
                  chatWidth === 'narrow' ? 'max-w-5xl' : 'max-w-[min(100%,90rem)]'
                )}
              >
                <CalculatorSendContext.Provider value={chat.expired || composerEditActive || messageEdit || chat.responding ? null : sendSuggestion}>
                  {viewport && <MessageList
                    viewport={viewport}
                    chat={chat}
                    onRegenerate={regenerateResponse}
                    onEditUserMessage={beginMessageEdit}
                    onOpenChat={openChat}
                    composerEditActive={composerEditActive || Boolean(messageEdit)}
                  />}
                </CalculatorSendContext.Provider>
              </div>
            </ScrollArea>
            <div
              className={cn(
                'mx-auto w-full shrink-0 px-4 pb-4',
                chatWidth === 'narrow' ? 'max-w-5xl' : 'max-w-[min(100%,90rem)]'
              )}
            >
              {chat.expired ? (
                <div role="status" className="rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive"> {ui("This temporary chat has expired and cannot be recovered. Its existing transcript is available only until you leave this page.")} </div>
              ) : (
                <Composer
                  suggestionControlRef={suggestionComposerRef}
                  generationControlRef={generationControlRef}
                  focusControlRef={focusComposerRef}
                  syncEnabled={!adminMode}
                  onSyncControls={applyComposerControls}
                  key={`${chat.temporary ? "temporary:" : ""}${chat.id}`}
                  chatId={chat.id}
                  modelId={modelId}
                  onSelectModel={selectModel}
                  canReferenceFiles={!adminMode && !chat.temporary}
                  temporary={chat.temporary}
                  autoExpire={Boolean(chat.expiresAt)}
                  messageEdit={messageEdit}
                  onMessageEditComplete={() => setMessageEdit(null)}
                  onEditStateChange={setComposerEditActive}
                />
              )}
            </div>
          </>
        )}
      </div>
      <LazyCodePreviewPanel />
    </div>
  )
}
