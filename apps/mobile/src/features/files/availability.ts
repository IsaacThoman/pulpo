import { DOCUMENT_TYPES } from './docKinds'
import type { MobileConfig } from '@pulpo/contracts'
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { ApiError, mobileApi } from '../../api/client'
import { useSessionStore } from '../../store/session'
import { MARKDOWN_LAYOUT } from '@pulpo/client-core/doc-sync'
import { OFFICE_SCHEMA_VERSIONS, type DocKind } from '@pulpo/contracts/doc-kinds'

/** Files as the instance advertises it; older servers omit it, and then Files stays hidden. */
export function filesCapability(config: MobileConfig | null | undefined) {
  const files = config?.capabilities.files
  return { docKinds: files?.docKinds, officeConversion: files?.officeConversion === true, enabled: files?.enabled === true, docSchemaVersion: files?.docSchemaVersion ?? null }
}

export function useFilesEnabled(): boolean {
  return useSessionStore((state) => filesCapability(state.config).enabled)
}

/**
 * Whether this app's bundled editor speaks the server's document schema. When it does not, the
 * server would refuse to sync, so documents open read only until the app is updated.
 */
export function docSchemaSupported(config: MobileConfig | null | undefined, kind: DocKind): boolean {
  const { docSchemaVersion, docKinds } = filesCapability(config)
  if (kind === 'markdown') return docSchemaVersion === null || docSchemaVersion === MARKDOWN_LAYOUT.schemaVersion
  return docKinds?.[kind] === OFFICE_SCHEMA_VERSIONS[kind]
}

export function useDocSchemaSupported(kind: DocKind = 'markdown'): boolean {
  return useSessionStore((state) => docSchemaSupported(state.config, kind))
}

export function useOfficeConversion(): boolean {
  return useSessionStore((state) => filesCapability(state.config).officeConversion)
}

let refreshing: Promise<void> | null = null

/** Reloads the instance configuration, e.g. after an administrator turned Files on or off. */
export function refreshFilesCapability(): Promise<void> {
  refreshing ??= (async () => {
    const { instanceUrl, token } = useSessionStore.getState()
    try {
      const config = await mobileApi.config()
      const current = useSessionStore.getState()
      if (current.instanceUrl === instanceUrl && current.token === token) useSessionStore.setState({ config })
    } catch {
      // Keep the configuration already known.
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/** Files failed because an administrator turned it off; the app hides it once the config says so. */
export function isFilesDisabledError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'files_disabled'
}

/** Keeps the Files capability current while the app is used (it can change at any time). */
export function useFilesCapabilityRefresh(): void {
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshFilesCapability()
    })
    return () => subscription.remove()
  }, [])
}

export function useNewDocumentTypes() {
  const config = useSessionStore((state) => state.config)
  return DOCUMENT_TYPES.filter(({ kind }) => docSchemaSupported(config, kind))
}
