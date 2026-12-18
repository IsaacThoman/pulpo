import { useMemo } from 'react'
import {
  OFFICE_DOC_KINDS,
  OFFICE_SCHEMA_VERSIONS,
  type DocKind,
  type OfficeDocKind,
  type OfficeDocKindVersions,
} from '@pulpo/contracts'
import { useAuth } from '@/stores/auth'

export { nodeDocKind } from '@/features/files/file-display'

/**
 * The Office kinds this app can create and edit on the signed-in server: those the server hosts
 * at the same schema version as the editors bundled here. A server on another version would
 * refuse the editors' joins, so its kinds stay hidden until both sides match.
 */
export function availableOfficeKinds(versions: OfficeDocKindVersions | null | undefined): OfficeDocKind[] {
  if (!versions) return []
  return OFFICE_DOC_KINDS.filter((kind) => versions[kind] === OFFICE_SCHEMA_VERSIONS[kind])
}

/** `availableOfficeKinds` for the signed-in server, as a stable array. */
export function useOfficeDocKinds(): readonly OfficeDocKind[] {
  const versions = useAuth((state) => state.officeDocKinds)
  return useMemo(() => availableOfficeKinds(versions), [versions])
}

/** Every kind of new file this server takes, in menu order: Office kinds first, then Markdown. */
export function useNewDocKinds(): readonly DocKind[] {
  const office = useOfficeDocKinds()
  return useMemo(() => [...office, 'markdown'], [office])
}
