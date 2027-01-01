import { findToolUsageLimitFailure, imageBatchNeedsWorkspace, DEFAULT_FILE_ACCESS_MODE, DEFAULT_MAX_INLINE_IMAGES, type ToolUsageLimitFailure } from '@pulpo/contracts';
import { speechPlayback, readAloud } from '../features/speech/playback';
import { canReadMessageAloud } from '../features/speech/availability';
import { saveSpeechToFiles, shareSpeechAudio } from '../features/speech/save';
import { SPEECH_SEEK_SECONDS, nextSpeechRate, speechRateLabel, speechTimeLabel, type SpeechProgress } from '@pulpo/client-core';
import { INITIAL_TRANSCRIPT_ROWS, hasLargeInitialMessage, transcriptListMessages, usesBottomAnchoredTranscript } from '../features/chat/transcriptWindow';
import { timelineSegmentKeys } from '../features/chat/timelineKeys';
import { createReaderAnchor, type ReaderAnchor } from '../features/chat/readerAnchor';
import { reportChatFailure } from '../features/chat/failureNotice';
import { hasChatSelectionObserver, recordChatSelection, hasTranscriptPositionObserver, recordTranscriptPosition } from '../features/chat/selectionTiming';
import { isOutOfUsageMessage, isUsageLimitMessage, isUsageLimitRejection, responseErrorMessage, toolUsageLimitNoticeText, usageLimitNoticeText } from '../features/usage-limits/errors';
import { SignupPromoChatAction } from '../features/credits/SignupPromoChatAction';
import { SignupPromoBanner } from '../features/credits/SignupPromoBanner';
import { useCreditsAvailable, useOpenWebBilling } from '../features/credits/useCredits';
import { prepareChatSelection } from '../data/prepareChat';
import { createDrawerTransition } from '../features/chat/drawerTransition';
import { protectTranscript } from '../data/transcriptResidency';
import { importPickedFile, incomingFiles, releaseImportedFile } from '../native/incomingFiles';
import { useIncomingFileImport } from '../features/chat/useIncomingFileImport';
import { incomingFileAttachment } from '../features/chat/incomingFileAttachment';
import { pastedFileAttachments, type PastedFiles } from '../features/chat/pastedFileAttachments';
import { importedFileAttachment, importPickedFiles, pickedFileImports, type PreparingAttachment } from '../features/chat/pickedFileImport';
import { cameraPhotoAttachment, libraryPhotoAttachments } from '../features/chat/pickedPhotoAttachments';
import { trackAttachmentDownload, useAttachmentDownloads, withDelayedNotice } from '../features/chat/attachmentDownloads';
import { registerPickerRecovery, withPickerRecovery } from '../native/pickerRecovery';
import { NO_PENDING_PICKS, pendingAttachmentPicks, runAttachmentPick, type PendingAttachmentPick } from '../features/chat/pendingAttachmentPicks';
import { usePendingAttachmentPicks } from '../features/chat/usePendingAttachmentPicks';
import { ComposerPasteView } from '../native/ComposerPasteView';
import { FocusGate } from '../native/FocusGate';
import { InvertedWheelView } from '../native/InvertedWheelView';
import { UprightScrollRelay } from '../native/UprightScrollRelay';
import { useShortcutInbox } from '../shortcuts/inbox';
import { hardwareKeyboardAttached, listenForKeyboardCommands, setEscapeShortcutAvailable, setSendWithEnterShortcut, setStopShortcutAvailable, useInputDevices, type KeyboardCommand } from '../shortcuts/keyboard';
import { useAssistantLinkInbox } from '../features/assistant/links';
import { shortcutsScope } from '../shortcuts/native';
import { useDictation } from '../features/chat/useDictation';
import { DictationCancelButton, LiveDictationStrip } from '../features/chat/DictationStrip';
import { useDictationToolbarStyle } from '../features/chat/dictationMotion';
import { createComposerInputStore, useComposerHasText, useComposerInputText, useComposerInputValue, useComposerReferences, type ComposerInputStore } from '../features/chat/composerInputStore';
import { createUnavailableModelCache, formatToolStepDetails, useActiveElapsedMs } from '../features/chat/messageRenderHelpers';
import { responseMetaLabel } from '../features/chat/responseCost';
import { markdownToPlainText } from '../features/chat/plainText';
import { copyWithConfirmation, openMarkdownLink } from '../components/markdownActions';
import { markdownLinkTarget } from '../components/markdownLinks';
import { clearTextSelection, endTextSelectionForTouch, selectMessageTextInPlace, useSelectingMessageText } from '../features/chat/textSelection';
import { ToolImagePreview } from '../components/ToolImagePreview';
import { localComposerDraftId, mergePendingAttachments } from '@pulpo/client-core';
import { collapseIntermediateReplies, collapsedWorkDurationMs, initialActivityTiming } from '@pulpo/client-core';
import { mobileShelf, durableShelfAttachments, shelfComposerAttachments } from '../features/chat/shelf';
import { useAppTheme } from './src/theme';
import { MaterialSearchField, MaterialSuggestionButton, MaterialNavigationRow, MaterialButton, MaterialContextMenu, MaterialDialog, MaterialExtendedFab, MaterialIconButton, MaterialLoading, MaterialMenu, type Action as MaterialAction } from '../platform/MaterialUI';
import type { MenuAnchor, SearchFieldHandle } from '../platform/MaterialUI.types';
import { chatPaneSideInsets } from '../platform/androidLayout';
import { menuAccessibilityActions } from '../platform/menuAccessibility';
import { ContextMenuTarget } from '../native/ContextMenuTarget';
import { materialTypeScale } from '../platform/materialTypography';
import { promptText, showActions, showAlert } from '../platform/materialActions';
import { pressMenuAnchor } from '../platform/menuAnchor';
import { AppPressable, SCROLL_PRESS_DELAY } from '../platform/AppPressable';
import { longPressDuration } from '../platform/longPress';
import { announce, useAccessibilityAnnouncement } from '../platform/accessibilityAnnouncement';
import { NativeMenuPicker } from '../platform/NativeMenuPicker';
import { materialSelectionColors } from '../platform/selectionColors';
import { refreshAccessibilityFrames } from '../native/accessibilityFrames';
import { QueuedMessagesView } from '../native/QueuedMessagesView';
import { AgentModeMenuView } from '../native/AgentModeMenuView';
import { largeContentViewer } from '../native/largeContentViewer';
import { StatusBarGradientView } from '../native/StatusBarGradientView';
import { openAttachmentFile } from '../native/openFile';
import { printMarkdown } from '../native/printMarkdown';
import { shareLocalFile } from '../native/shareFile';
import { enqueueMessage, mutateQueuedMessage, shouldQueueMessage } from '../features/chat/messageQueue';
import type { MobileQueuedMessage } from '../types';
import { mobileComposerSync } from '../features/chat/composerSync';
import { useComposerSync } from '../features/chat/useComposerSync';
import { temporaryChatColors } from '../features/chat/temporaryColors';
import { submitComposerDraft } from '../features/chat/composerSubmission';
import { idSchema, type ComposerState, type FileNode } from '@pulpo/contracts';
import {
  createContext,
  forwardRef,
  Fragment,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
  type RefObject,
  type ReactNode,
  type SetStateAction,
} from 'react';
import {
  type AccessibilityActionEvent,
  AccessibilityInfo,
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Appearance,
  AppState,
  BackHandler,
  type ColorValue,
  DynamicColorIOS,
  findNodeHandle,
  FlatList,
  type FlatListProps,
  type GestureResponderEvent,
  I18nManager,
  Image,
  Keyboard,
  Linking,
  Modal,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  PlatformColor,
  ScrollView,
  type ScrollViewProps,
  RefreshControl,
  SectionList,
  Share,
  StyleSheet,
  Text as RNText,
  TextInput,
  type TextProps,
  type ImageSourcePropType,
  type LayoutChangeEvent,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  Button as SwiftUIButton,
  ContextMenu as SwiftUIContextMenu,
  ControlGroup as SwiftUIControlGroup,
  Divider as SwiftUIDivider,
  HStack as SwiftUIHStack,
  Host as SwiftUIHost,
  Image as SwiftUIImage,
  Label as SwiftUILabel,
  Menu as SwiftUIMenu,
  RNHostView as SwiftUIRNHostView,
  Section as SwiftUISection,
  Spacer as SwiftUISpacer,
  Text as SwiftUIText,
  TextField as SwiftUITextField,
  type TextFieldRef as SwiftUITextFieldRef,
  useNativeState,
} from '@expo/ui/swift-ui';
import {
  accessibilityAddTraits as swiftUIAccessibilityAddTraits,
  accessibilityHint as swiftUIAccessibilityHint,
  accessibilityInputLabels as swiftUIAccessibilityInputLabels,
  accessibilityLabel as swiftUIAccessibilityLabel,
  background as swiftUIBackground,
  buttonBorderShape,
  buttonStyle,
  contentShape,
  controlSize,
  disabled as swiftUIDisabled,
  foregroundStyle,
  font,
  frame,
  glassEffect as swiftUIGlassEffect,
  labelStyle,
  lineLimit,
  menuActionDismissBehavior,
  minimumScaleFactor,
  dynamicTypeSize,
  padding,
  resizable,
  shapes,
  textFieldStyle,
  tint,
} from '@expo/ui/swift-ui/modifiers';
import { glassButtonStyle, liquidGlassAvailable } from '../platform/glass';
import { Haptics, setHapticsEnabled } from '../platform/haptics';
import { showSnackbar, useSnackbarBottomInset } from '../platform/snackbar';
import { GlassView, isGlassEffectAPIAvailable } from 'expo-glass-effect';
import * as Clipboard from 'expo-clipboard';
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useNetworkOffline } from '../providers/useNetworkOffline';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from '../platform/SymbolView';
import { PulsingIcon, SpinningLoader } from '../components/SpinningLoader';
import { DarkTheme as NavigationDarkTheme, DefaultTheme as NavigationLightTheme, NavigationContainer, useIsFocused, useNavigation } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackNavigationProp, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import { findCostLimitItem, workspaceContinueWithoutAgentAvailableAtMs, type CostLimitItem, type DataRetentionTag, type FilesPermissionDecision, type FilesPermissionItem, type PhoneConfirmationDecision, type PhoneConfirmationItem } from '@pulpo/contracts';
import { DataRetentionBadge } from '../components/DataRetentionBadge';
import Brain from 'lucide-react-native/icons/brain';
import XCircle from 'lucide-react-native/icons/circle-x';
import FolderCheck from 'lucide-react-native/icons/folder-check';
import FolderClock from 'lucide-react-native/icons/folder-clock';
import FolderSearch from 'lucide-react-native/icons/folder-search';
import FolderX from 'lucide-react-native/icons/folder-x';
import Ghost from 'lucide-react-native/icons/ghost';
import Hourglass from 'lucide-react-native/icons/hourglass';
import Minimize2 from 'lucide-react-native/icons/minimize-2';
import Monitor from 'lucide-react-native/icons/monitor';
import Pause from 'lucide-react-native/icons/pause';
import History from 'lucide-react-native/icons/rotate-ccw-clock';
import Server from 'lucide-react-native/icons/server';
import StepForward from 'lucide-react-native/icons/step-forward';
import Wrench from 'lucide-react-native/icons/wrench';
import { Gesture, GestureDetector, PointerType, State as GestureState } from 'react-native-gesture-handler';
import {
  KeyboardChatScrollView,
  KeyboardController,
  KeyboardEvents,
  KeyboardStickyView,
  type KeyboardChatScrollViewRef,
  useKeyboardState,
  useReanimatedKeyboardAnimation,
} from 'react-native-keyboard-controller';
import Reanimated, {
  cancelAnimation,
  interpolate,
  interpolateColor,
  runOnJS,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets, type Edge } from 'react-native-safe-area-context';
import type { RootStackParamList } from './src/navigation';
import {
  EMPTY_PROTOTYPE_MESSAGES,
  selectChatDetailLoaded,
  selectChatMessages,
  selectChatQueuedMessages,
  usePrototypeStore,
} from './src/store/prototypeStore';
import { MoveToFolderSheet } from './src/components/MoveToFolderSheet';
import type { ActivityStep, PrototypeMessage, PrototypeModel, ResponseBranch } from './src/domain';
import { chatRemovalBehavior } from './src/chatRemoval';
import { buildDisplayModelMap, modelSubtitle, reconcileComposerModelId, resolveDisplayModel } from './src/modelIdentity';
import { useSessionStore } from '../store/session';
import type { ServerChat } from '../types';
import { apiRequest, ApiError } from '../api/client';
import { useFollowStartedChat } from '../features/chat/useFollowStartedChat';
import { clearProductionScope, hydrateProductionChatPreview, hydrateProductionScope, insertDuplicatedChat, ProductionBridge, refetchChatDetail, refetchChatList, refetchModelCatalog } from './src/production/ProductionBridge';
import { productionActions, runProductionAction } from './src/production/productionActions';
import { applyConfirmedMessageDeletion, cacheOptimisticBranch, cacheOptimisticTurn, discardOptimisticChat, failOptimisticTurn, rejectOptimisticTurn } from './src/production/optimisticResponses';
import { activateOptimisticBranch } from './src/production/optimisticBranches';
import { cacheNamespace, cacheOpenedChat, deleteResponseCursor, loadDraft, saveDraft } from '../data/database';
import { queryKeys } from '../data/queries';
import { enqueueCacheWrite } from '../data/writeBehind';
import { openSharePreview } from '../features/chat/shareTarget';
import { SharePreviewModal } from '../features/chat/SharePreviewModal';
import { useShareLinkInbox } from '../features/chat/shareLinks';
import { drawerPanDecision, modalDrawerTranslation } from '../features/chat/drawerGesture';
import { LAST_LOCATION_RESTORE_DEADLINE_MS, forgetLastLocation, lastLocationScreen, rememberLastLocation, takeLastLocation, type LastLocation } from '../features/chat/lastLocation';
import { useSubpageBack } from '../platform/useSubpageBack';
import { activateBranch as activateServerBranch, answerFilesPermission, continuePastCostLimit, continueResponse as continueServerResponse, continueWithoutAgent, deleteMessageCascade as deleteServerMessage, cachedAttachmentThumbnailUri, deleteUnreferencedAttachment, downloadAttachment, downloadAttachmentThumbnail, duplicateChat as duplicateServerChat, editMessage as editServerMessage, evictCachedAttachmentThumbnail, persistChat as persistServerChat, regenerateResponse as regenerateServerResponse, reportMessage as reportServerMessage, sendMessage as sendServerMessage, shareAttachment as shareServerAttachment, startChat as startServerChat, stopResponse, uploadAttachment } from '../features/chat/api';
import { attachmentUploadErrorMessage } from '../features/chat/attachmentUploadError';
import { subscribeToResponse, useRealtimeStore } from '../providers/realtimeStore';
import { shouldShowConnectionBanner } from '../providers/realtimeConnection';
import { ConnectionStatus } from '../features/chat/ConnectionStatus';
import { existingChatFocusTarget, startComposerFocusTransition } from '../providers/composerAutoFocus';
import { usePreferencesStore } from '../store/preferences';
import { FAVORITES_SECTION, resolveModelMenu } from '../features/chat/modelMenu';
import { ModelSearchSheet } from '../features/chat/ModelSearchSheet';
import { matchHistoryChats, useHistoryMessageSearch } from '../features/chat/historySearch';
import { ComposerExpandedEditor } from '../features/chat/ComposerExpandedEditor';
import { COMPACT_CHAT_WINDOW_HEIGHT, composerInputMaxHeight, composerTranscriptReserve } from '../features/chat/composerSizing';
import { aiIconSource, useCatalogIconCacheRevision } from './src/production/AiIconAssets';
import { SafeMarkdown } from '../components/SafeMarkdown';
import { ChatColumnWidthContext } from '../components/chatColumnWidth';
import { CalculatorSendContext } from '../features/calculator/send';
import { canContinueAgentOutput, citationKey, responseWebSources, seedContinuedAgentOutput } from '@pulpo/contracts';
import { AssistantMarkdown } from '../features/quiz/AssistantMarkdown';
import { QuizComposerContext } from '../features/quiz/composer';
import { ReplyComposerContext } from '../features/chat/replyQuote';
import { isQuizFileName } from '@pulpo/client-core/quiz';
import { ModelWarningBanner } from './src/components/ModelWarningBanner';
import { LoadStateNotice } from './src/components/LoadStateNotice';
import { markLaunchContentReady } from '../providers/launchSplash';
import type { ServerLoadStatus } from './src/production/loadStatus';
import { AttachmentImageViewer, type AttachmentImagePreviewItem, type AttachmentImageThumbnailSource, type AttachmentImageTransitionOrigin } from '../components/AttachmentImageViewer';
import { filesCapability, useFilesCapabilityRefresh, useFilesEnabled } from '../features/files/availability';
import { filesLinkWebFallback, openFilesLinkInApp, parseFilesLink, useFilesLinkInbox } from '../features/files/links';
import { openInCustomTab } from '../native/customTab';
import { trashFolderRef } from '../features/trash/folder';
import { FILE_ACCESS_MODES, FILE_CHANGE_MODE_LABELS, useChatFilesAccess } from '../features/files/chatScope';
import { FileChangesCard } from '../features/files/components/FileChangesCard';
import { ChatFilesAccessSheet } from '../features/files/components/ChatFilesAccessSheet';
import { FileReferenceBar } from '../features/files/components/FileReferenceBar';
import { FileReferenceCard, type FileReferenceCardAppearance } from '../features/files/components/FileReferenceCard';
import { sentMessageParts, sentMessageReadableText } from '../features/files/messageReferences';
import { useFileReferencePicker } from '../features/files/scopePicker';
import { addComposerReferences, composerMessageText, mediaMimeType, removeComposerReference } from '@pulpo/client-core/files';
import { appendComposerText, composerTextEnd, draftPreviewText, draftReferenceNames, quoteComposerText, withComposerText } from '../features/files/composerDraft';
import { fileReferenceHref, type FileReference } from '@pulpo/contracts';
import { openLocalFile, useOpenFileItem } from '../features/files/open';
import { FileImagePreviewHost } from '../features/files/components/FileImagePreviewHost';
import { fileOpenTarget } from '../features/files/itemActions';
import { FilesToastHost } from '../features/files/components/FilesToastHost';
import { FolderPickerSheet } from '../features/files/components/FolderPickerSheet';
import { saveAttachmentToFiles } from '../features/files/api';
import { FileAppearanceSheet } from '../features/files/components/FileAppearanceSheet';
import { useItemAppearance } from '../features/files/itemAppearance';
import { filesErrorMessage } from '../features/files/display';
import { useFileOperations } from '../features/files/operations';
import { enqueueUploadsWithNotice, pickUploads } from '../features/files/uploads';
import { useFilesToasts } from '../features/files/toasts';
import { promptUrlImport, useUrlImportEnabled } from '../features/files/urlImport';
import { sidebarItemActions, sidebarItemTapOpens, type SidebarItemActionId } from '../features/sidebar/actions';
import { SidebarHeading } from '../features/sidebar/components/SidebarHeading';
import { SidebarMessageRow, SidebarNodeRow, type SidebarRowStyles } from '../features/sidebar/components/SidebarNodeRow';
import { sidebarIndent } from '../features/sidebar/layout';
import { useSidebarExpansion } from '../features/sidebar/expansion';
import { sidebarItemsFloor, useSidebarOperations, type SidebarTarget } from '../features/sidebar/operations';
import { sidebarKeys, useSidebarListings, useSidebarState } from '../features/sidebar/queries';
import { buildSidebarTree, descendantFolderIds, folderOutline, type SidebarRow, type SidebarSection } from '../features/sidebar/tree';
import { useFilesNamespace } from '../features/files/useFilesNamespace';
import { filesQueryKeys, lookUpFileNode } from '../features/files/queries';
import { fileChangesItem } from '@pulpo/client-core/files';
import { spokenTimeAgo, timeAgo } from '../features/chat/format';
import {
  MAX_COMPOSER_ATTACHMENTS,
  attachmentMetadata,
  attachmentVisualKind,
  fitAttachmentPreviewSize,
  formatAttachmentSize,
  isImageAttachment,
  selectAttachmentBatch,
  type AttachmentVisualKind,
} from '../features/chat/attachmentExperience';
import {
  attachmentSendPolicy,
  cleanupServerIdOnRemoval,
  settleUploadFailure,
  settleUploadSuccess,
  startUploadAttempt,
  type CoordinatedUpload,
  type CoordinatedUploadState,
} from '../features/chat/attachmentUploadCoordinator';
import { agentModeRestriction } from '../features/chat/agentRequirement';
import { rejectedTurnForMessage, sendTarget } from '../features/chat/rejectedSends';
import { detachRejectedTurn } from './src/production/optimisticResponses';
import { imagePreviewGroup, initialNativeImageSource, previewFallbackMessage, previewSource } from '../features/chat/attachmentPreviewPolicy';
import {
  createOptimisticSendIdentity,
  readyTranscriptAttachments,
  restoreLatestDraft,
  stagedTranscriptAttachments,
} from '../features/chat/optimisticAttachmentSend';
import { chatGenerationSelections, discardPendingStart, enterDraftPresets, generationDefaultsWithChoice, settlePendingStart, type PendingStart, generationSummary, resolveGenerationSelections, type GenerationSelections } from '../features/chat/generationOptions';
import { composerGenerationAction, selectedAssistantStatus, selectedInFlightResponseId } from '../features/chat/generationControls';
import {
  cacheComposerDraft,
  cachedComposerDraft,
  composerDraftScope,
  deleteCachedComposerDraft,
} from '../features/chat/composerDraftCache';
import {
  historyChatSections,
  historyChatAccessibilityLabel,
  resolveHistoryChatExpiryMenuAction,
  createHistoryProjector,
  topChatSortOrder,
  visibleHistoryChats,
  type HistoryChatExpiryMenuAction,
  type HistoryChatSummary,
} from '../features/chat/history';
import { activityDurationMs, activityUsesApps, buildLegacyMessageTimeline, buildMessageTimeline, completedActivityLabel, computerWorkspaceLabel, filesPermissionLabel, filesPermissionPlace, pendingFilesPermission, pendingPhoneConfirmation, phoneConfirmationIsLive, phoneConfirmationLabel, promptedFilesPermission, promptedPhoneConfirmation, promptExpiryLabel, timelineActivityIsActive, usedWorkspaceScreen, waitingPhoneConfirmation, workspaceIsActive, type TimelineSegment, type TimelineStep } from '../features/chat/timeline';
import { answerPhoneConfirmation, beginPhoneSession, buildPhoneSelection, endPhoneSession, trackPhoneSessionForResponse, usePhoneToolsStore } from '../features/phone-tools';
import { useWorkspaceScreenViewer } from '../features/workspace-screen/store';
import { toolActivityPresentation } from '../features/chat/toolActivityPresentation';
import { CHAT_RESUME_FOLLOW_THRESHOLD, CHAT_SCROLL_TO_BOTTOM_THRESHOLD, type ChatViewportMetrics, chatBottomDistance, chatLandingKeyboardTranslation, chatKeyboardBlankSpace, isNearChatBottom, resolveKeyboardLayoutProgress, shouldFollowChatContent, shouldResumeChatFollow } from '../features/chat/viewport';
import {
  nextChatStartsTemporary,
  resolveChatHeaderAction,
  resolveChatHeaderControl,
  resolveChatLandingBadge,
  type ChatHeaderLeadingAction,
  type ChatHeaderTrailingAction,
} from '../features/chat/headerAction';
import { copyFile, supportsFileClipboard } from '../native/fileClipboard';
import { saveFileToDevice, saveFileToDeviceLabel, saveImageToPhotos, supportsSaveToDevice, supportsSaveToPhotos } from '../native/fileSaving';
import {
  AttachmentPreviewError,
  previewImages as previewNativeImages,
  supportsNativeImageGallery,
  updatePreviewImage as updateNativePreviewImage,
} from '../native/attachmentPreview';
import { startAuthKeyboardHandoff } from '../auth/keyboardHandoff';
import {
  HistoryChatContextMenuView,
  type HistoryChatContextMenuAction,
} from '../native/HistoryChatContextMenuView';
import { TemporaryChatHeaderView as PersistentNativeTemporaryChatHeaderView } from '../native/TemporaryChatHeaderView';
import {
  CHAT_CONTENT_MAX,
  DRAWER_MAX_WIDTH,
  DRAWER_TRAILING_PEEK,
  responsiveHorizontalPadding,
  transcriptColumnWidth,
  usesAssistantSideRail,
  usesPersistentSidebar,
} from '../responsive';
import { persistentSidebarWidth } from '../displayGeometry';
import { useVerticalBar, useVerticalFold } from '../providers/displayGeometryContext';

const CHAT_COMPOSER_BOTTOM_PADDING = 156;
/** A sent message takes at most this share of the chat's column, and its bubble this share of that. */
const USER_MESSAGE_MAX_PERCENT = 88;
const USER_BUBBLE_MAX_PERCENT = 85;
const USER_BUBBLE_PADDING = 15;
const CHAT_COMPOSER_MESSAGE_GAP = 12;
const SCROLL_LANDING_BOTTOM_PADDING = 220;

type ChatScrollViewProps = ScrollViewProps & {
  inverted?: boolean;
  onContentInsetChange?: (insets: { top: number }) => void;
  composerPadding: SharedValue<number>;
  blankSpace: SharedValue<number>;
  freezeKeyboardLayout: boolean;
  keyboardOffset: number;
};

const ChatScrollView = forwardRef<KeyboardChatScrollViewRef, ChatScrollViewProps>(({
  blankSpace,
  composerPadding,
  freezeKeyboardLayout,
  keyboardOffset,
  ...props
}, ref) => (
  <KeyboardChatScrollView
    {...props}
    automaticallyAdjustContentInsets={false}
    blankSpace={blankSpace}
    extraContentPadding={composerPadding}
    contentInsetAdjustmentBehavior="never"
    freeze={freezeKeyboardLayout}
    keyboardLiftBehavior="whenAtEnd"
    offset={keyboardOffset}
    ref={ref}
  />
));

ChatScrollView.displayName = 'ChatScrollView';

function chatScrollMetrics(event: NativeSyntheticEvent<NativeScrollEvent>, inverted: boolean): ChatViewportMetrics {
  const { contentOffset, contentInset, contentSize, layoutMeasurement } = event.nativeEvent;
  return {
    inverted,
    insetTop: contentInset.top,
    offsetY: contentOffset.y,
    contentHeight: contentSize.height,
    viewportHeight: layoutMeasurement.height,
  };
}

/** Touching the chat hides the on-screen keyboard; typing on a hardware keyboard carries on in the composer. */
/** How far (dp) a scroll without a drag must move the chat before it ends a text selection. */
const WHEEL_SELECTION_CLEAR_DISTANCE = 4;

function dismissOnScreenKeyboard(): void {
  if (!hardwareKeyboardAttached()) Keyboard.dismiss();
}

function systemKeyboardIsVisible(): boolean {
  return Keyboard.isVisible() || KeyboardController.isVisible() || Keyboard.metrics() != null;
}

function systemColor(ios: string, android: string, fallback: string): ColorValue {
  if (Platform.OS === 'ios') return PlatformColor(ios);
  if (Platform.OS === 'android') return PlatformColor(android);
  return fallback;
}

function readableColor(light: string, dark: string, android: string, fallback = light, highContrast?: { light: string; dark: string }): ColorValue {
  // Increase Contrast picks the high-contrast variants, as it does for system colors.
  if (Platform.OS === 'ios') return DynamicColorIOS({ light, dark, highContrastLight: highContrast?.light, highContrastDark: highContrast?.dark });
  if (Platform.OS === 'android') return PlatformColor(android);
  return fallback;
}

// Native semantic colors automatically follow the device's appearance and contrast settings.
const COLORS = {
  background: systemColor('systemBackground', '@color/pulpo_surface', '#ffffff'),
  panel: systemColor('secondarySystemBackground', '@color/pulpo_container', '#f2f2f7'),
  card: systemColor('secondarySystemGroupedBackground', '@color/pulpo_container', '#ffffff'),
  secondary: systemColor('tertiarySystemFill', '@color/pulpo_container', '#d1d1d6'),
  elevated: systemColor('secondarySystemBackground', '@color/pulpo_container', '#f2f2f7'),
  line: systemColor('separator', '@color/pulpo_outline', '#c6c6c8'),
  lineSoft: systemColor('opaqueSeparator', '@color/pulpo_outline', '#c6c6c8'),
  text: systemColor('label', '@color/pulpo_text', '#000000'),
  textSoft: systemColor('label', '@color/pulpo_text', '#000000'),
  muted: readableColor('#68686F', '#A1A1A8', '@color/pulpo_secondary', undefined, { light: '#48484E', dark: '#C7C7CC' }),
  dim: systemColor('tertiaryLabel', '@color/pulpo_secondary', '#3c3c434d'),
  fill: systemColor('tertiarySystemFill', '@color/pulpo_container', '#7676801f'),
  fillStrong: systemColor('secondarySystemFill', '@color/pulpo_container', '#78788029'),
  accent: systemColor('systemBlue', '@color/pulpo_primary', '#007aff'),
  // systemBlue is 4.0:1 on white, too faint for small text links.
  link: readableColor('#0062CC', '#409CFF', '@color/pulpo_primary', undefined, { light: '#0040DD', dark: '#6CB4FF' }),
  positive: systemColor('systemGreen', '@color/pulpo_primary', '#34c759'),
  critical: readableColor('#C5221F', '#FF8A84', '@color/pulpo_error', undefined, { light: '#A91511', dark: '#FFB0AB' }),
  criticalAction: readableColor('#A91511', '#FFB0AB', '@color/pulpo_error', undefined, { light: '#8A0E0B', dark: '#FFCCC8' }),
  warning: readableColor('#A24B00', '#FFB15A', '@color/pulpo_primary', undefined, { light: '#7A3800', dark: '#FFCC8F' }),
  // Teal for chat expiry; #14B8A6 is only 2.5:1 on white.
  expiry: readableColor('#0F766E', '#14B8A6', '@color/pulpo_primary', '#0F766E', { light: '#0B5D57', dark: '#5EEAD4' }),
  foregroundOnAccent: Platform.OS === 'android' ? PlatformColor('@color/pulpo_on_primary') : '#ffffff',
  mono: Platform.select({ ios: 'Menlo', default: 'monospace' }) as string,
};

const DRAWER_ACTION_HEIGHT = 46;
// iPhone Duo gives the top edge no inset, so headers there drop this far to clear the
// screen's rounded corners, which also lines them up with the vertical bar's clock.
const HEADER_CORNER_DROP = 6;
// Extends a small text button's touch target to at least 44 points. Android gives the button real
// 48 dp bounds instead (styles.textButton), which its ripple and TalkBack focus then cover.
const TEXT_BUTTON_HIT_SLOP = Platform.OS === 'android' ? undefined : { top: 13, bottom: 13, left: 8, right: 8 };
// Extends a compact control's touch target past 44 points, and 48 dp on Android.
const CONTROL_HIT_SLOP = { top: 13, bottom: 13, left: 8, right: 8 };
// Android: an icon-only target ripples unbounded, as Material icon buttons do.
const ICON_BUTTON_RIPPLE = { borderless: true } as const;
const REMOVE_ATTACHMENT_RIPPLE = { borderless: true, radius: 18 } as const;
const COMPACT_DRAWER_HEIGHT = 700;
// Material's modal drawer scrim: black at 32% over the content once the drawer is fully open.
const DRAWER_SCRIM_OPACITY = 0.32;
const TOUCH_POINTER = PointerType.TOUCH;
const ACTIVE_GESTURE = GestureState.ACTIVE;

type AppTheme = 'System' | 'Light' | 'Dark';
type AppTextSize = 'Default' | 'Large' | 'Extra Large';
type AppPreferences = {
  theme: AppTheme;
  setTheme: (theme: AppTheme) => void;
  textSize: AppTextSize;
  setTextSize: (size: AppTextSize) => void;
  showReasoning: boolean;
  setShowReasoning: (enabled: boolean) => void;
  haptics: boolean;
  setHaptics: (enabled: boolean) => void;
};

const TextSizeContext = createContext<AppTextSize>('Default');

const AppPreferencesContext = createContext<AppPreferences>({
  theme: 'System',
  setTheme: () => {},
  textSize: 'Default',
  setTextSize: () => {},
  showReasoning: true,
  setShowReasoning: () => {},
  haptics: true,
  setHaptics: () => {},
});

function AppPreferencesProvider({ children }: { children: ReactNode }) {
  const preferences = usePrototypeStore((state) => state.preferences);
  const setPreference = usePrototypeStore((state) => state.setPreference);
  const theme = ({ system: 'System', light: 'Light', dark: 'Dark' } as const)[preferences.theme];
  const textSize = ({ default: 'Default', large: 'Large', 'extra-large': 'Extra Large' } as const)[preferences.textSize];
  const showReasoning = preferences.showReasoning;
  const haptics = preferences.haptics;

  useEffect(() => {
    setHapticsEnabled(haptics);
  }, [haptics]);

  const setTheme = useCallback((nextTheme: AppTheme) => {
    setPreference('theme', nextTheme.toLowerCase() as 'system' | 'light' | 'dark');
    Appearance.setColorScheme(nextTheme === 'System' ? 'unspecified' : nextTheme.toLowerCase() as 'light' | 'dark');
  }, [setPreference]);
  const setTextSize = useCallback((nextSize: AppTextSize) => {
    setPreference('textSize', ({ Default: 'default', Large: 'large', 'Extra Large': 'extra-large' } as const)[nextSize]);
  }, [setPreference]);
  const setShowReasoning = useCallback((enabled: boolean) => setPreference('showReasoning', enabled), [setPreference]);
  const setHaptics = useCallback((enabled: boolean) => {
    setHapticsEnabled(enabled);
    setPreference('haptics', enabled);
  }, [setPreference]);
  const value = useMemo(() => ({
    theme,
    setTheme,
    textSize,
    setTextSize,
    showReasoning,
    setShowReasoning,
    haptics,
    setHaptics,
  }), [haptics, setHaptics, setShowReasoning, setTextSize, setTheme, showReasoning, textSize, theme]);

  return (
    <TextSizeContext.Provider value={textSize}>
      <AppPreferencesContext.Provider value={value}>{children}</AppPreferencesContext.Provider>
    </TextSizeContext.Provider>
  );
}

function useAppPreferences() {
  return useContext(AppPreferencesContext);
}

function Text({ style, ...props }: TextProps) {
  const textSize = useContext(TextSizeContext);
  if (textSize === 'Default') return <RNText {...props} style={style} />;
  const scale = textSize === 'Large' ? 1.12 : 1.25;
  const flattened = StyleSheet.flatten(style);
  const scaledStyle = {
    fontSize: flattened?.fontSize ? flattened.fontSize * scale : undefined,
    lineHeight: flattened?.lineHeight ? flattened.lineHeight * scale : undefined,
  };
  return <RNText {...props} style={[style, scaledStyle]} />;
}

type AccessibilityPreferences = {
  reduceMotion: boolean;
  reduceTransparency: boolean;
};

const AccessibilityPreferencesContext = createContext<AccessibilityPreferences>({
  reduceMotion: false,
  reduceTransparency: false,
});

function AccessibilityPreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<AccessibilityPreferences>({
    reduceMotion: false,
    reduceTransparency: false,
  });

  useEffect(() => {
    let mounted = true;
    Promise.all([
      AccessibilityInfo.isReduceMotionEnabled(),
      AccessibilityInfo.isReduceTransparencyEnabled(),
    ]).then(([reduceMotion, reduceTransparency]) => {
      if (mounted) setPreferences({ reduceMotion, reduceTransparency });
    });
    const motionSubscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (reduceMotion) => {
      setPreferences((current) => ({ ...current, reduceMotion }));
    });
    const transparencySubscription = AccessibilityInfo.addEventListener('reduceTransparencyChanged', (reduceTransparency) => {
      setPreferences((current) => ({ ...current, reduceTransparency }));
    });
    return () => {
      mounted = false;
      motionSubscription.remove();
      transparencySubscription.remove();
    };
  }, []);

  return (
    <AccessibilityPreferencesContext.Provider value={preferences}>
      {children}
    </AccessibilityPreferencesContext.Provider>
  );
}

function useAccessibilityPreferences() {
  return useContext(AccessibilityPreferencesContext);
}

type SymbolName = ComponentProps<typeof SymbolView>['name'];

type Model = { id: string; redirectTargetModelIds?: string[]; name: string; providerGroupId: string; provider: string; lab: string; icon: ImageSourcePropType; labIcon?: ImageSourcePropType; menuIcon?: ImageSourcePropType; tintColor?: ColorValue; detail: string; agentEnabled: boolean; dataRetention?: DataRetentionTag | null };
type ModelSection = string;
type Attachment = {
  id: string;
  name: string;
  uri: string;
  mimeType: string;
  size?: number;
  kind: 'image' | 'file';
  state?: CoordinatedUploadState;
  error?: string;
};
type ComposerAttachment = Attachment & CoordinatedUpload;
type PreparedAttachment = ComposerAttachment & { serverId: string; state: 'ready' };
type ComposerDraftIdentity = { scope: string; namespace: string | null; draftId: string };

const NEW_CHAT_DRAFT_ID = 'new';

function restoredComposerAttachments(
  draftId: string,
  attachments: ComposerAttachment[],
  latest: ReadonlyMap<string, ComposerAttachment>,
): ComposerAttachment[] {
  const ownerId = `draft:${draftId}`;
  const normalized = attachments.map((attachment) => ({
    ...attachment,
    ownerId: attachment.ownerId || ownerId,
    attempt: Number.isFinite(attachment.attempt) ? attachment.attempt : 0,
    managed: attachment.managed !== false,
    state: attachment.serverId
      ? 'ready' as const
      : attachment.state === 'uploading' ? 'local' as const : attachment.state,
  }));
  return restoreLatestDraft(normalized, latest);
}

function attachmentKind(name: string, mimeType: string): Attachment['kind'] {
  return isImageAttachment(name, mimeType) ? 'image' : 'file';
}

type Message = {
  id: string;
  chatId?: string;
  chatModelId?: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt?: number;
  requestReceivedAt?: string | null;
  firstReplyTextAt?: string | null;
  initialResponseDurationMs?: number;
  latencyMs?: number;
  modelId?: string;
  attachments?: Attachment[];
  thinkSeconds?: number;
  reasoning?: string;
  meta?: string;
  costMicros?: number;
  activity?: ActivityStep[];
  outputItems?: unknown[];
  status?: PrototypeMessage['status'];
  error?: string;
  branches?: ResponseBranch[];
  activeBranch?: number;
  agentMode?: boolean;
  canContinue?: boolean;
  presetSelections?: GenerationSelections;
};
type SendOptions = {
  presetSelections: GenerationSelections; agentEnabled: boolean; temporary: boolean; autoExpire: boolean;
  /** Dictation produced some of the message text (analytics only). */
  usedDictation?: boolean;
  /** Called synchronously when a rejection discards the chat this send started, before leaving it. */
  onStartDiscarded?: () => void;
};
type PrepareAttachments = () => Promise<PreparedAttachment[]>;
/** A send the server refused for a usage limit. It stays in the chat, and Try again sends it again. */
type RejectedSend = {
  chatId: string;
  inputMessageId: string;
  value: string;
  attachments: PreparedAttachment[];
  options?: Omit<SendOptions, 'onStartDiscarded'>;
  /** The send would have started the chat, which the server therefore never created. */
  startsChat: boolean;
};
const RejectedSendContext = createContext<(message: Message) => (() => void) | undefined>(() => undefined);

function automaticExpirationDeadline(preference: 'disabled' | '24h' | '7d', now = Date.now()): number | null {
  if (preference === '24h') return now + 86_400_000;
  if (preference === '7d') return now + 604_800_000;
  return null;
}
type MessageEditSession = {
  message: Message;
  originalAttachmentIds: Set<string>;
};
type ChatFollowSnapshot = {
  nearBottom: boolean;
  autoFollow: boolean;
  readerInteracting: boolean;
  tailPending: boolean;
  revision: number;
};

const UNAVAILABLE_MODEL: Model = {
  id: '',
  name: 'No model available',
  providerGroupId: 'pulpo',
  provider: 'Pulpo',
  lab: 'Pulpo',
  icon: require('./assets/pulpo-smiley.png'),
  detail: 'Ask an administrator to enable a model',
  agentEnabled: false,
};

/** How long Android keeps a chat being opened covered before showing its loading state instead. */
const CHAT_OPENING_COVER_TIMEOUT_MS = 8_000;

const LOADING_MODEL: Model = {
  ...UNAVAILABLE_MODEL,
  name: 'Loading models…',
  detail: 'Your available models are loading in the background',
};

const MODEL_CATALOG_ERROR_MODEL: Model = {
  ...UNAVAILABLE_MODEL,
  name: 'Couldn’t load models',
  detail: 'Check your connection and try again.',
};

function prototypeModelToLegacy(model: PrototypeModel, isDark: boolean): Model {
  const icon = aiIconSource(model.modelLogo ?? model.labLogo, isDark, model.modelCustomIcon);
  return { id: model.id, redirectTargetModelIds: model.redirectTargetModelIds, name: model.name, providerGroupId: model.providerGroupId, provider: model.provider, lab: model.lab, detail: model.description, icon, menuIcon: icon, labIcon: aiIconSource(model.labLogo, isDark, model.labCustomIcon), agentEnabled: model.agentEnabled, dataRetention: model.dataRetention ?? null };
}

const legacyMessageCache = new WeakMap<PrototypeMessage, { chatId: string; chatModelId: string; value: Message }>();

function prototypeMessageToLegacy(message: PrototypeMessage, chatId: string, chatModelId: string): Message {
  const cached = legacyMessageCache.get(message);
  if (cached?.chatId === chatId && cached.chatModelId === chatModelId) return cached.value;
  const reasoning = message.activity?.find((step) => step.kind === 'reasoning')?.detail;
  const value: Message = {
    id: message.id,
    chatId,
    chatModelId,
    role: message.role,
    text: message.branches?.[message.activeBranch ?? 0]?.text ?? message.text,
    createdAt: message.createdAt,
    requestReceivedAt: message.requestReceivedAt,
    firstReplyTextAt: message.firstReplyTextAt,
    initialResponseDurationMs: message.initialResponseDurationMs,
    latencyMs: message.latencyMs,
    modelId: message.modelId,
    attachments: message.attachments?.map((attachment) => ({
      id: attachment.id,
      name: attachment.name,
      uri: attachment.uri ?? '',
      mimeType: attachment.mimeType,
      size: attachment.sizeBytes,
      kind: attachment.kind,
      state: attachment.status === 'cached' ? 'ready' : attachment.status,
      error: attachment.error,
    })),
    thinkSeconds: message.activity?.length
      ? Math.max(1, Math.round(message.activity.reduce((sum, step) => sum + step.durationMs, 0) / 1000))
      : undefined,
    reasoning,
    meta: message.meta,
    costMicros: message.costMicros,
    error: message.error,
    activity: message.activity,
    outputItems: message.outputItems,
    status: message.status,
    branches: message.branches,
    activeBranch: message.activeBranch,
    agentMode: message.agentMode,
    canContinue: message.canContinue,
    presetSelections: message.presetSelections,
  };
  legacyMessageCache.set(message, { chatId, chatModelId, value });
  return value;
}

type SuggestedPrompt = { id: string; label: string; message: string };

const DEFAULT_SUGGESTED_PROMPTS: SuggestedPrompt[] = [
  { id: '1', label: 'What can you help me build today?', message: 'What can you help me build today?' },
  { id: '2', label: 'Explain how KV caching speeds up decoding', message: 'Explain how KV caching speeds up decoding' },
  { id: '3', label: 'Draft a terse commit message for a sidebar refactor', message: 'Draft a terse commit message for a sidebar refactor' },
  { id: '4', label: 'Compare mixture-of-experts vs dense models', message: 'Compare mixture-of-experts vs dense models' },
];

function pickSuggestedPrompts(items: SuggestedPrompt[], count: number): SuggestedPrompt[] {
  if (count <= 0 || items.length === 0) return [];
  const pool = [...items];
  const result: SuggestedPrompt[] = [];
  const uniqueCount = Math.min(count, pool.length);
  for (let index = 0; index < uniqueCount; index += 1) {
    result.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!);
  }
  while (result.length < count) result.push(items[Math.floor(Math.random() * items.length)]!);
  return result;
}

function Icon({ name, size = 20, color = COLORS.text, weight = 'regular' }: { name: SymbolName; size?: number; color?: ColorValue; weight?: ComponentProps<typeof SymbolView>['weight'] }) {
  return <SymbolView name={name} size={size} tintColor={color} weight={weight} />;
}

type NativeButtonSystemImage = NonNullable<ComponentProps<typeof SwiftUIButton>['systemImage']>;

function NativeComposerIconButton({
  label,
  systemImage,
  onPress,
  disabled = false,
  prominent = false,
}: {
  label: string;
  systemImage: NativeButtonSystemImage;
  onPress: () => void;
  disabled?: boolean;
  prominent?: boolean;
}) {
  const { styles } = useChatStyles();
  const colorScheme = useColorScheme();
  const prominentTint = colorScheme === 'dark' ? '#f2f2f7' : '#1c1c1e';
  const prominentForeground = colorScheme === 'dark' || disabled ? '#1c1c1e' : '#ffffff';
  return (
    <SwiftUIHost ignoreSafeArea="all" style={styles.nativeComposerActionHost}>
      <SwiftUIButton
        label={label}
        onPress={onPress}
        systemImage={systemImage}
        modifiers={[
          buttonBorderShape('circle'),
          controlSize('regular'),
          labelStyle('iconOnly'),
          ...(prominent ? [tint(prominentTint)] : []),
          ...(prominent ? [foregroundStyle(prominentForeground)] : []),
          swiftUIDisabled(disabled),
          swiftUIAccessibilityLabel(label),
          ...glassButtonStyle(prominent ? 'glassProminent' : 'glass'),
          // Stay inside the composer at accessibility sizes; touch and hold shows the label instead.
          dynamicTypeSize({ max: 'xxxLarge' }),
          largeContentViewer(label, systemImage),
        ]}
      />
    </SwiftUIHost>
  );
}

function NativeComposerShelfButton({ disabled, onPress }: { disabled: boolean; onPress: () => void }) {
  const { styles } = useChatStyles();
  return (
    <SwiftUIHost ignoreSafeArea="all" style={styles.nativeComposerShelfHost}>
      <SwiftUIButton onPress={onPress} modifiers={[
        buttonStyle('plain'),
        foregroundStyle('secondary'),
        swiftUIDisabled(disabled),
        swiftUIAccessibilityLabel('Shelve draft'),
        largeContentViewer('Shelve draft', 'archivebox'),
      ]}>
        <SwiftUIImage systemName="archivebox" size={18} modifiers={[
          frame({ width: 44, height: 44 }),
          contentShape(shapes.rectangle()),
        ]} />
      </SwiftUIButton>
    </SwiftUIHost>
  );
}

function NativeAttachmentMenu({ onTakePhoto, onPickPhotos, onPickFiles, onAddFromFiles }: {
  onTakePhoto: () => void;
  onPickPhotos: () => void;
  onPickFiles: () => void;
  /** Lets the agent work with Files items; absent where a chat cannot take Files. */
  onAddFromFiles?: () => void;
}) {
  const { styles } = useChatStyles();
  return (
    <SwiftUIHost ignoreSafeArea="all" style={styles.nativeComposerCircleHost}>
      <SwiftUIMenu
        label="Add attachment"
        systemImage="plus"
        modifiers={[
          buttonBorderShape('circle'),
          controlSize('regular'),
          labelStyle('iconOnly'),
          swiftUIAccessibilityLabel('Add attachment'),
          ...glassButtonStyle('glass'),
          dynamicTypeSize({ max: 'xxxLarge' }),
          largeContentViewer('Add attachment', 'plus'),
        ]}
      >
        <SwiftUIButton label="Take Photo" systemImage="camera" onPress={onTakePhoto} />
        <SwiftUIButton label="Photo Library" systemImage="photo.on.rectangle" onPress={onPickPhotos} />
        <SwiftUIButton label="Choose Files" systemImage="doc" onPress={onPickFiles} />
        {onAddFromFiles ? <SwiftUIDivider /> : null}
        {onAddFromFiles ? <SwiftUIButton label="Add from Files…" systemImage="folder.badge.plus" onPress={onAddFromFiles} /> : null}
      </SwiftUIMenu>
    </SwiftUIHost>
  );
}

function attachmentSymbol(kind: AttachmentVisualKind): SymbolName {
  const symbols: Record<AttachmentVisualKind, SymbolName> = {
    image: 'photo.fill',
    pdf: 'doc.richtext.fill',
    text: 'doc.text.fill',
    code: 'chevron.left.forwardslash.chevron.right',
    spreadsheet: 'tablecells.fill',
    presentation: 'rectangle.on.rectangle.angled',
    archive: 'archivebox.fill',
    audio: 'waveform',
    video: 'film.fill',
    file: 'doc.fill',
  };
  return symbols[kind];
}

function attachmentTint(kind: AttachmentVisualKind): string {
  const colors: Record<AttachmentVisualKind, string> = {
    image: '#0A84FF', pdf: '#FF453A', text: '#0A84FF', code: '#BF5AF2',
    spreadsheet: '#30D158', presentation: '#FF9F0A', archive: '#FFD60A',
    audio: '#FF375F', video: '#64D2FF', file: '#8E8E93',
  };
  return colors[kind];
}

/** Opens a mentioned Files item in the app's Files screens. */
function openFileReference(reference: FileReference) {
  openFilesLinkInApp(fileReferenceHref(reference), useSessionStore.getState().instanceUrl);
}

const NO_FILE_REFERENCES: readonly FileReference[] = [];
/** The image viewer's quick previews of sent images: the thumbnails the chat shows. */
const PREVIEW_THUMBNAILS: AttachmentImageThumbnailSource = {
  cached: (item) => cachedAttachmentThumbnailUri(item.id),
  load: (item) => downloadAttachmentThumbnail(item.id).then((file) => file.uri, () => undefined),
};
const NO_PREPARING_ATTACHMENTS: readonly PreparingAttachment[] = [];

function AttachmentStrip({ attachments, pendingPicks = NO_PENDING_PICKS, preparing = NO_PREPARING_ATTACHMENTS, references = NO_FILE_REFERENCES, filesNamespace, onPreviewFile, onPreviewImage, onRemove, onRemovePreparing, onRetry, onRemoveReference, onCancelPick }: {
  attachments: ComposerAttachment[];
  /** Android: picked files still being copied, shown after the attachments until they are ready. */
  preparing?: readonly PreparingAttachment[];
  onRemovePreparing?: (id: string) => void;
  /** Photos the system picker is still preparing; each shows as a placeholder after the attachments. */
  pendingPicks?: readonly PendingAttachmentPick[];
  /** Files items the draft mentions; shown after the attachments as cards of the same shape. */
  references?: readonly FileReference[];
  filesNamespace?: string;
  onPreviewFile: (attachment: ComposerAttachment) => void;
  onPreviewImage: (index: number, origin?: AttachmentImageTransitionOrigin) => void;
  onRemove: (localId: string) => void;
  onRetry: (localId: string) => void;
  onRemoveReference?: (id: string) => void;
  onCancelPick?: (id: string) => void;
}) {
  const { styles, COLORS } = useChatStyles();
  const listRef = useRef<FlatList<ComposerAttachment>>(null);
  // The placeholder is the strip's last item, off screen once the strip is full. Scroll to it
  // once the native content has grown to include it; the list's own estimate can lag.
  const revealPlaceholder = useRef(false);
  const pendingPickCount = pendingPicks.length;
  useEffect(() => {
    if (pendingPickCount > 0) revealPlaceholder.current = true;
  }, [pendingPickCount]);
  const scrollToPlaceholder = useCallback(() => {
    if (!revealPlaceholder.current) return;
    revealPlaceholder.current = false;
    // The native scroll view measures the real content; FlatList's own scrollToEnd uses a footer estimate.
    (listRef.current?.getNativeScrollRef() as ScrollView | null | undefined)?.scrollToEnd({ animated: false });
  }, []);
  const referenceAppearance = useMemo((): FileReferenceCardAppearance => ({
    card: styles.fileAttachment,
    tile: styles.fileAttachmentIcon,
    copy: styles.fileAttachmentCopy,
    name: styles.fileAttachmentName,
    meta: styles.fileAttachmentMeta,
    pressed: styles.attachmentPressed,
    badge: styles.fileReferenceBadge,
    badgeColor: '#ffffff',
    mutedColor: COLORS.muted,
    tileIconSize: 22,
  }), [COLORS.muted, styles]);
  const imageRefs = useRef(new Map<string, View>());
  const imageSources = useRef(new Map<string, { height: number; uri: string; width: number }>());
  const previewImage = useCallback((index: number, attachment: ComposerAttachment) => {
    const view = imageRefs.current.get(attachment.localId);
    const source = imageSources.current.get(attachment.localId);
    if (supportsNativeImageGallery) {
      onPreviewImage(index, source ? {
        x: 0, y: 0, width: 0, height: 0,
        cornerRadius: 14,
        imageHeight: source.height,
        imageWidth: source.width,
        itemId: attachment.id,
        sourceNativeId: `pulpo-attachment-preview-${attachment.localId}`,
        uri: source.uri,
      } : undefined);
      return;
    }
    if (!view || !source) {
      onPreviewImage(index);
      return;
    }
    view.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) {
        onPreviewImage(index);
        return;
      }
      onPreviewImage(index, {
        x, y, width, height,
        cornerRadius: 14,
        imageHeight: source.height,
        imageWidth: source.width,
        itemId: attachment.id,
        sourceNativeId: `pulpo-attachment-preview-${attachment.localId}`,
        uri: source.uri,
      });
    });
  }, [onPreviewImage]);
  if (attachments.length === 0 && pendingPicks.length === 0 && preparing.length === 0 && references.length === 0) return null;
  return (
    <FlatList
      ref={listRef}
      onContentSizeChange={scrollToPlaceholder}
      accessibilityLabel={[
        !attachments.length ? ''
          : Platform.OS === 'android' ? `${attachments.length} ${attachments.length === 1 ? 'attachment' : 'attachments'}`
            : `${attachments.length} of ${MAX_COMPOSER_ATTACHMENTS} attachments`,
        pendingPicks.length ? 'adding photos' : '',
        references.length ? `${references.length} ${references.length === 1 ? 'item' : 'items'} from Files` : '',
      ].filter(Boolean).join(', ')}
      keyboardShouldPersistTaps="handled"
      horizontal
      contentContainerStyle={styles.attachmentStripContent}
      showsHorizontalScrollIndicator={false}
      style={styles.attachmentStrip}
      data={attachments}
      ListFooterComponentStyle={styles.fileReferenceStripFooter}
      ListFooterComponent={pendingPicks.length || references.length || preparing.length ? <>
        {preparing.map((file) => (
          <View key={file.id} style={styles.attachmentFrame}>
            <View
              accessible
              accessibilityLabel={`${file.name}, preparing`}
              accessibilityState={{ busy: true }}
              style={styles.fileAttachment}
            >
              <View style={styles.fileAttachmentIcon}>
                <Icon name={attachmentSymbol(attachmentVisualKind(file.name, file.mimeType))} size={22} color={attachmentTint(attachmentVisualKind(file.name, file.mimeType))} />
              </View>
              <View style={styles.fileAttachmentCopy}>
                <Text numberOfLines={1} style={styles.fileAttachmentName}>{file.name}</Text>
                <Text numberOfLines={1} style={styles.fileAttachmentMeta}>Preparing…</Text>
              </View>
              <View style={styles.attachmentLoadingOverlay}><ActivityIndicator color="#ffffff" size="small" /></View>
            </View>
            <AppPressable
              accessibilityLabel={`Remove ${file.name}`}
              accessibilityRole="button"
              onPress={() => onRemovePreparing?.(file.id)}
              android_ripple={REMOVE_ATTACHMENT_RIPPLE}
              style={styles.removeAttachmentHitTarget}
            >
              <View style={styles.removeAttachmentButton}>
                <Icon name="xmark" size={9} color="#ffffff" weight="bold" />
              </View>
            </AppPressable>
          </View>
        ))}
        {references.map((reference) => (
          <View key={reference.id} style={styles.attachmentFrame}>
            <FileReferenceCard namespace={filesNamespace} reference={reference} appearance={referenceAppearance} onOpen={openFileReference} />
            <AppPressable
              accessibilityLabel={`Remove ${reference.name}`}
              accessibilityRole="button"
              onPress={(event) => {
                event.stopPropagation();
                Haptics.selectionAsync();
                onRemoveReference?.(reference.id);
              }}
              android_ripple={REMOVE_ATTACHMENT_RIPPLE}
              style={styles.removeAttachmentHitTarget}
            >
              <View style={styles.removeAttachmentButton}>
                <Icon name="xmark" size={9} color="#ffffff" weight="bold" />
              </View>
            </AppPressable>
          </View>
        ))}
        {pendingPicks.map((pick) => {
          const what = pick.source === 'camera' ? 'photo' : 'photos';
          return (
            <View key={pick.id} style={styles.attachmentFrame}>
              <View
                accessible
                accessibilityLabel={`Adding ${what}`}
                accessibilityRole="progressbar"
                style={[styles.imageAttachment, styles.attachmentImagePlaceholder]}
              >
                <ActivityIndicator color={COLORS.muted} size="small" />
              </View>
              <AppPressable
                android_ripple={REMOVE_ATTACHMENT_RIPPLE}
                accessibilityLabel={`Cancel adding ${what}`}
                accessibilityRole="button"
                onPress={(event) => {
                  event.stopPropagation();
                  Haptics.selectionAsync();
                  onCancelPick?.(pick.id);
                }}
                style={styles.removeAttachmentHitTarget}
              >
                <View style={styles.removeAttachmentButton}>
                  <Icon name="xmark" size={9} color="#ffffff" weight="bold" />
                </View>
              </AppPressable>
            </View>
          );
        })}
      </> : null}
      initialNumToRender={4}
      maxToRenderPerBatch={4}
      windowSize={3}
      keyExtractor={(attachment) => attachment.localId}
      renderItem={({ item: attachment, index }) => {
        const open = () => attachment.kind === 'image' ? previewImage(index, attachment) : onPreviewFile(attachment);
        return (
          <View key={attachment.localId} style={styles.attachmentFrame}>
            <ComposerAttachmentContextMenu
              attachment={attachment}
              onOpen={open}
              onRemove={() => onRemove(attachment.localId)}
              onRetry={() => onRetry(attachment.localId)}
            >
              <AppPressable
                accessibilityLabel={`Preview ${attachment.name}`}
                accessibilityRole="button"
                onPress={open}
                ref={attachment.kind === 'image' ? (view) => {
                  if (view) imageRefs.current.set(attachment.localId, view);
                  else imageRefs.current.delete(attachment.localId);
                } : undefined}
                style={({ pressed }) => [
                  attachment.kind === 'image' ? styles.imageAttachment : styles.fileAttachment,
                  attachment.state === 'failed' && styles.failedAttachment,
                  pressed && styles.attachmentPressed,
                ]}
              >
                {attachment.kind === 'image' ? (
                  attachment.uri && !attachment.serverId
                    ? <Image
                        accessibilityLabel={attachment.name}
                        nativeID={`pulpo-attachment-preview-${attachment.localId}`}
                        onLoad={(event) => {
                          const { height, width } = event.nativeEvent.source;
                          imageSources.current.set(attachment.localId, { height, uri: attachment.uri!, width });
                        }}
                        source={{ uri: attachment.uri }}
                        style={styles.attachmentImage}
                      />
                    : <ResolvedAttachmentImage
                        attachment={attachment}
                        onResolved={(source) => imageSources.current.set(attachment.localId, source)}
                        sourceNativeId={`pulpo-attachment-preview-${attachment.localId}`}
                        variant="composer"
                      />
                ) : (
                  <>
                    <View style={styles.fileAttachmentIcon}>
                      <Icon name={attachmentSymbol(attachmentVisualKind(attachment.name, attachment.mimeType))} size={22} color={attachmentTint(attachmentVisualKind(attachment.name, attachment.mimeType))} />
                    </View>
                    <View style={styles.fileAttachmentCopy}>
                      <Text numberOfLines={1} style={styles.fileAttachmentName}>{attachment.name}</Text>
                      <Text numberOfLines={1} style={styles.fileAttachmentMeta}>{attachmentMetadata(attachment.name, attachment.mimeType, attachment.size)}</Text>
                    </View>
                  </>
                )}
                {attachment.state === 'uploading' ? (
                  <View style={styles.attachmentLoadingOverlay}><ActivityIndicator color="#ffffff" size="small" /></View>
                ) : null}
              </AppPressable>
            </ComposerAttachmentContextMenu>
            <AppPressable
              accessibilityLabel={`Remove ${attachment.name}`}
              accessibilityRole="button"
              onPress={(event) => {
                event.stopPropagation();
                onRemove(attachment.localId);
              }}
              android_ripple={REMOVE_ATTACHMENT_RIPPLE}
              style={styles.removeAttachmentHitTarget}
            >
              <View style={styles.removeAttachmentButton}>
                <Icon name="xmark" size={9} color="#ffffff" weight="bold" />
              </View>
            </AppPressable>
            {attachment.state === 'failed' ? (
              <AppPressable
                accessibilityLabel={`Retry ${attachment.name}`}
                accessibilityRole="button"
                onPress={() => onRetry(attachment.localId)}
                style={styles.attachmentRetryOverlay}
              >
                <Icon name="arrow.clockwise" size={11} color="#ffffff" weight="bold" />
                <Text numberOfLines={1} style={styles.attachmentRetryText}>Retry</Text>
              </AppPressable>
            ) : null}
          </View>
        );
      }}
    />
  );
}

function SentAttachmentWindow({ attachments, children, after, assistant = false }: {
  attachments: Attachment[];
  assistant?: boolean;
  children: (visible: Attachment[]) => ReactNode;
  /** Shown after the last page's attachments, in the same row: the Files items a message mentions. */
  after?: ReactNode;
}) {
  const { styles, COLORS } = useChatStyles();
  const [page, setPage] = useState(0);
  const size = 12;
  const last = Math.max(0, Math.ceil(attachments.length / size) - 1);
  const current = Math.min(page, last);
  return <View>
    {attachments.length > size && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 }}>
      <AppPressable accessibilityRole="button" accessibilityLabel="Previous attachment page" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} disabled={current === 0} onPress={() => setPage(current - 1)}><Text style={{ color: current === 0 ? COLORS.muted : COLORS.link }}>Previous</Text></AppPressable>
      <Text style={{ color: COLORS.muted, fontSize: 12 }}>{current * size + 1}–{Math.min(attachments.length, (current + 1) * size)} of {attachments.length}</Text>
      <AppPressable accessibilityRole="button" accessibilityLabel="Next attachment page" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} disabled={current === last} onPress={() => setPage(current + 1)}><Text style={{ color: current === last ? COLORS.muted : COLORS.link }}>Next</Text></AppPressable>
    </View>}
    <View style={[styles.sentAttachments, assistant && styles.assistantAttachments]}>
      {children(attachments.slice(current * size, (current + 1) * size))}
      {current === last ? after : null}
    </View>
  </View>;
}

function SentAttachmentPreview({ attachment, group, onPreviewFile, onPreviewImages }: {
  attachment: Attachment;
  group: Attachment[];
  onPreviewFile: (attachment: Attachment) => void;
  onPreviewImages: (attachments: Attachment[], selected: Attachment, origin?: AttachmentImageTransitionOrigin) => void;
}) {
  const { styles, COLORS } = useChatStyles();
  const menuAccessibilityActions = useContext(AttachmentAccessibilityActionsContext);
  const imageRef = useRef<View>(null);
  const imageSourceRef = useRef<{ height: number; uri: string; width: number } | undefined>(undefined);
  const uploading = attachment.state === 'local' || attachment.state === 'uploading';
  const failed = attachment.state === 'failed';
  // Android shows a file being fetched to open or share it; iOS keeps its card as it was.
  const downloading = useAttachmentDownloads((state) => Platform.OS === 'android' && Boolean(state.active[attachment.id]));
  const previewImage = useCallback(() => {
    const source = imageSourceRef.current;
    if (supportsNativeImageGallery) {
      onPreviewImages(group, attachment, source ? {
        x: 0, y: 0, width: 0, height: 0,
        cornerRadius: 16,
        imageHeight: source.height,
        imageWidth: source.width,
        itemId: attachment.id,
        sourceNativeId: `pulpo-attachment-preview-${attachment.id}`,
        uri: source.uri,
      } : undefined);
      return;
    }
    if (!imageRef.current || !source) {
      onPreviewImages(group, attachment);
      return;
    }
    imageRef.current.measureInWindow((x, y, width, height) => {
      if (width <= 0 || height <= 0) {
        onPreviewImages(group, attachment);
        return;
      }
      onPreviewImages(group, attachment, {
        x, y, width, height,
        cornerRadius: 16,
        imageHeight: source.height,
        imageWidth: source.width,
        itemId: attachment.id,
        sourceNativeId: `pulpo-attachment-preview-${attachment.id}`,
        uri: source.uri,
      });
    });
  }, [attachment, group, onPreviewImages]);
  if (attachment.kind === 'image') {
    return (
      <AppPressable
        accessibilityLabel={`Preview ${attachment.name}${uploading ? ', uploading' : failed ? ', upload failed' : ''}`}
        accessibilityRole="button"
        {...menuAccessibilityActions}
        onPress={previewImage}
        ref={imageRef}
        style={({ pressed }) => [styles.sentImageTarget, pressed && styles.attachmentPressed]}
        unstable_pressDelay={SCROLL_PRESS_DELAY}
      >
        <View>
          <ResolvedAttachmentImage
            attachment={attachment}
            onResolved={(source) => { imageSourceRef.current = source; }}
            sourceNativeId={`pulpo-attachment-preview-${attachment.id}`}
            variant="message"
          />
          {uploading ? (
            <View style={styles.sentAttachmentStatusOverlay}>
              <ActivityIndicator color="#ffffff" size="small" />
              <Text numberOfLines={1} style={styles.sentAttachmentStatusText}>Uploading</Text>
            </View>
          ) : null}
          {failed ? (
            <View style={[styles.sentAttachmentStatusOverlay, styles.sentAttachmentFailureOverlay]}>
              <Icon name="exclamationmark.triangle.fill" size={16} color="#ffffff" />
              <Text numberOfLines={1} style={styles.sentAttachmentStatusText}>Upload failed</Text>
            </View>
          ) : null}
        </View>
      </AppPressable>
    );
  }
  const visualKind = attachmentVisualKind(attachment.name, attachment.mimeType);
  return (
    <AppPressable
      accessibilityLabel={`Preview ${attachment.name}${uploading ? ', uploading' : failed ? ', upload failed' : downloading ? ', downloading' : ''}`}
      accessibilityRole="button"
      accessibilityState={downloading ? { busy: true } : undefined}
      {...menuAccessibilityActions}
      onPress={() => onPreviewFile(attachment)}
      style={({ pressed }) => [styles.sentFileAttachment, failed && styles.failedAttachment, pressed && styles.attachmentPressed]}
      unstable_pressDelay={SCROLL_PRESS_DELAY}
    >
      <View style={styles.sentFileIcon}>
        <Icon name={attachmentSymbol(visualKind)} size={20} color={attachmentTint(visualKind)} />
      </View>
      <View style={styles.sentFileCopy}>
        <Text numberOfLines={1} style={styles.sentFileName}>{attachment.name}</Text>
        <Text numberOfLines={1} style={styles.sentFileMeta}>
          {uploading ? 'Uploading' : failed ? attachment.error ?? 'Upload failed' : downloading ? 'Downloading…' : attachmentMetadata(attachment.name, attachment.mimeType, attachment.size)}
        </Text>
      </View>
      {uploading || downloading
        ? <ActivityIndicator color={COLORS.muted} size="small" />
        : failed
          ? <Icon name="exclamationmark.circle.fill" size={15} color={COLORS.critical} />
          : <Icon name="chevron.right" size={13} color={COLORS.muted} />}
    </AppPressable>
  );
}

/** The Files items a sent message mentions, as cards like its file attachments that open them. */
function SentFileReferences({ references }: { references: readonly FileReference[] }) {
  const { styles, COLORS } = useChatStyles();
  const filesNamespace = useFilesNamespace();
  const filesEnabled = useFilesEnabled();
  const appearance = useMemo((): FileReferenceCardAppearance => ({
    card: styles.sentFileAttachment,
    tile: styles.sentFileIcon,
    copy: styles.sentFileCopy,
    name: styles.sentFileName,
    meta: styles.sentFileMeta,
    pressed: styles.attachmentPressed,
    badge: styles.fileReferenceBadge,
    badgeColor: '#ffffff',
    mutedColor: COLORS.muted,
    tileIconSize: 20,
    chevron: true,
  }), [COLORS.muted, styles]);
  return <>
    {references.map((reference) => (
      <FileReferenceCard
        key={reference.id}
        namespace={filesEnabled ? filesNamespace : null}
        reference={reference}
        appearance={appearance}
        onOpen={openFileReference}
      />
    ))}
  </>;
}

const PULPO_MARK_SOURCE = require('./assets/pulpo-smiley.png') as ImageSourcePropType;

function PulpoMark({ size = 40 }: { size?: number }) {
  const { styles } = useChatStyles();
  return (
    <Image
      accessibilityIgnoresInvertColors
      accessibilityLabel="Pulpo"
      source={PULPO_MARK_SOURCE}
      style={[styles.pulpoMark, { width: size, height: size, borderRadius: size / 2 }]}
    />
  );
}

type GlassProps = Omit<ComponentProps<typeof GlassView>, 'isInteractive'> & {
  interactive?: boolean;
};

function Glass({ children, style, interactive = false, tintColor, ...props }: GlassProps) {
  const { styles, COLORS } = useChatStyles();
  const colorScheme = useColorScheme();
  const { reduceTransparency } = useAccessibilityPreferences();
  const available = Platform.OS === 'ios' && isGlassEffectAPIAvailable() && !reduceTransparency;
  if (!available) return <View {...props} style={[styles.glassFallback, style, Platform.OS === 'android' && { backgroundColor: COLORS.elevated, borderWidth: 0, borderRadius: 24 }]}>{children}</View>;
  return (
    <GlassView {...props} colorScheme={colorScheme === 'light' || colorScheme === 'dark' ? colorScheme : undefined} glassEffectStyle="regular" isInteractive={interactive} style={style} tintColor={tintColor}>
      {children}
    </GlassView>
  );
}

function ComposerSurface({ surfaceStyle, ...props }: GlassProps & { surfaceStyle?: ComponentProps<typeof Reanimated.View>['style'] }) {
  // Android uses an opaque, animated Material surface. Glass tintColor only
  // affects the iOS glass implementation and cannot tint its Android fallback.
  if (Platform.OS === 'android') return <Reanimated.View style={[props.style, surfaceStyle]}>{props.children}</Reanimated.View>;
  return <Glass {...props} />;
}

const RoundButton = memo(function RoundButton({ icon, onPress, accessibilityLabel, selected = false, selectedColor = 'purple', size = 44, tinted = false }: { icon: SymbolName | 'ghost'; onPress: () => void; accessibilityLabel: string; selected?: boolean; selectedColor?: 'purple' | 'teal'; size?: number; tinted?: boolean }) {
  const { styles, COLORS } = useChatStyles();
  const colorScheme = useColorScheme();
  if (Platform.OS === 'android') return <MaterialIconButton label={accessibilityLabel} icon={typeof icon === 'string' ? icon : 'menu'} onPress={onPress} selected={selected} size={size} />;
  const selectedForeground = colorScheme === 'dark' ? '#f2f2f7' : '#1c1c1e';
  const ghostColor = selectedForeground;
  const accent = selectedColor === 'teal' ? colorScheme === 'dark' ? '#14B8A6' : '#0F766E' : '#AF52DE';
  const selectedTint = selectedColor === 'teal' ? 'rgba(20,184,166,0.20)' : 'rgba(175,82,222,0.22)';
  if (Platform.OS === 'ios') {
    return (
      // React Native positions these; SwiftUI must not also inset them. On iPhone Duo
      // the drawer slides the chat under the vertical bar's safe area.
      <SwiftUIHost key={selected ? 'selected' : tinted ? 'tinted' : 'default'} ignoreSafeArea="all" matchContents style={{ width: size, height: size }}>
        <SwiftUIButton
          onPress={onPress}
          modifiers={[
            buttonBorderShape('circle'),
            controlSize('regular'),
            ...(selected ? [tint(selectedTint), foregroundStyle(accent)] : []),
            ...(tinted && !selected ? [tint(selectedTint), foregroundStyle(selectedForeground)] : []),
            ...(!selected && selectedColor === 'teal' ? [foregroundStyle('secondary')] : []),
            swiftUIAccessibilityLabel(accessibilityLabel),
            ...(selected ? [swiftUIAccessibilityAddTraits(['isSelected'])] : []),
            ...glassButtonStyle(selected || tinted ? 'glassProminent' : 'glass'),
            largeContentViewer(accessibilityLabel, typeof icon === 'string' && icon !== 'ghost' ? icon : undefined),
          ]}
        >
          {icon === 'ghost' ? (
            <SwiftUIRNHostView matchContents>
              <View pointerEvents="none" style={styles.roundButtonCustomIcon}>
                <Ghost color={ghostColor} size={18} strokeWidth={2} />
              </View>
            </SwiftUIRNHostView>
          ) : (
            <SwiftUIImage systemName={icon as NativeButtonSystemImage} size={18} modifiers={[frame({ width: 28, height: 28 })]} />
          )}
        </SwiftUIButton>
      </SwiftUIHost>
    );
  }
  return (
    <AppPressable accessibilityLabel={accessibilityLabel} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} hitSlop={8}>
      {({ pressed }) => (
        <Glass interactive style={[styles.roundButton, { width: size, height: size, borderRadius: size / 2 }, selected && styles.roundButtonSelected, pressed && styles.pressed]} tintColor={tinted ? selectedTint : undefined}>
          {icon === 'ghost'
            ? <Ghost color={selected ? accent : ghostColor} size={size * 0.44} strokeWidth={2} />
            : <Icon name={icon} size={size * 0.44} color={selected ? accent : selectedColor === 'teal' ? '#8E8E93' : COLORS.text} />}
        </Glass>
      )}
    </AppPressable>
  );
});

function DrawerNewChatButton({ isDark, onPress }: { isDark: boolean; onPress: () => void }) {
  const { styles } = useChatStyles();
  if (Platform.OS === 'android') return <MaterialExtendedFab label="New chat" icon="square.and.pencil" onPress={onPress} />;
  const foregroundColor = isDark ? '#1C1C1E' : '#FFFFFF';
  const glassTintColor = isDark ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.85)';
  if (Platform.OS === 'ios') {
    return (
      <SwiftUIHost ignoreSafeArea="all" matchContents colorScheme={isDark ? 'dark' : 'light'} style={styles.drawerNewChatButtonHost} modifiers={[dynamicTypeSize({ max: 'accessibility2' })]}>
        <SwiftUIButton onPress={onPress} modifiers={[buttonStyle('plain'), swiftUIAccessibilityLabel('New Chat'), largeContentViewer('New Chat', 'square.and.pencil')]}>
          <SwiftUIHStack spacing={7.5} modifiers={[
            padding({ horizontal: 14, vertical: 12 }),
            frame({ minWidth: 123.75, minHeight: 48.75 }),
            liquidGlassAvailable
              ? swiftUIGlassEffect({ glass: { variant: 'regular', interactive: true, tint: glassTintColor }, shape: 'capsule' })
              : swiftUIBackground(isDark ? '#F2F2F7' : '#1C1C1E', shapes.capsule()),
          ]}>
            <SwiftUIImage systemName="square.and.pencil" size={16.875} modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), foregroundStyle(foregroundColor)]} />
            <SwiftUIText modifiers={[font({ textStyle: 'subheadline', weight: 'semibold' }), lineLimit(1), foregroundStyle(foregroundColor)]}>New Chat</SwiftUIText>
          </SwiftUIHStack>
        </SwiftUIButton>
      </SwiftUIHost>
    );
  }
  return (
    <AppPressable accessibilityLabel="New Chat" accessibilityRole="button" onPress={onPress}>
      {({ pressed }) => (
        <Glass interactive style={[styles.drawerNewChatButtonFallback, pressed && styles.pressed]} tintColor={glassTintColor}>
          <Icon color={foregroundColor} name="square.and.pencil" size={16.875} />
          <Text style={[styles.drawerNewChatButtonText, { color: foregroundColor }]}>New Chat</Text>
        </Glass>
      )}
    </AppPressable>
  );
}

function HeaderActionGlyph({ name, color = COLORS.text }: { name: 'bookmark' | 'hourglass' | 'square.and.pencil'; color?: ColorValue }) {
  const { styles } = useChatStyles();
  if (Platform.OS === 'ios') {
    return (
      <View pointerEvents="none" style={styles.headerActionGlyphHost}>
        <SwiftUIHost matchContents style={styles.headerActionGlyphHost}>
          <SwiftUIImage systemName={name} size={18} modifiers={[frame({ width: 28, height: 28 })]} />
        </SwiftUIHost>
      </View>
    );
  }
  return <Icon name={name} size={44 * 0.44} color={color} />;
}

type TemporaryChatHeaderControlProps = {
  /** Vertical stacks the actions in the iOS vertical bar. */
  axis?: 'horizontal' | 'vertical';
  active: boolean;
  expanded: boolean;
  expirationEnabled: boolean;
  leadingAction: ChatHeaderLeadingAction;
  saving: boolean;
  saveDisabled: boolean;
  trailingAction: ChatHeaderTrailingAction;
  onToggleExpiration: () => void;
  onToggleTemporary: () => void;
  onSave: () => void;
  onNewChat: () => void;
};

function FallbackTemporaryChatHeaderControl({
  active,
  expanded,
  expirationEnabled,
  leadingAction,
  saving,
  saveDisabled,
  trailingAction,
  onToggleExpiration,
  onToggleTemporary,
  onSave,
  onNewChat,
}: TemporaryChatHeaderControlProps) {
  const { styles } = useChatStyles();
  const colorScheme = useColorScheme();
  const { reduceMotion } = useAccessibilityPreferences();
  const iconColor = colorScheme === 'dark' ? '#f2f2f7' : '#1c1c1e';
  const expirationColor = expirationEnabled ? colorScheme === 'dark' ? '#14B8A6' : '#0F766E' : iconColor;
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const expansion = useSharedValue(expanded ? 1 : 0);
  const trailingTransition = useSharedValue(trailingAction === 'new-chat' ? 1 : 0);
  const containerStyle = useAnimatedStyle(() => ({
    width: interpolate(expansion.value, [0, 1], [44, 88]),
  }));
  const leadingStyle = useAnimatedStyle(() => ({
    opacity: expansion.value,
    transform: [
      { translateX: interpolate(expansion.value, [0, 1], [10, 0]) },
      { scale: interpolate(expansion.value, [0, 1], [0.82, 1]) },
    ],
  }));
  const trailingGhostStyle = useAnimatedStyle(() => ({
    opacity: 1 - trailingTransition.value,
    transform: [{ scale: interpolate(trailingTransition.value, [0, 1], [1, 0.72]) }],
  }));
  const trailingNewChatStyle = useAnimatedStyle(() => ({
    opacity: trailingTransition.value,
    transform: [{ scale: interpolate(trailingTransition.value, [0, 1], [0.72, 1]) }],
  }));

  useEffect(() => {
    const target = expanded ? 1 : 0;
    expansion.value = reduceMotion
      ? target
      : withSpring(target, {
          damping: 18,
          stiffness: 220,
          mass: 0.8,
        });
    const trailingTarget = trailingAction === 'new-chat' ? 1 : 0;
    trailingTransition.value = reduceMotion
      ? trailingTarget
      : withSpring(trailingTarget, {
          damping: 18,
          stiffness: 220,
          mass: 0.8,
        });
  }, [expanded, expansion, reduceMotion, trailingAction, trailingTransition]);

  const runLeadingAction = () => {
    if (leadingAction === 'expiration') onToggleExpiration();
    else if (leadingAction === 'save' && !saveDisabled && !saving) onSave();
  };
  const runTrailingAction = () => {
    if (trailingAction === 'ghost') onToggleTemporary();
    else onNewChat();
  };
  const leadingAccessibilityLabel = leadingAction === 'expiration'
    ? expirationEnabled ? 'Disable automatic expiration' : 'Enable automatic expiration'
    : saving ? 'Saving chat' : 'Save chat';
  const trailingAccessibilityLabel = trailingAction === 'ghost'
    ? active ? 'Disable temporary chat' : 'Enable temporary chat'
    : active ? 'New temporary chat' : 'New chat';

  return (
    <Reanimated.View style={[styles.temporaryHeaderActionsShell, containerStyle]}>
      <Glass
        interactive
        accessibilityActions={expanded ? [
          { name: 'activate', label: leadingAccessibilityLabel },
          { name: 'trailing-action', label: trailingAccessibilityLabel },
        ] : undefined}
        accessibilityHint={expanded ? `${leadingAccessibilityLabel} on the left; ${trailingAccessibilityLabel} on the right.` : undefined}
        accessibilityLabel={expanded ? 'Chat actions' : trailingAccessibilityLabel}
        accessibilityRole="button"
        onAccessibilityTap={() => {
          if (expanded) runLeadingAction();
          else runTrailingAction();
        }}
        onAccessibilityAction={(event) => {
          if (!expanded || event.nativeEvent.actionName === 'trailing-action') runTrailingAction();
          else runLeadingAction();
        }}
        onTouchStart={(event) => {
          touchStart.current = {
            x: event.nativeEvent.pageX,
            y: event.nativeEvent.pageY,
          };
        }}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          touchStart.current = null;
          if (!start || Math.hypot(event.nativeEvent.pageX - start.x, event.nativeEvent.pageY - start.y) > 10) return;
          if (expanded && event.nativeEvent.locationX >= 44) {
            runTrailingAction();
          } else if (expanded) {
            runLeadingAction();
          } else {
            runTrailingAction();
          }
        }}
        style={styles.temporaryHeaderActions}
        tintColor={active ? colorScheme === 'dark' ? 'rgba(88,28,135,0.32)' : 'rgba(175,82,222,0.16)' : undefined}
      >
        <Reanimated.View pointerEvents="none" style={[styles.temporaryHeaderPrimaryAction, leadingStyle]}>
          <View style={styles.temporaryHeaderAction}>
            {leadingAction === 'save'
              ? saving
                ? <ActivityIndicator color={iconColor} size="small" />
                : <HeaderActionGlyph name="bookmark" />
              : <HeaderActionGlyph name="hourglass" color={expirationColor} />}
          </View>
        </Reanimated.View>
        <View style={[styles.temporaryHeaderAction, styles.temporaryHeaderNewChatAction]}>
          <Reanimated.View pointerEvents="none" style={[styles.temporaryHeaderIconLayer, trailingGhostStyle]}>
            <Ghost color={iconColor} size={18} strokeWidth={2} />
          </Reanimated.View>
          <Reanimated.View pointerEvents="none" style={[styles.temporaryHeaderIconLayer, trailingNewChatStyle]}>
            <HeaderActionGlyph name="square.and.pencil" />
          </Reanimated.View>
        </View>
      </Glass>
    </Reanimated.View>
  );
}

function AndroidTemporaryChatHeaderControl(props: TemporaryChatHeaderControlProps) {
  const { reduceMotion } = useAccessibilityPreferences();
  const temporaryColors = temporaryChatColors(useColorScheme() === 'dark');
  const visible = props.expanded && props.leadingAction !== 'none';
  const progress = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    progress.value = reduceMotion ? Number(visible) : withTiming(Number(visible), { duration: 220 });
  }, [progress, reduceMotion, visible]);
  const leadingStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ scale: interpolate(progress.value, [0, 1], [0.85, 1]) }],
  }));
  // Keep the trailing action fixed while the leading action fades away.
  // Its hidden slot must pass touches to the model selector as it recenters.
  return <View pointerEvents="box-none" style={{ flexDirection: 'row', width: 96, height: 48 }}>
    <Reanimated.View style={leadingStyle} pointerEvents={visible ? 'auto' : 'none'} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
      <MaterialIconButton
        icon={props.leadingAction === 'save' ? 'bookmark' : 'hourglass'}
        label={props.leadingAction === 'save' ? props.saving ? 'Saving chat' : 'Save chat' : props.expirationEnabled ? 'Disable automatic expiration' : 'Enable automatic expiration'}
        disabled={!visible || (props.leadingAction === 'save' && (props.saving || props.saveDisabled))}
        selected={props.leadingAction === 'expiration' && props.expirationEnabled}
        color={props.leadingAction === 'expiration' && props.expirationEnabled ? COLORS.expiry : undefined}
        onPress={props.leadingAction === 'save' ? props.onSave : props.onToggleExpiration} />
    </Reanimated.View>
    <MaterialIconButton icon={props.trailingAction === 'ghost' ? 'ghost' : 'square.and.pencil'}
      label={props.trailingAction === 'ghost' ? props.active ? 'Disable temporary chat' : 'Enable temporary chat' : props.active ? 'New temporary chat' : 'New chat'}
      color={props.active ? temporaryColors.accent : undefined}
      onPress={props.trailingAction === 'ghost' ? props.onToggleTemporary : props.onNewChat} />
  </View>;
}

function TemporaryChatHeaderControl({ axis = 'horizontal', ...props }: TemporaryChatHeaderControlProps) {
  const { reduceMotion } = useAccessibilityPreferences();
  if (Platform.OS === 'android') return <AndroidTemporaryChatHeaderControl {...props} />;
  return Platform.OS === 'ios'
    ? (
      <PersistentNativeTemporaryChatHeaderView
        {...props}
        axis={axis}
        reduceMotion={reduceMotion}
        // Stacked, the capsule grows down from one item to two.
        style={axis === 'vertical' ? { width: 44, height: 88 } : { width: 88, height: 44 }}
      />
    )
    : <FallbackTemporaryChatHeaderControl {...props} />;
}

function AppHeader({ children, edgeAligned = false, style, collapseStyle }: {
  children: ReactNode;
  edgeAligned?: boolean;
  style?: ComponentProps<typeof View>['style'];
  /** An animated style that folds the header away (its maxHeight and opacity). */
  collapseStyle?: ComponentProps<typeof Reanimated.View>['style'];
}) {
  const { styles } = useChatStyles();
  const header = <View pointerEvents="box-none" style={[styles.appHeader, edgeAligned && styles.appHeaderEdgeAligned, style]}>{children}</View>;
  return collapseStyle ? <Reanimated.View pointerEvents="box-none" style={[styles.appHeaderCollapse, collapseStyle]}>{header}</Reanimated.View> : header;
}

const EMPTY_MATERIAL_ACTIONS: MaterialAction[] = [];

function NativeObjectContextMenu({
  children,
  items,
  preview,
  style,
  fillWidth = false,
  androidActions,
  title = 'Message actions',
}: {
  children: ReactNode;
  items: ReactNode;
  preview?: ReactNode;
  style?: ComponentProps<typeof View>['style'];
  fillWidth?: boolean;
  androidActions?: MaterialAction[];
  title?: string;
}) {
  if (Platform.OS === 'android') return <MaterialContextMenu title={title} actions={androidActions ?? EMPTY_MATERIAL_ACTIONS} style={style}>{children}</MaterialContextMenu>;
  if (Platform.OS !== 'ios') return <View style={style}>{children}</View>;
  return (
    <SwiftUIHost ignoreSafeArea="all" matchContents={fillWidth ? { vertical: true } : true} style={style}>
      <SwiftUIContextMenu>
        <SwiftUIContextMenu.Trigger>
          <SwiftUIRNHostView matchContents><>{children}</></SwiftUIRNHostView>
        </SwiftUIContextMenu.Trigger>
        {preview && (
          <SwiftUIContextMenu.Preview>
            <SwiftUIRNHostView matchContents><>{preview}</></SwiftUIRNHostView>
          </SwiftUIContextMenu.Preview>
        )}
        <SwiftUIContextMenu.Items>{items}</SwiftUIContextMenu.Items>
      </SwiftUIContextMenu>
    </SwiftUIHost>
  );
}

/** What VoiceOver says when a response fails: the error itself, not just that it stopped. */
function responseFailedAnnouncement(error: unknown) {
  const message = typeof error === 'string' ? error
    : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string' ? (error as { message: string }).message
      : '';
  return message ? `Response failed: ${message}` : 'Response failed';
}

async function copyText(text: string, announcement = 'Copied') {
  await Clipboard.setStringAsync(text);
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
  // Android 13 and later confirm copies with their own clipboard overlay; earlier versions show nothing.
  if (Platform.OS === 'android' && Number(Platform.Version) < 33) showSnackbar({ message: announcement });
  else AccessibilityInfo.announceForAccessibility(announcement);
}

function IconAction({ disabled = false, icon, label, onPress }: { disabled?: boolean; icon: SymbolName; label: string; onPress: () => void }) {
  const { styles, COLORS } = useChatStyles();
  return (
    <AppPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      android_ripple={ICON_BUTTON_RIPPLE}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.iconAction, disabled && styles.disabledIconAction, pressed && styles.pressed]}
    >
      <Icon name={icon} size={16} color={COLORS.muted} />
    </AppPressable>
  );
}

function ModelMark({ model, size = 28, logo = 'model' }: { model: Model; size?: number; logo?: 'model' | 'lab' }) {
  return (
    <Image
      // Decorative: the model's name is always shown beside it.
      accessibilityElementsHidden
      accessible={false}
      importantForAccessibility="no"
      resizeMode="contain"
      source={logo === 'lab' ? model.labIcon ?? model.icon : model.icon}
      style={{ width: size, height: size, tintColor: model.tintColor }}
    />
  );
}

/** Neutral pending state; reasoning is rendered only from reasoning output. */
function ResponsePendingDot({ delay, reduceMotion }: { delay: number; reduceMotion: boolean }) {
  const { styles } = useChatStyles();
  const translateY = useSharedValue(0);
  const animatedStyle = useAnimatedStyle(() => ({ transform: [{ translateY: translateY.value }] }));

  useEffect(() => {
    cancelAnimation(translateY);
    translateY.value = 0;
    if (reduceMotion) return undefined;

    translateY.value = withDelay(
      delay,
      withRepeat(
        withSequence(
          withTiming(-4, { duration: 300 }),
          withTiming(0, { duration: 300 }),
        ),
        -1,
      ),
    );
    return () => cancelAnimation(translateY);
  }, [delay, reduceMotion, translateY]);

  return <Reanimated.View style={[styles.responsePendingDot, animatedStyle]} />;
}

function ResponsePendingIndicator() {
  const { styles } = useChatStyles();
  const { reduceMotion } = useAccessibilityPreferences();
  if (Platform.OS === 'android' && !reduceMotion) return <View accessibilityLabel="Assistant is responding" accessibilityRole="progressbar"><MaterialLoading /></View>;

  return (
    <View
      accessibilityLabel="Assistant is responding"
      accessibilityRole="progressbar"
      style={styles.responsePending}
    >
      <ResponsePendingDot delay={0} reduceMotion={reduceMotion} />
      <ResponsePendingDot delay={150} reduceMotion={reduceMotion} />
      <ResponsePendingDot delay={300} reduceMotion={reduceMotion} />
    </View>
  );
}

const RootStack = createNativeStackNavigator<RootStackParamList>();

// Defer evaluating secondary screens (including the 626 KB ProseMirror editor bundle, yjs,
// member settings, friends, and phone tools) until the user navigates to them.
const getMemberSettingsScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).MemberSettingsScreen;
const getAccountScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).AccountScreen;
const getEditProfileScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).EditProfileScreen;
const getChangePasswordScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).ChangePasswordScreen;
const getDeleteAccountScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).DeleteAccountScreen;
const getTwoFactorScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).TwoFactorScreen;
const getDevicesScreen = () => (require('../components/Devices') as typeof import('../components/Devices')).DevicesScreen;
const getPasskeysScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).PasskeysScreen;
const getInstanceDetailsScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).InstanceDetailsScreen;
const getSettingsDetailScreen = () => (require('./src/screens/MemberScreens') as typeof import('./src/screens/MemberScreens')).SettingsDetailScreen;
const getPhoneShortcutScreen = () => (require('../features/phone-tools/PhoneShortcutScreen') as typeof import('../features/phone-tools/PhoneShortcutScreen')).PhoneShortcutScreen;
const getPhoneSmartHomeScreen = () => (require('../features/phone-tools/PhoneSmartHomeScreen') as typeof import('../features/phone-tools/PhoneSmartHomeScreen')).PhoneSmartHomeScreen;
const getFriendsScreen = () => (require('../features/friends/FriendsScreen') as typeof import('../features/friends/FriendsScreen')).FriendsScreen;
const getFriendProfileScreen = () => (require('../features/friends/FriendProfileScreen') as typeof import('../features/friends/FriendProfileScreen')).FriendProfileScreen;
const getFilesFolderScreen = () => (require('../features/files/screens/FilesFolderScreen') as typeof import('../features/files/screens/FilesFolderScreen')).FilesFolderScreen;
const getFileDocumentScreen = () => (require('../features/files/screens/FileDocumentScreen') as typeof import('../features/files/screens/FileDocumentScreen')).FileDocumentScreen;
const getFileMarkdownScreen = () => (require('../features/files/screens/FileMarkdownScreen') as typeof import('../features/files/screens/FileMarkdownScreen')).FileMarkdownScreen;
const getAudioPreviewScreen = () => (require('../features/files/screens/AudioPreviewScreen') as typeof import('../features/files/screens/AudioPreviewScreen')).AudioPreviewScreen;
const getTextPreviewScreen = () => (require('../features/files/screens/TextPreviewScreen') as typeof import('../features/files/screens/TextPreviewScreen')).TextPreviewScreen;
const getFileQuizScreen = () => (require('../features/files/screens/FileQuizScreen') as typeof import('../features/files/screens/FileQuizScreen')).FileQuizScreen;
const getSharedChatScreen = () => (require('../features/chat/SharedChatView') as typeof import('../features/chat/SharedChatView')).SharedChatScreen;

function LazyAuthExperience() {
  const { AuthExperience } = require('./src/screens/AuthExperience') as typeof import('./src/screens/AuthExperience');
  return <AuthExperience />;
}

const LazyWorkspaceScreenHost = memo(function LazyWorkspaceScreenHost() {
  const chatId = useWorkspaceScreenViewer((state) => state.chatId);
  if (!chatId) return null;
  const { WorkspaceScreenHost } = require('../features/workspace-screen/WorkspaceScreenViewer') as typeof import('../features/workspace-screen/WorkspaceScreenViewer');
  return <WorkspaceScreenHost />;
});

export default function App() {
  return (
    <AppPreferencesProvider><ChatStylesProvider>
      <AccessibilityPreferencesProvider>
        <PrototypeRoot />
        <SharePreviewModal />
      </AccessibilityPreferencesProvider>
    </ChatStylesProvider></AppPreferencesProvider>
  );
}

function PrototypeRoot() {
  const productionStatus = useSessionStore((state) => state.status);
  const productionToken = useSessionStore((state) => state.token);
  const productionUser = useSessionStore((state) => state.user);
  const productionInstanceUrl = useSessionStore((state) => state.instanceUrl);
  const productionConfig = useSessionStore((state) => state.config);
  const expectedNamespace = productionUser?.id ? cacheNamespace(productionInstanceUrl, productionUser.id) : null;
  const status = productionStatus === 'authenticated' ? 'signed-in' : productionStatus === 'pending' ? 'pending' : 'signed-out';
  const appearance = useColorScheme();
  const themePreference = usePrototypeStore((state) => state.preferences.theme);
  const [keyboardHandedOffToken, setKeyboardHandedOffToken] = useState<string | null>(null);
  // Android lands on the chat with the keyboard closed, so the login keyboard needs no handoff.
  const authKeyboardHandoffPending = Platform.OS !== 'android'
    && productionStatus === 'authenticated'
    && productionToken !== null
    && keyboardHandedOffToken !== productionToken
    && systemKeyboardIsVisible();
  const isDark = themePreference === 'dark' || (themePreference === 'system' && appearance !== 'light');
  const theme = useAppTheme();
  const [quietRoute, setQuietRoute] = useState<keyof RootStackParamList | null>(null);
  const navigationTheme = useMemo(() => {
    const base = isDark ? NavigationDarkTheme : NavigationLightTheme;
    // Android screens paint the Material surface, so the stack behind them must match it or a
    // neutral gray or black frame shows during transitions and the predictive back preview.
    if (Platform.OS === 'android') return {
      ...base,
      colors: { ...base.colors, primary: theme.accent, background: theme.background, card: theme.background, text: theme.text, border: theme.separator },
    };
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: isDark ? '#FFFFFF' : '#111114',
        background: isDark ? '#000000' : '#F5F5F7',
        card: isDark ? '#000000' : '#F5F5F7',
        text: isDark ? '#F7F7F8' : '#111114',
        border: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.09)',
      },
    };
  }, [isDark, theme]);
  useEffect(() => {
    usePrototypeStore.setState((state) => ({
      instance: {
        ...state.instance,
        url: productionInstanceUrl,
        name: productionConfig?.instance.name ?? state.instance.name,
        version: productionConfig?.instance.version ?? state.instance.version,
        signupOpen: productionConfig?.auth.signupEnabled ?? state.instance.signupOpen,
      },
      session: {
        status: productionStatus === 'authenticated' ? 'signed-in' : productionStatus === 'pending' ? 'pending' : 'signed-out',
        user: productionUser ? {
          id: productionUser.id,
          name: productionUser.name,
          email: productionUser.email,
          role: productionUser.role === 'pending' ? 'pending' : 'member',
          initials: productionUser.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?',
        } : null,
      },
    }));
  }, [productionConfig, productionInstanceUrl, productionStatus, productionUser]);
  useLayoutEffect(() => {
    if (productionStatus !== 'authenticated' || !expectedNamespace) {
      if (usePrototypeStore.getState().productionNamespace !== null) clearProductionScope();
      return;
    }
    if (usePrototypeStore.getState().productionNamespace !== expectedNamespace) {
      void hydrateProductionScope(expectedNamespace);
    }
  }, [expectedNamespace, productionStatus]);
  useEffect(() => {
    if (productionStatus !== 'authenticated' || !productionToken || keyboardHandedOffToken === productionToken) return undefined;
    if (!authKeyboardHandoffPending) {
      setKeyboardHandedOffToken(productionToken);
      return undefined;
    }

    return startAuthKeyboardHandoff({
      addKeyboardDidHideListener: (listener) => Keyboard.addListener('keyboardDidHide', listener),
      dismissKeyboard: () => {
        Keyboard.dismiss();
        void KeyboardController.dismiss({ animated: false }).catch(() => undefined);
      },
      isKeyboardVisible: systemKeyboardIsVisible,
      onComplete: () => setKeyboardHandedOffToken(productionToken),
      scheduleFallback: (listener, delayMs) => {
        const timeout = setTimeout(listener, delayMs);
        return () => clearTimeout(timeout);
      },
    });
  }, [authKeyboardHandoffPending, keyboardHandedOffToken, productionStatus, productionToken]);
  if (productionStatus === 'hydrating') return null;
  // Pending-account sign-out/deletion must discard the earlier signup form.
  if (status !== 'signed-in') return (
    <>
      <LazyAuthExperience key={status === 'pending' ? 'pending' : 'auth'} />
      <SignedOutSharedChat />
    </>
  );
  // Retain the focused auth input until its keyboard is fully gone. The chat
  // input can then mount and auto-focus against a clean keyboard state.
  if (authKeyboardHandoffPending) return <LazyAuthExperience key="auth" />;
  // Each signed-in account gets a fresh navigator, screens, and local state.
  return (
    <QuietRouteContext.Provider value={setQuietRoute}>
    <NavigationContainer key={productionUser?.id} theme={navigationTheme} onStateChange={() => { speechPlayback.stop(); clearTextSelection(); }}>
      <RootStack.Navigator
        initialRouteName="Chat"
        screenOptions={({ route }) => ({ animation: route.name === quietRoute ? 'none' : 'default', contentStyle: { backgroundColor: navigationTheme.colors.background }, headerShown: false, headerShadowVisible: false })}
        screenListeners={({ route }) => ({ transitionEnd: () => setQuietRoute((current) => current === route.name ? null : current) })}
      >
        <RootStack.Screen name="Chat" component={AppContent} />
        <RootStack.Screen name="Settings" getComponent={getMemberSettingsScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Settings' }} />
        <RootStack.Screen name="Account" getComponent={getAccountScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Account', headerBackTitle: 'Settings' }} />
        <RootStack.Screen name="EditProfile" getComponent={getEditProfileScreen} options={{ headerShown: Platform.OS === 'ios', presentation: Platform.OS === 'ios' ? 'formSheet' : 'card', title: 'Edit Profile' }} />
        <RootStack.Screen name="ChangePassword" getComponent={getChangePasswordScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Change Password', headerBackTitle: 'Account' }} />
        <RootStack.Screen name="DeleteAccount" getComponent={getDeleteAccountScreen} options={{ headerShown: false }} />
        <RootStack.Screen name="TwoFactor" getComponent={getTwoFactorScreen} options={{ headerShown: false }} />
        <RootStack.Screen name="Devices" getComponent={getDevicesScreen} options={{ headerShown: false }} />
        <RootStack.Screen name="Passkeys" getComponent={getPasskeysScreen} options={{ headerShown: false }} />
        <RootStack.Screen name="InstanceDetails" getComponent={getInstanceDetailsScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Pulpo Instance', headerBackTitle: 'Account' }} />
        <RootStack.Screen name="SettingsDetail" getComponent={getSettingsDetailScreen} options={{ headerShown: Platform.OS === 'ios', headerBackTitle: 'Settings' }} />
        {Platform.OS !== 'ios' && <RootStack.Screen name="PhoneShortcut" getComponent={getPhoneShortcutScreen} options={{ headerShown: false, presentation: 'card', title: 'Shortcut' }} />}
        {Platform.OS !== 'ios' && <RootStack.Screen name="PhoneSmartHome" getComponent={getPhoneSmartHomeScreen} options={{ headerShown: false, presentation: 'card', title: 'Home Assistant' }} />}
        <RootStack.Screen name="Friends" getComponent={getFriendsScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Friends', headerBackTitle: 'Settings' }} />
        <RootStack.Screen name="FriendProfile" getComponent={getFriendProfileScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Profile' }} />
        <RootStack.Screen name="FilesFolder" getComponent={getFilesFolderScreen} options={{ headerShown: Platform.OS === 'ios', headerLargeTitle: true, title: 'My files' }} />
        <RootStack.Screen name="FileDocument" getComponent={getFileDocumentScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Document' }} />
        <RootStack.Screen name="FileMarkdown" getComponent={getFileMarkdownScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Markdown' }} />
        <RootStack.Screen name="AudioPreview" getComponent={getAudioPreviewScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Audio preview' }} />
        <RootStack.Screen name="TextPreview" getComponent={getTextPreviewScreen} options={{ headerShown: false, title: 'File preview' }} />
        <RootStack.Screen name="FileQuiz" getComponent={getFileQuizScreen} options={{ headerShown: Platform.OS === 'ios', title: 'Quiz' }} />
        {Platform.OS !== 'ios' && <RootStack.Screen name="SharedChat" getComponent={getSharedChatScreen} options={{ headerShown: false, title: 'Shared chat' }} />}
      </RootStack.Navigator>
    </NavigationContainer>
    </QuietRouteContext.Provider>
  );
}

/** Opens a screen without the push animation: reopening where the user left the app is not a navigation. */
const QuietRouteContext = createContext<(routeName: keyof RootStackParamList) => void>(() => undefined);

/**
 * A shared-chat link opened while signed out shows over the sign-in screen, which stays as it was.
 * A modal window takes Back (and TalkBack) before any page of the sign-in screen underneath can.
 */
function SignedOutSharedChat() {
  const token = useShareLinkInbox((state) => state.pending);
  const close = useCallback(() => { useShareLinkInbox.getState().take(); }, []);
  if (!token) return null;
  const { SharedChatView } = require('../features/chat/SharedChatView') as typeof import('../features/chat/SharedChatView');
  return <Modal visible animationType="slide" onRequestClose={close} statusBarTranslucent navigationBarTranslucent><SharedChatView token={token} onClose={close} /></Modal>;
}

function AppContent({ navigation, route }: NativeStackScreenProps<RootStackParamList, 'Chat'>) {
  const isFocused = useIsFocused();
  const pendingImports = useSyncExternalStore(incomingFiles.subscribe, incomingFiles.getSnapshot);
  const navigatedImport = useRef<string | null>(null);
  const { styles } = useChatStyles();
  const queryClient = useQueryClient();
  const productionInstanceUrl = useSessionStore((state) => state.instanceUrl);
  const productionUserId = useSessionStore((state) => state.user?.id);
  const { height, width } = useWindowDimensions();
  const isDark = useColorScheme() === 'dark';
  const { reduceMotion } = useAccessibilityPreferences();
  const persistentSidebar = usesPersistentSidebar(width);
  const fold = useVerticalFold();
  const sidebarWidth = persistentSidebarWidth(fold, width);
  // Half open, the sidebar and the chat each keep their side of the fold clear.
  const foldMargin = persistentSidebar && fold && sidebarWidth === fold.center ? fold.end - fold.center : 0;
  // A resting 38pt radius matches the iPhone display's own corners, so it is
  // invisible there; shorter iPhones only round the chat panel while the drawer opens.
  const compactDrawerCorners = height <= COMPACT_DRAWER_HEIGHT;
  const drawerWidth = Math.min(Math.max(width - DRAWER_TRAILING_PEEK, 0), DRAWER_MAX_WIDTH);
  const openOffset = drawerWidth;
  // Android's drawer only slides, under a scrim, and opens from the start edge in either layout
  // direction; the iOS drawer keeps its scaled, rounded card.
  const materialDrawer = Platform.OS === 'android';
  const drawerDirection = materialDrawer && I18nManager.isRTL ? -1 : 1;

  const slideX = useSharedValue(0);
  const measuredMotion = useSharedValue<{ chatId: string; origin: number } | null>(null);
  useAnimatedReaction(() => measuredMotion.value ? slideX.value : null, (offset) => {
    const sample = measuredMotion.value;
    if (sample && offset !== null && Math.abs(offset - sample.origin) > 0.5) {
      measuredMotion.value = null;
      runOnJS(recordChatSelection)(sample.chatId, 'motionStart', undefined, Date.now());
    }
  });
  const gestureStartX = useSharedValue(0);
  const wideSidebarProgress = useSharedValue(1);
  const wideSidebarGestureStart = useSharedValue(1);
  const [panelOpen, setPanelOpen] = useState(false);
  const [drawerTransition] = useState(createDrawerTransition);
  const [openingChat, setOpeningChat] = useState<HistoryChatSummary | null>(null);
  const pendingChatSlide = useRef<(() => void) | null>(null);
  const chatPreparation = useRef<ReturnType<typeof prepareChatSelection> | null>(null);
  const timedSelection = useRef<string | null>(null);
  const revealChatFrame = useRef<number | null>(null);
  const [wideSidebarVisible, setWideSidebarVisible] = useState(true);
  // On Android the persistent sidebar keeps its width while it slides, so the chat beside it
  // re-wraps once (when the sidebar starts to show, or once it has hidden) instead of every frame.
  const [wideSidebarFrameOpen, setWideSidebarFrameOpen] = useState(true);
  const drawerPanStart = useSharedValue({ x: 0, y: 0, armed: false });
  const historyBackAction = useRef<(() => boolean) | null>(null);
  // What a hardware keyboard's Escape ends in the chat itself (an edit, dictation), set by the chat view.
  const chatEscapeAction = useRef<(() => boolean) | null>(null);
  const composerInputRef = useRef<TextInput>(null);
  const [composerFocusSuppressed, setComposerFocusSuppressed] = useState(false);
  const composerFocusRevision = useRef(0);
  // Android opens the app, and an account after sign-in, with the keyboard closed; only an
  // explicit new chat focuses the composer.
  const [composerFocusRequest, setComposerFocusRequest] = useState<{
    revision: number;
    target: 'composer' | 'content';
  }>({ revision: 0, target: Platform.OS === 'android' ? 'content' : 'composer' });
  const storedChats = usePrototypeStore((state) => state.chats);
  const defaultModelId = usePrototypeStore((state) => state.defaultModelId);
  const automaticChatExpiration = usePrototypeStore((state) => state.preferences.automaticChatExpiration);
  const defaultNewChatAutoExpire = usePrototypeStore((state) => state.preferences.newChatAutoExpire);
  const [draftAutoExpire, setDraftAutoExpire] = useState<boolean | null>(null);
  const newChatAutoExpire = draftAutoExpire ?? defaultNewChatAutoExpire;
  const productionScopeReady = usePrototypeStore((state) => state.productionScopeReady);
  const modelCatalogReady = usePrototypeStore((state) => state.modelCatalogReady);
  const modelCatalogStatus = usePrototypeStore((state) => state.modelCatalogStatus);
  const chatListStatus = usePrototypeStore((state) => state.chatListStatus);
  const modelPickerScopeReady = usePrototypeStore((state) => state.modelPickerScopeReady);
  // Android keeps the launch splash up until this screen has laid out with the cached models and chats.
  const [shellLaidOut, setShellLaidOut] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'android' && shellLaidOut && productionScopeReady && modelPickerScopeReady) markLaunchContentReady();
  }, [modelPickerScopeReady, productionScopeReady, shellLaidOut]);
  const upsertChat = usePrototypeStore((state) => state.upsertChat);
  const discardStoredChat = usePrototypeStore((state) => state.discardChat);
  const appendStoredMessage = usePrototypeStore((state) => state.appendMessage);
  const updateStoredMessage = usePrototypeStore((state) => state.updateMessage);
  const prototypeModels = usePrototypeStore((state) => state.models);
  const agentAvailable = usePrototypeStore((state) => state.agentAvailable);
  const iconCacheRevision = useCatalogIconCacheRevision();
  const availableModels = useMemo(() => {
    // Re-resolve local file URIs whenever a background icon download completes.
    void iconCacheRevision;
    return prototypeModels.map((model) => prototypeModelToLegacy(model, isDark));
  }, [iconCacheRevision, isDark, prototypeModels]);
  const [selectedModelId, setSelectedModelId] = useState(() => defaultModelId || prototypeModels[0]?.id || '');
  const composerFollowsDefaultModel = useRef(true);
  const selectedPrototypeModel = useMemo(
    () => prototypeModels.find((model) => model.id === selectedModelId) ?? prototypeModels[0],
    [prototypeModels, selectedModelId],
  );
  const selectedModel = useMemo(
    () => availableModels.find((model) => model.id === selectedModelId)
      ?? availableModels[0]
      // Android tells a catalog that failed to load apart from one with no models.
      ?? (Platform.OS === 'android'
        ? modelCatalogStatus === 'error' ? MODEL_CATALOG_ERROR_MODEL : modelCatalogStatus === 'ready' ? UNAVAILABLE_MODEL : LOADING_MODEL
        : modelCatalogReady ? UNAVAILABLE_MODEL : LOADING_MODEL),
    [availableModels, modelCatalogReady, modelCatalogStatus, selectedModelId],
  );
  const generationPreferences = usePreferencesStore((state) => state.generation);
  const presetSelections = useMemo(
    () => resolveGenerationSelections(selectedPrototypeModel, generationPreferences[selectedModel.id]),
    [generationPreferences, selectedModel.id, selectedPrototypeModel],
  );
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const remoteStartedChatId = useRef<string | null>(null);
  useEffect(() => { speechPlayback.stop(); return speechPlayback.stop; }, [activeChatId]);
  const [newChatTemporary, setNewChatTemporary] = useState(false);
  const [savingTemporaryChatId, setSavingTemporaryChatId] = useState<string | null>(null);
  const [assistantStatus, setAssistantStatus] = useState<'idle' | 'thinking' | 'streaming'>('idle');
  const assistantStatusRef = useRef(assistantStatus);
  assistantStatusRef.current = assistantStatus;
  const activeChatIdRef = useRef(activeChatId);
  activeChatIdRef.current = activeChatId;
  const thinkingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeResponseId = useRef<string | null>(null);
  const activeResponseSubscription = useRef<(() => void) | null>(null);
  const projectHistory = useMemo(() => {
    // Discard cached summary ownership when the account or instance changes.
    void productionInstanceUrl;
    void productionUserId;
    return createHistoryProjector();
  }, [productionInstanceUrl, productionUserId]);
  const pendingTemporaryStart = useRef<{
    chatId: string;
    promise: ReturnType<typeof startServerChat>;
  } | null>(null);

  const trackActiveResponse = useCallback((response: { responseId: string; status: string; sequence: number }) => {
    activeResponseSubscription.current?.();
    activeResponseSubscription.current = null;
    const active = response.status === 'queued' || response.status === 'in_progress';
    activeResponseId.current = active ? response.responseId : null;
    if (active) activeResponseSubscription.current = subscribeToResponse(response.responseId, response.sequence);
    return active;
  }, []);

  useEffect(() => {
    if (!persistentSidebar) return;
    setPanelOpen(false);
    slideX.value = 0;
  }, [persistentSidebar, slideX]);

  // Android: rotating or resizing the window with the drawer open keeps it fully open at its new width.
  const drawerOpenOffset = useRef(openOffset);
  useEffect(() => {
    if (drawerOpenOffset.current === openOffset) return;
    drawerOpenOffset.current = openOffset;
    if (!materialDrawer || persistentSidebar || !panelOpen) return;
    cancelAnimation(slideX);
    slideX.value = openOffset;
  }, [materialDrawer, openOffset, panelOpen, persistentSidebar, slideX]);

  useEffect(() => {
    const nextModelId = reconcileComposerModelId(
      prototypeModels,
      selectedModelId,
      defaultModelId,
      composerFollowsDefaultModel.current,
    );
    if (nextModelId !== selectedModelId) setSelectedModelId(nextModelId);
  }, [defaultModelId, prototypeModels, selectedModelId]);

  useEffect(() => useRealtimeStore.subscribe((state) => {
    const responseId = activeResponseId.current;
    if (!responseId) return;
    const status = state.snapshots[responseId]?.status;
    if (!status || status === 'queued' || status === 'in_progress') return;
    activeResponseId.current = null;
    activeResponseSubscription.current?.();
    activeResponseSubscription.current = null;
    setAssistantStatus('idle');
    announce(status === 'completed' ? 'Response complete'
      : status === 'failed' ? responseFailedAnnouncement(state.snapshots[responseId]?.error)
        : 'Response stopped');
    if (status === 'completed') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
  }), []);

  useEffect(() => {
    return () => {
      if (thinkingTimer.current) clearTimeout(thinkingTimer.current);
      activeResponseSubscription.current?.();
      activeResponseSubscription.current = null;
    };
  }, []);

  useEffect(() => {
    const requestedChatId = route.params?.chatId;
    if (!requestedChatId || !storedChats.some((chat) => chat.id === requestedChatId && chat.deletedAt === null)) return;
    drawerTransition.cancel();
    pendingChatSlide.current = null;
    chatPreparation.current?.cancel();
    chatPreparation.current = null;
    setOpeningChat(null);
    cancelAnimation(slideX);
    slideX.value = 0;
    setPanelOpen(false);
    setComposerFocusSuppressed(false);
    composerFollowsDefaultModel.current = false;
    setActiveChatId(requestedChatId);
    const requestedChat = storedChats.find((chat) => chat.id === requestedChatId);
    if (requestedChat?.modelId) setSelectedModelId(requestedChat.modelId);
    setAssistantStatus('idle');
    navigation.setParams({ chatId: undefined });
  }, [drawerTransition, navigation, route.params?.chatId, slideX, storedChats]);

  const dismissComposer = useCallback(() => {
    composerInputRef.current?.blur();
    Keyboard.dismiss();
  }, []);

  const finishExistingChatTransition = useCallback(() => {
    setComposerFocusSuppressed(false);
    if (existingChatFocusTarget(hardwareKeyboardAttached()) === 'content') {
      dismissComposer();
      return;
    }
    // Asked again once the composer is editable, which it is not while a chat opens.
    composerFocusRevision.current += 1;
    setComposerFocusRequest({ revision: composerFocusRevision.current, target: 'composer' });
  }, [dismissComposer]);

  const interruptDrawerTransition = useCallback(() => {
    drawerTransition.cancel();
    pendingChatSlide.current = null;
    chatPreparation.current?.cancel();
    chatPreparation.current = null;
    setOpeningChat(null);
    setComposerFocusSuppressed(false);
  }, [drawerTransition]);

  useLayoutEffect(() => {
    pendingChatSlide.current = null;
    chatPreparation.current?.cancel();
    chatPreparation.current = null;
    setOpeningChat(null);
    cancelAnimation(slideX);
    slideX.value = 0;
    setPanelOpen(false);
    setComposerFocusSuppressed(false);
    return () => {
      drawerTransition.cancel();
      pendingChatSlide.current = null;
      chatPreparation.current?.cancel();
      chatPreparation.current = null;
      if (revealChatFrame.current !== null) cancelAnimationFrame(revealChatFrame.current);
    };
  }, [drawerTransition, productionInstanceUrl, productionUserId, persistentSidebar, slideX]);

  const animatePanel = useCallback((open: boolean, velocity = 0, onFinished?: () => void) => {
    if (open || !onFinished) {
      pendingChatSlide.current = null;
      chatPreparation.current?.cancel();
      chatPreparation.current = null;
      setOpeningChat(null);
    }
    const timedChat = !open && onFinished ? timedSelection.current : null;
    const measure = hasChatSelectionObserver();
    if (timedChat && measure) measuredMotion.value = { chatId: timedChat, origin: slideX.value };
    if (timedChat) recordChatSelection(timedChat, 'slideStart');
    const finish = drawerTransition.begin(() => {
      if (timedChat) recordChatSelection(timedChat, 'slideEnd');
      setPanelOpen(open);
      setComposerFocusSuppressed(false);
      onFinished?.();
      refreshAccessibilityFrames();
    });
    if (persistentSidebar) {
      finish(true);
      return;
    }
    // Existing-chat selection retains drawer keyboard ownership until closure. Ordinary closure
    // (including New Chat) hands layout/focus back now, before autofocus runs.
    if (open || !onFinished) setPanelOpen(open);
    if (open) {
      setComposerFocusSuppressed(false);
      Keyboard.dismiss();
      clearTextSelection();
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const target = open ? openOffset : 0;
    if (reduceMotion) {
      slideX.value = target;
      finish(true);
      return;
    }
    slideX.value = withSpring(target, {
      velocity,
      damping: 26,
      stiffness: 240,
      mass: 0.9,
      overshootClamping: true,
    }, (finished) => {
      if (timedChat && measure && finished) runOnJS(recordChatSelection)(timedChat, 'motionEnd', undefined, Date.now());
      runOnJS(finish)(finished === true);
    });
  }, [drawerTransition, measuredMotion, openOffset, persistentSidebar, reduceMotion, slideX]);

  const animateWideSidebar = useCallback((visible: boolean, velocity = 0) => {
    setWideSidebarVisible(visible);
    if (!visible) dismissOnScreenKeyboard();
    else clearTextSelection();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const target = visible ? 1 : 0;
    const closesFrame = materialDrawer && !visible;
    if (materialDrawer && visible) setWideSidebarFrameOpen(true);
    if (closesFrame && reduceMotion) setWideSidebarFrameOpen(false);
    wideSidebarProgress.value = reduceMotion ? target : withSpring(target, {
      velocity: velocity / sidebarWidth,
      damping: 26,
      stiffness: 240,
      mass: 0.9,
      overshootClamping: true,
    }, closesFrame ? (finished) => {
      if (finished) runOnJS(setWideSidebarFrameOpen)(false);
    } : undefined);
  }, [materialDrawer, reduceMotion, sidebarWidth, wideSidebarProgress]);

  const togglePanel = useCallback(() => {
    if (persistentSidebar) {
      animateWideSidebar(!wideSidebarVisible);
      return;
    }
    animatePanel(true);
  }, [animatePanel, animateWideSidebar, persistentSidebar, wideSidebarVisible]);

  // A drawer or sidebar drag has started over the chat.
  const dismissKeyboard = useCallback(() => {
    Keyboard.dismiss();
    clearTextSelection();
  }, []);

  const finishPanelGesture = useCallback((open: boolean) => {
    setPanelOpen(open);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const settlePanelGesture = useCallback((velocityX: number) => {
    'worklet';
    const open = velocityX > 500
      ? true
      : velocityX < -500
        ? false
        : slideX.value > openOffset * 0.45;
    const target = open ? openOffset : 0;
    slideX.value = reduceMotion ? target : withSpring(target, {
      velocity: velocityX,
      damping: 26,
      stiffness: 240,
      mass: 0.9,
      overshootClamping: true,
    });
    runOnJS(finishPanelGesture)(open);
  }, [finishPanelGesture, openOffset, reduceMotion, slideX]);

  // Android starts a drawer pan only for a clearly horizontal finger drag (see drawerPanDecision),
  // never for a mouse or stylus drag, which selects text.
  const withMaterialDrawerActivation = useCallback((pan: ReturnType<typeof Gesture.Pan>, opening: boolean) => pan
    .manualActivation(true)
    .onTouchesDown((event, manager) => {
      'worklet';
      const touch = event.changedTouches[0];
      if (event.state === ACTIVE_GESTURE) return;
      if (event.pointerType !== TOUCH_POINTER || event.numberOfTouches > 1 || !touch) {
        manager.fail();
        return;
      }
      drawerPanStart.value = { x: touch.absoluteX, y: touch.absoluteY, armed: false };
    })
    .onTouchesMove((event, manager) => {
      'worklet';
      // Once the drawer follows the finger, it keeps following until the finger lifts.
      const touch = event.allTouches[0];
      if (event.state === ACTIVE_GESTURE || !touch) return;
      const start = drawerPanStart.value;
      const decision = drawerPanDecision(drawerDirection * (touch.absoluteX - start.x), touch.absoluteY - start.y, opening, start.armed);
      if (decision === 'activate') manager.activate();
      else if (decision === 'fail') manager.fail();
      else if (decision === 'arm') drawerPanStart.value = { ...start, armed: true };
    }), [drawerDirection, drawerPanStart]);

  const openPanelGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(!persistentSidebar && !panelOpen)
      .onStart(() => {
        cancelAnimation(slideX);
        runOnJS(interruptDrawerTransition)();
        gestureStartX.value = slideX.value;
        runOnJS(dismissKeyboard)();
      })
      .onUpdate((event) => {
        slideX.value = Math.max(0, Math.min(openOffset, gestureStartX.value + drawerDirection * event.translationX));
      })
      .onEnd((event) => settlePanelGesture(drawerDirection * event.velocityX));
    return materialDrawer ? withMaterialDrawerActivation(pan, true) : pan.activeOffsetX(10).failOffsetY([-12, 12]);
  }, [
    dismissKeyboard,
    drawerDirection,
    gestureStartX,
    interruptDrawerTransition,
    materialDrawer,
    openOffset,
    panelOpen,
    persistentSidebar,
    settlePanelGesture,
    slideX,
    withMaterialDrawerActivation,
  ]);

  const closePanelGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(!persistentSidebar && panelOpen)
      .onStart(() => {
        cancelAnimation(slideX);
        runOnJS(interruptDrawerTransition)();
        gestureStartX.value = slideX.value;
      })
      .onUpdate((event) => {
        slideX.value = Math.max(0, Math.min(openOffset, gestureStartX.value + drawerDirection * event.translationX));
      })
      .onEnd((event) => settlePanelGesture(drawerDirection * event.velocityX));
    return materialDrawer ? withMaterialDrawerActivation(pan, false) : pan.activeOffsetX([-10, 10]).failOffsetY([-12, 12]);
  }, [
    drawerDirection,
    gestureStartX,
    interruptDrawerTransition,
    materialDrawer,
    openOffset,
    panelOpen,
    persistentSidebar,
    settlePanelGesture,
    slideX,
    withMaterialDrawerActivation,
  ]);

  const finishWideSidebarGesture = useCallback((visible: boolean) => {
    setWideSidebarVisible(visible);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const settleWideSidebarGesture = useCallback((velocityX: number) => {
    'worklet';
    const visible = velocityX > 500
      ? true
      : velocityX < -500
        ? false
        : wideSidebarProgress.value > 0.45;
    const target = visible ? 1 : 0;
    wideSidebarProgress.value = reduceMotion ? target : withSpring(target, {
      velocity: velocityX / sidebarWidth,
      damping: 26,
      stiffness: 240,
      mass: 0.9,
      overshootClamping: true,
    });
    runOnJS(finishWideSidebarGesture)(visible);
  }, [finishWideSidebarGesture, reduceMotion, sidebarWidth, wideSidebarProgress]);

  // Android tablets show and hide the sidebar from the toolbar button only: a swipe anywhere would
  // also catch drags over tables, code and text selection.
  const wideSidebarGesture = useMemo(() => Gesture.Pan()
    .enabled(persistentSidebar && !materialDrawer)
    .activeOffsetX([-10, 10])
    .failOffsetY([-12, 12])
    .onStart(() => {
      cancelAnimation(wideSidebarProgress);
      wideSidebarGestureStart.value = wideSidebarProgress.value;
      runOnJS(dismissKeyboard)();
    })
    .onUpdate((event) => {
      wideSidebarProgress.value = Math.max(
        0,
        Math.min(1, wideSidebarGestureStart.value + event.translationX / sidebarWidth),
      );
    })
    .onEnd((event) => settleWideSidebarGesture(event.velocityX)), [
      dismissKeyboard,
      materialDrawer,
      persistentSidebar,
      settleWideSidebarGesture,
      sidebarWidth,
      wideSidebarGestureStart,
      wideSidebarProgress,
    ]);

  const panelGesture = useMemo(
    () => Gesture.Simultaneous(openPanelGesture, closePanelGesture, wideSidebarGesture),
    [closePanelGesture, openPanelGesture, wideSidebarGesture],
  );

  const mainAnimatedStyle = useAnimatedStyle(() => {
    if (persistentSidebar) {
      return {
        borderTopLeftRadius: 0,
        borderTopRightRadius: 0,
        borderBottomLeftRadius: 0,
        borderBottomRightRadius: 0,
        shadowOpacity: 0,
        transform: [{ translateX: 0 }, { scale: 1 }],
      };
    }
    const drawerOpen = slideX.value !== 0;
    const progress = openOffset > 0 ? slideX.value / openOffset : 0;
    const drawerCornerRadius = !drawerOpen
      ? 0
      : compactDrawerCorners
        ? interpolate(progress, [0, 1], [0, 38])
        : 38;
    return {
      borderTopLeftRadius: drawerCornerRadius,
      borderBottomLeftRadius: drawerCornerRadius,
      shadowOpacity: drawerOpen ? 0.5 : 0,
      transform: [
        { translateX: slideX.value },
        { scale: reduceMotion ? 1 : interpolate(progress, [0, 1], [1, 0.965]) },
      ],
    };
  }, [compactDrawerCorners, openOffset, persistentSidebar, reduceMotion]);
  const scrimAnimatedStyle = useAnimatedStyle(() => ({
    opacity: openOffset > 0 ? interpolate(slideX.value, [0, openOffset], [0, DRAWER_SCRIM_OPACITY], 'clamp') : 0,
  }), [openOffset]);
  const panelAnimatedStyle = useAnimatedStyle(() => ({
    // Keep the virtualized list measured before the first swipe frame.
    // Interaction and accessibility are gated on the enclosing view.
    opacity: (persistentSidebar ? wideSidebarProgress.value : slideX.value) === 0 ? 0 : 1,
    transform: [{
      translateX: persistentSidebar ? 0
        // Android's modal drawer slides in over the chat, which stays where it is.
        : materialDrawer ? drawerDirection * modalDrawerTranslation(slideX.value, openOffset)
          : reduceMotion ? 0 : drawerDirection * interpolate(slideX.value, [0, openOffset], [-36, 0]),
    }],
  }), [drawerDirection, materialDrawer, openOffset, persistentSidebar, reduceMotion, wideSidebarProgress]);
  const sidebarFrameAnimatedStyle = useAnimatedStyle(() => {
    if (persistentSidebar && materialDrawer) {
      return {
        width: wideSidebarFrameOpen ? sidebarWidth : 0,
        borderRightWidth: wideSidebarFrameOpen ? StyleSheet.hairlineWidth : 0,
      };
    }
    return {
      width: persistentSidebar
        ? interpolate(wideSidebarProgress.value, [0, 1], [0, sidebarWidth])
        : drawerWidth,
      borderRightWidth: persistentSidebar
        ? interpolate(wideSidebarProgress.value, [0, 1], [0, StyleSheet.hairlineWidth])
        : 0,
    };
  }, [drawerWidth, materialDrawer, persistentSidebar, sidebarWidth, wideSidebarFrameOpen, wideSidebarProgress]);
  const sidebarContentAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{
      translateX: persistentSidebar
        ? drawerDirection * interpolate(wideSidebarProgress.value, [0, 1], [-sidebarWidth, 0])
        : 0,
    }],
  }), [drawerDirection, persistentSidebar, sidebarWidth, wideSidebarProgress]);
  const historyVisible = persistentSidebar ? wideSidebarVisible : panelOpen;
  const historyChats = useMemo(() => projectHistory(storedChats), [projectHistory, storedChats]);
  const loadHistoryPreview = useCallback((chatId: string) => {
    if (!productionUserId) return;
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    const localChatLimit = usePrototypeStore.getState().preferences.localChatLimit;
    void hydrateProductionChatPreview(queryClient, namespace, chatId, localChatLimit).catch(() => undefined);
  }, [productionInstanceUrl, productionUserId, queryClient]);
  const activePrototypeChat = useMemo(() => storedChats.find((chat) => chat.id === activeChatId && chat.deletedAt === null) ?? null, [activeChatId, storedChats]);
  useEffect(() => {
    if (!activePrototypeChat || remoteStartedChatId.current !== activePrototypeChat.id) return;
    remoteStartedChatId.current = null;
    setSelectedModelId(activePrototypeChat.modelId);
  }, [activePrototypeChat]);
  const openStartedChat = useCallback((chatId: string) => {
    composerFollowsDefaultModel.current = false;
    remoteStartedChatId.current = chatId;
    setActiveChatId(chatId);
    setAssistantStatus('idle');
    // Keep the mounted TextInput and keyboard focused. ProductionBridge loads
    // and subscribes to the selected chat while its composer changes draft scope.
  }, []);
  const chatAutoExpire = activePrototypeChat
    ? activePrototypeChat.expiresAt != null
    : automaticChatExpiration !== 'disabled' && newChatAutoExpire;
  const showAutoExpirationControl = !(activePrototypeChat?.temporary ?? newChatTemporary) && (activePrototypeChat
    ? automaticChatExpiration !== 'disabled' || activePrototypeChat.expiresAt != null
    : automaticChatExpiration !== 'disabled');
  const changeAutoExpiration = useCallback((enabled: boolean) => {
    if (activePrototypeChat) {
      usePrototypeStore.getState().setChatAutoExpiration(activePrototypeChat.id, enabled);
      return;
    }
    setDraftAutoExpire(enabled);
  }, [activePrototypeChat]);
  const currentAssistantStatus = useCallback((targetChatId: string | null = activeChatIdRef.current) => {
    const remoteStatus = selectedAssistantStatus(selectChatMessages(usePrototypeStore.getState(), targetChatId));
    if (productionUserId) return remoteStatus;
    return assistantStatusRef.current === 'idle' ? remoteStatus : assistantStatusRef.current;
  }, [productionUserId]);

  const abandonActiveTemporaryChat = useCallback(() => {
    if (!activeChatId) return;
    const state = usePrototypeStore.getState();
    const chat = state.chats.find((candidate) => candidate.id === activeChatId);
    if (!chat?.temporary) return;
    const chatMessages = selectChatMessages(state, chat.id);
    discardStoredChat(chat.id);
    if (!productionUserId) return;
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    for (const draftId of [chat.id, localComposerDraftId(chat.id, true)]) {
      deleteCachedComposerDraft(composerDraftScope(namespace, draftId));
      void saveDraft(namespace, draftId, '', []);
    }
    discardOptimisticChat(namespace, chat.id);
    queryClient.removeQueries({ queryKey: queryKeys.chat(namespace, chat.id), exact: true });
    for (const message of chatMessages) {
      if (message.role !== 'assistant') continue;
      useRealtimeStore.getState().removeSnapshot(message.id);
      void deleteResponseCursor(namespace, message.id);
    }
  }, [activeChatId, discardStoredChat, productionInstanceUrl, productionUserId, queryClient]);

  const selectChat = useCallback((chat: HistoryChatSummary) => {
    timedSelection.current = chat.id;
    recordChatSelection(chat.id, 'tap', selectChatDetailLoaded(usePrototypeStore.getState(), chat.id));
    drawerTransition.cancel();
    if (thinkingTimer.current) clearTimeout(thinkingTimer.current);
    thinkingTimer.current = null;
    setComposerFocusSuppressed(true);
    dismissComposer();
    chatPreparation.current?.cancel();
    chatPreparation.current = productionUserId && idSchema.safeParse(chat.id).success
      ? prepareChatSelection(queryClient, cacheNamespace(productionInstanceUrl, productionUserId), chat.id, usePreferencesStore.getState().localChatLimit)
      : null;
    // Commit the content cover first, then start native movement before asking
    // React to mount the destination's bounded initial viewport.
    pendingChatSlide.current = () => {
      // Removing an already mounted huge Markdown tree can stall UIKit too.
      // Retain that tree under the cover until the spring completes.
      const deferReplacement = activeChatId !== chat.id && hasLargeInitialMessage(selectChatMessages(usePrototypeStore.getState(), activeChatId));
      const activate = () => {
        const session = useSessionStore.getState();
        if (session.instanceUrl !== productionInstanceUrl || session.user?.id !== productionUserId) {
          chatPreparation.current?.cancel();
          chatPreparation.current = null;
          setOpeningChat(null);
          return;
        }
        const selected = usePrototypeStore.getState().chats.find((item) => item.id === chat.id && item.deletedAt === null);
        if (!selected) {
          chatPreparation.current?.cancel();
          chatPreparation.current = null;
          setOpeningChat(null);
          return;
        }
        abandonActiveTemporaryChat();
        composerFollowsDefaultModel.current = false;
        recordChatSelection(selected.id, 'activate');
        startTransition(() => {
          setActiveChatId(selected.id);
          setSelectedModelId(selected.modelId);
          setAssistantStatus('idle');
          composerFocusRevision.current += 1;
          setComposerFocusRequest({ revision: composerFocusRevision.current, target: existingChatFocusTarget(hardwareKeyboardAttached()) });
        });
      };
      animatePanel(false, 0, () => {
        if (deferReplacement) activate();
        else {
          chatPreparation.current?.finish();
          chatPreparation.current = null;
        }
        finishExistingChatTransition();
      });
      if (!deferReplacement) activate();
    };
    setOpeningChat({ ...chat });
  }, [abandonActiveTemporaryChat, activeChatId, animatePanel, dismissComposer, drawerTransition, finishExistingChatTransition, productionInstanceUrl, productionUserId, queryClient]);

  useLayoutEffect(() => {
    const start = pendingChatSlide.current;
    pendingChatSlide.current = null;
    start?.();
  }, [openingChat]);

  const revealSelectedChat = useCallback((chatId: string) => {
    if (!openingChat || openingChat.id !== chatId || activeChatId !== chatId) return;
    if (revealChatFrame.current !== null) cancelAnimationFrame(revealChatFrame.current);
    const preparation = chatPreparation.current;
    // Native layout is ready. Reveal on the next frame, guarding replacement selections.
    revealChatFrame.current = requestAnimationFrame(() => {
      revealChatFrame.current = null;
      preparation?.finish();
      if (chatPreparation.current === preparation) chatPreparation.current = null;
      recordChatSelection(chatId, 'contentReady');
      setOpeningChat((current) => current === openingChat ? null : current);
    });
  }, [activeChatId, openingChat]);

  // Android: a transcript that fails to load, waits for a connection or takes too long shows its
  // own state in the chat instead of staying behind the opening cover.
  const openingChatIssue = usePrototypeStore((state) => Platform.OS === 'android' && openingChat && state.chatLoadIssue?.chatId === openingChat.id
    && !selectChatDetailLoaded(state, openingChat.id)
    ? state.chatLoadIssue.kind
    : null);
  useEffect(() => {
    if (Platform.OS !== 'android' || !openingChat || activeChatId !== openingChat.id) return undefined;
    const uncover = () => {
      const preparation = chatPreparation.current;
      preparation?.finish();
      if (chatPreparation.current === preparation) chatPreparation.current = null;
      setOpeningChat((current) => current === openingChat ? null : current);
    };
    if (openingChatIssue) {
      uncover();
      return undefined;
    }
    const timer = setTimeout(uncover, CHAT_OPENING_COVER_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [activeChatId, openingChat, openingChatIssue]);

  const openRecalledChat = useCallback((chatId: string) => {
    const source = historyChats.find((chat) => chat.id === chatId);
    if (!source) {
      showAlert('Source unavailable', 'This recalled chat was deleted, trashed, expired, or is no longer accessible.');
      return;
    }
    selectChat(source);
  }, [historyChats, selectChat]);

  const newChat = useCallback((temporaryByDefault = false) => {
    interruptDrawerTransition();
    if (thinkingTimer.current) clearTimeout(thinkingTimer.current);
    thinkingTimer.current = null;
    abandonActiveTemporaryChat();
    setAssistantStatus('idle');
    setActiveChatId(null);
    setNewChatTemporary(temporaryByDefault);
    composerFollowsDefaultModel.current = true;
    setSelectedModelId(reconcileComposerModelId(prototypeModels, '', defaultModelId, true));
  }, [abandonActiveTemporaryChat, defaultModelId, interruptDrawerTransition, prototypeModels]);

  useEffect(() => {
    if (!productionScopeReady || !productionUserId) return;
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    const incoming = pendingImports.find((item) => item.namespace === namespace);
    if (!incoming || navigatedImport.current === incoming.id) return;
    navigatedImport.current = incoming.id;
    const openInNewChat = () => {
      navigation.popTo('Chat', { chatId: undefined });
      if (activeChatId) newChat();
      animatePanel(false);
      setComposerFocusSuppressed(false);
      composerFocusRevision.current += 1;
      setComposerFocusRequest({ revision: composerFocusRevision.current, target: 'composer' });
    };
    const temporaryChatOpen = Boolean(activeChatId) && usePrototypeStore.getState().chats.some((chat) => chat.id === activeChatId && chat.temporary);
    if (Platform.OS !== 'android' || !temporaryChatOpen) {
      openInNewChat();
      return;
    }
    // Starting the new chat deletes the temporary one, so Android asks first. Keeping it drops
    // what was shared rather than leaving it to turn up in some later new chat.
    const keepTemporaryChat = () => {
      for (const item of incomingFiles.getSnapshot()) {
        if (item.namespace === namespace) void incomingFiles.finish(item.id, false).catch(() => undefined);
      }
    };
    showAlert('Discard temporary chat?', 'What you shared opens in a new chat, and this temporary chat is deleted.', [
      { text: 'Keep chat', style: 'cancel', onPress: keepTemporaryChat },
      { text: 'Discard', style: 'destructive', onPress: openInNewChat },
    ], { cancelable: true, onDismiss: keepTemporaryChat });
  }, [activeChatId, animatePanel, navigation, newChat, pendingImports, productionInstanceUrl, productionScopeReady, productionUserId]);
  // Files links (pulpo://files/…) open their screen once the account's data is ready.
  const filesLink = useFilesLinkInbox((state) => state.pending);
  const openFileItem = useOpenFileItem();
  const filesLinkGeneration = useRef(0);
  // A lookup still running when the account changes opens nothing.
  useEffect(() => { filesLinkGeneration.current += 1; }, [productionUserId]);
  useEffect(() => {
    if (!filesLink || !productionScopeReady || !productionUserId) return;
    const url = useFilesLinkInbox.getState().take();
    const destination = url ? parseFilesLink(url, productionInstanceUrl) : null;
    if (!destination) {
      // Android opens pulpo.baby's Files links in the app (a verified App Link) for every account,
      // so one this account can't open goes on to the browser, or says why it can't.
      if (url && Platform.OS === 'android') {
        const page = filesLinkWebFallback(url);
        const cannotOpen = () => { showSnackbar({ message: 'Pulpo can’t open this link' }); };
        if (page) void openInCustomTab(page).catch(cannotOpen);
        else cannotOpen();
      }
      return;
    }
    const generation = ++filesLinkGeneration.current;
    animatePanel(false);
    Keyboard.dismiss();
    if (destination.type === 'trash') navigation.push('FilesFolder', { folderId: trashFolderRef(destination.folderId) });
    else if (destination.type === 'folder') navigation.push('FilesFolder', { folderId: destination.id });
    else {
      // As on the web, a file link is any kind of file: what it is decides where it opens. Items seen
      // before are known offline too; anything else says why it can't open. Looked up once and at
      // once, outside the shared query, which would wait for the connection to come back; dropped if
      // another link came (or the account changed) meanwhile.
      const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
      void lookUpFileNode(namespace, destination.id).then(
        (value) => {
          if (generation !== filesLinkGeneration.current) return;
          queryClient.setQueryData(filesQueryKeys.node(namespace, destination.id), value);
          void openFileItem(value.node);
        },
        (error: unknown) => { if (generation === filesLinkGeneration.current) showAlert('Can’t open this link', filesErrorMessage(error)); },
      );
    }
  }, [animatePanel, filesLink, navigation, openFileItem, productionInstanceUrl, productionScopeReady, productionUserId, queryClient]);
  const shortcutDestination = useShortcutInbox((state) => state.pending[0]);
  const shortcutActions = useRef({ animatePanel, dismissComposer, finishExistingChatTransition, interruptDrawerTransition, navigation, newChat, abandonActiveTemporaryChat });
  shortcutActions.current = { animatePanel, dismissComposer, finishExistingChatTransition, interruptDrawerTransition, navigation, newChat, abandonActiveTemporaryChat };
  useEffect(() => {
    const destination = shortcutDestination;
    if (!destination || !productionScopeReady) return;
    let disposed = false;
    const handle = async () => {
      try {
        if (destination.scope !== shortcutsScope()) throw new Error('Open the account and server this shortcut was created for, or enable Apple Shortcuts in Settings.');
        if (destination.action === 'open-chat' && destination.chatId) {
          const owner = useSessionStore.getState();
          const chat = await apiRequest<ServerChat>(`/api/chats/${destination.chatId}?format=compact&scope=active`);
          if (disposed || useSessionStore.getState().token !== owner.token || destination.scope !== shortcutsScope()) return;
          if (chat.temporary || chat.deletedAt) throw new Error('This chat is no longer available.');
          const namespace = cacheNamespace(owner.instanceUrl, owner.user!.id);
          queryClient.setQueryData(queryKeys.chat(namespace, chat.id), chat);
          queryClient.setQueryData<ServerChat[]>(queryKeys.chats(namespace), (chats = []) => [chat, ...chats.filter((item) => item.id !== chat.id)]);
          shortcutActions.current.interruptDrawerTransition();
          shortcutActions.current.abandonActiveTemporaryChat();
          shortcutActions.current.navigation.popTo('Chat', { chatId: chat.id });
          setActiveChatId(chat.id);
          setSelectedModelId(chat.modelId);
          composerFollowsDefaultModel.current = false;
          setComposerFocusSuppressed(true);
          shortcutActions.current.dismissComposer();
          composerFocusRevision.current += 1;
          setComposerFocusRequest({ revision: composerFocusRevision.current, target: existingChatFocusTarget(hardwareKeyboardAttached()) });
          shortcutActions.current.animatePanel(false, 0, shortcutActions.current.finishExistingChatTransition);
        } else {
          shortcutActions.current.navigation.popTo('Chat', { chatId: undefined });
          shortcutActions.current.newChat(destination.action === 'temporary-chat');
          setComposerFocusSuppressed(false);
          composerFocusRevision.current += 1;
          setComposerFocusRequest({ revision: composerFocusRevision.current, target: 'composer' });
          shortcutActions.current.animatePanel(false);
        }
      } catch (error) {
        if (!disposed) showAlert('Shortcut unavailable', error instanceof Error ? error.message : 'Could not open this chat.');
      } finally {
        if (!disposed) useShortcutInbox.getState().acknowledge(destination.requestId);
      }
    };
    void handle();
    return () => { disposed = true; };
  }, [productionScopeReady, queryClient, shortcutDestination]);

  // "Open in Pulpo" and the settings button in the Android assistant panel. Assistant chats are
  // temporary by default, so unlike Shortcuts this opens temporary chats too (without listing them).
  const assistantLink = useAssistantLinkInbox((state) => state.pending);
  // Taking the link clears `pending`, which re-runs this effect, so a generation (bumped when the
  // account changes) rather than the effect's cleanup decides whether an answer still applies.
  const assistantLinkGeneration = useRef(0);
  useEffect(() => { assistantLinkGeneration.current += 1; }, [productionUserId]);
  useEffect(() => {
    if (!assistantLink || !productionScopeReady || !productionUserId) return;
    const link = useAssistantLinkInbox.getState().take();
    if (!link) return;
    if (link.type === 'settings') {
      if (Platform.OS === 'ios') return;
      shortcutActions.current.animatePanel(false);
      Keyboard.dismiss();
      // Settings already open is brought back instead of being stacked again, and the assistant
      // page already in front stays as it is.
      const { navigation: stack } = shortcutActions.current;
      const state = stack.getState();
      const top = state.routes[state.index];
      if (top?.name === 'SettingsDetail' && (top.params as RootStackParamList['SettingsDetail'] | undefined)?.section === 'assistant') return;
      stack.navigate('Settings', undefined, { pop: true });
      stack.push('SettingsDetail', { section: 'assistant' });
      return;
    }
    const generation = ++assistantLinkGeneration.current;
    void (async () => {
      try {
        const owner = useSessionStore.getState();
        const chat = await apiRequest<ServerChat>(`/api/chats/${link.chatId}?format=compact&scope=active`);
        if (generation !== assistantLinkGeneration.current || useSessionStore.getState().token !== owner.token) return;
        if (chat.deletedAt) throw new Error('This chat is no longer available.');
        const namespace = cacheNamespace(owner.instanceUrl, owner.user!.id);
        queryClient.setQueryData(queryKeys.chat(namespace, chat.id), chat);
        if (!chat.temporary) queryClient.setQueryData<ServerChat[]>(queryKeys.chats(namespace), (chats = []) => [chat, ...chats.filter((item) => item.id !== chat.id)]);
        shortcutActions.current.interruptDrawerTransition();
        shortcutActions.current.abandonActiveTemporaryChat();
        shortcutActions.current.navigation.popTo('Chat', { chatId: chat.id });
        setActiveChatId(chat.id);
        setSelectedModelId(chat.modelId);
        composerFollowsDefaultModel.current = false;
        setComposerFocusSuppressed(true);
        shortcutActions.current.dismissComposer();
        composerFocusRevision.current += 1;
        setComposerFocusRequest({ revision: composerFocusRevision.current, target: existingChatFocusTarget(hardwareKeyboardAttached()) });
        shortcutActions.current.animatePanel(false, 0, shortcutActions.current.finishExistingChatTransition);
      } catch (error) {
        if (generation === assistantLinkGeneration.current) showAlert('Couldn’t open this chat', error instanceof Error ? error.message : 'Could not open this chat.');
      }
    })();
  }, [assistantLink, productionScopeReady, productionUserId, queryClient]);

  // Shared-chat links open over the app on Android (see shareLinks), so Back returns here as it was.
  const sharedChatLink = useShareLinkInbox((state) => state.pending);
  useEffect(() => {
    if (!sharedChatLink || Platform.OS === 'ios') return;
    const token = useShareLinkInbox.getState().take();
    if (!token) return;
    animatePanel(false);
    Keyboard.dismiss();
    navigation.push('SharedChat', { token });
  }, [animatePanel, navigation, sharedChatLink]);

  // Android reopens the chat (and Settings or My files above it) when the app returns within half
  // an hour of leaving it: after the system ended the process in the background, or recreated the
  // activity. The location is kept per account as the app leaves the foreground and dropped as it
  // comes back, so an ordinary launch, sign-in or account switch starts fresh.
  const quietRoute = useContext(QuietRouteContext);
  const [launchLocation, setLaunchLocation] = useState<{ namespace: string; location: LastLocation; deadline: number } | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'android' || !productionUserId) return undefined;
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    const launchedAt = Date.now();
    let mounted = true;
    void takeLastLocation(namespace, launchedAt).then((location) => {
      if (mounted && location) setLaunchLocation({ namespace, location, deadline: launchedAt + LAST_LOCATION_RESTORE_DEADLINE_MS });
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        const chat = usePrototypeStore.getState().chats.find((item) => item.id === activeChatIdRef.current && item.deletedAt === null);
        void rememberLastLocation(namespace, {
          chatId: chat && !chat.temporary ? chat.id : null,
          screen: lastLocationScreen(navigation.getState().routes.map((route) => route.name)),
        }, Date.now());
      } else if (state === 'active') {
        void forgetLastLocation(namespace);
      }
    });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, [navigation, productionInstanceUrl, productionUserId]);
  useEffect(() => {
    if (!launchLocation || !productionScopeReady || !productionUserId) return;
    setLaunchLocation(null);
    const { namespace, location, deadline } = launchLocation;
    if (namespace !== cacheNamespace(productionInstanceUrl, productionUserId) || Date.now() > deadline) return;
    // Anything opened since launch (by the user, a link, a shared file or a shortcut) stays.
    if (activeChatIdRef.current || panelOpen || navigation.getState().routes.length > 1
      || pendingImports.some((item) => item.namespace === namespace)) return;
    const chat = location.chatId
      ? usePrototypeStore.getState().chats.find((item) => item.id === location.chatId && item.deletedAt === null && !item.temporary)
      : undefined;
    if (chat) navigation.setParams({ chatId: chat.id });
    if (location.screen === 'Settings') {
      quietRoute('Settings');
      navigation.navigate('Settings');
    } else if (location.screen === 'Files' && filesCapability(useSessionStore.getState().config).enabled) {
      quietRoute('FilesFolder');
      navigation.navigate('FilesFolder', { folderId: null });
    }
  }, [launchLocation, navigation, panelOpen, pendingImports, productionInstanceUrl, productionScopeReady, productionUserId, quietRoute]);

  const newChatFromHistory = useCallback(() => {
    newChat();
    setComposerFocusSuppressed(false);
    composerFocusRevision.current += 1;
    setComposerFocusRequest({ revision: composerFocusRevision.current, target: 'composer' });
    animatePanel(false);
  }, [animatePanel, newChat]);

  const openSettingsFromHistory = useCallback(() => {
    animatePanel(false);
    abandonActiveTemporaryChat();
    Keyboard.dismiss();
    navigation.navigate('Settings');
  }, [abandonActiveTemporaryChat, animatePanel, navigation]);

  const openFilesFromHistory = useCallback(() => {
    animatePanel(false);
    Keyboard.dismiss();
    navigation.navigate('FilesFolder', { folderId: null });
  }, [animatePanel, navigation]);

  const openFilesFolderFromHistory = useCallback((folderId: string, name: string) => {
    animatePanel(false);
    Keyboard.dismiss();
    navigation.push('FilesFolder', { folderId, name });
  }, [animatePanel, navigation]);

  const openNewDocumentFromHistory = useCallback((node: FileNode) => {
    animatePanel(false);
    Keyboard.dismiss();
    navigation.push('FileDocument', { fileId: node.id, name: node.name, created: true });
  }, [animatePanel, navigation]);

  const openFileItemFromHistory = useCallback((node: FileNode) => {
    const target = fileOpenTarget(node);
    const chat = target.type === 'chat' ? historyChats.find((item) => item.id === target.id) : undefined;
    // A shortcut to a chat opens it here, like picking the chat itself.
    if (chat) {
      selectChat(chat);
      return;
    }
    animatePanel(false);
    Keyboard.dismiss();
    void openFileItem(node);
  }, [animatePanel, historyChats, openFileItem, selectChat]);

  const saveActiveTemporaryChat = useCallback(async () => {
    if (!activeChatId || savingTemporaryChatId) return;
    const chat = usePrototypeStore.getState().chats.find((candidate) => candidate.id === activeChatId);
    if (!chat?.temporary) return;
    if (chat.expired) {
      if (Platform.OS === 'android') showSnackbar({ message: 'Temporary chat expired. It can no longer be saved.' });
      else showAlert('Temporary chat expired', 'This conversation can no longer be saved.');
      return;
    }
    setSavingTemporaryChatId(activeChatId);
    try {
      const pending = pendingTemporaryStart.current;
      if (pending?.chatId === activeChatId) await pending.promise;
      const persisted = await persistServerChat(activeChatId);
      usePrototypeStore.setState((state) => ({
        chats: state.chats.map((candidate) => candidate.id === activeChatId
          ? { ...candidate, temporary: false, expiresAt: null, expired: false, sortOrder: persisted.sortOrder ?? candidate.sortOrder }
          : candidate),
      }));
      setNewChatTemporary(false);
      if (productionUserId) {
        const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
        queryClient.setQueryData<ServerChat>(queryKeys.chat(namespace, activeChatId), (current) => current
          ? {
            ...current,
            ...persisted,
            temporary: false,
            expiresAt: null,
            responses: current.responses,
            attachments: current.attachments,
          }
          : { ...persisted, temporary: false, expiresAt: null });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.chats(namespace) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.chat(namespace, activeChatId) }),
        ]);
      }
      AccessibilityInfo.announceForAccessibility('Chat saved to history');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
    } catch (error) {
      if (error instanceof ApiError && (error.code === 'temporary_chat_expired' || error.status === 404)) {
        usePrototypeStore.setState((state) => ({
          chats: state.chats.map((candidate) => candidate.id === activeChatId
            ? { ...candidate, expired: true }
            : candidate),
        }));
      }
      showAlert('Couldn’t save chat', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setSavingTemporaryChatId((current) => current === activeChatId ? null : current);
    }
  }, [activeChatId, productionInstanceUrl, productionUserId, queryClient, savingTemporaryChatId]);

  const selectModel = useCallback((model: Model) => {
    composerFollowsDefaultModel.current = false;
    setSelectedModelId(model.id);
    Haptics.selectionAsync();
  }, []);

  const savePresetDefault = useCallback((modelId: string, presetId: string, choiceId: string) => {
    const next = generationDefaultsWithChoice(usePreferencesStore.getState().generation, modelId, presetId, choiceId);
    runProductionAction(productionActions.setPreference('generation', next), {
      onError: (error) => {
        useRealtimeStore.getState().setSyncError(error instanceof Error ? error.message : 'The preset choice could not be synced.');
      },
    });
  }, []);

  const rejectedSends = useRef(new Map<string, RejectedSend>());
  // A refusal has no server message to delete. Sending again temporarily removes
  // it too, but a failed replacement must give the user the original turn back.
  const dropRejectedSend = useCallback((responseId: string, rejected: RejectedSend, deleting = false) => {
    rejectedSends.current.delete(responseId);
    const namespace = productionUserId ? cacheNamespace(productionInstanceUrl, productionUserId) : null;
    if (deleting && rejected.startsChat) {
      if (namespace) rejectOptimisticTurn({ queryClient, namespace, responseId, discardChat: true });
      discardStoredChat(rejected.chatId);
      setActiveChatId((current) => current === rejected.chatId ? null : current);
      return;
    }
    const restore = namespace ? detachRejectedTurn({ queryClient, namespace, responseId }) : undefined;
    usePrototypeStore.setState((state) => {
      const currentMessages = selectChatMessages(state, rejected.chatId);
      const filtered = currentMessages.filter((message) => message.id !== responseId && message.id !== rejected.inputMessageId);
      return {
        messagesByChatId: { ...state.messagesByChatId, [rejected.chatId]: filtered },
      };
    });
    return () => {
      if (!usePrototypeStore.getState().chats.some((chat) => chat.id === rejected.chatId)) return;
      rejectedSends.current.set(responseId, rejected);
      restore?.();
    };
  }, [discardStoredChat, productionInstanceUrl, productionUserId, queryClient]);

  const rejectedSendDeletion = useCallback((message: Message) => {
    const match = rejectedTurnForMessage(rejectedSends.current, message);
    if (!match) return undefined;
    return () => {
      if (rejectedSends.current.get(match.responseId) === match.turn) dropRejectedSend(match.responseId, match.turn, true);
    };
  }, [dropRejectedSend]);

  const sendMessage = async (
    value = '',
    attachments: ComposerAttachment[] = [],
    options?: SendOptions,
    prepareAttachments?: PrepareAttachments,
  ): Promise<boolean> => {
    if (activeChatId && remoteStartedChatId.current === activeChatId && !activePrototypeChat) return false;
    const trimmed = value.trim();
    if ((!trimmed && attachments.length === 0) || !selectedModel.id) return false;
    const storeSnapshot = usePrototypeStore.getState();
    const activeQueuedCount = activePrototypeChat ? (selectChatQueuedMessages(storeSnapshot, activePrototypeChat.id)?.length ?? 0) : 0;
    if (activePrototypeChat && shouldQueueMessage(currentAssistantStatus(activePrototypeChat.id) !== 'idle', activeQueuedCount)) {
      if (!productionUserId) return false;
      const prepared = prepareAttachments ? await prepareAttachments() : attachments.filter((item): item is PreparedAttachment => item.state === 'ready' && Boolean(item.serverId));
      if (prepared.length !== attachments.length) throw new Error('Some attachments are not ready to send.');
      await enqueueMessage(queryClient, cacheNamespace(productionInstanceUrl, productionUserId), activePrototypeChat.id, {
        input: trimmed, modelId: selectedModel.id, presetSelections: options?.presetSelections ?? presetSelections,
        attachmentIds: prepared.map((item) => item.serverId),
        agentMode: Boolean(options?.agentEnabled && agentAvailable && selectedPrototypeModel?.agentEnabled),
        ...(options?.usedDictation ? { usedDictation: true } : {}),
      }, prepared.map((item) => ({ id: item.serverId, name: item.name, mimeType: item.mimeType, sizeBytes: item.size ?? 0 })), activePrototypeChat.temporary);
      return true;
    }
    composerFollowsDefaultModel.current = false;
    Keyboard.dismiss();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
    // Turns refused for a usage limit give way to the next send. If one of them was meant to start
    // this chat, the server never created it, so this send starts it under the same id.
    const activeChatMessages = activePrototypeChat ? selectChatMessages(storeSnapshot, activePrototypeChat.id) : EMPTY_PROTOTYPE_MESSAGES;
    const { startsChat, parentResponseId, rejected } = sendTarget(activePrototypeChat?.id, activeChatMessages, rejectedSends.current);
    const restoreRejected = rejected.map(([id, item]) => dropRejectedSend(id, item));
    const timestamp = Date.now();
    const identity = createOptimisticSendIdentity({
      activeChatId: activePrototypeChat?.id,
      content: trimmed,
      firstAttachmentName: attachments[0]?.name,
      createId: Crypto.randomUUID,
    });
    const { chatId: key, responseId, inputMessageId, title } = identity;
    const modelId = selectedModel.id;
    const agentMode = Boolean(options?.agentEnabled && agentAvailable && selectedPrototypeModel?.agentEnabled);
    const selections = options?.presetSelections ?? presetSelections;
    const initialExpiresAt = options?.temporary
      ? timestamp + 48 * 60 * 60 * 1_000
      : options?.autoExpire ? automaticExpirationDeadline(automaticChatExpiration, timestamp) : null;
    const productionNamespace = productionUserId ? cacheNamespace(productionInstanceUrl, productionUserId) : null;
    const { chats: currentChats } = usePrototypeStore.getState();
    // New chats open at the top of the sidebar, above its Files items too, matching the server's placement.
    const initialSortOrder = activePrototypeChat?.sortOrder ?? (options?.temporary ? 0 : topChatSortOrder(
      visibleHistoryChats(currentChats), null, { floor: productionNamespace ? sidebarItemsFloor(queryClient, productionNamespace, null) : undefined },
    ));
    if (!activePrototypeChat) {
      upsertChat({
        id: key,
        title,
        modelId,
        createdAt: timestamp,
        updatedAt: timestamp,
        pinned: false,
        folderId: null,
        sortOrder: initialSortOrder,
        temporary: options?.temporary ?? false,
        expiresAt: initialExpiresAt,
        deletedAt: null,
        purgeAt: null,
        detailLoaded: true,
        messages: [],
      });
      setActiveChatId(key);
    }
    appendStoredMessage(key, {
      id: inputMessageId,
      role: 'user',
      text: trimmed,
      createdAt: timestamp,
      status: 'complete',
      attachments: stagedTranscriptAttachments(attachments),
    });
    // Create the final response row up front. Realtime projection reuses this
    // id, so its authoritative model header never swaps from a footer into a
    // different component when the server acknowledges the request.
    appendStoredMessage(key, {
      id: responseId,
      role: 'assistant',
      text: '',
      createdAt: timestamp + 1,
      modelId,
      status: 'queued',
      outputItems: [],
      agentMode,
      presetSelections: selections,
    });
    activeResponseId.current = responseId;
    setAssistantStatus('thinking');
    let serverChatCreated = !startsChat;
    let prepared: PreparedAttachment[] = [];
    try {
      prepared = prepareAttachments
        ? await prepareAttachments()
        : attachments.filter((attachment): attachment is PreparedAttachment => (
          attachment.state === 'ready' && Boolean(attachment.serverId)
        ));
      if (prepared.length !== attachments.length) throw new Error('Some attachments are not ready to send.');
      updateStoredMessage(key, inputMessageId, {
        attachments: readyTranscriptAttachments(prepared),
      });
      if (productionNamespace) {
        cacheOptimisticTurn({
          queryClient,
          namespace: productionNamespace,
          chatId: key,
          responseId,
          parentResponseId,
          content: trimmed,
          title,
          modelId,
          sortOrder: initialSortOrder,
          temporary: options?.temporary ?? false,
          expiresAt: initialExpiresAt === null ? null : new Date(initialExpiresAt).toISOString(),
          presetSelections: selections,
          agentMode,
          attachments: prepared.map((attachment) => ({
            id: attachment.serverId,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.size ?? 0,
          })),
          createdAt: timestamp,
        });
      }
      let serverChatId = startsChat ? undefined : activePrototypeChat?.id;
      const phoneSettings = usePhoneToolsStore.getState().settings;
      const phoneToolsAvailable = Platform.OS !== 'ios' && usePrototypeStore.getState().phoneToolsAccess;
      const phoneSelection = phoneToolsAvailable && phoneSettings.enabledInChats && selectedPrototypeModel?.agentEnabled
        ? buildPhoneSelection(phoneSettings, 'android', {
            sessionId: Crypto.randomUUID(),
            assistantMode: false,
            voiceReply: false,
          })
        : null;
      if (phoneSelection) beginPhoneSession(phoneSelection);
      let response: Awaited<ReturnType<typeof sendServerMessage>>;
      try {
        if (!serverChatId) {
          const startPromise = startServerChat({
            chatId: key,
            responseId,
            content: trimmed,
            modelId,
            temporary: options?.temporary ?? false,
            autoExpire: options?.autoExpire ?? false,
            title,
            presetSelections: selections,
            attachmentIds: prepared.map((attachment) => attachment.serverId),
            agentMode,
            phone: phoneSelection,
            usedDictation: options?.usedDictation,
            // "Changes to Files" as the composer shows it (see useChatFilesAccess). A change made just
            // before sending is saved as the account preference, which reaches the server later.
            fileChangeMode: activePrototypeChat?.fileChangeMode
              ?? usePrototypeStore.getState().preferences.agentFileChangeMode
              ?? DEFAULT_FILE_ACCESS_MODE,
          });
          if (options?.temporary) pendingTemporaryStart.current = { chatId: key, promise: startPromise };
          let started: Awaited<typeof startPromise>;
          try {
            started = await startPromise;
          } finally {
            if (pendingTemporaryStart.current?.promise === startPromise) pendingTemporaryStart.current = null;
          }
          serverChatId = started.chat.id;
          response = started.response;
          serverChatCreated = true;
          setActiveChatId(serverChatId);
        } else {
          response = await sendServerMessage({
            clientId: responseId,
            chatId: serverChatId,
            content: trimmed,
            modelId,
            parentResponseId,
            presetSelections: selections,
            attachmentIds: prepared.map((attachment) => attachment.serverId),
            agentMode,
            phone: phoneSelection,
            temporary: activePrototypeChat?.temporary ?? false,
            usedDictation: options?.usedDictation,
          });
        }
      } catch (sendError) {
        if (phoneSelection) endPhoneSession(phoneSelection.sessionId);
        throw sendError;
      }
      updateStoredMessage(serverChatId, response.responseId, {
        modelId,
        status: response.status === 'completed' ? 'complete'
          : response.status === 'failed' ? 'failed'
            : response.status === 'cancelled' || response.status === 'incomplete' ? 'stopped'
              : response.status === 'queued' ? 'queued' : 'streaming',
        outputItems: response.output,
        canContinue: canContinueAgentOutput({ status: response.status, output: response.output }),
        error: responseErrorMessage(response.error),
      });
      const responseActive = trackActiveResponse(response);
      if (phoneSelection) trackPhoneSessionForResponse(response.responseId, phoneSelection.sessionId);
      setAssistantStatus(responseActive ? 'streaming' : 'idle');
      if (productionNamespace) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats(productionNamespace) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.chat(productionNamespace, serverChatId) });
      }
      return true;
    } catch (error) {
      activeResponseId.current = null;
      activeResponseSubscription.current?.();
      activeResponseSubscription.current = null;
      setAssistantStatus('idle');
      // Like the web, a send refused for a usage limit stays in the chat with the error under it.
      if (isUsageLimitRejection(error) && productionNamespace) {
        const { onStartDiscarded: _discarded, ...retryOptions } = options ?? {};
        rejectedSends.current.set(responseId, {
          chatId: key,
          inputMessageId,
          value: trimmed,
          attachments: prepared,
          options: options ? retryOptions as Omit<SendOptions, 'onStartDiscarded'> : undefined,
          startsChat: !serverChatCreated,
        });
        failOptimisticTurn({ queryClient, namespace: productionNamespace, responseId, error: { code: error.code, message: error.message } });
        updateStoredMessage(key, responseId, { status: 'failed', error: error.message });
        return true;
      }
      // Must run before the chat is removed and navigation returns, so ChatView can restore the draft's presets.
      const discardChat = startsChat && !serverChatCreated && !restoreRejected.length;
      if (discardChat) options?.onStartDiscarded?.();
      if (productionNamespace) {
        rejectOptimisticTurn({
          queryClient,
          namespace: productionNamespace,
          responseId,
          discardChat,
        });
      }
      if (discardChat) {
        discardStoredChat(key);
        setActiveChatId((current) => current === key ? null : current);
        throw error;
      }
      usePrototypeStore.setState((state) => {
        const filteredMessages = selectChatMessages(state, key).filter((message) => message.id !== inputMessageId && message.id !== responseId);
        const markExpired = error instanceof ApiError && (error.code === 'temporary_chat_expired' || error.status === 404);
        const targetChat = state.chats.find((chat) => chat.id === key);
        const needsExpiredUpdate = Boolean(markExpired && targetChat?.temporary && !targetChat.expired);
        return {
          messagesByChatId: { ...state.messagesByChatId, [key]: filteredMessages },
          ...(needsExpiredUpdate ? {
            chats: state.chats.map((chat) => chat.id === key ? { ...chat, expired: true } : chat),
          } : {}),
        };
      });
      for (const restore of restoreRejected) restore?.();
      throw error;
    }
  };

  const regenerateMessage = useCallback((message: Message) => {
    const chatId = message.chatId ?? activeChatId;
    if (!chatId || !productionUserId || currentAssistantStatus(chatId) !== 'idle') return;
    const modelId = selectedModel.id;
    const selections = { ...presetSelections };
    const agentMode = Boolean((usePreferencesStore.getState().agentModes[modelId] ?? true) && agentAvailable && selectedPrototypeModel?.agentEnabled);
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    const responseId = Crypto.randomUUID();
    const optimistic = cacheOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      sourceResponseId: message.id,
      responseId,
      modelId,
      presetSelections: selections,
      agentMode,
      createdAt: Date.now(),
    });
    setAssistantStatus('thinking');
    if (optimistic) trackActiveResponse(optimistic.snapshot);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
    void regenerateServerResponse(message.id, modelId, selections, responseId, agentMode).then((response) => {
      const responseActive = trackActiveResponse(response);
      setAssistantStatus(responseActive ? (response.status === 'queued' ? 'thinking' : 'streaming') : 'idle');
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats(namespace) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chat(namespace, chatId) });
    }).catch((error) => {
      activeResponseId.current = null;
      activeResponseSubscription.current?.();
      activeResponseSubscription.current = null;
      rejectOptimisticTurn({ queryClient, namespace, responseId, discardChat: false });
      setAssistantStatus('idle');
      reportChatFailure('Couldn’t regenerate response', error, () => regenerateMessageRef.current(message));
    });
  }, [activeChatId, agentAvailable, currentAssistantStatus, presetSelections, productionInstanceUrl, productionUserId, queryClient, selectedModel.id, selectedPrototypeModel?.agentEnabled, trackActiveResponse]);
  const regenerateMessageRef = useRef(regenerateMessage);
  regenerateMessageRef.current = regenerateMessage;

  const continueMessage = useCallback((message: Message) => {
    if (rejectedSends.current.has(message.id)) return;
    const chatId = message.chatId ?? activeChatId;
    if (!chatId || !productionUserId || currentAssistantStatus(chatId) !== 'idle') return;
    const modelId = message.modelId ?? selectedModel.id;
    const selections = message.presetSelections ? { ...message.presetSelections } : { ...presetSelections };
    const agentMode = Boolean(message.agentMode);
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    const responseId = Crypto.randomUUID();
    const initialOutput = seedContinuedAgentOutput(message.outputItems);
    const optimistic = cacheOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      sourceResponseId: message.id,
      responseId,
      modelId,
      presetSelections: selections,
      initialOutput,
      agentMode,
      createdAt: Date.now(),
    });
    setAssistantStatus('thinking');
    if (optimistic) trackActiveResponse(optimistic.snapshot);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
    void continueServerResponse(message.id, responseId).then((response) => {
      const responseActive = trackActiveResponse(response);
      setAssistantStatus(responseActive ? (response.status === 'queued' ? 'thinking' : 'streaming') : 'idle');
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats(namespace) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chat(namespace, chatId) });
    }).catch((error) => {
      activeResponseId.current = null;
      activeResponseSubscription.current?.();
      activeResponseSubscription.current = null;
      rejectOptimisticTurn({ queryClient, namespace, responseId, discardChat: false });
      setAssistantStatus('idle');
      reportChatFailure('Couldn’t continue response', error, () => continueMessageRef.current(message));
    });
  }, [activeChatId, currentAssistantStatus, presetSelections, productionInstanceUrl, productionUserId, queryClient, selectedModel.id, trackActiveResponse]);
  const continueMessageRef = useRef(continueMessage);
  continueMessageRef.current = continueMessage;

  // Try again on a turn refused for a usage limit sends it again; other failed turns regenerate.
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;
  const stableSendMessage = useCallback((
    value?: string,
    attachments?: ComposerAttachment[],
    options?: SendOptions,
    prepareAttachments?: PrepareAttachments,
  ) => sendMessageRef.current(value, attachments, options, prepareAttachments), []);
  const regenerateOrResend = useCallback((message: Message) => {
    const rejected = rejectedTurnForMessage(rejectedSends.current, message)?.turn;
    if (!rejected) return regenerateMessage(message);
    if (rejected.chatId !== activeChatId || currentAssistantStatus(rejected.chatId) !== 'idle') return;
    void sendMessageRef.current(rejected.value, rejected.attachments, rejected.options)
      .catch((error) => reportChatFailure('Couldn’t send message', error));
  }, [activeChatId, currentAssistantStatus, regenerateMessage]);

  const editMessage = useCallback(async (
    message: Message,
    content: string,
    attachments: PreparedAttachment[] = [],
    agentMode = Boolean(message.agentMode),
  ): Promise<boolean> => {
    const draftSelections = message.role === 'user' ? message.presetSelections ?? presetSelections : presetSelections;
    const rejected = rejectedTurnForMessage(rejectedSends.current, message)?.turn;
    if (rejected) {
      if (message.role !== 'user' || !productionUserId || rejected.chatId !== activeChatIdRef.current) return false;
      return sendMessageRef.current(content, attachments, {
        temporary: false, autoExpire: false, ...rejected.options,
        presetSelections: draftSelections, agentEnabled: agentMode,
      });
    }
    const chatId = message.chatId ?? activeChatId;
    if (!chatId || !productionUserId || (message.role !== 'user' && currentAssistantStatus(chatId) !== 'idle')) return false;
    const modelId = selectedModel.id;
    const selections = { ...draftSelections };
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    const responseId = Crypto.randomUUID();
    const sourceResponseId = message.id.endsWith(':input') ? message.id.slice(0, -6) : message.id;
    const optimistic = cacheOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      sourceResponseId,
      responseId,
      modelId,
      presetSelections: selections,
      ...(message.role === 'user' ? { editedInput: content } : { editedOutput: content }),
      ...(message.role === 'user' ? {
        editedAttachments: attachments.map((attachment) => ({
          id: attachment.serverId,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.size ?? 0,
        })),
        agentMode,
      } : {}),
      createdAt: Date.now(),
    });
    if (message.role === 'user') {
      setAssistantStatus('thinking');
      if (optimistic) trackActiveResponse(optimistic.snapshot);
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft);
    try {
      const response = await editServerMessage({
        id: message.id,
        content,
        modelId,
        presetSelections: selections,
        attachmentIds: message.role === 'user' ? attachments.map((attachment) => attachment.serverId) : undefined,
        agentMode: message.role === 'user' ? agentMode : undefined,
        clientId: responseId,
      });
      const responseActive = trackActiveResponse(response);
      setAssistantStatus(responseActive ? (response.status === 'queued' ? 'thinking' : 'streaming') : 'idle');
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats(namespace) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chat(namespace, chatId) });
      return true;
    } catch (error) {
      activeResponseId.current = null;
      activeResponseSubscription.current?.();
      activeResponseSubscription.current = null;
      rejectOptimisticTurn({ queryClient, namespace, responseId, discardChat: false });
      setAssistantStatus('idle');
      reportChatFailure(message.role === 'user' ? 'Couldn’t edit message' : 'Couldn’t edit response', error);
      return false;
    }
  }, [activeChatId, currentAssistantStatus, presetSelections, productionInstanceUrl, productionUserId, queryClient, selectedModel.id, trackActiveResponse]);

  const activateMessageBranch = useCallback(async (message: Message, branchId: string) => {
    const chatId = message.chatId ?? activeChatId;
    if (!chatId || !productionUserId) throw new Error('This branch is not available yet.');
    const namespace = cacheNamespace(productionInstanceUrl, productionUserId);
    await activateOptimisticBranch({
      queryClient,
      namespace,
      chatId,
      selectedResponseId: branchId,
      request: activateServerBranch,
      onCacheUpdated: (chat) => enqueueCacheWrite(
        namespace,
        () => cacheOpenedChat(namespace, chat, usePreferencesStore.getState().localChatLimit),
      ),
    });
  }, [activeChatId, productionInstanceUrl, productionUserId, queryClient]);

  const stopGeneration = useCallback(() => {
    if (thinkingTimer.current) clearTimeout(thinkingTimer.current);
    thinkingTimer.current = null;
    setAssistantStatus('idle');
    const store = usePrototypeStore.getState();
    const activeMessages = selectChatMessages(store, activeChatIdRef.current);
    const selectedResponseId = selectedInFlightResponseId(activeMessages);
    const responseId = selectedResponseId ?? activeResponseId.current;
    if (activeResponseId.current === responseId) {
      activeResponseId.current = null;
      activeResponseSubscription.current?.();
      activeResponseSubscription.current = null;
    }
    if (responseId) {
      const targetChatId = activeChatIdRef.current && activeMessages.some((message) => message.id === responseId)
        ? activeChatIdRef.current
        : Object.entries(store.messagesByChatId).find(([, list]) => list.some((message) => message.id === responseId))?.[0]
          ?? store.chats.find((candidate) => candidate.messages.some((message) => message.id === responseId))?.id;
      if (targetChatId) store.updateMessage(targetChatId, responseId, { status: 'stopped' });
      void stopResponse(responseId).catch(() => undefined).finally(() => {
        if (activeResponseId.current === responseId) activeResponseId.current = null;
      });
    }
    AccessibilityInfo.announceForAccessibility('Response stopped');
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const handleSaveTemporary = useCallback(() => {
    void saveActiveTemporaryChat();
  }, [saveActiveTemporaryChat]);

  const activeChatTemporary = Boolean(activePrototypeChat?.temporary);
  const handleNewChatFromHeader = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    newChat(nextChatStartsTemporary(activeChatTemporary));
    setComposerFocusSuppressed(false);
    composerFocusRevision.current += 1;
    setComposerFocusRequest({ revision: composerFocusRevision.current, target: 'composer' });
  }, [activeChatTemporary, newChat]);

  const requestComposerFocus = useCallback(() => {
    setComposerFocusSuppressed(false);
    composerFocusRevision.current += 1;
    setComposerFocusRequest({ revision: composerFocusRevision.current, target: 'composer' });
  }, []);
  // Closing the drawer without picking anything hands typing back to the composer when a hardware
  // keyboard is attached; on a touch screen the keyboard stays closed.
  const closeDrawer = useCallback(() => {
    animatePanel(false);
    if (Platform.OS === 'android' && hardwareKeyboardAttached()) requestComposerFocus();
  }, [animatePanel, requestComposerFocus]);
  // Coming back to the chat from Settings, My files or another screen above it does the same.
  const chatWasFocused = useRef(isFocused);
  useEffect(() => {
    const regained = isFocused && !chatWasFocused.current;
    chatWasFocused.current = isFocused;
    if (Platform.OS !== 'android' || !regained || (!persistentSidebar && panelOpen) || !hardwareKeyboardAttached()) return;
    requestComposerFocus();
  }, [isFocused, panelOpen, persistentSidebar, requestComposerFocus]);

  // Hardware keyboard shortcuts (Android). New chat and search bring the chat screen back to the
  // front; the sidebar, Stop and Escape act only while it is in front.
  const [historySearchRequest, setHistorySearchRequest] = useState(0);
  const runKeyboardCommand = useRef<(command: KeyboardCommand) => void>(() => undefined);
  runKeyboardCommand.current = (command) => {
    const chatInFront = navigation.isFocused();
    switch (command) {
      case 'new-chat':
        if (!chatInFront) navigation.popTo('Chat', { chatId: undefined });
        newChatFromHistory();
        break;
      case 'search':
        if (!chatInFront) navigation.popTo('Chat', { chatId: undefined });
        if (persistentSidebar) {
          if (!wideSidebarVisible) animateWideSidebar(true);
        } else if (!panelOpen) {
          animatePanel(true);
        }
        setHistorySearchRequest((request) => request + 1);
        break;
      case 'toggle-sidebar':
        if (!chatInFront) break;
        if (persistentSidebar) animateWideSidebar(!wideSidebarVisible);
        else if (panelOpen) closeDrawer();
        else animatePanel(true);
        break;
      case 'settings':
        // From a screen above the chat, an open Settings is brought back rather than stacked again.
        if (chatInFront) openSettingsFromHistory();
        else navigation.navigate('Settings', undefined, { pop: true });
        break;
      case 'stop':
        if (chatInFront) stopGeneration();
        break;
      // Closes the topmost thing open on the chat screen, as on the web; with nothing open it does
      // nothing, so a second Escape after stopping a reply never leaves the chat.
      case 'escape':
        if (!chatInFront) break;
        if (!persistentSidebar && panelOpen) {
          if (!historyBackAction.current?.()) closeDrawer();
        } else if (!chatEscapeAction.current?.() && !(historyVisible && historyBackAction.current?.())) {
          clearTextSelection();
        }
        break;
    }
  };
  useEffect(() => listenForKeyboardCommands((command) => runKeyboardCommand.current(command)), []);
  useEffect(() => {
    setEscapeShortcutAvailable(isFocused);
    return () => setEscapeShortcutAvailable(false);
  }, [isFocused]);
  const sendWithEnter = usePrototypeStore((state) => state.preferences.sendWithEnter);
  useEffect(() => setSendWithEnterShortcut(sendWithEnter), [sendWithEnter]);

  // Android Back on the chat screen: clears the history search, then closes the drawer, and then
  // leaves the app. The open chat (a temporary one too) stays as it is, and the last-location
  // restore below reopens it if the system ends the app meanwhile. Screens above the chat and
  // modes inside it register later, so they handle Back first.
  const chatScreenBack = useRef<() => boolean>(() => false);
  chatScreenBack.current = () => {
    if (!navigation.isFocused()) return false;
    if (historyVisible && historyBackAction.current?.()) return true;
    if (!persistentSidebar && panelOpen) {
      closeDrawer();
      return true;
    }
    return false;
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => chatScreenBack.current());
    return () => subscription.remove();
  }, []);

  return (
    <GestureDetector gesture={panelGesture}>
      <View style={styles.root} onLayout={Platform.OS === 'android' && !shellLaidOut ? () => setShellLaidOut(true) : undefined}>
        <ProductionBridge activeChatId={activeChatId} />
        <StatusBar style="auto" />

        {/* History page: on iOS revealed underneath as the chat view slides right, on Android drawn over the chat */}
        <Reanimated.View
          collapsable={false}
          accessibilityElementsHidden={!historyVisible}
          importantForAccessibility={!historyVisible ? 'no-hide-descendants' : 'auto'}
          // The VoiceOver escape gesture (two-finger Z) closes the drawer, like the back gesture on Android.
          onAccessibilityEscape={!persistentSidebar && panelOpen ? () => animatePanel(false) : undefined}
          pointerEvents={historyVisible ? 'auto' : 'none'}
          style={[
            persistentSidebar ? styles.persistentPanel : styles.drawerPanel,
            materialDrawer && !persistentSidebar && styles.modalDrawerPanel,
            sidebarFrameAnimatedStyle,
            panelAnimatedStyle,
          ]}
        >
          <Reanimated.View style={[styles.historyPanelContent, persistentSidebar && { width: sidebarWidth, paddingRight: foldMargin }, sidebarContentAnimatedStyle]}>
            <FocusGate closed={!historyVisible} style={styles.flex}>
            <HistoryPanel
              chats={historyChats}
              activeChatId={activeChatId}
              drawerOpen={historyVisible}
              persistent={persistentSidebar}
              listStatus={!productionScopeReady ? 'loading' : Platform.OS === 'android' ? chatListStatus : 'ready'}
              onSelectChat={selectChat}
              onNewChat={newChatFromHistory}
              onOpenSettings={openSettingsFromHistory}
              onOpenFiles={openFilesFromHistory}
              onOpenFilesFolder={openFilesFolderFromHistory}
              onOpenFileItem={openFileItemFromHistory}
              onOpenNewDocument={openNewDocumentFromHistory}
              onPreviewRequest={loadHistoryPreview}
              backActionRef={historyBackAction}
              searchRequest={historySearchRequest}
            />
            </FocusGate>
          </Reanimated.View>
        </Reanimated.View>

        {/* Main chat view: on iOS it slides over to the right, on Android it stays under the drawer's scrim */}
        <Reanimated.View
          collapsable={false}
          style={[persistentSidebar ? styles.persistentMainView : styles.mainView, !materialDrawer && mainAnimatedStyle]}
        >
          {/* The open drawer covers the chat, so Tab and the arrow keys stay out of it too. */}
          <FocusGate closed={!persistentSidebar && panelOpen} style={styles.flex}>
          <View collapsable={false} style={styles.flex} importantForAccessibility={!persistentSidebar && panelOpen ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={!persistentSidebar && panelOpen}>
          <RejectedSendContext.Provider value={rejectedSendDeletion}>
          <ChatView
            acceptIncomingFiles={!activeChatId && productionScopeReady && isFocused}
            title={activePrototypeChat?.title}
            chatId={activePrototypeChat?.id ?? (remoteStartedChatId.current === activeChatId ? activeChatId : null)}
            chatModelId={activePrototypeChat?.modelId ?? selectedModel.id}
            onTranscriptReady={revealSelectedChat}
            openingChatId={openingChat?.id ?? null}
            draftNamespace={productionUserId ? cacheNamespace(productionInstanceUrl, productionUserId) : null}
            keyboardLayoutEnabled={!panelOpen}
            transcriptTransitionActive={panelOpen && !persistentSidebar && !reduceMotion}
            model={selectedModel}
            models={availableModels}
            prototypeModel={selectedPrototypeModel}
            presetSelections={presetSelections}
            composerInputRef={composerInputRef}
            composerFocusSuppressed={composerFocusSuppressed}
            composerFocusRequest={composerFocusRequest}
            onSavePresetDefault={savePresetDefault}
            onSend={stableSendMessage}
            onRemoteChatStarted={openStartedChat}
            onStop={stopGeneration}
            localAssistantStatus={assistantStatus}
            useRemoteAssistantStatus={Boolean(productionUserId)}
            onRegenerate={regenerateOrResend}
            onContinue={continueMessage}
            onEdit={editMessage}
            onActivateBranch={activateMessageBranch}
            onOpenChat={openRecalledChat}
            onTogglePanel={togglePanel}
            persistentSidebar={persistentSidebar}
            sidebarVisible={historyVisible}
            sidebarWidth={sidebarWidth}
            foldMargin={historyVisible ? foldMargin : 0}
            onSelectModel={selectModel}
            temporary={activePrototypeChat?.temporary ?? newChatTemporary}
            autoExpire={chatAutoExpire}
            expirationPeriod={automaticChatExpiration}
            showAutoExpirationControl={showAutoExpirationControl}
            expired={Boolean(activePrototypeChat?.expired)}
            savingTemporary={savingTemporaryChatId === activePrototypeChat?.id}
            onTemporaryChange={setNewChatTemporary}
            onAutoExpirationChange={changeAutoExpiration}
            onSaveTemporary={handleSaveTemporary}
            onNewChat={handleNewChatFromHeader}
            stopShortcutEnabled={isFocused && (persistentSidebar || !panelOpen)}
            escapeActionRef={chatEscapeAction}
          />
          </RejectedSendContext.Provider>
          </View>
          </FocusGate>
          {materialDrawer && !persistentSidebar ? <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.drawerScrim, scrimAnimatedStyle]} /> : null}
          {/* Tap catcher while the panel is open */}
          {!persistentSidebar && panelOpen && (
            <AppPressable accessibilityLabel="Close chats" accessibilityRole="button" android_ripple={null} style={StyleSheet.absoluteFill} onPress={closeDrawer} />
          )}
        </Reanimated.View>
      </View>
    </GestureDetector>
  );
}

/** Whether this transcript's responses can be reported; an expired temporary chat is read-only. Off unless a transcript opts in. */
const MessageReportsContext = createContext(false);

function useCanReportMessage(message: Message): boolean {
  const enabled = useSessionStore((state) => state.config?.capabilities.messageReports === true);
  const transcriptAllows = useContext(MessageReportsContext);
  // Like on web, only model responses can be reported, once they have finished.
  const settled = message.status !== 'queued' && message.status !== 'streaming';
  return enabled && transcriptAllows && Boolean(message.chatId) && message.role === 'assistant' && settled;
}

function NativeReportMessageButton({ onPress }: { onPress: () => void }) {
  const colorScheme = useColorScheme();
  return (
    <SwiftUIButton onPress={onPress}>
      <SwiftUILabel title="Report message" icon={<SwiftUIImage assetName={colorScheme === 'dark' ? 'PulpoFrownWhite' : 'PulpoFrown'} />} />
    </SwiftUIButton>
  );
}

type MessageAction = 'copy' | 'share' | 'share-options' | 'share-chat' | 'print' | 'reply' | 'edit' | 'regenerate' | 'delete' | 'report';

function useMessageActionRunner({ message, onEdit, onRegenerate }: {
  message: Message;
  onEdit: (message: Message, content: string) => void;
  onRegenerate: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const instanceUrl = useSessionStore((state) => state.instanceUrl);
  const userId = useSessionStore((state) => state.user?.id);
  // The open chat's draft, which Android's Reply quotes into; there is none to quote into in a chat
  // that can't be continued, or while a sent message is being edited.
  const quoteInComposer = useContext(ReplyComposerContext);
  const rejectedSendDeletion = useContext(RejectedSendContext);
  const refresh = useCallback(() => {
    if (!message.chatId || !userId) return;
    const namespace = cacheNamespace(instanceUrl, userId);
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats(namespace) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chat(namespace, message.chatId) });
  }, [instanceUrl, message.chatId, queryClient, userId]);

  const runAction = useCallback((action: MessageAction): void => {
    // The user row can be memoized before the assistant row receives its 402.
    const discardRejected = rejectedSendDeletion(message);
    if (['edit', 'delete', 'regenerate'].includes(action)) speechPlayback.stop();
    // Copies, shares, and quotes leave out the links to the Files items a message mentions; edits keep them.
    const readable = sentMessageReadableText(message.role, message.text);
    if (action === 'copy') {
      void copyText(readable, 'Message copied');
      return;
    }
    if (action === 'share') {
      void Share.share({ message: Platform.OS === 'android' ? markdownToPlainText(readable) : readable });
      return;
    }
    if (action === 'share-options') {
      const choices: { label: string; action: MessageAction }[] = [
        ...(message.chatId && !discardRejected ? [{ label: 'Share chat link', action: 'share-chat' as const }] : []),
        { label: 'Share as text', action: 'share' },
        { label: 'Print', action: 'print' },
      ];
      ActionSheetIOS.showActionSheetWithOptions(
        { options: [...choices.map((choice) => choice.label), 'Cancel'], cancelButtonIndex: choices.length },
        (index) => {
          const choice = choices[index];
          if (choice) runAction(choice.action);
        },
      );
      return;
    }
    if (action === 'print') {
      // Just the message itself: no chat title, date, or other page furniture.
      void printMarkdown(readable).catch((error) => showAlert('Couldn’t print', error instanceof Error ? error.message : undefined));
      return;
    }
    if (action === 'share-chat') {
      const chatId = message.chatId;
      if (!chatId) return;
      Haptics.selectionAsync();
      openSharePreview(chatId, message.id.replace(/:input$/, ''));
      return;
    }
    if (action === 'delete') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      const explanation = discardRejected ? 'This removes the unsent message from this device.' : message.role === 'user'
        ? 'This removes the message and every response that follows from it. This cannot be undone.'
        : 'This removes this version of the response and every message that follows from it. This cannot be undone.';
      showAlert(message.role === 'user' ? 'Delete message?' : 'Delete this version?', explanation, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => {
          if (discardRejected) return discardRejected();
          if (!message.chatId) return;
          void deleteServerMessage(message.id)
            .then(() => {
              if (userId) applyConfirmedMessageDeletion({
                queryClient,
                namespace: cacheNamespace(instanceUrl, userId),
                chatId: message.chatId!,
                messageId: message.id,
              });
              refresh();
            })
            .catch((error) => showAlert('Couldn’t delete message', error instanceof Error ? error.message : undefined));
        } },
      ]);
      return;
    }
    if (action === 'edit') {
      const chatId = message.chatId;
      if (!chatId) return;
      if (message.role === 'user') {
        onEdit(message, message.text);
        return;
      }
      promptText({ title: 'Edit response', message: 'Saving creates a response branch.', value: message.text, multiline: true, onSubmit: (text) => onEdit(message, text) });
      return;
    }
    if (action === 'regenerate') {
      onRegenerate(message);
      return;
    }
    if (action === 'reply') {
      if (Platform.OS === 'android' && quoteInComposer) {
        const line = markdownToPlainText(readable).split('\n').find((text) => text.trim()) ?? '';
        quoteInComposer(`> ${line.trim()}`);
        return;
      }
      void copyText(`> ${readable.split('\n')[0]}\n\n`, 'Reply quote copied');
      return;
    }
    if (action === 'report') {
      promptText({
        title: 'Report message',
        message: 'This shares the whole chat with the administrators of this instance so they can review it. Add any context that would help (optional).',
        multiline: true,
        optional: true,
        fieldLabel: 'What went wrong?',
        confirmLabel: 'Share with admin',
        onSubmit: (context) => {
          void reportServerMessage(message.id, context.trim())
            .then(() => {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
              if (Platform.OS === 'android') showSnackbar({ message: 'Report sent. An admin will review this chat.' });
              else showAlert('Report sent', 'An admin will review this chat.');
            })
            .catch((error) => showAlert('Couldn’t send report', error instanceof Error ? error.message : undefined));
        },
      });
      return;
    }
    Haptics.selectionAsync();
    const labels = {
      reply: 'Reply to message',
      edit: 'Edit message',
      regenerate: 'Regenerate response',
    } as const;
    showAlert(labels[action], readable.slice(0, 120));
  }, [instanceUrl, message, onEdit, onRegenerate, queryClient, quoteInComposer, refresh, rejectedSendDeletion, userId]);
  return { runAction, refusedResponse: message.role === 'assistant' && Boolean(rejectedSendDeletion(message)) };
}

/** The long-press message actions' state, shared by the context menu and its screen reader actions. */
function useMessageMenu({ message, onEdit, onRegenerate }: {
  message: Message;
  onEdit: (message: Message, content: string) => void;
  onRegenerate: (message: Message) => void;
}) {
  const speechKey = `${message.chatId ?? ''}:${message.id}`;
  // Only this message's playback: reading another message aloud doesn't re-render this one.
  const speechPhase = useSyncExternalStore(speechPlayback.subscribe, useCallback(() => {
    const state = speechPlayback.getSnapshot();
    return state.key === speechKey ? state.phase : null;
  }, [speechKey]));
  // An ended message keeps its player open; the menu reads it again from the start.
  const speaking = speechPhase !== null && speechPhase !== 'ended';
  const readable = useMemo(() => sentMessageReadableText(message.role, message.text), [message.role, message.text]);
  const canSpeak = canReadMessageAloud(message, readable);
  const speak = useCallback(() => { void readAloud(speechKey, readable).then(() => { const error = speechPlayback.getSnapshot().error; if (error) showAlert('Read aloud', error); }).catch(error => showAlert('Read aloud', error.message)); }, [readable, speechKey]);
  const speechLabel = speaking ? (speechPhase === 'loading' ? 'Stop preparing speech' : 'Stop reading') : 'Read aloud';
  const { runAction, refusedResponse } = useMessageActionRunner({ message, onEdit, onRegenerate });
  const canReport = useCanReportMessage(message);
  // A response can only be deleted as one of several versions; the user message owns the last one.
  const canDelete = message.role === 'user' || (message.branches?.length ?? 0) > 1;
  const deleteLabel = message.role === 'user' ? 'Delete message' : 'Delete version';
  return { canDelete, canReport, canSpeak, deleteLabel, readable, refusedResponse, runAction, speak, speaking, speechKey, speechLabel };
}

/**
 * The context menu's actions as VoiceOver/TalkBack custom actions, for the message's header element:
 * a long press on the message itself is hard to find with a screen reader.
 */
function messageAccessibilityActions(message: Message, menu: MessageMenu, enabled: boolean) {
  const { canDelete, canReport, canSpeak, deleteLabel, runAction, speak, speechLabel } = menu;
  if (!enabled) return {};
  const actions: { name: string; label: string; run: () => void }[] = [
    { name: 'copy', label: 'Copy', run: () => runAction('copy') },
    { name: 'share', label: 'Share', run: () => runAction(Platform.OS === 'ios' ? 'share-options' : 'share') },
    ...(Platform.OS === 'ios' ? [] : [{ name: 'print', label: 'Print', run: () => runAction('print') }]),
    { name: 'reply', label: 'Reply', run: () => runAction('reply') },
    { name: 'edit', label: message.role === 'user' ? 'Edit message' : 'Edit response', run: () => runAction('edit') },
    ...(message.role === 'assistant' ? [{ name: 'regenerate', label: 'Regenerate response', run: () => runAction('regenerate') }] : []),
    ...(canSpeak ? [{ name: 'read-aloud', label: speechLabel, run: speak }] : []),
    ...(canReport ? [{ name: 'report', label: 'Report message', run: () => runAction('report') }] : []),
    ...(canDelete ? [{ name: 'delete', label: deleteLabel, run: () => runAction('delete') }] : []),
  ];
  return {
    accessibilityActions: actions.map(({ name, label }) => ({ name, label })),
    onAccessibilityAction: (event: AccessibilityActionEvent) => actions.find((action) => action.name === event.nativeEvent.actionName)?.run(),
  };
}

type MessageMenu = ReturnType<typeof useMessageMenu>;

/** Android's message actions by name, arranged by the long-press menu and a reply's action row. */
function androidMessageActions(message: Message, menu: MessageMenu, selectText: () => void) {
  const { canDelete, canReport, canSpeak, deleteLabel, runAction, speak, speaking, speechLabel } = menu;
  const assistant = message.role === 'assistant';
  return {
    copy: { label: 'Copy', icon: 'doc.on.doc', onPress: () => runAction('copy') },
    regenerate: assistant ? { label: 'Regenerate response', icon: 'arrow.clockwise', onPress: () => runAction('regenerate') } : undefined,
    speak: canSpeak ? { label: speechLabel, icon: speaking ? 'stop.fill' : 'speaker.wave.2', onPress: speak } : undefined,
    share: { label: 'Share as text', icon: 'square.and.arrow.up', onPress: () => runAction('share') },
    selectText: { label: 'Select text', icon: 'doc.text', onPress: selectText },
    edit: { label: assistant ? 'Edit response' : 'Edit message', icon: 'pencil', onPress: () => runAction('edit') },
    reply: { label: 'Reply', icon: 'arrowshape.turn.up.left', onPress: () => runAction('reply') },
    shareChat: message.chatId ? { label: 'Share chat link', icon: 'link', onPress: () => runAction('share-chat') } : undefined,
    print: { label: 'Print', icon: 'printer', onPress: () => runAction('print') },
    report: canReport ? { label: 'Report message', icon: 'pulpo.frown', onPress: () => runAction('report') } : undefined,
    delete: canDelete ? { label: deleteLabel, icon: 'trash', destructive: true, onPress: () => runAction('delete') } : undefined,
  } satisfies Record<string, MaterialAction | undefined>;
}

function availableActions(actions: (MaterialAction | undefined)[]): MaterialAction[] {
  return actions.filter((action): action is MaterialAction => action !== undefined);
}

/** Android's long-press menu: four common actions, then More with the rest. */
function androidContextMenuActions(message: Message, actions: ReturnType<typeof androidMessageActions>): MaterialAction[] {
  const assistant = message.role === 'assistant';
  const primary = availableActions(assistant
    ? [actions.copy, actions.regenerate, actions.edit, actions.share]
    : [actions.copy, actions.selectText, actions.edit, actions.share]);
  const more = availableActions(assistant
    ? [actions.selectText, actions.reply, actions.speak, actions.shareChat, actions.print, actions.report, actions.delete]
    : [actions.reply, actions.speak, actions.shareChat, actions.print, actions.delete]);
  return [...primary, { label: 'More', icon: 'ellipsis', onPress: () => {}, submenu: { title: 'More actions', actions: more } }];
}

/**
 * A reply's long-press menu around its text and work. Android leaves them unwrapped so a long press
 * selects text, and offers the actions in the row under the reply instead.
 */
function AssistantTimelineMenu(props: ComponentProps<typeof MessageContextMenu>) {
  return Platform.OS === 'android' ? props.children : <MessageContextMenu {...props} />;
}

/** Android's Select text page: the message as it is rendered, selectable. */
function SelectMessageTextDialog({ text, onClose }: { text: string; onClose: () => void }) {
  const { styles } = useChatStyles();
  return (
    <MaterialDialog visible fullScreen title="Select text" onClose={onClose}>
      <ScrollView contentContainerStyle={styles.selectTextContent}><SafeMarkdown>{text}</SafeMarkdown></ScrollView>
    </MaterialDialog>
  );
}

// Material's icon button state layer: a 40 dp circle centred in the 48 dp target.
const MESSAGE_ACTION_RIPPLE = { borderless: true, radius: 20 } as const;

/**
 * One of a reply's action buttons. A list row mounts several, so they are plain views rather than
 * Compose icon buttons, each of which would be a Compose host with a composition of its own.
 */
const MessageActionButton = memo(function MessageActionButton({ label, icon, onPress, buttonRef }: {
  label: string;
  icon: SymbolName;
  onPress: (event: GestureResponderEvent) => void;
  buttonRef?: RefObject<View | null>;
}) {
  const { styles, COLORS } = useChatStyles();
  return (
    <AppPressable ref={buttonRef} accessibilityLabel={label} accessibilityRole="button" android_ripple={MESSAGE_ACTION_RIPPLE} onPress={onPress} style={styles.messageActionButton}>
      <Icon name={icon} size={24} color={COLORS.muted} />
    </AppPressable>
  );
});

/**
 * Android: the actions under a finished reply, whose text is selectable in place. Copy, Regenerate,
 * Read aloud and Share are buttons and the rest open from More, in the shared anchored menu; the
 * reply's meta line follows.
 */
function MessageActionRow({ message, meta, menu }: {
  message: Message;
  meta?: string;
  menu: MessageMenu;
}) {
  const { styles } = useChatStyles();
  const { canSpeak, readable, runAction, speak, speaking, speechKey, speechLabel } = menu;
  const [selecting, setSelecting] = useState(false);
  useEffect(() => () => { if (speechPlayback.getSnapshot().key === speechKey) speechPlayback.stop(); }, [speechKey, message.text]);
  const actions = androidMessageActions(message, menu, () => setSelecting(true));
  // Work with no answer text (a reply that stopped or failed while working) has nothing to copy or quote.
  const hasText = readable.trim().length > 0;
  const moreActions = useRef<MaterialAction[]>([]);
  moreActions.current = availableActions(hasText
    ? [actions.edit, actions.reply, actions.selectText, actions.shareChat, actions.print, actions.report, actions.delete]
    : [actions.edit, actions.shareChat, actions.report, actions.delete]);
  const moreButton = useRef<View>(null);
  const copy = useCallback(() => runAction('copy'), [runAction]);
  const regenerate = useCallback(() => runAction('regenerate'), [runAction]);
  const share = useCallback(() => runAction('share'), [runAction]);
  const openMore = useCallback(({ nativeEvent }: GestureResponderEvent) => {
    pressMenuAnchor(nativeEvent, moreButton.current, (anchor) => showActions('More actions', moreActions.current, anchor));
  }, []);
  return (
    <View style={styles.messageActionRow}>
      {hasText ? <MessageActionButton label="Copy" icon="doc.on.doc" onPress={copy} /> : null}
      <MessageActionButton label="Regenerate" icon="arrow.clockwise" onPress={regenerate} />
      {canSpeak ? <MessageActionButton label={speechLabel} icon={speaking ? 'stop.fill' : 'speaker.wave.2'} onPress={speak} /> : null}
      {hasText ? <MessageActionButton label="Share" icon="square.and.arrow.up" onPress={share} /> : null}
      <MessageActionButton buttonRef={moreButton} label="More actions" icon="ellipsis" onPress={openMore} />
      {meta ? <Text style={styles.messageActionMeta}>{meta}</Text> : null}
      {selecting ? <SelectMessageTextDialog text={readable} onClose={() => setSelecting(false)} /> : null}
    </View>
  );
}

function MessageContextMenu({
  message,
  model,
  menu,
  onSelectText,
  inert = false,
  children,
}: {
  message: Message;
  model: Model;
  /** The row's message actions, shared with its screen reader actions and action row. */
  menu: MessageMenu;
  /** Android: selects the text where it is, in place of the Select text page. */
  onSelectText?: () => void;
  /** Android: no menu, while a long press belongs to the text selected in place. */
  inert?: boolean;
  children: ReactNode;
}) {
  const { styles } = useChatStyles();
  const { canDelete, canReport, canSpeak, deleteLabel, readable, runAction, speak, speaking, speechKey, speechLabel } = menu;
  const [selecting, setSelecting] = useState(false);
  useEffect(() => () => { if (speechPlayback.getSnapshot().key === speechKey) speechPlayback.stop(); }, [speechKey, message.text]);
  const streaming = message.status === 'streaming' || message.status === 'queued';
  // Avoid updating hidden iOS context-menu preview text on every 10 Hz streaming tick.
  const previewText = streaming
    ? ''
    : readable.length > 1_000
      ? `${readable.slice(0, 999)}…`
      : readable;
  const preview = useMemo(() => Platform.OS !== 'ios' ? undefined : (
    <View style={[styles.messageContextPreview, message.role === 'user' && styles.messageContextPreviewUser]}>
      <View style={styles.messageContextPreviewIdentity}>
        {message.role === 'assistant' ? <ModelMark model={model} size={23} /> : null}
        <Text numberOfLines={1} style={[styles.messageContextPreviewRole, styles.messageContextPreviewIdentityName]}>
          {message.role === 'user' ? 'YOU' : model.name}
        </Text>
      </View>
      <Text numberOfLines={12} style={[styles.messageText, styles.messageContextPreviewMarkdown]}>
        {previewText || (streaming ? 'Streaming response…' : '')}
      </Text>
    </View>
  ), [message.role, model, previewText, streaming, styles]);

  // The notice already offers Try again. There is no saved answer to edit, share or report.
  if (menu.refusedResponse) return <>{children}</>;
  return (
    <NativeObjectContextMenu
      fillWidth={message.role === 'assistant'}
      androidActions={Platform.OS === 'android' && !inert ? androidContextMenuActions(message, androidMessageActions(message, menu, onSelectText ?? (() => setSelecting(true)))) : undefined}
      style={message.role === 'user' ? styles.userMessageContextHost : styles.assistantMessageContextHost}
      preview={preview}
      items={(
        <>
          <SwiftUIControlGroup>
            <SwiftUIButton label="Copy" systemImage="doc.on.doc" onPress={() => runAction('copy')} />
            <SwiftUIButton label="Share" systemImage="square.and.arrow.up" onPress={() => runAction('share-options')} />
            <SwiftUIButton label="Reply" systemImage="arrowshape.turn.up.left" onPress={() => runAction('reply')} />
          </SwiftUIControlGroup>
          <SwiftUIDivider />
          {message.role === 'user'
            ? <SwiftUIButton label="Edit message" systemImage="pencil" onPress={() => runAction('edit')} />
            : <>
              <SwiftUIButton label="Edit response" systemImage="pencil" onPress={() => runAction('edit')} />
              <SwiftUIButton label="Regenerate response" systemImage="arrow.clockwise" onPress={() => runAction('regenerate')} />
            </>}
          {canSpeak && <SwiftUIButton label={speechLabel} systemImage={speaking ? 'stop.fill' : 'speaker.wave.2'} onPress={speak} />}
          {canReport && <NativeReportMessageButton onPress={() => runAction('report')} />}
          {canDelete && <SwiftUIButton label={deleteLabel} role="destructive" systemImage="trash" onPress={() => runAction('delete')} />}
        </>
      )}
    >
      {children}
      {selecting ? <SelectMessageTextDialog text={readable} onClose={() => setSelecting(false)} /> : null}
    </NativeObjectContextMenu>
  );
}

/**
 * A sent message's bubble. On Android a long press opens its menu, whose Select text selects the
 * text where it is, with the same handles and toolbar as a reply's text; until that selection
 * ends, the text is selectable and the bubble has no menu, so a long press adjusts the selection.
 */
function UserMessageText({ message, model, menu, text }: { message: Message; model: Model; menu: MessageMenu; text: string }) {
  const { styles } = useChatStyles();
  const bubble = useRef<View>(null);
  // Android sizes inline math by the widest the bubble can grow, not by the text it holds so far.
  const columnWidth = useContext(ChatColumnWidthContext);
  const bubbleTextWidth = columnWidth === null
    ? undefined
    : columnWidth * (USER_MESSAGE_MAX_PERCENT / 100) * (USER_BUBBLE_MAX_PERCENT / 100) - USER_BUBBLE_PADDING * 2;
  const selecting = useSelectingMessageText(message.id);
  const selectInPlace = useCallback(() => selectMessageTextInPlace(message.id, findNodeHandle(bubble.current)), [message.id]);
  return (
    <MessageContextMenu message={message} model={model} menu={menu} onSelectText={Platform.OS === 'android' ? selectInPlace : undefined} inert={selecting}>
      <View style={styles.userMessageContextContent}>
        <View ref={bubble} collapsable={false} style={styles.userBubble}>
          <SafeMarkdown selectable={Platform.OS !== 'android' || selecting} containerStyle={styles.userMessageMarkdown} availableWidth={bubbleTextWidth}>{text}</SafeMarkdown>
        </View>
      </View>
    </MessageContextMenu>
  );
}

type AttachmentAccessibilityActions = Pick<ComponentProps<typeof View>, 'accessibilityActions' | 'onAccessibilityAction'>;
const NO_ATTACHMENT_ACCESSIBILITY_ACTIONS: AttachmentAccessibilityActions = {};
/**
 * The attachment menu as screen-reader actions for the attachment's own button. Android's context
 * menu wrapper is not an accessibility element, so TalkBack reaches the menu only through these.
 */
const AttachmentAccessibilityActionsContext = createContext<AttachmentAccessibilityActions>(NO_ATTACHMENT_ACCESSIBILITY_ACTIONS);

/**
 * Long-press actions shared by attachments in messages and in the composer: open, copy, share,
 * save to Photos (the gallery on Android), download to the device, and save into Files.
 * `serverId` is the uploaded attachment, when there is one; a local copy (`attachment.uri`) is
 * used first when present.
 */
function AttachmentActionsMenu({ attachment, serverId, onOpen, style, iosItems, androidActions, children }: {
  attachment: Attachment;
  serverId?: string;
  onOpen: () => void;
  style: ComponentProps<typeof View>['style'];
  /** Actions after the file actions, such as editing the message or removing the attachment. */
  iosItems?: ReactNode;
  androidActions?: MaterialAction[];
  children: ReactNode;
}) {
  const { styles, COLORS } = useChatStyles();
  const queryClient = useQueryClient();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const filesNamespace = useFilesNamespace();
  const filesEnabled = useFilesEnabled();
  const [pickingFolder, setPickingFolder] = useState(false);
  const hasFile = Boolean(attachment.uri || serverId);
  // Saving to Files copies the uploaded original on the server, so the upload has to be done.
  const canSaveToFiles = Boolean(filesNamespace && filesEnabled && serverId);
  // Android's gallery takes videos as well as photos.
  const isVideo = Platform.OS === 'android' && Boolean(mediaMimeType(attachment.name, attachment.mimeType)?.startsWith('video/'));
  const canSaveToPhotos = hasFile && supportsSaveToPhotos && (attachment.kind === 'image' || isVideo);
  const canDownload = hasFile && supportsSaveToDevice;
  /** The file on the device, downloading it first; null while `action` already waits for that download. */
  const localFile = async (action: string): Promise<string | null> => {
    if (attachment.uri) return attachment.uri;
    if (!serverId) throw new Error('The attachment is still uploading.');
    const download = trackAttachmentDownload(serverId, () => downloadAttachment(serverId, attachment.name), action);
    if (!download) return null;
    const file = Platform.OS === 'android'
      ? await withDelayedNotice(download, () => showSnackbar({ message: `Downloading “${attachment.name}”…`, durationMs: 120_000 }))
      : await download;
    return file.uri;
  };
  const reportFailure = (title: string) => (error: unknown) => showAlert(title, error instanceof Error ? error.message : undefined);
  const share = () => {
    if (attachment.uri) void (Platform.OS === 'android' ? shareLocalFile(attachment.uri, attachment.name, attachment.mimeType) : Share.share({ message: attachment.name, url: attachment.uri })).catch(reportFailure('Couldn’t share attachment'));
    else if (serverId) {
      void (async () => {
        const uri = await localFile('share');
        if (uri) await shareLocalFile(uri, attachment.name, attachment.mimeType);
      })().catch(reportFailure('Couldn’t share attachment'));
    }
  };
  const copy = () => {
    void (async () => {
      const uri = await localFile('copy');
      if (!uri) return;
      await copyFile(uri, attachment.name);
      // Android 13 and later confirm every copy themselves.
      if (Platform.OS === 'android' && Number(Platform.Version) < 33) showSnackbar({ message: 'Image copied' });
      else AccessibilityInfo.announceForAccessibility(Platform.OS === 'android' ? 'Image copied' : 'File copied');
    })().catch(reportFailure('Couldn’t copy file'));
  };
  const saveToPhotos = () => {
    void (async () => {
      const uri = await localFile('save-to-photos');
      if (!uri) return;
      await saveImageToPhotos(uri, attachment.name, attachment.mimeType);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
      if (Platform.OS === 'android') showSnackbar({ message: 'Saved to gallery' });
      else AccessibilityInfo.announceForAccessibility('Saved to Photos');
    })().catch(reportFailure('Couldn’t save image'));
  };
  const download = () => {
    void (async () => {
      const uri = await localFile('save-to-device');
      if (!uri) return;
      const saved = await saveFileToDevice(uri, attachment.name, attachment.mimeType);
      if (!saved) return;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
      if (Platform.OS !== 'android') AccessibilityInfo.announceForAccessibility('File saved');
      else if (saved.place === 'downloads') {
        showSnackbar({
          message: 'Saved to Downloads',
          actionLabel: 'Open',
          onAction: () => { void openAttachmentFile(saved.uri, attachment.name, attachment.mimeType).catch(reportFailure('Can’t open file')); },
        });
      } else showSnackbar({ message: 'File saved' });
    })().catch(reportFailure('Couldn’t save file'));
  };
  const saveToFiles = (folderId: string | null, folderName: string) => {
    setPickingFolder(false);
    if (!serverId) return;
    void saveAttachmentToFiles(serverId, { parentId: folderId }).then(({ node }) => {
      if (filesNamespace) void queryClient.invalidateQueries({ queryKey: filesQueryKeys.all(filesNamespace) });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
      const show = () => navigation.push('FilesFolder', { folderId, name: folderName });
      if (Platform.OS === 'android') showSnackbar({ message: `Saved to ${folderName}`, actionLabel: 'Show', onAction: show });
      else showAlert('Saved to My Files', `“${node.name}” is in ${folderName}.`, [
        { text: 'Show', onPress: show },
        { text: 'OK', style: 'cancel' },
      ]);
    }, (error) => showAlert('Couldn’t save to Files', filesErrorMessage(error, attachment.name)));
  };
  const androidMenu: MaterialAction[] = [
    { label: 'Open', icon: 'eye', onPress: onOpen },
    ...(supportsFileClipboard && hasFile && attachment.kind === 'image' ? [{ label: 'Copy image', icon: 'doc.on.doc', onPress: copy }] : []),
    ...(hasFile ? [{ label: 'Share file', icon: 'square.and.arrow.up', onPress: share }] : []),
    ...(canSaveToPhotos ? [{ label: 'Save to gallery', icon: 'photo.on.rectangle', onPress: saveToPhotos }] : []),
    ...(canDownload ? [{ label: saveFileToDeviceLabel, icon: 'square.and.arrow.down', onPress: download }] : []),
    ...(canSaveToFiles ? [{ label: 'Save to My Files…', icon: 'folder.badge.plus', onPress: () => setPickingFolder(true) }] : []),
    ...(androidActions ?? []),
  ];
  const accessibilityActions: AttachmentAccessibilityActions = Platform.OS === 'android' ? {
    // Only the long press: a double tap stays the button's own press, which opens it from where it is.
    accessibilityActions: [{ name: 'longpress', label: 'Show actions' }],
    onAccessibilityAction: (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'longpress') showActions(attachment.name, androidMenu);
    },
  } : NO_ATTACHMENT_ACCESSIBILITY_ACTIONS;
  return (
    <>
      <NativeObjectContextMenu
        style={style}
        title={attachment.name}
        androidActions={androidMenu}
        preview={attachment.kind === 'image' ? (
          <ResolvedAttachmentImage attachment={serverId ? { ...attachment, id: serverId } : attachment} variant="preview" />
        ) : (
          <View style={styles.attachmentContextFilePreview}>
            <Icon name="doc.fill" size={38} color={COLORS.muted} />
            <Text numberOfLines={2} style={styles.attachmentContextFileName}>{attachment.name}</Text>
            <Text style={styles.attachmentContextFileMeta}>{formatAttachmentSize(attachment.size)}</Text>
          </View>
        )}
        items={(
          <>
            <SwiftUIControlGroup>
              <SwiftUIButton label="Open" systemImage="eye" onPress={onOpen} />
              {supportsFileClipboard && hasFile ? <SwiftUIButton label="Copy" systemImage="doc.on.doc" onPress={copy} /> : null}
              {hasFile ? <SwiftUIButton label="Share" systemImage="square.and.arrow.up" onPress={share} /> : null}
            </SwiftUIControlGroup>
            {canSaveToPhotos || canDownload || canSaveToFiles ? <SwiftUIDivider /> : null}
            {canSaveToPhotos ? <SwiftUIButton label="Save to Photos" systemImage="photo.badge.arrow.down" onPress={saveToPhotos} /> : null}
            {canDownload ? <SwiftUIButton label="Download…" systemImage="square.and.arrow.down" onPress={download} /> : null}
            {canSaveToFiles ? <SwiftUIButton label="Save to My Files…" systemImage="folder.badge.plus" onPress={() => setPickingFolder(true)} /> : null}
            {iosItems}
          </>
        )}
      >
        <AttachmentAccessibilityActionsContext.Provider value={accessibilityActions}>{children}</AttachmentAccessibilityActionsContext.Provider>
      </NativeObjectContextMenu>
      {pickingFolder && filesNamespace ? (
        <FolderPickerSheet
          namespace={filesNamespace}
          mode="destination"
          title={`Save “${attachment.name}”`}
          confirmLabel="Save Here"
          onCancel={() => setPickingFolder(false)}
          onConfirm={saveToFiles}
        />
      ) : null}
    </>
  );
}

function SentAttachmentContextMenu({ attachment, message, onEdit, onOpen, onRegenerate, children }: {
  attachment: Attachment;
  message: Message;
  onEdit: (message: Message, content: string) => void;
  /** What tapping the attachment does. */
  onOpen: () => void;
  onRegenerate: (message: Message) => void;
  children: ReactNode;
}) {
  const { styles } = useChatStyles();
  const { runAction: runMessageAction } = useMessageActionRunner({ message, onEdit, onRegenerate });
  // Mentioned Files items show beside the attachments, not as text.
  const attachmentOnly = message.role === 'user' && !sentMessageParts(message.role, message.text).text;
  // Message attachments carry their server id; optimistic ones are uploading until `ready`.
  const uploaded = !attachment.state || attachment.state === 'ready';
  return (
    <AttachmentActionsMenu
      attachment={attachment}
      serverId={uploaded ? attachment.id : undefined}
      onOpen={onOpen}
      style={attachment.kind === 'image' ? styles.sentImageContextHost : styles.sentFileContextHost}
      androidActions={[
        ...(attachmentOnly ? [
          { label: 'Edit message', icon: 'pencil', onPress: () => runMessageAction('edit') },
          { label: 'Delete message', icon: 'trash', destructive: true, onPress: () => runMessageAction('delete') },
        ] : []),
      ]}
      iosItems={(
        <>
          {attachmentOnly ? <>
            <SwiftUIDivider />
            <SwiftUIButton label="Edit message" systemImage="pencil" onPress={() => runMessageAction('edit')} />
            <SwiftUIButton label="Delete message" role="destructive" systemImage="trash" onPress={() => runMessageAction('delete')} />
          </> : null}
        </>
      )}
    >
      {children}
    </AttachmentActionsMenu>
  );
}

/** Long-press actions for an attachment waiting in the composer: the file actions, then retry and remove. */
function ComposerAttachmentContextMenu({ attachment, onOpen, onRemove, onRetry, children }: {
  attachment: ComposerAttachment;
  onOpen: () => void;
  onRemove: () => void;
  onRetry: () => void;
  children: ReactNode;
}) {
  const { styles } = useChatStyles();
  const failed = attachment.state === 'failed';
  return (
    <AttachmentActionsMenu
      attachment={attachment}
      serverId={attachment.state === 'ready' ? attachment.serverId : undefined}
      onOpen={onOpen}
      style={attachment.kind === 'image' ? styles.imageAttachmentContextHost : styles.fileAttachmentContextHost}
      androidActions={[
        ...(failed ? [{ label: 'Retry upload', icon: 'arrow.clockwise', onPress: onRetry }] : []),
        { label: 'Remove', icon: 'xmark', destructive: true, onPress: onRemove },
      ]}
      iosItems={(
        <>
          <SwiftUIDivider />
          {failed ? <SwiftUIButton label="Retry Upload" systemImage="arrow.clockwise" onPress={onRetry} /> : null}
          <SwiftUIButton label="Remove" role="destructive" systemImage="xmark" onPress={onRemove} />
        </>
      )}
    >
      {children}
    </AttachmentActionsMenu>
  );
}

function ResolvedAttachmentImage({ attachment, onResolved, sourceNativeId, variant }: {
  attachment: Attachment;
  onResolved?: (source: { height: number; uri: string; width: number }) => void;
  sourceNativeId?: string;
  variant: 'message' | 'preview' | 'composer';
}) {
  const { styles, COLORS } = useChatStyles();
  const inlineUri = variant === 'preview' || (attachment.state && attachment.state !== 'ready') ? attachment.uri : undefined;
  const thumbnailId = 'serverId' in attachment && typeof attachment.serverId === 'string' ? attachment.serverId : attachment.id;
  // Reuse the deduplicated WebP thumbnail for iOS context-menu previews too; full-res downloads run on tap/share/save.
  const thumbnailVariant = variant === 'message' || variant === 'composer' || variant === 'preview';
  // A row scrolled back into view shows a thumbnail this session already resolved without a placeholder.
  const [uri, setUri] = useState(() => inlineUri ?? (thumbnailVariant ? cachedAttachmentThumbnailUri(thumbnailId) : undefined));
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const fromCacheRef = useRef(Boolean(!inlineUri && uri));
  const [previewSize, setPreviewSize] = useState(() => fitAttachmentPreviewSize(0, 0));
  const style = variant === 'preview'
    ? [styles.attachmentContextImagePreview, previewSize]
    : variant === 'composer' ? styles.attachmentImage : styles.sentAttachmentImage;

  useEffect(() => {
    const known = inlineUri ?? (thumbnailVariant ? cachedAttachmentThumbnailUri(thumbnailId) : undefined);
    fromCacheRef.current = Boolean(!inlineUri && known);
    setUri(known);
    setFailed(false);
    if (variant === 'preview') setPreviewSize(fitAttachmentPreviewSize(0, 0));
    if (known) return;
    let cancelled = false;
    const resolve = thumbnailVariant
      ? downloadAttachmentThumbnail(thumbnailId)
      : downloadAttachment(attachment.id, attachment.name);
    void resolve.then((file) => {
      if (!cancelled) setUri(file.uri);
    }).catch(() => {
      if (!cancelled) setFailed(true);
    });
    return () => { cancelled = true; };
  }, [attachment.id, attachment.name, inlineUri, retryCount, thumbnailId, thumbnailVariant, variant]);

  useEffect(() => {
    if (variant !== 'preview' || !uri) return;
    let cancelled = false;
    void Image.getSize(uri).then(({ width, height }) => {
      if (!cancelled) setPreviewSize(fitAttachmentPreviewSize(width, height));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [uri, variant]);

  if (uri) return (
    <Image
      accessibilityLabel={attachment.name}
      nativeID={sourceNativeId}
      onError={() => {
        if (thumbnailVariant && fromCacheRef.current) {
          fromCacheRef.current = false;
          evictCachedAttachmentThumbnail(thumbnailId);
          setUri(undefined);
          setRetryCount((count) => count + 1);
          return;
        }
        setFailed(true);
      }}
      onLoad={(event) => {
        const { width, height } = event.nativeEvent.source;
        onResolved?.({ height, uri, width });
        if (variant === 'preview') setPreviewSize(fitAttachmentPreviewSize(width, height));
      }}
      resizeMode={variant === 'preview' ? 'contain' : 'cover'}
      source={{ uri }}
      style={style}
    />
  );
  return (
    <View accessibilityLabel={attachment.name} nativeID={sourceNativeId} style={[style, styles.attachmentImagePlaceholder]}>
      {failed
        ? <Icon name="photo.badge.exclamationmark" size={22} color={COLORS.muted} />
        : <ActivityIndicator color={COLORS.muted} size="small" />}
    </View>
  );
}

function formatLimitCost(micros: number): string {
  const usd = micros / 1_000_000;
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: usd < 0.01 ? 4 : 2, maximumFractionDigits: usd < 0.01 ? 4 : 2 }).format(usd);
}

function costLimitLabel(item: CostLimitItem, live: boolean): string {
  const limit = formatLimitCost(item.limit_micros);
  if (item.status === 'continued') return `Continued past your ${limit} cost limit`;
  return live ? `Paused at ${formatLimitCost(item.cost_micros)}, over your ${limit} cost limit` : `Stopped at your ${limit} cost limit`;
}

function pausedCostLimit(steps: TimelineStep[], active: boolean): CostLimitItem | undefined {
  const last = steps.at(-1);
  return active && last?.kind === 'cost_limit' && last.costLimit.status === 'awaiting_confirmation' ? last.costLimit : undefined;
}

/** The Files permission request a work block is waiting on, while the reply can still take an answer. */
function waitingFilesPermission(steps: TimelineStep[], active: boolean): FilesPermissionItem | undefined {
  // The request comes before the turn's tool calls, whose command waits on the answer.
  const step = steps.findLast((candidate) => candidate.kind === 'files_permission' && filesPermissionIsLive(candidate.filesPermission, active));
  return step?.kind === 'files_permission' ? step.filesPermission : undefined;
}

function filesPermissionIsLive(item: FilesPermissionItem, active: boolean): boolean {
  return active && item.status === 'awaiting_decision' && Date.parse(item.expires_at) > Date.now();
}

function FilesPermissionIcon({ item, live, size }: { item: FilesPermissionItem; live: boolean; size: number }) {
  const { COLORS } = useChatStyles();
  const Glyph = item.status === 'allowed' || item.status === 'always_allowed' ? FolderCheck
    : item.status === 'denied' ? FolderX
      : live ? FolderSearch : FolderClock;
  return <Glyph color={COLORS.muted} size={size} />;
}

/** A phone tool confirmation shows the icon of the tool it asks to run. */
function PhoneConfirmationIcon({ item, size }: { item: PhoneConfirmationItem; size: number }) {
  const { COLORS } = useChatStyles();
  const Glyph = toolActivityPresentation(item.tool).icon;
  return <Glyph color={COLORS.muted} size={size} />;
}

function WorkTriggerIcon({ steps, active }: { steps: TimelineStep[]; active: boolean }) {
  const { COLORS } = useChatStyles();
  const { reduceMotion } = useAccessibilityPreferences();
  const compaction = steps.find((step) => step.kind === 'compaction');
  if (compaction?.kind === 'compaction') {
    if (compaction.compaction.status === 'in_progress') return <SpinningLoader color={COLORS.muted} reduceMotion={reduceMotion} size={14} />;
    if (compaction.compaction.status === 'failed') return <XCircle color={COLORS.critical} size={14} />;
    return <Minimize2 color={COLORS.muted} size={14} />;
  }
  const workspace = steps.find((step) => step.kind === 'workspace');
  if (workspace?.kind === 'workspace') {
    if (['expired', 'unavailable'].includes(workspace.workspace.state ?? '')) return <XCircle color={COLORS.critical} size={14} />;
    if (workspaceIsActive(workspace.workspace.state)) return <PulsingIcon reduceMotion={reduceMotion}><Server color={COLORS.muted} size={14} /></PulsingIcon>;
  }
  if (pausedCostLimit(steps, active)) return <Pause color={COLORS.muted} size={14} />;
  const filesPermission = waitingFilesPermission(steps, active);
  if (filesPermission) return <FilesPermissionIcon item={filesPermission} live size={14} />;
  const phoneConfirmation = waitingPhoneConfirmation(steps, active);
  if (phoneConfirmation) return <PhoneConfirmationIcon item={phoneConfirmation} size={14} />;
  const tools = steps.filter((step) => step.kind === 'tool');
  const runningTool = tools.find((step) => step.tool.status === 'running');
  if (runningTool?.kind === 'tool') {
    const RunningToolIcon = toolActivityPresentation(runningTool.tool.tool, runningTool.tool.arguments).icon;
    return <PulsingIcon reduceMotion={reduceMotion}><RunningToolIcon color={COLORS.muted} size={14} /></PulsingIcon>;
  }
  if (active && tools.length > 0) return <PulsingIcon reduceMotion={reduceMotion}><Wrench color={COLORS.muted} size={14} /></PulsingIcon>;
  if (active) return <PulsingIcon reduceMotion={reduceMotion}><Brain color={COLORS.muted} size={14} /></PulsingIcon>;
  if (steps.some((step) => step.kind === 'recall')) return <History color={COLORS.muted} size={14} />;
  if (tools.length > 0) return <Wrench color={COLORS.muted} size={14} />;
  if (workspace && !steps.some((step) => step.kind === 'reasoning' && step.text)) return <Server color={COLORS.muted} size={14} />;
  return <Brain color={COLORS.muted} size={14} />;
}

/** Leaf label that isolates 1000ms elapsed-second ticks inside WorkBlock without re-rendering MessageRow. */
const ElapsedWorkLabel = memo(function ElapsedWorkLabel({
  steps,
  active,
  durationMs,
  elapsedStartTs,
  initialWork,
  failed,
  style,
}: {
  steps: TimelineStep[];
  active: boolean;
  durationMs?: number;
  elapsedStartTs?: number;
  initialWork?: boolean;
  failed: boolean;
  style: ComponentProps<typeof Text>['style'];
}) {
  const tickedMs = useActiveElapsedMs(
    elapsedStartTs ?? 0,
    active && durationMs === undefined && elapsedStartTs !== undefined,
    durationMs,
  );
  const effectiveDurationMs = durationMs ?? (elapsedStartTs !== undefined ? tickedMs : undefined);
  const label = initialWork !== undefined && !active && effectiveDurationMs !== undefined && !failed
    ? `${initialWork ? 'Worked' : 'Thought'} for ${Math.max(0, Math.round(effectiveDurationMs / 1000))}s`
    : workLabel(steps, active, effectiveDurationMs);
  return <Text style={style}>{label}</Text>;
});

function useDeadlineReached(deadlineMs: number | undefined, active: boolean): boolean {
  const [reached, setReached] = useState(() => (
    active && deadlineMs !== undefined && Date.now() >= deadlineMs
  ));
  useEffect(() => {
    if (!active || deadlineMs === undefined) {
      setReached(false);
      return;
    }
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      setReached(true);
      return;
    }
    setReached(false);
    const timer = setTimeout(() => setReached(true), remainingMs);
    return () => clearTimeout(timer);
  }, [active, deadlineMs]);
  return reached;
}

function workLabel(steps: TimelineStep[], active: boolean, durationMs?: number): string {
  const compaction = steps.find((step) => step.kind === 'compaction');
  if (compaction?.kind === 'compaction') {
    if (compaction.compaction.status === 'in_progress') return 'Compacting context…';
    if (compaction.compaction.status === 'failed') return 'Context compaction failed';
    return 'Compacted context';
  }
  const workspace = steps.find((step) => step.kind === 'workspace');
  if (workspace?.kind === 'workspace') {
    const computer = computerWorkspaceLabel(workspace.workspace);
    if (computer && (workspaceIsActive(workspace.workspace.state) || ['expired', 'unavailable'].includes(workspace.workspace.state ?? ''))) return computer;
    if (workspace.workspace.state === 'waiting') return `Waiting for workspace${typeof workspace.workspace.position === 'number' ? ` · queue #${workspace.workspace.position}` : ''}`;
    if (workspace.workspace.state === 'provisioning') return 'Starting workspace…';
    if (['expired', 'unavailable'].includes(workspace.workspace.state ?? '')) return `Workspace ${workspace.workspace.state}`;
  }
  const paused = pausedCostLimit(steps, active);
  if (paused) return costLimitLabel(paused, true);
  const filesPermission = waitingFilesPermission(steps, active);
  if (filesPermission) return filesPermissionLabel(filesPermission, true);
  const phoneConfirmation = waitingPhoneConfirmation(steps, active);
  if (phoneConfirmation) return phoneConfirmationLabel(phoneConfirmation, true);
  const runningTool = steps.find((step) => step.kind === 'tool' && step.tool.status === 'running');
  if (runningTool?.kind === 'tool') return toolActivityPresentation(runningTool.tool.tool, runningTool.tool.arguments).label;
  if (active) return steps.some((step) => step.kind === 'tool') ? 'Working…' : 'Thinking…';
  return completedActivityLabel(steps, durationMs);
}

function toolStepSummary(step: Extract<TimelineStep, { kind: 'tool' }>['tool']): string {
  const args = step.arguments;
  if (!args || typeof args !== 'object') return step.tool ?? 'tool';
  const record = args as Record<string, unknown>;
  const path = typeof record.path === 'string' ? record.path : undefined;
  const command = typeof record.command === 'string' ? record.command : undefined;
  const pattern = typeof record.pattern === 'string' ? record.pattern : undefined;
  const query = typeof record.query === 'string' ? record.query : undefined;
  if ((step.tool === 'bash' || step.tool === 'powershell') && command) {
    const oneLine = command.replace(/\s+/g, ' ').trim();
    return oneLine.length > 72 ? `${oneLine.slice(0, 72)}…` : oneLine;
  }
  return path ?? pattern ?? query ?? step.tool ?? 'tool';
}

const ToolStepRow = memo(function ToolStepRow({ step }: { step: Extract<TimelineStep, { kind: 'tool' }> }) {
  const { styles, COLORS } = useChatStyles();
  const { reduceMotion } = useAccessibilityPreferences();
  const [open, setOpen] = useState(false);
  const failed = step.tool.status === 'failed' || step.tool.isError;
  const running = step.tool.status === 'running';
  const hasBody = step.tool.arguments !== undefined || Boolean(step.tool.output) || Boolean(step.tool.imagePreview);
  const details = useMemo(
    () => formatToolStepDetails(open, step.tool.arguments, step.tool.output),
    [open, step.tool.arguments, step.tool.output],
  );
  const seconds = step.tool.durationMs === undefined ? null : Math.max(0, Math.round(step.tool.durationMs / 1000));
  const ToolIcon = toolActivityPresentation(step.tool.tool, step.tool.arguments).icon;
  return (
    <View style={styles.workStep}>
      <AppPressable
        // The running and failed states are otherwise only shown by the icon.
        accessibilityLabel={[step.tool.tool ?? 'Tool', toolStepSummary(step.tool), running ? 'running' : failed ? 'failed' : null, seconds !== null ? `${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : null].filter(Boolean).join(', ')}
        accessibilityRole="button"
        accessibilityState={{ expanded: hasBody ? open : undefined }}
        disabled={!hasBody}
        onPress={() => setOpen((value) => !value)}
        style={styles.workToolTrigger}
        unstable_pressDelay={SCROLL_PRESS_DELAY}
      >
        {running
          ? <SpinningLoader color={COLORS.muted} reduceMotion={reduceMotion} size={13} />
          : failed
            ? <XCircle color={COLORS.critical} size={13} />
            : <ToolIcon color={COLORS.muted} size={13} />}
        <Text style={styles.workToolName}>{step.tool.tool ?? 'Tool'}</Text>
        <Text numberOfLines={1} style={styles.workToolSummary}>{toolStepSummary(step.tool)}</Text>
        {seconds !== null && <Text style={styles.workToolDuration}>{seconds}s</Text>}
        {hasBody && <Icon name={open ? 'chevron.down' : 'chevron.right'} size={10} color={COLORS.dim} weight="semibold" />}
      </AppPressable>
      <ToolImagePreview preview={step.tool.imagePreview} expanded={open} mutedColor={COLORS.muted} />
      {open && details ? (
        <UprightScrollRelay>
          <ScrollView nestedScrollEnabled style={styles.workDetailScroller}>
            <Text selectable style={styles.workDetail}>{details}</Text>
          </ScrollView>
        </UprightScrollRelay>
      ) : null}
      {running && !hasBody ? <Text style={styles.workRunning}>Running…</Text> : null}
    </View>
  );
});

function CompactionStepContent({ step }: { step: Extract<TimelineStep, { kind: 'compaction' }> }) {
  const { styles } = useChatStyles();
  const item = step.compaction;
  const retained = item.retained_turns ?? [];
  return (
    <View style={styles.compactionDetail}>
      {item.error ? <Text style={styles.compactionError}>{item.error}</Text> : null}
      {item.summary ? (
        <View style={styles.compactionSection}>
          <Text style={styles.compactionSectionTitle}>Compacted summary</Text>
          <SafeMarkdown compact>{item.summary}</SafeMarkdown>
        </View>
      ) : null}
      {retained.length ? (
        <View style={styles.compactionSection}>
          <Text style={styles.compactionSectionTitle}>Kept verbatim</Text>
          {retained.map((entry, index) => (
            <View key={`${entry.role}:${index}`} style={styles.compactionTurn}>
              <Text style={styles.compactionRole}>{entry.role}</Text>
              <Text selectable style={styles.compactionContent}>{entry.content}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

let recallDateFormatter: Intl.DateTimeFormat | undefined;

function RecallStepContent({ step, onOpenChat }: {
  step: Extract<TimelineStep, { kind: 'recall' }>;
  onOpenChat: (chatId: string) => void;
}) {
  const { styles } = useChatStyles();
  const draftFollowUp = useContext(QuizComposerContext);
  const availabilityKey = usePrototypeStore((state) => {
    let mask = '';
    for (const source of step.recall.sources) {
      const chat = state.chats.find((candidate) => candidate.id === source.chat_id);
      mask += chat && chat.deletedAt === null && !chat.expired && !chat.temporary ? '1' : '0';
    }
    return mask;
  });
  const formatter = (recallDateFormatter ??= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }));
  return <View style={styles.recallSources}>{step.recall.sources.map((source, index) => {
    const available = availabilityKey[index] === '1';
    const date = new Date(source.updated_at);
    const dateLabel = Number.isNaN(date.getTime()) ? source.updated_at : formatter.format(date);
    return <View key={`${source.chat_id}:${source.response_id}`} style={styles.recallSource}>
      <View style={styles.recallSourceHeader}>
        <View style={styles.recallSourceIdentity}>
          <Text numberOfLines={1} style={styles.recallSourceTitle}>{source.title}</Text>
          <Text style={styles.recallSourceDate}>Updated {dateLabel}</Text>
        </View>
        {available ? <AppPressable accessibilityLabel={`Open ${source.title}`} accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onOpenChat(source.chat_id)}><Text style={styles.recallSourceAction}>Open</Text></AppPressable> : <Text style={styles.recallSourceUnavailable}>Source unavailable</Text>}
      </View>
      <Text selectable style={styles.recallSourceExcerpt}>{source.excerpt}</Text>
    </View>;
  })}
    {draftFollowUp && <View style={styles.recallFollowUps}>
      <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton}
        onPress={() => draftFollowUp('Please reconsider your answer using this correction to the recalled context — ')}>
        <Text style={styles.recallSourceAction}>Draft a correction</Text>
      </AppPressable>
      <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton}
        onPress={() => draftFollowUp('Please answer again using only this conversation and ignoring recalled chats.')}>
        <Text style={styles.recallSourceAction}>Ask to ignore recalled chats</Text>
      </AppPressable>
    </View>}
  </View>;
}

function WorkBlock({ steps, active, durationMs, elapsedStartTs, initialWork, onOpenChat }: {
  steps: TimelineStep[];
  active: boolean;
  durationMs?: number;
  elapsedStartTs?: number;
  initialWork?: boolean;
  onOpenChat: (chatId: string) => void;
}) {
  const { styles, COLORS } = useChatStyles();
  const [open, setOpen] = useState(false);
  if (steps.length === 0 && durationMs === undefined && elapsedStartTs === undefined) return null;
  const failed = steps.some((step) => (step.kind === 'compaction' && step.compaction.status === 'failed')
    || (step.kind === 'workspace' && ['expired', 'unavailable'].includes(step.workspace.state ?? '')));
  const staticLabel = initialWork !== undefined && !active && durationMs !== undefined && !failed
    ? `${initialWork ? 'Worked' : 'Thought'} for ${Math.max(0, Math.round(durationMs / 1000))}s`
    : workLabel(steps, active, durationMs);
  if (steps.length === 0) return <View style={styles.reasoningTrigger}>
    <WorkTriggerIcon active={false} steps={[]} />
    <ElapsedWorkLabel
      active={false}
      durationMs={durationMs}
      elapsedStartTs={elapsedStartTs}
      failed={failed}
      initialWork={initialWork}
      steps={steps}
      style={styles.reasoningLabel}
    />
  </View>;
  return (
    <View style={[styles.workBlock, !open && styles.workBlockCollapsed]}>
      <AppPressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={staticLabel}
        hitSlop={CONTROL_HIT_SLOP}
        onPress={() => setOpen((value) => !value)}
        style={styles.reasoningTrigger}
        unstable_pressDelay={SCROLL_PRESS_DELAY}
      >
        <WorkTriggerIcon active={active} steps={steps} />
        <ElapsedWorkLabel
          active={active}
          durationMs={durationMs}
          elapsedStartTs={elapsedStartTs}
          failed={failed}
          initialWork={initialWork}
          steps={steps}
          style={styles.reasoningLabel}
        />
        <Icon name={open ? 'chevron.down' : 'chevron.right'} size={10} color={COLORS.dim} weight="semibold" />
      </AppPressable>
      {open && (
        <View style={styles.reasoningBody}>
          {steps.map((step, index) => {
            if (step.kind === 'reasoning') {
              return <SafeMarkdown compact key={`reasoning:${index}`} streaming={step.active}>{step.text || (step.active ? 'Thinking…' : '')}</SafeMarkdown>;
            }
            if (step.kind === 'message') {
              return <SafeMarkdown compact key={`message:${index}`}>{step.text}</SafeMarkdown>;
            }
            if (step.kind === 'workspace') {
              const computer = computerWorkspaceLabel(step.workspace);
              const detail = step.workspace.error ?? computer ?? step.workspace.state?.replaceAll('_', ' ') ?? 'Workspace';
              const failed = ['expired', 'unavailable'].includes(step.workspace.state ?? '');
              return <View accessible accessibilityLabel={computer ? (step.workspace.error ? `${computer}: ${detail}` : computer) : failed ? `Workspace failed: ${detail}` : `Workspace: ${detail}`} key={`workspace:${index}`} style={styles.workRow}>{failed ? <XCircle color={COLORS.critical} size={13} /> : <Server color={COLORS.muted} size={13} />}<Text style={styles.workRowText}>{detail}</Text></View>;
            }
            if (step.kind === 'compaction') {
              return <CompactionStepContent key={step.compaction.id} step={step} />;
            }
            if (step.kind === 'recall') {
              return <RecallStepContent key={step.recall.id} step={step} onOpenChat={onOpenChat} />;
            }
            if (step.kind === 'cost_limit') {
              const CostLimitIcon = step.costLimit.status === 'continued' ? StepForward : Pause;
              return <View key={step.costLimit.id} style={styles.workRow}><CostLimitIcon color={COLORS.muted} size={13} /><Text style={styles.costLimitRowText}>{costLimitLabel(step.costLimit, active)}</Text></View>;
            }
            if (step.kind === 'files_permission') {
              const live = filesPermissionIsLive(step.filesPermission, active);
              return <View key={step.filesPermission.id} style={styles.workRow}><FilesPermissionIcon item={step.filesPermission} live={live} size={13} /><Text style={styles.costLimitRowText}>{filesPermissionLabel(step.filesPermission, live)}</Text></View>;
            }
            if (step.kind === 'phone_confirmation') {
              const live = phoneConfirmationIsLive(step.phoneConfirmation, active);
              return <View key={step.phoneConfirmation.id} style={styles.workRow}><PhoneConfirmationIcon item={step.phoneConfirmation} size={13} /><Text style={styles.costLimitRowText}>{phoneConfirmationLabel(step.phoneConfirmation, live)}</Text></View>;
            }
            return <ToolStepRow key={step.tool.id ?? `tool:${index}`} step={step} />;
          })}
        </View>
      )}
    </View>
  );
}

/** Opens the screen of the cloud workspace a reply worked on with the app tools. */
function OpenScreenButton({ chatId }: { chatId: string }) {
  const { styles, COLORS } = useChatStyles();
  const open = useWorkspaceScreenViewer((state) => state.open);
  return (
    <AppPressable
      accessibilityHint="Watch the workspace's screen, or take it over"
      accessibilityRole="button"
      hitSlop={CONTROL_HIT_SLOP}
      onPress={() => open(chatId)}
      style={({ pressed }) => [styles.openScreenButton, pressed && styles.navRowPressed]}
    >
      <Monitor color={COLORS.muted} size={13} />
      <Text style={styles.openScreenText}>Open screen</Text>
    </AppPressable>
  );
}

const PROMPT_ANSWER_FAILURE = 'Couldn’t answer';

/** Milliseconds left before `deadlineMs`, refreshed every second until it passes. */
function useRemainingMs(deadlineMs: number): number {
  const [now, setNow] = useState(Date.now);
  const passed = !(now < deadlineMs);
  useEffect(() => {
    if (passed) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [passed]);
  return deadlineMs - now;
}

type ApprovalChoice<T extends string> = { decision: T; label: string; accessibilityLabel?: string };

/**
 * Android's agent approval prompt: a Material card with the allowing choice as the filled button,
 * Deny as a text button, an optional de-emphasised extra choice, and a countdown to the request's
 * expiry. An expired request stays in place, saying so, while the reply carries on.
 */
function AndroidApprovalCard<T extends string>({ icon, title, details, expiresAt, expired, pending, allow, deny, extra, onAnswer }: {
  icon: ReactNode;
  title: string;
  details: string[];
  expiresAt: number;
  expired: boolean;
  pending: T | null;
  allow: ApprovalChoice<T>;
  deny: ApprovalChoice<T>;
  extra?: ApprovalChoice<T>;
  onAnswer: (decision: T) => void;
}) {
  const { COLORS } = useChatStyles();
  const remainingMs = useRemainingMs(expiresAt);
  const showExpired = expired || !(remainingMs > 0);
  useAccessibilityAnnouncement(showExpired ? 'Request expired' : 'Pulpo Agent is waiting for your permission');
  const button = (choice: ApprovalChoice<T>, variant: 'primary' | 'plain') => (
    <MaterialButton key={choice.decision} label={choice.label} accessibilityLabel={choice.accessibilityLabel} variant={variant} dense
      loading={pending === choice.decision} disabled={pending !== null} onPress={() => onAnswer(choice.decision)} />
  );
  return (
    <View style={[approvalCardStyles.card, { borderColor: COLORS.line, backgroundColor: COLORS.elevated }]}>
      <View style={approvalCardStyles.header}>
        {icon}
        <Text accessibilityRole="header" style={[approvalCardStyles.title, { color: COLORS.text }]}>{title}</Text>
      </View>
      {details.map((detail, index) => <Text key={`${index}:${detail}`} style={[approvalCardStyles.detail, { color: COLORS.muted }]}>{detail}</Text>)}
      {showExpired ? (
        <View style={approvalCardStyles.expiry}>
          <Icon name="clock.badge.xmark" size={18} color={COLORS.muted} />
          <Text style={[approvalCardStyles.expiryText, { color: COLORS.muted }]}>Request expired</Text>
        </View>
      ) : (
        <>
          <Text style={[approvalCardStyles.expiryText, approvalCardStyles.expiry, { color: COLORS.muted }]}>{promptExpiryLabel(remainingMs)}</Text>
          <View style={approvalCardStyles.actions}>
            {button(deny, 'plain')}
            {button(allow, 'primary')}
          </View>
          {extra ? <View style={approvalCardStyles.actions}>{button(extra, 'plain')}</View> : null}
        </>
      )}
    </View>
  );
}

const approvalCardStyles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, paddingTop: 16, paddingHorizontal: 16, paddingBottom: 8, marginTop: 8, gap: 4 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flex: 1, fontSize: 16, lineHeight: 24, fontWeight: '500' },
  detail: { fontSize: 14, lineHeight: 20 },
  expiry: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4, paddingBottom: 8 },
  expiryText: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
});

/**
 * An Agent reply asking to look through the user's Files beyond the items mentioned in the chat.
 * The reply waits for the answer (or until the request expires) and then carries on.
 */
function FilesPermissionPrompt({ responseId, item, expired }: { responseId: string; item: FilesPermissionItem; expired: boolean }) {
  const { styles, COLORS } = useChatStyles();
  const [pending, setPending] = useState<FilesPermissionDecision | null>(null);
  const answer = (decision: FilesPermissionDecision) => {
    if (pending) return;
    setPending(decision);
    Haptics.selectionAsync();
    void answerFilesPermission(responseId, item.id, decision).catch((error) => {
      setPending(null);
      showAlert(PROMPT_ANSWER_FAILURE, error instanceof Error ? error.message : undefined);
    });
  };
  const place = filesPermissionPlace(item);
  if (Platform.OS === 'android') return (
    <AndroidApprovalCard
      icon={<FilesPermissionIcon item={item} live={!expired} size={20} />}
      title="Pulpo Agent wants to look through your Files"
      details={[`It asked to look in ${place}, beyond the items mentioned in this chat. Changes to items you didn’t mention still wait for your review.`]}
      expiresAt={Date.parse(item.expires_at)}
      expired={expired}
      pending={pending}
      allow={{ decision: 'allow_chat', label: 'Allow for this chat' }}
      deny={{ decision: 'deny', label: 'Deny' }}
      extra={{ decision: 'allow_always', label: 'Always allow reading Files', accessibilityLabel: 'Always allow reading Files. Stops asking in every chat. You can change this in Settings.' }}
      onAnswer={answer}
    />
  );
  return (
    <View style={styles.filesPermission}>
      <View style={styles.workRow}>
        <FolderSearch color={COLORS.muted} size={14} />
        <Text accessibilityRole="header" style={styles.workRowTitle}>Pulpo Agent wants to look through your Files</Text>
      </View>
      <Text style={styles.filesPermissionDetail}>
        {`It asked to look in ${place}, beyond the items mentioned in this chat. Changes to items you didn’t mention still wait for your review.`}
      </Text>
      <View style={styles.costLimitActions}>
        <AppPressable accessibilityRole="button" disabled={Boolean(pending)} onPress={() => answer('deny')} style={({ pressed }) => [styles.costLimitButton, pressed && styles.navRowPressed]}>
          <Text style={styles.continueButtonText}>{pending === 'deny' ? 'Denying…' : 'Deny'}</Text>
        </AppPressable>
        <AppPressable accessibilityRole="button" disabled={Boolean(pending)} onPress={() => answer('allow_chat')} style={({ pressed }) => [styles.costLimitButton, pressed && styles.navRowPressed]}>
          <Text style={styles.continueButtonText}>{pending === 'allow_chat' ? 'Allowing…' : 'Allow for this chat'}</Text>
        </AppPressable>
      </View>
      <AppPressable accessibilityRole="button" accessibilityHint="Stops asking in every chat. You can change this in Settings." disabled={Boolean(pending)} onPress={() => answer('allow_always')} style={({ pressed }) => [styles.continueButton, pressed && styles.navRowPressed]}>
        <Text style={styles.continueButtonText}>{pending === 'allow_always' ? 'Allowing…' : 'Always allow reading Files'}</Text>
      </AppPressable>
    </View>
  );
}

/**
 * A reply asking to run a phone tool set to “Ask first” in Settings. The reply waits for the answer
 * (or until the request expires); allowing it also lets this phone run the tool (features/phone-tools).
 */
function PhoneConfirmationPrompt({ responseId, item, expired }: { responseId: string; item: PhoneConfirmationItem; expired: boolean }) {
  const { styles } = useChatStyles();
  const [pending, setPending] = useState<PhoneConfirmationDecision | null>(null);
  const answer = (decision: PhoneConfirmationDecision) => {
    if (pending) return;
    setPending(decision);
    Haptics.selectionAsync();
    void answerPhoneConfirmation(responseId, item.id, decision).catch((error) => {
      setPending(null);
      showAlert(PROMPT_ANSWER_FAILURE, error instanceof Error ? error.message : undefined);
    });
  };
  if (Platform.OS === 'android') return (
    <AndroidApprovalCard
      icon={<PhoneConfirmationIcon item={item} size={20} />}
      title={item.summary}
      details={(item.details ?? []).map((detail) => `${detail.label}: ${detail.value}`)}
      expiresAt={Date.parse(item.expires_at)}
      expired={expired}
      pending={pending}
      allow={{ decision: 'allow', label: 'Allow' }}
      deny={{ decision: 'deny', label: 'Deny' }}
      onAnswer={answer}
    />
  );
  return (
    <View style={styles.filesPermission}>
      <View style={styles.workRow}>
        <PhoneConfirmationIcon item={item} size={14} />
        <Text accessibilityRole="header" style={styles.workRowTitle}>{item.summary}</Text>
      </View>
      {item.details?.map((detail, index) => (
        <Text key={`${detail.label}:${index}`} style={styles.filesPermissionDetail}>{`${detail.label}: ${detail.value}`}</Text>
      ))}
      <View style={styles.costLimitActions}>
        <AppPressable accessibilityRole="button" disabled={Boolean(pending)} onPress={() => answer('deny')} style={({ pressed }) => [styles.costLimitButton, pressed && styles.navRowPressed]}>
          <Text style={styles.continueButtonText}>{pending === 'deny' ? 'Denying…' : 'Deny'}</Text>
        </AppPressable>
        <AppPressable accessibilityRole="button" disabled={Boolean(pending)} onPress={() => answer('allow')} style={({ pressed }) => [styles.costLimitButton, pressed && styles.navRowPressed]}>
          <Text style={styles.continueButtonText}>{pending === 'allow' ? 'Allowing…' : 'Allow'}</Text>
        </AppPressable>
      </View>
    </View>
  );
}

const KNOWN_OUTPUT_ITEM_TYPES = new Set([
  'message',
  'reasoning',
  'pulpo_tool',
  'pulpo_workspace',
  'pulpo_attachment',
  'pulpo_compaction',
  'pulpo_recall',
  'pulpo_cost_limit',
  'pulpo_files_permission',
  'pulpo_phone_confirmation',
  'pulpo_file_changes',
  'pulpo_computer_changes',
]);

const EMPTY_EXTRA_OUTPUT: ReadonlyArray<Record<string, unknown>> = [];

const ExtraOutputRow = memo(function ExtraOutputRow({ item }: { item: Record<string, unknown> }) {
  const { styles, COLORS } = useChatStyles();
  const [open, setOpen] = useState(false);
  const title = outputItemTitle(item);
  const details = useMemo(() => (open ? JSON.stringify(item, null, 2).slice(0, 4000) : null), [item, open]);
  return (
    <View style={styles.otherOutput}>
      <AppPressable
        accessibilityLabel={title}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
        style={styles.workToolTrigger}
        unstable_pressDelay={SCROLL_PRESS_DELAY}
      >
        <Icon name="doc.text.magnifyingglass" size={13} color={COLORS.muted} />
        <Text numberOfLines={1} style={styles.workRowTitle}>{title}</Text>
        <Icon name={open ? 'chevron.down' : 'chevron.right'} size={10} color={COLORS.dim} weight="semibold" />
      </AppPressable>
      {open && details ? (
        <UprightScrollRelay>
          <ScrollView nestedScrollEnabled style={styles.workDetailScroller}>
            <Text selectable style={styles.workDetail}>{details}</Text>
          </ScrollView>
        </UprightScrollRelay>
      ) : null}
    </View>
  );
});

function otherOutputItems(outputItems?: unknown[]): Array<Record<string, unknown>> {
  return (outputItems ?? []).filter((item): item is Record<string, unknown> => {
    const type = (item as { type?: unknown }).type;
    return typeof type === 'string' && !KNOWN_OUTPUT_ITEM_TYPES.has(type);
  });
}

function outputItemTitle(item: Record<string, unknown>): string {
  const type = String(item.type ?? 'output').replaceAll('_', ' ');
  return type.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

const getUnavailableModel = createUnavailableModelCache<Model>((unavailableModelId) => ({
  ...UNAVAILABLE_MODEL,
  id: unavailableModelId,
  name: unavailableModelId,
  lab: 'Model',
  detail: 'No longer available in this instance',
  agentEnabled: false,
}));

function responseModel(message: Message, models: Model[], fallback: Model, modelsById?: ReadonlyMap<string, Model>): Model {
  const modelId = message.modelId ?? message.chatModelId;
  if (!modelId) return fallback;
  return resolveDisplayModel(models, modelId, getUnavailableModel, modelsById);
}

function BranchControls({ branches, activeIndex, onActivate, disabled = false }: {
  branches: ResponseBranch[];
  activeIndex: number;
  onActivate: (branchId: string) => Promise<void>;
  disabled?: boolean;
}) {
  const { styles } = useChatStyles();
  const activate = useCallback((index: number) => {
    const branch = branches[index];
    if (!branch) return;
    void onActivate(branch.id).catch((error) => {
      showAlert('Couldn’t switch version', error instanceof Error ? error.message : 'The current version was kept.');
    });
  }, [branches, onActivate]);
  return (
    <View style={styles.branchControls}>
      <IconAction disabled={disabled || activeIndex <= 0} icon="chevron.left" label="Previous version" onPress={() => activate(activeIndex - 1)} />
      <Text accessibilityLabel={`Version ${activeIndex + 1} of ${branches.length}`} style={styles.branchLabel}>{`${activeIndex + 1} / ${branches.length}`}</Text>
      <IconAction disabled={disabled || activeIndex >= branches.length - 1} icon="chevron.right" label="Next version" onPress={() => activate(activeIndex + 1)} />
    </View>
  );
}

function AssistantFrame({ children, model, sideRail, time, spokenTime = time, headerActions }: {
  children: ReactNode;
  model: Model;
  sideRail: boolean;
  time: string;
  spokenTime?: string;
  /** The message's actions, offered to screen readers on the header that starts each response. */
  headerActions?: Pick<ComponentProps<typeof View>, 'accessibilityActions' | 'onAccessibilityAction'>;
}) {
  const { styles } = useChatStyles();
  return (
    <View style={styles.assistantFrame}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.assistantMark, !sideRail && styles.assistantMarkCompact]}>
        <ModelMark model={model} size={28} />
      </View>
      <View style={[styles.assistantBody, sideRail && styles.assistantBodySideRail]}>
        <View
          accessible
          accessibilityLabel={`${model.name}, ${spokenTime}`}
          accessibilityRole="header"
          {...headerActions}
          style={[styles.assistantHeader, !sideRail && styles.assistantHeaderCompact]}
        >
          <Text numberOfLines={1} style={styles.assistantName}>{model.name}</Text>
          <Text style={styles.messageTime}>{time}</Text>
        </View>
        {children}
      </View>
    </View>
  );
}

/**
 * A failed response's error with Continue (when saved agent progress exists) or Try again, plus
 * View Usage when a plan's usage limit stopped it, and Claim when the signup promo would let it
 * continue (only where the app shows credits), which continues or retries once the credits are in.
 */
function ResponseErrorNotice({ message, onRetry, onContinue }: { message: Message; onRetry: (message: Message) => void; onContinue?: (message: Message) => void }) {
  const { styles, COLORS } = useChatStyles();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const credits = useCreditsAvailable();
  const limited = isUsageLimitMessage(message.error);
  const errorText = limited && message.error ? usageLimitNoticeText(message.error, credits) : message.error;
  const resumable = Boolean(message.canContinue && onContinue);
  return <View style={styles.responseError}>
    <Icon name="exclamationmark.triangle" size={15} color={COLORS.critical} />
    <View style={styles.responseErrorBody}>
      <Text accessibilityLabel={`Response failed: ${errorText ?? ''}`} style={styles.responseErrorMessage}>{errorText}</Text>
      <View style={styles.responseErrorActions}>
        {resumable ? <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onContinue!(message)}>
          <Text style={styles.tryAgainText}>Continue</Text>
        </AppPressable> : null}
        {limited ? <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => { Keyboard.dismiss(); navigation.navigate('SettingsDetail', { section: 'usage' }); }}>
          <Text style={styles.tryAgainText}>View Usage</Text>
        </AppPressable> : null}
        {credits && isOutOfUsageMessage(message.error) ? <SignupPromoChatAction style={styles.textButton} textStyle={styles.tryAgainText} hitSlop={TEXT_BUTTON_HIT_SLOP} onClaimed={() => (resumable ? onContinue!(message) : onRetry(message))} /> : null}
        <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onRetry(message)}><Text style={styles.tryAgainText}>{resumable ? 'Start over' : 'Try again'}</Text></AppPressable>
      </View>
    </View>
  </View>;
}

/**
 * Low-balance / daily-limit warning shown below a completed response when a billable tool (such as
 * image generation) couldn't run. Only offers Add Credits / promo claim where `useCreditsAvailable` allows.
 */
function ToolUsageLimitNotice({ failure, message, onRetry }: { failure: ToolUsageLimitFailure; message: Message; onRetry: (message: Message) => void }) {
  const { styles, COLORS } = useChatStyles();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const credits = useCreditsAvailable();
  const webBilling = useOpenWebBilling();
  const text = toolUsageLimitNoticeText(failure, credits);
  const canAddCredits = credits && failure.code === 'insufficient_balance';
  return <View style={styles.responseWarning}>
    <Icon name="exclamationmark.triangle" size={15} color={COLORS.warning} />
    <View style={styles.responseErrorBody}>
      <Text style={styles.responseWarningMessage}>{text}</Text>
      <View style={styles.responseErrorActions}>
        {canAddCredits ? <AppPressable
          accessibilityRole="button"
          accessibilityState={{ disabled: webBilling.opening !== null, busy: webBilling.opening === 'topup' }}
          disabled={webBilling.opening !== null}
          hitSlop={TEXT_BUTTON_HIT_SLOP}
          style={styles.textButton}
          onPress={() => { Keyboard.dismiss(); void webBilling.open({ addCredits: true }); }}
        >
          <Text style={styles.responseWarningActionText}>{webBilling.opening === 'topup' ? 'Opening…' : 'Add Credits'}</Text>
        </AppPressable> : null}
        {canAddCredits ? <SignupPromoChatAction style={styles.textButton} textStyle={styles.responseWarningActionText} hitSlop={TEXT_BUTTON_HIT_SLOP} onClaimed={() => onRetry(message)} /> : null}
        <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => { Keyboard.dismiss(); navigation.navigate('SettingsDetail', { section: 'usage' }); }}>
          <Text style={styles.responseWarningActionText}>View Usage</Text>
        </AppPressable>
        <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onRetry(message)}>
          <Text style={styles.responseWarningActionText}>Try again</Text>
        </AppPressable>
      </View>
    </View>
  </View>;
}

const MessageRow = memo(function MessageRow({
  message,
  model,
  onEdit,
  onPreviewFile,
  onPreviewImages,
  onRegenerate,
  onContinue,
  onActivateBranch,
  onOpenChat,
  onStop,
  sideRail = false,
  editingLocked = false,
}: {
  message: Message;
  model: Model;
  onEdit: (message: Message, content: string) => void;
  onPreviewFile: (attachment: Attachment) => void;
  onPreviewImages: (attachments: Attachment[], selected: Attachment, origin?: AttachmentImageTransitionOrigin) => void;
  onRegenerate: (message: Message) => void;
  onContinue?: (message: Message) => void;
  onActivateBranch: (message: Message, branchId: string) => Promise<void>;
  onOpenChat: (chatId: string) => void;
  onStop: () => void;
  sideRail?: boolean;
  editingLocked?: boolean;
}) {
  const { styles, COLORS } = useChatStyles();
  const { showReasoning } = useAppPreferences();
  const showResponseCost = usePrototypeStore((state) => state.preferences.showResponseCost);
  // A user message's last paragraph of links to Files items shows as cards beside its attachments.
  const sent = useMemo(() => sentMessageParts(message.role, message.text), [message.role, message.text]);
  const menu = useMessageMenu({ message, onEdit, onRegenerate });
  const headerActions = messageAccessibilityActions(message, menu, !menu.refusedResponse && (message.role === 'user'
    ? message.text.length > 0
    : Boolean(message.text || message.error || message.outputItems?.length || message.status === 'stopped')));
  // Token counts only accompany answer text, but a settled cost shows even when a reply stopped or failed
  // before writing any, as on web. Android shows token counts only with costs, under the action row.
  const metaLabel = message.role === 'assistant' ? responseMetaLabel(message.text ? message.meta : undefined, message.costMicros, showResponseCost, Platform.OS !== 'android' || showResponseCost) : undefined;
  const branches = message.branches ?? [];
  const branchIndex = message.activeBranch ?? 0;
  const [capacityPending, setCapacityPending] = useState(false);
  const [streamingFallbackDurationMs, setStreamingFallbackDurationMs] = useState<number>();
  const streaming = message.status === 'streaming' || message.status === 'queued';
  const responseStartedAt = useMemo(() => message.requestReceivedAt ? Date.parse(message.requestReceivedAt) : message.createdAt ?? Date.now(), [message.createdAt, message.requestReceivedAt]);
  const extraOutput = useMemo(() => {
    if (!showReasoning || !message.outputItems?.length) return EMPTY_EXTRA_OUTPUT;
    const extras = otherOutputItems(message.outputItems);
    return extras.length ? extras : EMPTY_EXTRA_OUTPUT;
  }, [message.outputItems, showReasoning]);
  // A reply's Files changes are reviewed under it once it finished (see FileChangesCard).
  const filesNamespace = useFilesNamespace();
  const filesEnabled = useFilesEnabled();
  const sources = useMemo(() => responseWebSources(message.outputItems), [message.outputItems]);
  const previewCitation = useCallback((url: string) => {
    const source = sources.get(citationKey(url));
    if (!source) return false;
    const label = source.kind === 'page' ? 'Fetched page' : 'Search snippet';
    const details = [new URL(source.url).hostname, label, source.date, 'Retrieved ' + new Date(source.retrievedAt).toLocaleDateString()];
    const summary = [details.filter(Boolean).join(' · '), source.excerpt].filter(Boolean).join('\n\n');
    if (Platform.OS === 'android') {
      // A Material dialog whose source opens in a Custom Tab, like any link in a reply.
      const target = markdownLinkTarget(url);
      showAlert(source.title, summary, target.kind === 'web' ? [
        { text: 'Close', style: 'cancel' },
        { text: 'Copy link', onPress: () => { void copyWithConfirmation(target.url, 'Link copied'); } },
        { text: 'Open link', onPress: () => openMarkdownLink(target) },
      ] : [{ text: 'Close', style: 'cancel' }], { cancelable: true });
      return true;
    }
    Alert.alert(source.title, summary, [
      { text: 'Close', style: 'cancel' },
      { text: 'Open source', onPress: () => void Linking.openURL(url).catch(() => Alert.alert('Could not open source')) },
    ]);
    return true;
  }, [sources]);
  const costLimit = useMemo(() => findCostLimitItem(message.outputItems), [message.outputItems]);
  const toolUsageLimit = useMemo(() => !message.error ? findToolUsageLimitFailure(message.outputItems) : undefined, [message.error, message.outputItems]);
  const [costLimitPending, setCostLimitPending] = useState(false);
  const costLimitKey = costLimit ? `${costLimit.limit_micros}:${costLimit.status}` : undefined;
  useEffect(() => setCostLimitPending(false), [costLimitKey]);
  // An Agent reply waiting to look through the user's Files asks under the reply until it expires.
  // Android keeps an unanswered request's prompt in place as expired for as long as the reply runs.
  const filesPermission = useMemo(() => Platform.OS === 'android'
    ? promptedFilesPermission(message.outputItems, streaming)
    : pendingFilesPermission(message.outputItems, streaming), [message.outputItems, streaming]);
  const filesPermissionExpired = useDeadlineReached(filesPermission ? Date.parse(filesPermission.expires_at) : undefined, Boolean(filesPermission))
    || filesPermission?.status === 'expired';
  const phoneConfirmation = useMemo(() => Platform.OS === 'android'
    ? promptedPhoneConfirmation(message.outputItems, streaming)
    : pendingPhoneConfirmation(message.outputItems, streaming), [message.outputItems, streaming]);
  const phoneConfirmationExpired = useDeadlineReached(phoneConfirmation ? Date.parse(phoneConfirmation.expires_at) : undefined, Boolean(phoneConfirmation))
    || phoneConfirmation?.status === 'expired';
  const capacityWorkspace = useMemo(() => (message.outputItems ?? []).find((item) => (
    (item as { type?: string }).type === 'pulpo_workspace'
  )) as { state?: string; startedAt?: string; continueWithoutAgentAvailableAt?: string } | undefined, [message.outputItems]);
  const continueWithoutAgentAvailableAt = capacityWorkspace
    ? workspaceContinueWithoutAgentAvailableAtMs(capacityWorkspace)
    : undefined;
  const canContinueWithoutAgent = useDeadlineReached(
    continueWithoutAgentAvailableAt,
    streaming && capacityWorkspace?.state === 'waiting',
  );
  const responseTimeline = useMemo((): TimelineSegment[] => {
    if (message.role !== 'assistant') return [];
    if (message.outputItems?.length) return buildMessageTimeline(message.outputItems, showReasoning);
    return buildLegacyMessageTimeline({
      reasoning: message.reasoning,
      text: message.text,
      streaming,
      showReasoning,
      reasoningDurationMs: message.thinkSeconds === undefined ? undefined : message.thinkSeconds * 1000,
    });
  }, [message.outputItems, message.reasoning, message.role, message.text, message.thinkSeconds, showReasoning, streaming]);
  // Interim replies stay inline while streaming, then fold into the work before the final reply.
  const timeline: TimelineSegment[] = useMemo(
    () => streaming ? responseTimeline : collapseIntermediateReplies(responseTimeline),
    [responseTimeline, streaming],
  );
  const collapsedWork = timeline !== responseTimeline ? timeline[0] : undefined;
  // Android: folding keeps the work block's and the final reply's keys, so finishing remounts neither.
  const segmentKeys = useMemo(
    () => timelineSegmentKeys(Platform.OS === 'android' ? responseTimeline : timeline, timeline),
    [responseTimeline, timeline],
  );
  // Android selects a reply's text and work in place, so the actions their long press offered sit in a
  // row under the reply once it finished.
  const showActionRow = Platform.OS === 'android' && message.role === 'assistant' && !streaming && timeline.length > 0;
  const initialActivity = initialActivityTiming(timeline);
  const initialDurationMs = collapsedWork?.kind === 'activity'
    ? collapsedWorkDurationMs(collapsedWork.steps, {
      requestReceivedAt: message.requestReceivedAt,
      initialDurationMs: message.initialResponseDurationMs,
    })
    : message.initialResponseDurationMs;
  const activitySegments = timeline.filter((segment) => segment.kind === 'activity');
  // The owner can watch the cloud workspace a reply worked on with the app tools. The button sits
  // under the work that shows those steps, or under the reply when the work is hidden.
  const workspaceScreen = usePrototypeStore((state) => state.workspaceScreen);
  const screenChatId = message.role === 'assistant' && workspaceScreen && message.chatId && usedWorkspaceScreen(message.outputItems)
    ? message.chatId
    : null;
  const screenActivityIndex = screenChatId
    ? timeline.reduce((found, segment, index) => segment.kind === 'activity' && activityUsesApps(segment.steps) ? index : found, -1)
    : -1;
  const firstTextTimelineIndex = timeline.findIndex((segment) => segment.kind === 'text');
  const lastActivityTimelineIndex = timeline.reduce(
    (lastIndex, segment, index) => segment.kind === 'activity' ? index : lastIndex,
    -1,
  );
  const lastActivitySegment = timeline[lastActivityTimelineIndex];
  const hasTextAfterLastActivity = timeline
    .slice(lastActivityTimelineIndex + 1)
    .some((segment) => segment.kind === 'text');
  const activityFinishedDuringStream = streaming
    && activitySegments.length === 1
    && lastActivitySegment?.kind === 'activity'
    && hasTextAfterLastActivity;

  useEffect(() => {
    if (!streaming) return;
    if (!activityFinishedDuringStream) {
      setStreamingFallbackDurationMs(undefined);
      return;
    }
    setStreamingFallbackDurationMs((duration) => (
      duration ?? Math.max(0, Date.now() - responseStartedAt)
    ));
  }, [activityFinishedDuringStream, responseStartedAt, streaming]);
  // Starts each sent message for screen readers, which also find its actions here. Android puts it
  // first and under the whole message, so TalkBack reads it before any attachments, outlines the
  // message with it, and finds it on touch wherever the bubble's text and attachments are not.
  const userHeader = message.role === 'user'
    ? <View accessible accessibilityLabel="You" accessibilityRole="header" {...headerActions} style={styles.userMessageHeader} />
    : null;
  return (
    <View style={message.role === 'user' ? styles.userRow : styles.assistantRow}>
      {message.role === 'user' ? (
        <View style={styles.userMessageContent}>
          {Platform.OS === 'android' ? userHeader : null}
          {(message.attachments?.length ?? 0) > 0 ? (
            <SentAttachmentWindow attachments={message.attachments ?? []} after={sent.references.length ? <SentFileReferences references={sent.references} /> : null}>{(visible) => <>
              {visible.map((attachment) => (
                <SentAttachmentContextMenu
                  attachment={attachment}
                  key={attachment.id}
                  message={message}
                  onEdit={onEdit}
                  onOpen={() => attachment.kind === 'image' ? onPreviewImages(message.attachments ?? [], attachment) : onPreviewFile(attachment)}
                  onRegenerate={onRegenerate}
                >
                  <SentAttachmentPreview
                    attachment={attachment}
                    group={message.attachments ?? []}
                    onPreviewFile={onPreviewFile}
                    onPreviewImages={onPreviewImages}
                  />
                </SentAttachmentContextMenu>
              ))}
            </>}</SentAttachmentWindow>
          ) : sent.references.length > 0 ? (
            // With no attachments or text, the cards carry the message's long-press actions.
            sent.text ? <View style={styles.sentAttachments}><SentFileReferences references={sent.references} /></View> : (
              <MessageContextMenu message={message} model={model} menu={menu}>
                <View style={[styles.userMessageContextContent, styles.sentAttachments]}><SentFileReferences references={sent.references} /></View>
              </MessageContextMenu>
            )
          ) : null}
          {Platform.OS === 'android' ? null : userHeader}
          {sent.text.length > 0 && <UserMessageText message={message} model={model} menu={menu} text={sent.text} />}
        </View>
      ) : (
        <AssistantFrame model={model} sideRail={sideRail} time={timeAgo(message.createdAt ?? Date.now())} spokenTime={spokenTimeAgo(message.createdAt ?? Date.now())} headerActions={headerActions}>
            {timeline.length ? (
              <AssistantTimelineMenu message={message} model={model} menu={menu}>
                <View style={styles.assistantContent}>
                  {timeline.map((segment, index) => {
                    if (segment.kind === 'activity') {
                      const active = streaming && timelineActivityIsActive(timeline, index, streaming);
                      const initial = index === initialActivity.index && initialDurationMs !== undefined;
                      const segmentDurationMs = activityDurationMs(segment.steps);
                      const useResponseDurationFallback = activitySegments.length === 1
                        && index === lastActivityTimelineIndex
                        && (!streaming || activityFinishedDuringStream);
                      const resolvedDurationMs = initial
                        ? initialDurationMs
                        : segmentDurationMs ?? (useResponseDurationFallback
                          ? streamingFallbackDurationMs ?? message.latencyMs
                          : undefined);
                      return <Fragment key={segmentKeys[index]}>
                        <WorkBlock
                          active={active}
                          initialWork={initial ? collapsedWork !== undefined || initialActivity.worked : undefined}
                          durationMs={resolvedDurationMs}
                          elapsedStartTs={useResponseDurationFallback && resolvedDurationMs === undefined ? responseStartedAt : undefined}
                          steps={segment.steps}
                          onOpenChat={onOpenChat}
                        />
                        {screenChatId && index === screenActivityIndex ? <OpenScreenButton chatId={screenChatId} /> : null}
                      </Fragment>;
                    }
                    return <AssistantMarkdown onLinkPress={sources.size ? previewCitation : undefined}
                      containerStyle={styles.assistantMarkdown}
                      key={segmentKeys[index]}
                      streaming={streaming && !timeline.slice(index + 1).some((item) => item.kind === 'text')}
                      tightenLeadingHeading={index === firstTextTimelineIndex}
                    >{segment.text}</AssistantMarkdown>;
                  })}
                </View>
              </AssistantTimelineMenu>
            ) : message.error ? (
              <MessageContextMenu message={message} model={model} menu={menu}>
                <ResponseErrorNotice message={message} onRetry={onRegenerate} onContinue={onContinue} />
              </MessageContextMenu>
            ) : streaming ? <ResponsePendingIndicator /> : null}
            {screenChatId && screenActivityIndex < 0 ? <OpenScreenButton chatId={screenChatId} /> : null}
            {extraOutput.map((item, index) => (
              <ExtraOutputRow key={`${String(item.type)}:${index}`} item={item} />
            ))}
            {message.attachments && message.attachments.length > 0 && (
              <SentAttachmentWindow attachments={message.attachments} assistant>{(visible) => <>
                {visible.map((attachment) => (
                  <SentAttachmentContextMenu
                  attachment={attachment}
                  key={attachment.id}
                  message={message}
                  onEdit={onEdit}
                  onOpen={() => attachment.kind === 'image' ? onPreviewImages(message.attachments ?? [], attachment) : onPreviewFile(attachment)}
                  onRegenerate={onRegenerate}
                >
                    <SentAttachmentPreview
                      attachment={attachment}
                      group={message.attachments ?? []}
                      onPreviewFile={onPreviewFile}
                      onPreviewImages={onPreviewImages}
                    />
                  </SentAttachmentContextMenu>
                ))}
              </>}</SentAttachmentWindow>
            )}
            {filesNamespace && filesEnabled && !streaming && fileChangesItem(message.outputItems) ? (
              <FileChangesCard namespace={filesNamespace} responseId={message.id} />
            ) : null}
            {costLimit?.status === 'awaiting_confirmation' && streaming && !timeline.some((segment) => segment.kind === 'activity' && segment.steps.some((step) => step.kind === 'cost_limit')) && <View style={styles.workRow}><Pause color={COLORS.muted} size={13} /><Text style={styles.workRowTitle}>{costLimitLabel(costLimit, true)}</Text></View>}
            {costLimit?.status === 'awaiting_confirmation' && streaming && (
              <View style={styles.costLimitActions}>
                <AppPressable accessibilityRole="button" onPress={onStop} style={({ pressed }) => [styles.costLimitButton, pressed && styles.navRowPressed]}>
                  <Text style={styles.continueButtonText}>Cancel generation</Text>
                </AppPressable>
                <AppPressable
                  accessibilityRole="button"
                  disabled={costLimitPending}
                  onPress={() => {
                    setCostLimitPending(true);
                    void continuePastCostLimit(message.id).catch((error) => {
                      setCostLimitPending(false);
                      showAlert('Couldn’t continue', error instanceof Error ? error.message : undefined);
                    });
                  }}
                  style={({ pressed }) => [styles.costLimitButton, pressed && styles.navRowPressed]}
                >
                  <Text style={styles.continueButtonText}>{costLimitPending ? 'Continuing…' : 'Continue'}</Text>
                </AppPressable>
              </View>
            )}
            {filesPermission && (Platform.OS === 'android' || !filesPermissionExpired) ? <FilesPermissionPrompt key={filesPermission.id} responseId={message.id} item={filesPermission} expired={filesPermissionExpired} /> : null}
            {phoneConfirmation && (Platform.OS === 'android' || !phoneConfirmationExpired) ? <PhoneConfirmationPrompt key={phoneConfirmation.id} responseId={message.id} item={phoneConfirmation} expired={phoneConfirmationExpired} /> : null}
            {message.error && timeline.length > 0 && <ResponseErrorNotice message={message} onRetry={onRegenerate} onContinue={onContinue} />}
            {!streaming && !message.error && toolUsageLimit ? <ToolUsageLimitNotice failure={toolUsageLimit} message={message} onRetry={onRegenerate} /> : null}
            {!message.error && message.status === 'stopped' && (
              <MessageContextMenu message={message} model={model} menu={menu}>
                {message.canContinue && onContinue ? (
                  <View style={styles.responseError}>
                    <Icon name="stop.circle" size={15} color={COLORS.muted} />
                    <View style={styles.responseErrorBody}>
                      <Text style={styles.responseErrorMessage}>Response stopped before completion.</Text>
                      <View style={styles.responseErrorActions}>
                        <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onContinue(message)}>
                          <Text style={styles.tryAgainText}>Continue</Text>
                        </AppPressable>
                        <AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onRegenerate(message)}>
                          <Text style={styles.tryAgainText}>Start over</Text>
                        </AppPressable>
                      </View>
                    </View>
                  </View>
                ) : (
                  <View style={styles.responseError}><Icon name="stop.circle" size={15} color={COLORS.muted} /><Text style={styles.responseErrorText}>Response stopped before completion.</Text><AppPressable accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => onRegenerate(message)}><Text style={styles.tryAgainText}>Try again</Text></AppPressable></View>
                )}
              </MessageContextMenu>
            )}
            {message.agentMode && streaming && capacityWorkspace?.state === 'waiting' && canContinueWithoutAgent && (
              <AppPressable
                accessibilityRole="button"
                disabled={capacityPending}
                onPress={() => {
                  setCapacityPending(true);
                  void continueWithoutAgent(message.id)
                    .catch((error) => showAlert('Couldn’t continue', error instanceof Error ? error.message : undefined))
                    .finally(() => setCapacityPending(false));
                }}
                style={({ pressed }) => [styles.continueButton, pressed && styles.navRowPressed]}
              >
                <Text style={styles.continueButtonText}>{capacityPending ? 'Continuing…' : 'Continue without agent tools'}</Text>
              </AppPressable>
            )}
            {showActionRow
              ? <MessageActionRow message={message} meta={metaLabel} menu={menu} />
              : metaLabel && <Text style={styles.messageMeta}>{metaLabel}</Text>}
        </AssistantFrame>
      )}
      {branches.length > 1 && message.chatId ? (
        <BranchControls activeIndex={branchIndex} branches={branches} disabled={editingLocked} onActivate={(branchId) => onActivateBranch(message, branchId)} />
      ) : null}
    </View>
  );
});

function useModelMenu(models: Model[]) {
  const [requestedSection, setSection] = useState(FAVORITES_SECTION);
  const favoriteIds = usePreferencesStore((state) => state.favoriteModelIds);
  const providerOrder = usePreferencesStore((state) => state.providerOrder);
  const menu = useMemo(() => resolveModelMenu(models, favoriteIds, providerOrder, requestedSection), [models, favoriteIds, providerOrder, requestedSection]);
  useEffect(() => { if (menu.section !== requestedSection) setSection(menu.section); }, [menu.section, requestedSection]);
  return { ...menu, setSection };
}

const AndroidModelMenu = memo(function AndroidModelMenu({ model, models, onSelectModel }: { model: Model; models: Model[]; onSelectModel: (model: Model) => void }) {
  const { sections, section, sectionLabel, visibleModels, setSection } = useModelMenu(models);
  const [searching, setSearching] = useState(false);
  const favoriteIds = usePreferencesStore((state) => state.favoriteModelIds);
  const providerOrder = usePreferencesStore((state) => state.providerOrder);
  const toggleFavoriteModel = usePrototypeStore((state) => state.toggleFavoriteModel);
  const catalogStatus = usePrototypeStore((state) => state.modelCatalogStatus);
  const queryClient = useQueryClient();
  // One action per model: rebuilt only when the catalog, section or selection changes.
  const menuSections = useMemo(() => [{
    id: 'search', actions: [{ id: 'search', label: 'Search models', icon: 'magnifyingglass', onPress: () => setSearching(true) }],
  }, {
    id: 'models', title: sectionLabel,
    actions: visibleModels.length ? visibleModels.map((option) => ({ id: option.id, label: option.name, image: option.menuIcon ?? option.icon, selected: option.id === model.id, onPress: () => onSelectModel(option) }))
      : [{ id: 'empty', label: 'No favorite models', detail: 'Star models in Search models to add them here.', disabled: true, onPress: () => {} }],
  }], [model.id, onSelectModel, sectionLabel, visibleModels]);
  const labActions = useMemo(() => [{
    label: 'Labs', icon: 'science', onPress: () => {}, submenu: { title: 'Labs', actions: sections.map((candidate) => {
      const labModel = candidate.id === FAVORITES_SECTION ? undefined : models.find((option) => option.providerGroupId === candidate.id);
      return { id: candidate.id, label: candidate.label, image: labModel ? labModel.labIcon ?? labModel.icon : undefined, icon: labModel ? undefined : 'star', selected: candidate.id === section, keepOpen: true, onPress: () => { setSection(candidate.id); Haptics.selectionAsync(); } };
    }) },
  }], [models, section, sections, setSection]);
  const handleSearchSelect = useCallback((option: Model) => {
    setSearching(false);
    onSelectModel(option);
  }, [onSelectModel]);
  const handleSearchToggleFavorite = useCallback((option: Model) => {
    const isFavorite = usePreferencesStore.getState().favoriteModelIds.includes(option.id);
    void Haptics.performAndroidHapticsAsync(isFavorite ? Haptics.AndroidHaptics.Toggle_Off : Haptics.AndroidHaptics.Toggle_On);
    toggleFavoriteModel(option.id);
  }, [toggleFavoriteModel]);
  const handleSearchClose = useCallback(() => setSearching(false), []);
  if (!models.length) {
    const status: MaterialAction = catalogStatus === 'error'
      ? { id: 'retry', label: 'Retry', detail: 'Couldn’t load models', icon: 'arrow.clockwise', onPress: () => { void refetchModelCatalog(queryClient); } }
      : catalogStatus === 'ready'
        ? { id: 'empty', label: 'No models available', detail: 'Ask an administrator to enable a model.', disabled: true, onPress: () => {} }
        : { id: 'loading', label: 'Loading models…', icon: 'hourglass', disabled: true, onPress: () => {} };
    return <MaterialMenu centered label={`Model, ${model.name}`} text={model.name} image={model.icon} icon="chevron.down" actions={[status]} />;
  }
  return <>
    <MaterialMenu centered label={`Model, ${model.name}`} text={model.name} image={model.icon} icon="chevron.down" sections={menuSections} actions={labActions} />
    {searching ? <ModelSearchSheet
      models={models}
      selectedId={model.id}
      favoriteIds={favoriteIds}
      providerOrder={providerOrder}
      onSelect={handleSearchSelect}
      onToggleFavorite={handleSearchToggleFavorite}
      onClose={handleSearchClose}
    /> : null}
  </>;
});

const NativeModelMenu = memo(function NativeModelMenu({ model, models, onSelectModel, tinted = false }: { model: Model; models: Model[]; onSelectModel: (model: Model) => void; tinted?: boolean }) {
  const { styles } = useChatStyles();
  const colorScheme = useColorScheme();
  const foreground = colorScheme === 'dark' ? '#f2f2f7' : '#1c1c1e';
  const [labsMenuRevision, setLabsMenuRevision] = useState(0);
  const { sections: modelSections, sectionLabel, visibleModels, setSection } = useModelMenu(models);

  return (
    <SwiftUIHost key={tinted ? 'tinted' : 'default'} ignoreSafeArea="all" matchContents style={styles.modelMenuHost}>
      <SwiftUIMenu
        label={(
          <SwiftUILabel
            title={model.name}
            modifiers={[lineLimit(1), minimumScaleFactor(0.5), frame({ maxWidth: 170, maxHeight: 28 })]}
            icon={(
              <SwiftUIImage
                uiImage={Image.resolveAssetSource(model.icon).uri}
                modifiers={[
                  resizable(),
                  frame({ width: 22, height: 22 }),
                ]}
              />
            )}
          />
        )}
        modifiers={[
          buttonBorderShape('capsule'),
          controlSize('regular'),
          ...(tinted ? [tint('rgba(175,82,222,0.22)'), foregroundStyle(foreground)] : []),
          swiftUIAccessibilityLabel(`Model, ${model.name}`),
          // Voice Control: "Tap Model" works as well as the full label.
          swiftUIAccessibilityInputLabels(['Model', model.name]),
          swiftUIAccessibilityHint('Opens models and lab sections'),
          ...glassButtonStyle(tinted ? 'glassProminent' : 'glass'),
          // The header keeps the name to one scaled-down line; touch and hold shows it full size.
          largeContentViewer(model.name),
        ]}
      >
        <SwiftUISection key="models" title={sectionLabel}>
          {visibleModels.map((candidate) => (
            <SwiftUIButton
              key={candidate.id}
              onPress={() => onSelectModel(candidate)}
            >
              <NativeModelMenuRow label={candidate.name} model={candidate} />
            </SwiftUIButton>
          ))}
        </SwiftUISection>
        <SwiftUIDivider key="divider" />
        <SwiftUIMenu
          key={`sections:${labsMenuRevision}`}
          label={(
            <SwiftUILabel
              title="Labs"
              icon={<SwiftUIImage
                assetName={colorScheme === 'dark'
                  ? 'LucideFlaskConicalWhite'
                  : 'LucideFlaskConical'}
                modifiers={[resizable(), frame({ width: 20, height: 20 })]}
              />}
            />
          )}
        >
          {modelSections.map((candidateSection) => (
            <SwiftUIButton
              key={candidateSection.id}
              modifiers={[menuActionDismissBehavior('disabled')]}
              onPress={() => {
                setSection(candidateSection.id);
                setLabsMenuRevision((current) => current + 1);
                Haptics.selectionAsync();
              }}
            >
              <NativeModelSectionRow label={candidateSection.label} section={candidateSection.id} models={models} />
            </SwiftUIButton>
          ))}
        </SwiftUIMenu>
      </SwiftUIMenu>
    </SwiftUIHost>
  );
});

// No checkmark beside the current model or lab: the menu button already names the model
// ("Model, …" for VoiceOver), and the open lab is the section shown.
function NativeModelMenuRow({ label, model }: { label: string; model: Model }) {
  return (
    <SwiftUIHStack modifiers={[frame({ width: 220 })]} spacing={10}>
      <SwiftUILabel
        title={label}
        icon={<SwiftUIImage uiImage={Image.resolveAssetSource(model.menuIcon ?? model.icon).uri} modifiers={[resizable(), frame({ width: 20, height: 20 })]} />}
      />
      <SwiftUISpacer />
    </SwiftUIHStack>
  );
}

function NativeModelSectionRow({ label, section, models }: { label: string; section: ModelSection; models: Model[] }) {
  const colorScheme = useColorScheme();
  const labModel = section === '__favorites__' ? null : models.find((model) => model.providerGroupId === section);
  return (
    <SwiftUIHStack modifiers={[frame({ width: 220 })]} spacing={10}>
      <SwiftUILabel
        title={label}
        icon={labModel
          ? <SwiftUIImage uiImage={Image.resolveAssetSource(labModel.labIcon ?? labModel.icon).uri} modifiers={[resizable(), frame({ width: 20, height: 20 })]} />
          : <SwiftUIImage
              assetName={colorScheme === 'dark' ? 'FavoriteStarWhite' : 'FavoriteStar'}
              modifiers={[resizable(), frame({ width: 20, height: 20 })]}
            />}
      />
      <SwiftUISpacer />
    </SwiftUIHStack>
  );
}

function SuggestedPromptButton({ label, accessible, onPress, temporary = false }: { label: string; accessible: boolean; onPress: () => void; temporary?: boolean }) {
  const { styles, COLORS } = useChatStyles();
  const colorScheme = useColorScheme();
  if (Platform.OS === 'android') return <MaterialSuggestionButton label={label} onPress={onPress} fullWidth={accessible} containerColor={temporary ? temporaryChatColors(colorScheme === 'dark').composer : COLORS.elevated} contentColor={COLORS.textSoft} />;
  const temporaryStyle = temporary
    ? colorScheme === 'dark' ? styles.temporarySuggestionCardDark : styles.temporarySuggestionCardLight
    : undefined;
  if (Platform.OS === 'ios') {
    return (
      <SwiftUIHost ignoreSafeArea="all" style={[styles.suggestionCard, temporaryStyle, accessible && styles.suggestionCardAccessible]}>
        <SwiftUIButton
          onPress={onPress}
          modifiers={[
            buttonStyle('plain'),
            frame({ maxWidth: Infinity, minHeight: 68, alignment: 'leading' }),
            padding({ horizontal: 13, vertical: 11 }),
            swiftUIAccessibilityLabel(label),
            swiftUIAccessibilityHint('Sends this suggestion'),
          ]}
        >
          <SwiftUIRNHostView matchContents>
            <Text maxFontSizeMultiplier={2} pointerEvents="none" style={styles.suggestionLabel}>{label}</Text>
          </SwiftUIRNHostView>
        </SwiftUIButton>
      </SwiftUIHost>
    );
  }
  return (
    <AppPressable
      accessibilityHint="Sends this suggestion"
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.suggestionCard, temporaryStyle, accessible && styles.suggestionCardAccessible, pressed && styles.navRowPressed]}
    >
      <Text maxFontSizeMultiplier={2} style={styles.suggestionLabel}>{label}</Text>
    </AppPressable>
  );
}

const EMPTY_MOBILE_QUEUE: MobileQueuedMessage[] = [];

const COMPOSER_MAX_FONT_SIZE_MULTIPLIER = 2;
const COMPOSER_SECTION_SPRING = { damping: 24, stiffness: 260, mass: 0.8, overshootClamping: true };

function SpeechPlayerButton({ label, icon, disabled = false, busy = false, onPress }: { label: string; icon: SymbolName; disabled?: boolean; busy?: boolean; onPress: () => void }) {
  const { styles, COLORS } = useChatStyles();
  return (
    <AppPressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled, busy }}
      disabled={disabled || busy}
      android_ripple={ICON_BUTTON_RIPPLE}
      hitSlop={4}
      onPress={() => { Haptics.selectionAsync(); onPress(); }}
      style={({ pressed }) => [styles.speechPlayerButton, disabled && styles.disabledIconAction, pressed && styles.pressed]}
    >
      {busy ? <ActivityIndicator color={COLORS.muted} size="small" /> : <Icon name={icon} size={17} color={COLORS.text} />}
    </AppPressable>
  );
}

// Shares the message's speech (the share sheet can save it to the device) or saves it to My files,
// from a menu that opens out of the button. Audio not yet generated is generated first, in order,
// while reading carries on.
function SpeechSaveButton({ ready }: { ready: boolean }) {
  const { styles } = useChatStyles();
  const queryClient = useQueryClient();
  const namespace = useFilesNamespace();
  const filesEnabled = useFilesEnabled();
  const [preparing, setPreparing] = useState(false);
  const run = (action: 'share' | 'files') => {
    setPreparing(true);
    const task = action === 'share' ? shareSpeechAudio() : saveSpeechToFiles(namespace, queryClient).then(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
      AccessibilityInfo.announceForAccessibility('Saving to My files');
    });
    void task
      .catch((error) => showAlert(action === 'share' ? 'Couldn’t share audio' : 'Couldn’t save to Files', filesErrorMessage(error)))
      .finally(() => setPreparing(false));
  };
  const share = () => run('share');
  const save = () => run('files');
  if (preparing || !namespace || !filesEnabled) {
    return <SpeechPlayerButton label={preparing ? 'Preparing audio' : 'Share audio'} icon="square.and.arrow.down" disabled={!ready} busy={preparing} onPress={share} />;
  }
  if (Platform.OS !== 'ios') {
    return <MaterialMenu label="Save audio" icon="square.and.arrow.down" disabled={!ready} actions={[
      { label: 'Share audio', icon: 'square.and.arrow.up', onPress: share },
      { label: 'Save to Files', icon: 'folder.badge.plus', onPress: save },
    ]} />;
  }
  return (
    <SwiftUIHost ignoreSafeArea="all" style={styles.speechPlayerButton}>
      <SwiftUIMenu
        label={<SwiftUIImage systemName="square.and.arrow.down" size={14} modifiers={[frame({ width: 36, height: 40 }), contentShape(shapes.rectangle())]} />}
        modifiers={[buttonStyle('plain'), foregroundStyle('primary'), swiftUIDisabled(!ready), swiftUIAccessibilityLabel('Save audio')]}
      >
        <SwiftUIButton label="Share Audio…" systemImage="square.and.arrow.up" onPress={share} />
        <SwiftUIButton label="Save to Files" systemImage="folder.badge.plus" onPress={save} />
      </SwiftUIMenu>
    </SwiftUIHost>
  );
}

// Drag or tap the track to seek. The lighter band is generated audio, the furthest a seek can
// reach while later chunks are still generating. Accessibility adjust actions skip 10 seconds.
function SpeechScrubTrack({ progress, onSeek }: { progress: SpeechProgress | null; onSeek: () => void }) {
  const { styles } = useChatStyles();
  const [drag, setDrag] = useState<number | null>(null);
  const width = useRef(0);
  const latest = useRef({ progress, drag, onSeek });
  latest.current = { progress, drag, onSeek };
  const total = progress?.total ?? 0;
  const enabled = total > 0;
  const gesture = useMemo(() => {
    const at = (x: number) => {
      const current = latest.current.progress;
      if (!current?.total || !width.current) return null;
      return Math.min(current.buffered, Math.max(0, x / width.current) * current.total);
    };
    return Gesture.Pan().runOnJS(true).minDistance(0).enabled(enabled)
      .onBegin((event) => setDrag(at(event.x)))
      .onUpdate((event) => setDrag(at(event.x)))
      .onEnd(() => {
        const target = latest.current.drag;
        if (target !== null) {
          speechPlayback.seekTo(target);
          latest.current.onSeek();
        }
      })
      .onFinalize(() => setDrag(null));
  }, [enabled]);
  const elapsed = drag ?? progress?.elapsed ?? 0;
  const played = total ? Math.min(100, (elapsed / total) * 100) : 0;
  const buffered = total ? Math.min(100, ((progress?.buffered ?? 0) / total) * 100) : 0;
  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Reading position"
        accessibilityValue={{ text: speechTimeLabel(progress && { ...progress, elapsed }) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => {
          speechPlayback.seekBy(nativeEvent.actionName === 'increment' ? SPEECH_SEEK_SECONDS : -SPEECH_SEEK_SECONDS);
          onSeek();
        }}
        onLayout={({ nativeEvent: { layout } }) => { width.current = layout.width; }}
        style={styles.speechPlayerScrub}
      >
        <View style={styles.speechPlayerTrack}>
          <View style={[styles.speechPlayerBuffered, { width: `${buffered}%` }]} />
          <View style={[styles.speechPlayerFill, { width: `${played}%` }]} />
        </View>
        {drag !== null ? <View pointerEvents="none" style={[styles.speechPlayerThumb, { left: `${played}%` }]} /> : null}
      </View>
    </GestureDetector>
  );
}

function sameSpeechProgress(left: SpeechProgress | null, right: SpeechProgress | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.elapsed === right.elapsed
    && left.total === right.total
    && left.estimated === right.estimated
    && left.buffered === right.buffered
    && left.fraction === right.fraction;
}

// Read-aloud controls docked at the top of the composer. They stay after a message ends so it
// can be replayed or rewound from its generated audio, until closed or another read starts.
function SpeechPlayerBar() {
  const { styles } = useChatStyles();
  const state = useSyncExternalStore(speechPlayback.subscribe, speechPlayback.getSnapshot);
  const visible = state.key !== null && !state.key.startsWith('preview:');
  const shouldPoll = visible && !state.paused && state.phase !== 'ended';
  const [progress, setProgress] = useState<SpeechProgress | null>(null);
  const seekRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshProgress = useCallback(() => {
    const next = speechPlayback.progress();
    setProgress((current) => sameSpeechProgress(current, next) ? current : next);
  }, []);
  const handleSeekRefresh = useCallback(() => {
    refreshProgress();
    if (seekRefreshTimer.current) clearTimeout(seekRefreshTimer.current);
    // In-place audio seeks can resolve asynchronously while paused.
    seekRefreshTimer.current = setTimeout(() => {
      seekRefreshTimer.current = null;
      refreshProgress();
    }, 60);
  }, [refreshProgress]);
  useEffect(() => () => {
    if (seekRefreshTimer.current) clearTimeout(seekRefreshTimer.current);
  }, []);
  // Audio time is not part of the playback store; poll only while actively playing in the foreground,
  // and refresh once on state changes or returning to active.
  useEffect(() => {
    if (!visible) { setProgress(null); return; }
    refreshProgress();
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer || !shouldPoll || AppState.currentState !== 'active') return;
      timer = setInterval(refreshProgress, 250);
    };
    const stop = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    };
    start();
    const subscription = AppState.addEventListener('change', (appState) => {
      if (appState === 'active') {
        refreshProgress();
        start();
      } else {
        stop();
      }
    });
    return () => {
      stop();
      subscription.remove();
    };
  }, [refreshProgress, shouldPoll, state, visible]);
  // On narrow phones the status shares its line with the time; it is left out rather than cut off.
  const [widths, setWidths] = useState({ meta: 0, status: 0, time: 0 });
  const measure = (key: keyof typeof widths) => ({ nativeEvent: { layout } }: { nativeEvent: { layout: { width: number } } }) => {
    setWidths((current) => current[key] === layout.width ? current : { ...current, [key]: layout.width });
  };
  const loading = state.phase === 'loading';
  const ended = state.phase === 'ended';
  const status = ended ? 'Finished' : state.paused ? 'Paused' : loading ? 'Preparing speech…' : 'Reading aloud';
  useAccessibilityAnnouncement(visible && status);
  if (!visible) return null;
  const time = speechTimeLabel(progress);
  const statusFits = !widths.meta || widths.status + 6 + widths.time <= widths.meta;
  return (
    <View accessibilityLabel="Read aloud controls" style={styles.speechPlayer}>
      <SpeechPlayerButton label={`Back ${SPEECH_SEEK_SECONDS} seconds`} icon="gobackward.10" disabled={loading} onPress={() => { speechPlayback.seekBy(-SPEECH_SEEK_SECONDS); handleSeekRefresh(); }} />
      <SpeechPlayerButton label={ended ? 'Replay' : state.paused ? 'Resume reading' : 'Pause reading'} icon={ended || state.paused ? 'play.fill' : 'pause.fill'} onPress={speechPlayback.togglePause} />
      <SpeechPlayerButton label={`Forward ${SPEECH_SEEK_SECONDS} seconds`} icon="goforward.10" disabled={loading || ended} onPress={() => { speechPlayback.seekBy(SPEECH_SEEK_SECONDS); handleSeekRefresh(); }} />
      <View style={styles.speechPlayerInfo}>
        <View onLayout={measure('meta')} style={styles.speechPlayerMeta}>
          <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants" numberOfLines={1} onLayout={measure('status')} style={[styles.speechPlayerStatus, styles.speechPlayerStatusMeasure]}>{status}</Text>
          {statusFits ? <Text numberOfLines={1} style={styles.speechPlayerStatus}>{status}</Text> : <View />}
          <Text accessibilityLabel={statusFits ? undefined : `${status}, ${time}`} onLayout={measure('time')} style={styles.speechPlayerTime}>{time}</Text>
        </View>
        <SpeechScrubTrack progress={progress} onSeek={handleSeekRefresh} />
      </View>
      <AppPressable
        accessibilityLabel={`Playback speed ${speechRateLabel(state.rate)}`}
        accessibilityHint="Changes the reading speed"
        accessibilityRole="button"
        android_ripple={ICON_BUTTON_RIPPLE}
        hitSlop={4}
        onPress={() => { Haptics.selectionAsync(); speechPlayback.setRate(nextSpeechRate(state.rate)); }}
        style={({ pressed }) => [styles.speechPlayerButton, styles.speechPlayerRateButton, pressed && styles.pressed]}
      >
        <Text style={styles.speechPlayerRate}>{speechRateLabel(state.rate)}</Text>
      </AppPressable>
      <SpeechSaveButton ready={Boolean(progress?.total)} />
      <SpeechPlayerButton label="Close player" icon="xmark" onPress={speechPlayback.stop} />
    </View>
  );
}

function ScrollToBottomButton({ visible, onPress }: { visible: boolean; onPress: () => void }) {
  const { styles } = useChatStyles();
  const { reduceMotion } = useAccessibilityPreferences();
  const progress = useSharedValue(visible ? 1 : 0);
  useEffect(() => {
    progress.value = reduceMotion
      ? withTiming(Number(visible), { duration: 120 })
      : visible
        ? withSpring(1, { damping: 16, stiffness: 260, mass: 0.7 })
        : withTiming(0, { duration: 160 });
  }, [progress, reduceMotion, visible]);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, Math.max(0, progress.value)),
    transform: reduceMotion ? [] : [
      { translateY: interpolate(progress.value, [0, 1], [12, 0]) },
      { scale: interpolate(progress.value, [0, 1], [0.6, 1]) },
    ],
  }));
  return (
    <View pointerEvents="box-none" style={styles.scrollToBottomSlot}>
      <Reanimated.View
        accessibilityElementsHidden={!visible}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        pointerEvents={visible ? 'auto' : 'none'}
        style={animatedStyle}
        testID="chat-scroll-to-bottom"
      >
        {Platform.OS === 'android'
          ? <MaterialIconButton icon="arrow.down" label="Scroll to bottom" onPress={onPress} selected />
          : <RoundButton icon="arrow.down" accessibilityLabel="Scroll to bottom" onPress={onPress} />}
      </Reanimated.View>
    </View>
  );
}

function ComposerQueueSection({ title, subject, visible, collapsed, onToggle, failed = false, children }: {
  title: string;
  subject: string;
  visible: boolean;
  collapsed: boolean;
  onToggle: () => void;
  failed?: boolean;
  children: ReactNode;
}) {
  const { styles, COLORS } = useChatStyles();
  const { reduceMotion } = useAccessibilityPreferences();
  const progress = useSharedValue(collapsed ? 0 : 1);
  const headerHeight = useSharedValue(0);
  const contentHeight = useSharedValue(0);
  const dividerWidth = StyleSheet.hairlineWidth;
  // The hidden flags below do not reliably keep an empty section's header and table out of the
  // VoiceOver tree, where they overlap the message field; unmount them once the section has closed.
  const [rendered, setRendered] = useState(visible);
  useEffect(() => {
    if (visible) { setRendered(true); return undefined; }
    const timer = setTimeout(() => setRendered(false), reduceMotion ? 0 : 600);
    return () => clearTimeout(timer);
  }, [reduceMotion, visible]);

  useEffect(() => {
    const target = collapsed ? 0 : 1;
    progress.set(reduceMotion ? target : withSpring(target, COMPOSER_SECTION_SPRING));
  }, [collapsed, progress, reduceMotion]);

  // Animate the complete section, including its first/last row and header.
  // The enclosing glass surface follows the height without remounting the input.
  const sectionStyle = useAnimatedStyle(() => {
    const height = visible ? headerHeight.value + (collapsed ? 0 : contentHeight.value) + dividerWidth : 0;
    const marginBottom = visible ? 10 : 0;
    return {
      height: reduceMotion ? height : withSpring(height, COMPOSER_SECTION_SPRING),
      marginBottom: reduceMotion ? marginBottom : withSpring(marginBottom, COMPOSER_SECTION_SPRING),
      borderBottomWidth: visible ? dividerWidth : 0,
    };
  });
  const revealStyle = useAnimatedStyle(() => ({ height: contentHeight.value }));
  const contentStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${180 * progress.value}deg` }] }));

  return (
    <Reanimated.View
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
      pointerEvents={visible ? 'auto' : 'none'}
      style={[styles.composerQueue, styles.composerQueueClip, sectionStyle]}
    >
      {rendered && <>
      <AppPressable
        onLayout={({ nativeEvent: { layout } }) => { headerHeight.set(layout.height); }}
        accessibilityRole="button"
        accessibilityLabel={`${collapsed ? 'Expand' : 'Collapse'} ${subject}`}
        accessibilityState={{ expanded: !collapsed }}
        onPress={() => { Haptics.selectionAsync(); onToggle(); }}
        style={styles.composerQueueHeader}
      >
        <Text style={styles.composerQueueTitle}>{title}</Text>
        <View style={styles.composerQueueDisclosure}>
          {failed && <Icon name="exclamationmark.circle" size={13} color={COLORS.critical} />}
          <Reanimated.View style={chevronStyle}>
            <Icon name="chevron.up" size={11} color={COLORS.muted} />
          </Reanimated.View>
        </View>
      </AppPressable>
      <Reanimated.View
        accessibilityElementsHidden={collapsed}
        importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'}
        pointerEvents={collapsed ? 'none' : 'auto'}
        style={[styles.composerQueueClip, revealStyle]}
      >
        {/* Measure at full height so native tables keep their scroll position and
            row layout while the surrounding composer expands or contracts. */}
        <Reanimated.View
          onLayout={({ nativeEvent: { layout } }) => { contentHeight.set(layout.height); }}
          style={[styles.composerQueueContent, contentStyle]}
        >
          {children}
        </Reanimated.View>
      </Reanimated.View>
      </>}
    </Reanimated.View>
  );
}

const EMPTY_MESSAGES: Message[] = [];
const DRAFT_SAVE_DEBOUNCE_MS = 450;

function notifyExpiredTemporaryChat(): void {
  if (Platform.OS === 'android') showSnackbar({ message: 'Temporary chat expired. It’s read-only now.' });
  else showAlert('Temporary chat expired', 'This conversation is read-only.');
}

async function notifyExpiredTemporaryChatAsync(): Promise<void> {
  notifyExpiredTemporaryChat();
}

function messageKeyExtractor(message: Message): string {
  return message.id;
}

type ComposerDraftSyncHandle = {
  sync: ReturnType<typeof useComposerSync>['sync'];
  skipNextEdit: () => void;
  sharedState: ComposerState;
  flushDraft: () => void;
};

/**
 * Isolated leaf owning `useComposerSync` and debounced SQLite `saveDraft` persistence.
 * Subscribing to raw input here keeps keystrokes from re-rendering the 2,250-line ChatView.
 */
const ComposerDraftSync = memo(function ComposerDraftSync({
  inputStore,
  draftNamespace,
  draftId,
  attachments,
  modelId,
  presetSelections,
  agentEnabled,
  temporary,
  autoExpire,
  hydrated,
  paused,
  editing,
  handoffBusy,
  preservedComposerRef,
  activeDraftRef,
  hydratedDraftScopeRef,
  handoffBusyRef,
  attachmentsRef,
  onApplyRemote,
  onSharedModel,
  onSyncReadyChange,
  handleRef,
}: {
  inputStore: ComposerInputStore;
  draftNamespace: string | null;
  draftId: string;
  attachments: ComposerAttachment[];
  modelId: string;
  presetSelections: GenerationSelections;
  agentEnabled: boolean;
  temporary: boolean;
  autoExpire: boolean;
  hydrated: boolean;
  paused: boolean;
  editing: boolean;
  handoffBusy: boolean;
  preservedComposerRef: RefObject<{ input: string; attachments: ComposerAttachment[]; agentEnabled: boolean; usedDictation?: boolean } | null>;
  activeDraftRef: RefObject<ComposerDraftIdentity | null>;
  hydratedDraftScopeRef: RefObject<string | null>;
  handoffBusyRef: RefObject<boolean>;
  attachmentsRef: RefObject<ComposerAttachment[]>;
  onApplyRemote: (remote: ComposerState) => void;
  onSharedModel: () => void;
  onSyncReadyChange: (ready: boolean) => void;
  handleRef: RefObject<ComposerDraftSyncHandle>;
}) {
  const input = useComposerInputValue(inputStore);
  const sharedComposerState = useMemo<ComposerState>(() => ({
    content: preservedComposerRef.current?.input ?? input,
    attachments: (preservedComposerRef.current?.attachments ?? attachments)
      .filter((a) => a.state === 'ready' && a.serverId)
      .map((a) => ({ id: a.serverId!, name: a.name, mimeType: a.mimeType, size: a.size ?? 0 })),
    model: { id: modelId, presets: presetSelections },
    agentMode: preservedComposerRef.current?.agentEnabled ?? agentEnabled,
    temporary,
    autoExpire,
  }), [agentEnabled, attachments, autoExpire, input, modelId, presetSelections, preservedComposerRef, temporary]);

  const { sync, ready, skipNextEdit } = useComposerSync(
    draftNamespace,
    draftId,
    sharedComposerState,
    hydrated,
    paused,
    onApplyRemote,
    editing,
    onSharedModel,
  );

  const pendingDraftRef = useRef<{ active: ComposerDraftIdentity; body: string; attachments: ComposerAttachment[] } | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushDraft = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const pending = pendingDraftRef.current;
    pendingDraftRef.current = null;
    if (!pending) return;
    if (!handoffBusyRef.current && activeDraftRef.current === pending.active && pending.active.namespace) {
      void saveDraft(pending.active.namespace, pending.active.draftId, pending.body, pending.attachments);
    }
  }, [activeDraftRef, handoffBusyRef]);

  handleRef.current = { sync, skipNextEdit, sharedState: sharedComposerState, flushDraft };

  useEffect(() => {
    onSyncReadyChange(ready);
  }, [onSyncReadyChange, ready]);

  useEffect(() => {
    const active = activeDraftRef.current;
    if (!active || hydratedDraftScopeRef.current !== active.scope || editing || handoffBusy) {
      pendingDraftRef.current = null;
      return;
    }
    const draft = { body: inputStore.get(), attachments: [...attachmentsRef.current] };
    cacheComposerDraft(active.scope, draft);
    if (!active.namespace) return;
    pendingDraftRef.current = { active, body: draft.body, attachments: draft.attachments };
    if (debounceTimerRef.current !== null) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      const pending = pendingDraftRef.current;
      pendingDraftRef.current = null;
      if (pending && !handoffBusyRef.current && activeDraftRef.current === pending.active && pending.active.namespace) {
        void saveDraft(pending.active.namespace, pending.active.draftId, pending.body, pending.attachments);
      }
    }, DRAFT_SAVE_DEBOUNCE_MS);
    return () => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
    };
  }, [activeDraftRef, attachments, attachmentsRef, editing, handoffBusy, hydratedDraftScopeRef, input, inputStore, handoffBusyRef]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'background' || nextState === 'inactive') flushDraft();
    });
    return () => {
      subscription.remove();
      flushDraft();
    };
  }, [flushDraft]);

  return null;
});

/** Leaf TextInput subscribed directly to ComposerInputStore; tracks selection in ref only. */
const ComposerTextField = memo(function ComposerTextField({
  inputStore,
  composerInputRef,
  editable,
  fontScale,
  placeholder,
  placeholderTextColor,
  onFocus,
  onBlur,
  onChangeComposerText,
  onPasteFiles,
  pasteContext,
  onOverflowChange,
  onSubmitKey,
}: {
  inputStore: ComposerInputStore;
  composerInputRef: RefObject<TextInput | null>;
  editable: boolean;
  fontScale: number;
  placeholder: string;
  placeholderTextColor: ColorValue;
  onFocus: () => void;
  onBlur: () => void;
  onChangeComposerText: (value: string) => void;
  onPasteFiles: (pasted: PastedFiles, startedInScope: string | null) => void;
  pasteContext: () => string | null;
  /** Android: whether the draft is taller than the field shows. */
  onOverflowChange?: (overflowing: boolean) => void;
  /** Android: Enter (unless Send with Enter is off) or Ctrl+Enter on a hardware keyboard. */
  onSubmitKey?: () => void;
}) {
  const { styles } = useChatStyles();
  // Synced with the web's setting: off, Enter starts a new line and only Ctrl+Enter sends.
  const sendWithEnter = usePrototypeStore((state) => state.preferences.sendWithEnter);
  const maxAttachmentBytes = useSessionStore((state) => state.config?.limits.maxAttachmentBytes);
  const { accent } = useAppTheme();
  const selectionColors = useMemo(() => materialSelectionColors(accent), [accent]);
  const text = useComposerInputText(inputStore);
  const selectionRevision = useSyncExternalStore(
    inputStore.subscribeSelection,
    inputStore.getSelectionRevision,
    inputStore.getSelectionRevision,
  );

  // Apply explicit cursor moves (dictation, draft restore, remote sync) imperatively once,
  // avoiding a controlled `selection` prop and its second full re-render on every keystroke.
  useLayoutEffect(() => {
    const pending = inputStore.pendingSelectionRef.current;
    if (!pending) return;
    inputStore.pendingSelectionRef.current = null;
    const clampedStart = Math.min(pending.start, text.length);
    const clampedEnd = Math.min(pending.end, text.length);
    inputStore.selectionRef.current = { start: clampedStart, end: clampedEnd };
    composerInputRef.current?.setSelection?.(clampedStart, clampedEnd);
  }, [composerInputRef, inputStore, selectionRevision, text.length]);

  const emptyIosStyle = useMemo(() => (
    Platform.OS === 'ios' && text.length === 0
      ? { height: Math.max(styles.input.minHeight, Math.ceil(styles.input.lineHeight * Math.min(fontScale, COMPOSER_MAX_FONT_SIZE_MULTIPLIER))) }
      : null
  ), [fontScale, styles.input.lineHeight, styles.input.minHeight, text.length]);
  // Android sizes the field by lines and by the room the keyboard leaves, and reports when a
  // longer draft overflows it, for the full-screen editor.
  const { height: windowHeight } = useWindowDimensions();
  const keyboardHeight = useKeyboardState((state) => Platform.OS === 'android' && state.isVisible ? state.height : 0);
  const androidMaxHeight = Platform.OS === 'android'
    ? composerInputMaxHeight(windowHeight, keyboardHeight, fontScale, styles.input.lineHeight, COMPOSER_MAX_FONT_SIZE_MULTIPLIER)
    : undefined;
  const [contentHeight, setContentHeight] = useState(0);
  const overflowing = androidMaxHeight !== undefined && text.length > 0 && contentHeight > androidMaxHeight + 1;
  useEffect(() => { onOverflowChange?.(overflowing); }, [onOverflowChange, overflowing]);

  return (
    <ComposerPasteView onPasteFiles={onPasteFiles} onSubmitKey={onSubmitKey} sendWithEnter={sendWithEnter} maxAttachmentBytes={maxAttachmentBytes} pasteContext={pasteContext} style={styles.composerPasteTarget}>
      <TextInput
        ref={composerInputRef}
        // iOS reads the placeholder after the label ("Message, Message…"); while it shows, it names the field.
        accessibilityLabel={Platform.OS === 'ios' && !text ? undefined : 'Message'}
        disableFullscreenUI
        // Toggling editable off resigns focus and dismisses the keyboard, so stay editable during
        // shelf actions and temporary handoffs. transferShelf checks for edits before replacing content;
        // toggleTemporary moves draft ownership up front, so edits persist to the destination draft once it settles.
        editable={editable}
        maxFontSizeMultiplier={COMPOSER_MAX_FONT_SIZE_MULTIPLIER}
        multiline
        maxLength={1_000_000}
        onFocus={onFocus}
        onBlur={onBlur}
        // The field shows the typed text; the draft's Files references follow it as chips.
        onChangeText={onChangeComposerText}
        onSelectionChange={(event) => {
          inputStore.selectionRef.current = event.nativeEvent.selection;
        }}
        placeholder={placeholder}
        placeholderTextColor={placeholderTextColor}
        cursorColor={selectionColors?.cursor}
        selectionColor={selectionColors?.highlight}
        selectionHandleColor={selectionColors?.handle}
        onContentSizeChange={androidMaxHeight === undefined ? undefined : (event) => setContentHeight(event.nativeEvent.contentSize.height)}
        // iOS multiline measurement can retain the previous draft's height after a clear.
        // Derive the reset from the controlled value so synced clears work too, without remounting.
        style={[styles.input, styles.composerTextInput, emptyIosStyle, androidMaxHeight !== undefined && { maxHeight: androidMaxHeight }]}
        value={text}
      />
    </ComposerPasteView>
  );
});

const ComposerShelfAction = memo(function ComposerShelfAction({
  inputStore,
  hasAttachments,
  preparingAttachments,
  shelfBusy,
  sending,
  dictationBusy,
  onTransferShelf,
}: {
  inputStore: ComposerInputStore;
  hasAttachments: boolean;
  preparingAttachments: boolean;
  shelfBusy: boolean;
  sending: boolean;
  dictationBusy: boolean;
  onTransferShelf: () => void;
}) {
  const hasText = useComposerHasText(inputStore);
  const disabled = !(hasText || hasAttachments) || preparingAttachments || shelfBusy || sending || dictationBusy;
  return Platform.OS === 'ios'
    ? <NativeComposerShelfButton disabled={disabled} onPress={onTransferShelf} />
    : <MaterialIconButton label="Shelve draft" icon="archivebox" disabled={disabled} onPress={onTransferShelf} />;
});

const ComposerSubmitAction = memo(function ComposerSubmitAction({
  inputStore,
  hasAttachments,
  assistantStatus,
  editingMessage,
  editingQueue,
  canSendWithoutTextCheck,
  dictationBusy,
  shelfBusy,
  onStop,
  onSubmit,
}: {
  inputStore: ComposerInputStore;
  hasAttachments: boolean;
  assistantStatus: 'idle' | 'thinking' | 'streaming';
  editingMessage: boolean;
  editingQueue: boolean;
  canSendWithoutTextCheck: boolean;
  dictationBusy: boolean;
  shelfBusy: boolean;
  onStop: () => void;
  onSubmit: () => void;
}) {
  const hasText = useComposerHasText(inputStore);
  const hasDraft = hasText || hasAttachments;
  const canSend = canSendWithoutTextCheck && hasDraft;
  const composerAction = composerGenerationAction(assistantStatus, editingMessage, hasDraft);
  const disabled = dictationBusy || shelfBusy || (composerAction === 'submit' && !canSend);
  const label = composerAction === 'stop'
    ? 'Stop generating'
    : editingMessage
      ? editingQueue ? 'Save queued message' : 'Save and resend message'
      : 'Send message';
  const onPress = composerAction === 'stop' ? onStop : onSubmit;

  return Platform.OS === 'ios' ? (
    <NativeComposerIconButton
      disabled={disabled}
      label={label}
      onPress={onPress}
      prominent
      systemImage={composerAction === 'stop' ? 'stop.fill' : 'arrow.up'}
    />
  ) : (
    <MaterialIconButton
      label={label}
      icon={composerAction === 'stop' ? 'stop.fill' : 'arrow.up'}
      prominent
      disabled={disabled}
      onPress={onPress}
    />
  );
});

// Android cells each measure native Markdown as they mount; a batch of five keeps that work within a
// frame, and a new batch every frame (the batching period) keeps a fling from outrunning its rows.
const TRANSCRIPT_BATCH_ROWS = Platform.OS === 'android' ? 5 : 4;

// Android keeps every chat in one inverted list, so a chat growing past a few turns never rebuilds its
// transcript and screen readers always meet the same order. A short chat stays at the top: the space
// it leaves free fills a growing spacer under the latest message.
const SINGLE_TRANSCRIPT_LIST = Platform.OS === 'android';
const transcriptListStyles = StyleSheet.create({ fill: { flexGrow: 1 } });

type ChatTranscriptProps = Pick<FlatListProps<Message>,
  | 'contentContainerStyle' | 'onContentSizeChange' | 'onLayout' | 'onMomentumScrollBegin' | 'onMomentumScrollEnd' | 'onScroll'
  | 'onScrollBeginDrag' | 'onScrollEndDrag' | 'onTouchCancel' | 'onTouchEnd' | 'onTouchStart' | 'renderItem' | 'renderScrollComponent'
  | 'showsVerticalScrollIndicator'
> & {
  chatId: string | null;
  chatModelId: string;
  /** The drawer is still revealing this chat, whose transcript has not been measured yet. */
  openingTransition: boolean;
  measuredTranscriptId: RefObject<string | null>;
  readerAnchor: ReaderAnchor;
  listRef: RefObject<FlatList<Message> | null>;
  /** Shown after the latest message while a reply is pending and has no row of its own. */
  pendingContent: ReactElement | null;
  /** Android: the height a short chat leaves free under its latest message, 0 once it fills the screen. */
  onFreeSpaceChange?: (height: number) => void;
};

/**
 * The open chat's message list: the only part of the chat screen that subscribes to the messages,
 * so a streamed update re-renders the list and its growing row, not the header or composer.
 */
const ChatTranscript = memo(function ChatTranscript({
  chatId, chatModelId, openingTransition, measuredTranscriptId, readerAnchor, listRef, pendingContent, onFreeSpaceChange, contentContainerStyle, ...listProps
}: ChatTranscriptProps) {
  const { styles } = useChatStyles();
  const prototypeMessages = usePrototypeStore((state) => selectChatMessages(state, chatId));
  const messages = useMemo(
    () => chatId ? prototypeMessages.map((message) => prototypeMessageToLegacy(message, chatId, chatModelId)) : EMPTY_MESSAGES,
    [chatId, chatModelId, prototypeMessages],
  );
  // Latest-first list coordinates keep the tail at offset zero. Virtualizing
  // older rows then changes only the far end, never the visible row's origin.
  // iOS short conversations retain their top-aligned layout and keyboard behavior.
  const inverted = usesBottomAnchoredTranscript(messages.length, SINGLE_TRANSCRIPT_LIST);
  const data = useMemo(() => transcriptListMessages(messages, inverted), [inverted, messages]);
  const maintainReaderAnchor = useSyncExternalStore(readerAnchor.subscribe, readerAnchor.get);
  const { hardwareKeyboard } = useInputDevices();
  const listContentStyle = useMemo(
    () => SINGLE_TRANSCRIPT_LIST ? [contentContainerStyle, transcriptListStyles.fill] : contentContainerStyle,
    [contentContainerStyle],
  );
  const reportFreeSpace = useCallback((event: LayoutChangeEvent) => {
    onFreeSpaceChange?.(event.nativeEvent.layout.height);
  }, [onFreeSpaceChange]);
  // A transcript that is gone leaves no free space behind for the next one to inherit.
  useLayoutEffect(() => () => onFreeSpaceChange?.(0), [onFreeSpaceChange]);
  // Drawn upright inside the inverted list: the pending reply sits under the latest message, the
  // free space below it.
  const listHeader = useMemo(() => SINGLE_TRANSCRIPT_LIST ? (
    <View style={transcriptListStyles.fill}>
      {pendingContent}
      <View onLayout={reportFreeSpace} style={transcriptListStyles.fill} />
    </View>
  ) : inverted ? pendingContent : null, [inverted, pendingContent, reportFreeSpace]);
  if (openingTransition && measuredTranscriptId.current !== chatId && hasLargeInitialMessage(messages)) return null;
  return (
    <InvertedWheelView inverted={inverted} style={styles.flex}>
    {/* Keep Android Compose hosts attached as follow-up rows are inserted and scrolled
      * into view; clipping can leave the pending loader blank. List virtualization
      * still bounds the rendered window. */}
    <FlatList
      showsVerticalScrollIndicator={false}
      {...listProps}
      alwaysBounceVertical
      bounces
      contentContainerStyle={listContentStyle}
      contentInsetAdjustmentBehavior="never"
      data={data}
      inverted={inverted}
      // Skip the newest row: it grows in place while streaming, so anchoring
      // to it never compensates and the reader keeps being carried along.
      // Android counts the list's views, and its header (the pending reply and
      // free space) always comes first.
      maintainVisibleContentPosition={inverted && maintainReaderAnchor ? { minIndexForVisible: SINGLE_TRANSCRIPT_LIST ? 2 : 1 } : undefined}
      maxToRenderPerBatch={TRANSCRIPT_BATCH_ROWS}
      updateCellsBatchingPeriod={16}
      windowSize={7}
      removeClippedSubviews={Platform.OS === 'android' ? false : undefined}
      initialNumToRender={INITIAL_TRANSCRIPT_ROWS}
      // Android has no interactive dismissal: a drag closes the keyboard, a finger resting on a message doesn't.
      // Typing on a hardware keyboard carries on in the composer while the chat scrolls.
      keyboardDismissMode={Platform.OS === 'android' ? (hardwareKeyboard ? 'none' : 'on-drag') : 'interactive'}
      keyboardShouldPersistTaps="handled"
      // Android scrolls a newly focused row into view. Message text takes focus to be selected, and
      // must not move under the finger then; an inverted list's flip also throws the sums off. Tab
      // from a hardware keyboard still brings a row into view.
      scrollsChildToFocus={Platform.OS === 'android' ? hardwareKeyboard && !inverted : undefined}
      testID={`chat-transcript-${chatId ?? 'unsaved-chat'}`}
      keyExtractor={messageKeyExtractor}
      ListHeaderComponent={listHeader}
      ListHeaderComponentStyle={SINGLE_TRANSCRIPT_LIST ? transcriptListStyles.fill : undefined}
      ListFooterComponent={inverted ? null : pendingContent}
      ref={listRef}
      scrollEventThrottle={16}
      style={styles.flex}
    />
    </InvertedWheelView>
  );
});

const ChatView = memo(function ChatView({
  acceptIncomingFiles, title, chatId, chatModelId, onTranscriptReady, openingChatId, draftNamespace, keyboardLayoutEnabled, transcriptTransitionActive, model, models, prototypeModel, presetSelections: defaultPresetSelections, composerInputRef, composerFocusSuppressed, composerFocusRequest, onSend, onRemoteChatStarted, localAssistantStatus, useRemoteAssistantStatus,
  onEdit, onRegenerate, onContinue, onActivateBranch, onOpenChat, onStop, onTogglePanel, onSelectModel, onSavePresetDefault, onNewChat, onSaveTemporary, persistentSidebar, sidebarVisible, sidebarWidth, foldMargin, temporary, autoExpire, expirationPeriod, showAutoExpirationControl, expired, savingTemporary, onTemporaryChange, onAutoExpirationChange, stopShortcutEnabled, escapeActionRef,
}: {
  acceptIncomingFiles: boolean;
  /** The open chat's title, announced as the screen's heading. */
  title?: string;
  chatId: string | null;
  chatModelId: string;
  onTranscriptReady: (chatId: string) => void;
  transcriptTransitionActive: boolean;
  openingChatId: string | null;
  draftNamespace: string | null;
  keyboardLayoutEnabled: boolean;
  model: Model;
  models: Model[];
  prototypeModel?: PrototypeModel;
  presetSelections: GenerationSelections;
  composerInputRef: RefObject<TextInput | null>;
  composerFocusSuppressed: boolean;
  composerFocusRequest: { revision: number; target: 'composer' | 'content' };
  onRemoteChatStarted: (chatId: string) => void;
  onSend: (value?: string, attachments?: ComposerAttachment[], options?: SendOptions, prepareAttachments?: PrepareAttachments) => Promise<boolean>;
  localAssistantStatus: 'idle' | 'thinking' | 'streaming';
  useRemoteAssistantStatus: boolean;
  onEdit: (message: Message, content: string, attachments?: PreparedAttachment[], agentMode?: boolean) => Promise<boolean>;
  onRegenerate: (message: Message) => void;
  onContinue?: (message: Message) => void;
  onActivateBranch: (message: Message, branchId: string) => Promise<void>;
  onOpenChat: (chatId: string) => void;
  onStop: () => void;
  onTogglePanel: () => void;
  persistentSidebar: boolean;
  sidebarVisible: boolean;
  sidebarWidth: number;
  /** Space to keep clear beside the half-open fold, at the leading edge. */
  foldMargin: number;
  onSelectModel: (model: Model) => void;
  /** Saves an explicit new-chat choice as the account's default for that model. */
  onSavePresetDefault: (modelId: string, presetId: string, choiceId: string) => void;
  onNewChat: () => void;
  onSaveTemporary: () => void;
  temporary: boolean;
  autoExpire: boolean;
  expirationPeriod: 'disabled' | '24h' | '7d';
  showAutoExpirationControl: boolean;
  expired: boolean;
  savingTemporary: boolean;
  onTemporaryChange: (value: boolean) => void;
  onAutoExpirationChange: (value: boolean) => void;
  /** Whether a hardware keyboard's Escape may stop the reply being written (Android): the chat is in front and the drawer closed. */
  stopShortcutEnabled: boolean;
  /** Set to what a hardware keyboard's Escape ends here (dictation, then an edit); true when it ended something. */
  escapeActionRef: RefObject<(() => boolean) | null>;
}) {
  const { styles, COLORS } = useChatStyles();
  // The transcript subscribes to the messages themselves; the screen only to what it shows of them,
  // so a streaming reply re-renders its own row rather than the header and composer.
  const messageCount = usePrototypeStore((state) => selectChatMessages(state, chatId).length);
  const latestMessageId = usePrototypeStore((state) => hasTranscriptPositionObserver() ? selectChatMessages(state, chatId).at(-1)?.id : undefined);
  const modelsById = useMemo(() => buildDisplayModelMap(models), [models]);
  const remoteAssistantStatus = usePrototypeStore((state) => selectedAssistantStatus(selectChatMessages(state, chatId)));
  const queuedMessages = usePrototypeStore((state) => selectChatQueuedMessages(state, chatId) ?? EMPTY_MOBILE_QUEUE);
  const chatLoaded = usePrototypeStore((state) => selectChatDetailLoaded(state, chatId));
  const chatLoadIssue = usePrototypeStore((state) => Platform.OS === 'android' && chatId && state.chatLoadIssue?.chatId === chatId
    ? state.chatLoadIssue.kind
    : null);
  // Android only: why Send is unavailable while no model can be chosen.
  const modelCatalogStatus = usePrototypeStore((state) => state.modelCatalogStatus);
  const modelCatalogFailed = Platform.OS === 'android' && !model.id && modelCatalogStatus === 'error';
  const sendUnavailableHint = Platform.OS !== 'android' || model.id ? null
    : modelCatalogStatus === 'error' ? 'Messages can’t be sent until models load.'
      : modelCatalogStatus === 'ready' ? 'No model is available to send to. Ask an administrator to enable one.'
        : null;
  const assistantStatus = useRemoteAssistantStatus
    ? remoteAssistantStatus
    : localAssistantStatus === 'idle' ? remoteAssistantStatus : localAssistantStatus;
  const queueClient = useQueryClient();
  const [queueBusy, setQueueBusy] = useState(false);
  const queueEditRef = useRef<{ id: string; chatId: string; namespace: string; model: Model; presets: Record<string, GenerationSelections> } | null>(null);
  // Choices belong to the open draft. Each draft starts from its chat's latest
  // turns, then account defaults; a shared draft or an explicit choice wins.
  const [draftPresets, setDraftPresets] = useState<Record<string, GenerationSelections>>({});
  const presetSelections = useMemo(
    () => resolveGenerationSelections(prototypeModel, draftPresets[model.id] ?? defaultPresetSelections),
    [defaultPresetSelections, draftPresets, model.id, prototypeModel],
  );
  const draftPresetsRef = useRef(draftPresets);
  draftPresetsRef.current = draftPresets;
  /** The draft scope whose presets are settled, so late-loading history no longer reseeds them. */
  const settledPresetScopeRef = useRef<string | null>(null);
  /** Explicit choices this session, per draft and model. History fills in other models but never replaces these. */
  const chosenPresetsRef = useRef(new Map<string, Record<string, GenerationSelections>>());
  /** A new-chat draft's pending first send, so a rejected start can return to its choices. */
  const pendingStartRef = useRef<PendingStart | null>(null);
  const startTokenRef = useRef(0);
  // Refs only below: memoized submit callbacks may hold an older render's closure.
  const captureStartingPresets = () => {
    const active = activeDraftRef.current;
    if (!active || (active.draftId !== localComposerDraftId(null, false) && active.draftId !== localComposerDraftId(null, true))) return null;
    return { scope: active.scope, state: { presets: draftPresetsRef.current, settled: settledPresetScopeRef.current === active.scope } };
  };
  const beginStart = (starting: ReturnType<typeof captureStartingPresets>) => {
    if (!starting) return null;
    const token = ++startTokenRef.current;
    pendingStartRef.current = { token, ...starting };
    return token;
  };
  const discardStart = (token: number | null) => {
    if (token !== null) pendingStartRef.current = discardPendingStart(pendingStartRef.current, token, activeDraftRef.current?.scope);
  };
  const settleStart = (token: number | null) => {
    if (token !== null) pendingStartRef.current = settlePendingStart(pendingStartRef.current, token);
  };
  const onSelectPreset = useCallback((presetId: string, choiceId: string) => {
    const scope = activeDraftRef.current?.scope ?? null;
    const selections = { ...presetSelections, [presetId]: choiceId };
    // A queue edit's choices belong to the queued message; restoreComposer puts the draft's back.
    if (!queueEditRef.current) {
      settledPresetScopeRef.current = scope;
      // Chats only: new-chat drafts start fresh like web.
      if (scope && chatId) chosenPresetsRef.current.set(scope, { ...chosenPresetsRef.current.get(scope), [model.id]: selections });
    }
    setDraftPresets((current) => ({ ...current, [model.id]: selections }));
    // Match web: regular new-chat choices become model defaults; existing and temporary chats stay scoped.
    if (!chatId && !temporary && !handoffBusyRef.current) onSavePresetDefault(model.id, presetId, choiceId);
    Haptics.selectionAsync();
  }, [chatId, model.id, onSavePresetDefault, presetSelections, temporary]);
  const insets = useSafeAreaInsets();
  const colorScheme = useColorScheme();
  const { reduceMotion, reduceTransparency } = useAccessibilityPreferences();
  const { fontScale, height: windowHeight, width: windowWidth } = useWindowDimensions();
  const { pointer: pointerAttached, hardwareKeyboard } = useInputDevices();
  // Android keeps the content clear of a landscape camera cutout or side system bar, while the
  // chat's background still reaches the edge.
  const sideInsets = Platform.OS === 'android' ? chatPaneSideInsets(insets, I18nManager.isRTL, persistentSidebar && sidebarVisible) : null;
  // iPhone Duo reserves a column on one side for its vertical status bar. The
  // header stays beside it, with its trailing actions stacked; the transcript
  // and composer run under the column, which is empty below the status bar.
  const verticalBar = useVerticalBar();
  const availableChatWidth = windowWidth
    - (persistentSidebar && sidebarVisible ? sidebarWidth : 0)
    - foldMargin
    - (sideInsets ? sideInsets.paddingLeft + sideInsets.paddingRight : 0);
  // Android sizes the gutters to the chat pane, which the sidebar narrows; iOS to the window.
  const horizontalPadding = responsiveHorizontalPadding(Platform.OS === 'android' ? availableChatWidth : windowWidth);
  const assistantSideRail = usesAssistantSideRail(Math.max(0, availableChatWidth - horizontalPadding * 2));
  const chatColumnWidth = Platform.OS === 'android' ? transcriptColumnWidth(availableChatWidth, horizontalPadding) : null;
  const accessibilityLayout = fontScale >= 1.6;
  const scrollLanding = accessibilityLayout || (Platform.OS === 'android' && windowHeight < 650);
  const listRef = useRef<FlatList<Message>>(null);
  const latestRowRef = useRef<View>(null);
  useEffect(() => {
    if (!chatId || !chatLoaded || !hasTranscriptPositionObserver()) return;
    const end = Date.now() + 5000;
    let frame = 0;
    let cancelled = false;
    const sample = () => {
      if (cancelled || Date.now() > end) return;
      latestRowRef.current?.measureInWindow((_x, y, _width, height) => {
        if (!cancelled && height > 0) recordTranscriptPosition({ chatId, kind: 'measure', at: Date.now(), bottom: y + height });
      });
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [chatId, chatLoaded]);
  const isNearBottom = useRef(true);
  const shouldAutoFollow = useRef(true);
  const readerInteracting = useRef(false);
  // A finger resting on the transcript, before (or without) any drag.
  const readerTouching = useRef(false);
  const viewportMetrics = useRef<ChatViewportMetrics | null>(null);
  const readerDragStartDistance = useRef(0);
  const [readerAnchor] = useState(createReaderAnchor);
  const setMaintainReaderAnchor = readerAnchor.set;
  const readerDragged = useRef(false);
  /** Android: where a scroll without a drag (mouse wheel, touchpad) began, until it moves the chat. */
  const wheelScrollStartOffset = useRef<number | null>(null);
  const [scrollToBottomVisible, setScrollToBottomVisibleState] = useState(false);
  const scrollToBottomShown = useRef(false);
  // Hides the jump button for the length of its own animated scroll, whose
  // intermediate offsets would otherwise reveal it again.
  const jumpingToBottom = useRef(false);
  const setScrollToBottomVisible = useCallback((visible: boolean) => {
    if (scrollToBottomShown.current === visible) return;
    scrollToBottomShown.current = visible;
    setScrollToBottomVisibleState(visible);
  }, []);
  const transcriptTopInset = useRef(0);
  const updateTranscriptInset = useCallback((insets: { top: number }) => { transcriptTopInset.current = insets.top; }, []);
  const chatTailPending = useRef(true);
  const chatViewportHeight = useRef(0);
  const chatViewportWidth = useRef(0);
  const measuredTranscriptId = useRef<string | null>(null);
  useLayoutEffect(() => {
    measuredTranscriptId.current = null;
  }, [chatId, draftNamespace]);
  const pendingFollowFrame = useRef<number | null>(null);
  const tailSettleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const submittedTurnFollowRevision = useRef(0);
  const measuredContentHeight = useRef(0);
  const bottomAnchored = usesBottomAnchoredTranscript(messageCount, SINGLE_TRANSCRIPT_LIST);

  const keyboardBlankSpace = useSharedValue(0);
  const composerPadding = useSharedValue(0);
  // Android keeps the transcript's end clear of the composer as measured (a landscape composer is
  // shorter than the fixed reserve); the keyboard controller adds anything taller.
  const [measuredComposerReserve, setMeasuredComposerReserve] = useState(CHAT_COMPOSER_BOTTOM_PADDING);
  const composerReserve = Platform.OS === 'android' ? measuredComposerReserve : CHAT_COMPOSER_BOTTOM_PADDING;
  // Android: the keyboard and a taller composer lift a short chat only by what its free space can't take.
  const transcriptFreeSpace = useSharedValue(0);
  const transcriptExtraPadding = useDerivedValue(() => composerPadding.value - transcriptFreeSpace.value);
  const updateTranscriptFreeSpace = useCallback((height: number) => { transcriptFreeSpace.value = height; }, [transcriptFreeSpace]);
  const composerHeight = useSharedValue(CHAT_COMPOSER_BOTTOM_PADDING - CHAT_COMPOSER_MESSAGE_GAP);
  const preferredAgentMode = usePreferencesStore((state) => state.agentModes[model.id] ?? true);
  const agentAvailable = usePrototypeStore((state) => state.agentAvailable);
  const canUseAgent = agentAvailable && model.agentEnabled;
  const workspaceScreen = usePrototypeStore((state) => state.workspaceScreen);
  const openWorkspaceScreen = useWorkspaceScreenViewer((state) => state.open);
  const maxInlineImages = useSessionStore((state) => state.config?.limits.maxInlineImages ?? DEFAULT_MAX_INLINE_IMAGES);
  const [agentSelection, setAgentSelection] = useState(() => ({ enabled: preferredAgentMode && canUseAgent, revision: 0 }));
  const agentEnabled = agentSelection.enabled;
  const setAgentEnabled = useCallback((enabled: boolean) => {
    setAgentSelection((current) => current.enabled === enabled ? current : { ...current, enabled });
  }, []);
  const activeAgentEnabled = canUseAgent && agentEnabled;
  // What the agent may do with Files here; the message's own Files references live in its draft.
  const filesNamespace = useFilesNamespace();
  const filesAccess = useChatFilesAccess(chatId, temporary);
  const showFileReferencePicker = useFileReferencePicker((state) => state.show);
  const [filesAccessOpen, setFilesAccessOpen] = useState(false);
  useEffect(() => { setFilesAccessOpen(false); }, [chatId]);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [attachments, setAttachmentState] = useState<ComposerAttachment[]>([]);
  const attachmentsRequireAgent = attachments.some((attachment) => attachment.kind === 'file')
    || imageBatchNeedsWorkspace(attachments.filter((attachment) => attachment.kind !== 'file').map((attachment) => ({ sizeBytes: attachment.size })), maxInlineImages);
  const attachmentUploadError = attachments.find((attachment) => attachment.state === 'failed')?.error;
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const latestAttachmentsRef = useRef(new Map<string, ComposerAttachment>());
  const activeUploadsRef = useRef(new Map<string, { attempt: number; promise: Promise<PreparedAttachment | null> }>());
  const activeDraftRef = useRef<ComposerDraftIdentity | null>(null);
  // Android: files picked from the document picker while they are copied in the background.
  const preparingFilesRef = useRef<PreparingAttachment[]>([]);
  const [preparingFiles, setPreparingFilesState] = useState<PreparingAttachment[]>([]);
  const updatePreparingFiles = useCallback((change: (current: PreparingAttachment[]) => PreparingAttachment[]) => {
    preparingFilesRef.current = change(preparingFilesRef.current);
    setPreparingFilesState(preparingFilesRef.current);
  }, []);
  // Copies that finish after the chat screen is gone are released, not attached.
  useEffect(() => () => { preparingFilesRef.current = []; }, []);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const handoffBusyRef = useRef(false);
  const handoffIdentityRef = useRef('');
  handoffIdentityRef.current = `${draftNamespace ?? 'local'}\u0000${localComposerDraftId(chatId, temporary)}`;
  const attachmentDraftOwnersRef = useRef(new Map<string, ComposerDraftIdentity>());
  const nativeImagePreviewPendingRef = useRef(false);
  const draftOwnerRef = useRef(`draft:${Crypto.randomUUID()}`);
  const setAttachments = useCallback((update: SetStateAction<ComposerAttachment[]>) => {
    const next = typeof update === 'function' ? update(attachmentsRef.current) : update;
    attachmentsRef.current = next;
    for (const attachment of next) {
      latestAttachmentsRef.current.set(attachment.localId, attachment);
      const activeDraft = activeDraftRef.current;
      if (activeDraft && attachment.ownerId.startsWith('draft:')) {
        attachmentDraftOwnersRef.current.set(attachment.localId, activeDraft);
      }
    }
    setAttachmentState(next);
  }, []);
  const [imageViewer, setImageViewer] = useState<{
    attachments: Attachment[];
    initialIndex: number;
    origin?: AttachmentImageTransitionOrigin;
  } | null>(null);
  const [messageEdit, setMessageEdit] = useState<MessageEditSession | null>(null);
  const shelf = draftNamespace ? mobileShelf(draftNamespace) : null;
  const shelfRows = useSyncExternalStore(shelf?.subscribe ?? EMPTY_SHELF_SUBSCRIBE, shelf?.getSnapshot ?? EMPTY_SHELF_SNAPSHOT);
  const [shelfBusy, setShelfBusy] = useState(false);
  const shelfBusyRef = useRef(false);
  const [shelfCollapsed, setShelfCollapsed] = useState(false);
  const [shelfError, setShelfError] = useState<string | null>(null);
  const showShelf = !chatId && messageCount === 0 && !temporary && Boolean(shelf) && !messageEdit;
  const activeShelf = useRef(shelf);
  activeShelf.current = showShelf ? shelf : null;
  const shelfMounted = useRef(true);
  useEffect(() => { shelfMounted.current = true; return () => { shelfMounted.current = false; }; }, []);
  useEffect(() => { if (shelf) void shelf.hydrate().then(() => shelf.sync()).catch(() => undefined); }, [shelf]);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  useEffect(() => { setQueueCollapsed(false); }, [chatId]);
  const preservedComposerRef = useRef<{
    input: string;
    attachments: ComposerAttachment[];
    agentEnabled: boolean;
    usedDictation?: boolean;
  } | null>(null);
  // Whether dictation inserted text into the current draft (analytics only).
  // Client-local: not persisted or synced with the draft.
  const usedDictationRef = useRef(false);
  // The system pickers close before the chosen photos are exported. Until a pick lands, the
  // draft it was opened from shows a placeholder and cannot be sent, shelved or moved without it.
  const attachmentPicks = usePendingAttachmentPicks({
    target: () => ({
      scope: activeDraftRef.current?.scope ?? null,
      editSession: preservedComposerRef.current ? draftOwnerRef.current : null,
    }),
    makeId: () => Crypto.randomUUID(),
  });
  const { begin: beginAttachmentPick, guard: guardAttachmentPick, dismiss: dismissAttachmentPick, isPending: isPhotoPickPending } = attachmentPicks;
  const isAttachmentPickPending = useCallback(() => isPhotoPickPending()
    || preparingFilesRef.current.some((item) => item.scope === (activeDraftRef.current?.scope ?? null)), [isPhotoPickPending]);
  const [inputStore] = useState(() => createComposerInputStore());
  const setComposerInput = useCallback((next: string) => {
    if (!next.trim()) usedDictationRef.current = false;
    inputStore.set(next);
  }, [inputStore]);
  const hydratedDraftScopeRef = useRef<string | null>(null);
  const [hydratedComposerScope, setHydratedComposerScope] = useState<string | null>(null);
  const [composerSyncReady, setComposerSyncReady] = useState(false);
  const draftLoadRevisionRef = useRef(0);
  const messageEditChatIdRef = useRef(chatId);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [headerOverlayHeight, setHeaderOverlayHeight] = useState(insets.top + 64);
  const [promptConfig, setPromptConfig] = useState({
    enabled: true,
    count: 4,
    prompts: DEFAULT_SUGGESTED_PROMPTS,
  });
  const { height: keyboardHeight, progress: keyboardProgress } = useReanimatedKeyboardAnimation();
  const suggestionGridHeight = useSharedValue(0);
  const temporaryProgress = useSharedValue(temporary ? 1 : 0);
  const landingBadge = resolveChatLandingBadge(temporary, autoExpire, expirationPeriod);
  const expirationBadgeProgress = useSharedValue(landingBadge?.kind === 'expiration' ? 1 : 0);
  const realtimeConnectionPhase = useRealtimeStore((state) => state.connectionPhase);
  const syncError = useRealtimeStore((state) => state.syncError);
  const networkOffline = useNetworkOffline();
  const connectionState = networkOffline
    ? 'offline'
    : realtimeConnectionPhase === 'connected' ? 'online' : realtimeConnectionPhase;
  const showConnectionBanner = shouldShowConnectionBanner({
    phase: realtimeConnectionPhase,
    offline: networkOffline,
    syncError,
  });
  // Subscribe ONLY to Files references parsed from the draft — ordinary keystrokes keep
  // the same reference list identity and never re-render ChatView.
  const composerFileReferences = useComposerReferences(inputStore);
  // Mentioned Files items, like attachments the model can't take inline, reach it through the agent.
  const agentRestriction = agentModeRestriction({
    attachmentsNeedAgent: attachmentsRequireAgent,
    hasFileReferences: filesAccess.available && composerFileReferences.length > 0,
    agentEnabled: activeAgentEnabled,
    agentAvailable,
    modelAgentCapable: Boolean(model.agentEnabled),
  });
  const updateComposerDraft = useCallback((next: string) => {
    setComposerInput(next);
  }, [setComposerInput]);
  const composerScreenFocused = useIsFocused();
  const reportComposerHeight = useSnackbarBottomInset(composerScreenFocused);
  const dictationEnabled = useSessionStore((state) => state.status === 'authenticated' && state.config?.capabilities.dictation === true);
  const dictationToken = useSessionStore((state) => state.token);
  const dictationInstance = useSessionStore((state) => state.instanceUrl);
  const currentLocalDraftId = localComposerDraftId(chatId, temporary);
  const dictation = useDictation({
    identity: `${dictationInstance}\u0000${dictationToken ?? ''}\u0000${draftNamespace ?? ''}\u0000${currentLocalDraftId}\u0000${messageEdit?.message.id ?? ''}\u0000${composerFocusRequest.revision}`,
    enabled: dictationEnabled && !expired && composerScreenFocused,
    canStart: !networkOffline && !sending && !queueBusy && !shelfBusy && !composerFocusSuppressed
      && hydratedComposerScope === `${draftNamespace ?? 'local'}\u0000${currentLocalDraftId}`,
    offline: networkOffline,
    // Dictation edits the typed text; the draft's Files references stay after it.
    read: () => {
      const text = inputStore.getText();
      const selection = inputStore.selectionRef.current;
      return { text, selection: { start: Math.min(selection.start, text.length), end: Math.min(selection.end, text.length) } };
    },
    apply: (value, cursor) => {
      usedDictationRef.current = true;
      const next = withComposerText(inputStore.get(), value);
      setComposerInput(next);
      inputStore.setNativeSelection({ start: cursor, end: cursor });
    },
  });
  const { busy: dictationBusy, isBusy: isDictationBusy } = dictation;
  const composerToolbarStyle = useDictationToolbarStyle(dictationBusy);
  useFollowStartedChat({
    namespace: draftNamespace, chatId, textarea: composerInputRef, temporary,
    screenFocused: composerScreenFocused && keyboardLayoutEnabled && !composerFocusSuppressed,
    busy: () => sendingRef.current || handoffBusyRef.current || shelfBusyRef.current || isDictationBusy() || isAttachmentPickPending(),
    open: onRemoteChatStarted,
  });
  // Android keeps Dictate enabled offline; pressing it says why it can't start.
  const dictationDisabled = dictationBusy || !composerScreenFocused || (networkOffline && Platform.OS !== 'android') || sending || queueBusy || shelfBusy || expired || composerFocusSuppressed
      || hydratedComposerScope !== `${draftNamespace ?? 'local'}\u0000${currentLocalDraftId}`;

  // Draft hydration owns the selection only. Navigation intent owns focus so
  // a new chat becoming persisted cannot reopen the keyboard after sending.
  const placeComposerCursorAtEnd = useCallback((body: string) => {
    // The end of what the field shows: the draft's Files references follow it as chips.
    const end = composerTextEnd(body);
    inputStore.setNativeSelection({ start: end, end });
  }, [inputStore]);
  // A quiz's "Send results" leaves its message in the draft for the user to edit and send.
  const appendToComposer = useCallback((text: string) => {
    const next = appendComposerText(inputStore.get(), text);
    setComposerInput(next);
    placeComposerCursorAtEnd(next);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  }, [composerInputRef, inputStore, placeComposerCursorAtEnd, setComposerInput]);
  // Android's Reply puts its quote above the draft, so the draft reads as the answer to it.
  const quoteInComposer = useCallback((quote: string) => {
    const next = quoteComposerText(inputStore.get(), quote);
    setComposerInput(next);
    placeComposerCursorAtEnd(next);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  }, [composerInputRef, inputStore, placeComposerCursorAtEnd, setComposerInput]);
  const showPromptSuggestions = usePrototypeStore((state) => state.preferences.showPromptSuggestions);
  const isEmptyConversation = messageCount === 0;
  const suggestions = useMemo(
    () => promptConfig.enabled ? pickSuggestedPrompts(promptConfig.prompts, promptConfig.count) : [],
    // Re-roll when opening a new empty chat.
    // oxlint-disable-next-line react/exhaustive-deps -- chat identity intentionally re-rolls suggestions
    [chatId, isEmptyConversation, promptConfig],
  );

  useEffect(() => {
    let cancelled = false;
    void apiRequest<{ enabled: boolean; count: number; prompts: SuggestedPrompt[] }>('/api/interface/suggested-prompts')
      .then((config) => { if (!cancelled) setPromptConfig(config); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const keyboardSafeAreaOffset = Math.max(insets.bottom, 10) - 8;
  const keyboardOffset = useMemo(
    () => ({ closed: 0, opened: keyboardSafeAreaOffset }),
    [keyboardSafeAreaOffset],
  );
  const renderChatScrollComponent = useCallback((props: ScrollViewProps) => (
    <ChatScrollView
      {...props}
      inverted={bottomAnchored}
      onContentInsetChange={updateTranscriptInset}
      blankSpace={keyboardBlankSpace}
      composerPadding={SINGLE_TRANSCRIPT_LIST ? transcriptExtraPadding : composerPadding}
      freezeKeyboardLayout={!keyboardLayoutEnabled}
      keyboardOffset={keyboardSafeAreaOffset}
    />
  ), [bottomAnchored, composerPadding, keyboardBlankSpace, keyboardLayoutEnabled, keyboardSafeAreaOffset, transcriptExtraPadding, updateTranscriptInset]);
  const emptyStateAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{
      translateY: Platform.OS === 'android'
        ? chatLandingKeyboardTranslation(keyboardHeight.value, keyboardProgress.value, keyboardSafeAreaOffset, keyboardLayoutEnabled)
        : -resolveKeyboardLayoutProgress(keyboardProgress.value, keyboardLayoutEnabled) * (
        Math.min(64, windowHeight * 0.065) + suggestionGridHeight.value * 0.5
      ),
    }],
  }), [keyboardLayoutEnabled, keyboardSafeAreaOffset, windowHeight]);
  // A phone in landscape has no room for the header, the composer and the keyboard together:
  // the header folds away as the keyboard rises, leaving the transcript some of the height.
  const compactChatWindow = Platform.OS === 'android' && windowHeight < COMPACT_CHAT_WINDOW_HEIGHT;
  const appHeaderHeight = 64 + (verticalBar ? HEADER_CORNER_DROP : 0);
  const headerCollapseAnimatedStyle = useAnimatedStyle(() => {
    const progress = compactChatWindow ? resolveKeyboardLayoutProgress(keyboardProgress.value, keyboardLayoutEnabled) : 0;
    return {
      maxHeight: interpolate(progress, [0, 1], [appHeaderHeight, 0]),
      opacity: interpolate(progress, [0, 0.6], [1, 0]),
    };
  }, [appHeaderHeight, compactChatWindow, keyboardLayoutEnabled]);
  // The landing centers between the header and the composer as it is now measured.
  const landingPaddingAnimatedStyle = useAnimatedStyle(() => (
    Platform.OS === 'android' ? { paddingBottom: composerHeight.value + CHAT_COMPOSER_MESSAGE_GAP } : {}
  ));
  // The scrolling landing keeps its fixed reserve, and adds room when a long draft makes the
  // composer taller, so its last suggestions can still scroll above it.
  const scrollLandingSpacerAnimatedStyle = useAnimatedStyle(() => ({
    height: Math.max(0, composerHeight.value + CHAT_COMPOSER_MESSAGE_GAP - SCROLL_LANDING_BOTTOM_PADDING),
  }));
  const suggestionsAnimatedStyle = useAnimatedStyle(() => {
    const progress = resolveKeyboardLayoutProgress(keyboardProgress.value, keyboardLayoutEnabled);
    return {
      height: !showPromptSuggestions ? 0 : suggestionGridHeight.value > 0
        ? suggestionGridHeight.value * (1 - progress)
        : undefined,
      marginTop: showPromptSuggestions ? interpolate(progress, [0, 1], [30, 0]) : 0,
      opacity: showPromptSuggestions ? interpolate(progress, [0, 0.65], [1, 0]) : 0,
      transform: [{ translateY: interpolate(progress, [0, 1], [0, -14]) }],
    };
  }, [keyboardLayoutEnabled, showPromptSuggestions]);
  const temporaryColors = temporaryChatColors(colorScheme === 'dark');
  const surfaceBgStart = Platform.OS === 'android' ? COLORS.background as string : colorScheme === 'dark' ? '#000000' : '#ffffff';
  const surfaceBgEnd = Platform.OS === 'android' ? temporaryColors.surface : colorScheme === 'dark' ? '#080312' : '#f4f0ff';
  const composerBgStart = COLORS.elevated as string;
  const composerBgEnd = temporaryColors.composer;
  const temporarySurfaceAnimatedStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      temporaryProgress.value,
      [0, 1],
      [surfaceBgStart, surfaceBgEnd],
    ),
  }), [surfaceBgEnd, surfaceBgStart, temporaryProgress]);
  const temporaryComposerAnimatedStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      temporaryProgress.value,
      [0, 1],
      [composerBgStart, composerBgEnd],
    ),
  }), [composerBgEnd, composerBgStart, temporaryProgress]);
  const temporaryLabelAnimatedStyle = useAnimatedStyle(() => ({
    opacity: temporaryProgress.value,
    transform: [
      { translateY: interpolate(temporaryProgress.value, [0, 1], [6, 0]) },
      { scale: interpolate(temporaryProgress.value, [0, 1], [0.98, 1]) },
    ],
  }), [temporaryProgress]);
  const expirationLabelAnimatedStyle = useAnimatedStyle(() => ({
    opacity: expirationBadgeProgress.value,
    transform: [
      { translateY: interpolate(expirationBadgeProgress.value, [0, 1], [6, 0]) },
      { scale: interpolate(expirationBadgeProgress.value, [0, 1], [0.98, 1]) },
    ],
  }), [expirationBadgeProgress]);

  const presetLabel = generationSummary(prototypeModel, presetSelections);
  const hasGenerationPresets = Boolean(prototypeModel?.presets.some((preset) => preset.choices.length > 0));

  useEffect(() => startComposerFocusTransition({
    blur: () => composerInputRef.current?.blur(),
    cancelFrame: cancelAnimationFrame,
    dismissKeyboard: Keyboard.dismiss,
    focus: () => composerInputRef.current?.focus(),
    scheduleFrame: requestAnimationFrame,
    target: composerFocusRequest.target,
  }), [composerFocusRequest, composerInputRef]);

  useEffect(() => {
    setAgentEnabled(preferredAgentMode && canUseAgent);
  }, [canUseAgent, preferredAgentMode, setAgentEnabled]);

  useEffect(() => {
    const target = temporary ? 1 : 0;
    temporaryProgress.value = reduceMotion
      ? target
      : withTiming(target, {
        duration: temporary ? 320 : 240,
      });
  }, [reduceMotion, temporary, temporaryProgress]);

  useEffect(() => {
    const target = landingBadge?.kind === 'expiration' ? 1 : 0;
    expirationBadgeProgress.value = reduceMotion
      ? target
      : withTiming(target, {
        duration: target ? 320 : 240,
      });
  }, [expirationBadgeProgress, landingBadge?.kind, reduceMotion]);

  const selectAgent = useCallback((next: boolean) => {
    if (!canUseAgent || next === activeAgentEnabled) return;
    setAgentEnabled(next);
    Haptics.selectionAsync();
  }, [activeAgentEnabled, canUseAgent, setAgentEnabled]);

  const restoreComposer = useCallback(() => {
    const preserved = preservedComposerRef.current;
    preservedComposerRef.current = null;
    setMessageEdit(null);
    const queueEdit = queueEditRef.current;
    queueEditRef.current = null;
    if (queueEdit) { onSelectModel(queueEdit.model); setDraftPresets(queueEdit.presets); }
    if (!preserved) return;
    usedDictationRef.current = preserved.usedDictation ?? false;
    draftOwnerRef.current = preserved.attachments[0]?.ownerId ?? `draft:${Crypto.randomUUID()}`;
    setComposerInput(preserved.input);
    placeComposerCursorAtEnd(preserved.input);
    setAttachments(restoreLatestDraft(preserved.attachments, latestAttachmentsRef.current));
    setAgentEnabled(preserved.agentEnabled);
    requestAnimationFrame(() => composerInputRef.current?.focus());
  }, [composerInputRef, onSelectModel, placeComposerCursorAtEnd, setAgentEnabled, setAttachments, setComposerInput]);

  const cleanupEditUploads = useCallback((session: MessageEditSession, values: ComposerAttachment[]) => {
    for (const attachment of values) {
      const cleanupId = cleanupServerIdOnRemoval(attachment, session.originalAttachmentIds);
      if (cleanupId) void deleteUnreferencedAttachment(cleanupId).catch(() => undefined);
      if (attachment.managed) latestAttachmentsRef.current.delete(attachment.localId);
    }
  }, []);

  const cancelMessageEdit = useCallback(async () => {
    if (!messageEdit || sending || queueBusy || isDictationBusy()) return;
    const queueEdit = queueEditRef.current;
    if (queueEdit) {
      setQueueBusy(true);
      try { await mutateQueuedMessage(queueClient, queueEdit.namespace, queueEdit.chatId, queueEdit.id, { action: 'cancel_edit' }); }
      catch (error) { showAlert('Couldn’t cancel queue edit', error instanceof Error ? error.message : 'Please try again.'); return; }
      finally { setQueueBusy(false); }
    }
    cleanupEditUploads(messageEdit, attachments);
    restoreComposer();
    Haptics.selectionAsync();
  }, [attachments, cleanupEditUploads, messageEdit, restoreComposer, sending, queueBusy, queueClient, isDictationBusy]);
  // Android Back cancels an edit before it leaves the chat, while the chat is in front with the
  // drawer closed (keyboard layout is off only while the drawer is open).
  const cancelMessageEditOnBack = useCallback(() => { void cancelMessageEdit(); }, [cancelMessageEdit]);
  useSubpageBack(Boolean(messageEdit) && composerScreenFocused && keyboardLayoutEnabled, cancelMessageEditOnBack);
  // Android names a new chat too, so the heading is always there for TalkBack to start from.
  const chatHeading = chatId ? title || null : Platform.OS === 'android' ? temporary ? 'New temporary chat' : 'New chat' : null;
  const chatHeadingRef = useRef<RNText>(null);
  // When the drawer closes, TalkBack starts again at the chat's heading, as at a destination's
  // title, instead of losing its place with the row that disappeared.
  // Only the modal drawer counts: a sidebar that turns into the closed drawer on rotation moves nothing.
  const modalDrawerOpen = !persistentSidebar && sidebarVisible;
  const drawerWasOpen = useRef(modalDrawerOpen);
  useEffect(() => {
    const closed = drawerWasOpen.current && !modalDrawerOpen && !persistentSidebar;
    drawerWasOpen.current = modalDrawerOpen;
    if (Platform.OS !== 'android' || !closed) return undefined;
    // After the chat stops being hidden from screen readers and the slide settles.
    const timer = setTimeout(() => {
      const tag = composerScreenFocused ? findNodeHandle(chatHeadingRef.current) : null;
      if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
    }, 400);
    return () => clearTimeout(timer);
  }, [composerScreenFocused, modalDrawerOpen, persistentSidebar]);

  const { phase: dictationPhase, cancel: cancelDictation } = dictation;
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    escapeActionRef.current = () => {
      if (dictationBusy) {
        if (dictationPhase !== 'cancelling') cancelDictation();
        return true;
      }
      if (!messageEdit) return false;
      void cancelMessageEdit();
      return true;
    };
    return () => { escapeActionRef.current = null; };
  }, [cancelDictation, cancelMessageEdit, dictationBusy, dictationPhase, escapeActionRef, messageEdit]);

  const activeDraftSnapshot = useCallback(() => ({
    body: preservedComposerRef.current?.input ?? inputStore.get(),
    attachments: [...(preservedComposerRef.current?.attachments ?? attachmentsRef.current)],
  }), [inputStore]);

  useEffect(() => {
    const draftId = localComposerDraftId(chatId, temporary);
    const scope = `${draftNamespace ?? 'local'}\u0000${draftId}`;
    const previous = activeDraftRef.current;
    if (previous?.scope === scope) return;

    if (previous) {
      const outgoing = activeDraftSnapshot();
      for (const attachment of outgoing.attachments) {
        attachmentDraftOwnersRef.current.set(attachment.localId, previous);
      }
      cacheComposerDraft(previous.scope, outgoing);
      if (previous.namespace) void saveDraft(previous.namespace, previous.draftId, outgoing.body, outgoing.attachments);
    }

    activeDraftRef.current = { scope, namespace: draftNamespace, draftId };
    // Reset before hydration opens composer sync, which seeds unsaved drafts from current state.
    const entered = enterDraftPresets(pendingStartRef.current, { scope, draftId }, selectChatMessages(usePrototypeStore.getState(), chatId));
    pendingStartRef.current = entered.pending;
    setDraftPresets({ ...entered.presets.presets, ...chosenPresetsRef.current.get(scope) });
    settledPresetScopeRef.current = entered.presets.settled ? scope : null;
    usedDictationRef.current = false;
    hydratedDraftScopeRef.current = null;
    draftLoadRevisionRef.current += 1;
    const revision = draftLoadRevisionRef.current;
    const runtime = cachedComposerDraft<ComposerAttachment>(scope);
    if (runtime) {
      const restored = restoredComposerAttachments(draftId, runtime.attachments, latestAttachmentsRef.current);
      setComposerInput(runtime.body);
      attachmentsRef.current = restored;
      setAttachments(restored);
      hydratedDraftScopeRef.current = scope; setHydratedComposerScope(scope);
      placeComposerCursorAtEnd(runtime.body);
      return;
    }

    setComposerInput('');
    attachmentsRef.current = [];
    setAttachments([]);
    if (!draftNamespace) {
      hydratedDraftScopeRef.current = scope; setHydratedComposerScope(scope);
      return;
    }
    void loadDraft<ComposerAttachment>(draftNamespace, draftId).then((draft) => {
      if (draftLoadRevisionRef.current !== revision || activeDraftRef.current?.scope !== scope) return;
      if (inputStore.get() || attachmentsRef.current.length > 0) {
        hydratedDraftScopeRef.current = scope; setHydratedComposerScope(scope);
        return;
      }
      const restored = restoredComposerAttachments(draftId, draft?.attachments ?? [], latestAttachmentsRef.current);
      const body = draft?.body ?? '';
      cacheComposerDraft(scope, { body, attachments: restored });
      setComposerInput(body);
      attachmentsRef.current = restored;
      setAttachments(restored);
      hydratedDraftScopeRef.current = scope; setHydratedComposerScope(scope);
      placeComposerCursorAtEnd(body);
    }).catch(() => {
      if (activeDraftRef.current?.scope === scope) {
        hydratedDraftScopeRef.current = scope;
        setHydratedComposerScope(scope);
      }
    });
  }, [activeDraftSnapshot, chatId, temporary, draftNamespace, inputStore, placeComposerCursorAtEnd, setAttachments, setComposerInput]);

  // An uncached chat's history can arrive after its draft opens; adopt its presets until something settles them.
  useEffect(() => {
    if (messageEdit) return;
    const adopt = (history: readonly PrototypeMessage[]) => {
      const scope = activeDraftRef.current?.scope;
      if (!scope || settledPresetScopeRef.current === scope) return;
      const seeded = chatGenerationSelections(history);
      if (!Object.keys(seeded).length) return;
      settledPresetScopeRef.current = scope;
      setDraftPresets({ ...seeded, ...chosenPresetsRef.current.get(scope) });
    };
    adopt(selectChatMessages(usePrototypeStore.getState(), chatId));
    return usePrototypeStore.subscribe((state, previous) => {
      const history = selectChatMessages(state, chatId);
      if (history !== selectChatMessages(previous, chatId)) adopt(history);
    });
  }, [chatId, messageEdit]);

  const draftSyncHandleRef = useRef<ComposerDraftSyncHandle>({
    sync: null,
    skipNextEdit: () => {},
    sharedState: {
      content: '',
      attachments: [],
      model: { id: model.id, presets: presetSelections },
      agentMode: agentEnabled,
      temporary,
      autoExpire,
    },
    flushDraft: () => {},
  });

  const handleRemoteComposerState = useCallback((remote: ComposerState) => {
    if (handoffBusyRef.current) return;
    const current = preservedComposerRef.current?.attachments ?? attachmentsRef.current;
    const byId = new Map(current.map((a) => [a.serverId, a]));
    const remoteAttachments = remote.attachments.map((a): ComposerAttachment => byId.get(a.id) ?? ({
      id: a.id, serverId: a.id, localId: `remote:${a.id}`, ownerId: draftOwnerRef.current,
      name: a.name, mimeType: a.mimeType, size: a.size, uri: '',
      kind: a.mimeType.startsWith('image/') ? 'image' : 'file', state: 'ready', managed: false, attempt: 0,
    }));
    const next = mergePendingAttachments(current, remoteAttachments, (item) => item.localId, (item) => item.state !== 'ready');
    if (preservedComposerRef.current) {
      preservedComposerRef.current = { input: remote.content, attachments: next, agentEnabled: remote.agentMode };
    } else {
      const previousSelection = inputStore.selectionRef.current;
      const remoteEnd = composerTextEnd(remote.content);
      const selection = composerInputRef.current?.isFocused()
        ? { start: Math.min(previousSelection.start, remoteEnd), end: Math.min(previousSelection.end, remoteEnd) }
        : { start: remoteEnd, end: remoteEnd };
      setComposerInput(remote.content);
      inputStore.setNativeSelection(selection);
      setAttachments(next);
      setAgentEnabled(remote.agentMode);
      if (remote.model) {
        const scope = activeDraftRef.current?.scope ?? null;
        settledPresetScopeRef.current = scope;
        // The synced draft replaced an explicit choice; remember what the user now sees.
        const chosen = scope ? chosenPresetsRef.current.get(scope) : undefined;
        if (scope && chosen?.[remote.model.id]) chosenPresetsRef.current.set(scope, { ...chosen, [remote.model.id]: remote.model.presets });
        setDraftPresets((currentPresets) => ({ ...currentPresets, [remote.model!.id]: remote.model!.presets }));
        const selected = models.find((candidate) => candidate.id === remote.model!.id);
        if (selected && selected.id !== model.id) onSelectModel(selected);
      }
      if (!chatId) {
        if (remote.autoExpire !== autoExpire) onAutoExpirationChange(remote.autoExpire);
      }
    }
  }, [autoExpire, chatId, composerInputRef, inputStore, model.id, models, onAutoExpirationChange, onSelectModel, setAgentEnabled, setAttachments, setComposerInput]);

  const handleSharedModelConfirmed = useCallback(() => {
    settledPresetScopeRef.current = activeDraftRef.current?.scope ?? null;
  }, []);

  useEffect(() => {
    if (messageEditChatIdRef.current === chatId) return;
    messageEditChatIdRef.current = chatId;
    if (!messageEdit) return;
    cleanupEditUploads(messageEdit, attachments);
    preservedComposerRef.current = null;
    const queueEdit = queueEditRef.current;
    queueEditRef.current = null;
    if (queueEdit) void mutateQueuedMessage(queueClient, queueEdit.namespace, queueEdit.chatId, queueEdit.id, { action: 'cancel_edit' }).catch(() => undefined);
    setMessageEdit(null);
  }, [attachments, chatId, cleanupEditUploads, messageEdit, queueClient]);

  const agentEnabledRef = useRef(agentEnabled);
  agentEnabledRef.current = agentEnabled;
  const beginMessageEdit = useCallback((message: Message) => {
    if (messageEdit || sendingRef.current || isDictationBusy()) return;
    preservedComposerRef.current = {
      input: inputStore.get(),
      attachments: [...attachmentsRef.current],
      agentEnabled: agentEnabledRef.current,
      usedDictation: usedDictationRef.current,
    };
    usedDictationRef.current = false;
    const editOwnerId = `edit:${message.id}:${Crypto.randomUUID()}`;
    draftOwnerRef.current = editOwnerId;
    const existing = message.attachments ?? [];
    setMessageEdit({ message, originalAttachmentIds: new Set(existing.map((attachment) => attachment.id)) });
    setComposerInput(message.text);
    placeComposerCursorAtEnd(message.text);
    setAttachments(existing.map((attachment) => ({
      ...attachment,
      localId: `sent:${message.id}:${attachment.id}`,
      serverId: attachment.id,
      state: 'ready' as const,
      ownerId: editOwnerId,
      attempt: 0,
      managed: false,
    })));
    requestAnimationFrame(() => composerInputRef.current?.focus());
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [composerInputRef, inputStore, isDictationBusy, messageEdit, placeComposerCursorAtEnd, setAttachments, setComposerInput]);

  const runQueueAction = async (operation: () => Promise<void>) => {
    if (queueBusy || sending || isDictationBusy()) return;
    setQueueBusy(true);
    try { await operation(); }
    catch (error) { showAlert('Couldn’t update queue', error instanceof Error ? error.message : 'Please try again.'); }
    finally { setQueueBusy(false); }
  };

  const beginQueueEdit = async (item: MobileQueuedMessage) => {
    // Checked before begin_edit reaches the server, so there is nothing to undo.
    if (!chatId || !draftNamespace || messageEdit || isAttachmentPickPending()) return;
    const selected = models.find((candidate) => candidate.id === item.modelId) ?? model;
    if (!selected.id) { showAlert('Model unavailable', 'Choose an available model before editing this queued message.'); return; }
    const editingChatId = chatId;
    await runQueueAction(async () => {
      await mutateQueuedMessage(queueClient, draftNamespace, editingChatId, item.id, { action: 'begin_edit' });
      if (messageEditChatIdRef.current !== editingChatId) {
        await mutateQueuedMessage(queueClient, draftNamespace, editingChatId, item.id, { action: 'cancel_edit' });
        return;
      }
      beginMessageEdit({ id: item.id, role: 'user', text: item.content, attachments: item.attachments.map((attachment) => ({
        id: attachment.id, name: attachment.name, mimeType: attachment.mimeType, size: attachment.sizeBytes,
        kind: attachmentKind(attachment.name, attachment.mimeType), uri: '',
      })) });
      queueEditRef.current = { id: item.id, chatId: editingChatId, namespace: draftNamespace, model, presets: draftPresets };
      onSelectModel(selected);
      setDraftPresets((current) => ({ ...current, [selected.id]: selected.id === item.modelId ? item.presetSelections : {} }));
      setAgentEnabled(item.agentMode);
    });
  };

  useEffect(() => {
    const edit = queueEditRef.current;
    if (!edit || edit.chatId !== chatId || queueBusy || sending) return;
    const item = queuedMessages.find((candidate) => candidate.id === edit.id);
    if (!item || item.status !== 'editing') restoreComposer();
  }, [chatId, queuedMessages, queueBusy, sending, restoreComposer]);

  useEffect(() => () => {
    const edit = queueEditRef.current;
    if (edit) void mutateQueuedMessage(queueClient, edit.namespace, edit.chatId, edit.id, { action: 'cancel_edit' }).catch(() => undefined);
  }, [queueClient]);

  const handleMessageEditAction = useCallback((message: Message, content: string) => {
    if (isDictationBusy()) return;
    if (message.role === 'user') {
      // Editing would set the draft aside without the photos still on their way to it.
      if (isAttachmentPickPending()) return;
      beginMessageEdit(message);
      return;
    }
    void onEdit(message, content);
  }, [beginMessageEdit, onEdit, isAttachmentPickPending, isDictationBusy]);

  const resolvePreviewImageUri = useCallback(async (item: AttachmentImagePreviewItem): Promise<string> => {
    const source = previewSource({ ...item, kind: 'image' });
    return source.kind === 'local' ? source.uri : (await downloadAttachment(source.id, source.name)).uri;
  }, []);

  const openImageViewer = useCallback((
    group: Attachment[],
    selected: Attachment,
    origin?: AttachmentImageTransitionOrigin,
  ) => {
    const preview = imagePreviewGroup(group, selected.id);
    if (!preview) return;
    Haptics.selectionAsync();
    // The native gallery eagerly resolves every original; use the existing virtualized viewer for bulk groups.
    if (!supportsNativeImageGallery || preview.items.length > 5) {
      Keyboard.dismiss();
      setImageViewer({ attachments: preview.items, initialIndex: preview.initialIndex, origin });
      return;
    }
    if (nativeImagePreviewPendingRef.current) return;
    nativeImagePreviewPendingRef.current = true;
    void (async () => {
      const selectedThumbnailUri = origin?.itemId === selected.id ? origin.uri : undefined;
      const items = preview.items.map((item) => ({
        ...initialNativeImageSource(item, selected.id, selectedThumbnailUri),
        id: item.id,
        sourceNativeId: `pulpo-attachment-preview-${
          'localId' in item && typeof item.localId === 'string' ? item.localId : item.id
        }`,
        title: item.name,
      }));
      await previewNativeImages(items, preview.initialIndex, origin ? {
        x: origin.x,
        y: origin.y,
        width: origin.width,
        height: origin.height,
        cornerRadius: origin.cornerRadius,
        sourceNativeId: origin.sourceNativeId,
      } : undefined);
      // Keep the React Native source in place for Quick Look's native zoom.
      if (origin) setTimeout(Keyboard.dismiss, 500);
      else Keyboard.dismiss();

      const presentationSettled = new Promise<void>((resolve) => setTimeout(resolve, 300));
      preview.items.forEach((item, index) => {
        const source = previewSource({ ...item, kind: 'image' });
        if (source.kind === 'local') return;
        const fullResolution = resolvePreviewImageUri(item).then(
          (uri) => uri,
          () => undefined,
        );
        void (async () => {
          if (!items[index]?.uri) {
            const thumbnail = downloadAttachmentThumbnail(item.id).then(
              (file) => file.uri,
              () => undefined,
            );
            const firstAvailable = await Promise.race([
              thumbnail.then((uri) => uri ? { previewOnly: true, uri } : undefined),
              fullResolution.then((uri) => uri ? { previewOnly: false, uri } : undefined),
            ]);
            if (firstAvailable) {
              await updateNativePreviewImage(item.id, firstAvailable.uri, firstAvailable.previewOnly);
              if (!firstAvailable.previewOnly) return;
            }
          }
          const fullResolutionUri = await fullResolution;
          if (!fullResolutionUri) return;
          await presentationSettled;
          await updateNativePreviewImage(item.id, fullResolutionUri);
        })();
      });
    })().catch((error) => {
      if (error instanceof AttachmentPreviewError && error.code === 'ERR_ATTACHMENT_PREVIEW_BUSY') return;
      showAlert(
        'Preview unavailable',
        error instanceof Error ? error.message : 'The images could not be opened.',
      );
    }).finally(() => {
      nativeImagePreviewPendingRef.current = false;
    });
  }, [resolvePreviewImageUri]);

  const shareImagePreview = useCallback((item: AttachmentImagePreviewItem) => {
    // Android shares an image as one even when its name has no extension.
    const mimeType = Platform.OS === 'android' ? item.mimeType || 'image/*' : undefined;
    const share = item.uri
      ? Platform.OS === 'android' ? shareLocalFile(item.uri, item.name, mimeType) : Share.share({ message: item.name, url: item.uri })
      : shareServerAttachment(item.id, item.name, mimeType)
    void share
      .catch((error) => showAlert('Couldn’t share image', error instanceof Error ? error.message : undefined));
  }, []);

  // On Android the image viewer saves too: to the gallery, or where the user picks before Android 10.
  const saveImagePreview = useCallback(async (item: AttachmentImagePreviewItem): Promise<boolean> => {
    try {
      const uri = await resolvePreviewImageUri(item);
      if (supportsSaveToPhotos) await saveImageToPhotos(uri, item.name, item.mimeType);
      else if (!(await saveFileToDevice(uri, item.name, item.mimeType))) return false;
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
      // The same confirmation as saving from the attachment's menu.
      showSnackbar({ message: supportsSaveToPhotos ? 'Saved to gallery' : 'Image saved' });
      return true;
    } catch (error) {
      showAlert('Couldn’t save image', error instanceof Error ? error.message : undefined);
      return false;
    }
  }, [resolvePreviewImageUri]);

  const shareResolvedAttachment = useCallback((attachment: Attachment) => {
    if (attachment.uri) {
      void (Platform.OS === 'android' ? shareLocalFile(attachment.uri, attachment.name, attachment.mimeType) : Share.share({ message: attachment.name, url: attachment.uri }))
        .catch((error) => showAlert('Couldn’t share attachment', error instanceof Error ? error.message : undefined));
      return;
    }
    void shareServerAttachment(attachment.id, attachment.name, attachment.mimeType)
      .catch((error) => showAlert('Couldn’t share attachment', error instanceof Error ? error.message : undefined));
  }, []);

  const openFilePreview = useCallback((attachment: Attachment) => {
    // A tap while the file is still downloading for an earlier one does nothing more.
    const download = attachment.uri ? null : trackAttachmentDownload(attachment.id, () => downloadAttachment(attachment.id, attachment.name));
    if (!attachment.uri && !download) return;
    void (async () => {
      const uri = attachment.uri || (await download!).uri;
      // Quizzes open in the app, where they can be taken.
      if (isQuizFileName(attachment.name)) navigation.push('FileQuiz', { uri, name: attachment.name });
      else await openLocalFile(navigation, uri, attachment.name, attachment.mimeType);
    })().catch((error) => {
      const android = Platform.OS === 'android';
      const message = error instanceof AttachmentPreviewError
        ? previewFallbackMessage(error.code, Platform.OS)
        : error instanceof Error ? error.message : previewFallbackMessage(undefined, Platform.OS);
      showAlert(android ? 'Can’t open file' : 'Preview unavailable', message, [
        { text: 'Cancel', style: 'cancel' },
        { text: android ? 'Share' : 'Share…', onPress: () => shareResolvedAttachment(attachment) },
      ]);
    });
  }, [navigation, shareResolvedAttachment]);

  const addAttachments = useCallback((incoming: Array<Omit<ComposerAttachment, 'ownerId' | 'attempt' | 'managed'>>) => {
    const coordinated = incoming.map((attachment) => ({
      ...attachment,
      ownerId: draftOwnerRef.current,
      attempt: 0,
      managed: true,
    }));
    const result = selectAttachmentBatch(attachmentsRef.current, coordinated);
    if (result.accepted.length) {
      setAttachments((current) => [...current, ...result.accepted].slice(0, MAX_COMPOSER_ATTACHMENTS));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success, Haptics.AndroidHaptics.No_Haptics);
    }
    if (result.overflowCount > 0) {
      showAlert(
        'Attachment limit reached',
        `You can attach up to ${MAX_COMPOSER_ATTACHMENTS} items. ${result.overflowCount} ${result.overflowCount === 1 ? 'item was' : 'items were'} not added.`,
      );
    }
    return result.accepted;
  }, [setAttachments]);

  useIncomingFileImport(incomingFiles, {
    namespace: draftNamespace,
    ready: acceptIncomingFiles && composerSyncReady && !chatId && !messageEdit && !sending && !shelfBusy
      && hydratedComposerScope === `${draftNamespace ?? 'local'}\u0000${localComposerDraftId(chatId, temporary)}`,
    report: (message) => showAlert('Couldn’t import file', message),
    accept: (item) => {
      const prepared = incomingFileAttachment(item, attachmentsRef.current,
        useSessionStore.getState().config?.limits.maxAttachmentBytes);
      if (prepared.error) {
        showAlert('Couldn’t import file', prepared.error);
        return { accepted: false, saved: Promise.resolve() };
      }
      if (prepared.attachment) addAttachments([prepared.attachment]);
      // Text shared from another Android app joins the draft instead of attaching. A replay after
      // a crash finds it already there.
      if (prepared.text !== undefined && !inputStore.getText().trimEnd().endsWith(prepared.text)) appendToComposer(prepared.text);
      const identity = activeDraftRef.current!;
      const snapshot = activeDraftSnapshot();
      cacheComposerDraft(identity.scope, snapshot);
      return { accepted: true, saved: saveDraft(identity.namespace!, identity.draftId, snapshot.body, snapshot.attachments) };
    },
  });

  const reportMisplacedPick = useCallback(() => {
    showAlert('Couldn’t add attachments', 'The draft changed before the attachments were ready. Add them again.');
  }, []);
  const reportAttachmentLimit = useCallback(() => {
    showAlert('Attachment limit reached', `You can attach up to ${MAX_COMPOSER_ATTACHMENTS} items.`);
  }, []);

  // A pick is bound to the draft it opens in, so none may start while that draft is about
  // to move: during a temporary-mode handoff, or while a new chat's first send starts the
  // chat and carries the composer over to it.
  const attachmentPickBlocked = useCallback(
    () => handoffBusyRef.current || (!chatId && sendingRef.current),
    [chatId],
  );

  const pickPhotos = useCallback(async () => {
    if (attachmentPickBlocked()) return;
    const remaining = MAX_COMPOSER_ATTACHMENTS - attachmentsRef.current.length;
    if (remaining <= 0) {
      reportAttachmentLimit();
      return;
    }
    await runAttachmentPick({
      begin: () => beginAttachmentPick('photos'),
      pick: async () => {
        const result = await withPickerRecovery(
          { kind: 'composer', scope: activeDraftRef.current?.scope ?? '', source: 'photos' },
          () => ImagePicker.launchImageLibraryAsync({
            allowsMultipleSelection: true,
            mediaTypes: ['images'],
            // Compress compatible JPEG exports so full-resolution phone photos don't balloon to 6–12 MB.
            quality: 0.8,
            preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
            selectionLimit: remaining,
          }),
        );
        return result.canceled ? null : result.assets;
      },
      deliver: (assets) => {
        addAttachments(libraryPhotoAttachments(assets, attachmentsRef.current.length, () => `photo:${Crypto.randomUUID()}`));
      },
      misplaced: reportMisplacedPick,
      // Reached when Photos could not open and when an export fails after the picker closed.
      failed: () => showAlert('Couldn’t add photos', 'Please try again or choose the image from Files.'),
    });
  }, [addAttachments, attachmentPickBlocked, beginAttachmentPick, reportAttachmentLimit, reportMisplacedPick]);

  const takePhoto = useCallback(async () => {
    if (attachmentPickBlocked()) return;
    const reportCameraUnavailable = () => showAlert('Camera unavailable', 'Pulpo could not open the camera on this device.');
    if (attachmentsRef.current.length >= MAX_COMPOSER_ATTACHMENTS) {
      reportAttachmentLimit();
      return;
    }
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        showAlert(
          'Camera access is required',
          'Allow Pulpo to use the camera to capture an attachment.',
          permission.canAskAgain
            ? [{ text: 'OK' }]
            : [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Open Settings', onPress: () => void Linking.openSettings() },
              ],
        );
        return;
      }
    } catch {
      reportCameraUnavailable();
      return;
    }
    // Tracked only from here, so the permission prompt never leaves a placeholder behind it.
    await runAttachmentPick({
      begin: () => beginAttachmentPick('camera'),
      pick: async () => {
        const result = await withPickerRecovery(
          { kind: 'composer', scope: activeDraftRef.current?.scope ?? '', source: 'camera' },
          () => ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8 }),
        );
        return result.canceled ? null : result.assets[0] ?? null;
      },
      deliver: (asset) => {
        addAttachments([cameraPhotoAttachment(asset, `camera:${Crypto.randomUUID()}`)]);
      },
      misplaced: reportMisplacedPick,
      failed: reportCameraUnavailable,
    });
  }, [addAttachments, attachmentPickBlocked, beginAttachmentPick, reportAttachmentLimit, reportMisplacedPick]);

  // Android: a photo taken or picked while Android ended Pulpo joins the draft it was meant for.
  const pickerRecoveryReady = composerSyncReady
    && hydratedComposerScope === `${draftNamespace ?? 'local'}\u0000${currentLocalDraftId}`;
  useEffect(() => {
    if (!pickerRecoveryReady) return;
    return registerPickerRecovery({
      accepts: (target) => target.kind === 'composer' && target.scope === activeDraftRef.current?.scope,
      deliver: (target, assets) => {
        if (target.kind !== 'composer' || target.scope !== activeDraftRef.current?.scope) return;
        addAttachments(target.source === 'camera'
          ? assets.map((asset) => cameraPhotoAttachment(asset, `camera:${Crypto.randomUUID()}`))
          : libraryPhotoAttachments(assets, attachmentsRef.current.length, () => `photo:${Crypto.randomUUID()}`));
      },
    });
  }, [addAttachments, pickerRecoveryReady]);

  const preparePickedFiles = useCallback((assets: DocumentPicker.DocumentPickerAsset[], importFile: NonNullable<typeof importPickedFile>) => {
    const scope = activeDraftRef.current?.scope ?? null;
    // Files past the limit are not copied at all, and are reported once, as addAttachments does.
    const queued = preparingFilesRef.current.filter((placeholder) => placeholder.scope === scope).length;
    const room = Math.max(0, MAX_COMPOSER_ATTACHMENTS - attachmentsRef.current.length - queued);
    if (assets.length > room) {
      const overflow = assets.length - room;
      showAlert(
        'Attachment limit reached',
        `You can attach up to ${MAX_COMPOSER_ATTACHMENTS} items. ${overflow} ${overflow === 1 ? 'item was' : 'items were'} not added.`,
      );
    }
    const imports = pickedFileImports(assets.slice(0, room), scope, () => `import:${Crypto.randomUUID()}`);
    if (!imports.length) return;
    // A message edit can end while the file copies without changing the chat's draft scope.
    const checkTarget = guardAttachmentPick();
    updatePreparingFiles((current) => [...current, ...imports.map(({ source: _source, ...placeholder }) => placeholder)]);
    let draftChanged = false;
    const wanted = (item: PreparingAttachment) => preparingFilesRef.current.some((placeholder) => placeholder.id === item.id);
    void importPickedFiles(imports, importFile, wanted, (item, file) => {
      const stillWanted = wanted(item);
      updatePreparingFiles((current) => current.filter((placeholder) => placeholder.id !== item.id));
      if (!file) return;
      // Removed while it was copied, or the chat screen closed.
      if (!stillWanted) {
        releaseImportedFile(file.uri);
        return;
      }
      if (checkTarget() !== 'deliver') {
        releaseImportedFile(file.uri);
        draftChanged = true;
        return;
      }
      if (!addAttachments([importedFileAttachment(item.id, file)]).length) releaseImportedFile(file.uri);
    }).then((problems) => {
      if (draftChanged) problems.push('The draft changed before the files were ready. Choose them again.');
      if (problems.length) showAlert('Couldn’t attach files', problems.join('\n'));
    });
  }, [addAttachments, guardAttachmentPick, updatePreparingFiles]);

  const removePreparingFile = useCallback((id: string) => {
    updatePreparingFiles((current) => current.filter((placeholder) => placeholder.id !== id));
    Haptics.selectionAsync();
  }, [updatePreparingFiles]);
  const preparingScope = activeDraftRef.current?.scope ?? null;
  const visiblePreparingFiles = useMemo(
    () => preparingFiles.length ? preparingFiles.filter((placeholder) => placeholder.scope === preparingScope) : NO_PREPARING_ATTACHMENTS,
    [preparingFiles, preparingScope],
  );

  const pickFiles = useCallback(async () => {
    if (attachmentPickBlocked()) return;
    if (attachmentsRef.current.length >= MAX_COMPOSER_ATTACHMENTS) {
      reportAttachmentLimit();
      return;
    }
    const importFile = importPickedFile;
    await runAttachmentPick({
      // Guard the picker result here. Android tracks each background copy separately.
      begin: guardAttachmentPick,
      pick: async () => {
        const result = await DocumentPicker.getDocumentAsync({
          copyToCacheDirectory: !importFile,
          multiple: true,
          type: '*/*',
        });
        return result.canceled ? null : result.assets;
      },
      deliver: (assets) => {
        if (importFile) {
          preparePickedFiles(assets, importFile);
          return;
        }
        addAttachments(assets.map((asset) => {
          const localId = `file:${Crypto.randomUUID()}`;
          return {
            id: localId,
            localId,
            kind: attachmentKind(asset.name, asset.mimeType ?? 'application/octet-stream'),
            mimeType: asset.mimeType ?? 'application/octet-stream',
            name: asset.name,
            size: asset.size,
            uri: asset.uri,
            state: 'local' as const,
          };
        }));
      },
      misplaced: reportMisplacedPick,
      failed: () => showAlert(Platform.OS === 'android' ? 'Couldn’t open the file picker' : 'Couldn’t open Files', 'Please try choosing the file again.'),
    });
  }, [addAttachments, attachmentPickBlocked, guardAttachmentPick, preparePickedFiles, reportAttachmentLimit, reportMisplacedPick]);

  const pasteContext = useCallback(() => activeDraftRef.current?.scope ?? null, []);
  const pasteFiles = useCallback((pasted: PastedFiles, startedInScope: string | null) => {
    // Never let a slow paste land in a draft the user moved to meanwhile.
    if (startedInScope !== (activeDraftRef.current?.scope ?? null)) {
      if (pasted.files.length) showAlert('Couldn’t paste', 'The draft changed before the pasted files were ready. Paste them again.');
      return;
    }
    const result = pastedFileAttachments(pasted, () => Crypto.randomUUID(),
      useSessionStore.getState().config?.limits.maxAttachmentBytes);
    if (result.attachments.length) addAttachments(result.attachments);
    if (result.error) showAlert('Couldn’t paste', result.error);
  }, [addAttachments]);

  const armSubmittedTurnFollow = useCallback((): ChatFollowSnapshot => {
    submittedTurnFollowRevision.current += 1;
    const snapshot = {
      nearBottom: isNearBottom.current,
      autoFollow: shouldAutoFollow.current,
      readerInteracting: readerInteracting.current,
      tailPending: chatTailPending.current,
      revision: submittedTurnFollowRevision.current,
    };
    if (pendingFollowFrame.current !== null) {
      cancelAnimationFrame(pendingFollowFrame.current);
      pendingFollowFrame.current = null;
    }
    if (tailSettleTimer.current !== null) {
      clearTimeout(tailSettleTimer.current);
      tailSettleTimer.current = null;
    }
    // Sending explicitly asks to see the optimistic user row and the queued
    // assistant row. Hold this intent across keyboard/layout scroll events
    // until their final measured content height has settled.
    readerInteracting.current = false;
    setMaintainReaderAnchor(false);
    isNearBottom.current = true;
    shouldAutoFollow.current = true;
    chatTailPending.current = true;
    return snapshot;
  }, [setMaintainReaderAnchor]);

  const restoreSubmittedTurnFollow = useCallback((snapshot: ChatFollowSnapshot) => {
    // Direct reader interaction or navigation supersedes the send-time intent.
    if (snapshot.revision !== submittedTurnFollowRevision.current) return;
    if (pendingFollowFrame.current !== null) {
      cancelAnimationFrame(pendingFollowFrame.current);
      pendingFollowFrame.current = null;
    }
    if (tailSettleTimer.current !== null) {
      clearTimeout(tailSettleTimer.current);
      tailSettleTimer.current = null;
    }
    isNearBottom.current = snapshot.nearBottom;
    shouldAutoFollow.current = snapshot.autoFollow;
    setMaintainReaderAnchor(!snapshot.autoFollow);
    readerInteracting.current = snapshot.readerInteracting;
    chatTailPending.current = snapshot.tailPending;
  }, [setMaintainReaderAnchor]);

  const runShelfAction = async (action: () => Promise<void>) => {
    if (!showShelf || shelfBusyRef.current || sending || isDictationBusy() || hydratedDraftScopeRef.current !== activeDraftRef.current?.scope) return;
    shelfBusyRef.current = true; setShelfBusy(true); setShelfError(null);
    try { await action(); } catch (error) { setShelfError(error instanceof Error ? error.message : 'Could not save draft'); }
    finally { shelfBusyRef.current = false; setShelfBusy(false); }
  };
  // Shelving or restoring swaps the visible draft, which would orphan a photo still on its way to it.
  const transferShelf = (restoreId?: string) => isAttachmentPickPending() ? Promise.resolve() : runShelfAction(async () => {
    if (!shelf || !draftNamespace) return;
    const identity = activeDraftRef.current;
    const before = { content: inputStore.get(), attachments: durableShelfAttachments(draftNamespace, attachmentsRef.current) };
    const old = [...attachmentsRef.current];
    const isCurrent = () => shelfMounted.current && activeShelf.current === shelf && activeDraftRef.current === identity && inputStore.get() === before.content && attachmentsRef.current.length === old.length && attachmentsRef.current.every((a, index) => a.localId === old[index]?.localId);
    const restored = restoreId ? await shelf.restore(restoreId, before, isCurrent) : (await shelf.shelve(before.content, before.attachments, isCurrent), null);
    const after = restored ?? { content: '', attachments: [] };
    const next = shelfComposerAttachments(after.attachments);
    if (!isCurrent()) {
      if (after.content.trim() || after.attachments.length) await shelf.saveCopy(after.content, after.attachments);
      return;
    }
    if (identity) cacheComposerDraft(identity.scope, { body: after.content, attachments: next });
    // Invalidate the old upload owner. Any late completion cleans up its own
    // reservation; the shelf owns durable copies and its own upload attempts.
    for (const a of old) {
      if (a.localId.startsWith('import:')) releaseImportedFile(a.uri);
      latestAttachmentsRef.current.delete(a.localId); attachmentDraftOwnersRef.current.delete(a.localId);
    }
    draftSyncHandleRef.current.skipNextEdit();
    usedDictationRef.current = false;
    setComposerInput(after.content); setAttachments(next);
    draftSyncHandleRef.current.sync?.replaceShelfContent('new', { ...draftSyncHandleRef.current.sharedState, content: after.content,
      attachments: after.attachments.filter((a) => a.id).map((a) => ({ id: a.id!, name: a.name, mimeType: a.mimeType, size: a.size })) });
    setShelfCollapsed(false); Haptics.selectionAsync();
    if (restoreId) {
      placeComposerCursorAtEnd(after.content);
      requestAnimationFrame(() => composerInputRef.current?.focus());
    }
  });

  const toggleTemporary = async () => {
    if (chatId || messageCount || handoffBusyRef.current) return;
    // A pending pick is bound to this draft's scope; moving the draft would orphan its photos.
    if (sendingRef.current || messageEdit || shelfBusyRef.current || isDictationBusy() || isAttachmentPickPending()
      || hydratedDraftScopeRef.current !== activeDraftRef.current?.scope) return;
    const previous = activeDraftRef.current!;
    const identity = handoffIdentityRef.current;
    const nextId = localComposerDraftId(null, !temporary);
    const destination = { namespace: draftNamespace, draftId: nextId, scope: `${draftNamespace ?? 'local'}\u0000${nextId}` };
    const draft = activeDraftSnapshot();
    handoffBusyRef.current = true; setHandoffBusy(true);
    cacheComposerDraft(destination.scope, draft);
    // Move upload ownership before any asynchronous work can settle an upload.
    activeDraftRef.current = destination;
    for (const attachment of attachmentsRef.current) attachmentDraftOwnersRef.current.set(attachment.localId, destination);
    try {
      const coordinator = draftNamespace ? mobileComposerSync(draftNamespace) : null;
      const moveLocal = async () => {
        if (draftNamespace) {
          await saveDraft(draftNamespace, nextId, draft.body, draft.attachments);
          await saveDraft(draftNamespace, previous.draftId, '', []);
        }
        cacheComposerDraft(previous.scope, { body: '', attachments: [] });
        cacheComposerDraft(destination.scope, draft);
      };
      if (!temporary && coordinator) await coordinator.takeTemporary('new', moveLocal);
      else await moveLocal();
      if (!shelfMounted.current || handoffIdentityRef.current !== identity) return;
      if (temporary) await coordinator?.returnFromTemporary('new', {
        ...draftSyncHandleRef.current.sharedState, content: draft.body, temporary: false,
        attachments: draft.attachments.map((a) => latestAttachmentsRef.current.get(a.localId) ?? a).filter((a) => a.state === 'ready' && a.serverId)
          .map((a) => ({ id: a.serverId!, name: a.name, mimeType: a.mimeType, size: a.size ?? 0 })),
      });
      if (!shelfMounted.current || handoffIdentityRef.current !== identity) return;
      draftLoadRevisionRef.current += 1;
      hydratedDraftScopeRef.current = destination.scope;
      setHydratedComposerScope(destination.scope);
      onTemporaryChange(!temporary);
      Haptics.selectionAsync();
    } catch (error) {
      cacheComposerDraft(previous.scope, draft);
      if (shelfMounted.current && handoffIdentityRef.current === identity) {
        activeDraftRef.current = previous;
        for (const attachment of attachmentsRef.current) attachmentDraftOwnersRef.current.set(attachment.localId, previous);
        showAlert('Couldn’t change temporary mode', error instanceof Error ? error.message : 'Please try again.');
      }
    } finally {
      handoffBusyRef.current = false;
      if (shelfMounted.current) setHandoffBusy(false);
    }
  };

  const persistInactiveDraftAttachment = useCallback((attachment: ComposerAttachment) => {
    const owner = attachmentDraftOwnersRef.current.get(attachment.localId);
    if (!owner || owner.scope === activeDraftRef.current?.scope) return;
    const draft = cachedComposerDraft<ComposerAttachment>(owner.scope);
    if (!draft?.attachments.some((item) => item.localId === attachment.localId)) return;
    const updated = {
      ...draft,
      attachments: draft.attachments.map((item) => item.localId === attachment.localId ? attachment : item),
    };
    cacheComposerDraft(owner.scope, updated);
    if (owner.namespace && !owner.draftId.startsWith('temporary:') && attachment.state === 'ready' && attachment.serverId) {
      mobileComposerSync(owner.namespace)?.attachToInactiveDraft(owner.draftId, { id: attachment.serverId, name: attachment.name, mimeType: attachment.mimeType, size: attachment.size ?? 0 });
    }
    if (owner.namespace) void saveDraft(owner.namespace, owner.draftId, updated.body, updated.attachments);
  }, []);

  const uploadOne = useCallback((attachment: ComposerAttachment): Promise<PreparedAttachment | null> => {
    const current = latestAttachmentsRef.current.get(attachment.localId) ?? attachment;
    if (current.state === 'ready' && current.serverId) return Promise.resolve(current as PreparedAttachment);
    const active = activeUploadsRef.current.get(current.localId);
    if (active?.attempt === current.attempt) return active.promise;

    const uploadNamespace = draftNamespace;
    const assertUploadSession = async () => {
      const session = useSessionStore.getState();
      if (!session.user || session.status !== 'authenticated' || cacheNamespace(session.instanceUrl, session.user.id) !== uploadNamespace) {
        throw new Error('The attachment session ended.');
      }
    };
    const attempted = startUploadAttempt(current);
    latestAttachmentsRef.current.set(attempted.localId, attempted);
    setAttachments((values) => values.map((item) => item.localId === attempted.localId ? attempted : item));
    const promise = (async (): Promise<PreparedAttachment | null> => {
      try {
        const uploaded = await uploadAttachment({
          localId: attempted.localId,
          serverId: attempted.serverId,
          name: attempted.name,
          uri: attempted.uri,
          mimeType: attempted.mimeType,
          sizeBytes: attempted.size ?? 0,
          state: 'uploading',
        }, null, assertUploadSession);
        const settled = settleUploadSuccess({
          attempted,
          current: latestAttachmentsRef.current.get(attempted.localId),
          serverId: uploaded.id,
          patch: {
            mimeType: uploaded.mimeType,
            kind: attachmentKind(attempted.name, uploaded.mimeType),
          },
        });
        if (settled.disposition === 'cleanup') {
          void deleteUnreferencedAttachment(settled.serverId).catch(() => undefined);
          return null;
        }
        const ready = settled.item as PreparedAttachment;
        latestAttachmentsRef.current.set(ready.localId, ready);
        persistInactiveDraftAttachment(ready);
        setAttachments((values) => values.map((item) => item.localId === ready.localId ? ready : item));
        return ready;
      } catch (error) {
        const message = attachmentUploadErrorMessage(error);
        const failed = settleUploadFailure({
          attempted,
          current: latestAttachmentsRef.current.get(attempted.localId),
          error: message,
        });
        if (failed) {
          latestAttachmentsRef.current.set(failed.localId, failed);
          persistInactiveDraftAttachment(failed);
          setAttachments((values) => values.map((item) => item.localId === failed.localId ? failed : item));
        }
        return null;
      } finally {
        const inFlight = activeUploadsRef.current.get(attempted.localId);
        if (inFlight?.attempt === attempted.attempt) activeUploadsRef.current.delete(attempted.localId);
      }
    })();
    activeUploadsRef.current.set(attempted.localId, { attempt: attempted.attempt, promise });
    return promise;
  }, [draftNamespace, persistInactiveDraftAttachment, setAttachments]);

  useEffect(() => {
    for (const attachment of attachments) {
      if (attachment.state === 'local') void uploadOne(attachment);
    }
  }, [attachments, uploadOne]);

  const retryAttachment = useCallback((localId: string) => {
    const attachment = latestAttachmentsRef.current.get(localId);
    if (attachment && attachment.state !== 'uploading') void uploadOne(attachment);
  }, [uploadOne]);

  const removeComposerAttachment = useCallback((localId: string) => {
    setAttachments((current) => {
      const target = current.find((attachment) => attachment.localId === localId);
      const cleanupId = target && cleanupServerIdOnRemoval(target, messageEdit?.originalAttachmentIds);
      if (cleanupId) void deleteUnreferencedAttachment(cleanupId).catch(() => undefined);
      if (target?.localId.startsWith('import:')) releaseImportedFile(target.uri);
      latestAttachmentsRef.current.delete(localId);
      attachmentDraftOwnersRef.current.delete(localId);
      return current.filter((attachment) => attachment.localId !== localId);
    });
    Haptics.selectionAsync();
  }, [messageEdit, setAttachments]);

  const submitMessage = async () => {
    if ((chatId && !chatLoaded) || handoffBusyRef.current || sendingRef.current || isDictationBusy()) return;
    if (agentRestriction) {
      showAlert('Agent mode required', agentRestriction.message);
      return;
    }
    if (visiblePreparingFiles.length) {
      showAlert('Files still being added', 'Wait for the files to finish, then send again.');
      return;
    }
    const sendPolicy = attachmentSendPolicy(attachments, { editing: Boolean(messageEdit), preparing: isAttachmentPickPending() });
    if (!sendPolicy.allowed) {
      if (sendPolicy.reason === 'preparing') {
        // Send is disabled while a pick is pending; this only catches a tap that beat that render.
        showAlert('Still adding attachments', 'Wait for them to appear in the message, then send.');
        return;
      }
      showAlert(
        sendPolicy.reason === 'failed' ? 'Some files couldn’t upload' : 'Uploads still in progress',
        sendPolicy.reason === 'failed'
          ? 'Retry or remove the failed files, then send again.'
          : 'Wait for every attachment to finish before saving this edit.',
      );
      return;
    }
    sendingRef.current = true;
    setSending(true);
    let followSnapshot: ChatFollowSnapshot | null = null;
    const starting = captureStartingPresets();
    let startToken: number | null = null;
    const submittedDraft = { input: inputStore.get(), attachments: [...attachments], agentEnabled: activeAgentEnabled, usedDictation: usedDictationRef.current };
    const submittedDraftIdentity = activeDraftRef.current;
    const submittedSharedState = draftSyncHandleRef.current.sharedState;
    const restoreSubmittedDraft = () => {
      usedDictationRef.current = submittedDraft.usedDictation;
      setComposerInput(submittedDraft.input);
      setAttachments(restoreLatestDraft(submittedDraft.attachments, latestAttachmentsRef.current));
      draftOwnerRef.current = submittedDraft.attachments[0]?.ownerId ?? `draft:${Crypto.randomUUID()}`;
      requestAnimationFrame(() => composerInputRef.current?.focus());
    };
    try {
      if (messageEdit) {
        const prepared = await Promise.all(submittedDraft.attachments.map(uploadOne));
        if (messageEditChatIdRef.current !== chatId) return;
        if (prepared.some((attachment) => attachment === null)) {
          showAlert('Some files couldn’t upload', 'Retry or remove the failed files, then save again.');
          return;
        }
        const queueEdit = queueEditRef.current;
        if (queueEdit) {
          await mutateQueuedMessage(queueClient, queueEdit.namespace, queueEdit.chatId, queueEdit.id, {
            action: 'save_edit', input: composerMessageText(submittedDraft.input), modelId: model.id, presetSelections,
            agentMode: activeAgentEnabled, attachmentIds: (prepared as PreparedAttachment[]).map((item) => item.serverId),
          }, (prepared as PreparedAttachment[]).map((item) => ({ id: item.serverId, name: item.name, mimeType: item.mimeType, sizeBytes: item.size ?? 0 })));
          if (queueEditRef.current === queueEdit && messageEditChatIdRef.current === queueEdit.chatId) restoreComposer();
          return;
        }
        const accepted = await onEdit(
          { ...messageEdit.message, presetSelections },
          composerMessageText(submittedDraft.input),
          prepared as PreparedAttachment[],
          activeAgentEnabled,
        );
        if (accepted) {
          for (const attachment of submittedDraft.attachments) latestAttachmentsRef.current.delete(attachment.localId);
          if (messageEditChatIdRef.current === chatId) restoreComposer();
        }
        return;
      }
      const sharedDraftId = submittedDraftIdentity?.draftId ?? NEW_CHAT_DRAFT_ID;
      const accepted = await submitComposerDraft({
        submitted: { scope: submittedDraftIdentity?.scope ?? null, body: submittedDraft.input, attachments: submittedDraft.attachments },
        current: () => ({ scope: activeDraftRef.current?.scope ?? null, body: inputStore.get(), attachments: attachmentsRef.current }),
        prepare: async () => draftSyncHandleRef.current.sync?.prepareSubmission(sharedDraftId, submittedSharedState),
        send: () => {
          // Arm before onSend inserts its optimistic rows.
          if (!shouldQueueMessage(assistantStatus !== 'idle', queuedMessages.length)) followSnapshot = armSubmittedTurnFollow();
          startToken = beginStart(starting);
          return onSend(
            composerMessageText(submittedDraft.input),
            submittedDraft.attachments,
            { presetSelections, agentEnabled: activeAgentEnabled, temporary, autoExpire, usedDictation: submittedDraft.usedDictation, onStartDiscarded: () => discardStart(startToken) },
            async () => {
              const prepared = await Promise.all(submittedDraft.attachments.map(uploadOne));
              if (prepared.some((attachment) => attachment === null)) {
                throw new Error('Some files couldn’t upload. Retry or remove the failed files, then send again.');
              }
              return prepared as PreparedAttachment[];
            },
          );
        },
        clear: () => {
          draftSyncHandleRef.current.skipNextEdit();
          usedDictationRef.current = false;
          setComposerInput('');
          attachmentsRef.current = [];
          setAttachments([]);
          draftOwnerRef.current = `draft:${Crypto.randomUUID()}`;
          if (submittedDraftIdentity) {
            cacheComposerDraft(submittedDraftIdentity.scope, { body: '', attachments: [] });
            if (submittedDraftIdentity.namespace) void saveDraft(submittedDraftIdentity.namespace, sharedDraftId, '', []);
          }
        },
        canRestore: () => !draftSyncHandleRef.current.sync || draftSyncHandleRef.current.sync.canRestoreSubmission(sharedDraftId, submittedSharedState),
        restore: restoreSubmittedDraft,
        complete: async (revision) => { await draftSyncHandleRef.current.sync?.completeSubmission(sharedDraftId, submittedSharedState, revision ?? undefined); },
      });
      settleStart(startToken);
      if (!accepted) {
        if (followSnapshot) restoreSubmittedTurnFollow(followSnapshot);
        followSnapshot = null;
        return;
      }
      followSnapshot = null;
      const retainedAttachments = submittedDraftIdentity
        ? cachedComposerDraft<ComposerAttachment>(submittedDraftIdentity.scope)?.attachments ?? [] : [];
      for (const attachment of submittedDraft.attachments) {
        if ([...attachmentsRef.current, ...retainedAttachments].some((item) => item.localId === attachment.localId)) continue;
        if (attachment.localId.startsWith('import:')) releaseImportedFile(attachment.uri);
        latestAttachmentsRef.current.delete(attachment.localId);
        activeUploadsRef.current.delete(attachment.localId);
        attachmentDraftOwnersRef.current.delete(attachment.localId);
      }
    } catch (error) {
      settleStart(startToken);
      if (followSnapshot) restoreSubmittedTurnFollow(followSnapshot);
      if (error instanceof Error) reportChatFailure('Couldn’t send message', error, stableSubmitMessage);
      else showAlert('Couldn’t send message', 'Your complete draft was restored. Please try again.');
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const submitSuggestion = useCallback((message: string) => {
    // In a new chat a suggestion starts the chat, moving the draft a pending photo belongs to.
    if (isDictationBusy() || (!chatId && isAttachmentPickPending())) return;
    const followSnapshot = armSubmittedTurnFollow();
    const startToken = beginStart(captureStartingPresets());
    void onSend(message, [], { presetSelections, agentEnabled: activeAgentEnabled, temporary, autoExpire, onStartDiscarded: () => discardStart(startToken) }).then((accepted) => {
      settleStart(startToken);
      if (!accepted) restoreSubmittedTurnFollow(followSnapshot);
    }).catch((error) => {
      settleStart(startToken);
      restoreSubmittedTurnFollow(followSnapshot);
      reportChatFailure('Couldn’t send message', error);
    });
  }, [activeAgentEnabled, armSubmittedTurnFollow, autoExpire, onSend, presetSelections, chatId, restoreSubmittedTurnFollow, temporary, isDictationBusy, isAttachmentPickPending]);

  const nativeAgentTint = colorScheme === 'dark' ? '#BF5AF2' : '#AF52DE';
  const agentLabel = activeAgentEnabled ? 'Pulpo Agent' : 'Disabled';
  // The composer's Android menus keep their actions between renders, so their Compose hosts aren't sent new ones.
  const androidAttachmentActions = useMemo((): MaterialAction[] => [
    { label: 'Take photo', icon: 'camera', onPress: takePhoto },
    { label: 'Photos', icon: 'photo.on.rectangle', onPress: pickPhotos },
    // "Files" is also Android's own file manager: name the device and Pulpo's My files apart.
    { label: 'Upload from device', icon: 'arrow.up.doc', onPress: pickFiles },
    ...(filesAccess.available ? [{ label: 'From My files', icon: 'folder', onPress: showFileReferencePicker }] : []),
  ], [filesAccess.available, pickFiles, pickPhotos, showFileReferencePicker, takePhoto]);
  const androidPresetSections = useMemo(() => (prototypeModel?.presets ?? []).filter((preset) => preset.choices.length > 0).map((preset) => ({
    id: preset.id, title: preset.name,
    actions: preset.choices.map((choice) => ({
      id: choice.id, label: choice.label,
      selected: choice.id === presetSelections[preset.id],
      onPress: () => onSelectPreset(preset.id, choice.id),
    })),
  })), [onSelectPreset, presetSelections, prototypeModel]);
  const { available: filesAvailable, changeMode: filesChangeMode, setChangeMode: setFilesChangeMode, saved: filesAccessSaved } = filesAccess;
  const androidAgentSections = useMemo(() => canUseAgent ? [
    { id: 'agent', actions: [
      { label: 'Pulpo Agent', icon: 'bot', selected: activeAgentEnabled, onPress: () => selectAgent(true) },
      { label: 'Disabled', icon: 'bot-off', selected: !activeAgentEnabled, onPress: () => selectAgent(false) },
    ] },
    ...(filesAvailable ? [{
      id: 'file-changes', title: 'Changes to Files',
      actions: FILE_ACCESS_MODES.map((mode) => ({ id: mode, label: FILE_CHANGE_MODE_LABELS[mode].title, detail: FILE_CHANGE_MODE_LABELS[mode].detail, selected: filesChangeMode === mode, onPress: () => setFilesChangeMode(mode) })),
    }] : []),
    ...(filesAvailable && filesAccessSaved ? [{ id: 'files-access', actions: [{ label: 'Files access', icon: 'folder', onPress: () => setFilesAccessOpen(true) }] }] : []),
    ...(chatId && workspaceScreen && activeAgentEnabled ? [{ id: 'workspace-screen', actions: [{ label: 'Open screen', icon: 'desktopcomputer', onPress: () => openWorkspaceScreen(chatId) }] }] : []),
  ] : [
    { id: 'agent', actions: [{ label: 'Pulpo Agent', icon: 'bot-off', detail: agentAvailable ? 'Unavailable for this model.' : 'Unavailable on this Pulpo instance.', disabled: true, onPress: () => {} }] },
  ], [activeAgentEnabled, agentAvailable, canUseAgent, chatId, filesAccessSaved, filesAvailable, filesChangeMode, openWorkspaceScreen, selectAgent, setFilesChangeMode, workspaceScreen]);

  const updateBottomProximity = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const metrics = chatScrollMetrics(event, bottomAnchored);
    // A mouse wheel or touchpad scroll ends a text selection once the chat actually moves.
    const wheelStart = wheelScrollStartOffset.current;
    if (wheelStart !== null && Math.abs(metrics.offsetY - wheelStart) > WHEEL_SELECTION_CLEAR_DISTANCE) {
      wheelScrollStartOffset.current = null;
      clearTextSelection();
    }
    viewportMetrics.current = metrics;
    const nearBottom = isNearChatBottom(metrics);
    isNearBottom.current = nearBottom;
    // A newly selected chat initially reports offset zero before its rows have
    // finished measuring. Do not interpret that transient position as the
    // reader intentionally leaving the tail.
    if (chatTailPending.current) {
      setScrollToBottomVisible(false);
      return;
    }
    if (nearBottom) jumpingToBottom.current = false;
    setScrollToBottomVisible(!jumpingToBottom.current && !isNearChatBottom(metrics, CHAT_SCROLL_TO_BOTTOM_THRESHOLD));
    // Native measurement and anchor adjustments also emit scroll events. Only
    // an actual gesture ending may rearm following after the reader takes over.
  }, [bottomAnchored, setScrollToBottomVisible]);

  // Content can grow below a resting reader without emitting a scroll event.
  const readerTailDistance = useCallback(() => {
    if (!viewportMetrics.current) return 0;
    return chatBottomDistance({ ...viewportMetrics.current, contentHeight: measuredContentHeight.current || viewportMetrics.current.contentHeight });
  }, []);

  const cancelPendingFollow = useCallback(() => {
    if (pendingFollowFrame.current === null) return;
    cancelAnimationFrame(pendingFollowFrame.current);
    pendingFollowFrame.current = null;
  }, []);

  const cancelTailSettle = useCallback(() => {
    if (tailSettleTimer.current === null) return;
    clearTimeout(tailSettleTimer.current);
    tailSettleTimer.current = null;
  }, []);

  const scrollToMeasuredTail = useCallback((animated: boolean) => {
    // scrollToEnd relies on VirtualizedList's last-cell estimate, which can be
    // stale for one very tall native Markdown row. The measured content height
    // is clamped by the native scroll view and reliably reaches the real tail.
    listRef.current?.scrollToOffset({ animated, offset: bottomAnchored ? -transcriptTopInset.current : measuredContentHeight.current });
  }, [bottomAnchored]);

  const scheduleTailSettle = useCallback(() => {
    cancelTailSettle();
    // Static native Markdown can publish its final intrinsic height a frame or
    // two after FlatList's first measurement. Wait for a short quiet window,
    // then establish the true tail (including meta and branch controls).
    tailSettleTimer.current = setTimeout(() => {
      tailSettleTimer.current = null;
      if (!chatTailPending.current || readerInteracting.current) return;
      scrollToMeasuredTail(false);
      chatTailPending.current = false;
      isNearBottom.current = true;
      shouldAutoFollow.current = true;
    }, 180);
  }, [cancelTailSettle, scrollToMeasuredTail]);

  const beginReaderInteraction = useCallback(() => {
    if (chatId && hasTranscriptPositionObserver()) recordTranscriptPosition({ chatId, at: Date.now(), kind: 'readerStart' });
    submittedTurnFollowRevision.current += 1;
    readerInteracting.current = true;
    jumpingToBottom.current = false;
    setMaintainReaderAnchor(true);
    chatTailPending.current = false;
    shouldAutoFollow.current = false;
    cancelPendingFollow();
    cancelTailSettle();
  }, [cancelPendingFollow, cancelTailSettle, chatId, setMaintainReaderAnchor]);

  // Momentum continues the drag, so only a drag records where the gesture began.
  const beginReaderDrag = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    clearTextSelection();
    readerDragStartDistance.current = chatBottomDistance(chatScrollMetrics(event, bottomAnchored));
    readerDragged.current = true;
    beginReaderInteraction();
  }, [beginReaderInteraction, bottomAnchored]);

  // Android reports a mouse wheel or touchpad scroll as momentum with no drag before it, so that
  // scroll begins here.
  const beginReaderMomentum = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (Platform.OS === 'android' && !readerDragged.current) {
      const metrics = chatScrollMetrics(event, bottomAnchored);
      readerDragStartDistance.current = chatBottomDistance(metrics);
      // Lifting a finger after a long press also reports momentum without a drag, while the text it
      // selected must stay selected; only a scroll that moves the chat ends the selection.
      wheelScrollStartOffset.current = metrics.offsetY;
    }
    readerDragged.current = false;
    beginReaderInteraction();
  }, [beginReaderInteraction, bottomAnchored]);

  const endReaderInteraction = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    wheelScrollStartOffset.current = null;
    // Native layout/keyboard adjustments can emit an end event without a drag.
    if (!readerInteracting.current) return;
    if (chatId && hasTranscriptPositionObserver()) recordTranscriptPosition({ chatId, at: Date.now(), kind: 'readerEnd' });
    readerInteracting.current = false;
    updateBottomProximity(event);
    shouldAutoFollow.current = shouldResumeChatFollow(readerDragStartDistance.current, readerTailDistance());
    setMaintainReaderAnchor(!shouldAutoFollow.current);
  }, [chatId, readerTailDistance, setMaintainReaderAnchor, updateBottomProximity]);

  const followContentIfNeeded = useCallback(() => {
    const establishingChatTail = chatTailPending.current;
    // Native anchoring owns long transcripts. Explicit sends can request the
    // tail, but row measurement must never launch competing scroll corrections.
    if (bottomAnchored && !establishingChatTail) return;
    if (!shouldFollowChatContent(
      shouldAutoFollow.current && isNearBottom.current,
      readerInteracting.current || readerTouching.current,
      establishingChatTail,
    ) || pendingFollowFrame.current !== null) return;
    pendingFollowFrame.current = requestAnimationFrame(() => {
      pendingFollowFrame.current = null;
      if (!shouldFollowChatContent(
        shouldAutoFollow.current && isNearBottom.current,
        readerInteracting.current || readerTouching.current,
        chatTailPending.current,
      )) return;
      scrollToMeasuredTail(chatTailPending.current ? false : assistantStatus === 'idle');
    });
  }, [assistantStatus, bottomAnchored, scrollToMeasuredTail]);

  // Scroll events begin only once a finger moves, so a resting finger would
  // otherwise watch the reply keep scrolling beneath it. Android keeps the keyboard
  // until a drag or a tap away from the message, as its chat apps do.
  const beginReaderTouch = useCallback((event: GestureResponderEvent) => {
    // Android ends a text selection whenever the chat is touched away from it, so its toolbar never
    // lingers; the touch then selects, opens or scrolls as usual.
    if (Platform.OS !== 'android') dismissOnScreenKeyboard();
    else endTextSelectionForTouch(event.nativeEvent.pageX, event.nativeEvent.pageY);
    wheelScrollStartOffset.current = null;
    readerTouching.current = true;
    cancelPendingFollow();
    setMaintainReaderAnchor(true);
  }, [cancelPendingFollow, setMaintainReaderAnchor]);

  const endReaderTouch = useCallback(() => {
    if (!readerTouching.current) return;
    readerTouching.current = false;
    // A drag that took over this touch reports next and decides on its own end.
    requestAnimationFrame(() => {
      if (readerTouching.current || readerInteracting.current) return;
      if (shouldAutoFollow.current) shouldAutoFollow.current = readerTailDistance() <= CHAT_RESUME_FOLLOW_THRESHOLD;
      setMaintainReaderAnchor(!shouldAutoFollow.current);
      if (shouldAutoFollow.current) followContentIfNeeded();
    });
  }, [followContentIfNeeded, readerTailDistance, setMaintainReaderAnchor]);

  const jumpToBottom = useCallback(() => {
    void Haptics.selectionAsync();
    submittedTurnFollowRevision.current += 1;
    cancelPendingFollow();
    cancelTailSettle();
    readerInteracting.current = false;
    jumpingToBottom.current = true;
    isNearBottom.current = true;
    shouldAutoFollow.current = true;
    setMaintainReaderAnchor(false);
    setScrollToBottomVisible(false);
    scrollToMeasuredTail(true);
  }, [cancelPendingFollow, cancelTailSettle, scrollToMeasuredTail, setMaintainReaderAnchor, setScrollToBottomVisible]);

  const handleContentSizeChange = useCallback((_width: number, height: number) => {
    measuredContentHeight.current = height;
    // Android's single list keeps a short chat's free space in the list itself.
    if (!SINGLE_TRANSCRIPT_LIST) keyboardBlankSpace.value = chatKeyboardBlankSpace(chatViewportHeight.current, height);
    followContentIfNeeded();
    if (chatId && chatLoaded && measuredTranscriptId.current === chatId) onTranscriptReady(chatId);
    if (!chatTailPending.current) return;
    scheduleTailSettle();
  }, [chatId, chatLoaded, followContentIfNeeded, keyboardBlankSpace, onTranscriptReady, scheduleTailSettle]);

  useEffect(() => {
    submittedTurnFollowRevision.current += 1;
    isNearBottom.current = true;
    shouldAutoFollow.current = true;
    readerInteracting.current = false;
    readerTouching.current = false;
    viewportMetrics.current = null;
    jumpingToBottom.current = false;
    chatTailPending.current = !bottomAnchored;
    setMaintainReaderAnchor(false);
    setScrollToBottomVisible(false);
    measuredContentHeight.current = 0;
    keyboardBlankSpace.value = 0;
    cancelPendingFollow();
    cancelTailSettle();
    if (!bottomAnchored) scheduleTailSettle();
  }, [bottomAnchored, cancelPendingFollow, cancelTailSettle, chatId, draftNamespace, keyboardBlankSpace, scheduleTailSettle, setMaintainReaderAnchor, setScrollToBottomVisible]);

  useEffect(() => () => {
    cancelPendingFollow();
    cancelTailSettle();
  }, [cancelPendingFollow, cancelTailSettle]);

  const sendCalculation = !expired && !messageEdit && !dictationBusy && !sending && !queueBusy && !shelfBusy
    && model.id && chatLoaded && assistantStatus === 'idle' ? submitSuggestion : null;
  const renderMessage = useCallback(({ item }: { item: Message }) => (
    <View ref={latestMessageId !== undefined && item.id === latestMessageId ? latestRowRef : undefined} testID={`chat-message-${item.id}`} style={styles.transcriptColumn}>
      <MessageRow
        message={item}
        model={responseModel(item, models, model, modelsById)}
        onEdit={expired ? notifyExpiredTemporaryChat : handleMessageEditAction}
        onPreviewFile={openFilePreview}
        onPreviewImages={openImageViewer}
        onRegenerate={expired ? notifyExpiredTemporaryChat : onRegenerate}
        onContinue={expired ? notifyExpiredTemporaryChat : onContinue}
        onActivateBranch={expired ? notifyExpiredTemporaryChatAsync : onActivateBranch}
        onOpenChat={onOpenChat}
        onStop={onStop}
        sideRail={assistantSideRail}
        editingLocked={Boolean(messageEdit) || dictationBusy}
      />
    </View>
  ), [assistantSideRail, expired, handleMessageEditAction, latestMessageId, messageEdit, dictationBusy, model, models, modelsById, onActivateBranch, onContinue, onOpenChat, onRegenerate, onStop, openFilePreview, openImageViewer, styles.transcriptColumn]);

  const empty = isEmptyConversation && assistantStatus === 'idle';
  const headerAction = resolveChatHeaderAction(chatId, messageCount, temporary);
  const headerControl = resolveChatHeaderControl(headerAction, showAutoExpirationControl);
  const headerExpansionProgress = useSharedValue(headerControl.expanded ? 1 : 0);
  const stackedHeaderControl = verticalBar !== null;
  // Where the transcript comes to rest when scrolled to its start: below the
  // header, the stacked control's second item hanging under the header row,
  // and the status bar at the top of the vertical bar.
  const transcriptStart = Math.max(
    headerOverlayHeight + (stackedHeaderControl && headerControl.expanded ? 44 : 0),
    verticalBar?.statusBottom ?? 0,
  );
  const modelTriggerAnimatedStyle = useAnimatedStyle(() => Platform.OS === 'android' ? {
    // Match the available space between the 48 dp history/trailing targets.
    // Removing the hourglass frees 48 dp and moves the midpoint right by 24 dp.
    right: interpolate(headerExpansionProgress.value, [0, 1], [66, 114]),
  } : {
    // A stacked trailing control stays one item wide.
    transform: [{ translateX: stackedHeaderControl ? 22 : interpolate(headerExpansionProgress.value, [0, 1], [22, 0]) }],
  }, [stackedHeaderControl]);
  const loadingExistingChat = Boolean(chatId && isEmptyConversation && !chatLoaded);
  useEffect(() => {
    // Empty chats have no transcript list to emit a native layout event.
    if (chatId && chatLoaded && messageCount === 0) onTranscriptReady(chatId);
    else if (chatId && chatLoaded && measuredTranscriptId.current === chatId && measuredContentHeight.current > 0) onTranscriptReady(chatId);
  }, [chatId, chatLoaded, messageCount, onTranscriptReady]);
  // A response row in the transcript already shows its own pending state.
  const hasPendingAssistant = remoteAssistantStatus !== 'idle';
  const showPendingAssistant = assistantStatus === 'thinking' && !hasPendingAssistant;
  const pendingAssistantContent = useMemo(() => showPendingAssistant ? (
    <View style={[styles.assistantRow, styles.transcriptColumn]}>
      <AssistantFrame model={model} sideRail={assistantSideRail} time="now">
        <ResponsePendingIndicator />
      </AssistantFrame>
    </View>
  ) : null, [assistantSideRail, model, showPendingAssistant, styles.assistantRow, styles.transcriptColumn]);
  // Not folded into hasAttachments below: a pending pick is not draft content yet, and counting
  // it would turn Stop into a disabled Send while a response is generating.
  const pendingDraftPicks = pendingAttachmentPicks(attachmentPicks.picks, {
    scope: `${draftNamespace ?? 'local'}\u0000${currentLocalDraftId}`,
    editSession: messageEdit ? draftOwnerRef.current : null,
  });
  const preparingAttachments = pendingDraftPicks.length > 0 || visiblePreparingFiles.length > 0;
  const attachmentPolicy = attachmentSendPolicy(attachments, { editing: Boolean(messageEdit), preparing: preparingAttachments });
  const canSendWithoutTextCheck = Boolean(model.id)
    && (!chatId || chatLoaded)
    && !sending
    && !dictationBusy
    && !queueBusy
    && !expired
    && !agentRestriction
    && attachmentPolicy.allowed;
  const flatListContentContainerStyle = useMemo(() => ([styles.conversation, {
    paddingHorizontal: horizontalPadding,
    paddingTop: bottomAnchored ? composerReserve : Platform.OS === 'android' ? 16 : transcriptStart + 16,
    paddingBottom: bottomAnchored ? Platform.OS === 'android' ? 16 : transcriptStart + 16 : composerReserve,
  }]), [bottomAnchored, composerReserve, horizontalPadding, styles.conversation, transcriptStart]);
  const shelfQueueRows = useMemo(() => shelfRows.map((row) => ({ id: row.id, kind: 'shelf' as const, content: draftPreviewText(row.content).slice(0, 200),
    detail: [[...row.attachments.map((a) => a.name), ...draftReferenceNames(row.content)].join(', '), row.error || (row.status === 'uploading' ? 'Uploading…' : row.showPendingStatus ? 'Waiting to sync' : '')].filter(Boolean).join(' · '),
    status: row.status ?? '', isEditing: false, canEdit: !shelfBusy && !sending && !dictationBusy && !preparingAttachments, canDelete: !shelfBusy && !sending && !dictationBusy, canReorder: !shelfBusy && !sending && !dictationBusy,
    canRetry: row.status === 'failed' && !shelfBusy && !sending && !dictationBusy,
  })), [dictationBusy, preparingAttachments, sending, shelfBusy, shelfRows]);
  // The queue edit's id is set and cleared together with messageEdit, which recomputes these rows.
  const queuedMessageRows = useMemo(() => queuedMessages.map((item) => {
    const isEditing = queueEditRef.current?.id === item.id;
    const locked = dictationBusy || queueBusy || sending || item.status === 'dispatching' || Boolean(item.pendingSubmissionId && !item.localFailure) || expired;
    return {
      id: item.id,
      content: isEditing ? 'Editing queued message…' : draftPreviewText(item.content),
      isEditing,
      detail: [item.pendingSubmissionId && !item.localFailure ? 'Waiting to sync' : item.status === 'dispatching' ? 'Sending…' : item.status === 'editing' && !isEditing ? 'Editing on another device' : item.status === 'failed' && !item.error ? 'Couldn’t send. Edit to retry.' : '', [...item.attachments.map((attachment) => attachment.name), ...draftReferenceNames(item.content)].join(', '), item.error].filter(Boolean).join(' · '),
      status: item.pendingSubmissionId && !item.localFailure ? 'Waiting to sync' : item.status,
      canEdit: !locked && (!messageEdit || isEditing) && !queuedMessages.some((candidate) => candidate.status === 'editing' && candidate.id !== item.id),
      canDelete: !locked && !messageEdit,
      canReorder: !locked && !messageEdit && !queuedMessages.some((candidate) => Boolean(candidate.pendingSubmissionId) || candidate.status === 'editing'),
    };
  }), [dictationBusy, expired, messageEdit, queueBusy, queuedMessages, sending]);
  const selectWarnedModel = useCallback((id: string) => {
    const target = models.find((candidate) => candidate.id === id);
    if (target) onSelectModel(target);
  }, [models, onSelectModel]);
  const removeDraftReference = useCallback((id: string) => {
    updateComposerDraft(removeComposerReference(inputStore.get(), id));
  }, [inputStore, updateComposerDraft]);
  const addDraftReferences = useCallback((added: Parameters<typeof addComposerReferences>[1]) => {
    updateComposerDraft(addComposerReferences(inputStore.get(), added));
  }, [inputStore, updateComposerDraft]);
  const previewComposerImage = useCallback((index: number, origin?: AttachmentImageTransitionOrigin) => {
    const selected = attachments[index];
    if (selected) openImageViewer(attachments, selected, origin);
  }, [attachments, openImageViewer]);
  const turnOnAgent = useCallback(() => setAgentEnabled(true), [setAgentEnabled]);
  const handleTranscriptLayout = useCallback((event: LayoutChangeEvent) => {
    const previousWidth = chatViewportWidth.current;
    chatViewportWidth.current = event.nativeEvent.layout.width;
    chatViewportHeight.current = event.nativeEvent.layout.height;
    // Android: rotating or resizing the window rewraps every row. A reader following the end of the
    // chat stays there, as when the chat first opened, rather than where the rewrapped rows put them.
    if (Platform.OS === 'android' && previousWidth > 0 && previousWidth !== chatViewportWidth.current
      && shouldAutoFollow.current && !readerInteracting.current && !readerTouching.current) {
      setMaintainReaderAnchor(false);
      chatTailPending.current = true;
      setScrollToBottomVisible(false);
      scheduleTailSettle();
    }
    measuredTranscriptId.current = chatId;
    if (chatId && chatLoaded && measuredContentHeight.current > 0) onTranscriptReady(chatId);
    if (SINGLE_TRANSCRIPT_LIST) return;
    keyboardBlankSpace.value = chatKeyboardBlankSpace(
      chatViewportHeight.current,
      measuredContentHeight.current,
    );
  }, [chatId, chatLoaded, keyboardBlankSpace, onTranscriptReady, scheduleTailSettle, setMaintainReaderAnchor, setScrollToBottomVisible]);
  const handleComposerFocus = useCallback(() => {
    setQueueCollapsed(true);
    setShelfCollapsed(true);
  }, []);
  const handleComposerBlur = useCallback(() => {
    setQueueCollapsed(false);
    setShelfCollapsed(false);
    draftSyncHandleRef.current.flushDraft();
  }, []);
  const handleComposerTextChange = useCallback((value: string) => {
    updateComposerDraft(withComposerText(inputStore.get(), value));
  }, [inputStore, updateComposerDraft]);
  const composerEditable = !composerFocusSuppressed && !(messageEdit && sending);
  const composerPlaceholder = attachments.length > 0 ? 'Add a caption…' : messageEdit ? 'Edit message…' : temporary ? 'Temporary message…' : 'Message…';
  // Android: a draft taller than the composer shows offers a full-screen editor.
  const [composerOverflowing, setComposerOverflowing] = useState(false);
  const [composerExpanded, setComposerExpanded] = useState(false);
  const submitMessageRef = useRef(submitMessage);
  submitMessageRef.current = submitMessage;
  const stableSubmitMessage = useCallback(() => { void submitMessageRef.current(); }, []);
  // A hardware keyboard's Enter sends only when the send button would; it never stops a reply.
  const keyboardSubmitAllowed = useRef(false);
  keyboardSubmitAllowed.current = canSendWithoutTextCheck && !shelfBusy;
  const submitFromKeyboard = useCallback((): boolean => {
    if (!keyboardSubmitAllowed.current || (!inputStore.getHasText() && attachmentsRef.current.length === 0)) return false;
    stableSubmitMessage();
    return true;
  }, [inputStore, stableSubmitMessage]);
  const stopShortcutAvailable = stopShortcutEnabled && assistantStatus !== 'idle' && !messageEdit;
  useEffect(() => {
    setStopShortcutAvailable(stopShortcutAvailable);
    return () => setStopShortcutAvailable(false);
  }, [stopShortcutAvailable]);
  const transferShelfRef = useRef(transferShelf);
  transferShelfRef.current = transferShelf;
  const stableTransferShelf = useCallback(() => { void transferShelfRef.current(); }, []);
  // iOS ignores alert roles and live regions, so the status and errors shown here are spoken explicitly.
  useAccessibilityAnnouncement(assistantStatus !== 'idle' && `${model.name} is responding`);
  // Android's connection status is a live region, and its one-off sync failures are snackbars.
  useAccessibilityAnnouncement(Platform.OS === 'ios' && showConnectionBanner && (syncError ?? (connectionState === 'offline' ? 'Offline. Messages will send when Pulpo reconnects.' : 'Reconnecting to Pulpo')));
  useAccessibilityAnnouncement(expired && 'This temporary chat expired and is now read-only.');
  useAccessibilityAnnouncement(attachmentUploadError);
  useAccessibilityAnnouncement(agentRestriction?.message);
  // Android shows dictation errors in a snackbar, which announces itself.
  useAccessibilityAnnouncement(Platform.OS !== 'android' && dictation.error);
  useAccessibilityAnnouncement(modelCatalogFailed && 'Couldn’t load models');
  useAccessibilityAnnouncement(showShelf && shelfError);

  useEffect(() => {
    const target = headerControl.expanded ? 1 : 0;
    headerExpansionProgress.value = reduceMotion
      ? target
      : Platform.OS === 'android' ? withTiming(target, { duration: 220 })
      : withSpring(target, { damping: 18, stiffness: 220, mass: 0.8 });
  }, [headerControl.expanded, headerExpansionProgress, reduceMotion]);

  const emptyLandingContent = (
    <View style={styles.emptyState}>
      <Reanimated.View style={[
        styles.emptyIdentity,
        // Stays centered under the header's model menu, which keeps beside the vertical bar.
        verticalBar && { [verticalBar.side === 'right' ? 'paddingRight' : 'paddingLeft']: verticalBar.width },
        !scrollLanding && emptyStateAnimatedStyle,
      ]}>
        <View style={[styles.emptyModelLineWrap, Platform.OS === 'android' && { paddingTop: Math.max(40, 24 * fontScale + 16) }]}>
          <Reanimated.View
            accessible={temporary}
            accessibilityElementsHidden={!temporary}
            importantForAccessibility={temporary ? 'auto' : 'no-hide-descendants'}
            accessibilityLabel="Temporary chat"
            pointerEvents="none"
            style={[styles.temporaryLabel, Platform.OS === 'android' && styles.androidLandingBadge, temporaryLabelAnimatedStyle]}
          >
            {Platform.OS === 'android' ? <Icon name="ghost" size={18} color={temporaryColors.accent} /> : <Ghost color={colorScheme === 'dark' ? '#c4b5fd' : '#6d28d9'} size={14} strokeWidth={2} />}
            <Text style={[styles.temporaryLabelText, colorScheme === 'dark' && styles.temporaryLabelTextDark, Platform.OS === 'android' && { color: temporaryColors.accent }]}>Temporary</Text>
          </Reanimated.View>
          <Reanimated.View
            accessible={landingBadge?.kind === 'expiration'}
            accessibilityElementsHidden={landingBadge?.kind !== 'expiration'}
            importantForAccessibility={landingBadge?.kind === 'expiration' ? 'auto' : 'no-hide-descendants'}
            accessibilityLabel={landingBadge?.kind === 'expiration' ? `Chat expires in ${landingBadge.period}` : undefined}
            pointerEvents="none"
            style={[styles.temporaryLabel, Platform.OS === 'android' && styles.androidLandingBadge, expirationLabelAnimatedStyle]}
          >
            {Platform.OS === 'android' ? <Icon name="hourglass" size={18} color={COLORS.expiry} /> : <Hourglass color={colorScheme === 'dark' ? '#14B8A6' : '#0F766E'} size={14} strokeWidth={2} />}
            <Text style={styles.expirationLabelText}>
              {`Expires in ${expirationPeriod === 'disabled' ? '' : expirationPeriod}`}
            </Text>
          </Reanimated.View>

          <View style={[styles.emptyModelLine, accessibilityLayout && styles.emptyModelLineAccessible]}>
            <ModelMark model={model} size={48} />
            <Text accessibilityRole="header" maxFontSizeMultiplier={2} style={styles.emptyTitle}>{model.name}</Text>
          </View>
        </View>
        <View style={styles.emptyProviderLine}>
          <Text maxFontSizeMultiplier={2} style={styles.emptyProvider}>{modelCatalogFailed ? model.detail : modelSubtitle(model)}</Text>
          {model.dataRetention && <DataRetentionBadge tag={model.dataRetention} />}
        </View>
        {modelCatalogFailed ? (
          <View style={{ alignItems: 'center', marginTop: 16 }}>
            <MaterialButton label="Retry" icon="arrow.clockwise" variant="secondary" dense onPress={() => { void refetchModelCatalog(queueClient); }} />
          </View>
        ) : null}
      </Reanimated.View>
      {/* iOS retains its grid-based landing transition. Android centers from the
          actual keyboard lift, independently of this hidden grid measurement. */}
      <Reanimated.View
        accessibilityElementsHidden={!showPromptSuggestions}
        importantForAccessibility={showPromptSuggestions ? 'auto' : 'no-hide-descendants'}
        pointerEvents={showPromptSuggestions ? 'auto' : 'none'}
        style={[styles.suggestionReveal, suggestionsAnimatedStyle]}
      >
        <View
          onLayout={(event) => {
            suggestionGridHeight.value = Math.max(suggestionGridHeight.value, event.nativeEvent.layout.height);
          }}
          style={[styles.suggestionGrid, accessibilityLayout && styles.suggestionGridAccessible]}
        >
          {suggestions.map((suggestion, index) => (
            <SuggestedPromptButton
              accessible={accessibilityLayout}
              key={`${suggestion.id}:${index}`}
              label={suggestion.label}
              onPress={() => submitSuggestion(suggestion.message)}
              temporary={temporary}
            />
          ))}
        </View>
      </Reanimated.View>
    </View>
  );

  return (
    <Reanimated.View style={[styles.chatRoot, temporarySurfaceAnimatedStyle]}>
      <View style={[styles.flex, { marginLeft: foldMargin }, sideInsets]}>
      <View
        onLayout={(event) => {
          // Only iOS lays content out under the overlay; on Android the header is in the flow and
          // may fold away frame by frame, which must not re-render the chat each frame.
          if (Platform.OS === 'android') return;
          const height = event.nativeEvent.layout.height;
          setHeaderOverlayHeight((current) => current === height ? current : height);
        }}
        pointerEvents="box-none"
        style={[styles.chatHeaderOverlay, { paddingTop: insets.top }, verticalBar && { [verticalBar.side]: verticalBar.width }]}
      >
        {Platform.OS === 'ios' && (
          // Spans the whole pane, past the content inset, so tinted chats show no seam.
          <StatusBarGradientView style={{
            position: 'absolute',
            top: 0,
            left: -foldMargin - (verticalBar?.side === 'left' ? verticalBar.width : 0),
            right: verticalBar?.side === 'right' ? -verticalBar.width : 0,
            height: insets.top + 16,
          }} />
        )}
        {/* Screen readers start an open chat at its title; the screen shows no title bar. */}
        {chatHeading ? <RNText ref={chatHeadingRef} accessibilityRole="header" style={styles.chatTitleHeading}>{chatHeading}</RNText> : null}
        {/* Header */}
        <AppHeader edgeAligned style={verticalBar && styles.appHeaderBelowCorner} collapseStyle={Platform.OS === 'android' ? headerCollapseAnimatedStyle : undefined}>
          <RoundButton
            icon="line.3.horizontal"
            accessibilityLabel={persistentSidebar
              ? sidebarVisible ? 'Hide chats sidebar' : 'Show chats sidebar'
              : 'Open chats'}
            onPress={onTogglePanel}
            tinted={temporary}
          />
          <Reanimated.View pointerEvents="box-none" style={[styles.modelTriggerWrap, verticalBar && styles.modelTriggerBelowCorner, modelTriggerAnimatedStyle]}>
            {Platform.OS === 'ios' ? (
              <NativeModelMenu model={model} models={models} onSelectModel={onSelectModel} tinted={temporary} />
            ) : (
              <AndroidModelMenu model={model} models={models} onSelectModel={onSelectModel} />
            )}
          </Reanimated.View>
          <Reanimated.View
            pointerEvents="box-none"
            style={stackedHeaderControl ? styles.headerActionStacked : styles.headerActionExpanded}
          >
            <TemporaryChatHeaderControl
              axis={stackedHeaderControl ? 'vertical' : 'horizontal'}
              active={temporary}
              expanded={headerControl.expanded}
              expirationEnabled={autoExpire}
              leadingAction={headerControl.leadingAction}
              trailingAction={headerControl.trailingAction}
              onToggleExpiration={() => {
                onAutoExpirationChange(!autoExpire);
                Haptics.selectionAsync();
              }}
              onToggleTemporary={() => { void toggleTemporary(); }}
              onNewChat={onNewChat}
              onSave={onSaveTemporary}
              saveDisabled={expired}
              saving={savingTemporary}
            />
          </Reanimated.View>
        </AppHeader>

        {Platform.OS === 'android' ? <ConnectionStatus phase={realtimeConnectionPhase} offline={networkOffline} syncError={syncError} /> : showConnectionBanner && (
          <View style={[styles.connectionBanner, (connectionState === 'offline' || syncError) && styles.connectionBannerOffline]}>
            <Icon name={syncError ? 'exclamationmark.triangle' : connectionState === 'offline' ? 'wifi.slash' : 'arrow.triangle.2.circlepath'} size={12} color={connectionState === 'offline' || syncError ? COLORS.warning : COLORS.muted} />
            <Text style={styles.connectionBannerText}>{syncError ?? (connectionState === 'offline' ? 'Offline · messages will send when Pulpo reconnects' : 'Reconnecting to Pulpo…')}</Text>
          </View>
        )}
        {expired && (
          <View accessibilityRole="alert" style={[styles.connectionBanner, styles.temporaryExpiredBanner]}>
            <Icon name="clock.badge.xmark" size={12} color="#8B5CF6" />
            <Text style={styles.connectionBannerText}>This temporary chat expired and is now read-only.</Text>
          </View>
        )}

      </View>

      <View style={styles.flex}>
      <View
        style={[styles.flex, openingChatId ? { opacity: 0 } : null]}
        pointerEvents={openingChatId ? 'none' : 'auto'}
        importantForAccessibility={openingChatId ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={Boolean(openingChatId)}
      >
      {loadingExistingChat ? Platform.OS === 'android' ? (
        <Reanimated.View style={[styles.emptyConversation, styles.chatContent, { paddingHorizontal: horizontalPadding, paddingTop: 16 }, landingPaddingAnimatedStyle]}>
          {chatLoadIssue === 'error' && expired ? (
            <LoadStateNotice icon="clock.badge.xmark" title="This temporary chat expired" message="Its messages are no longer available." />
          ) : chatLoadIssue === 'offline' ? (
            <LoadStateNotice icon="wifi.slash" title="Not available offline" message="This chat will load when Pulpo reconnects." />
          ) : chatLoadIssue === 'error' ? (
            <LoadStateNotice
              icon="exclamationmark.circle"
              title="Couldn’t load this chat"
              message="Check your connection and try again."
              actionLabel="Retry"
              onAction={() => { if (chatId) void refetchChatDetail(queueClient, chatId); }}
            />
          ) : (
            <LoadStateNotice loading title="Loading conversation…" />
          )}
        </Reanimated.View>
      ) : (
        <View
          accessibilityLabel="Loading conversation"
          accessibilityRole="progressbar"
          style={[styles.emptyConversation, styles.chatContent, { paddingHorizontal: horizontalPadding, paddingTop: headerOverlayHeight + 16 }]}
        >
          <ActivityIndicator color={COLORS.muted} />
        </View>
      ) : empty ? (
        scrollLanding ? (
          <ScrollView
            alwaysBounceVertical
            contentContainerStyle={[styles.emptyConversationAccessible, { paddingHorizontal: horizontalPadding, paddingTop: Platform.OS === 'android' ? 16 : transcriptStart + 16 }]}
            keyboardDismissMode={Platform.OS === 'android' ? (hardwareKeyboard ? 'none' : 'on-drag') : 'interactive'}
            keyboardShouldPersistTaps="handled"
            onTouchStart={Platform.OS === 'android' ? undefined : dismissOnScreenKeyboard}
            showsVerticalScrollIndicator={false}
            style={[styles.flex, styles.chatContent]}
          >
            {emptyLandingContent}
            {Platform.OS === 'android' ? <Reanimated.View style={scrollLandingSpacerAnimatedStyle} /> : null}
          </ScrollView>
        ) : (
          // Normal-size landing stays outside a scroll view so keyboard focus
          // cannot retain a stale offset and clip the identity.
          // Android closes the keyboard once a tap ends, so a suggestion doesn't move under the finger.
          <Reanimated.View onTouchStart={Platform.OS === 'android' ? undefined : dismissOnScreenKeyboard} onTouchEnd={Platform.OS === 'android' ? dismissOnScreenKeyboard : undefined} style={[styles.emptyConversation, styles.chatContent, { paddingHorizontal: horizontalPadding, paddingTop: Platform.OS === 'android' ? 16 : headerOverlayHeight + 16 }, landingPaddingAnimatedStyle]}>
            {emptyLandingContent}
          </Reanimated.View>
        )
      ) : (
        <CalculatorSendContext.Provider value={sendCalculation}>
          <QuizComposerContext.Provider value={expired ? null : appendToComposer}>
            <ReplyComposerContext.Provider value={expired || messageEdit ? null : quoteInComposer}>
              <ChatColumnWidthContext.Provider value={chatColumnWidth}>
                <MessageReportsContext.Provider value={!expired}>
                  <ChatTranscript
                    key={`${draftNamespace}:${chatId ?? 'unsaved-chat'}:${bottomAnchored}`}
                    chatId={chatId}
                    chatModelId={chatModelId}
                    openingTransition={transcriptTransitionActive && openingChatId === chatId}
                    measuredTranscriptId={measuredTranscriptId}
                    readerAnchor={readerAnchor}
                    listRef={listRef}
                    contentContainerStyle={flatListContentContainerStyle}
                    pendingContent={pendingAssistantContent}
                    onFreeSpaceChange={SINGLE_TRANSCRIPT_LIST ? updateTranscriptFreeSpace : undefined}
                    onContentSizeChange={handleContentSizeChange}
                    onLayout={handleTranscriptLayout}
                    onMomentumScrollBegin={beginReaderMomentum}
                    onMomentumScrollEnd={endReaderInteraction}
                    onScroll={updateBottomProximity}
                    onScrollBeginDrag={beginReaderDrag}
                    onScrollEndDrag={endReaderInteraction}
                    onTouchCancel={endReaderTouch}
                    onTouchEnd={endReaderTouch}
                    onTouchStart={beginReaderTouch}
                    renderItem={renderMessage}
                    renderScrollComponent={renderChatScrollComponent}
                    // Android fades its scrollbar in while the chat scrolls, as Material lists do. On iOS a mouse or
                    // touchpad scrolls without touching, so it shows where in the chat it is.
                    showsVerticalScrollIndicator={Platform.OS === 'android' || pointerAttached}
                  />
                </MessageReportsContext.Provider>
              </ChatColumnWidthContext.Provider>
            </ReplyComposerContext.Provider>
          </QuizComposerContext.Provider>
        </CalculatorSendContext.Provider>
      )}

      </View>
      {openingChatId ? (
        <View
          pointerEvents="none"
          style={[styles.chatOpeningOverlay, {
            top: Platform.OS === 'android' ? 36 : transcriptStart + 36,
            // Absolute, so the pane's side insets don't move it; it keeps clear of them itself.
            left: horizontalPadding + (sideInsets?.paddingLeft ?? 0),
            right: horizontalPadding + (sideInsets?.paddingRight ?? 0),
          }]}
        >
          <View
            testID={`chat-opening-${openingChatId}`}
            accessibilityRole="progressbar"
            accessibilityLabel="Loading messages"
            style={[styles.transcriptColumn, styles.chatOpeningPlaceholder]}
          >
            <View accessible={false} style={[styles.chatOpeningLine, { width: '58%' }]} />
            <View accessible={false} style={styles.chatOpeningLine} />
            <View accessible={false} style={[styles.chatOpeningLine, { width: '82%' }]} />
          </View>
        </View>
      ) : null}
      </View>

      {/* Positioned against the pane's edges, which its side insets don't move, so it keeps clear of them itself. */}
      <KeyboardStickyView enabled={keyboardLayoutEnabled} offset={keyboardOffset} style={[styles.composerSticky, sideInsets && { left: sideInsets.paddingLeft, right: sideInsets.paddingRight }]}>
        {Platform.OS === 'android' && <Reanimated.View pointerEvents="none" style={[StyleSheet.absoluteFill, sideInsets && { left: -sideInsets.paddingLeft, right: -sideInsets.paddingRight }, temporarySurfaceAnimatedStyle]} />}
        <ScrollToBottomButton visible={scrollToBottomVisible && !empty && !loadingExistingChat && !openingChatId} onPress={jumpToBottom} />
        <View
          onLayout={({ nativeEvent: { layout } }) => {
            // The resting composer is already covered by the transcript's static
            // padding. Let the keyboard controller lift only the additional height,
            // using the same at-end behavior for queue expansion and multiline drafts.
            const reserve = Platform.OS === 'android'
              ? composerTranscriptReserve(layout.height, CHAT_COMPOSER_MESSAGE_GAP, CHAT_COMPOSER_BOTTOM_PADDING)
              : CHAT_COMPOSER_BOTTOM_PADDING;
            composerPadding.value = Math.max(0, layout.height + CHAT_COMPOSER_MESSAGE_GAP - reserve);
            if (Platform.OS === 'android') setMeasuredComposerReserve(reserve);
            composerHeight.value = layout.height;
            reportComposerHeight(layout.height);
          }}
          style={[styles.composerWrap, styles.chatContent, { paddingHorizontal: Math.max(12, horizontalPadding - 6), paddingBottom: Math.max(insets.bottom, 10) }]}
        >
            <ComposerSurface
              interactive
              style={[styles.composer, Platform.OS === 'android' && { borderRadius: 24 }, compactChatWindow && styles.composerCompact]}
              surfaceStyle={temporaryComposerAnimatedStyle}
              tintColor={temporary ? colorScheme === 'dark' ? 'rgba(88,28,135,0.32)' : 'rgba(175,82,222,0.16)' : undefined}
            >
              <SpeechPlayerBar />
              {showShelf && <ComposerQueueSection
                visible={shelfRows.length > 0}
                title={`Shelved · ${shelfRows.length}`} subject="shelved drafts" collapsed={shelfCollapsed}
                onToggle={() => setShelfCollapsed((value) => !value)}
              >
                <QueuedMessagesView maxHeight={Math.min(200, windowHeight * 0.25)} style={styles.composerQueueRows}
                  rows={shelfQueueRows}
                  onAction={({ nativeEvent: action }) => {
                    if (action.action === 'edit') void transferShelf(action.id);
                    else if (action.action === 'delete') void runShelfAction(() => shelf!.delete(action.id));
                    else if (action.action === 'retry') void runShelfAction(() => shelf!.retry());
                    else if (action.targetMessageId && action.edge) void runShelfAction(() => shelf!.reorder(action.id, action.targetMessageId!, action.edge!));
                  }} />
              </ComposerQueueSection>}
              {showShelf && shelfError && <Text accessibilityRole="alert" style={styles.attachmentErrorText}>{shelfError}</Text>}
                <ComposerQueueSection
                  visible={queuedMessages.length > 0}
                  title="Queued" subject="queued messages" collapsed={queueCollapsed}
                  onToggle={() => setQueueCollapsed((value) => !value)}
                  failed={queuedMessages.some((item) => item.status === 'failed' || Boolean(item.localFailure))}
                >
                    <QueuedMessagesView
                      maxHeight={Math.min(200, windowHeight * 0.25)}
                      style={styles.composerQueueRows}
                      rows={queuedMessageRows}
                      onAction={({ nativeEvent: action }) => {
                        const item = queuedMessages.find((candidate) => candidate.id === action.id);
                        if (!item || isDictationBusy() || queueBusy || sending || expired || item.status === 'dispatching' || (item.pendingSubmissionId && !item.localFailure)) return;
                        if (messageEdit) {
                          if (action.action === 'edit' && queueEditRef.current?.id === item.id) void cancelMessageEdit();
                          return;
                        }
                        if (action.action === 'edit') {
                          void beginQueueEdit(item);
                        } else if (chatId && draftNamespace) {
                          if (action.action === 'delete') {
                            void runQueueAction(() => mutateQueuedMessage(queueClient, draftNamespace, chatId, item.id, { action: 'delete' }));
                          } else if (action.targetMessageId && action.edge) {
                            const targetMessageId = action.targetMessageId;
                            const edge = action.edge;
                            void runQueueAction(() => mutateQueuedMessage(queueClient, draftNamespace, chatId, item.id, { action: 'reorder', targetMessageId, edge }));
                          }
                        }
                      }}
                    />
                </ComposerQueueSection>
              {/* New chats only; it renders nothing where the app doesn't show credits. */}
              {empty && !temporary ? <SignupPromoBanner /> : null}
              <ModelWarningBanner model={prototypeModel} onSelectModel={selectWarnedModel} />
              {messageEdit ? (
                <View style={styles.messageEditBanner}>
                  <Icon name="pencil" size={12} color={COLORS.muted} />
                  <Text style={styles.messageEditBannerText}>{queueEditRef.current ? 'Editing queued message' : 'Editing message'}</Text>
                  <AppPressable accessibilityLabel="Cancel message edit" accessibilityRole="button" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} disabled={sending || dictationBusy} onPress={cancelMessageEdit}>
                    <Text style={styles.messageEditCancel}>Cancel</Text>
                  </AppPressable>
                </View>
              ) : null}
              <AttachmentStrip
                attachments={attachments}
                preparing={visiblePreparingFiles}
                onRemovePreparing={removePreparingFile}
                pendingPicks={pendingDraftPicks.filter((pick) => pick.revealed)}
                onCancelPick={dismissAttachmentPick}
                references={filesAccess.available ? composerFileReferences : undefined}
                filesNamespace={filesNamespace}
                onRemoveReference={removeDraftReference}
                onPreviewFile={openFilePreview}
                onPreviewImage={previewComposerImage}
                onRetry={retryAttachment}
                onRemove={removeComposerAttachment}
              />
              <FileReferenceBar
                namespace={filesNamespace}
                references={composerFileReferences}
                available={filesAccess.available}
                agentActive={activeAgentEnabled}
                canUseAgent={canUseAgent}
                onTurnOnAgent={turnOnAgent}
                onAdd={addDraftReferences}
              />
              {attachmentUploadError ? (
                <Text accessibilityRole="alert" style={styles.attachmentErrorText}>
                  {attachmentUploadError}
                </Text>
              ) : null}
              {agentRestriction ? (
                <View style={styles.attachmentRestriction}>
                  <Text accessibilityRole="alert" style={styles.attachmentRestrictionText}>{agentRestriction.message}</Text>
                  {agentRestriction.state === 'enable_agent' ? (
                    <AppPressable accessibilityRole="button" accessibilityLabel="Enable Agent" hitSlop={TEXT_BUTTON_HIT_SLOP} style={styles.textButton} onPress={() => selectAgent(true)}>
                      <Text style={styles.attachmentRestrictionAction}>Enable Agent</Text>
                    </AppPressable>
                  ) : null}
                </View>
              ) : null}
              {dictation.error && Platform.OS !== 'android' ? <Text accessibilityRole="alert" style={styles.attachmentErrorText}>{dictation.error}</Text> : null}
              {sendUnavailableHint ? <Text style={[styles.attachmentErrorText, { color: COLORS.muted }]}>{sendUnavailableHint}</Text> : null}
              <ComposerDraftSync
                inputStore={inputStore}
                draftNamespace={draftNamespace}
                draftId={currentLocalDraftId}
                attachments={attachments}
                modelId={model.id}
                presetSelections={presetSelections}
                agentEnabled={agentEnabled}
                temporary={temporary}
                autoExpire={autoExpire}
                hydrated={!handoffBusy && hydratedComposerScope === `${draftNamespace ?? 'local'}\u0000${currentLocalDraftId}`}
                paused={Boolean(messageEdit || shelfBusy)}
                editing={Boolean(messageEdit)}
                handoffBusy={handoffBusy}
                preservedComposerRef={preservedComposerRef}
                activeDraftRef={activeDraftRef}
                hydratedDraftScopeRef={hydratedDraftScopeRef}
                handoffBusyRef={handoffBusyRef}
                attachmentsRef={attachmentsRef}
                onApplyRemote={handleRemoteComposerState}
                onSharedModel={handleSharedModelConfirmed}
                onSyncReadyChange={setComposerSyncReady}
                handleRef={draftSyncHandleRef}
              />
              <View style={[styles.composerInputRow, showShelf && styles.composerShelfInputRow]}>
                <ComposerTextField
                  inputStore={inputStore}
                  composerInputRef={composerInputRef}
                  editable={composerEditable}
                  fontScale={fontScale}
                  placeholder={composerPlaceholder}
                  placeholderTextColor={COLORS.muted}
                  onFocus={handleComposerFocus}
                  onBlur={handleComposerBlur}
                  onChangeComposerText={handleComposerTextChange}
                  onPasteFiles={pasteFiles}
                  pasteContext={pasteContext}
                  onOverflowChange={setComposerOverflowing}
                  onSubmitKey={Platform.OS === 'android' ? submitFromKeyboard : undefined}
                />
                {composerOverflowing ? <View style={styles.composerExpand}><MaterialIconButton label="Expand message" icon="open_in_full" onPress={() => setComposerExpanded(true)} /></View> : null}
                {showShelf && (
                  <ComposerShelfAction
                    inputStore={inputStore}
                    hasAttachments={attachments.length > 0}
                    preparingAttachments={preparingAttachments}
                    shelfBusy={shelfBusy}
                    sending={sending}
                    dictationBusy={dictationBusy}
                    onTransferShelf={stableTransferShelf}
                  />
                )}
              </View>
              <View style={[styles.composerBar, showShelf && styles.composerShelfBar]}>
                <Reanimated.View
                  accessibilityElementsHidden={dictationBusy}
                  importantForAccessibility={dictationBusy ? 'no-hide-descendants' : 'auto'}
                  pointerEvents={dictationBusy ? 'none' : 'auto'}
                  style={[styles.composerToolbar, composerToolbarStyle]}
                >
                {Platform.OS === 'ios' ? (
                  <NativeAttachmentMenu onTakePhoto={takePhoto} onPickFiles={pickFiles} onPickPhotos={pickPhotos} onAddFromFiles={filesAccess.available ? showFileReferencePicker : undefined} />
                ) : (
                  <MaterialMenu label="Add attachment" icon="plus" actions={androidAttachmentActions} />
                )}
                {hasGenerationPresets && (Platform.OS === 'ios' ? (
                  <SwiftUIHost ignoreSafeArea="all" matchContents style={styles.effortMenuHost}>
                    <SwiftUIMenu
                      label={presetLabel}
                      modifiers={[
                        buttonBorderShape('capsule'),
                        controlSize('regular'),
                        swiftUIAccessibilityLabel(`Generation options, ${presetLabel}`),
                        swiftUIAccessibilityInputLabels(['Options', 'Generation options']),
                        swiftUIAccessibilityHint('Opens chat preset choices'),
                        ...glassButtonStyle('glass'),
                      ]}
                    >
                      {(prototypeModel?.presets ?? []).map((preset) => (
                        <SwiftUISection key={preset.id} title={preset.name}>
                          <NativeMenuPicker
                            label={preset.name}
                            selection={presetSelections[preset.id]}
                            // Choice icons are web icon names, not SF Symbols; the menu shows labels only.
                            options={preset.choices.map((choice) => ({ id: choice.id, label: choice.label }))}
                            onSelect={(choiceId) => onSelectPreset(preset.id, choiceId)}
                          />
                        </SwiftUISection>
                      ))}
                    </SwiftUIMenu>
                  </SwiftUIHost>
                ) : (
                  <MaterialMenu label={`Generation options, ${presetLabel}`} text={presetLabel} compact icon="chevron.down" sections={androidPresetSections} />
                ))}
                {Platform.OS === 'ios' ? (
                  <AgentModeMenuView
                    key={`${draftNamespace ?? ''}:${chatId ?? ''}:${temporary ? '1' : '0'}:${model.id}:${messageEdit?.message.id ?? ''}:${queueEditRef.current?.id ?? ''}`}
                    style={styles.nativeAgentHost}
                    enabled={activeAgentEnabled}
                    revision={agentSelection.revision}
                    available={canUseAgent}
                    hint={!agentAvailable ? 'Unavailable on this Pulpo instance.' : !model.agentEnabled ? 'Unavailable for this model.' : 'Opens agent choices'}
                    onSelectionChange={setAgentSelection}
                    files={filesAccess.available ? {
                      changeMode: filesAccess.changeMode,
                      onChangeMode: filesAccess.setChangeMode,
                      onOpenAccess: filesAccess.saved ? () => setFilesAccessOpen(true) : undefined,
                    } : undefined}
                  />
                ) : (
                  // An unavailable agent keeps the menu open to a disabled entry that says why.
                  <MaterialMenu label={canUseAgent ? `Agent options, ${agentLabel}` : 'Agent options, unavailable'} icon={activeAgentEnabled ? 'bot' : 'bot-off'} color={activeAgentEnabled ? nativeAgentTint : undefined} sections={androidAgentSections} />
                )}
                <View style={styles.flex} />
                {dictationEnabled && (Platform.OS === 'ios'
                  ? <NativeComposerIconButton label="Dictate" systemImage="mic" disabled={dictationDisabled} onPress={dictation.start} />
                  : <MaterialIconButton label="Dictate" icon="mic" disabled={dictationDisabled} onPress={dictation.start} />)}
                <ComposerSubmitAction
                  inputStore={inputStore}
                  hasAttachments={attachments.length > 0}
                  assistantStatus={assistantStatus}
                  editingMessage={Boolean(messageEdit)}
                  editingQueue={Boolean(queueEditRef.current)}
                  canSendWithoutTextCheck={canSendWithoutTextCheck}
                  dictationBusy={dictationBusy}
                  shelfBusy={shelfBusy}
                  onStop={onStop}
                  onSubmit={stableSubmitMessage}
                />
                </Reanimated.View>
                {dictationBusy && (
                  <LiveDictationStrip
                    phase={dictation.phase}
                    clock={dictation.levels}
                    source={dictation.levels}
                    colors={{ text: COLORS.text, muted: COLORS.muted, warning: COLORS.warning }}
                    leading={Platform.OS === 'ios'
                      ? <DictationCancelButton color={COLORS.text} disabled={dictation.phase === 'cancelling'} onPress={dictation.cancel} />
                      : <MaterialIconButton label="Cancel dictation" icon="xmark" disabled={dictation.phase === 'cancelling'} onPress={dictation.cancel} />}
                    trailing={Platform.OS === 'ios'
                      ? <NativeComposerIconButton label="Finish dictation" systemImage="checkmark" prominent disabled={dictation.phase !== 'recording'} onPress={dictation.stop} />
                      : <MaterialIconButton label="Finish dictation" icon="checkmark" prominent disabled={dictation.phase !== 'recording'} onPress={dictation.stop} />}
                    finish={{ label: 'Finish dictation', disabled: dictation.phase !== 'recording', onFinish: dictation.stop }}
                  />
                )}
              </View>
            </ComposerSurface>
        </View>
      </KeyboardStickyView>
      </View>

      {composerExpanded ? <ComposerExpandedEditor
        inputStore={inputStore}
        editable={composerEditable}
        placeholder={composerPlaceholder}
        maxFontSizeMultiplier={COMPOSER_MAX_FONT_SIZE_MULTIPLIER}
        maxAttachmentBytes={useSessionStore.getState().config?.limits.maxAttachmentBytes}
        onChangeText={handleComposerTextChange}
        onFocus={handleComposerFocus}
        onBlur={handleComposerBlur}
        onPasteFiles={pasteFiles}
        pasteContext={pasteContext}
        onSubmitKey={() => { if (submitFromKeyboard()) setComposerExpanded(false); }}
        onClose={(selection) => {
          setComposerExpanded(false);
          inputStore.setNativeSelection(selection);
          // Back in the composer with the keyboard up, ready to carry on or send.
          requestAnimationFrame(() => composerInputRef.current?.focus());
        }}
      /> : null}
      {filesAccessOpen && filesAccess.available && filesAccess.saved ? (
        <ChatFilesAccessSheet
          namespace={filesNamespace}
          access={filesAccess}
          onClose={() => setFilesAccessOpen(false)}
          onOpen={(href) => {
            setFilesAccessOpen(false);
            openFilesLinkInApp(href, useSessionStore.getState().instanceUrl);
          }}
        />
      ) : null}
      <AttachmentImageViewer
        initialIndex={imageViewer?.initialIndex ?? 0}
        items={imageViewer?.attachments ?? []}
        onClose={() => setImageViewer(null)}
        onSave={Platform.OS === 'android' && supportsSaveToDevice ? saveImagePreview : undefined}
        onShare={shareImagePreview}
        origin={imageViewer?.origin}
        reduceMotion={reduceMotion}
        reduceTransparency={reduceTransparency}
        resolveUri={resolvePreviewImageUri}
        saveLabel={supportsSaveToPhotos ? 'Save to gallery' : saveFileToDeviceLabel}
        thumbnail={Platform.OS === 'android' ? PREVIEW_THUMBNAILS : undefined}
        visible={Boolean(imageViewer)}
      />
      {Platform.OS === 'android' ? <FileImagePreviewHost reduceMotion={reduceMotion} reduceTransparency={reduceTransparency} /> : null}
      <LazyWorkspaceScreenHost />
    </Reanimated.View>
  );
});

function NativeDrawerSearch({ value, focused, onChange, onFocusChange, fieldRef }: { value: string; focused: boolean; onChange: (value: string) => void; onFocusChange: (focused: boolean) => void; fieldRef: RefObject<SwiftUITextFieldRef | null> }) {
  const { styles } = useChatStyles();
  const nativeValue = useNativeState(value);
  // Native owns edits. Echoing the asynchronous filter value back can replace
  // newer keystrokes; the clear button below writes the binding explicitly.

  if (!focused && value.length === 0) {
    return <SwiftUIHost matchContents={{ vertical: true }} style={styles.nativeDrawerSearchHost}>
      <SwiftUIButton
        onPress={() => {
          onFocusChange(true);
          requestAnimationFrame(() => { void fieldRef.current?.focus(); });
        }}
        modifiers={[buttonStyle('plain'), swiftUIAccessibilityLabel('Search chats')]}
      >
        <SwiftUIHStack spacing={12} modifiers={[frame({ maxWidth: Infinity, minHeight: DRAWER_ACTION_HEIGHT }), contentShape(shapes.rectangle())]}>
          <SwiftUIImage systemName="magnifyingglass" size={17} modifiers={[frame({ width: 20, height: 20 }), foregroundStyle('primary')]} />
          <SwiftUIText modifiers={[font({ textStyle: 'body' }), foregroundStyle('primary')]}>Search chats</SwiftUIText>
          <SwiftUISpacer />
        </SwiftUIHStack>
      </SwiftUIButton>
    </SwiftUIHost>;
  }

  return <SwiftUIHost matchContents={{ vertical: true }} style={styles.nativeDrawerSearchHost}>
    <SwiftUIHStack spacing={12}>
      <SwiftUIImage systemName="magnifyingglass" size={17} modifiers={[frame({ width: 20, height: 20 }), foregroundStyle('primary')]} />
      <SwiftUITextField ref={fieldRef} placeholder="Search chats" text={nativeValue} onFocusChange={onFocusChange} onTextChange={onChange} modifiers={[textFieldStyle('plain'), font({ textStyle: 'body' }), frame({ maxWidth: Infinity, minHeight: 44 }), swiftUIAccessibilityLabel('Search chats')]} />
      {value.length > 0 ? <SwiftUIButton label="Clear search" systemImage="xmark.circle.fill" onPress={() => { nativeValue.set(''); onChange(''); }} modifiers={[buttonStyle('plain'), labelStyle('iconOnly'), frame({ width: 44, height: 44 }), swiftUIAccessibilityLabel('Clear search')]} /> : null}
    </SwiftUIHStack>
  </SwiftUIHost>;
}

/** The drawer's way into Files, like the web sidebar's Files button. */
function NativeFilesRow({ onOpen }: { onOpen: () => void }) {
  const { styles } = useChatStyles();
  return <SwiftUIHost ignoreSafeArea="all" matchContents={{ vertical: true }} style={styles.nativeFilesRowHost}>
    <SwiftUIButton onPress={() => { Haptics.selectionAsync(); onOpen(); }} modifiers={[buttonStyle('plain'), foregroundStyle('primary'), swiftUIAccessibilityLabel('Files')]}>
      <SwiftUIHStack spacing={12} modifiers={[frame({ maxWidth: Infinity, minHeight: DRAWER_ACTION_HEIGHT }), contentShape(shapes.rectangle())]}>
        <SwiftUIImage systemName="doc.on.doc" size={17} modifiers={[frame({ width: 20, height: 20 })]} />
        <SwiftUIText modifiers={[font({ textStyle: 'body' })]}>Files</SwiftUIText>
        <SwiftUISpacer />
      </SwiftUIHStack>
    </SwiftUIButton>
  </SwiftUIHost>;
}

type HistoryChatAction = HistoryChatContextMenuAction;
const DEFAULT_HISTORY_PREVIEW = 'Start a new conversation with your selected model.';
type SidebarNodeRowEntry = Extract<SidebarRow, { type: 'folder' | 'item' }>;

function sidebarRowKeyExtractor(row: SidebarRow): string {
  return row.key;
}

/** Isolates keyboard visibility listeners from HistoryPanel so keyboard show/hide never re-renders the sidebar list. */
const FloatingDrawerNewChatButton = memo(function FloatingDrawerNewChatButton({
  bottomInset,
  hideWithKeyboard,
  isDark,
  onHeightChange,
  onPress,
}: {
  bottomInset: number;
  /** Whether an open keyboard would cover it: not in a sidebar beside a chat being typed in. */
  hideWithKeyboard: boolean;
  isDark: boolean;
  onHeightChange: (height: number) => void;
  onPress: () => void;
}) {
  const { styles } = useChatStyles();
  const [keyboardShown, setKeyboardShown] = useState(
    () => !(Platform.OS === 'ios' && Platform.isPad) && KeyboardController.isVisible(),
  );
  useEffect(() => {
    if (Platform.OS === 'ios' && Platform.isPad) return;
    // Restore at dismissal start, rather than waiting for keyboardDidHide.
    const subscriptions = [
      KeyboardEvents.addListener('keyboardWillShow', () => setKeyboardShown(true)),
      KeyboardEvents.addListener('keyboardDidShow', () => setKeyboardShown(true)),
      KeyboardEvents.addListener('keyboardWillHide', () => setKeyboardShown(false)),
      KeyboardEvents.addListener('keyboardDidHide', () => setKeyboardShown(false)),
    ];
    setKeyboardShown(KeyboardController.isVisible());
    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, []);
  const hidden = keyboardShown && hideWithKeyboard;
  return (
    <View
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
      pointerEvents={hidden ? 'none' : 'auto'}
      onLayout={(event) => onHeightChange(Math.round(event.nativeEvent.layout.height))}
      style={[styles.drawerNewChatButton, { bottom: bottomInset + 14, opacity: hidden ? 0 : 1 }]}
    >
      <DrawerNewChatButton isDark={isDark} onPress={onPress} />
    </View>
  );
});

/**
 * Android: room under the drawer's last search results for the keyboard, which the edge-to-edge
 * window doesn't resize for. `reserved` is the list's own bottom padding, which already clears part of it.
 */
function DrawerKeyboardClearance({ reserved }: { reserved: number }) {
  const keyboardHeight = useKeyboardState((state) => state.isVisible ? state.height : 0);
  return <View style={{ height: Math.max(0, keyboardHeight + DRAWER_KEYBOARD_GAP - reserved) }} />;
}
const DRAWER_KEYBOARD_GAP = 16;

/** Memoized wrapper keeping SidebarNodeRow callbacks & derived objects stable across sidebar renders. */
const HistorySidebarNodeRow = memo(function HistorySidebarNodeRow({
  row,
  active,
  styles: rowStyles,
  getActions,
  onPressRow,
  onRowAction,
  onRowLongPress,
}: {
  row: SidebarNodeRowEntry;
  active: boolean;
  styles: SidebarRowStyles;
  getActions: (row: SidebarNodeRowEntry) => ReturnType<typeof sidebarItemActions>;
  onPressRow: (row: SidebarNodeRowEntry) => void;
  onRowAction: (row: SidebarNodeRowEntry, action: SidebarItemActionId) => void;
  onRowLongPress: (row: SidebarNodeRowEntry, anchor?: MenuAnchor) => void;
}) {
  const node = row.node;
  const folderExpanded = row.type === 'folder' ? row.expanded : undefined;
  const folderChatCount = row.type === 'folder' ? row.chatCount : undefined;
  const folder = useMemo(
    () => folderExpanded !== undefined && folderChatCount !== undefined
      ? { expanded: folderExpanded, chatCount: folderChatCount }
      : undefined,
    [folderChatCount, folderExpanded],
  );
  const actions = useMemo(() => getActions(row), [getActions, row]);
  const handlePress = useCallback(() => onPressRow(row), [onPressRow, row]);
  const handleAction = useCallback((_node: FileNode, action: string) => onRowAction(row, action as SidebarItemActionId), [onRowAction, row]);
  const handleLongPress = useCallback((_node: FileNode, anchor?: MenuAnchor) => onRowLongPress(row, anchor), [onRowLongPress, row]);
  const unavailable = node.kind === 'shortcut' && !node.target?.available;
  const subtitle = row.type === 'folder' && row.legacy ? `${row.chatCount} chat${row.chatCount === 1 ? '' : 's'}` : undefined;
  return (
    <SidebarNodeRow
      node={node}
      depth={row.depth}
      styles={rowStyles}
      actions={actions}
      folder={folder}
      active={active}
      unavailable={unavailable}
      subtitle={subtitle}
      onPress={handlePress}
      onAction={handleAction}
      onLongPress={handleLongPress}
    />
  );
});

const HistoryChatRow = memo(function HistoryChatRow({ active, archiveAvailable, chat, snippet, depth = 0, expirationMenuAction, previewModelImageURI, previewModelName, removeChatLabel, getActions, onChatAction, onOpenActions, onPreviewRequest, onSelectChat }: {
  active: boolean;
  /** Offers Move to archive. */
  archiveAvailable: boolean;
  chat: HistoryChatSummary;
  /** While searching on Android, the matching message text, for chats found by their messages. */
  snippet?: string;
  /** How deeply the chat's folder is nested in the drawer. */
  depth?: number;
  expirationMenuAction: HistoryChatExpiryMenuAction;
  previewModelImageURI: string;
  previewModelName: string;
  removeChatLabel: string;
  /** Android: the chat's menu, also offered to accessibility services. */
  getActions: (chat: HistoryChatSummary) => MaterialAction[];
  onChatAction: (chat: HistoryChatSummary, action: HistoryChatAction) => void;
  onOpenActions: (chat: HistoryChatSummary, anchor?: MenuAnchor) => void;
  onPreviewRequest: (chat: HistoryChatSummary) => void;
  onSelectChat: (chat: HistoryChatSummary) => void;
}) {
  const { styles } = useChatStyles();
  const { fontScale } = useWindowDimensions();
  const [previewActive, setPreviewActive] = useState(false);
  const previewLease = useRef<(() => void) | null>(null);
  useEffect(() => () => { previewLease.current?.(); previewLease.current = null; setPreviewActive(false); }, [chat.id, fontScale]);
  const endPreview = useCallback(() => {
    previewLease.current?.();
    previewLease.current = null;
    setPreviewActive(false);
  }, []);
  // Only subscribe to this chat's messages while the user is actively long-pressing its iOS preview.
  const previewText = usePrototypeStore((state) => {
    if (!previewActive) return DEFAULT_HISTORY_PREVIEW;
    if (!selectChatDetailLoaded(state, chat.id)) return 'Loading preview…';
    const lastMessage = selectChatMessages(state, chat.id).at(-1);
    return (lastMessage && sentMessageReadableText(lastMessage.role, lastMessage.text)) || DEFAULT_HISTORY_PREVIEW;
  });
  // At large text sizes the title gets the row's width and the time goes under it.
  const largeText = fontScale >= (Platform.OS === 'android' ? 1.5 : 1.6);
  const menuAccessibility = useMemo(() => Platform.OS === 'android'
    ? menuAccessibilityActions(getActions(chat).map((action) => ({ name: action.label, label: action.label, disabled: action.disabled, run: action.onPress })), () => onOpenActions(chat))
    : null, [chat, getActions, onOpenActions]);
  const expirationAction = expirationMenuAction?.kind ?? 'hidden';
  const rowContent = <>
    <View style={styles.flex}>
      <Text numberOfLines={largeText ? 3 : 1} style={styles.chatTitle}>{chat.title}</Text>
      {snippet ? <Text numberOfLines={2} style={styles.chatSnippet}>{snippet}</Text> : null}
      {largeText ? <Text style={styles.chatTime}>{chat.time}</Text> : null}
    </View>
    {chat.expiresAt !== null ? <Icon name="hourglass" size={13} color={COLORS.expiry} /> : null}
    <>{!largeText ? <Text style={styles.chatTime}>{chat.time}</Text> : null}</>
  </>;
  if (Platform.OS === 'ios') return (
    <HistoryChatContextMenuView
      // Recreate the native host so a live text-size change measures the row again.
      key={fontScale}
      accessibilityLabel={historyChatAccessibilityLabel(chat)}
      accessibilityHint="Opens the chat"
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      pinned={chat.pinned}
      archiveAvailable={archiveAvailable}
      removeChatLabel={removeChatLabel}
      expirationAction={expirationAction}
      expirationPeriodLabel={expirationMenuAction?.kind === 'enable' ? expirationMenuAction.periodLabel : ''}
      expiresAt={chat.expiresAt ?? 0}
      previewTitle={chat.title}
      previewModelName={previewModelName}
      previewModelImageURI={previewModelImageURI}
      previewBody={previewText}
      previewMetadata={`${chat.section} · ${chat.time}`}
      onAction={(action) => onChatAction(chat, action)}
      onPress={() => onSelectChat(chat)}
      onPreviewRequest={() => {
        previewLease.current?.();
        previewLease.current = null;
        setPreviewActive(true);
        const namespace = usePrototypeStore.getState().productionNamespace;
        if (namespace) previewLease.current = protectTranscript(namespace, chat.id);
        onPreviewRequest(chat);
      }}
      onPreviewEnd={endPreview}
      style={[styles.chatContextMenuHost, depth ? { marginLeft: sidebarIndent(depth), width: 'auto', alignSelf: 'stretch' } : null]}
    >
      <View pointerEvents="none" style={[styles.chatRow, active && styles.chatRowActive]}>
        {rowContent}
      </View>
    </HistoryChatContextMenuView>
  );
  return (
    <ContextMenuTarget onContextMenu={(anchor) => onOpenActions(chat, anchor)}>
      <AppPressable
        accessibilityLabel={snippet ? `${historyChatAccessibilityLabel(chat)}, ${snippet}` : historyChatAccessibilityLabel(chat)}
        accessibilityHint="Opens the chat"
        accessibilityRole="button"
        accessibilityState={{ selected: active }}
        {...menuAccessibility}
        delayLongPress={longPressDuration(350) - (SCROLL_PRESS_DELAY ?? 0)}
        unstable_pressDelay={SCROLL_PRESS_DELAY}
        onLongPress={(event) => onOpenActions(chat, { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY })}
        onPress={() => onSelectChat(chat)}
        style={({ pressed }) => [styles.chatRow, { paddingVertical: largeText ? 10 : 4 }, depth ? { marginLeft: sidebarIndent(depth) } : null, active && styles.chatRowActive, pressed && styles.navRowPressed]}
      >
        {rowContent}
      </AppPressable>
    </ContextMenuTarget>
  );
});

// Android draws under a landscape camera cutout or side system bar; the drawer and sidebar sit at
// the start edge, so their content keeps clear of it there.
const HISTORY_SAFE_AREA_EDGES: Edge[] = Platform.OS === 'android' ? ['top', I18nManager.isRTL ? 'right' : 'left'] : ['top'];

const HistoryPanel = memo(function HistoryPanel({ chats, activeChatId, drawerOpen, persistent, listStatus, onSelectChat, onNewChat, onOpenSettings, onOpenFiles, onOpenFilesFolder, onOpenFileItem, onOpenNewDocument, onPreviewRequest, backActionRef, searchRequest }: {
  chats: HistoryChatSummary[];
  activeChatId: string | null;
  drawerOpen: boolean;
  /** Shown as a sidebar beside the chat, rather than as a drawer over it. */
  persistent: boolean;
  /** The chat list's first load; Android shows offline and failure states, iOS only loading. */
  listStatus: ServerLoadStatus;
  onSelectChat: (chat: HistoryChatSummary) => void;
  onNewChat: () => void;
  onOpenSettings: () => void;
  onOpenFiles: () => void;
  onOpenFilesFolder: (folderId: string, name: string) => void;
  /** Opens a folder, file, or shortcut from the drawer. */
  onOpenFileItem: (node: FileNode) => void;
  /** Opens a document just created from the drawer, ready to write in. */
  onOpenNewDocument: (node: FileNode) => void;
  onPreviewRequest: (chatId: string) => void;
  /** Set to what Android Back does in the drawer before it closes (true when it did something). */
  backActionRef: RefObject<(() => boolean) | null>;
  /** Changes each time a hardware keyboard asks to search chats (Ctrl+K); the field takes focus once history shows. */
  searchRequest: number;
}) {
  const { styles, COLORS } = useChatStyles();
  const filesEnabled = useFilesEnabled();
  const urlImportEnabled = useUrlImportEnabled();
  const filesNamespace = useFilesNamespace();
  const queryClient = useQueryClient();
  useFilesCapabilityRefresh();
  const insets = useSafeAreaInsets();
  // On iPhone Duo the status bar moves to a side column, leaving no top inset.
  const verticalBar = useVerticalBar();
  // Opening the drawer hides the chat, and with it the screen reader's focus; start at the drawer's top.
  const drawerHeadingRef = useRef<View>(null);
  const drawerWasOpen = useRef(drawerOpen);
  useEffect(() => {
    const opened = drawerOpen && !drawerWasOpen.current;
    drawerWasOpen.current = drawerOpen;
    if (!opened) return undefined;
    // After the hidden flag clears and the slide settles.
    const timer = setTimeout(() => {
      const tag = findNodeHandle(drawerHeadingRef.current);
      if (tag) AccessibilityInfo.setAccessibilityFocus(tag);
    }, 400);
    return () => clearTimeout(timer);
  }, [drawerOpen]);
  // New Chat grows with the text size; the list keeps its last row clear of it.
  const [newChatHeight, setNewChatHeight] = useState(49);
  // Chat folders from servers without the sidebar (/api/folders).
  const legacyFolders = usePrototypeStore((state) => state.folders);
  const trashChat = usePrototypeStore((state) => state.trashChat);
  const trashRetention = usePrototypeStore((state) => state.preferences.trashRetention);
  const automaticChatExpiration = usePrototypeStore((state) => state.preferences.automaticChatExpiration);
  const chatSortMode = usePrototypeStore((state) => state.preferences.chatSortMode);
  const models = usePrototypeStore((state) => state.models);
  const modelsById = useMemo(() => buildDisplayModelMap(models), [models]);
  const iconCacheRevision = useCatalogIconCacheRevision();
  const themePreference = usePrototypeStore((state) => state.preferences.theme);
  const appearance = useColorScheme();
  const isDark = themePreference === 'dark' || (themePreference === 'system' && appearance !== 'light');
  const resolvePreviewModelImageURI = useMemo(() => {
    void iconCacheRevision;
    if (Platform.OS !== 'ios') return null;
    const cache = new Map<string, string>();
    const defaultUri = Image.resolveAssetSource(aiIconSource(undefined, isDark, null)).uri;
    return (modelId: string) => {
      const cached = cache.get(modelId);
      if (cached !== undefined) return cached;
      const previewModel = modelsById.get(modelId);
      const uri = previewModel
        ? Image.resolveAssetSource(aiIconSource(
            previewModel.modelLogo ?? previewModel.labLogo,
            isDark,
            previewModel.modelCustomIcon,
          )).uri
        : defaultUri;
      cache.set(modelId, uri);
      return uri;
    };
  }, [iconCacheRevision, isDark, modelsById]);
  const renameChat = usePrototypeStore((state) => state.renameChat);
  // The drawer is the web's sidebar: the Chats folder's chats, folders, files, and shortcuts.
  const { state: loadedSidebar, unavailable: sidebarMissing } = useSidebarState(filesNamespace);
  // Offline before the sidebar was ever kept on the device (just after updating the app), the chat
  // folders last seen through /api/folders stand in for it.
  const usingCachedFolders = loadedSidebar === undefined && Boolean(sidebarMissing);
  const sidebar = usingCachedFolders ? null : loadedSidebar;
  const sidebarFocused = useIsFocused();
  // A toast's Undo acts for the account it was shown for.
  useEffect(() => () => useFilesToasts.getState().dismiss(), [filesNamespace]);
  const sidebarOperations = useSidebarOperations(filesNamespace);
  const fileOperations = useFileOperations(filesNamespace);
  const setItemAppearance = useItemAppearance(filesNamespace);
  const expandedFolders = useSidebarExpansion((state) => state.expanded);
  const setFolderExpanded = useSidebarExpansion((state) => state.setExpanded);
  useEffect(() => { useSidebarExpansion.getState().load(filesNamespace); }, [filesNamespace]);
  const [moveTarget, setMoveTarget] = useState<SidebarTarget | null>(null);
  const [pickingFolderFor, setPickingFolderFor] = useState<SidebarTarget | null>(null);
  const [stylingNode, setStylingNode] = useState<FileNode | null>(null);
  // Sheets open for one account's items close when switching to another.
  useEffect(() => () => {
    setMoveTarget(null);
    setPickingFolderFor(null);
    setStylingNode(null);
  }, [filesNamespace]);
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  // Building the drawer finds which folder listings it needs, so contents load as folders open.
  // They belong to an account: another one's are never asked of the next one's server.
  const [listed, setListed] = useState<{ namespace: string; ids: readonly string[] }>({ namespace: filesNamespace, ids: NO_FOLDERS });
  const listedFolderIds = listed.namespace === filesNamespace ? listed.ids : NO_FOLDERS;
  const { listings, unavailable: unavailableListings } = useSidebarListings(filesNamespace, listedFolderIds, sidebar?.chatsFolderId);
  const tree = useMemo(() => buildSidebarTree({
    chats, sidebar, legacyFolders, listings, unavailable: unavailableListings, expanded: expandedFolders, order: chatSortMode, filesEnabled,
  }), [chatSortMode, chats, expandedFolders, filesEnabled, legacyFolders, listings, sidebar, unavailableListings]);
  useEffect(() => {
    setListed((current) => current.namespace === filesNamespace && current.ids.join('\n') === tree.folderIds.join('\n')
      ? current
      : { namespace: filesNamespace, ids: tree.folderIds });
  }, [filesNamespace, tree.folderIds]);
  const outline = useMemo(() => sidebar
    ? folderOutline(sidebar, filesEnabled)
    : legacyFolders.map((folder) => ({ id: folder.id, name: folder.name, depth: 0 })), [filesEnabled, legacyFolders, sidebar]);
  const searchActive = searchFocused || search.length > 0;
  const searchActiveProgress = useSharedValue(searchActive ? 1 : 0);
  const nativeSearchRef = useRef<SwiftUITextFieldRef>(null);
  const materialSearchRef = useRef<SearchFieldHandle>(null);
  const blurSearch = useCallback(() => {
    void nativeSearchRef.current?.blur();
    void materialSearchRef.current?.blur();
  }, []);
  const dismissSearch = useCallback(() => {
    Keyboard.dismiss();
    blurSearch();
  }, [blurSearch]);
  useEffect(() => {
    // Closing history must not dismiss a keyboard now owned by the composer.
    if (!drawerOpen) blurSearch();
  }, [blurSearch, drawerOpen]);
  const answeredSearchRequest = useRef(searchRequest);
  useEffect(() => {
    if (!drawerOpen || answeredSearchRequest.current === searchRequest) return undefined;
    answeredSearchRequest.current = searchRequest;
    // A frame later, once the drawer no longer keeps keyboard focus out.
    const frame = requestAnimationFrame(() => { void materialSearchRef.current?.focus(); });
    return () => cancelAnimationFrame(frame);
  }, [drawerOpen, searchRequest]);
  // Back in an active search clears and leaves it before it closes the drawer.
  useEffect(() => {
    if (Platform.OS !== 'android' || !searchActive) return undefined;
    backActionRef.current = () => {
      setSearch('');
      dismissSearch();
      return true;
    };
    return () => { backActionRef.current = null; };
  }, [backActionRef, dismissSearch, searchActive]);
  useEffect(() => {
    // The composer keyboard must not collapse controls in the persistent sidebar.
    searchActiveProgress.value = withTiming(searchActive ? 1 : 0, { duration: 180 });
  }, [searchActive, searchActiveProgress]);
  const searchActionsHeight = useSharedValue(Platform.OS === 'android' ? 56 : DRAWER_ACTION_HEIGHT);
  const handleSearchActionsLayout = useCallback((event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    if (height > 0 && searchActionsHeight.value !== height) searchActionsHeight.value = height;
  }, [searchActionsHeight]);
  const searchActionsAnimatedStyle = useAnimatedStyle(() => {
    const collapseProgress = searchActiveProgress.value;
    const expandedHeight = searchActionsHeight.value;
    return {
      maxHeight: interpolate(collapseProgress, [0, 1], [expandedHeight, 0]),
      opacity: interpolate(collapseProgress, [0, 0.72], [1, 0]),
      overflow: 'hidden',
      transform: [{ translateY: interpolate(collapseProgress, [0, 1], [0, -DRAWER_ACTION_HEIGHT]) }],
    };
  }, [searchActiveProgress, searchActionsHeight]);
  // Android also searches message content, on the device and on the server, as the web does.
  const messageSearch = useHistoryMessageSearch(Platform.OS === 'android' ? search : '');
  const { filtered, searchSnippets } = useMemo(
    () => {
      if (Platform.OS === 'android' && search) {
        const matched = matchHistoryChats(chats, search, messageSearch, (chatId) => selectChatMessages(usePrototypeStore.getState(), chatId)
          .map((message) => sentMessageReadableText(message.role, message.text)));
        return { filtered: matched.chats, searchSnippets: matched.snippets };
      }
      const query = search.toLowerCase();
      return { filtered: query ? chats.filter((chat) => chat.title.toLowerCase().includes(query)) : chats, searchSnippets: NO_SEARCH_SNIPPETS };
    },
    [chats, messageSearch, search],
  );
  const sections = useMemo((): SidebarSection[] => {
    if (search) {
      // Search looks through chats only, filed ones included, since folders are hidden meanwhile.
      return historyChatSections(filtered, outline, true, chatSortMode).map((section) => ({
        key: `search:${section.title}`,
        title: section.title,
        data: section.data.map((chat): SidebarRow => ({ type: 'chat', key: chat.id, depth: 0, chat })),
      }));
    }
    // Until chats load, the list says so instead.
    return listStatus !== 'ready' && !chats.length ? [] : tree.sections;
  }, [chatSortMode, chats.length, filtered, listStatus, outline, search, tree.sections]);
  const [refreshing, setRefreshing] = useState(false);
  const refreshHistory = useCallback(() => {
    setRefreshing(true);
    void Promise.all([
      refetchChatList(queryClient),
      queryClient.refetchQueries({ queryKey: sidebarKeys.all(filesNamespace), type: 'active' }),
    ]).finally(() => setRefreshing(false));
  }, [filesNamespace, queryClient]);
  const chatTarget = useCallback((chat: HistoryChatSummary): SidebarTarget => ({
    kind: 'chat', id: chat.id, name: chat.title, folderId: chat.folderId, inFilesRoot: chat.inFilesRoot, pinned: chat.pinned,
  }), []);
  const archivedFolderIds = useMemo(
    () => descendantFolderIds(sidebar, sidebar?.archiveFolderId),
    [sidebar],
  );
  /** Whether something in this folder (null: the top of the sidebar) is already in the Archive. */
  const inArchive = useCallback((folderId: string | null) => Boolean(folderId && archivedFolderIds.has(folderId)), [archivedFolderIds]);
  const chatArchivable = useCallback((chat: HistoryChatSummary) => filesEnabled && Boolean(sidebar) && !inArchive(chat.folderId), [filesEnabled, inArchive, sidebar]);
  const { label: removeChatLabel, requiresConfirmation } = chatRemovalBehavior(trashRetention);

  const runChatAction = useCallback((chat: HistoryChatSummary, action: HistoryChatAction) => {
    if (action === 'delete') {
      if (!requiresConfirmation) {
        Haptics.selectionAsync();
        trashChat(chat.id);
        return;
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      showAlert('Delete chat?', `“${chat.title}” will be removed from your history.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => trashChat(chat.id) },
      ]);
      return;
    }
    Haptics.selectionAsync();
    if (action === 'share') {
      openSharePreview(chat.id);
      return;
    }
    if (action === 'pin') {
      void sidebarOperations.setPinned(chatTarget(chat), !chat.pinned);
      return;
    }
    if (action === 'archive') {
      void sidebarOperations.archive(chatTarget(chat));
      return;
    }
    if (action === 'rename') {
      if (Platform.OS === 'ios') {
        Alert.prompt('Rename chat', undefined, (title) => title.trim() && renameChat(chat.id, title), 'plain-text', chat.title);
      } else {
        promptText({ title: 'Rename chat', value: chat.title, onSubmit: (title) => renameChat(chat.id, title) });
      }
      return;
    }
    if (action === 'enable-expiration' || action === 'disable-expiration') {
      usePrototypeStore.getState().setChatAutoExpiration(chat.id, action === 'enable-expiration');
      return;
    }
    if (action === 'move') {
      setMoveTarget(chatTarget(chat));
      return;
    }
    if (action === 'duplicate') {
      void duplicateServerChat(chat.id).then((copy) => {
        insertDuplicatedChat(filesNamespace, copy);
      }).catch((error) => showAlert('Couldn’t duplicate chat', error instanceof Error ? error.message : undefined));
    }
  }, [chatTarget, filesNamespace, renameChat, requiresConfirmation, sidebarOperations, trashChat]);

  const chatMenuActions = useCallback((chat: HistoryChatSummary): MaterialAction[] => {
    const expiry = resolveHistoryChatExpiryMenuAction(chat.expiresAt, automaticChatExpiration);
    return [
      { label: chat.pinned ? 'Unpin chat' : 'Pin chat', icon: 'pin', onPress: () => runChatAction(chat, 'pin') },
      { label: 'Rename', icon: 'pencil', onPress: () => runChatAction(chat, 'rename') },
      { label: 'Move to folder', icon: 'folder', onPress: () => runChatAction(chat, 'move') },
      ...(chatArchivable(chat) ? [{ label: 'Move to archive', icon: 'archivebox', onPress: () => runChatAction(chat, 'archive') }] : []),
      { label: 'Duplicate', icon: 'doc.on.doc', onPress: () => runChatAction(chat, 'duplicate') },
      { label: 'Share', icon: 'square.and.arrow.up', onPress: () => runChatAction(chat, 'share') },
      ...(expiry ? [{ label: expiry.kind === 'disable' ? 'Disable automatic expiration' : 'Enable automatic expiration', icon: 'hourglass', onPress: () => runChatAction(chat, expiry.kind === 'disable' ? 'disable-expiration' : 'enable-expiration') }] : []),
      { label: removeChatLabel, icon: 'trash', destructive: true, onPress: () => runChatAction(chat, 'delete') },
    ];
  }, [automaticChatExpiration, chatArchivable, removeChatLabel, runChatAction]);

  const showChatActions = useCallback((chat: HistoryChatSummary, anchor?: MenuAnchor) => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    showActions(chat.title, chatMenuActions(chat), anchor);
  }, [chatMenuActions]);

  const selectHistoryChat = useCallback((chat: HistoryChatSummary) => {
    dismissSearch();
    onSelectChat(chat);
  }, [dismissSearch, onSelectChat]);

  const requestHistoryPreview = useCallback((chat: HistoryChatSummary) => onPreviewRequest(chat.id), [onPreviewRequest]);
  const openSidebarItem = useCallback((node: FileNode) => {
    dismissSearch();
    onOpenFileItem(node);
  }, [dismissSearch, onOpenFileItem]);
  const promptName = useCallback((title: string, onSubmit: (name: string) => void, value?: string) => {
    dismissSearch();
    promptText({ title, value, confirmLabel: value === undefined ? 'Create' : 'Rename', onSubmit: (name) => { if (name.trim()) onSubmit(name.trim()); } });
  }, [dismissSearch]);
  /** A new folder at the top of `parentId`, or (null) of the sidebar. */
  const newFolder = useCallback((parentId: string | null) => {
    promptName('New folder', (name) => {
      if (sidebar) void sidebarOperations.createFolder(parentId, name);
      else usePrototypeStore.getState().addFolder(name);
    });
  }, [promptName, sidebar, sidebarOperations]);
  const newDocument = useCallback(async () => {
    if (!sidebar) return;
    dismissSearch();
    const created = await fileOperations.createDocument(sidebar.chatsFolderId, listings.get(sidebar.chatsFolderId) ?? []);
    if (created) onOpenNewDocument(created);
  }, [dismissSearch, fileOperations, listings, onOpenNewDocument, sidebar]);
  const upload = useCallback(async (source: 'photos' | 'camera' | 'files') => {
    if (!sidebar || !filesNamespace) return;
    dismissSearch();
    try {
      const picked = await pickUploads(source, { namespace: filesNamespace, folderId: sidebar.chatsFolderId });
      if (!picked.length) return;
      await enqueueUploadsWithNotice(filesNamespace, sidebar.chatsFolderId, picked, queryClient);
      useFilesToasts.getState().show({ message: picked.length === 1 ? `Uploading “${picked[0]!.name}”…` : `Uploading ${picked.length} files…` });
    } catch (error) {
      showAlert('Couldn’t add files', filesErrorMessage(error));
    }
  }, [dismissSearch, filesNamespace, queryClient, sidebar]);
  const importUrl = useCallback(() => {
    if (!sidebar || !filesNamespace) return;
    dismissSearch();
    // Opens the page like a new document, as the web sidebar does.
    promptUrlImport({ namespace: filesNamespace, parentId: sidebar.chatsFolderId, queryClient, onImported: onOpenFileItem, announce: true });
  }, [dismissSearch, filesNamespace, onOpenFileItem, queryClient, sidebar]);
  const openSidebarInFiles = useCallback(() => {
    if (!sidebar) return;
    dismissSearch();
    onOpenFilesFolder(sidebar.chatsFolderId, sidebar.folders.find((folder) => folder.id === sidebar.chatsFolderId)?.name ?? 'Sidebar');
  }, [dismissSearch, onOpenFilesFolder, sidebar]);

  type NodeRow = Extract<SidebarRow, { type: 'folder' | 'item' }>;
  const itemActions = useCallback((row: NodeRow) => row.type === 'folder' && row.legacy && usingCachedFolders
    // Cached chat folders standing in offline may be the Archive or nested ones: shown, not changed.
    ? []
    : sidebarItemActions(row.node, {
      folder: row.type === 'folder',
      filesEnabled,
      archived: Boolean(sidebar && (row.node.id === sidebar.archiveFolderId || inArchive(row.node.parentId))),
      legacy: row.type === 'folder' && row.legacy,
    }), [filesEnabled, inArchive, sidebar, usingCachedFolders]);
  const runItemAction = useCallback((row: NodeRow, action: SidebarItemActionId) => {
    const node = row.node;
    const legacy = row.type === 'folder' && row.legacy;
    Haptics.selectionAsync();
    if (action === 'new-folder') {
      if (row.type === 'folder') newFolder(row.folderId);
    } else if (action === 'open') {
      openSidebarItem(node);
    } else if (action === 'pin' || action === 'unpin') {
      void sidebarOperations.setPinned({ kind: 'node', node }, action === 'pin');
    } else if (action === 'rename') {
      promptName(row.type === 'folder' ? 'Rename folder' : 'Rename', (name) => {
        if (legacy) usePrototypeStore.getState().renameFolder(node.id, name);
        else void sidebarOperations.rename(node, name);
      }, node.name);
    } else if (action === 'move') {
      setMoveTarget({ kind: 'node', node });
    } else if (action === 'appearance') {
      setStylingNode(node);
    } else if (action === 'archive') {
      void sidebarOperations.archive({ kind: 'node', node });
    } else if (action === 'trash') {
      if (!legacy) {
        void sidebarOperations.trash(node);
        return;
      }
      showAlert('Delete folder?', `The chats in “${node.name}” stay in your history.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => usePrototypeStore.getState().deleteFolder(node.id) },
      ]);
    }
  }, [newFolder, openSidebarItem, promptName, sidebarOperations]);
  const pressSidebarRow = useCallback((row: NodeRow) => {
    // A folder opens and closes in place, as on the web; Open in Files is in its menu.
    if (row.type === 'folder') {
      Haptics.selectionAsync();
      setFolderExpanded(row.expansionKey, !row.expanded);
      return;
    }
    if (!sidebarItemTapOpens(row.node, filesEnabled)) return;
    openSidebarItem(row.node);
  }, [filesEnabled, openSidebarItem, setFolderExpanded]);
  const showItemActions = useCallback((row: NodeRow, anchor?: MenuAnchor) => {
    const actions = itemActions(row);
    if (!actions.length) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    showActions(row.node.name, actions.map((action) => ({
      label: action.title,
      icon: action.systemImage,
      destructive: action.destructive,
      onPress: () => runItemAction(row, action.id as SidebarItemActionId),
    })), anchor);
  }, [itemActions, runItemAction]);
  const sidebarRowStyles = useMemo((): SidebarRowStyles => ({
    row: styles.chatRow, active: styles.chatRowActive, pressed: styles.navRowPressed, title: styles.chatTitle, count: styles.chatTime, menuHost: styles.chatContextMenuHost,
  }), [styles]);
  const renderHistoryRow = useCallback(({ item: row }: { item: SidebarRow }) => {
    if (row.type === 'empty') return <SidebarMessageRow label={row.label} depth={row.depth} style={row.key === 'root/empty' ? styles.noResults : styles.sidebarMessage} />;
    if (row.type === 'folder' || row.type === 'item') {
      const node = row.node;
      return <HistorySidebarNodeRow
        row={row}
        active={node.kind === 'shortcut' && node.target?.kind === 'chat' && node.target.id === activeChatId}
        styles={sidebarRowStyles}
        getActions={itemActions}
        onPressRow={pressSidebarRow}
        onRowAction={runItemAction}
        onRowLongPress={showItemActions}
      />;
    }
    const item = row.chat;
    const previewModel = modelsById.get(item.modelId);
    const previewModelName = previewModel?.name ?? item.modelId;
    const previewModelImageURI = resolvePreviewModelImageURI ? resolvePreviewModelImageURI(item.modelId) : '';
    return <HistoryChatRow
      active={activeChatId === item.id}
      archiveAvailable={chatArchivable(item)}
      chat={item}
      snippet={search ? searchSnippets.get(item.id) : undefined}
      depth={row.depth}
      expirationMenuAction={resolveHistoryChatExpiryMenuAction(item.expiresAt, automaticChatExpiration)}
      previewModelImageURI={previewModelImageURI}
      previewModelName={previewModelName}
      removeChatLabel={removeChatLabel}
      getActions={chatMenuActions}
      onChatAction={runChatAction}
      onOpenActions={showChatActions}
      onPreviewRequest={requestHistoryPreview}
      onSelectChat={selectHistoryChat}
    />;
  }, [activeChatId, automaticChatExpiration, chatArchivable, chatMenuActions, itemActions, modelsById, pressSidebarRow, requestHistoryPreview, removeChatLabel, resolvePreviewModelImageURI, runChatAction, runItemAction, search, searchSnippets, selectHistoryChat, showChatActions, showItemActions, sidebarRowStyles, styles]);
  const renderSectionHeader = useCallback(({ section }: { section: SidebarSection }) => section.heading ? <SidebarHeading
    title={section.title}
    titleStyle={styles.sectionLabel}
    order={chatSortMode}
    filesEnabled={filesEnabled && Boolean(sidebar)}
    canCreate={sidebar !== undefined}
    onNewFolder={() => newFolder(null)}
    onNewDocument={() => { void newDocument(); }}
    onUpload={(source) => { void upload(source); }}
    onImportUrl={urlImportEnabled ? importUrl : undefined}
    onOrderChange={(order) => usePrototypeStore.getState().setPreference('chatSortMode', order)}
    onOpenInFiles={openSidebarInFiles}
  /> : <Text style={styles.sectionLabel}>{section.title}</Text>, [chatSortMode, filesEnabled, importUrl, newDocument, newFolder, openSidebarInFiles, sidebar, styles, upload, urlImportEnabled]);
  /**
   * Where a chat or item being moved is now: a folder, null for the top of the sidebar, or
   * undefined for the top of My files, outside the sidebar.
   */
  const moveSource = (target: SidebarTarget): string | null | undefined => {
    if (target.kind === 'chat') return target.inFilesRoot ? undefined : target.folderId;
    if (target.node.parentId === null) return undefined;
    return target.node.parentId === sidebar?.chatsFolderId ? null : target.node.parentId;
  };
  /** The same, as Files names it (null: the top of My files). */
  const moveSourceInFiles = (target: SidebarTarget): string | null => {
    const source = moveSource(target);
    return source === undefined ? null : source ?? sidebar?.chatsFolderId ?? null;
  };
  const moveBlocked = useMemo(() => moveTarget?.kind === 'node' && moveTarget.node.kind === 'folder'
    ? descendantFolderIds(sidebar, moveTarget.node.id)
    : undefined, [moveTarget, sidebar]);
  const moveTo = (target: SidebarTarget, folderId: string | null) => { void sidebarOperations.move(target, folderId); };
  const sectionListContentStyle = useMemo(
    () => [styles.chatList, { paddingBottom: insets.bottom + 33 + newChatHeight }],
    [insets.bottom, newChatHeight, styles.chatList],
  );
  const handleNewChatPress = useCallback(() => {
    dismissSearch();
    onNewChat();
  }, [dismissSearch, onNewChat]);
  // Android scrolls search results with the keyboard still up, as a search page does; choosing one closes it.
  const browsingSearchResults = Platform.OS === 'android' && searchFocused && search.length > 0;

  return (
    <View style={styles.panelRoot}>
      <SafeAreaView style={styles.flex} edges={HISTORY_SAFE_AREA_EDGES}>
        <AppHeader style={verticalBar && [styles.appHeaderBelowCorner, styles.drawerHeaderBelowCorner]}>
          <View ref={drawerHeadingRef} accessible accessibilityLabel="Pulpo" accessibilityRole="header" style={styles.profileChip}>
            <PulpoMark size={38} />
            <Text style={styles.profileName}>Pulpo</Text>
          </View>
          <RoundButton icon="gearshape" accessibilityLabel="Settings" onPress={() => { dismissSearch(); onOpenSettings(); }} />
        </AppHeader>

        {Platform.OS === 'ios' ? <NativeDrawerSearch fieldRef={nativeSearchRef} focused={searchFocused} value={search} onChange={setSearch} onFocusChange={setSearchFocused} /> : Platform.OS === 'android' ? <MaterialSearchField fieldRef={materialSearchRef} value={search} onChange={setSearch} onFocusChange={setSearchFocused} /> : <View style={styles.searchBox}>
          <Icon name="magnifyingglass" size={24} color={COLORS.muted} />
          <TextInput
            accessibilityLabel="Search chats"
            value={search}
            onChangeText={setSearch}
            onBlur={() => setSearchFocused(false)}
            onFocus={() => setSearchFocused(true)}
            placeholder="Search chats"
            placeholderTextColor={searchFocused ? COLORS.muted : COLORS.textSoft}
            style={styles.searchInput}
          />
          {search.length > 0 && (
            <AppPressable accessibilityLabel="Clear search" accessibilityRole="button" onPress={() => setSearch('')} style={styles.smallIconButton}>
              <Icon name="xmark.circle.fill" size={15} color={COLORS.dim} />
            </AppPressable>
          )}
        </View>}

        <Reanimated.View pointerEvents={searchActive ? 'none' : 'auto'} style={searchActionsAnimatedStyle}>
          {/* Folders are in the list below, with the chats, as in the web sidebar. */}
          {filesEnabled ? (
            <View onLayout={handleSearchActionsLayout}>
              {Platform.OS === 'ios'
                ? <NativeFilesRow onOpen={() => { dismissSearch(); onOpenFiles(); }} />
                : <MaterialNavigationRow title="Files" icon="folder.badge.person.crop" onPress={() => { dismissSearch(); onOpenFiles(); }} />}
            </View>
          ) : null}
        </Reanimated.View>

        <SectionList<SidebarRow, SidebarSection>
          contentContainerStyle={sectionListContentStyle}
          initialNumToRender={16}
          maxToRenderPerBatch={10}
          updateCellsBatchingPeriod={16}
          windowSize={7}
          keyboardDismissMode={browsingSearchResults ? 'none' : 'on-drag'}
          keyboardShouldPersistTaps="handled"
          keyExtractor={sidebarRowKeyExtractor}
          ListFooterComponent={browsingSearchResults ? <DrawerKeyboardClearance reserved={insets.bottom + 33 + newChatHeight} /> : null}
          ListEmptyComponent={search ? <Text style={styles.noResults}>{`No chats match “${search}”`}</Text>
            : Platform.OS === 'android' && listStatus !== 'ready' ? listStatus === 'offline' ? (
              <LoadStateNotice icon="wifi.slash" title="You’re offline" message="Your chats will appear when Pulpo reconnects." />
            ) : listStatus === 'error' ? (
              <LoadStateNotice icon="exclamationmark.circle" title="Couldn’t load chats" message="Check your connection and try again." actionLabel="Retry" onAction={refreshHistory} />
            ) : <LoadStateNotice loading title="Loading chats…" />
            : listStatus === 'loading' ? (
              <View accessibilityLabel="Loading chats" accessibilityRole="progressbar" style={styles.historyLoading}>
                <ActivityIndicator color={COLORS.muted} size="small" />
                <Text style={styles.noResults}>Loading chats…</Text>
              </View>
            ) : <Text style={styles.noResults}>No chats yet</Text>}
          refreshControl={Platform.OS === 'android' ? (
            <RefreshControl refreshing={refreshing} onRefresh={refreshHistory} colors={[COLORS.accent]} progressBackgroundColor={COLORS.background} />
          ) : undefined}
          renderItem={renderHistoryRow}
          renderSectionHeader={renderSectionHeader}
          sections={sections}
          showsVerticalScrollIndicator={false}
          stickySectionHeadersEnabled={false}
          style={styles.flex}
          onTouchStart={browsingSearchResults ? undefined : dismissSearch}
        />
        <FloatingDrawerNewChatButton
          bottomInset={insets.bottom}
          hideWithKeyboard={Platform.OS !== 'android' || !persistent || searchFocused}
          isDark={isDark}
          onHeightChange={setNewChatHeight}
          onPress={handleNewChatPress}
        />
      </SafeAreaView>
      {/* Only while the drawer is what's on screen: Files screens show (and announce) their own. */}
      {drawerOpen && sidebarFocused ? <FilesToastHost bottomOffset={64} glass={false} /> : null}
      {moveTarget ? <MoveToFolderSheet
        folderId={moveSource(moveTarget)}
        folders={outline}
        disabledIds={moveBlocked}
        onMove={(folderId) => moveTo(moveTarget, folderId)}
        onOther={filesEnabled && sidebar ? () => setPickingFolderFor(moveTarget) : undefined}
        onClose={() => setMoveTarget(null)}
      /> : null}
      {stylingNode ? <FileAppearanceSheet
        nodes={[stylingNode]}
        onChange={(change) => { void setItemAppearance([stylingNode], change); }}
        onClose={() => setStylingNode(null)}
      /> : null}
      {pickingFolderFor && filesNamespace ? <FolderPickerSheet
        namespace={filesNamespace}
        mode="destination"
        title={`Move “${pickingFolderFor.kind === 'chat' ? pickingFolderFor.name : pickingFolderFor.node.name}”`}
        confirmLabel="Move Here"
        initialFolderId={moveSourceInFiles(pickingFolderFor)}
        excludeIds={pickingFolderFor.kind === 'node' ? [pickingFolderFor.node.id] : []}
        sourceFolderIds={[moveSourceInFiles(pickingFolderFor)]}
        onCancel={() => setPickingFolderFor(null)}
        // My files itself, like the Chats folder, is the top of the sidebar (as on the web).
        onConfirm={(folderId) => {
          const target = pickingFolderFor;
          setPickingFolderFor(null);
          moveTo(target, folderId);
        }}
      /> : null}
    </View>
  );
});

const NO_FOLDERS: readonly string[] = [];
const NO_SEARCH_SNIPPETS: ReadonlyMap<string, string> = new Map();

function createChatStyles(COLORS: ChatColors) { return StyleSheet.create({
  flex: { flex: 1 },
  root: { flex: 1, flexDirection: 'row', backgroundColor: COLORS.panel },
  drawerPanel: { position: 'absolute', top: 0, bottom: 0, left: 0 },
  // Material 3 modal navigation drawer: above the chat and its scrim, with rounded trailing corners.
  modalDrawerPanel: { zIndex: 1, borderTopEndRadius: 16, borderBottomEndRadius: 16, overflow: 'hidden' },
  drawerScrim: { backgroundColor: '#000000' },
  persistentPanel: { borderRightColor: COLORS.lineSoft, overflow: 'hidden' },
  historyPanelContent: { flex: 1 },
  historyLoading: { alignItems: 'center', gap: 8, paddingVertical: 20 },

  // Main chat view
  mainView: {
    ...StyleSheet.absoluteFill as object,
    overflow: 'hidden',
    shadowColor: COLORS.text,
    shadowOpacity: 0.5,
    shadowRadius: 30,
    shadowOffset: { width: -10, height: 0 },
    backgroundColor: COLORS.background,
  },
  persistentMainView: { flex: 1, minWidth: 0, overflow: 'hidden', backgroundColor: COLORS.background },
  chatRoot: { flex: 1, backgroundColor: COLORS.background },
  chatOpeningOverlay: { position: 'absolute' },
  chatOpeningPlaceholder: { gap: 14 },
  chatOpeningLine: { height: 12, borderRadius: 6, backgroundColor: COLORS.lineSoft },
  chatHeaderOverlay: { position: Platform.OS === 'android' ? 'relative' : 'absolute', zIndex: 2, top: 0, left: 0, right: 0 },
  appHeader: { width: '100%', maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center', height: 64, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  appHeaderEdgeAligned: { maxWidth: '100%' },
  appHeaderCollapse: { overflow: 'hidden' },
  appHeaderBelowCorner: { height: 64 + HEADER_CORNER_DROP, paddingTop: HEADER_CORNER_DROP },
  // The drawer header's mark sits in the corner itself; line it up with the search icon below.
  drawerHeaderBelowCorner: { paddingStart: 22 },
  headerActionExpanded: { width: Platform.OS === 'android' ? 96 : 88, height: Platform.OS === 'android' ? 48 : 44, alignItems: 'flex-end' },
  // The stacked control hangs below the row from a single item's space.
  headerActionStacked: { width: 44, height: 44 },
  roundButton: { alignItems: 'center', justifyContent: 'center' },
  roundButtonCustomIcon: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  roundButtonSelected: { backgroundColor: 'rgba(175,82,222,0.18)' },
  headerActionGlyphHost: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  temporaryHeaderActionsShell: { height: 44, borderRadius: 22 },
  temporaryHeaderActions: { width: '100%', height: 44, borderRadius: 22 },
  temporaryHeaderAction: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  temporaryHeaderPrimaryAction: { position: 'absolute', left: 0, top: 0 },
  temporaryHeaderNewChatAction: { position: 'absolute', right: 0, top: 0, width: 44, height: 44 },
  temporaryHeaderIconLayer: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  glassFallback: { backgroundColor: COLORS.elevated, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.line },
  pressed: { opacity: 0.75 },
  // Keep the full-width parent required for reliable SwiftUI Menu hit testing,
  // but base its center in the gap between the 44-point leading button and
  // 88-point trailing control. The 22-point transition above then reaches the
  // screen center when temporary mode collapses the trailing control.
  modelTriggerWrap: { position: 'absolute', top: Platform.OS === 'android' ? 8 : 10, left: Platform.OS === 'android' ? 66 : -22, right: Platform.OS === 'android' ? 114 : 22, height: Platform.OS === 'android' ? 48 : 44, alignItems: 'center', justifyContent: 'center' },
  modelTriggerBelowCorner: { top: 10 + HEADER_CORNER_DROP },
  modelMenuHost: { width: 230, height: 44, justifyContent: 'center' },
  connectionBanner: { alignSelf: 'center', maxWidth: '92%', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 12, backgroundColor: COLORS.fill, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 3 },
  connectionBannerOffline: { backgroundColor: 'rgba(255,159,63,0.12)' },
  temporaryExpiredBanner: { backgroundColor: 'rgba(139,92,246,0.14)' },
  connectionBannerText: { color: COLORS.muted, fontSize: 11.5, fontWeight: '600' },
  chatContent: { width: '100%', maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center' },
  conversation: { width: '100%', minWidth: 0, paddingBottom: CHAT_COMPOSER_BOTTOM_PADDING },
  transcriptColumn: { width: '100%', minWidth: 0, maxWidth: CHAT_CONTENT_MAX, alignSelf: 'center' },
  emptyConversation: { flex: 1, justifyContent: 'center', paddingBottom: 156 },
  emptyConversationAccessible: { flexGrow: 1, justifyContent: 'flex-start', paddingBottom: SCROLL_LANDING_BOTTOM_PADDING },
  emptyState: { width: '100%', maxWidth: 720, alignSelf: 'center', alignItems: 'center' },
  emptyIdentity: { alignItems: 'center' },
  emptyModelLineWrap: { position: 'relative', alignItems: 'center' },
  androidLandingBadge: { top: 0, bottom: undefined, marginBottom: 0, minHeight: 24 },
  temporaryLabel: { position: 'absolute', left: 0, right: 0, bottom: '100%', marginBottom: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  temporaryLabelText: { color: '#6d28d9', fontSize: 12, fontWeight: '600' },
  temporaryLabelTextDark: { color: '#c4b5fd' },
  expirationLabelText: { color: COLORS.expiry, fontSize: 12, fontWeight: '600' },
  pulpoMark: { shadowColor: COLORS.accent, shadowOpacity: 0.18, shadowRadius: 20, shadowOffset: { width: 0, height: 6 } },
  emptyModelLine: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  emptyModelLineAccessible: { flexDirection: 'column', width: '100%' },
  emptyTitle: { color: COLORS.text, fontSize: 26, fontWeight: '600', letterSpacing: -0.8, textAlign: 'center' },
  emptyProviderLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, marginTop: 7 },
  emptyProvider: { color: COLORS.muted, fontSize: 13.5 },
  userRow: { width: '100%', minWidth: 0, alignItems: 'flex-end', marginBottom: 30 },
  userMessageContent: { alignItems: 'flex-end', maxWidth: `${USER_MESSAGE_MAX_PERCENT}%`, minWidth: 0, gap: 7 },
  // Invisible. iOS keeps it just above the message, so screen readers reach it first; Android lays it
  // under the whole message.
  userMessageHeader: Platform.OS === 'android' ? { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } : { position: 'absolute', top: -2, left: 0, width: 1, height: 1 },
  // Read first (top left), but not drawn.
  // (Zero opacity would hide it from VoiceOver too.)
  chatTitleHeading: { position: 'absolute', top: 0, left: 0, width: 1, height: 1, overflow: 'hidden', color: 'transparent' },
  userMessageContextHost: { maxWidth: `${USER_BUBBLE_MAX_PERCENT}%`, minWidth: 0, alignSelf: 'flex-end' },
  userMessageContextContent: { width: '100%', minWidth: 0, alignItems: 'flex-end' },
  assistantMessageContextHost: { width: '100%', minWidth: 0 },
  userBubble: { maxWidth: '100%', minWidth: 0, backgroundColor: COLORS.secondary, borderRadius: 20, paddingHorizontal: USER_BUBBLE_PADDING, paddingVertical: 11 },
  userMessageMarkdown: { alignSelf: 'flex-start' },
  sentAttachments: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 6 },
  assistantAttachments: { justifyContent: 'flex-start', marginTop: 8 },
  sentImageContextHost: { width: 112, height: 112 },
  sentFileContextHost: { width: 286, maxWidth: '100%', minHeight: 62 },
  sentAttachmentImage: { width: 112, height: 112, borderRadius: 16, backgroundColor: COLORS.fill },
  // Android: clips the image's ripple to its rounded corners.
  sentImageTarget: Platform.OS === 'android' ? { borderRadius: 16 } : {},
  sentAttachmentStatusOverlay: { position: 'absolute', left: 6, right: 6, bottom: 6, minHeight: 30, borderRadius: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: 'rgba(28,28,30,0.76)', paddingHorizontal: 8 },
  sentAttachmentFailureOverlay: { backgroundColor: 'rgba(196,43,37,0.88)' },
  sentAttachmentStatusText: { flexShrink: 1, color: '#ffffff', fontSize: 10.5, fontWeight: '700' },
  attachmentImagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  attachmentPressed: { opacity: 0.72, transform: [{ scale: 0.985 }] },
  sentFileAttachment: { width: 286, maxWidth: '100%', minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 17, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.lineSoft, backgroundColor: COLORS.secondary, paddingHorizontal: 10, paddingVertical: 8 },
  sentFileIcon: { width: 42, height: 42, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.fillStrong },
  sentFileCopy: { flex: 1, minWidth: 0 },
  sentFileName: { color: COLORS.text, fontSize: 13.5, fontWeight: '600' },
  sentFileMeta: { color: COLORS.muted, fontSize: Platform.OS === 'android' ? 12 : 10.5, marginTop: 3 },
  messageText: { color: COLORS.text, fontSize: 15.5, lineHeight: 22.5 },
  messageContextPreview: { width: 320, maxHeight: 360, overflow: 'hidden', borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.lineSoft, backgroundColor: COLORS.elevated, padding: 20 },
  messageContextPreviewUser: { backgroundColor: COLORS.secondary },
  messageContextPreviewIdentity: { minHeight: 23, flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  messageContextPreviewRole: { flexShrink: 1, color: COLORS.muted, fontSize: Platform.OS === 'android' ? 12 : 11.5, fontWeight: '600', letterSpacing: 0.4 },
  messageContextPreviewIdentityName: { color: COLORS.textSoft, fontSize: 14, letterSpacing: -0.1 },
  messageContextPreviewMarkdown: { maxHeight: 286, overflow: 'hidden' },
  attachmentContextImagePreview: { borderRadius: 28, backgroundColor: COLORS.elevated },
  attachmentContextFilePreview: { width: 300, minHeight: 180, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.lineSoft, backgroundColor: COLORS.elevated, padding: 24, alignItems: 'center', justifyContent: 'center' },
  attachmentContextFileName: { color: COLORS.text, fontSize: 17, fontWeight: '600', textAlign: 'center', marginTop: 14 },
  attachmentContextFileMeta: { color: COLORS.muted, fontSize: 12, marginTop: 6 },
  assistantRow: { width: '100%', minWidth: 0, marginBottom: 32 },
  assistantFrame: { position: 'relative', width: '100%', minWidth: 0 },
  assistantMark: { position: 'absolute', zIndex: 1, left: 0, top: 4, width: 28 },
  assistantMarkCompact: { top: 0 },
  assistantBody: { width: '100%', minWidth: 0 },
  assistantBodySideRail: { paddingLeft: 40 },
  assistantHeader: { minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  assistantHeaderCompact: { minHeight: 28, alignItems: 'center', paddingLeft: 36 },
  assistantName: { minWidth: 0, flexShrink: 1, color: COLORS.textSoft, fontSize: 14, fontWeight: '600' },
  messageTime: { flexShrink: 0, color: COLORS.muted, fontSize: Platform.OS === 'android' ? 12 : 11.5 },
  assistantContent: { width: '100%', minWidth: 0, gap: 6, marginTop: 4 },
  assistantMarkdown: { width: '100%', maxWidth: '100%', minWidth: 0 },
  assistantText: { color: COLORS.textSoft, fontSize: 15.5, lineHeight: 25.5, letterSpacing: -0.1 },
  responsePending: { alignItems: 'center', flexDirection: 'row', gap: 4, minHeight: 28, paddingVertical: 4 },
  responsePendingDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: COLORS.muted },
  // Android: a 48 dp target whose extra height and ripple padding are taken back by negative margins.
  reasoningTrigger: Platform.OS === 'android'
    ? { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 48, paddingVertical: 15.5, marginVertical: -11.5, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 24 }
    : { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  reasoningContextHost: { width: '100%' },
  reasoningLabel: { color: COLORS.muted, fontSize: 12.5, fontWeight: '500' },
  reasoningBody: { borderLeftWidth: 2, borderLeftColor: COLORS.line, paddingLeft: 12, marginBottom: 16, marginLeft: 2, gap: 8 },
  workBlock: { width: '100%' },
  workBlockCollapsed: { marginBottom: -4 },
  workRow: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 22 },
  workRowText: { color: COLORS.muted, fontSize: 12.5, lineHeight: 18, flex: 1, textTransform: 'capitalize' },
  costLimitRowText: { color: COLORS.muted, fontSize: 12.5, lineHeight: 18, flex: 1 },
  workRowTitle: { color: COLORS.textSoft, fontSize: 12.5, lineHeight: 18, fontWeight: '600', flex: 1 },
  workStep: { gap: 5 },
  openScreenButton: { alignSelf: 'flex-start', minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 16, paddingHorizontal: 12, backgroundColor: COLORS.fillStrong, marginTop: 2 },
  openScreenText: { color: COLORS.textSoft, fontSize: 12.5, fontWeight: '600' },
  compactionDetail: { gap: 12 },
  compactionSection: { gap: 6 },
  compactionSectionTitle: { color: COLORS.textSoft, fontSize: 12, fontWeight: '600' },
  compactionError: { color: COLORS.critical, fontSize: 12, lineHeight: 17 },
  compactionTurn: { borderRadius: 8, backgroundColor: COLORS.fill, paddingHorizontal: 9, paddingVertical: 7, gap: 3 },
  compactionRole: { color: COLORS.muted, fontSize: 10, fontWeight: '700', letterSpacing: 0.7, textTransform: 'uppercase' },
  compactionContent: { color: COLORS.textSoft, fontSize: 12, lineHeight: 18 },
  recallSources: { gap: 8 },
  recallFollowUps: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, paddingVertical: 6 },
  recallSource: { borderRadius: 9, backgroundColor: COLORS.fill, paddingHorizontal: 10, paddingVertical: 9, gap: 7 },
  recallSourceHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  recallSourceIdentity: { flex: 1, minWidth: 0 },
  recallSourceTitle: { color: COLORS.textSoft, fontSize: 12.5, lineHeight: 17, fontWeight: '600' },
  recallSourceDate: { color: COLORS.muted, fontSize: Platform.OS === 'android' ? 12 : 10.5, lineHeight: Platform.OS === 'android' ? 16 : 15, marginTop: 1 },
  recallSourceAction: { color: COLORS.link, fontSize: 11.5, lineHeight: 17, fontWeight: '600' },
  recallSourceUnavailable: { color: COLORS.muted, fontSize: 10.5, lineHeight: 17 },
  recallSourceExcerpt: { color: COLORS.muted, fontSize: 12, lineHeight: 18 },
  // Android: 48 dp rows; the negative margins meet the 8 dp gap between steps, so neighbours' targets touch without overlapping.
  workToolTrigger: { minHeight: Platform.OS === 'android' ? 48 : 28, marginVertical: Platform.OS === 'android' ? -4 : 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  workToolName: { color: COLORS.textSoft, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  workToolSummary: { color: COLORS.muted, fontSize: 11, lineHeight: 16, fontFamily: COLORS.mono, flex: 1 },
  workToolDuration: { color: COLORS.muted, fontSize: 10.5, fontVariant: ['tabular-nums'] },
  workRunning: { color: COLORS.muted, fontSize: 11, marginLeft: 19 },
  workDetailScroller: { maxHeight: 250, borderRadius: 9, backgroundColor: COLORS.fill },
  workDetail: { color: COLORS.muted, fontSize: 11.5, lineHeight: 17, fontFamily: COLORS.mono, paddingHorizontal: 9, paddingVertical: 7 },
  reasoningText: { color: COLORS.muted, fontSize: 13, lineHeight: 19 },
  reasoningDuration: { color: COLORS.muted, fontSize: 11, fontVariant: ['tabular-nums'] },
  reasoningContextPreview: { width: 320, minHeight: 180, maxHeight: 380, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.lineSoft, backgroundColor: COLORS.elevated, padding: 20 },
  reasoningContextPreviewTitle: { color: COLORS.muted, fontSize: 10.5, fontWeight: '600', letterSpacing: 0.8, marginBottom: 12 },
  reasoningContextPreviewText: { color: COLORS.textSoft, fontSize: 14.5, lineHeight: 21 },
  messageMeta: { color: COLORS.muted, fontSize: Platform.OS === 'android' ? 12 : 11, marginTop: 12, fontFamily: COLORS.mono, letterSpacing: -0.2 },
  // Icon buttons pad their glyphs by 12dp; the row starts that much early so the first lines up with the text.
  messageActionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginTop: 4, marginStart: -12 },
  messageActionButton: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  messageActionMeta: { flexShrink: 1, color: COLORS.muted, fontSize: 11, fontFamily: COLORS.mono, letterSpacing: -0.2, marginStart: 4 },
  selectTextContent: { paddingBottom: 24 },
  responseError: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(255,92,92,0.35)', backgroundColor: 'rgba(255,92,92,0.10)', borderRadius: 12, padding: 11, marginTop: 10 },
  responseWarning: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', borderWidth: StyleSheet.hairlineWidth, borderColor: 'rgba(245,158,11,0.40)', backgroundColor: 'rgba(245,158,11,0.12)', borderRadius: 12, padding: 11, marginTop: 10 },
  responseErrorBody: { flex: 1, gap: 6 },
  responseErrorText: { color: COLORS.critical, flex: 1, fontSize: 12.5, lineHeight: 18 },
  responseErrorMessage: { color: COLORS.critical, fontSize: 12.5, lineHeight: 18 },
  responseWarningMessage: { color: COLORS.warning, fontSize: 12.5, lineHeight: 18 },
  responseErrorActions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 8 },
  tryAgainText: { color: COLORS.criticalAction, fontSize: 12.5, fontWeight: '700', lineHeight: 18 },
  responseWarningActionText: { color: COLORS.warning, fontSize: 12.5, fontWeight: '700', lineHeight: 18 },
  // Android: a text button's own bounds reach 48 dp (see TEXT_BUTTON_HIT_SLOP); the negative margins keep its layout.
  textButton: Platform.OS === 'android' ? { minHeight: 48, justifyContent: 'center', paddingVertical: 15, marginVertical: -15, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 24 } : {},
  otherOutput: { borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.line, borderRadius: 12, padding: 10, gap: 7, marginTop: 6 },
  continueButton: { alignSelf: 'stretch', minHeight: Platform.OS === 'android' ? 48 : 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: COLORS.fillStrong, marginTop: 8 },
  continueButtonText: { color: COLORS.text, fontSize: 13, fontWeight: '700' },
  costLimitActions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  filesPermission: { borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.line, borderRadius: 14, padding: 12, marginTop: 8 },
  filesPermissionDetail: { color: COLORS.muted, fontSize: 12.5, lineHeight: 18, marginTop: 2 },
  costLimitButton: { flex: 1, minHeight: Platform.OS === 'android' ? 48 : 44, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: COLORS.fillStrong },
  branchControls: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 5 },
  branchLabel: { color: COLORS.muted, fontSize: 11, fontVariant: ['tabular-nums'] },
  iconAction: { width: Platform.OS === 'android' ? 48 : 44, height: Platform.OS === 'android' ? 48 : 44, borderRadius: Platform.OS === 'android' ? 24 : 22, alignItems: 'center', justifyContent: 'center' },
  disabledIconAction: { opacity: 0.35 },

  suggestionReveal: { width: '100%', overflow: 'hidden' },
  suggestionGrid: { width: '100%', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  suggestionGridAccessible: { flexDirection: 'column', flexWrap: 'nowrap' },
  suggestionCard: { width: '48.7%', minHeight: 68, borderRadius: 13, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.line, backgroundColor: COLORS.card, paddingHorizontal: 13, paddingVertical: 11, justifyContent: 'center' },
  temporarySuggestionCardLight: { backgroundColor: 'rgba(237,233,254,0.82)', borderColor: 'rgba(139,92,246,0.48)' },
  temporarySuggestionCardDark: { backgroundColor: 'rgba(46,16,101,0.58)', borderColor: 'rgba(124,58,237,0.52)' },
  suggestionCardAccessible: { width: '100%' },
  suggestionLabel: { color: COLORS.textSoft, fontSize: 13, lineHeight: 18 },

  composerSticky: { position: 'absolute', left: 0, right: 0, bottom: 0 },
  scrollToBottomSlot: { position: 'absolute', left: 0, right: 0, bottom: '100%', alignItems: 'center', paddingBottom: 6 },
  composerQueue: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line, marginBottom: 10 },
  composerQueueHeader: { minHeight: Platform.OS === 'android' ? 48 : 44, paddingHorizontal: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  composerQueueTitle: { color: COLORS.muted, fontSize: 12, fontWeight: '500' },
  composerQueueDisclosure: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  composerQueueRows: { marginBottom: 6 },
  composerQueueClip: { overflow: 'hidden' },
  composerQueueContent: { position: 'absolute', top: 0, left: 0, right: 0 },
  composerWrap: { paddingTop: 6 },
  composer: { minHeight: 108, borderRadius: 28, paddingTop: 8, paddingHorizontal: 10, paddingBottom: 4 },
  // A short window keeps the composer to its contents, leaving the rest of the height to the chat.
  composerCompact: { minHeight: 0 },
  messageEditBanner: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 6, paddingBottom: 8 },
  speechPlayer: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingBottom: 6, marginBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.line },
  // Android: 48 dp targets that keep the 40 dp spacing of the row, overlapping only its blank edges.
  speechPlayerButton: { width: Platform.OS === 'android' ? 48 : 36, height: Platform.OS === 'android' ? 48 : 40, marginHorizontal: Platform.OS === 'android' ? -4 : 0, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  speechPlayerRateButton: { width: Platform.OS === 'android' ? 48 : 44, marginHorizontal: 0 },
  speechPlayerRate: { color: COLORS.text, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  speechPlayerInfo: { flex: 1, minWidth: 0, gap: 1, paddingHorizontal: 6 },
  speechPlayerMeta: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 },
  speechPlayerStatus: { flexShrink: 1, color: COLORS.muted, fontSize: 12, fontWeight: '500' },
  speechPlayerStatusMeasure: { position: 'absolute', left: 0, opacity: 0 },
  speechPlayerTime: { color: COLORS.muted, fontSize: 12, fontVariant: ['tabular-nums'] },
  // Android: a 48 dp tall target around the track, keeping the bar's 18 dp of height.
  speechPlayerScrub: { height: Platform.OS === 'android' ? 48 : 18, marginVertical: Platform.OS === 'android' ? -15 : 0, justifyContent: 'center' },
  speechPlayerTrack: { height: 4, borderRadius: 2, overflow: 'hidden', backgroundColor: COLORS.fill },
  speechPlayerBuffered: { position: 'absolute', top: 0, bottom: 0, left: 0, backgroundColor: COLORS.line },
  speechPlayerFill: { position: 'absolute', top: 0, bottom: 0, left: 0, borderRadius: 2, backgroundColor: COLORS.muted },
  speechPlayerThumb: { position: 'absolute', top: Platform.OS === 'android' ? 18 : 3, width: 12, height: 12, marginLeft: -6, borderRadius: 6, backgroundColor: COLORS.text },
  messageEditBannerText: { flex: 1, color: COLORS.text, fontSize: 12, fontWeight: '600' },
  messageEditCancel: { color: COLORS.muted, fontSize: 12, fontWeight: '600', paddingHorizontal: 4, paddingVertical: 2 },
  attachmentRestriction: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingHorizontal: 6, paddingBottom: 6 },
  attachmentRestrictionText: { flex: 1, color: COLORS.warning, fontSize: 11, lineHeight: 15 },
  attachmentRestrictionAction: { color: COLORS.warning, fontSize: 11, lineHeight: 15, fontWeight: '600', textDecorationLine: 'underline' },
  attachmentErrorText: { color: COLORS.critical, fontSize: 11, lineHeight: 15, paddingHorizontal: 6, paddingBottom: 6 },
  // Android: file cards grow with the font size (to 200%), so the strip and cards size to their text.
  attachmentStrip: Platform.OS === 'android' ? { minHeight: 78, marginBottom: 3 } : { height: 78, marginBottom: 3 },
  attachmentStripContent: { gap: 6, paddingHorizontal: 2 },
  attachmentFrame: { paddingTop: 12, paddingRight: 12 },
  imageAttachmentContextHost: { width: 64, height: 64 },
  fileAttachmentContextHost: Platform.OS === 'android' ? { width: 160, minHeight: 64 } : { width: 160, height: 64 },
  failedAttachment: { borderWidth: 1, borderColor: 'rgba(255,69,58,0.55)' },
  imageAttachment: { width: 64, height: 64, borderRadius: 13, overflow: 'visible', backgroundColor: COLORS.fill },
  attachmentImage: { width: 64, height: 64, borderRadius: 13 },
  attachmentLoadingOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.34)' },
  fileAttachment: { width: 160, ...(Platform.OS === 'android' ? { minHeight: 64 } : { height: 64 }), borderRadius: 13, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8, backgroundColor: COLORS.fill },
  fileAttachmentIcon: { width: 32, height: 38, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.fillStrong },
  fileAttachmentCopy: { flex: 1 },
  fileAttachmentName: { color: COLORS.text, fontSize: 12.5, fontWeight: '600' },
  fileAttachmentMeta: { color: COLORS.muted, fontSize: Platform.OS === 'android' ? 12 : 10.5, marginTop: 3 },
  fileReferenceStripFooter: { flexDirection: 'row', gap: 6 },
  fileReferenceBadge: { position: 'absolute', right: -4, bottom: -4, width: 15, height: 15, borderRadius: 7.5, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.accent, borderWidth: 1.5, borderColor: COLORS.elevated },
  removeAttachmentHitTarget: { position: 'absolute', top: 0, right: 0, width: Platform.OS === 'android' ? 48 : 44, height: Platform.OS === 'android' ? 48 : 44, alignItems: 'center', justifyContent: 'center' },
  removeAttachmentButton: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: '#3a3a3c', borderWidth: 2, borderColor: COLORS.elevated },
  attachmentRetryOverlay: { position: 'absolute', left: 6, right: 6, bottom: 4, minHeight: 24, borderRadius: 9, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: 'rgba(196,43,37,0.92)', paddingHorizontal: 7 },
  attachmentRetryText: { color: '#ffffff', fontSize: Platform.OS === 'android' ? 12 : 10.5, fontWeight: '700' },
  input: { minHeight: 30, maxHeight: 120, color: COLORS.text, fontSize: 16, lineHeight: 22, paddingHorizontal: 5, paddingTop: 0 },
  composerInputRow: { flexDirection: 'row', alignItems: 'flex-end' },
  composerShelfInputRow: { flexGrow: 1 },
  composerTextInput: { flex: 1, minWidth: 0, alignSelf: 'flex-start' },
  // Lays out its input exactly as the input row would.
  composerPasteTarget: { flex: 1, minWidth: 0, alignSelf: 'flex-start', flexDirection: 'row' },
  composerExpand: { alignSelf: 'flex-start', marginTop: -8 },
  composerBar: { flexDirection: 'row', alignItems: 'center', marginTop: 'auto' },
  composerToolbar: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 1 },
  // Preserve composer row measurements while Shelve occupies the top-right corner.
  composerShelfBar: { marginTop: Platform.OS === 'ios' ? 36 + 1 - 44 : 1 },
  composerCircle: { width: 44, height: 44, borderRadius: 22, backgroundColor: COLORS.fillStrong, alignItems: 'center', justifyContent: 'center' },
  nativeComposerCircleHost: { width: 44, height: 44 },
  nativeComposerActionHost: { width: 44, height: 44 },
  // Align the small glyph with the first text line while retaining a 44-point hit area.
  nativeComposerShelfHost: { width: 44, height: 44, marginRight: -4, alignSelf: 'flex-start', transform: [{ translateY: -8 }] },
  agentCircle: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  agentCircleActive: { backgroundColor: '#AF52DE' },
  nativeAgentHost: { width: 44, height: 44 },
  effortPill: { minHeight: 44, borderRadius: 22, paddingHorizontal: 10, paddingVertical: 7, alignItems: 'center', justifyContent: 'center' },
  effortMenuHost: { minHeight: 44, justifyContent: 'center' },
  effortText: { color: COLORS.muted, fontSize: 12.5, fontWeight: '500' },
  sendButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: COLORS.accent, alignItems: 'center', justifyContent: 'center' },
  disabledButton: { opacity: 0.38 },
  sendDisabled: { backgroundColor: COLORS.secondary },

  optionModal: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#00000044' },
  optionSheet: { width: '100%', maxWidth: 620, alignSelf: 'center', backgroundColor: COLORS.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 18, paddingTop: 20, paddingBottom: 28 },
  optionTitle: { color: COLORS.text, fontSize: 20, fontWeight: '700', letterSpacing: -0.4 },
  optionSubtitle: { color: COLORS.muted, fontSize: 13, lineHeight: 18, marginTop: 4, marginBottom: 14 },
  optionRow: { minHeight: 52, borderRadius: 13, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  optionRowText: { color: COLORS.text, fontSize: 16, fontWeight: '500' },

  // History panel
  panelRoot: { flex: 1, backgroundColor: COLORS.panel },
  profileChip: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  profileName: { color: COLORS.text, fontSize: 17, fontWeight: '600', letterSpacing: -0.3 },
  searchBox: { height: DRAWER_ACTION_HEIGHT, marginHorizontal: 10, marginTop: 6, borderRadius: 13, backgroundColor: COLORS.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.lineSoft, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12 },
  nativeDrawerSearchHost: { minHeight: DRAWER_ACTION_HEIGHT, marginHorizontal: 22, marginTop: 6, borderRadius: 13, backgroundColor: COLORS.panel },
  nativeFilesRowHost: { alignSelf: 'stretch', minHeight: DRAWER_ACTION_HEIGHT, marginHorizontal: 22 },
  searchInput: { flex: 1, color: COLORS.text, fontSize: 15, fontWeight: '500', padding: 0 },
  navRow: { minHeight: DRAWER_ACTION_HEIGHT, marginHorizontal: 10, borderRadius: 13, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  folderContextMenuHost: { minHeight: DRAWER_ACTION_HEIGHT, marginHorizontal: 10 },
  folderNavRow: { marginHorizontal: 0 },
  folderContextPreview: { width: 280, minHeight: 170, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, borderColor: COLORS.lineSoft, backgroundColor: COLORS.elevated, padding: 24, alignItems: 'center', justifyContent: 'center' },
  folderContextPreviewTitle: { color: COLORS.text, fontSize: 20, fontWeight: '600', marginTop: 12 },
  folderContextPreviewMeta: { color: COLORS.muted, fontSize: 12.5, textAlign: 'center', marginTop: 6 },
  navRowPressed: { backgroundColor: COLORS.fill },
  navText: { color: COLORS.textSoft, fontSize: 15, fontWeight: '500' },
  navMeta: { color: COLORS.muted, fontSize: 12.5, marginLeft: 'auto' },
  chatList: { paddingHorizontal: 10, paddingBottom: 16 },
  drawerNewChatButton: { position: 'absolute', zIndex: 2, right: 16, minHeight: Platform.OS === 'android' ? 56 : 48.75 },
  drawerNewChatButtonHost: { minWidth: 123.75, minHeight: 48.75 },
  drawerNewChatButtonFallback: { width: 123.75, height: 48.75, borderRadius: 24.375, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7.5 },
  drawerNewChatButtonText: { color: COLORS.text, fontSize: 14.0625, fontWeight: '600' },
  // Android: Material 3 drawer headlines (titleSmall), lined up with the item labels.
  sectionLabel: Platform.OS === 'android'
    ? { color: COLORS.muted, fontSize: 14, fontWeight: '500', marginTop: 16, marginBottom: 8, marginHorizontal: 16 }
    : { color: COLORS.muted, fontSize: 11, fontWeight: '600', marginTop: 16, marginBottom: 5, marginHorizontal: 12 },
  chatContextMenuHost: { width: '100%', minHeight: 44 },
  // Android: Material 3 navigation drawer items, 56 dp pills with the open one filled.
  chatRow: Platform.OS === 'android'
    ? { minHeight: 56, borderRadius: 28, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 }
    : { minHeight: 44, borderRadius: 13, paddingHorizontal: 12, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 10 },
  chatRowActive: { backgroundColor: Platform.OS === 'android' ? COLORS.fillStrong : COLORS.secondary },
  chatTitle: Platform.OS === 'android' ? { color: COLORS.textSoft, fontSize: 14, fontWeight: '500' } : { color: COLORS.textSoft, fontSize: 15 },
  chatTime: { color: COLORS.muted, fontSize: 12 },
  chatSnippet: { color: COLORS.muted, fontSize: 13, lineHeight: 18, marginTop: 2 },
  noResults: { color: COLORS.muted, fontSize: 13.5, textAlign: 'center', marginTop: 30 },
  sidebarMessage: { color: COLORS.muted, fontSize: 13, paddingHorizontal: 12, paddingVertical: 8 },
  smallIconButton: { width: 44, height: 44, marginRight: -12, alignItems: 'center', justifyContent: 'center' },
}); }

type ChatColors = typeof COLORS;
const defaultChatStyles = { COLORS, styles: createChatStyles(COLORS) };
const ChatStylesContext = createContext(defaultChatStyles);
function useChatStyles() { return useContext(ChatStylesContext); }

function ChatStylesProvider({ children }: { children: ReactNode }) {
  const theme = useAppTheme();
  const value = useMemo(() => {
    if (Platform.OS !== 'android') return defaultChatStyles;
    // RN resolves PlatformColor resource maps when a prop is assigned; mounted
    // surfaces can retain that resolved color after a configuration change.
    // Concrete Material colors produce new props without remounting chat state.
    const colors: ChatColors = {
      background: theme.background, panel: theme.elevated, card: theme.elevated,
      secondary: theme.fill, elevated: theme.elevated, line: theme.separator,
      lineSoft: theme.separator, text: theme.text, textSoft: theme.text,
      muted: theme.secondary, dim: theme.tertiary, fill: theme.fill,
      fillStrong: theme.fillStrong, accent: theme.accent, link: theme.blue, expiry: theme.isDark ? '#14B8A6' : '#0F766E', positive: theme.green,
      critical: theme.red, criticalAction: theme.red, warning: theme.orange,
      foregroundOnAccent: theme.accentText, mono: 'monospace',
    };
    return { COLORS: colors, styles: materialTypeScale(createChatStyles(colors)) };
  }, [theme.isDark, theme.background, theme.elevated, theme.fill, theme.separator, theme.text, theme.secondary, theme.tertiary, theme.fillStrong, theme.accent, theme.blue, theme.green, theme.red, theme.orange, theme.accentText]);
  return <ChatStylesContext.Provider value={value}>{children}</ChatStylesContext.Provider>;
}

const EMPTY_SHELF_ROWS: import("@pulpo/client-core").LocalShelvedDraft[] = [];
const EMPTY_SHELF_SNAPSHOT = () => EMPTY_SHELF_ROWS;
const EMPTY_SHELF_SUBSCRIBE = () => () => undefined;
