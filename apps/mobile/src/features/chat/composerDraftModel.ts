import type { ComposerState } from '@pulpo/contracts'
import type { GenerationSelections } from './generationOptions'

/**
 * A peer can know models, presets or choices missing from this catalog. Fill
 * in absent defaults for sync and keep the peer's values until the user makes
 * a choice. Generation requests still use the locally resolved selections.
 */
export function composerDraftModel(
  id: string,
  resolved: GenerationSelections,
  saved: GenerationSelections | undefined,
  unavailable: ComposerState['model'] = null,
) {
  const sharedPresets = saved ? { ...resolved, ...saved } : resolved
  return { sharedPresets, sharedModel: unavailable ?? { id, presets: sharedPresets } }
}
