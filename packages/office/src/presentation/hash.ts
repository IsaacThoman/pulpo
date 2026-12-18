/**
 * Content hashes of the presentation model: a document's version for agents (spec §8: "SHA-256 of
 * a canonical model hash, not bytes") and per-part hashes that tell an export whether an imported
 * master, layout, or theme is unchanged and can be written back verbatim.
 *
 * The hash covers the model as `readDeck` returns it, serialised canonically (object keys sorted,
 * `undefined` dropped), so it ignores Yjs history and the order in which keys were set.
 */
import { digest } from 'lib0/hash/sha256'
import type * as Y from 'yjs'
import { readDeck } from './ydeck.js'

/** JSON with object keys sorted at every level; `undefined` properties are left out. */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return 'null'
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))

export function sha256Hex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of digest(bytes)) out += HEX[byte]
  return out
}

/** SHA-256 (hex) of a value's canonical JSON. */
export function modelHash(value: unknown): string {
  return sha256Hex(new TextEncoder().encode(canonicalJson(value)))
}

/** A part's hash with its identity left out, so a part's hash survives being given a new id. */
export function partHash(part: { id?: string; source?: unknown; order?: string }): string {
  const { id: _id, source: _source, order: _order, ...rest } = part
  return modelHash(rest)
}

/** The version of a live presentation: SHA-256 of its canonical model. */
export function presentationModelHash(doc: Y.Doc): string {
  return modelHash(readDeck(doc))
}
