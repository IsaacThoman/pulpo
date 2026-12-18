import { Platform } from 'react-native'
import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import { deviceTimeZone } from '@pulpo/client-core'
import type { ResponseSnapshot } from '@pulpo/contracts'
import {
  attachPanelController,
  clearPendingAssistContext,
  detachPanelController,
  getPendingAssistContext,
  onPanelIntent,
  openAppUrl,
  dismissAssistantOverlay,
  endPanelSession,
  setPanelState,
} from '../../../modules/pulpo-assistant/src/PulpoAssistantModule'
import { apiRequest, mobileApi } from '../../api/client'
import { cacheNamespace } from '../../data/database'
import { usePrototypeStore } from '../../mockup5/src/store/prototypeStore'
import { ensureAppStoresHydrated } from '../../providers/appStoreHydration'
import { getAppQueryClient } from '../../providers/queryClient'
import { acquireRealtimeConnection } from '../../providers/realtimeConnectionManager'
import {
  subscribeToChat,
  subscribeToResponse,
  useRealtimeStore,
} from '../../providers/realtimeStore'
import { usePreferencesStore } from '../../store/preferences'
import { useSessionStore } from '../../store/session'
import type { ServerChat } from '../../types'
import { cancelResponse, continuePastCostLimit, persistChat, uploadAttachment } from '../chat/api'
import { toolActivityPresentation } from '../chat/toolActivityPresentation'
import { answerPhoneConfirmation, beginPhoneSession, endPhoneSession } from '../phone-tools/service'
import { usePhoneToolsStore } from '../phone-tools/store'
import { readAloud, speechPlayback } from '../speech/playback'
import {
  createAssistantController,
  type AssistantAccount,
  type AssistantController,
  type AssistantEnvironment,
} from './controller'

/** The signed-in session's namespace, or null. */
function activeNamespace(): string | null {
  const { user, instanceUrl } = useSessionStore.getState()
  return user ? cacheNamespace(instanceUrl, user.id) : null
}

function currentAccount(): AssistantAccount {
  const { status, user, token, instanceUrl } = useSessionStore.getState()
  if (status === 'hydrating') return { status: 'loading', key: null }
  if (status === 'pending' && user) return { status: 'pending', key: null }
  if (status !== 'authenticated' || !user || !token) return { status: 'signed_out', key: null }
  return { status: 'signed_in', key: `${instanceUrl}\n${user.id}\n${token}` }
}

async function hydrateForAssistant(): Promise<void> {
  // The app's Bootstrap loads these only once its UI is active; the headless task runs while the
  // app is in the background, so it loads them itself (joining a load the app already started).
  await ensureAppStoresHydrated()
  const namespace = activeNamespace()
  const phoneTools = usePhoneToolsStore.getState()
  if (namespace && (phoneTools.namespace !== namespace || !phoneTools.hydrated)) await phoneTools.hydrate(namespace)
}

/** Uploads a local JPEG the panel prepared (screenshot or picked photo); its attachment ID, or null. */
async function uploadImage(path: string, chatId: string | null, name: string): Promise<string | null> {
  const uri = path.startsWith('file://') ? path : `file://${path}`
  let sizeBytes = 1
  try {
    const file = new File(uri)
    if (!file.exists || file.size <= 0) return null
    sizeBytes = file.size
  } catch {
    // Upload anyway; the server validates what it receives.
  }
  const uploaded = await uploadAttachment({
    localId: Crypto.randomUUID(),
    name,
    mimeType: 'image/jpeg',
    sizeBytes,
    uri,
    state: 'local',
  }, chatId)
  return uploaded.id
}

