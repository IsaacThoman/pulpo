import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUUID } from 'expo-crypto';
import { create } from 'zustand';
import { truncateChatTitle } from '@pulpo/contracts';
import type {
  AppPreferences, PersistedPrototypeState,
  PrototypeChat, PrototypeFolder, PrototypeMessage, SessionState,
} from '../domain';
import type { MobileQueuedMessage } from '../../../types';
import { createInitialState } from '../initialState';
import { productionActions, runProductionAction } from '../production/productionActions';
import { useRealtimeStore } from '../../../providers/realtimeStore';
import { usePreferencesStore } from '../../../store/preferences';
import { topChatSortOrder, visibleHistoryChats } from '../../../features/chat/history';
import type { ChatLoadIssue, ModelCatalogStatus, ServerLoadStatus } from '../production/loadStatus';

type PrototypeActions = {
  productionNamespace: string | null;
  productionScopeReady: boolean;
  modelPickerScopeReady: boolean;
  modelCatalogReady: boolean;
  /** Tells a catalog that failed to load apart from one with no models. */
  modelCatalogStatus: ModelCatalogStatus;
  /** The server chat list, for the history's empty state. */
  chatListStatus: ServerLoadStatus;
  /** Why the open chat's transcript is not loading, if it is failing or waiting for a connection. */
  chatLoadIssue: ChatLoadIssue | null;
  agentAvailable: boolean;
  phoneToolsAccess: boolean;
  workspaceScreen: boolean;
  /** Per-chat transcript messages, decoupled from `chats` summaries so 10 Hz streaming never invalidates summary subscribers. */
  messagesByChatId: Record<string, PrototypeMessage[]>;
  /** Per-chat detail-loaded flags, decoupled from `chats` summaries. */
  detailLoadedByChatId: Record<string, boolean>;
  /** Per-chat queued messages, decoupled from `chats` summaries. */
  queuedMessagesByChatId: Record<string, MobileQueuedMessage[] | undefined>;
  updateProfile: (patch: Partial<NonNullable<SessionState['user']>>) => void;
  setPreference: <K extends keyof AppPreferences>(key: K, value: AppPreferences[K]) => void;
  addFolder: (name: string) => string;
  renameFolder: (id: string, name: string) => void;
  deleteFolder: (id: string) => void;
  upsertChat: (chat: PrototypeChat) => void;
  discardChat: (id: string) => void;
  renameChat: (id: string, title: string) => void;
  /** Replaces which Files items a saved chat's agent works with; access of items that stay is kept. */
  setChatFileScope: (id: string, ids: string[]) => void;
  /** What the agent may change in Files in this chat; it replaces any per-item modes. */
  setChatFileChangeMode: (id: string, mode: import('@pulpo/contracts').FileAccessMode) => void;
  /** Takes back the permission to look through all of the user's Files in this chat. */
  revokeChatFilesBrowse: (id: string) => void;
  /**
   * `pinnedAfter`: the last position among the pinned Files items, which share the pinned list.
   * See `ChatPlacement` for `options`.
   */
  togglePin: (id: string, pinnedAfter?: number, options?: ChatPlacement) => void;
  /** Files a chat at the top of a folder, or (null) of the sidebar. */
  moveChat: (id: string, folderId: string | null, options?: ChatPlacement) => void;
  /**
   * Unpins a chat and files it in the Archive folder. Resolves with whether the server has it,
   * it waits for a connection, or it was refused (and put back).
   */
  archiveChat: (id: string, archiveFolderId: string) => Promise<'sent' | 'queued' | 'failed'>;
  setChatAutoExpiration: (id: string, enabled: boolean) => void;
  trashChat: (id: string) => void;
  trashAllChats: () => void;
  restoreChat: (id: string) => void;
  permanentlyDeleteChat: (id: string) => void;
  emptyTrash: () => void;
  appendMessage: (chatId: string, message: PrototypeMessage) => void;
  updateMessage: (chatId: string, messageId: string, patch: Partial<PrototypeMessage>) => void;
  deleteMessageCascade: (chatId: string, messageId: string) => void;
  setDefaultModel: (id: string) => void;
  toggleFavoriteModel: (id: string) => void;
};

