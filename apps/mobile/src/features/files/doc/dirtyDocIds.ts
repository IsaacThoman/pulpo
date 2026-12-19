import { withMobileDatabase } from '../../../data/database'

/**
 * Copies with edits not uploaded yet; with `schemaVersion`, only those an editor of it can read.
 * Kept free of `yjs` so startup and sign-out checks never load document sync modules unnecessarily.
 */
export function dirtyDocIds(namespace: string, schemaVersion?: number): Promise<string[]> {
  return withMobileDatabase(async (database) => {
    const rows = await database.getAllAsync<{ doc_id: string }>(
      'SELECT doc_id FROM file_docs WHERE namespace = ? AND dirty = 1 AND schema_version <= ? ORDER BY opened_at DESC',
      namespace,
      schemaVersion ?? Number.MAX_SAFE_INTEGER,
    )
    return rows.map((row) => row.doc_id)
  })
}
