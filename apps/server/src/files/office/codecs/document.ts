import type { DocKindAdapter } from '../../doc-kinds.js'

/**
 * Adds the document codec hooks (import, export, apply, referenced assets, and a richer derived text)
 * to the document adapter. Heavy codec code should be loaded lazily inside the hooks.
 */
export function installDocumentCodec(_adapter: DocKindAdapter): void {}
