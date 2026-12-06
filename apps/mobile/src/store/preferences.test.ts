import { describe, expect, it } from 'vitest'
import { preferencePatchForServer, preferencesFromServer } from './preferenceMapping'

describe('production preference mapping', () => {
  it('defaults prompt suggestions on and shares explicit opt-outs with web', () => {
    expect(preferencesFromServer({}).showPromptSuggestions).toBe(true)
    expect(preferencesFromServer({ showPromptSuggestions: false }).showPromptSuggestions).toBe(false)
    expect(preferencesFromServer({ showPromptSuggestions: true }).showPromptSuggestions).toBe(true)
    expect(preferencePatchForServer('showPromptSuggestions', false)).toEqual({ showPromptSuggestions: false })
  })
  it('syncs model warning visibility and dismissals with web', () => {
    const dismissals = { opus: { at: '2026-09-22T00:00:00.000Z', hash: '0a1b2c3d' } }
    expect(preferencesFromServer({}).showModelWarnings).toBe(true)
    expect(preferencesFromServer({ showModelWarnings: false }).showModelWarnings).toBe(false)
    expect(preferencesFromServer({ modelWarningDismissals: dismissals }).modelWarningDismissals).toEqual(dismissals)
    expect(preferencesFromServer({ modelWarningDismissals: { opus: { at: 'bad' } } }).modelWarningDismissals).toEqual({})
    expect(preferencePatchForServer('showModelWarnings', false)).toEqual({ showModelWarnings: false })
    expect(preferencePatchForServer('modelWarningDismissals', dismissals)).toEqual({ modelWarningDismissals: dismissals })
  })
  it('shares response costs and the Agent cost warning with web defaults', () => {
    expect(preferencesFromServer({})).toMatchObject({ showResponseCost: false, agentCostLimitEnabled: true, agentCostLimitMicros: 1_000_000 })
    expect(preferencesFromServer({ showResponseCost: true, agentCostLimitEnabled: false, agentCostLimitMicros: 2_500_000 }))
      .toMatchObject({ showResponseCost: true, agentCostLimitEnabled: false, agentCostLimitMicros: 2_500_000 })
    expect(preferencesFromServer({ showResponseCost: 'yes', agentCostLimitMicros: 1 })).toMatchObject({ showResponseCost: false, agentCostLimitMicros: 1_000_000 })
    expect(preferencePatchForServer('showResponseCost', true)).toEqual({ showResponseCost: true })
    expect(preferencePatchForServer('agentCostLimitEnabled', false)).toEqual({ agentCostLimitEnabled: false })
    expect(preferencePatchForServer('agentCostLimitMicros', 500_000)).toEqual({ agentCostLimitMicros: 500_000 })
  })
  it('shares the agent’s Files permissions with server defaults', () => {
    expect(preferencesFromServer({})).toMatchObject({ agentFilesAskBeforeBrowsing: true, agentFileChangeMode: 'suggest', quizzesEnabled: true })
    expect(preferencesFromServer({ agentFilesAskBeforeBrowsing: false, agentFileChangeMode: 'write', quizzesEnabled: false }))
      .toMatchObject({ agentFilesAskBeforeBrowsing: false, agentFileChangeMode: 'write', quizzesEnabled: false })
    expect(preferencesFromServer({ agentFilesAskBeforeBrowsing: 'no', agentFileChangeMode: 'everything', quizzesEnabled: 'no' }))
      .toMatchObject({ agentFilesAskBeforeBrowsing: true, agentFileChangeMode: 'suggest', quizzesEnabled: true })
    expect(preferencePatchForServer('agentFilesAskBeforeBrowsing', false)).toEqual({ agentFilesAskBeforeBrowsing: false })
    expect(preferencePatchForServer('agentFileChangeMode', 'read')).toEqual({ agentFileChangeMode: 'read' })
    expect(preferencePatchForServer('quizzesEnabled', false)).toEqual({ quizzesEnabled: false })
  })
  it('shares composer sync as an account preference with enabled defaults', () => {
    expect(preferencesFromServer({ composerSyncEnabled: false }).composerSyncEnabled).toBe(false)
    expect(preferencesFromServer({}).composerSyncEnabled).toBe(true)
    expect(preferencePatchForServer('composerSyncEnabled', false)).toEqual({ composerSyncEnabled: false })
  })
  it('shares chat order with the web sidebar and ignores unknown modes', () => {
    expect(preferencesFromServer({ chatSortMode: 'recent' }).chatSortMode).toBe('recent')
    expect(preferencesFromServer({ chatSortMode: 'alphabetical' }).chatSortMode).toBeUndefined()
  })
  it('shares the trash color with the web, where null is the default and unknown colors fall back to red', () => {
    expect(preferencesFromServer({ trashColor: 'teal' }).trashColor).toBe('teal')
    expect(preferencesFromServer({ trashColor: null }).trashColor).toBeNull()
    expect(preferencesFromServer({ trashColor: 'chartreuse' }).trashColor).toBe('red')
    expect(preferencesFromServer({}).trashColor).toBeUndefined()
    expect(preferencePatchForServer('trashColor', 'purple')).toEqual({ trashColor: 'purple' })
  })
  it('hydrates the mobile names used by the web settings bridge', () => {
    expect(preferencesFromServer({
      theme: 'dark', localAttachmentCacheMb: 96, localChatLimit: 200,
      trashRetention: '7d', automaticChatExpiration: '24h', newChatAutoExpire: false, memoryEnabled: true, agentModeEnabled: false, ignored: 'value',
      favoriteModelIds: ['model-b', 'model-a', 'model-b'], providerOrder: ['lab-b', 'lab-a'],
      generation: { 'model-a': { reasoning: 'high', style: 'concise' } },
      agentModes: { 'model-a': false, 'model-b': true },
      customInstructions: 'Be terse.', instructionPresetSelections: { casual: true },
    })).toEqual({
      imageGeneration: { enabled: false, modelId: null }, speech: { modelId: null, models: {} },
      composerSyncEnabled: true, showPromptSuggestions: true, showModelWarnings: true, modelWarningDismissals: {},
      showResponseCost: false, agentCostLimitEnabled: true, agentCostLimitMicros: 1_000_000,
      agentFilesAskBeforeBrowsing: true, agentFileChangeMode: 'suggest', quizzesEnabled: true,
      theme: 'dark', attachmentCacheMb: 96, localChatLimit: 50,
      trashRetention: '7d', automaticChatExpiration: '24h', newChatAutoExpire: false, memoryEnabled: true,
      favoriteModelIds: ['model-b', 'model-a'], providerOrder: ['lab-b', 'lab-a'],
      generation: { 'model-a': { reasoning: 'high', style: 'concise' } },
      agentModes: { 'model-a': false, 'model-b': true },
      customInstructions: 'Be terse.', instructionPresetSelections: { casual: true },
    })
  })

  it('syncs custom instructions and preset selections with web', () => {
    expect(preferencesFromServer({}).customInstructions).toBeUndefined()
    expect(preferencesFromServer({}).instructionPresetSelections).toEqual({})
    expect(preferencesFromServer({ customInstructions: 42 }).customInstructions).toBeUndefined()
    expect(preferencesFromServer({ customInstructions: '' }).customInstructions).toBe('')
    expect(preferencesFromServer({ instructionPresetSelections: { casual: 'yes' } }).instructionPresetSelections).toEqual({})
    expect(preferencesFromServer({ instructionPresetSelections: { casual: false, formal: true } }).instructionPresetSelections)
      .toEqual({ casual: false, formal: true })
    expect(preferencePatchForServer('customInstructions', 'Never apologize.')).toEqual({ customInstructions: 'Never apologize.' })
    expect(preferencePatchForServer('instructionPresetSelections', { casual: true })).toEqual({ instructionPresetSelections: { casual: true } })
  })

  it('maps mobile-only names back to the server and ignores device-only settings', () => {
    expect(preferencePatchForServer('attachmentCacheMb', 64)).toEqual({ localAttachmentCacheMb: 64 })
    expect(preferencePatchForServer('trashRetention', '90d')).toEqual({ trashRetention: '90d' })
    expect(preferencePatchForServer('automaticChatExpiration', '7d')).toEqual({ automaticChatExpiration: '7d' })
    expect(preferencePatchForServer('newChatAutoExpire', false)).toEqual({ newChatAutoExpire: false })
    expect(preferencePatchForServer('chatSortMode', 'recent')).toEqual({ chatSortMode: 'recent' })
    expect(preferencePatchForServer('memoryEnabled', true)).toEqual({ memoryEnabled: true })
    expect(preferencePatchForServer('favoriteModelIds', ['model-b', 'model-a'])).toEqual({ favoriteModelIds: ['model-b', 'model-a'] })
    expect(preferencePatchForServer('providerOrder', ['lab-b', 'lab-a'])).toEqual({ providerOrder: ['lab-b', 'lab-a'] })
    expect(preferencePatchForServer('generation', { 'model-a': { reasoning: 'high' } })).toEqual({
      generation: { 'model-a': { reasoning: 'high' } },
    })
    expect(preferencePatchForServer('agentModes', { 'model-a': false })).toEqual({ agentModes: { 'model-a': false } })
    expect(preferencePatchForServer('haptics', false)).toBeNull()
    expect(preferencesFromServer({ agentModeEnabled: false }).agentModes).toEqual({})
  })

  it('clears synchronized model preferences when older servers omit them', () => {
    expect(preferencesFromServer({})).toEqual({ imageGeneration: { enabled: false, modelId: null }, speech: { modelId: null, models: {} }, composerSyncEnabled: true, showPromptSuggestions: true, showModelWarnings: true, modelWarningDismissals: {}, showResponseCost: false, agentCostLimitEnabled: true, agentCostLimitMicros: 1_000_000, agentFilesAskBeforeBrowsing: true, agentFileChangeMode: 'suggest', quizzesEnabled: true, favoriteModelIds: [], providerOrder: [], generation: {}, agentModes: {}, instructionPresetSelections: {} })
  })

  it('filters malformed generation preferences from server settings', () => {
    expect(preferencesFromServer({
      generation: {
        valid: { reasoning: 'medium', ignored: 42 },
        missing: null,
        list: ['high'],
      },
    }).generation).toEqual({ valid: { reasoning: 'medium' } })
    expect(preferencesFromServer({ generation: 'invalid' }).generation).toEqual({})
  })

  it('filters malformed Agent mode preferences from server settings', () => {
    expect(preferencesFromServer({
      agentModes: { valid: false, enabled: true, ignored: 'false' },
    }).agentModes).toEqual({ valid: false, enabled: true })
    expect(preferencesFromServer({ agentModes: ['invalid'] }).agentModes).toEqual({})
  })
})

it('round-trips speech preferences across clients and clears malformed legacy values', () => {
  const speech = { modelId: 'tts', models: { tts: { voice: 'coral', instructions: 'Calm', speed: 1.2 } } }
  expect(preferencesFromServer({ speech }).speech).toEqual(speech)
  expect(preferencePatchForServer('speech', speech)).toEqual({ speech })
  expect(preferencesFromServer({ speech: { models: { tts: { speed: 9 } } } }).speech).toEqual({ modelId: null, models: {} })
})

it('round-trips image opt-in and preserves unavailable model IDs', () => {
  const imageGeneration = { enabled: true, modelId: 'retired-image' }
  expect(preferencesFromServer({ imageGeneration }).imageGeneration).toEqual(imageGeneration)
  expect(preferencePatchForServer('imageGeneration', imageGeneration)).toEqual({ imageGeneration })
  expect(preferencesFromServer({ imageGeneration: { enabled: 'yes' } }).imageGeneration).toEqual({ enabled: false, modelId: null })
})
