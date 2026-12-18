import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { needsConverter, type FileImportPreview, type FileImportResult, type FileNode } from '@pulpo/contracts'
import { ui, uit } from '@/i18n/ui'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/stores/auth'
import { downloadOriginalVersion, fetchImportPreview, fileNodeQueryKey, filesQueryKey, importOfficeFile } from '@/features/files/api'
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
  | { phase: 'failed'; step: 'check' | 'import' | null; message: string; preview: FileImportPreview | null }

/** Some failures need a different upload or a server change before Edit can work. */
function canRetryImport(error: unknown): boolean {
  return !(error instanceof ApiError && [
    'office_codec_unavailable', 'office_file_encrypted', 'office_file_unreadable', 'office_import_invalid',
    'office_conversion_unsupported', 'file_not_importable', 'file_too_large_to_edit', 'office_file_too_large',
  ].includes(error.code))
}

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
  // In-flight dry run (`GET /import-preview`), aborted on cancel or unmount so LibreOffice stops too.
  const checkController = useRef<AbortController | null>(null)
  // A background refresh must never swap in different bytes after the report was shown.
  const checkedChecksum = useRef(node.contentChecksum)
  const converted = needsConverter(node.name)

  useEffect(() => () => {
    checkController.current?.abort()
    checkController.current = null
    run.current++
  }, [])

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
      const result = await importOfficeFile(node.id, { expectedChecksum: checkedChecksum.current ?? undefined })
      if (current !== run.current) return
      await finish(result)
      setState({ phase: 'idle' })
    } catch (cause) {
      if (current !== run.current) return
      const changed = cause instanceof ApiError && cause.code === 'file_changed'
      if (changed) await queryClient.invalidateQueries({ queryKey: fileNodeQueryKey(userId, node.id), exact: true })
      if (current !== run.current) return
      setState({
        phase: 'failed',
        step: changed ? 'check' : canRetryImport(cause) ? 'import' : null,
        message: filesErrorMessage(cause),
        preview: changed ? null : preview,
      })
    }
  }

  const start = async () => {
    checkController.current?.abort()
    const controller = new AbortController()
    checkController.current = controller
    const current = ++run.current
    checkedChecksum.current = node.contentChecksum
    setState({ phase: 'checking', startedAt: Date.now() })
    try {
      const preview = await fetchImportPreview(node.id, controller.signal)
      if (current !== run.current) return
      if (checkController.current === controller) checkController.current = null
      if (importChanges(preview, node.name)) setState({ phase: 'review', preview })
      else await confirm(preview)
    } catch (cause) {
      if (checkController.current === controller) checkController.current = null
      if (current === run.current) setState({ phase: 'failed', step: canRetryImport(cause) ? 'check' : null, message: filesErrorMessage(cause), preview: null })
    }
  }

  const retry = () => {
    if (state.phase !== 'failed') return
    if (state.step === 'import') void confirm(state.preview)
    else if (state.step === 'check') void start()
  }

  /** Closes the dialog. An import already sent may still finish; the route follows it if it does. */
  const cancel = () => {
    if (state.phase === 'importing') return
    checkController.current?.abort()
    checkController.current = null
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
    retry: state.phase === 'failed' && state.step ? retry : undefined,
    cancel,
    dismiss: () => setState({ phase: 'idle' }),
  }
}
