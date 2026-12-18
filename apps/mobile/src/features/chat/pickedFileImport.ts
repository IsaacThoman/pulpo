import { isImageAttachment } from './attachmentExperience'

export type ImportedPickedFile = { uri: string; name: string; mimeType: string; size: number }

/** A picked file still being copied into the app's storage, shown as a placeholder until it is ready. */
export type PreparingAttachment = {
  id: string
  /** The draft it was picked for; it joins only that draft. */
  scope: string | null
  name: string
  mimeType: string
  size?: number
}

export type PickedFileImport = PreparingAttachment & { source: string }

type PickedDocument = { uri: string; name: string; mimeType?: string | null; size?: number | null }

export function pickedFileImports(assets: readonly PickedDocument[], scope: string | null, makeId: () => string): PickedFileImport[] {
  return assets.map((asset) => ({
    id: makeId(),
    scope,
    name: asset.name,
    mimeType: asset.mimeType || 'application/octet-stream',
    size: asset.size ?? undefined,
    source: asset.uri,
  }))
}

/**
 * Copies picked files one after another, skipping any no longer wanted, and hands each result
 * (null when it failed or was skipped) to `settle` as it lands. Resolves what went wrong, one line per file.
 */
export async function importPickedFiles<T extends PickedFileImport>(
  items: readonly T[],
  importFile: (source: string) => Promise<ImportedPickedFile>,
  wanted: (item: T) => boolean,
  settle: (item: T, file: ImportedPickedFile | null) => void,
): Promise<string[]> {
  const problems: string[] = []
  for (const item of items) {
    if (!wanted(item)) {
      settle(item, null)
      continue
    }
    let file: ImportedPickedFile | null = null
    try {
      file = await importFile(item.source)
    } catch (error) {
      problems.push(`${item.name}: ${error instanceof Error && error.message ? error.message : 'Pulpo couldn’t read this file.'}`)
    }
    settle(item, file)
  }
  return problems
}

/** The composer attachment for a finished copy, under the placeholder's id. */
export function importedFileAttachment(id: string, file: ImportedPickedFile) {
  return {
    id,
    localId: id,
    kind: isImageAttachment(file.name, file.mimeType) ? 'image' as const : 'file' as const,
    mimeType: file.mimeType,
    name: file.name,
    size: file.size,
    uri: file.uri,
    state: 'local' as const,
  }
}