export function createAssistantEnvironment(): AssistantEnvironment {
  return {
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    panel: {
      setState: setPanelState,
      attach: attachPanelController,
      detach: detachPanelController,
      openAppUrl,
      dismiss: dismissAssistantOverlay,
      endSession: endPanelSession,
      onIntent: onPanelIntent,
      getPendingAssistContext,
      clearPendingAssistContext,
    },
    hydrate: hydrateForAssistant,
    account: currentAccount,
    settings: () => usePhoneToolsStore.getState().settings,
    preferences: () => {
      const { automaticChatExpiration, newChatAutoExpire, defaultModelId, theme } = usePreferencesStore.getState()
      return { automaticChatExpiration, newChatAutoExpire, defaultModelId, theme }
    },
    subscribeAccount: (listener) => {
      const unsubscribers = [
        useSessionStore.subscribe((state, previous) => {
          if (state.status !== previous.status || state.token !== previous.token
            || state.user?.id !== previous.user?.id || state.instanceUrl !== previous.instanceUrl) {
            // A newly signed-in account brings its own phone-tools settings.
            const namespace = activeNamespace()
            if (namespace && usePhoneToolsStore.getState().namespace !== namespace) {
              void usePhoneToolsStore.getState().hydrate(namespace)
            }
            listener()
          }
        }),
        usePreferencesStore.subscribe(listener),
        usePhoneToolsStore.subscribe(listener),
      ]
      return () => { for (const unsubscribe of unsubscribers) unsubscribe() }
    },
    acquireRealtime: () => {
      const { status, token, user, instanceUrl } = useSessionStore.getState()
      if (status !== 'authenticated' || !token || !user) return () => undefined
      return acquireRealtimeConnection({
        instanceUrl,
        token,
        userId: user.id,
        namespace: cacheNamespace(instanceUrl, user.id),
        queryClient: getAppQueryClient(),
      })
    },
    loadCatalog: async () => {
      // The app keeps the catalog when it has run; a cold start asks the server.
      const store = usePrototypeStore.getState()
      if (store.models.length > 0) {
        return {
          models: store.models.map(({ id, name, enabled, agentEnabled }) => ({ id, name, enabled, agentEnabled })),
          phoneToolsAccess: store.phoneToolsAccess,
        }
      }
      const catalog = await mobileApi.models()
      return {
        models: catalog.data.map(({ id, name, agentEnabled }) => ({ id, name, enabled: true, agentEnabled })),
        phoneToolsAccess: catalog.phoneToolsAccess ?? true,
      }
    },
    realtime: {
      getSnapshot: (responseId) => useRealtimeStore.getState().snapshots[responseId],
      subscribe: (listener) => useRealtimeStore.subscribe(listener),
      receiveSnapshot: (snapshot) => useRealtimeStore.getState().receiveSnapshot(snapshot),
      removeSnapshot: (responseId) => useRealtimeStore.getState().removeSnapshot(responseId),
      subscribeToChat,
      subscribeToResponse,
    },
    api: {
      startChat: (body, idempotencyKey) => apiRequest<{ chat: ServerChat; response: ResponseSnapshot }>(
        '/api/chats/start',
        { method: 'POST', idempotencyKey, body },
      ),
      createResponse: (chatId, body, idempotencyKey) => apiRequest<{ response: ResponseSnapshot }>(
        `/api/chats/${encodeURIComponent(chatId)}/responses`,
        { method: 'POST', idempotencyKey, body },
      ),
      uploadScreenshot: (path, chatId) => uploadImage(path, chatId, 'screen.jpg'),
      uploadPhoto: (path, chatId) => uploadImage(path, chatId, 'photo.jpg'),
      answerPhoneConfirmation,
      continuePastCostLimit,
      cancelResponse,
      persistChat,
    },
    phone: { begin: beginPhoneSession, end: endPhoneSession },
    speech: {
      // The panel is a visible window even though the app itself is in the background.
      readAloud: (key, text) => readAloud(key, text, { fromVisibleWindow: true }),
      stop: () => speechPlayback.stop(),
      getState: () => speechPlayback.getSnapshot(),
      subscribe: (listener) => speechPlayback.subscribe(listener),
    },
    toolLabel: (tool, args) => toolActivityPresentation(tool, args).label,
    randomId: () => Crypto.randomUUID(),
    timeZone: deviceTimeZone,
    now: () => Date.now(),
  }
}

let activeController: AssistantController | null = null

/**
 * The `PulpoAssistantSession` headless task: runs one assistant session and resolves when the panel
 * ends it (or it goes idle). A newer session replaces one still running, so two controllers never
 * answer the same panel.
 */
export async function runAssistantSession(): Promise<void> {
  activeController?.end()
  const controller = createAssistantController(createAssistantEnvironment())
  activeController = controller
  controller.start()
  try {
    await controller.done
  } finally {
    if (activeController === controller) activeController = null
  }
}
