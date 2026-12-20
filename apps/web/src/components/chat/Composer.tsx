import { AttachmentWindow } from './AttachmentWindow'
import { attachmentBatchRequiresAgent } from '@/lib/attachments'
import { localComposerDraftId, mergePendingAttachments } from '@pulpo/client-core'
import { ShelvedDrafts } from './ShelvedDrafts'
import { ComposerTray } from './ComposerTray'
import { ModelWarningBanner } from './ModelWarningBanner'
import { webShelf, shelfDraftAttachments } from '@/lib/local-first/shelf'
import type { ShelfAttachment } from '@pulpo/client-core'
import { useComposerSync } from './use-composer-sync'
import { useComposerToolbarFit } from './use-composer-toolbar-fit'
import { useFollowStartedChat } from './use-follow-started-chat'
import { useMenuTriggerFocus } from './use-menu-trigger-focus'
import { appendToDraft, registerComposerFocus, registerComposerInsert } from './composer-focus'
import { webComposerSync } from '@/lib/local-first/composer-sync'
import { FILE_SCOPE_ROOT, MAX_MESSAGE_ATTACHMENTS, type ComposerState, type ComputerSelection, type FileNode, type FileReference } from '@pulpo/contracts'
import { lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Ref, type DragEvent as ReactDragEvent } from 'react'
import { useTranslation } from '@/i18n/useAppTranslation'
import { useNavigate } from 'react-router-dom'
import {
  Archive,
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
  CornerDownRight,
  FolderPlus,
  ImagePlus,
  Loader2,
  Mic,
  Paperclip,
  Pencil,
  Plus,
  Square,
  Trash2,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useChat, type ResponseGenerationSelection } from '@/stores/chat'
import { chatById, lastUnfinishedAssistantId, messageById } from '@/lib/chat-index'
import { useShallow } from 'zustand/react/shallow'
import { useSettings } from '@/stores/settings'
import { chatOptionsFor, resolveSelections, useModelConfig } from '@/stores/modelConfig'
import { getCatalogModel, useCatalog } from '@/stores/catalog'
import { PresetIcon } from '@/components/chat/PresetIcon'
import { AgentMenu } from '@/components/chat/AgentMenu'
import { useComputerControls } from '@/features/computer/use-computer-controls'
import { PendingAttachmentChip } from '@/components/chat/AttachmentImage'
import { cn } from '@/lib/utils'
import { downloadAttachment } from '@/lib/local-first/attachment-cache'
import {
  collectImageFiles,
  collectUploadFiles,
  isSupportedImageMime,
  nonImageAttachmentRestriction,
} from '@/lib/attachments'
import { useAuth } from '@/stores/auth'
import { shouldSubmitComposerKey } from '@/components/chat/composer-keyboard'
import { composerPrimaryAction } from '@/components/chat/composer-queue'
import { canSubmitComposerDraft } from '@/components/chat/composer-upload-policy'
import type { Attachment } from '@/lib/types'
import { useUploadOutbox, type UploadRecord } from '@/stores/upload-outbox'
import { useWorkspaceScreenOffered } from '@/features/workspace-screen/offered'
import { FileReferenceCard } from '@/features/files/FileReferenceCard'

const FileScopePicker = lazy(() => import('@/features/files/FileScope').then((module) => ({ default: module.FileScopePicker })))
const FilesAccessDialog = lazy(() => import('@/features/files/FileScope').then((module) => ({ default: module.FilesAccessDialog })))
const WorkspaceScreenDialog = lazy(() => import('@/features/workspace-screen/WorkspaceScreenDialog').then((module) => ({ default: module.WorkspaceScreenDialog })))
import { addComposerReferences, composerMessageText, composerReferences, referencePreviewText, removeComposerReference, withComposerReferences } from '@pulpo/client-core/files'
import { takePendingReferences, usePendingReferences } from '@/features/side-panel/agent'
import { fetchFileNode, fileNodeQueryKey } from '@/features/files/api'
import { queryClient } from '@/lib/query-client'
import { insertDictationText } from '@/lib/dictation'
import { useDictationRecorder } from '@/components/chat/use-dictation-recorder'
import { DictationBar } from '@/components/chat/DictationBar'
import { isDesktopRuntime } from '@/lib/runtime'
import { ui, uit } from '@/i18n/ui'
import {
  deleteComposerDraft,
  loadComposerDraft,
  rememberRuntimeComposerDraft,
  runtimeComposerDraft,
  saveComposerDraft,
  type PersistedComposerDraft,
  type PersistedDraftAttachment,
} from '@/lib/local-first/composer-drafts'

export interface ComposerMessageEdit {
  messageId: string
  content: string
  attachments: Attachment[]
}

const EMPTY_QUEUE: never[] = []

function persistedDraftAttachments(
  attachmentIds: string[],
  uploads: Record<string, UploadRecord>,
): PersistedDraftAttachment[] {
  return attachmentIds.map((id) => uploads[id]).filter((item): item is UploadRecord => Boolean(item)).map((item) => ({
    localId: item.localId,
    serverId: item.id,
    name: item.name,
    size: item.size,
    mimeType: item.mimeType,
    status: item.status,
    error: item.error,
    file: item.status === 'ready' ? undefined : item.file,
  }))
}

function downloadComposerAttachment(attachment: UploadRecord): void {
  if (attachment.file) {
    const url = URL.createObjectURL(attachment.file)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = attachment.file.name
    anchor.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
    return
  }
  const userId = useAuth.getState().user?.id
  if (userId && attachment.id) void downloadAttachment(userId, {
    id: attachment.id,
    originalName: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.size,
  }, useSettings.getState().localAttachmentCacheMb)
}

function referenceOf(node: Pick<FileNode, 'id' | 'name' | 'kind'>): FileReference {
  return { id: node.id, name: node.name, folder: node.kind === 'folder' }
}

