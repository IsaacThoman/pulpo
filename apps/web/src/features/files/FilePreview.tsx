import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FileNode } from '@pulpo/contracts'
import { Loader2 } from 'lucide-react'
import { mediaMimeType } from '@pulpo/client-core/files'
import { AudioFilePreview } from '@/components/AudioFilePreview'
import { parseQuiz } from '@pulpo/client-core/quiz'
import { Markdown } from '@/components/chat/Markdown'
import { QuizCard } from '@/components/chat/QuizCard'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { PdfPreview } from '@/features/office/routes'
import { fetchFileBlob, fileStreamUrl } from './api'
import { filePreviewKind, filesErrorMessage, MAX_INLINE_PREVIEW_BYTES } from './file-display'

type PreviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'unsupported' }
  | { status: 'url'; url: string }
  | { status: 'text'; text: string }

/** A `.quiz` file as a quiz, or as text when it isn't one. Progress is kept per file revision. */
function QuizFilePreview({ node, text }: { node: FileNode; text: string }) {
  const quiz = useMemo(() => parseQuiz(text), [text])
  if (!quiz) return <pre className="overflow-auto p-4 font-mono text-xs whitespace-pre-wrap">{text}</pre>
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-4">
      <QuizCard quiz={quiz} progressKey={`file:${node.id}:${node.revision}`} saveable={false} className="my-0" />
    </div>
  )
}

/** A PDF in the PDF viewer, reloaded when the file changes. */
function PdfFilePreview({ node }: { node: FileNode }) {
  const [source, setSource] = useState(node)
  if (source.id !== node.id || source.revision !== node.revision) setSource(node)
  const load = useCallback((signal: AbortSignal) => fetchFileBlob(source, signal), [source])
  return <div className="h-[calc(100dvh-10rem)] min-h-80 overflow-hidden rounded-md border"><PdfPreview load={load} name={node.name} /></div>
}

/**
 * Inline preview of an uploaded file: images, PDFs, media, and text. Used by the side panel and
 * the full-page file view.
 */
export function FilePreviewBody({ node }: { node: FileNode }) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const kind = filePreviewKind(node)

  useEffect(() => {
    // PDFs load in their viewer.
    if (kind === 'pdf') return
    if (!kind) {
      setState({ status: 'unsupported' })
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    setState({ status: 'loading' })
    void (async () => {
      try {
        if (kind === 'markdown' || kind === 'text' || kind === 'quiz') {
          const text = await (await fetchFileBlob(node)).text()
          if (!cancelled) setState({ status: 'text', text })
          return
        }
        // Media streams at any size, typed by its extension when it was stored under a generic type.
        if (kind === 'video' || kind === 'audio') {
          const url = await fileStreamUrl(node)
          if (!cancelled) setState({ status: 'url', url })
          return
        }
        if (node.sizeBytes > MAX_INLINE_PREVIEW_BYTES) {
          if (!cancelled) setState({ status: 'unsupported' })
          return
        }
        const blob = await fetchFileBlob(node)
        objectUrl = URL.createObjectURL(blob.slice(0, blob.size, node.mimeType ?? blob.type))
        if (!cancelled) setState({ status: 'url', url: objectUrl })
      } catch (cause) {
        if (!cancelled) setState({ status: 'error', message: filesErrorMessage(cause) })
      }
    })()
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [node, kind])

  if (kind === 'pdf') return node.sizeBytes > MAX_INLINE_PREVIEW_BYTES
    ? <p className="p-8 text-center text-sm text-muted-foreground">{ui("No preview is available for this file. Download it to open it.")}</p>
    : <PdfFilePreview node={node} />
  // Media uses the height left below the view's header.
  const media = 'max-h-[calc(100dvh-10rem)]'
  return (
    <>
      {state.status === 'loading' && <div className="grid h-64 place-items-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}
      {state.status === 'error' && <p className="p-8 text-center text-sm text-destructive">{state.message}</p>}
      {state.status === 'unsupported' && <p className="p-8 text-center text-sm text-muted-foreground">{ui("No preview is available for this file. Download it to open it.")}</p>}
      {state.status === 'url' && kind === 'image' && <img src={state.url} alt={node.name} className={cn('mx-auto object-contain', media)} />}
      {state.status === 'url' && kind === 'video' && <video src={state.url} controls className={cn('mx-auto', media)} />}
      {state.status === 'url' && kind === 'audio' && (
        <AudioFilePreview key={state.url} name={node.name} mimeType={mediaMimeType(node.name, node.mimeType)}
          size={node.sizeBytes} url={state.url} loadAudio={(signal) => fetchFileBlob(node, signal)} />
      )}
      {state.status === 'text' && !state.text.trim() && <p className="p-8 text-center text-sm text-muted-foreground">{ui("This file is empty.")}</p>}
      {state.status === 'text' && state.text.trim() && kind === 'markdown' && <div className="px-6 py-4"><Markdown content={state.text} /></div>}
      {state.status === 'text' && state.text.trim() && kind === 'quiz' && <QuizFilePreview node={node} text={state.text} />}
      {state.status === 'text' && state.text.trim() && kind === 'text' && <pre className="overflow-auto p-4 font-mono text-xs whitespace-pre-wrap">{state.text}</pre>}
    </>
  )
}
