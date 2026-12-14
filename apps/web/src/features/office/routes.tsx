import { lazy, Suspense, type ComponentType } from 'react'
import type { FileNode, OfficeDocKind } from '@pulpo/contracts'
import { Loader2 } from 'lucide-react'
import type { FileViewContext } from '@/features/files/file-view'
import type { OfficeEditorProps } from './editor/types'
import { OfficeEditorSkeleton } from './OfficeEditorLoading'

// Each editor, and each preview, is its own chunk: the Files page and the Markdown editor never
// load an Office engine, and one kind's engine never loads another's.
const EDITORS: Record<OfficeDocKind, ComponentType<OfficeEditorProps>> = {
  document: lazy(() => import('./document/DocumentEditor').then((module) => ({ default: module.DocumentEditor }))),
  spreadsheet: lazy(() => import('./spreadsheet/SpreadsheetEditor').then((module) => ({ default: module.SpreadsheetEditor }))),
  presentation: lazy(() => import('./presentation/PresentationEditor').then((module) => ({ default: module.PresentationEditor }))),
}
const LazyOfficePreview = lazy(() => import('./preview/OfficePreview').then((module) => ({ default: module.OfficePreview })))
const LazyPdfFileView = lazy(() => import('./preview/PdfFileView').then((module) => ({ default: module.PdfFileView })))
const LazyPdfViewer = lazy(() => import('./preview/PdfViewer').then((module) => ({ default: module.PdfViewer })))

interface UploadViewProps {
  node: FileNode
  ancestors: FileNode[]
  view: FileViewContext
}

const spinner = <div className="grid h-full place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>

/** A live Office document in its kind's editor. */
export function OfficeEditor({ kind, ...props }: OfficeEditorProps & { kind: OfficeDocKind }) {
  const Editor = EDITORS[kind]
  return <Suspense fallback={<OfficeEditorSkeleton kind={kind} />}><Editor {...props} /></Suspense>
}

/** An uploaded Office file (modern, legacy, or OpenDocument), read-only with Edit. */
export function OfficeFilePreview(props: UploadViewProps & { kind: OfficeDocKind }) {
  return <Suspense fallback={spinner}><LazyOfficePreview {...props} /></Suspense>
}

/** An uploaded PDF in the PDF viewer. */
export function PdfFileView(props: UploadViewProps) {
  return <Suspense fallback={spinner}><LazyPdfFileView {...props} /></Suspense>
}

/** The PDF viewer on its own, for previews that bring their own header. */
export function PdfPreview(props: { load: (signal: AbortSignal) => Promise<Blob>; name: string }) {
  return <Suspense fallback={spinner}><LazyPdfViewer {...props} /></Suspense>
}
