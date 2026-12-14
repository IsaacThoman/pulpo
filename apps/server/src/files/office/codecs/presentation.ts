import type { DocKindAdapter } from '../../doc-kinds.js'

/**
 * Adds the presentation codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the presentation adapter. Heavy codec code should be loaded lazily inside the hooks.
 */
export function installPresentationCodec(_adapter: DocKindAdapter): void {}