export function Composer({
  chatId,
  modelId,
  centered,
  onSyncControls,
  syncEnabled = true,
  temporary = false,
  autoExpire = false,
  messageEdit = null,
  onMessageEditComplete,
  onEditStateChange,
  temporaryControlRef,
  suggestionControlRef,
  focusControlRef,
  generationControlRef,
  onTemporaryChange,
  onSelectModel,
  canReferenceFiles = false,
}: {
  chatId: string | null
  modelId: string
  centered?: boolean
  syncEnabled?: boolean
  onSyncControls?: (state: ComposerState) => void
  temporary?: boolean
  autoExpire?: boolean
  messageEdit?: ComposerMessageEdit | null
  onMessageEditComplete?: (result: 'saved' | 'cancelled') => void
  onEditStateChange?: (active: boolean) => void
  temporaryControlRef?: Ref<{ toggle: () => Promise<void> }>
  suggestionControlRef?: Ref<{ submit: (message: string) => void }>
  focusControlRef?: Ref<{ focus: () => void }>
  generationControlRef?: Ref<{ getSelection: () => ResponseGenerationSelection }>
  onTemporaryChange?: (temporary: boolean) => void
  /** Selects another model, e.g. from a model warning link. */
  onSelectModel?: (modelId: string) => void
  /** Lets the message mention Files items, which the agent may then use in the chat. */
  canReferenceFiles?: boolean
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const userId = useAuth((s) => s.user?.id)
  const shelf = userId ? webShelf(userId) : null
  const shelfRows = useSyncExternalStore(shelf?.subscribe ?? EMPTY_SUBSCRIBE, shelf?.getSnapshot ?? EMPTY_SHELF_SNAPSHOT)
  const [shelfBusy, setShelfBusy] = useState(false)
  const shelfBusyRef = useRef(false)
  const shelfMounted = useRef(true)
  const [shelfCollapsed, setShelfCollapsed] = useState(false)
  const [shelfError, setShelfError] = useState<string | null>(null)
  const [attachmentSelectionError, setAttachmentSelectionError] = useState<string | null>(null)
  const showShelf = !chatId && !temporary && Boolean(shelf) && !messageEdit
  const activeShelf = useRef(shelf)
  activeShelf.current = showShelf ? shelf : null
  useEffect(() => { shelfMounted.current = true; return () => { shelfMounted.current = false } }, [])
  useEffect(() => { if (showShelf && shelf) void shelf.hydrate().then(() => shelf.sync()).catch(() => undefined) }, [shelf, showShelf])
  const draftId = localComposerDraftId(chatId, temporary)
  const [handoffBusy, setHandoffBusy] = useState(false)
  const handoffBusyRef = useRef(false)
  const draftOwnershipRef = useRef(draftId)
  const handoffIdentity = useRef('')
  handoffIdentity.current = `${userId ?? 'local'}\u0000${draftId}`
  // The composer is keyed by chat. Capture its starting draft once: consulting
  // the mutable cache on every render can restart hydration after a remote
  // clear, before the debounced disk save has removed the old draft.
  const [initialRuntimeDraft] = useState(() => userId ? runtimeComposerDraft(userId, draftId) : null)
  const [value, setValue] = useState(initialRuntimeDraft?.content ?? '')
  const [attachmentIds, setAttachmentIds] = useState<string[]>(initialRuntimeDraft?.attachmentIds ?? [])
  const [draftHydrated, setDraftHydrated] = useState(Boolean(initialRuntimeDraft))
  const [dragging, setDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [queueError, setQueueError] = useState<string | null>(null)
  const [queueCollapsed, setQueueCollapsed] = useState(false)
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null)
  const [queueDragId, setQueueDragId] = useState<string | null>(null)
  const [queueDrop, setQueueDrop] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const focusComposer = useCallback(() => ref.current?.focus({ preventScroll: true }), [])
  const presetMenuFocus = useMenuTriggerFocus(focusComposer)
  useImperativeHandle(focusControlRef, () => ({ focus: focusComposer }), [focusComposer])
  useEffect(() => registerComposerFocus(focusComposer), [focusComposer])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const valueRef = useRef(value)
  const attachmentIdsRef = useRef(attachmentIds)
  const uploadsRef = useRef<Record<string, UploadRecord>>({})
  const preservedDraftRef = useRef<{ value: string; attachmentIds: string[] } | null>(null)
  // Whether dictation inserted text into the current draft (analytics only).
  // Client-local: not persisted or synced with the draft.
  const usedDictationRef = useRef(false)
  const preservedUsedDictationRef = useRef(false)
  useEffect(() => {
    // Erasing the whole draft discards any dictated text with it.
    if (!value.trim()) usedDictationRef.current = false
  }, [value])
  const activeRecoveryIdRef = useRef<string | null>(null)
  const activeMessageEditIdRef = useRef<string | null>(null)
  const queueDragIdRef = useRef<string | null>(null)
  const composerToolbarRef = useRef<HTMLDivElement>(null)
  const dictationToolbarRef = useRef<HTMLDivElement>(null)
  const dictation = useDictationRecorder((text) => {
    const textarea = ref.current
    // The textarea shows the typed text; the draft's references come after it.
    const start = textarea?.selectionStart ?? composerReferences(valueRef.current).text.length
    const end = textarea?.selectionEnd ?? start
    setValue((current) => {
      const inserted = insertDictationText(current, text, start, end)
      usedDictationRef.current = true
      requestAnimationFrame(() => {
        autosize()
        ref.current?.focus()
        ref.current?.setSelectionRange(inserted.cursor, inserted.cursor)
      })
      return inserted.value
    })
  })
  const { phase: dictationState, stream: dictationStream, startedAt: dictationStartedAt, error: dictationError, stop: stopDictation } = dictation
  valueRef.current = value
  attachmentIdsRef.current = attachmentIds
  const { text: draftText, references } = composerReferences(value)

  const streamingResponseId = useChat((s) => {
    if (!chatId) return null
    const chat = chatById(s.chats, chatId)
    if (!chat) return null
    for (let i = 0; i < s.streamingIds.length; i += 1) {
      const id = s.streamingIds[i]!
      const mappedChat = s.responseChatIds[id]
      if (mappedChat && mappedChat !== chatId) continue
      const message = messageById(chat.messages, id)
      if (message && message.role === 'assistant' && !message.done) return id
    }
    return lastUnfinishedAssistantId(chat.messages)
  })
  const stopStreaming = useChat((s) => s.stopStreaming)
  const queuedMessages = useChat((s) => chatId
    ? chatById(s.chats, chatId)?.queuedMessages ?? EMPTY_QUEUE
    : EMPTY_QUEUE)
  const updateQueuedMessage = useChat((s) => s.updateQueuedMessage)
  const reorderQueuedMessage = useChat((s) => s.reorderQueuedMessage)
  const deleteQueuedMessage = useChat((s) => s.deleteQueuedMessage)
  const editUserMessage = useChat((s) => s.editUserMessage)
  const editingExisting = Boolean(messageEdit || editingQueueId)
  const watchedUploadIds = useMemo(() => {
    const ids = new Set<string>(attachmentIds)
    const preservedIds = preservedDraftRef.current?.attachmentIds
    if (preservedIds) {
      for (let i = 0; i < preservedIds.length; i += 1) ids.add(preservedIds[i]!)
    }
    for (let i = 0; i < queuedMessages.length; i += 1) {
      const messageAttachments = queuedMessages[i]!.attachments
      for (let j = 0; j < messageAttachments.length; j += 1) {
        const localUploadId = messageAttachments[j]!.localUploadId
        if (localUploadId) ids.add(localUploadId)
      }
    }
    return [...ids]
    // editingExisting triggers recomputation when preservedDraftRef changes on edit begin/end.
    // oxlint-disable-next-line react/exhaustive-deps -- preservedDraftRef is paired with editingExisting
  }, [attachmentIds, editingExisting, queuedMessages])
  const uploads = useUploadOutbox(useShallow((s) => {
    const scoped: Record<string, UploadRecord> = {}
    for (let i = 0; i < watchedUploadIds.length; i += 1) {
      const id = watchedUploadIds[i]!
      const record = s.uploads[id]
      if (record) scoped[id] = record
    }
    return scoped
  }))
  const addUploadFiles = useUploadOutbox((s) => s.addFiles)
  const addExistingAttachments = useUploadOutbox((s) => s.addExistingAttachments)
  const restoreDraftAttachments = useUploadOutbox((s) => s.restoreDraftAttachments)
  const removeUpload = useUploadOutbox((s) => s.removeUpload)
  const releaseDraftUploads = useUploadOutbox((s) => s.releaseDraftUploads)
  const consumeUploads = useUploadOutbox((s) => s.consumeUploads)
  const stageSubmission = useUploadOutbox((s) => s.stageSubmission)
  const resumeSubmission = useUploadOutbox((s) => s.resumeSubmission)
  const retryUpload = useUploadOutbox((s) => s.retryUpload)
  const returnSubmissionToComposer = useUploadOutbox((s) => s.returnSubmissionToComposer)
  const discardSubmission = useUploadOutbox((s) => s.discardSubmission)
  const preserveComposerDraft = useUploadOutbox((s) => s.preserveComposerDraft)
  const takePreservedComposerDraft = useUploadOutbox((s) => s.takePreservedComposerDraft)
  const recovery = useUploadOutbox((s) => chatId
    ? s.submissions.find((submission) => submission.chatId === chatId && submission.status === 'recovery') ?? null
    : null)
  const overrides = useModelConfig((s) => s.overrides)
  const generation = useSettings((s) => s.generation)
  const sendWithEnter = useSettings((s) => s.sendWithEnter)
  // Starting a chat remounts the composer. Seed its controls from the submitted
  // turn (including uploads still waiting in the outbox), before draft sync opens
  // the new chat's independent slot. An existing synced draft still takes priority.
  const [initialControls] = useState(() => {
    if (!chatId) return undefined
    return useUploadOutbox.getState().submissions.findLast((item) => item.chatId === chatId && item.modelId === modelId)
      ?? chatById(useChat.getState().chats, chatId)?.messages.findLast((message) => message.role === 'assistant' && message.modelId === modelId)
  })
  const [draftPresets, setDraftPresets] = useState<Record<string, Record<string, string>>>(() => (
    initialControls?.presetSelections ? { [modelId]: initialControls.presetSelections } : {}
  ))
  const setPresetChoice = (id: string, preset: string, choice: string) => {
    setDraftPresets((current) => ({ ...current, [id]: { ...generation[id], ...current[id], [preset]: choice } }))
    // Explicit choices in the regular new-chat composer become model defaults,
    // even when shared drafts are disabled or unavailable. Existing chats and
    // temporary drafts retain their independent controls.
    if (!chatId && !temporary) useSettings.getState().setPresetChoice(id, preset, choice)
  }
  const defaultAgentMode = useSettings((s) => s.agentModes[modelId] ?? true)
  const [draftAgentMode, setDraftAgentMode] = useState<boolean | null>(initialControls?.agentMode ?? null)
  const agentModeEnabled = draftAgentMode ?? defaultAgentMode
  const setAgentMode = (_id: string, enabled: boolean) => setDraftAgentMode(enabled)
  const agentAvailable = useCatalog((s) => s.agentAvailable)
  const catalogModels = useCatalog((s) => s.models)
  const catalogModel = useMemo(
    () => catalogModels.find((candidate) => candidate.id === modelId) ?? getCatalogModel(modelId),
    [catalogModels, modelId],
  )
  const agentCapable = Boolean(catalogModel.agentEnabled)
  const canUseAgent = agentAvailable && agentCapable
  const dictationEnabled = useAuth((s) => s.dictationEnabled)
  const filesEnabled = useAuth((s) => s.filesEnabled)
  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const canScopeFiles = filesEnabled && canReferenceFiles && !temporary
  const [filesAccessOpen, setFilesAccessOpen] = useState(false)
  const screenOffered = useWorkspaceScreenOffered()
  const [screenOpen, setScreenOpen] = useState(false)
  const chatFileChangeMode = useChat((state) => chatById(state.chats, chatId)?.fileChangeMode)
  const defaultFileChangeMode = useSettings((state) => state.agentFileChangeMode)
  const fileChangeMode = chatId ? chatFileChangeMode ?? 'suggest' : defaultFileChangeMode
  // The agent uses what the chat mentions, and all of Files once that was mentioned or allowed.
  const filesBrowseOpen = useChat((state) => {
    const chat = chatById(state.chats, chatId)
    return Boolean(chat?.filesBrowseAllowed || chat?.fileScopeIds?.includes(FILE_SCOPE_ROOT))
  })
  const filesAskBeforeBrowsing = useSettings((state) => state.agentFilesAskBeforeBrowsing)
  const instanceReady = useAuth((s) => s.instanceReady)
  const desktopCanMutate = !isDesktopRuntime() || instanceReady
  uploadsRef.current = uploads

  const options = useMemo(() => chatOptionsFor(catalogModel, overrides), [catalogModel, overrides])
  const modelPresetChoice = draftPresets[modelId] ?? generation[modelId]
  const selections = useMemo(() => resolveSelections(options, modelPresetChoice), [options, modelPresetChoice])
  const activePresets = useMemo(() => options.presets.filter((p) => p.choices.length > 0), [options])

  const [editAgentMode, setEditAgentMode] = useState(false)
  const activeAgentMode = messageEdit ? editAgentMode : agentModeEnabled
  const computer = useComputerControls({
    chatId,
    onEnable: () => {
      if (!canUseAgent) return
      if (messageEdit) setEditAgentMode(true)
      else setDraftAgentMode(true)
    },
  })
  const toolbarFit = useComposerToolbarFit(
    `${activeAgentMode && canUseAgent}:${computer.active}:${activePresets.map((preset) => preset.choices.find((c) => c.id === selections[preset.id])?.displayName ?? '').join('|')}`,
    activePresets.length > 0,
  )
  const generationSelection: ResponseGenerationSelection = {
    modelId,
    presetSelections: selections,
    agentMode: activeAgentMode && canUseAgent,
  }
  useImperativeHandle(generationControlRef, () => ({
    getSelection: () => ({ ...generationSelection, presetSelections: { ...selections } }),
  }))
  const attachments = attachmentIds.map((id) => uploads[id]).filter((item): item is UploadRecord => Boolean(item))
  const uploading = attachments.some((a) => a.status === 'uploading')
  const uploadFailed = attachments.some((a) => a.status === 'error')
  const attachmentUploadError = attachments.find((a) => a.status === 'error')?.error
  const maxInlineImages = useAuth((state) => state.maxInlineImages)
  const hasNonImage = attachmentBatchRequiresAgent(attachments, maxInlineImages)
  // The agent reaches Files only from its workspace, so mentioned items need Agent mode, as files do.
  const mentionsFiles = filesEnabled && references.length > 0
  const attachmentRestriction = nonImageAttachmentRestriction({
    hasNonImage: hasNonImage || mentionsFiles,
    agentModeEnabled: activeAgentMode,
    agentAvailable,
    agentCapable,
  })
  const readyAttachments = attachments.filter((a) => a.status === 'ready' && a.id)
  const hasDraft = value.trim().length > 0 || attachments.length > 0
  const canSend = !handoffBusy && desktopCanMutate && dictationState === 'idle' && canSubmitComposerDraft({
    modelId,
    hasText: value.trim().length > 0,
    attachmentCount: attachments.length,
    uploading,
    uploadFailed,
    attachmentRestricted: Boolean(attachmentRestriction),
    submitting,
    editingExisting,
  })
  const primaryAction = composerPrimaryAction(Boolean(streamingResponseId) && !messageEdit, hasDraft || Boolean(editingQueueId) || Boolean(messageEdit))
  const presetMenuId = useId()
  // Stop turns into Send when generation ends; keep keyboard focus in the composer instead of the page.
  const stopFocusedRef = useRef(false)
  useLayoutEffect(() => {
    if (primaryAction === 'stop' || !stopFocusedRef.current) return
    stopFocusedRef.current = false
    const active = document.activeElement
    const focusLost = !active || active === document.body || (active instanceof HTMLButtonElement && active.disabled)
    // Like keepFocusInComposer: touch screens would raise the keyboard.
    if (focusLost && window.matchMedia?.('(pointer: fine)').matches) focusComposer()
  }, [primaryAction, focusComposer])

  const autosizeStateRef = useRef({ shortSingleLine: true, height: '' })
  const autosize = useCallback(() => {
    const el = ref.current
    if (!el) return
    const text = el.value
    if (!text) {
      if (autosizeStateRef.current.height !== '') {
        el.style.height = 'auto'
        autosizeStateRef.current.height = ''
      }
      autosizeStateRef.current.shortSingleLine = true
      return
    }
    // Skip forced synchronous layout reflow when text is guaranteed to fit on one visual line
    // (16px/char conservatively bounds wide CJK/emoji glyphs across desktop and mobile viewports).
    const isShortSingleLine = !text.includes('\n') && el.clientWidth > 0 && text.length * 16 < el.clientWidth
    if (isShortSingleLine && autosizeStateRef.current.shortSingleLine && autosizeStateRef.current.height === '') {
      return
    }
    el.style.height = 'auto'
    const nextHeight = `${Math.min(el.scrollHeight, 220)}px`
    el.style.height = nextHeight
    autosizeStateRef.current.shortSingleLine = isShortSingleLine
    autosizeStateRef.current.height = nextHeight
  }, [])
  /** Mentions Files items in the message; the agent reaches them through its tools, so it turns on. */
  const addReferences = useCallback((added: FileReference[]) => {
    if (!added.length) return
    setValue((current) => addComposerReferences(current, added))
    if (canUseAgent) {
      if (messageEdit) setEditAgentMode(true)
      else setDraftAgentMode(true)
    }
    requestAnimationFrame(() => autosize())
  }, [autosize, canUseAgent, messageEdit])
  // Items sent here from Files ("Add to chat", "Open in new chat").
  const pendingReferences = usePendingReferences((state) => state.ids)
  useEffect(() => {
    if (!canScopeFiles || !pendingReferences.length) return
    const ids = takePendingReferences(chatId ? { kind: 'chat', id: chatId } : { kind: 'new' })
    if (!ids.length) return
    void Promise.all(ids.map((id) => queryClient.fetchQuery({
      queryKey: fileNodeQueryKey(userId, id),
      queryFn: () => fetchFileNode(id),
    }).then((result) => result.node.trashedAt ? null : referenceOf(result.node)).catch(() => null)))
      .then((found) => addReferences(found.filter((reference): reference is FileReference => reference !== null)))
  }, [addReferences, canScopeFiles, chatId, pendingReferences, userId])
  useEffect(() => registerComposerInsert((text) => {
    setValue((current) => {
      const draft = composerReferences(current)
      return withComposerReferences(appendToDraft(draft.text, text), draft.references)
    })
    requestAnimationFrame(() => {
      autosize()
      const textarea = ref.current
      textarea?.focus()
      textarea?.setSelectionRange(textarea.value.length, textarea.value.length)
    })
  }), [autosize])

  const sharedComposerContent = preservedDraftRef.current?.value ?? value
  const sharedComposerAttachmentIds = preservedDraftRef.current?.attachmentIds ?? attachmentIds
  const sharedComposerState: ComposerState = useMemo(() => ({
    content: sharedComposerContent,
    attachments: sharedComposerAttachmentIds.map((id) => uploads[id])
      .filter((a): a is UploadRecord & { id: string } => Boolean(a?.id && a.status === 'ready'))
      .map((a) => ({ id: a.id, name: a.name, mimeType: a.mimeType, size: a.size })),
    model: { id: modelId, presets: selections }, agentMode: agentModeEnabled, temporary, autoExpire,
  }), [agentModeEnabled, autoExpire, modelId, selections, sharedComposerAttachmentIds, sharedComposerContent, temporary, uploads])
  const currentComposerState = useRef(sharedComposerState)
  currentComposerState.current = sharedComposerState
  const { sync: composerSync, skipNextEdit } = useComposerSync(syncEnabled ? userId : undefined, draftId, sharedComposerState, draftHydrated && !handoffBusy, Boolean(editingExisting || recovery || submitting || shelfBusy), (remote) => {
    if (handoffBusyRef.current) return
    const currentIds = preservedDraftRef.current?.attachmentIds ?? attachmentIdsRef.current
    const liveUploads = useUploadOutbox.getState().uploads
    const currentByServerId = new Map(currentIds.map((id) => [liveUploads[id]?.id, id]))
    const remoteIds = remote.attachments.map((a) => currentByServerId.get(a.id) ?? addExistingAttachments([{ ...a, type: isSupportedImageMime(a.mimeType) ? 'image' : 'file' }], { chatId, temporary })[0]!)
    const ids = mergePendingAttachments(currentIds, remoteIds, (id) => id,
      (id) => Boolean(liveUploads[id] && liveUploads[id].status !== 'ready'))
    if (preservedDraftRef.current) preservedDraftRef.current = { value: remote.content, attachmentIds: ids }
    else if (!recovery) {
      const selection = ref.current && document.activeElement === ref.current
        ? { start: ref.current.selectionStart, end: ref.current.selectionEnd } : null
      valueRef.current = remote.content
      attachmentIdsRef.current = ids
      setValue(remote.content)
      setAttachmentIds(ids)
      requestAnimationFrame(() => {
        autosize()
        if (selection && ref.current && document.activeElement === ref.current) {
          ref.current.setSelectionRange(Math.min(selection.start, remote.content.length), Math.min(selection.end, remote.content.length))
        }
      })
    }
    if (!editingExisting && !recovery) {
      if (remote.model) setDraftPresets((current) => ({ ...current, [remote.model!.id]: remote.model!.presets }))
      setDraftAgentMode(remote.agentMode)
      onSyncControls?.(remote)
    }
  }, Boolean(editingExisting || recovery))

  useImperativeHandle(temporaryControlRef, () => ({
    toggle: async () => {
      if (chatId || !onTemporaryChange || handoffBusyRef.current) return
      if (!draftHydrated || editingExisting || recovery || submitting || shelfBusy || dictationState !== 'idle') {
        throw new Error('Finish the current composer action before changing temporary mode.')
      }
      handoffBusyRef.current = true
      setHandoffBusy(true)
      const identity = handoffIdentity.current
      const destination = localComposerDraftId(null, !temporary)
      const ids = [...attachmentIdsRef.current]
      const draft = { content: valueRef.current, attachmentIds: ids, attachments: persistedDraftAttachments(ids, useUploadOutbox.getState().uploads) }
      useUploadOutbox.getState().moveDraftUploads(ids, { chatId: null, temporary: !temporary })
      try {
        const coordinator = syncEnabled && userId ? webComposerSync(userId) : null
        const moveLocal = async () => {
          if (!userId) return
          rememberRuntimeComposerDraft(userId, destination, draft)
          // A pending old save must finish before removing the shared local slot.
          await saveComposerDraft(userId, destination, draft)
          await deleteComposerDraft(userId, draftId)
        }
        if (!temporary && coordinator) await coordinator.takeTemporary('new', moveLocal)
        else await moveLocal()
        if (!shelfMounted.current || handoffIdentity.current !== identity) return
        if (temporary) await coordinator?.returnFromTemporary('new', { ...currentComposerState.current, content: draft.content, temporary: false,
          attachments: ids.map((id) => useUploadOutbox.getState().uploads[id])
            .filter((a): a is UploadRecord & { id: string } => Boolean(a?.id && a.status === 'ready'))
            .map((a) => ({ id: a.id, name: a.name, mimeType: a.mimeType, size: a.size })),
        })
        if (!shelfMounted.current || handoffIdentity.current !== identity) return
        draftOwnershipRef.current = destination
        onTemporaryChange(!temporary)
      } catch (error) {
        if (userId) rememberRuntimeComposerDraft(userId, draftId, draft)
        useUploadOutbox.getState().moveDraftUploads(ids, { chatId: null, temporary })
        throw error
      } finally {
        handoffBusyRef.current = false
        if (shelfMounted.current) setHandoffBusy(false)
      }
    },
  }))

  const focusAtEnd = useCallback(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    const end = el.value.length
    el.setSelectionRange(end, end)
  }, [])

  useFollowStartedChat({
    userId, chatId, textarea: ref, syncEnabled, temporary,
    busy: () => submitting || handoffBusyRef.current || shelfBusyRef.current || dictationState !== 'idle',
  })

  useEffect(() => {
    focusAtEnd()
  }, [chatId, focusAtEnd])

  useEffect(() => {
    onEditStateChange?.(Boolean(editingQueueId || messageEdit || recovery))
  }, [editingQueueId, messageEdit, onEditStateChange, recovery])

  useLayoutEffect(() => {
    // Explicit handoffs already moved ownership. Other mode changes retain the
    // usual independent slots (for example, navigating to a fresh new chat).
    const previous = draftOwnershipRef.current
    if (previous === draftId) return
    if (userId) {
      const outgoing = { content: valueRef.current, attachmentIds: attachmentIdsRef.current,
        attachments: persistedDraftAttachments(attachmentIdsRef.current, useUploadOutbox.getState().uploads) }
      rememberRuntimeComposerDraft(userId, previous, outgoing)
      void saveComposerDraft(userId, previous, outgoing)
    }
    draftOwnershipRef.current = draftId
    usedDictationRef.current = false
    const incoming = userId ? runtimeComposerDraft(userId, draftId) : null
    valueRef.current = incoming?.content ?? ''
    attachmentIdsRef.current = incoming?.attachmentIds ?? []
    setValue(valueRef.current)
    setAttachmentIds(attachmentIdsRef.current)
    setDraftHydrated(Boolean(incoming) || !userId)
  }, [draftId, userId])

  useEffect(() => {
    if (!userId || draftHydrated) return
    let cancelled = false
    void loadComposerDraft(userId, draftId).then((draft) => {
      if (cancelled) return
      if (draft) {
        const ids = restoreDraftAttachments(draft.attachments, { chatId, temporary })
        valueRef.current = draft.content
        attachmentIdsRef.current = ids
        setValue(draft.content)
        setAttachmentIds(ids)
        requestAnimationFrame(() => {
          autosize()
          focusAtEnd()
        })
      }
      setDraftHydrated(true)
    }).catch(() => setDraftHydrated(true))
    return () => { cancelled = true }
  }, [autosize, chatId, draftHydrated, draftId, focusAtEnd, initialRuntimeDraft, restoreDraftAttachments, temporary, userId])

  useEffect(() => {
    if (!userId) return undefined
    return () => {
      if (draftOwnershipRef.current !== draftId || handoffBusyRef.current) return
      const preserved = preservedDraftRef.current
      const content = preserved?.value ?? valueRef.current
      const ids = preserved?.attachmentIds ?? attachmentIdsRef.current
      const attachments = persistedDraftAttachments(ids, useUploadOutbox.getState().uploads)
      rememberRuntimeComposerDraft(userId, draftId, { content, attachmentIds: ids, attachments })
      void saveComposerDraft(userId, draftId, { content, attachments })

      if (preserved) {
        const retained = new Set(ids)
        releaseDraftUploads(attachmentIdsRef.current.filter((id) => !retained.has(id)))
      }
    }
  }, [draftId, releaseDraftUploads, userId])

  /** Keyboard focus would otherwise fall to the page when its toolbar face becomes inert. */
  const keepFocusInComposer = useCallback((face: HTMLElement | null) => {
    if (!face?.contains(document.activeElement)) return
    if (window.matchMedia?.('(pointer: fine)').matches) focusComposer()
  }, [focusComposer])

  /** Discards the recording or in-flight transcription and returns to the regular toolbar. */
  const cancelDictation = () => {
    dictation.cancel()
    keepFocusInComposer(dictationToolbarRef.current)
  }

  const startDictation = () => {
    if (dictation.start()) keepFocusInComposer(composerToolbarRef.current)
  }

  const removeAttachment = useCallback((localId: string) => {
    setAttachmentIds((current) => current.filter((id) => id !== localId))
    removeUpload(localId)
  }, [removeUpload])

  const uploadFiles = useCallback((incoming: File[]) => {
    if (!incoming.length) return
    const remaining = Math.max(0, MAX_MESSAGE_ATTACHMENTS - attachmentIdsRef.current.length)
    setAttachmentSelectionError(incoming.length > remaining
      ? `You can attach up to ${MAX_MESSAGE_ATTACHMENTS} files. ${incoming.length - remaining} files were not added.`
      : null)
    const ids = addUploadFiles(incoming.slice(0, remaining), { chatId, temporary })
    attachmentIdsRef.current = [...attachmentIdsRef.current, ...ids]
    setAttachmentIds((current) => [...current, ...ids])
    if (fileInputRef.current) fileInputRef.current.value = ''
    ref.current?.focus()
  }, [addUploadFiles, chatId, temporary])

  const addFiles = useCallback((list: FileList | File[] | DataTransferItemList | null | undefined) => {
    uploadFiles(collectUploadFiles(list))
  }, [uploadFiles])

  useEffect(() => {
    // Files dropped on the side panel belong to what it shows (a folder takes uploads).
    const inPanel = (event: DragEvent) => event.target instanceof Element && event.target.closest('[data-side-panel]') !== null
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false
    const ours = (event: DragEvent) => hasFiles(event) && !inPanel(event)
    // A file dropped where the panel does not take it must not make the browser open it.
    const refuse = (event: DragEvent) => {
      if (!hasFiles(event)) return
      setDragging(false)
      if (event.defaultPrevented) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
    }
    const showDropTarget = (event: DragEvent) => {
      if (!ours(event)) return refuse(event)
      event.preventDefault()
      setDragging(true)
    }
    const allowDrop = (event: DragEvent) => {
      if (!ours(event)) return refuse(event)
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      setDragging(true)
    }
    const hideDropTarget = (event: DragEvent) => {
      if (event.relatedTarget !== null) return
      setDragging(false)
    }
    const dropFiles = (event: DragEvent) => {
      if (!ours(event)) return refuse(event)
      event.preventDefault()
      setDragging(false)
      addFiles(event.dataTransfer?.files)
    }

    window.addEventListener('dragenter', showDropTarget)
    window.addEventListener('dragover', allowDrop)
    window.addEventListener('dragleave', hideDropTarget)
    window.addEventListener('drop', dropFiles)
    window.addEventListener('dragend', hideDropTarget)
    return () => {
      window.removeEventListener('dragenter', showDropTarget)
      window.removeEventListener('dragover', allowDrop)
      window.removeEventListener('dragleave', hideDropTarget)
      window.removeEventListener('drop', dropFiles)
      window.removeEventListener('dragend', hideDropTarget)
    }
  }, [addFiles])

  const clearDraft = (release = true) => {
    if (release) releaseDraftUploads(attachmentIds)
    valueRef.current = ''
    attachmentIdsRef.current = []
    usedDictationRef.current = false
    setValue('')
    setAttachmentIds([])
    if (userId) void deleteComposerDraft(userId, draftId)
    requestAnimationFrame(() => {
      if (ref.current) ref.current.style.height = 'auto'
    })
  }

  const flushDraftToDisk = useCallback(() => {
    if (!userId || !draftHydrated || editingExisting || recovery || handoffBusyRef.current) return
    if (draftOwnershipRef.current !== draftId) return
    const content = preservedDraftRef.current?.value ?? valueRef.current
    const ids = preservedDraftRef.current?.attachmentIds ?? attachmentIdsRef.current
    const draft: PersistedComposerDraft = {
      content,
      attachments: persistedDraftAttachments(ids, useUploadOutbox.getState().uploads),
    }
    rememberRuntimeComposerDraft(userId, draftId, { ...draft, attachmentIds: ids })
    void saveComposerDraft(userId, draftId, draft)
  }, [draftHydrated, draftId, editingExisting, recovery, userId])

  useEffect(() => {
    if (!userId || !draftHydrated || editingExisting || recovery || handoffBusy) return
    const draft: PersistedComposerDraft = {
      content: value,
      attachments: persistedDraftAttachments(attachmentIds, uploads),
    }
    rememberRuntimeComposerDraft(userId, draftId, { ...draft, attachmentIds })
    const timeout = window.setTimeout(() => {
      if (!handoffBusyRef.current) void saveComposerDraft(userId, draftId, draft)
    }, 450)
    return () => window.clearTimeout(timeout)
  }, [attachmentIds, draftHydrated, draftId, editingExisting, handoffBusy, recovery, uploads, userId, value])

  useEffect(() => {
    if (!userId) return
    window.addEventListener('pagehide', flushDraftToDisk)
    return () => window.removeEventListener('pagehide', flushDraftToDisk)
  }, [flushDraftToDisk, userId])

  const restorePreservedDraft = useCallback(() => {
    const preserved = preservedDraftRef.current
    preservedDraftRef.current = null
    setEditingQueueId(null)
    activeMessageEditIdRef.current = null
    if (!preserved) return
    usedDictationRef.current = preservedUsedDictationRef.current
    preservedUsedDictationRef.current = false
    const preservedIds = new Set(preserved.attachmentIds)
    releaseDraftUploads(attachmentIds.filter((id) => !preservedIds.has(id)))
    setValue(preserved.value)
    setAttachmentIds(preserved.attachmentIds)
    requestAnimationFrame(autosize)
  }, [attachmentIds, autosize, releaseDraftUploads])

  useEffect(() => {
    if (!messageEdit || editingQueueId || activeMessageEditIdRef.current === messageEdit.messageId) return
    preservedDraftRef.current = { value, attachmentIds }
    preservedUsedDictationRef.current = usedDictationRef.current
    usedDictationRef.current = false
    activeMessageEditIdRef.current = messageEdit.messageId
    setValue(messageEdit.content)
    setEditAgentMode(agentModeEnabled)
    setQueueError(null)
    setAttachmentIds(addExistingAttachments(messageEdit.attachments, { chatId, temporary }))
    requestAnimationFrame(() => {
      autosize()
      ref.current?.focus()
    })
  }, [addExistingAttachments, agentModeEnabled, attachmentIds, autosize, chatId, editingQueueId, messageEdit, temporary, value])

  const cancelMessageEdit = useCallback(() => {
    if (!messageEdit) return
    restorePreservedDraft()
    onMessageEditComplete?.('cancelled')
  }, [messageEdit, onMessageEditComplete, restorePreservedDraft])

  useEffect(() => {
    if (messageEdit || !activeMessageEditIdRef.current) return
    restorePreservedDraft()
  }, [messageEdit, restorePreservedDraft])

  useEffect(() => {
    if (!editingQueueId || queuedMessages.some((message) => message.id === editingQueueId)) return
    restorePreservedDraft()
  }, [editingQueueId, queuedMessages, restorePreservedDraft])

  useEffect(() => {
    if (recovery && !activeRecoveryIdRef.current && !messageEdit && !editingQueueId) {
      preserveComposerDraft(recovery.chatId, { value, attachmentIds })
      preservedUsedDictationRef.current = usedDictationRef.current
      usedDictationRef.current = false
      activeRecoveryIdRef.current = recovery.id
      setValue(recovery.content)
      setAttachmentIds(recovery.attachmentIds)
      setQueueError(null)
      requestAnimationFrame(() => {
        autosize()
        ref.current?.focus()
      })
      return
    }
    if (recovery || !activeRecoveryIdRef.current) return
    activeRecoveryIdRef.current = null
    if (!chatId) return
    const preserved = takePreservedComposerDraft(chatId)
    if (!preserved) return
    usedDictationRef.current = preservedUsedDictationRef.current
    preservedUsedDictationRef.current = false
    setValue(preserved.value)
    setAttachmentIds(preserved.attachmentIds)
    requestAnimationFrame(autosize)
  }, [attachmentIds, autosize, chatId, editingQueueId, messageEdit, preserveComposerDraft, recovery, takePreservedComposerDraft, value])

  const queuePayload = () => readyAttachments.map((attachment) => ({
    id: attachment.id!,
    name: attachment.name,
    mimeType: attachment.mimeType,
    type: (isSupportedImageMime(attachment.mimeType) ? 'image' : 'file') as 'image' | 'file',
    size: attachment.size,
  }))

  const stageMessage = (text: string, ids: string[], submittedState?: ComposerState, revision?: number, usedDictation = false, computerSelection?: ComputerSelection) => {
    const staged = stageSubmission({
      composerDraft: userId && composerSync && submittedState ? { userId, draftId, state: submittedState, revision } : undefined,
      chatId,
      content: text,
      ...generationSelection,
      temporary,
      autoExpire,
      attachmentIds: ids,
      ...(usedDictation ? { usedDictation: true } : {}),
      ...(computerSelection ? { computer: computerSelection } : {}),
    })
    computer.keepFor(staged.chatId)
    if (!chatId && staged.chatId && !temporary) navigate(`/c/${staged.chatId}`)
  }

  const suggestionSubmitted = useRef(false)
  useImperativeHandle(suggestionControlRef, () => ({
    submit: (message: string) => {
      if (streamingResponseId || !modelId || !message.trim() || !desktopCanMutate || !draftHydrated
        || handoffBusyRef.current || shelfBusyRef.current || submitting || editingExisting || recovery
        || dictationState !== 'idle' || suggestionSubmitted.current) return
      // Existing chats can submit again once the previous response finishes.
      suggestionSubmitted.current = !chatId
      // Send only this text, leaving the composer draft and uploads untouched.
      if (!computer.active || !generationSelection.agentMode) {
        stageMessage(message.trim(), [])
        return
      }
      suggestionSubmitted.current = true
      void computer.prepare(generationSelection.agentMode).then((prepared) => {
        suggestionSubmitted.current = prepared.ok && !chatId
        if (prepared.ok) stageMessage(message.trim(), [], undefined, undefined, false, prepared.selection)
      })
    },
  }))

  const submit = async () => {
    // Mentioned Files items travel as links at the end of the message.
    const text = composerMessageText(value)
    if (!canSend) return
    if (!text && attachments.length === 0) return
    const payload = queuePayload()
    const queueInput = {
      input: text,
      ...generationSelection,
      attachmentIds: payload.map((attachment) => attachment.id),
    }
    setQueueError(null)
    // Before anything is sent: the desktop app must accept this message's session. When it does
    // not, the draft stays and a toast says why.
    let computerSelection: ComputerSelection | undefined
    if (computer.active && generationSelection.agentMode) {
      setSubmitting(true)
      const prepared = await computer.prepare(generationSelection.agentMode)
      setSubmitting(false)
      if (!prepared.ok) return
      computerSelection = prepared.selection
    }
    const withComputer = computerSelection ? { computer: computerSelection } : {}
    if (messageEdit && chatId) {
      setSubmitting(true)
      try {
        await editUserMessage({
          chatId,
          messageId: messageEdit.messageId,
          content: text,
          modelId,
          attachments: payload,
          agentMode: activeAgentMode && canUseAgent,
          ...withComputer,
        })
        consumeUploads(attachmentIds)
        restorePreservedDraft()
        onMessageEditComplete?.('saved')
      } catch (error) {
        setQueueError(error instanceof Error ? error.message : 'Unable to save and resend the message')
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (editingQueueId && chatId) {
      setSubmitting(true)
      try {
        await updateQueuedMessage(chatId, editingQueueId, { action: 'save_edit', ...queueInput, ...withComputer }, payload)
        consumeUploads(attachmentIds)
        restorePreservedDraft()
      } catch (error) {
        setQueueError(error instanceof Error ? error.message : 'Unable to update queued message')
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (recovery) {
      resumeSubmission(recovery.id, {
        content: text,
        modelId,
        presetSelections: selections,
        agentMode: activeAgentMode && canUseAgent,
        attachmentIds,
        ...(usedDictationRef.current ? { usedDictation: true } : {}),
        ...withComputer,
      })
      clearDraft(false)
      return
    }
    setSubmitting(true)
    const submittedRevision = await composerSync?.prepareSubmission(draftId, sharedComposerState)
    setSubmitting(false)
    stageMessage(text, attachmentIds, sharedComposerState, submittedRevision ?? undefined, usedDictationRef.current, computerSelection)
    if (valueRef.current === value && attachmentIdsRef.current === attachmentIds) {
      skipNextEdit()
      clearDraft(false)
    }
  }

  const shelfAttachments = (): ShelfAttachment[] => {
    const liveUploads = useUploadOutbox.getState().uploads
    return attachmentIdsRef.current.map((id) => {
      const a = liveUploads[id]
      if (!a) throw new Error(ui('An attachment is unavailable'))
      return { localId: a.localId, id: a.status === 'ready' ? a.id : undefined, name: a.name, mimeType: a.mimeType, size: a.size, source: a.file }
    })
  }
  const runShelfAction = async (action: () => Promise<void>) => {
    if (shelfBusyRef.current || !showShelf || !draftHydrated || submitting || dictationState !== 'idle') return
    shelfBusyRef.current = true
    setShelfBusy(true); setShelfError(null)
    try { await action() } catch (error) { setShelfError(error instanceof Error ? error.message : ui('Could not save draft')) }
    finally { shelfBusyRef.current = false; if (shelfMounted.current) setShelfBusy(false) }
  }
  const transferShelf = (restoreId?: string) => runShelfAction(async () => {
    if (!shelf || !userId) return
    const before = { content: valueRef.current, attachments: shelfAttachments() }
    const oldIds = [...attachmentIdsRef.current]
    const isCurrent = () => shelfMounted.current && activeShelf.current === shelf && valueRef.current === before.content && attachmentIdsRef.current.length === oldIds.length && attachmentIdsRef.current.every((id, index) => id === oldIds[index])
    const restored = restoreId ? await shelf.restore(restoreId, before, isCurrent) : (await shelf.shelve(before.content, before.attachments, isCurrent), null)
    const after = restored ?? { content: '', attachments: [] }
    // The shelf transaction already persisted the new composer. A late operation
    // may update that scope's sync state, but must not touch a different screen.
    if (!isCurrent()) {
      if (after.content.trim() || after.attachments.length) await shelf.saveCopy(after.content, after.attachments)
      return
    }
    const ids = restoreDraftAttachments(shelfDraftAttachments(after.attachments), { chatId: null, temporary: false })
    skipNextEdit()
    usedDictationRef.current = false
    valueRef.current = after.content; attachmentIdsRef.current = ids
    setValue(after.content); setAttachmentIds(ids)
    rememberRuntimeComposerDraft(userId, 'new', { content: after.content, attachmentIds: ids, attachments: shelfDraftAttachments(after.attachments) })
    consumeUploads(oldIds.filter((id) => !ids.includes(id)))
    composerSync?.replaceShelfContent('new', { ...sharedComposerState, content: after.content, attachments: after.attachments.filter((a) => a.id).map((a) => ({ id: a.id!, name: a.name, mimeType: a.mimeType, size: a.size })) })
    setShelfCollapsed(false)
    requestAnimationFrame(() => { autosize(); focusAtEnd() })
  })

  const beginQueueEdit = async (messageId: string) => {
    if (!chatId || submitting || messageEdit) return
    if (editingQueueId === messageId) {
      setSubmitting(true)
      try {
        await updateQueuedMessage(chatId, messageId, { action: 'cancel_edit' })
        restorePreservedDraft()
      } catch (error) {
        setQueueError(error instanceof Error ? error.message : 'Unable to cancel queue edit')
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (editingQueueId) return
    const message = queuedMessages.find((item) => item.id === messageId)
    if (!message) return
    if (message.pendingSubmissionId) {
      returnSubmissionToComposer(message.pendingSubmissionId)
      return
    }
    setSubmitting(true)
    setQueueError(null)
    try {
      await updateQueuedMessage(chatId, messageId, { action: 'begin_edit' })
      preservedDraftRef.current = { value, attachmentIds }
      preservedUsedDictationRef.current = usedDictationRef.current
      usedDictationRef.current = false
      setEditingQueueId(messageId)
      setValue(message.content)
      setAttachmentIds(addExistingAttachments(message.attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        size: attachment.sizeBytes,
        mimeType: attachment.mimeType,
        type: isSupportedImageMime(attachment.mimeType) ? 'image' : 'file',
      })), { chatId, temporary }))
      requestAnimationFrame(autosize)
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : 'Unable to edit queued message')
    } finally {
      setSubmitting(false)
    }
  }

  const removeQueuedMessage = async (messageId: string) => {
    if (!chatId || submitting) return
    const message = queuedMessages.find((item) => item.id === messageId)
    if (message?.pendingSubmissionId) {
      discardSubmission(message.pendingSubmissionId)
      return
    }
    setSubmitting(true)
    setQueueError(null)
    try {
      await deleteQueuedMessage(chatId, messageId)
      if (editingQueueId === messageId) restorePreservedDraft()
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : 'Unable to delete queued message')
    } finally {
      setSubmitting(false)
    }
  }

  const clearQueueDrag = () => {
    queueDragIdRef.current = null
    setQueueDragId(null)
    setQueueDrop(null)
  }

  const startQueueDrag = (messageId: string, event: ReactDragEvent) => {
    queueDragIdRef.current = messageId
    setQueueDragId(messageId)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', messageId)
  }

  const dragQueuedMessageOver = (messageId: string, event: ReactDragEvent<HTMLElement>) => {
    const fromId = queueDragIdRef.current
    if (!fromId || fromId === messageId) return
    const moving = queuedMessages.find((message) => message.id === fromId)
    const target = queuedMessages.find((message) => message.id === messageId)
    if (!moving || !target || moving.status === 'dispatching' || target.status === 'dispatching') {
      if (queueDrop) setQueueDrop(null)
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const rect = event.currentTarget.getBoundingClientRect()
    const edge = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    if (queueDrop?.id !== messageId || queueDrop.edge !== edge) setQueueDrop({ id: messageId, edge })
  }

  const moveQueuedMessage = async (messageId: string, targetMessageId: string, edge: 'before' | 'after') => {
    if (!chatId) return
    setQueueError(null)
    setSubmitting(true)
    try {
      await reorderQueuedMessage(chatId, messageId, targetMessageId, edge)
    } catch (error) {
      setQueueError(error instanceof Error ? error.message : 'Unable to reorder queued message')
    } finally {
      setSubmitting(false)
    }
  }

  const onPaste = (event: React.ClipboardEvent) => {
    let files = collectImageFiles(event.clipboardData?.items)
    if (!files.length) files = collectImageFiles(event.clipboardData?.files)
    if (!files.length) return
    // Keep normal text paste when the clipboard also has plain text.
    const text = event.clipboardData?.getData('text/plain') ?? ''
    if (!text.trim()) event.preventDefault()
    uploadFiles(files)
  }

  const shelfActionsRef = useRef({ transferShelf, runShelfAction, shelf })
  shelfActionsRef.current = { transferShelf, runShelfAction, shelf }
  const toggleShelfCollapsed = useCallback(() => setShelfCollapsed((current) => !current), [])
  const toggleQueueCollapsed = useCallback(() => setQueueCollapsed((current) => !current), [])
  const handleShelfRestore = useCallback((id: string) => { void shelfActionsRef.current.transferShelf(id) }, [])
  const handleShelfDelete = useCallback((id: string) => {
    const { runShelfAction: run, shelf: currentShelf } = shelfActionsRef.current
    if (currentShelf) void run(() => currentShelf.delete(id))
  }, [])
  const handleShelfReorder = useCallback((id: string, targetId: string, edge: 'before' | 'after') => {
    const { runShelfAction: run, shelf: currentShelf } = shelfActionsRef.current
    if (currentShelf) void run(() => currentShelf.reorder(id, targetId, edge))
  }, [])
  const handleShelfRetry = useCallback(() => {
    const { runShelfAction: run, shelf: currentShelf } = shelfActionsRef.current
    if (currentShelf) void run(() => currentShelf.retry())
  }, [])

  const hasFileScopeRootReference = references.some((reference) => reference.id === FILE_SCOPE_ROOT)
  const agentFilesReach: 'all' | 'mentioned' = filesBrowseOpen || !filesAskBeforeBrowsing || hasFileScopeRootReference ? 'all' : 'mentioned'
  const handleAgentModeChange = useCallback((mode: typeof fileChangeMode) => {
    if (chatId) useChat.getState().setChatFileChangeMode(chatId, mode)
    // New chats start with the account's choice.
    else useSettings.getState().set('agentFileChangeMode', mode)
  }, [chatId])
  const handleAgentOpenAccess = useCallback(() => setFilesAccessOpen(true), [])
  const agentFilesControls = useMemo(() => (canScopeFiles ? {
    mode: fileChangeMode,
    reach: agentFilesReach,
    onModeChange: handleAgentModeChange,
    onOpenAccess: chatId ? handleAgentOpenAccess : undefined,
  } : undefined), [agentFilesReach, canScopeFiles, chatId, fileChangeMode, handleAgentModeChange, handleAgentOpenAccess])
  const handleAgentOpenScreen = useCallback(() => setScreenOpen(true), [])
  const handleAgentSelect = useCallback((enabled: boolean) => {
    if (!canUseAgent) return
    if (messageEdit) setEditAgentMode(enabled)
    else setDraftAgentMode(enabled)
  }, [canUseAgent, messageEdit])

  return (
    <div inert={handoffBusy} className={cn('w-full min-w-0', centered && 'px-2')}>
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-black/35 backdrop-grayscale" role="status">
          <div className="flex flex-col items-center gap-3 text-center text-white drop-shadow-sm">
            <ImagePlus className="size-8" aria-hidden="true" />
            <p className="text-base font-medium">{t('chat.attachFiles')}</p>
          </div>
        </div>
      )}
      {attachmentSelectionError && (
        <div role="status" className="flex items-center gap-2 px-3 pb-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{attachmentSelectionError}</span>
        </div>
      )}
      {attachmentRestriction && (
        <div role="status" className="flex items-center gap-2 px-3 pb-2 text-xs text-amber-700 dark:text-amber-300">
          <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            {hasNonImage ? (
              <>
                {attachmentRestriction === 'enable_agent' && 'These attachments require Agent mode (file type, image count, or image size).'}
                {attachmentRestriction === 'model_not_capable' && 'Switch to an Agent-capable model or reduce these attachments.'}
                {attachmentRestriction === 'agent_unavailable' && 'Agent mode is unavailable. Reduce these attachments to send.'}
              </>
            ) : (
              <>
                {attachmentRestriction === 'enable_agent' && ui("Files items require Agent mode.")}
                {attachmentRestriction === 'model_not_capable' && ui("Switch to an Agent-capable model or remove the Files items.")}
                {attachmentRestriction === 'agent_unavailable' && ui("Agent mode is unavailable. Remove the Files items to send.")}
              </>
            )}
          </span>
          {attachmentRestriction === 'enable_agent' && (
            <button
              type="button"
              onClick={() => {
                if (messageEdit) setEditAgentMode(true)
                else setAgentMode(modelId, true)
              }}
              className="shrink-0 cursor-pointer font-medium underline underline-offset-2"
            > {ui("Enable Agent")} </button>
          )}
        </div>
      )}
      {recovery && (
        <div className={cn(
          '-mb-3 flex items-center gap-2 rounded-t-2xl border border-b-0 px-3 pt-2 pb-5 text-sm shadow-sm',
          uploadFailed || recovery.recoveryError ? 'border-destructive/30 bg-destructive/5' : 'bg-card',
        )}>
          {uploadFailed || recovery.recoveryError
            ? <AlertCircle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
            : <Pencil className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <span className="min-w-0 flex-1">
            <span className="font-medium">{uploadFailed || recovery.recoveryError ? ui("Message needs attention.") : ui("Editing pending message.")}</span>{' '}
            <span className="text-muted-foreground">
              {recovery.recoveryError
                ?? (uploadFailed
                  ? ui("Retry or remove the failed upload to continue. Later messages will wait.")
                  : uploading
                    ? ui("You can resend now; delivery will still wait for its files. Later messages remain queued.")
                    : ui("Resend or discard this message to let later messages continue."))}
            </span>
          </span>
          <button
            type="button"
            onClick={() => discardSubmission(recovery.id)}
            className="shrink-0 cursor-pointer text-xs font-medium text-destructive hover:underline"
          > {ui("Discard")} </button>
        </div>
      )}
      {messageEdit && (
        <div className="-mb-3 flex items-center gap-2 rounded-t-2xl border border-b-0 bg-card px-3 pt-2 pb-5 text-sm shadow-sm">
          <Pencil className="size-3.5 text-muted-foreground" />
          <span className="flex-1 font-medium">{ui("Editing message")}</span>
          <button
            type="button"
            onClick={cancelMessageEdit}
            disabled={submitting}
            className="cursor-pointer text-xs text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
          > {ui("Cancel")} </button>
        </div>
      )}
      {showShelf && <ShelvedDrafts rows={shelfRows} busy={shelfBusy || !draftHydrated || submitting || dictationState !== 'idle'} collapsed={shelfCollapsed}
        onCollapse={toggleShelfCollapsed} onRestore={handleShelfRestore}
        onDelete={handleShelfDelete}
        onReorder={handleShelfReorder}
        onRetry={handleShelfRetry} />}
      {showShelf && shelfError && <p role="alert" className="px-3 py-2 text-xs text-destructive">{shelfError}</p>}
      {queuedMessages.length > 0 && (
        <ComposerTray label={ui('Queued messages')} title={ui('{{count}} queued', { count: queuedMessages.length })}
          collapsed={queueCollapsed}
          onCollapse={toggleQueueCollapsed}
          className={messageEdit ? 'rounded-none' : undefined}>
          {queuedMessages.map((message) => {
            const editing = editingQueueId === message.id
            const anotherEditing = queuedMessages.some((item) => item.status === 'editing' && item.id !== message.id)
            const hasPendingOutboxItem = queuedMessages.some((item) => Boolean(item.pendingSubmissionId))
            const canReorder = queuedMessages.length > 1
              && !hasPendingOutboxItem
              && !submitting
              && message.status !== 'dispatching'
            const isDragging = queueDragId === message.id
            const showLineBefore = queueDrop?.id === message.id && queueDrop.edge === 'before' && !isDragging
            const showLineAfter = queueDrop?.id === message.id && queueDrop.edge === 'after' && !isDragging
            return (
              <div
                key={message.id}
                draggable={canReorder}
                onDragStart={(event) => {
                  if (canReorder) startQueueDrag(message.id, event)
                }}
                onDragOver={(event) => dragQueuedMessageOver(message.id, event)}
                onDrop={(event) => {
                  event.preventDefault()
                  const fromId = queueDragIdRef.current ?? event.dataTransfer.getData('text/plain')
                  const edge = queueDrop?.id === message.id ? queueDrop.edge : 'before'
                  clearQueueDrag()
                  if (fromId && fromId !== message.id) void moveQueuedMessage(fromId, message.id, edge)
                }}
                onDragEnd={clearQueueDrag}
                className={cn(
                  'relative flex min-h-8 min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-sm',
                  canReorder && 'cursor-grab active:cursor-grabbing',
                  isDragging && 'opacity-40',
                  editing && 'bg-accent ring-1 ring-border',
                  message.status === 'failed' && 'bg-destructive/5',
                )}
              >
                {showLineBefore && (
                  <div className="pointer-events-none absolute inset-x-2 -top-px h-0.5 rounded-full bg-foreground/35" />
                )}
                {showLineAfter && (
                  <div className="pointer-events-none absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-foreground/35" />
                )}
                <CornerDownRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  {(editing || message.content) && (
                    <p className={cn('truncate text-foreground/90', editing && 'italic text-muted-foreground')}>
                      {editing
                        ? ui("Editing queued message…")
                        : uit`${referencePreviewText(message.content)}${message.status === 'editing' ? ' · Editing on another session' : ''}`}
                    </p>
                  )}
                  {message.attachments.length > 0 && !editing && (
                    <div className="flex min-w-0 flex-col gap-0.5 text-xs text-muted-foreground">
                      {message.attachments.slice(0, 3).map((attachment) => {
                        const upload = attachment.localUploadId ? uploads[attachment.localUploadId] : undefined
                        const uploadStatus = upload?.status
                        return (
                          <span
                            key={attachment.localUploadId ?? attachment.id}
                            className="flex min-w-0 items-center gap-1"
                            role={uploadStatus === 'uploading' ? 'status' : undefined}
                            aria-label={uploadStatus === 'uploading' ? uit`Uploading ${attachment.name}` : undefined}
                            title={attachment.name}
                          >
                            {uploadStatus === 'uploading' ? (
                              <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
                            ) : uploadStatus === 'error' ? (
                              <AlertCircle className="size-3 shrink-0 text-destructive" aria-hidden="true" />
                            ) : (
                              <Paperclip className="size-3 shrink-0" aria-hidden="true" />
                            )}
                            <span className="truncate">{attachment.name}</span>
                          </span>
                        )
                      })}
                      {message.attachments.length > 3 && <span>{uit`${message.attachments.length - 3} more files`}</span>}
                    </div>
                  )}
                  {message.error && <p role="alert" className="truncate text-xs text-destructive">{message.error}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => void removeQueuedMessage(message.id)}
                  disabled={submitting || message.status === 'dispatching'}
                  className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={ui("Delete queued message")}
                >
                  <Trash2 className="size-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void beginQueueEdit(message.id)}
                  disabled={submitting || Boolean(messageEdit) || anotherEditing || message.status === 'dispatching'}
                  className={cn(
                    'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40',
                    editing && 'bg-accent text-foreground',
                  )}
                  aria-label={editing ? ui("Cancel queued message edit") : ui("Edit queued message")}
                >
                  <Pencil className="size-3.5" />
                </button>
              </div>
            )
          })}
        </ComposerTray>
      )}
      <div
        className={cn(
          'relative rounded-2xl border bg-card shadow-sm transition-[background-color,box-shadow,border-color] duration-200 focus-within:shadow-md',
          (queuedMessages.length > 0 || showShelf && shelfRows.length > 0 || messageEdit || recovery) && '-mt-px rounded-t-xl',
          temporary && '!border-temporary-border bg-temporary-surface',
          temporary && 'border-dashed',
        )}
      >
        <ModelWarningBanner
          modelId={modelId}
          onSelectModel={onSelectModel && ((id) => {
            onSelectModel(id)
            ref.current?.focus()
          })}
        />
        {attachments.length > 0 && (
          <div className="space-y-2 px-3 pt-3">
            <AttachmentWindow items={attachments}>{(visible) => <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
              {visible.map((attachment) => (
                <PendingAttachmentChip
                  key={attachment.localId}
                  name={attachment.name}
                  size={attachment.size}
                  mimeType={attachment.mimeType}
                  previewUrl={attachment.previewUrl}
                  attachmentId={attachment.id}
                  sourceFile={attachment.file}
                  uploading={attachment.status === 'uploading'}
                  error={attachment.status === 'error' ? attachment.error : null}
                  onDownload={() => downloadComposerAttachment(attachment)}
                  onRetry={attachment.status === 'error' && attachment.file
                    ? () => retryUpload(attachment.localId)
                    : undefined}
                  onRemove={() => removeAttachment(attachment.localId)}
                />
              ))}
            </div>}</AttachmentWindow>
            {attachmentUploadError && <p role="alert" className="px-1 text-xs text-destructive">{attachmentUploadError}</p>}
          </div>
        )}

        {filesEnabled && references.length > 0 && (
          <div className="space-y-1.5 px-3 pt-3">
            <div role="list" aria-label={ui("Mentioned from Files")} className="flex max-h-48 flex-wrap gap-2 overflow-y-auto">
              {references.map((reference) => (
                <div key={reference.id} role="listitem" className="max-w-full">
                  <FileReferenceCard
                    reference={reference}
                    variant="composer"
                    onRemove={() => {
                      setValue((current) => removeComposerReference(current, reference.id))
                      requestAnimationFrame(autosize)
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="flex items-end pr-2.5">
          <textarea
            ref={ref}
            data-composer-input
            aria-label={ui('Message')}
            readOnly={handoffBusy || shelfBusy}
            value={draftText}
            onChange={(e) => {
              setValue(withComposerReferences(e.target.value, references))
              autosize()
            }}
            onBlur={flushDraftToDisk}
            onKeyDown={(e) => {
              if (dictationState !== 'idle' && !e.nativeEvent.isComposing) {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  cancelDictation()
                  return
                }
                if (shouldSubmitComposerKey({
                  key: e.key, metaKey: e.metaKey, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, isComposing: false,
                }, sendWithEnter)) {
                  // The send shortcut finishes dictation; the draft cannot be sent until it lands.
                  e.preventDefault()
                  if (dictationState === 'recording') stopDictation()
                  return
                }
              }
              if (e.key === 'Escape' && messageEdit && !e.nativeEvent.isComposing) {
                e.preventDefault()
                cancelMessageEdit()
                return
              }
              if (e.key === 'Escape' && editingQueueId && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void beginQueueEdit(editingQueueId)
                return
              }
              if (shouldSubmitComposerKey({
                key: e.key,
                metaKey: e.metaKey,
                ctrlKey: e.ctrlKey,
                shiftKey: e.shiftKey,
                isComposing: e.nativeEvent.isComposing,
              }, sendWithEnter)) {
                e.preventDefault()
                void submit()
              }
            }}
            onPaste={onPaste}
            rows={1}
            placeholder={attachments.length ? t('chat.addCaption') : temporary ? t('chat.temporaryMessage') : t('chat.message')}
            className="max-h-[220px] min-w-0 flex-1 resize-none select-text bg-transparent px-4 pt-3.5 text-[15px] leading-6 outline-none placeholder:select-none placeholder:text-muted-foreground"
          />
          {showShelf && <Tooltip><TooltipTrigger asChild><button type="button"
            disabled={!hasDraft || shelfBusy || submitting || dictationState !== 'idle' || !draftHydrated}
            onClick={() => { void transferShelf() }} aria-label={ui('Shelve draft')}
            className="mb-1 flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground enabled:hover:bg-accent enabled:hover:text-foreground disabled:opacity-40">
            {shelfBusy ? <Loader2 className="size-4 animate-spin" /> : <Archive className="size-4" />}
          </button></TooltipTrigger><TooltipContent>{ui('Shelve draft')}</TooltipContent></Tooltip>}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => addFiles(event.target.files)}
        />
        <div ref={toolbarFit.toolbarRef} className="flex min-w-0 select-none items-center gap-1 px-2.5 pb-2.5">
          {canScopeFiles ? (
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      aria-label={ui("Add files or folders")}
                    >
                      <Plus className="size-4.5" />
                    </button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="top">{ui("Add files or folders")}</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="start" side="top">
                <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}><Paperclip /> {t('chat.attachFiles')}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setFolderPickerOpen(true)}><FolderPlus /> {ui("Add from Files…")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label={t('chat.attachFiles')}
                >
                  <Plus className="size-4.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="top">{t('chat.attachFiles')}</TooltipContent>
            </Tooltip>
          )}
          {canScopeFiles && folderPickerOpen && (
            <Suspense fallback={null}>
              <FileScopePicker
                open={folderPickerOpen}
                onOpenChange={(open) => { setFolderPickerOpen(open); if (!open) requestAnimationFrame(focusComposer) }}
                selected={references.map((reference) => reference.id)}
                onAdd={(nodes) => addReferences(nodes.map(referenceOf))}
              />
            </Suspense>
          )}

          {activePresets.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  {...presetMenuFocus.triggerProps}
                  ref={toolbarFit.presetsRef}
                  type="button"
                  className={cn(
                    'group/generation-options flex h-8 min-w-0 cursor-pointer items-center gap-1.5 overflow-hidden rounded-full px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-ring focus-visible:ring-2 data-[pointer-focus]:focus-visible:ring-0',
                    toolbarFit.fit === 2 && 'px-2',
                  )}
                  aria-label={[t('chat.generationOptions'), ...activePresets.map((preset) => (
                    preset.choices.find((choice) => choice.id === selections[preset.id])?.displayName ?? preset.name
                  ))].join(', ')}
                >
                  {activePresets.map((preset, i) => {
                    const choice = preset.choices.find((c) => c.id === selections[preset.id])
                    const icon = choice?.icon ?? preset.icon
                    return (
                      <span key={preset.id} className="flex min-w-0 items-center gap-1">
                        {i > 0 && <span aria-hidden="true" className="text-border">·</span>}
                        <PresetIcon name={icon} />
                        {choice && toolbarFit.fit < 2 && <span data-preset-label className="min-w-0 truncate">{choice.displayName}</span>}
                      </span>
                    )
                  })}
                  {toolbarFit.fit < 2 && <ChevronDown className="size-3 shrink-0 rotate-180 opacity-60 transition-transform duration-200 group-data-[state=open]/generation-options:rotate-0 motion-reduce:transition-none" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent {...presetMenuFocus.contentProps} align="start" side="top" className="w-48">
                {activePresets.map((preset, i) => (
                  <DropdownMenuGroup key={preset.id} aria-labelledby={`${presetMenuId}-${i}`}>
                    {i > 0 && <DropdownMenuSeparator />}
                    <DropdownMenuLabel id={`${presetMenuId}-${i}`} className="flex items-center gap-1.5 text-xs">
                      <PresetIcon name={preset.icon} />
                      {preset.name}
                    </DropdownMenuLabel>
                    {preset.choices.map((choice) => (
                      <DropdownMenuItem
                        key={choice.id}
                        role="menuitemradio"
                        aria-checked={selections[preset.id] === choice.id}
                        onSelect={() => {
                          presetMenuFocus.onSelect()
                          setPresetChoice(modelId, preset.id, choice.id)
                        }}
                        className="justify-between"
                      >
                        <span className="flex items-center gap-1.5">
                          <PresetIcon name={choice.icon ?? preset.icon} className="opacity-70" />
                          {choice.displayName}
                        </span>
                        {selections[preset.id] === choice.id && <Check className="size-3.5" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuGroup>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {/* In a narrow composer (e.g. beside a split view), the agent menu collapses to its icon first, then the presets do. */}
          <AgentMenu
            ref={toolbarFit.agentRef}
            compact={toolbarFit.fit > 0}
            onSelectClose={focusComposer}
            enabled={activeAgentMode}
            disabled={!canUseAgent}
            computer={canUseAgent ? computer.controls : undefined}
            files={agentFilesControls}
            onOpenScreen={chatId && screenOffered ? handleAgentOpenScreen : undefined}
            onSelect={handleAgentSelect}
          />
          {chatId && filesAccessOpen && (
            <Suspense fallback={null}>
              <FilesAccessDialog
                chatId={chatId}
                open={filesAccessOpen}
                onOpenChange={(open) => { setFilesAccessOpen(open); if (!open) requestAnimationFrame(focusComposer) }}
              />
            </Suspense>
          )}
          {chatId && screenOpen && (
            <Suspense fallback={null}>
              <WorkspaceScreenDialog
                chatId={chatId}
                open={screenOpen}
                onOpenChange={(open) => { setScreenOpen(open); if (!open) requestAnimationFrame(focusComposer) }}
              />
            </Suspense>
          )}

          {/* Attachments, presets, and agent stay usable while dictating; only the trailing actions flip to the dictation bar. */}
          {/* While dictating, reserve room for a readable waveform; presets collapse rather than squeeze it. */}
          <div ref={toolbarFit.spacerRef} className={cn(
            'grid flex-1 transition-[min-width] duration-[260ms] ease-[cubic-bezier(0.65,0,0.35,1)] motion-reduce:transition-none',
            dictationState !== 'idle' ? 'min-w-44' : dictationEnabled ? 'min-w-[4.25rem]' : 'min-w-8',
          )}>
          <div
            ref={composerToolbarRef}
            className="composer-toolbar-face flex min-w-0 items-center justify-end gap-1"
            data-face="draft"
            data-active={dictationState === 'idle'}
            inert={dictationState !== 'idle'}
          >
          {dictationEnabled && <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={!desktopCanMutate}
                onClick={startDictation}
                className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                aria-label={t('chat.dictate')}
              >
                <Mic className="size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{t('chat.dictate')}</TooltipContent>
          </Tooltip>}

          {primaryAction === 'stop' ? (
            <Button
              size="icon-sm"
              className="rounded-full"
              disabled={!desktopCanMutate}
              onFocus={() => { stopFocusedRef.current = true }}
              onBlur={(event) => { if (event.relatedTarget) stopFocusedRef.current = false }}
              onClick={() => streamingResponseId && stopStreaming(streamingResponseId)}
              aria-label={t('chat.stopGenerating')}
            >
              <Square className="size-3 fill-current" />
            </Button>
          ) : (
            <Button
              size="icon-sm"
              className="rounded-full"
              onClick={() => void submit()}
              disabled={!canSend || shelfBusy}
              aria-label={messageEdit ? t('chat.saveAndResend') : t('chat.sendMessage')}
            >
              {submitting ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
            </Button>
          )}
        </div>
        {dictationEnabled && (
          <div
            ref={dictationToolbarRef}
            className="composer-toolbar-face"
            data-face="dictation"
            data-active={dictationState !== 'idle'}
            inert={dictationState === 'idle'}
          >
            <DictationBar
              phase={dictationState}
              stream={dictationStream}
              startedAt={dictationStartedAt}
              onCancel={cancelDictation}
              onConfirm={stopDictation}
            />
          </div>
        )}
          </div>
        </div>
        {queueError && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{queueError}</p>}
        {dictationError && <p role="alert" className="px-4 pb-3 text-xs text-destructive">{dictationError}</p>}
      </div>
    </div>
  )
}

const EMPTY_SHELF_ROWS: import("@pulpo/client-core").LocalShelvedDraft[] = []
const EMPTY_SHELF_SNAPSHOT = () => EMPTY_SHELF_ROWS
const EMPTY_SUBSCRIBE = () => () => undefined