export type PrototypeStore = PersistedPrototypeState & PrototypeActions;

/** Where a chat moved or unpinned goes in its new list. */
export type ChatPlacement = {
  /** The lowest position among the Files items listed there, which the chat goes above. */
  floor?: number;
  /**
   * Send the position too: servers without the sidebar (before 0.156) keep a chat's old one
   * otherwise. Newer servers place it at the top themselves, above Files items not loaded here.
   */
  sendSortOrder?: boolean;
};

export const LEGACY_PROTOTYPE_STORAGE_KEYS = [
  'pulpo-mockup-5-prototype-v1',
  'pulpo-mockup-5-prototype-v2',
  'pulpo-mockup-5-prototype-v3',
] as const;

/**
 * The prototype used to persist a second, non-namespaced copy of production
 * data. SQLite is now the only persisted source for chats and account data.
 */
export async function purgeLegacyPrototypeSnapshots(): Promise<void> {
  await AsyncStorage.multiRemove([...LEGACY_PROTOTYPE_STORAGE_KEYS]);
}

const retentionMs: Record<AppPreferences['trashRetention'], number | null> = {
  instant: 0, '24h': 86_400_000, '7d': 604_800_000, '30d': 2_592_000_000,
  '90d': 7_776_000_000, indefinite: null,
};

const initialsFor = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || '?';
const productionPreferenceKeys = new Set(['imageGeneration', 'speech', 'theme', 'textSize', 'streamResponses', 'showPromptSuggestions', 'showModelWarnings', 'modelWarningDismissals', 'showReasoning', 'showResponseCost', 'agentCostLimitEnabled', 'agentCostLimitMicros', 'agentFilesAskBeforeBrowsing', 'agentFileChangeMode', 'quizzesEnabled', 'memoryEnabled', 'customInstructions', 'instructionPresetSelections', 'haptics', 'sendWithEnter', 'attachmentCacheMb', 'localChatLimit', 'trashRetention', 'automaticChatExpiration', 'newChatAutoExpire', 'chatSortMode']);
const actionVersions = new Map<string, number>();

function automaticExpirationDeadline(now = Date.now()): number | null {
  const preference = usePrototypeStore.getState().preferences.automaticChatExpiration;
  if (preference === '24h') return now + 86_400_000;
  if (preference === '7d') return now + 604_800_000;
  return null;
}

function runOptimisticAction(key: string, action: Promise<unknown>, rollback: () => void): void {
  const namespace = usePrototypeStore.getState().productionNamespace;
  const scopedKey = `${namespace ?? 'local'}:${key}`;
  const version = (actionVersions.get(scopedKey) ?? 0) + 1;
  actionVersions.set(scopedKey, version);
  runProductionAction(action, {
    rollback: () => {
      if (usePrototypeStore.getState().productionNamespace === namespace && actionVersions.get(scopedKey) === version) rollback();
    },
    onError: (error) => {
      if (usePrototypeStore.getState().productionNamespace !== namespace) return;
      useRealtimeStore.getState().setSyncError(error instanceof Error ? error.message : 'The change could not be saved.');
    },
  });
}

export const EMPTY_PROTOTYPE_MESSAGES: PrototypeMessage[] = [];

export function selectChatMessages(state: PrototypeStore, chatId: string | null | undefined): PrototypeMessage[] {
  if (!chatId) return EMPTY_PROTOTYPE_MESSAGES;
  return state.messagesByChatId[chatId]
    ?? state.chats.find((chat) => chat.id === chatId)?.messages
    ?? EMPTY_PROTOTYPE_MESSAGES;
}

export function selectChatDetailLoaded(
  state: PrototypeStore,
  chatId: string | null | undefined,
  chatsById?: ReadonlyMap<string, PrototypeChat>,
): boolean {
  if (!chatId) return false;
  if (chatId in state.detailLoadedByChatId) return state.detailLoadedByChatId[chatId] === true;
  const chat = chatsById ? chatsById.get(chatId) : state.chats.find((candidate) => candidate.id === chatId);
  return Boolean(chat && chat.detailLoaded !== false);
}

