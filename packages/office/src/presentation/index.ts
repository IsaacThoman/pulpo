/**
 * Presentations (`.pptx` live documents): the deck model, its Y.Doc layout, slide-text schema,
 * new-deck content, text projection, and model hash, shared by the server, the web editor, and
 * the mobile editor page.
 */
import { OFFICE_LAYOUTS } from '../kinds/index.js'
export { PRESENTATION_ROOTS, presentationHasContent } from '../kinds/index.js'

export const PRESENTATION_LAYOUT = OFFICE_LAYOUTS.presentation

export type * from './model.js'
export { clampSlideDimension, MAX_SLIDE_SIZE_EMU, MIN_SLIDE_SIZE_EMU } from './model.js'
export * from './order.js'
export * from './text-schema.js'
export * from './text-yjs.js'
export * from './ydeck.js'
export * from './initial.js'
export * from './projection.js'
export * from './hash.js'
export * from './diff.js'
export { deckAssetDigests } from './pptx/assets.js'
