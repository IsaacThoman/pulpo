import { initialPresentationUpdate, presentationText } from '@pulpo/office/presentation'
import type { DocKindAdapter } from '../../doc-kinds.js'

/**
 * Adds the presentation codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the presentation adapter. Heavy codec code should be loaded lazily inside the hooks.
 *
 * A new deck is the Pulpo theme with a clean master, the seven standard layouts, and one Title
 * slide. Its parts have fixed ids, so the server's copy and an editor's `initializeDeck` of an
 * empty document converge on one deck. The text projection lists each slide's elements by id
 * and name with their text, tables, and speaker notes. Referenced assets use the default scan:
 * every asset digest the deck holds sits in its roots' JSON.
 */
export function installPresentationCodec(adapter: DocKindAdapter): void {
  adapter.initialState = initialPresentationUpdate
  adapter.deriveText = presentationText
}