export function selectChatQueuedMessages(
  state: PrototypeStore,
  chatId: string | null | undefined,
  chatsById?: ReadonlyMap<string, PrototypeChat>,
): MobileQueuedMessage[] | undefined {
  if (!chatId) return undefined;
  if (chatId in state.queuedMessagesByChatId) return state.queuedMessagesByChatId[chatId];
  const chat = chatsById ? chatsById.get(chatId) : state.chats.find((candidate) => candidate.id === chatId);
  return chat?.queuedMessages;
}

function omitChatKeys<T>(record: Record<string, T>, ids: ReadonlySet<string>): Record<string, T> {
  let changed = false;
  for (const id of ids) {
    if (id in record) {
      changed = true;
      break;
    }
  }
  if (!changed) return record;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!ids.has(key)) next[key] = value;
  }
  return next;
}

export const usePrototypeStore = create<PrototypeStore>()((set, get) => ({
  ...createInitialState(),
  productionNamespace: null, productionScopeReady: false, modelPickerScopeReady: false, modelCatalogReady: false, agentAvailable: false, phoneToolsAccess: false, workspaceScreen: false,
  modelCatalogStatus: 'loading', chatListStatus: 'loading', chatLoadIssue: null,
  messagesByChatId: {},
  detailLoadedByChatId: {},
  queuedMessagesByChatId: {},
  updateProfile: (patch) => set((state) => state.session.user ? { session: { ...state.session, user: { ...state.session.user, ...patch, initials: patch.name ? initialsFor(patch.name) : state.session.user.initials } } } : {}),
  setPreference: (key, value) => {
    const previous = get().preferences[key];
    set((state) => ({ preferences: { ...state.preferences, [key]: value } }));
    if (productionPreferenceKeys.has(key)) runOptimisticAction(
      `preference:${String(key)}`,
      productionActions.setPreference(key as never, value as never),
      () => {
        set((state) => ({ preferences: { ...state.preferences, [key]: previous } }));
        void usePreferencesStore.getState().setPreference(key as never, previous as never);
      },
    );
  },
  addFolder: (name) => {
    const folderId = randomUUID();
    const trimmed = name.trim();
    set((state) => ({ folders: [...state.folders, { id: folderId, name: trimmed, expanded: true }] }));
    runOptimisticAction(`folder:${folderId}:create`, productionActions.createFolder(trimmed, folderId), () => set((state) => ({
      folders: state.folders.filter((folder) => folder.id !== folderId),
      chats: state.chats.map((chat) => chat.folderId === folderId ? { ...chat, folderId: null } : chat),
    })));
    return folderId;
  },
  renameFolder: (folderId, name) => {
    const previous = get().folders.find((folder) => folder.id === folderId)?.name;
    const trimmed = name.trim();
    set((state) => ({ folders: state.folders.map((folder) => folder.id === folderId ? { ...folder, name: trimmed } : folder) }));
    runOptimisticAction(`folder:${folderId}:name`, productionActions.renameFolder(folderId, trimmed), () => {
      if (previous === undefined) return;
      set((state) => ({ folders: state.folders.map((folder) => folder.id === folderId ? { ...folder, name: previous } : folder) }));
    });
  },
  deleteFolder: (folderId) => {
    const previous = get().folders.find((folder) => folder.id === folderId);
    const previousIndex = get().folders.findIndex((folder) => folder.id === folderId);
    const chatIds = new Set(get().chats.filter((chat) => chat.folderId === folderId).map((chat) => chat.id));
    set((state) => ({
      folders: state.folders.filter((folder) => folder.id !== folderId),
      chats: state.chats.map((chat) => chat.folderId === folderId ? { ...chat, folderId: null } : chat),
    }));
    runOptimisticAction(`folder:${folderId}:delete`, productionActions.deleteFolder(folderId), () => {
      if (!previous) return;
      set((state) => {
        const folders = [...state.folders];
        if (!folders.some((folder) => folder.id === folderId)) folders.splice(Math.max(0, previousIndex), 0, previous);
        return {
          folders,
          chats: state.chats.map((chat) => chatIds.has(chat.id) && chat.folderId === null ? { ...chat, folderId } : chat),
        };
      });
    });
  },
  upsertChat: (chat) => set((state) => ({
    chats: state.chats.some((item) => item.id === chat.id) ? state.chats.map((item) => item.id === chat.id ? chat : item) : [chat, ...state.chats],
    messagesByChatId: chat.messages.length > 0 || !(chat.id in state.messagesByChatId)
      ? { ...state.messagesByChatId, [chat.id]: chat.messages }
      : state.messagesByChatId,
    detailLoadedByChatId: chat.detailLoaded !== undefined
      ? { ...state.detailLoadedByChatId, [chat.id]: chat.detailLoaded }
      : state.detailLoadedByChatId,
    queuedMessagesByChatId: chat.queuedMessages !== undefined
      ? { ...state.queuedMessagesByChatId, [chat.id]: chat.queuedMessages }
      : state.queuedMessagesByChatId,
  })),
  discardChat: (chatId) => set((state) => {
    const removed = new Set([chatId]);
    return {
      chats: state.chats.filter((chat) => chat.id !== chatId),
      messagesByChatId: omitChatKeys(state.messagesByChatId, removed),
      detailLoadedByChatId: omitChatKeys(state.detailLoadedByChatId, removed),
      queuedMessagesByChatId: omitChatKeys(state.queuedMessagesByChatId, removed),
    };
  }),
  renameChat: (chatId, title) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    const trimmed = truncateChatTitle(title);
    if (!trimmed) return;
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, title: trimmed, updatedAt: Date.now() } : chat) }));
    runOptimisticAction(`chat:${chatId}:title`, productionActions.renameChat(chatId, trimmed), () => {
      if (!previous) return;
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, title: previous.title, updatedAt: previous.updatedAt } : chat) }));
    });
  },
  setChatFileScope: (chatId, ids) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    if (!previous) return;
    const access = Object.fromEntries(Object.entries(previous.fileScopeAccess ?? {}).filter(([id]) => ids.includes(id)));
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, fileScopeIds: ids, fileScopeAccess: access } : chat) }));
    runOptimisticAction(`chat:${chatId}:file-scope`, productionActions.setChatFileScope(chatId, ids), () => {
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, fileScopeIds: previous.fileScopeIds, fileScopeAccess: previous.fileScopeAccess } : chat) }));
    });
  },
  setChatFileChangeMode: (chatId, mode) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    if (!previous) return;
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, fileChangeMode: mode, fileScopeAccess: {} } : chat) }));
    runOptimisticAction(`chat:${chatId}:file-change-mode`, productionActions.setChatFileChangeMode(chatId, mode), () => {
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, fileChangeMode: previous.fileChangeMode, fileScopeAccess: previous.fileScopeAccess } : chat) }));
    });
  },
  revokeChatFilesBrowse: (chatId) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    if (!previous?.filesBrowseAllowed) return;
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, filesBrowseAllowed: false } : chat) }));
    runOptimisticAction(`chat:${chatId}:files-browse`, productionActions.revokeChatFilesBrowse(chatId), () => {
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, filesBrowseAllowed: previous.filesBrowseAllowed } : chat) }));
    });
  },
  togglePin: (chatId, pinnedAfter = -1, { floor, sendSortOrder = false } = {}) => {
    const current = get().chats.find((chat) => chat.id === chatId);
    if (!current) return;
    const next = !current.pinned;
    const others = visibleHistoryChats(get().chats).filter((chat) => chat.id !== chatId);
    // Match the web sidebar: pin to the end of Pinned, unpin to the top of the chat's list.
    const sortOrder = next
      ? others.filter((chat) => chat.pinned).reduce((max, chat) => Math.max(max, chat.sortOrder), pinnedAfter) + 1
      : topChatSortOrder(others, current.inFilesRoot ? null : current.folderId, { floor });
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, pinned: next, sortOrder } : chat) }));
    // A chat at the top of My files stays there (sending its folder would file it in the sidebar).
    const folderId = current.inFilesRoot ? undefined : current.folderId ?? null;
    runOptimisticAction(`chat:${chatId}:pinned`, productionActions.togglePin(chatId, next, sortOrder, folderId, sendSortOrder), () => {
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, pinned: current.pinned, sortOrder: current.sortOrder } : chat) }));
    });
  },
  moveChat: (chatId, folderId, { floor, sendSortOrder = false } = {}) => {
    const current = get().chats.find((chat) => chat.id === chatId);
    if (!current) return;
    const others = visibleHistoryChats(get().chats).filter((chat) => chat.id !== chatId);
    // As on the web: to the top of its new list, above its Files items too (the server places it
    // so); pinned chats keep their pinned position.
    const sortOrder = current.pinned ? current.sortOrder : topChatSortOrder(others, folderId, { floor });
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, folderId, inFilesRoot: false, sortOrder } : chat) }));
    runOptimisticAction(`chat:${chatId}:folder`, productionActions.moveChat(chatId, folderId, sendSortOrder ? sortOrder : undefined), () => {
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, folderId: current.folderId, inFilesRoot: current.inFilesRoot, sortOrder: current.sortOrder } : chat) }));
    });
  },
  archiveChat: (chatId, archiveFolderId) => {
    const current = get().chats.find((chat) => chat.id === chatId);
    if (!current) return Promise.resolve('failed');
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, pinned: false, folderId: archiveFolderId, inFilesRoot: false } : chat) }));
    const action = productionActions.archiveChat(chatId);
    runOptimisticAction(`chat:${chatId}:archive`, action, () => {
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, pinned: current.pinned, folderId: current.folderId, inFilesRoot: current.inFilesRoot } : chat) }));
    });
    // Kept for later offline, the change resolves with nothing.
    return action.then((result) => result === undefined ? 'queued' : 'sent', () => 'failed');
  },
  setChatAutoExpiration: (chatId, enabled) => {
    const current = get().chats.find((chat) => chat.id === chatId);
    if (!current || current.temporary) return;
    const previous = current.expiresAt ?? null;
    const expiresAt = enabled ? automaticExpirationDeadline() : null;
    if (enabled && expiresAt === null) return;
    set((state) => ({
      chats: state.chats.map((chat) => chat.id === chatId && !chat.temporary ? { ...chat, expiresAt } : chat),
    }));
    runOptimisticAction(`chat:${chatId}:expiration`, productionActions.setChatAutoExpiration(chatId, enabled), () => {
      set((state) => ({
        chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, expiresAt: previous } : chat),
      }));
    });
  },
  trashChat: (chatId) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    const previousIndex = get().chats.findIndex((chat) => chat.id === chatId);
    set((state) => {
    const duration = retentionMs[state.preferences.trashRetention];
    if (duration === 0) return { chats: state.chats.filter((chat) => chat.id !== chatId) };
    const deletedAt = Date.now();
    return { chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, deletedAt, expiresAt: null, purgeAt: duration === null ? null : deletedAt + duration, pinned: false } : chat) };
    });
    runOptimisticAction(`chat:${chatId}:deleted`, productionActions.trashChat(chatId), () => {
      if (!previous) return;
      set((state) => {
        const existing = state.chats.findIndex((chat) => chat.id === chatId);
        if (existing < 0) {
          const chats = [...state.chats];
          chats.splice(Math.max(0, previousIndex), 0, previous);
          return { chats };
        }
        return { chats: state.chats.map((chat) => chat.id === chatId ? {
          ...chat, deletedAt: previous.deletedAt, expiresAt: previous.expiresAt, purgeAt: previous.purgeAt, pinned: previous.pinned,
        } : chat) };
      });
    });
  },
  trashAllChats: () => {
    const previous = get().chats;
    set((state) => {
      const duration = retentionMs[state.preferences.trashRetention];
      if (duration === 0) return { chats: [] };
      const deletedAt = Date.now();
      return { chats: state.chats.map((chat) => chat.deletedAt === null ? {
        ...chat,
        deletedAt,
        expiresAt: null,
        purgeAt: duration === null ? null : deletedAt + duration,
        pinned: false,
      } : chat) };
    });
    runOptimisticAction('chats:all:deleted', productionActions.trashAllChats(), () => set((state) => {
      const previousById = new Map(previous.map((chat) => [chat.id, chat]));
      const currentIds = new Set(state.chats.map((chat) => chat.id));
      return {
        chats: [
          ...state.chats.map((chat) => {
            const before = previousById.get(chat.id);
            return before && before.deletedAt === null
              ? { ...chat, deletedAt: before.deletedAt, expiresAt: before.expiresAt, purgeAt: before.purgeAt, pinned: before.pinned }
              : chat;
          }),
          ...previous.filter((chat) => !currentIds.has(chat.id)),
        ],
      };
    }));
  },
  restoreChat: (chatId) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, deletedAt: null, expiresAt: null, purgeAt: null, updatedAt: Date.now() } : chat) }));
    runOptimisticAction(`chat:${chatId}:deleted`, productionActions.restoreChat(chatId), () => {
      if (!previous) return;
      set((state) => ({ chats: state.chats.map((chat) => chat.id === chatId ? {
        ...chat, deletedAt: previous.deletedAt, expiresAt: previous.expiresAt, purgeAt: previous.purgeAt, updatedAt: previous.updatedAt,
      } : chat) }));
    });
  },
  permanentlyDeleteChat: (chatId) => {
    const previous = get().chats.find((chat) => chat.id === chatId);
    const previousIndex = get().chats.findIndex((chat) => chat.id === chatId);
    const previousMessages = get().messagesByChatId[chatId];
    const previousDetailLoaded = get().detailLoadedByChatId[chatId];
    const previousQueued = get().queuedMessagesByChatId[chatId];
    set((state) => {
      const removed = new Set([chatId]);
      return {
        chats: state.chats.filter((chat) => chat.id !== chatId),
        messagesByChatId: omitChatKeys(state.messagesByChatId, removed),
        detailLoadedByChatId: omitChatKeys(state.detailLoadedByChatId, removed),
        queuedMessagesByChatId: omitChatKeys(state.queuedMessagesByChatId, removed),
      };
    });
    runOptimisticAction(`chat:${chatId}:permanent`, productionActions.permanentlyDeleteChat(chatId), () => {
      if (!previous) return;
      set((state) => {
        if (state.chats.some((chat) => chat.id === chatId)) return state;
        const chats = [...state.chats];
        chats.splice(Math.max(0, previousIndex), 0, previous);
        return {
          chats,
          ...(previousMessages !== undefined ? { messagesByChatId: { ...state.messagesByChatId, [chatId]: previousMessages } } : {}),
          ...(previousDetailLoaded !== undefined ? { detailLoadedByChatId: { ...state.detailLoadedByChatId, [chatId]: previousDetailLoaded } } : {}),
          ...(previousQueued !== undefined ? { queuedMessagesByChatId: { ...state.queuedMessagesByChatId, [chatId]: previousQueued } } : {}),
        };
      });
    });
  },
  emptyTrash: () => {
    const snapshot = get();
    const previousDeleted = snapshot.chats.filter((chat) => chat.deletedAt !== null);
    const removedIds = new Set(previousDeleted.map((chat) => chat.id));
    const previousMessages: PrototypeStore['messagesByChatId'] = {};
    const previousDetailLoaded: PrototypeStore['detailLoadedByChatId'] = {};
    const previousQueued: PrototypeStore['queuedMessagesByChatId'] = {};
    for (const chat of previousDeleted) {
      if (snapshot.messagesByChatId[chat.id] !== undefined) previousMessages[chat.id] = snapshot.messagesByChatId[chat.id]!;
      if (snapshot.detailLoadedByChatId[chat.id] !== undefined) previousDetailLoaded[chat.id] = snapshot.detailLoadedByChatId[chat.id]!;
      if (snapshot.queuedMessagesByChatId[chat.id] !== undefined) previousQueued[chat.id] = snapshot.queuedMessagesByChatId[chat.id]!;
    }
    set((state) => ({
      chats: state.chats.filter((chat) => chat.deletedAt === null),
      messagesByChatId: omitChatKeys(state.messagesByChatId, removedIds),
      detailLoadedByChatId: omitChatKeys(state.detailLoadedByChatId, removedIds),
      queuedMessagesByChatId: omitChatKeys(state.queuedMessagesByChatId, removedIds),
    }));
    runOptimisticAction('trash:all:permanent', productionActions.emptyTrash(), () => set((state) => {
      const currentIds = new Set(state.chats.map((chat) => chat.id));
      const restored = previousDeleted.filter((chat) => !currentIds.has(chat.id));
      if (restored.length === 0) return state;
      const nextMessages = { ...state.messagesByChatId };
      const nextDetailLoaded = { ...state.detailLoadedByChatId };
      const nextQueued = { ...state.queuedMessagesByChatId };
      for (const chat of restored) {
        if (previousMessages[chat.id] !== undefined && nextMessages[chat.id] === undefined) nextMessages[chat.id] = previousMessages[chat.id]!;
        if (previousDetailLoaded[chat.id] !== undefined && nextDetailLoaded[chat.id] === undefined) nextDetailLoaded[chat.id] = previousDetailLoaded[chat.id]!;
        if (previousQueued[chat.id] !== undefined && nextQueued[chat.id] === undefined) nextQueued[chat.id] = previousQueued[chat.id]!;
      }
      return {
        chats: [...state.chats, ...restored],
        messagesByChatId: nextMessages,
        detailLoadedByChatId: nextDetailLoaded,
        queuedMessagesByChatId: nextQueued,
      };
    }));
  },
  appendMessage: (chatId, message) => set((state) => {
    const current = state.messagesByChatId[chatId] ?? state.chats.find((chat) => chat.id === chatId)?.messages ?? EMPTY_PROTOTYPE_MESSAGES;
    const nextMessages = current.some((candidate) => candidate.id === message.id)
      ? current.map((candidate) => candidate.id === message.id ? { ...candidate, ...message } : candidate)
      : [...current, message];
    return {
      messagesByChatId: { ...state.messagesByChatId, [chatId]: nextMessages },
    };
  }),
  updateMessage: (chatId, messageId, patch) => set((state) => {
    const current = state.messagesByChatId[chatId] ?? state.chats.find((chat) => chat.id === chatId)?.messages;
    if (!current || !current.some((message) => message.id === messageId)) return state;
    return {
      messagesByChatId: {
        ...state.messagesByChatId,
        [chatId]: current.map((message) => message.id === messageId ? { ...message, ...patch } : message),
      },
    };
  }),
  deleteMessageCascade: (chatId, messageId) => set((state) => {
    const current = state.messagesByChatId[chatId] ?? state.chats.find((chat) => chat.id === chatId)?.messages;
    const index = current ? current.findIndex((message) => message.id === messageId) : -1;
    if (index < 0 || !current) return state;
    const sliced = current.slice(0, index);
    return {
      messagesByChatId: { ...state.messagesByChatId, [chatId]: sliced },
      chats: state.chats.map((chat) => chat.id === chatId ? { ...chat, messages: sliced, updatedAt: Date.now() } : chat),
    };
  }),
  setDefaultModel: (defaultModelId) => {
    const previous = get().defaultModelId;
    set({ defaultModelId });
    runOptimisticAction('preference:defaultModelId', productionActions.setPreference('defaultModelId', defaultModelId), () => {
      set({ defaultModelId: previous });
      void usePreferencesStore.getState().setPreference('defaultModelId', previous);
    });
  },
  toggleFavoriteModel: (modelId) => {
    const previous = get().models.find((model) => model.id === modelId)?.favorite;
    const previousIds = usePreferencesStore.getState().favoriteModelIds;
    const favorite = !previous;
    set((state) => ({ models: state.models.map((model) => model.id === modelId ? { ...model, favorite: !model.favorite } : model) }));
    runOptimisticAction(`model:${modelId}:favorite`, productionActions.toggleFavoriteModel(modelId, favorite), () => {
      if (previous === undefined) return;
      set((state) => ({ models: state.models.map((model) => model.id === modelId ? { ...model, favorite: previous } : model) }));
      void usePreferencesStore.getState().setPreference('favoriteModelIds', previousIds);
    });
  },
}));

export const selectFolders = (state: PrototypeStore): PrototypeFolder[] => state.folders;
