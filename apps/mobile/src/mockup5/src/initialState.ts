import { DEFAULT_AGENT_COST_LIMIT_MICROS } from '@pulpo/contracts';
import type { PersistedPrototypeState } from './domain';

export function createInitialState(): PersistedPrototypeState {
  return {
    instance: {
      url: 'https://pulpo.baby',
      name: 'Pulpo',
      version: '',
      signupOpen: false,
      connectedAt: 0,
    },
    session: { status: 'signed-out', user: null },
    models: [],
    defaultModelId: '',
    chats: [],
    folders: [],
    preferences: {
      imageGeneration: { enabled: false, modelId: null },
      speech: { modelId: null, models: {} },
      theme: 'system',
      textSize: 'default',
      sendWithEnter: true,
      streamResponses: true,
      showPromptSuggestions: true, showModelWarnings: true, modelWarningDismissals: {}, showReasoning: true,
      showResponseCost: false, agentCostLimitEnabled: true, agentCostLimitMicros: DEFAULT_AGENT_COST_LIMIT_MICROS,
      agentFilesAskBeforeBrowsing: true, agentFileChangeMode: 'suggest', quizzesEnabled: true,
      memoryEnabled: false,
      customInstructions: '',
      instructionPresetSelections: {},
      haptics: true,
      localChatLimit: 50,
      attachmentCacheMb: 50,
      trashRetention: '30d',
      automaticChatExpiration: '24h',
      newChatAutoExpire: false,
      chatSortMode: 'default',
    },
  };
}
