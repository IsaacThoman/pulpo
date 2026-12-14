import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { needsConverter, type FileImportPreview, type FileImportResult, type FileNode } from '@pulpo/contracts'
import { ui, uit } from '@/i18n/ui'
import { useAuth } from '@/stores/auth'
import { downloadOriginalVersion, fetchImportPreview, filesQueryKey, importOfficeFile } from '@/features/files/api'
import { useFileToasts } from '@/features/files/browser/toasts'
import { filesErrorMessage } from '@/features/files/file-display'

/** How long the original upload is kept after Edit (the server's `ORIGINAL_VERSION_RETENTION_DAYS`). */
export const ORIGINAL_KEPT_DAYS = 30

/**
 * Where Edit is: idle; `checking` (the dry run); `review` (what changes, waiting for the reader);
 * `importing`; or `failed` at either step, with what Retry repeats.
 */
export type OfficeImportPhase =
  | { phase: 'idle' }
  | { phase: 'checking'; startedAt: number }
  | { phase: 'review'; preview: FileImportPreview }
  | { phase: 'importing'; preview: FileImportPreview | null; startedAt: number }
  | { phase: 'failed'; step: 'check' | 'import'; message: string; preview: FileImportPreview | null }

/** Whether the import changes anything the reader should hear about before it happens. */
export function importChanges(preview: FileImportPreview, name: string): boolean {
  return preview.warnings.length > 0 || preview.unsupported.length > 0 || preview.targetName !== name
}

/**
 * Edit on an uploaded Office file: the dry run, then (when the import changes anything) the
 * reader's go-ahead, then the import in place. The same file becomes a live document, so links
 * and shortcuts keep working; the route then opens it in its editor.
 *
 * Files that go through the conversion service take a few seconds at each step, so for them the
 * dialog opens straight away and shows each step's progress (`dialog`); other files show the
 * dialog only when there's something to say, and otherwise just a busy Edit button.
 */
export function useOfficeImport(node: FileNode) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const [state, setState] = useState<OfficeImportPhase>({ phase: 'idle' })
  // A dry run or import the reader has walked away from (cancelled) doesn't reopen the dialog.
  const run = useRef(0)
  const converted = needsConverter(node.name)

  const finish = async (result: FileImportResult) => {
    const renamed = result.node.name !== node.name
    // Said briefly: the dialog already said the original is kept, and for how long.
    if (renamed || converted) {
      const original = { name: node.name }
      useFileToasts.getState().show({
        message: renamed ? uit`Converted to “${result.node.name}”` : uit`Converted “${node.name}”`,
        action: {
          label: ui("Download original"),
          run: () => void downloadOriginalVersion(node.id, original).catch((cause: unknown) => {
            useFileToasts.getState().show({ message: filesErrorMessage(cause, original.name), tone: 'error' })
          }),
        },
      })
    }
    // The route re-reads the node, now a live document, and opens its editor.
    await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
  }

  const confirm = async (preview: FileImportPreview | null) => {
    const current = ++run.current
    setState({ phase: 'importing', preview, startedAt: Date.now() })
    try {
      const result = await importOfficeFile(node.id, { expectedChecksum: node.contentChecksum ?? undefined })
      if (current !== run.current) return
      await finish(result)
      setState({ phase: 'idle' })
    } catch (cause) {
      if (current === run.current) setState({ phase: 'failed', step: 'import', message: filesErrorMessage(cause), preview })
    }
  }

  const start = async () => {
    const current = ++run.current
    setState({ phase: 'checking', startedAt: Date.now() })
    try {
      const preview = await fetchImportPreview(node.id)
      if (current !== run.current) return
      if (importChanges(preview, node.name)) setState({ phase: 'review', preview })
      else await confirm(preview)
    } catch (cause) {
      if (current === run.current) setState({ phase: 'failed', step: 'check', message: filesErrorMessage(cause), preview: null })
    }
  }

  const retry = () => {
    if (state.phase !== 'failed') return
    if (state.step === 'import') void confirm(state.preview)
    else void start()
  }

  /** Closes the dialog. An import already sent may still finish; the route follows it if it does. */
  const cancel = () => {
    if (state.phase === 'importing') return
    run.current++
    setState({ phase: 'idle' })
  }

  const busy = state.phase === 'checking' || state.phase === 'importing'
  // Converted files show their progress in the dialog; others in the Edit button.
  const dialog = state.phase === 'review'
    || (state.phase === 'failed' && (state.preview !== null || converted))
    || (busy && (converted || (state.phase === 'importing' && state.preview !== null && importChanges(state.preview, node.name))))
  // Failures outside the dialog show as a row under the header.
  const notice = state.phase === 'failed' && !dialog ? state.message : null

  return {
    state,
    busy,
    dialog,
    notice,
    converted,
    start: () => void start(),
    confirm: () => void confirm(state.phase === 'review' ? state.preview : null),
    retry,
    cancel,
    dismiss: () => setState({ phase: 'idle' }),
  }
}
