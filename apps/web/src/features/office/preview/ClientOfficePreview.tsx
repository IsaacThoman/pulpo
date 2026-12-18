import { Component, lazy, Suspense, useCallback, useLayoutEffect, useRef, type ComponentType, type ReactNode } from 'react'
import type { OfficeDocKind } from '@pulpo/contracts'
import { OfficeBodySkeleton } from '@/features/office/OfficeEditorLoading'
import type { OfficePreviewBodyProps, OfficePreviewFile } from './types'

// Each kind's renderer is its own chunk, loaded only when a file of that kind is previewed.
const KIND_PREVIEWS: Record<OfficeDocKind, ComponentType<OfficePreviewBodyProps>> = {
  document: lazy(() => import('@/features/office/document/DocumentPreview')),
  spreadsheet: lazy(() => import('@/features/office/spreadsheet/SpreadsheetPreview')),
  presentation: lazy(() => import('@/features/office/presentation/PresentationPreview')),
}

/** A renderer that throws (or whose chunk fails to load) falls back like one that says it can't show the file. */
class PreviewBoundary extends Component<{ onError: (reason: string) => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override componentDidCatch(error: unknown) {
    this.props.onError(error instanceof Error ? error.message : 'error')
  }
  override render() {
    return this.state.failed ? null : this.props.children
  }
}

/**
 * A kind's browser renderer for one file. `onUnsupported` is called once, when the renderer says
 * it can't show the file, throws, or can't be loaded; the caller then moves on to its next way of
 * showing it.
 */
export function ClientOfficePreview({ kind, file, loadFile, onUnsupported }: {
  kind: OfficeDocKind
  file: OfficePreviewFile
  loadFile: (signal?: AbortSignal) => Promise<Uint8Array>
  onUnsupported: (reason: string) => void
}) {
  const Preview = KIND_PREVIEWS[kind]
  // Stable for the renderer (its effects may depend on it), and reported once.
  const latest = useRef(onUnsupported)
  useLayoutEffect(() => { latest.current = onUnsupported })
  const reported = useRef(false)
  const unsupported = useCallback((reason: string) => {
    if (reported.current) return
    reported.current = true
    latest.current(reason)
  }, [])
  return (
    <div className="@container/office h-full min-h-0" data-office-client-preview={kind}>
      <PreviewBoundary onError={unsupported}>
        <Suspense fallback={<OfficeBodySkeleton kind={kind} />}>
          <Preview node={file} loadFile={loadFile} onUnsupported={unsupported} />
        </Suspense>
      </PreviewBoundary>
    </div>
  )
}
