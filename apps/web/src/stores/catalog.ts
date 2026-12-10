import { DEFAULT_MODEL_WARNING_DISMISS_DAYS, UNKNOWN_MODEL_ID } from '@pulpo/contracts'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Model } from '@/lib/types'
import { apiRequest } from '@/lib/api'
import { CODEX_LAB_ID, findCatalogModel } from '@/lib/catalog-model'
import type { CatalogIconReference } from '@/lib/catalog-icons'
import { ui } from '@/i18n/ui'

function emptyModel(): Model {
  return {
    id: '', name: 'Configure a model', providerGroupId: 'internal', provider: 'OpenAI', inferenceProvider: 'Not configured',
    labLogo: 'openai', modelLogo: 'openai', description: ui("An administrator needs to configure an OpenAI model."),
    labCustomIcon: null, modelCustomIcon: null,
    contextWindow: 0, tags: [], iconLight: '#18181b', iconDark: '#fafafa', inputPrice: 0,
    outputPrice: 0, perMessagePrice: 0, enabled: false, agentEnabled: false, presets: [],
  }
}

interface ServerModel {
  id: string
  name: string
  description: string
  warningMessage?: string
  warningDismissDays?: number
  contextWindow: number
  tags: string[]
  inputPriceMicros: number
  outputPriceMicros: number
  perRequestPriceMicros: number
  enabled: boolean
  visible: boolean
  logo: string | null
  customIcon?: CatalogIconReference | null
  iconLight: string | null
  iconDark: string | null
  provider: { id: string; name: string }
  lab: { id: string; name: string; logo: string; customIcon?: CatalogIconReference | null } | null
  presets: Model['presets']
  agentEnabled: boolean
  dataRetention?: Model['dataRetention']
}

function fromServer(model: ServerModel): Model {
  return {
    id: model.id, name: model.name, description: model.description,
    warningMessage: model.warningMessage ?? '', warningDismissDays: model.warningDismissDays ?? DEFAULT_MODEL_WARNING_DISMISS_DAYS,
    providerGroupId: model.lab?.id ?? 'internal',
    provider: model.lab?.name ?? 'Internal', inferenceProvider: model.provider.name,
    labLogo: model.lab?.logo ?? 'pulpo', modelLogo: model.logo ?? model.lab?.logo ?? 'pulpo',
    labCustomIcon: model.lab?.customIcon ?? null,
    modelCustomIcon: model.customIcon ?? (model.logo ? null : model.lab?.customIcon ?? null),
    contextWindow: model.contextWindow,
    tags: model.tags.filter((tag): tag is Model['tags'][number] => ['vision', 'reasoning', 'tools', 'fast', 'code'].includes(tag)),
    iconLight: model.iconLight ?? '#18181b', iconDark: model.iconDark ?? '#fafafa',
    inputPrice: model.inputPriceMicros / 1_000_000,
    outputPrice: model.outputPriceMicros / 1_000_000,
    perMessagePrice: model.perRequestPriceMicros / 1_000_000,
    enabled: model.enabled, agentEnabled: model.agentEnabled, presets: model.presets,
    dataRetention: model.dataRetention ?? null,
  }
}

interface CatalogState {
  models: Model[]
  loaded: boolean
  agentAvailable: boolean
  /** The instance lets desktop apps lend the agent their computer ("This computer"). */
  computerAccess: boolean
  /** The instance gives cloud workspaces a screen the chat's owner can watch and take over. */
  workspaceScreen: boolean
  codexEnabled: boolean
  setCodexEnabled: (enabled: boolean) => void
  load: (force?: boolean) => Promise<void>
}

let catalogRequestVersion = 0
let inFlightCatalogLoad: Promise<void> | null = null
let lastCatalogLoadedAt = 0
const CATALOG_DEDUPE_MS = 3_000

export const useCatalog = create<CatalogState>()(persist((set, get) => ({
  models: [],
  loaded: false,
  agentAvailable: false,
  computerAccess: false,
  workspaceScreen: false,
  codexEnabled: false,
  setCodexEnabled: (enabled) => {
    if (get().codexEnabled === enabled) return
    catalogRequestVersion += 1
    inFlightCatalogLoad = null
    lastCatalogLoadedAt = 0
    set((state) => ({ codexEnabled: enabled, models: filterCodexModels(state.models, enabled) }))
  },
  load: (force = false) => {
    if (!force) {
      if (inFlightCatalogLoad) return inFlightCatalogLoad
      if (lastCatalogLoadedAt > 0 && Date.now() - lastCatalogLoadedAt < CATALOG_DEDUPE_MS) {
        return Promise.resolve()
      }
    }
    const version = ++catalogRequestVersion
    const request = (async () => {
      try {
        const response = await apiRequest<{ data: ServerModel[]; agentAvailable?: boolean; computerAccess?: boolean; workspaceScreen?: boolean; codexEnabled?: boolean }>('/api/models')
        if (version !== catalogRequestVersion) return
        lastCatalogLoadedAt = Date.now()
        set({ models: filterCodexModels(response.data.map(fromServer), response.codexEnabled === true), agentAvailable: response.agentAvailable ?? false, computerAccess: response.computerAccess === true, workspaceScreen: response.workspaceScreen === true, codexEnabled: response.codexEnabled === true, loaded: true })
      } catch {
        // Persisted catalog remains available while offline.
      }
    })().finally(() => {
      if (inFlightCatalogLoad === request) inFlightCatalogLoad = null
    })
    inFlightCatalogLoad = request
    return request
  },
}), {
  name: 'pulpo-model-catalog',
  partialize: (state) => ({ models: state.models }),
  merge: (persisted, current) => ({
    ...current,
    models: filterCodexModels((persisted as { models?: Model[] } | undefined)?.models ?? [], false),
  }),
}))

export function filterCodexModels(models: Model[], enabled: boolean): Model[] {
  return enabled ? models : models.filter((model) => model.providerGroupId !== CODEX_LAB_ID && !model.id.startsWith('codex:'))
}

export function getCatalogModel(id: string): Model {
  const models = useCatalog.getState().models
  const model = findCatalogModel(models, id)
  if (model) return model
  if (!id) return models[0] ?? emptyModel()
  if (id === UNKNOWN_MODEL_ID) {
    return {
      ...emptyModel(),
      id,
      name: 'unknown model',
      provider: 'Pulpo',
      inferenceProvider: 'Pulpo',
      labLogo: 'pulpo',
      modelLogo: 'pulpo',
      labCustomIcon: null,
      modelCustomIcon: null,
      description: ui("The original model was deleted from this Pulpo instance."),
    }
  }
  return {
    ...emptyModel(),
    id,
    name: id,
    labLogo: 'pulpo',
    modelLogo: 'pulpo',
    description: ui("This model is not available in the current catalog."),
  }
}
