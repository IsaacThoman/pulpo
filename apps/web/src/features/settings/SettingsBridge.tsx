import { useCallback, useEffect, useRef } from 'react'
import { normalizeSidebarPins } from '@/lib/sidebar-pins'
import { useQuery } from '@tanstack/react-query'
import { modelPreferencesSchema, type FollowedModelDefaults } from '@pulpo/contracts'
import { LatestValueQueue } from '@pulpo/client-core'
import { apiRequest, ApiError, isNetworkError } from '@/lib/api'
import { enforceAttachmentQuota } from '@/lib/local-first/attachment-cache'
import { enqueueMutation } from '@/lib/local-first/outbox'
import { localAccountKey, localDb } from '@/lib/local-first/database'
import { useAuth } from '@/stores/auth'
import { useModels } from '@/stores/models'
import { DEFAULT_SETTINGS, normalizeColorThemeId, normalizeCustomThemes, normalizeLanguage, useSettings, type SettingsState } from '@/stores/settings'
import { isDesktopRuntime } from '@/lib/runtime'
import { normalizeAnimationSpeed } from '@/lib/animation-speed'
import { instanceColorThemesQuery } from './instance-color-themes'

const persistedKeys = [
  'imageGeneration', 'speech', 'composerSyncEnabled', 'theme', 'colorTheme', 'customThemes', 'language', 'sendWithEnter', 'doubleShiftSearch', 'streamResponses', 'showPromptSuggestions', 'showModelWarnings', 'modelWarningDismissals', 'showReasoning', 'showResponseCost',
  'agentCostLimitEnabled', 'agentCostLimitMicros', 'agentFilesAskBeforeBrowsing', 'agentFileChangeMode', 'quizzesEnabled',
  'chatWidth', 'animationSpeed', 'customInstructions', 'instructionPresetSelections', 'nickname', 'memoryEnabled', 'agentModes',
  'leaderboardColor', 'generation',
  'localChatLimit',
  'localAttachmentCacheMb',
  'trashRetention',
  'automaticChatExpiration',
  'newChatAutoExpire',
  'defaultModelId',
  'sidebarPins',
  'chatSortMode',
  'fileDoubleClickAction',
  'trashColor',
] as const
type PersistedKey = typeof persistedKeys[number]
type SettingsDocument = {
  values: Record<string, unknown>
  followedModelDefaults?: FollowedModelDefaults
  newAccountFavoriteModelIds?: string[]
}

const settingsMutations = new LatestValueQueue<string, Record<string, unknown>, boolean>()
const modelPreferenceMutations = new LatestValueQueue<string, ReturnType<typeof modelPreferencesSnapshot>, boolean>()

function settingsSnapshot(keys: Iterable<PersistedKey>) {
  const state = useSettings.getState()
  return Object.fromEntries([...keys].map((key) => [key, state[key]]))
}

function sameSetting(left: unknown, right: unknown): boolean {
  if (left === right) return true
  return JSON.stringify(left) === JSON.stringify(right)
}

async function persistSettings(userId: string, body: Record<string, unknown>): Promise<boolean> {
  const id = `settings-preferences:${localAccountKey(userId)}`
  try {
    await apiRequest('/api/settings', { method: 'PATCH', body })
    await localDb.outbox.delete(id)
    return true
  } catch (error) {
    if (!(isNetworkError(error) || (error instanceof ApiError && error.status >= 500))) throw error
    await enqueueMutation({ id, userId, method: 'PATCH', path: '/api/settings', body })
    return false
  }
}

function modelPreferencesSnapshot() {
  const state = useModels.getState()
  return {
    // Null keeps following the new-account defaults instead of pinning today's list.
    favoriteModelIds: state.favoritesFollowDefaults ? null : state.favoriteModelIds,
    providerOrder: state.providerOrder,
  }
}

async function persistModelPreferences(userId: string, body: ReturnType<typeof modelPreferencesSnapshot>): Promise<boolean> {
  const id = `settings-model-preferences:${localAccountKey(userId)}`
  try {
    await apiRequest('/api/settings', { method: 'PATCH', body })
    await localDb.outbox.delete(id)
    return true
  } catch (error) {
    if (!(isNetworkError(error) || (error instanceof ApiError && error.status >= 500))) throw error
    await enqueueMutation({
      id,
      userId,
      method: 'PATCH',
      path: '/api/settings',
      body,
    })
    return false
  }
}

