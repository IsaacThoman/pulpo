/**
 * Stable row and column ids.
 *
 * A sheet's rows and columns are ordered `Y.Array`s of ids, and cells are keyed by
 * `rowId:colId`. Inserting or deleting rows is then one array operation however many cells sit
 * below, and an edit made concurrently with a structural change stays on its logical row.
 *
 * Ids are made in batches: an 8-character random base-62 prefix (≈47.6 bits) followed by the
 * item's index in the batch in base 36. The prefix has a fixed length, so ids from different
 * batches can only collide when their prefixes do (about one in 10^7 for a sheet that has seen
 * ten thousand structural edits). Ids never contain `:`, which separates them in cell keys.
 */
import type { CellKey, ColId, RowId } from './types.js'

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
export const ID_PREFIX_LENGTH = 8

/** A random batch prefix. */
export function newIdPrefix(): string {
  const bytes = new Uint8Array(ID_PREFIX_LENGTH)
  globalThis.crypto.getRandomValues(bytes)
  let prefix = ''
  // 248 is the largest multiple of 62 below 256: rejecting larger bytes keeps the letters uniform.
  for (let i = 0; prefix.length < ID_PREFIX_LENGTH; i++) {
    if (i === bytes.length) {
      globalThis.crypto.getRandomValues(bytes)
      i = 0
    }
    const byte = bytes[i]!
    if (byte < 248) prefix += ALPHABET[byte % 62]
  }
  return prefix
}

/** `count` new unique ids. */
export function newIds(count: number): string[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError(`Invalid id count: ${count}`)
  const prefix = newIdPrefix()
  const ids = new Array<string>(count)
  for (let i = 0; i < count; i++) ids[i] = prefix + i.toString(36)
  return ids
}

export function newId(): string {
  return newIds(1)[0]!
}

/** The key of a cell's entries in the sheet's cell, format, note, and link maps. */
export function cellKey(rowId: RowId, colId: ColId): CellKey {
  return `${rowId}:${colId}`
}

/** The row and column ids of a cell key, or null when the key is malformed. */
export function splitCellKey(key: string): { rowId: RowId; colId: ColId } | null {
  const at = key.indexOf(':')
  if (at <= 0 || at === key.length - 1 || key.indexOf(':', at + 1) !== -1) return null
  return { rowId: key.slice(0, at), colId: key.slice(at + 1) }
}