export function SettingsBridge() {
  const userId = useAuth((state) => state.user?.id)
  const instanceReady = useAuth((state) => state.instanceReady)
  const networkReady = !isDesktopRuntime() || instanceReady
  const attachmentCacheMb = useSettings((state) => state.localAttachmentCacheMb)
  const hydrated = useRef(false)
  const modelsHydrated = useRef(false)
  const modelsDirty = useRef(false)
  const dirtyKeys = useRef(new Set<PersistedKey>())
  const applyingRemote = useRef(false)
  const { data, refetch } = useQuery({
    queryKey: ['settings', userId],
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: () => apiRequest<SettingsDocument>('/api/settings'),
    enabled: Boolean(networkReady && userId),
  })
  const { data: instanceColorThemes } = useQuery({
    ...instanceColorThemesQuery(userId),
    enabled: Boolean(networkReady && userId),
  })

  useEffect(() => {
    if (!userId) return
    if (useSettings.getState().ownerUserId !== userId) {
      useSettings.setState({ ...DEFAULT_SETTINGS, ownerUserId: userId })
      dirtyKeys.current.clear()
    }
    if (useModels.getState().ownerUserId !== userId) {
      useModels.setState({
        ownerUserId: userId,
        favoriteModelIds: [],
        favoritesFollowDefaults: false,
        newAccountFavoriteModelIds: [],
        newAccountFavoritesLoaded: false,
        providerOrder: [],
      })
    }
  }, [userId])

  useEffect(() => {
    useSettings.setState({ instanceThemes: instanceColorThemes?.themes ?? [] })
  }, [instanceColorThemes, userId])
  useEffect(() => () => { useSettings.setState({ instanceThemes: [] }) }, [])

  useEffect(() => {
    if (userId) void enforceAttachmentQuota(userId, attachmentCacheMb)
  }, [userId, attachmentCacheMb])

  const applyRemoteSettings = useCallback((remote: SettingsDocument) => {
    if (!userId) return
    applyingRemote.current = true
    try {
      const local = useSettings.getState()
      const next: Partial<SettingsState> = {
        ...DEFAULT_SETTINGS,
        ...remote.values,
        language: normalizeLanguage(remote.values.language),
        animationSpeed: normalizeAnimationSpeed(remote.values.animationSpeed),
        sidebarPins: normalizeSidebarPins(remote.values.sidebarPins),
        colorTheme: normalizeColorThemeId(remote.values.colorTheme),
        customThemes: normalizeCustomThemes(remote.values.customThemes),
        quizzesEnabled: remote.values.quizzesEnabled !== false,
        instanceThemes: local.instanceThemes,
        ownerUserId: userId,
      }
      for (const key of dirtyKeys.current) {
        if (sameSetting(remote.values[key], local[key])) dirtyKeys.current.delete(key)
        else next[key] = local[key] as never
      }
      useSettings.setState(next)
      const modelPreferences = modelPreferencesSchema.parse(remote.values)
      const favoritesFollowDefaults = remote.followedModelDefaults?.favoriteModelIds ?? false
      const newAccountFavoriteModelIds = remote.newAccountFavoriteModelIds ?? []
      const newAccountFavoritesLoaded = Array.isArray(remote.newAccountFavoriteModelIds)
      const localModels = modelPreferencesSnapshot()
      const matchesLocal = JSON.stringify({
        favoriteModelIds: favoritesFollowDefaults ? null : modelPreferences.favoriteModelIds,
        providerOrder: modelPreferences.providerOrder,
      }) === JSON.stringify(localModels)
      if (!modelsDirty.current || matchesLocal) {
        useModels.setState({
          ...modelPreferences,
          favoritesFollowDefaults,
          ownerUserId: userId,
          newAccountFavoriteModelIds,
          newAccountFavoritesLoaded,
        })
        modelsDirty.current = false
      } else {
        useModels.setState({
          newAccountFavoriteModelIds,
          newAccountFavoritesLoaded,
        })
      }
    } finally {
      applyingRemote.current = false
    }
    hydrated.current = true
    modelsHydrated.current = true
  }, [userId])

  useEffect(() => {
    if (data) applyRemoteSettings(data)
  }, [applyRemoteSettings, data])

  useEffect(() => {
    if (!userId) return
    let timer: number | undefined
    const pendingKeys = dirtyKeys.current
    const unsubscribe = useSettings.subscribe((state, previous) => {
      if (!hydrated.current || applyingRemote.current) return
      let changed = false
      for (const key of persistedKeys) {
        if (!sameSetting(state[key], previous[key])) {
          pendingKeys.add(key)
          changed = true
        }
      }
      if (!changed) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const body = settingsSnapshot(pendingKeys)
        void settingsMutations.enqueue(userId, body, (latest) => persistSettings(userId, latest)).then(async (saved) => {
          if (!saved) return
          const current = useSettings.getState()
          for (const key of [...pendingKeys]) {
            if (sameSetting(current[key], body[key])) pendingKeys.delete(key)
          }
          const refreshed = await refetch()
          if (refreshed.data) applyRemoteSettings(refreshed.data)
        })
      }, 500)
    })
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      hydrated.current = false
      pendingKeys.clear()
    }
  }, [applyRemoteSettings, refetch, userId])

  useEffect(() => {
    if (!userId) return
    let timer: number | undefined
    const unsubscribe = useModels.subscribe((state, previous) => {
      if (!modelsHydrated.current || applyingRemote.current || state.ownerUserId !== userId) return
      if (
        state.favoriteModelIds === previous.favoriteModelIds
        && state.favoritesFollowDefaults === previous.favoritesFollowDefaults
        && state.providerOrder === previous.providerOrder
      ) return
      modelsDirty.current = true
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const body = modelPreferencesSnapshot()
        void modelPreferenceMutations.enqueue(userId, body, (latest) => persistModelPreferences(userId, latest)).then((saved) => {
          const current = modelPreferencesSnapshot()
          if (saved && JSON.stringify(current) === JSON.stringify(body)) {
            modelsDirty.current = false
            void refetch()
          }
        })
      }, 500)
    })
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
      modelsHydrated.current = false
      modelsDirty.current = false
    }
  }, [refetch, userId])

  return null
}
