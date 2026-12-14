import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { EditorContent, useEditorState, type Editor } from '@tiptap/react'
import { SUGGESTION_REVIEW_META } from '@pulpo/client-core/doc-editor'
import { SuggestionBar } from '@/features/files/editor/SuggestionReview'
import { DocDictationBar } from '@/features/files/editor/DocDictationBar'
import { useDocDictation } from '@/features/files/editor/doc-dictation'
import { ui, uit } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { ReviewMargin, ReviewPanel } from '../comments/ReviewMargin'
import { selectRange } from '../editor/commands'
import { pasteFormat } from '../editor/formatting'
import type { PageLayout } from '../editor/pagination'
import { documentSuggestions, resolveDocumentSuggestions } from '../editor/suggesting'
import { documentStyleCss } from '../editor/style-css'
import type { DocumentController } from '../use-document-controller'
import { FindPanel } from './FindPanel'
import { OutlineSidebar } from './OutlineSidebar'
import { Ruler } from './Ruler'
import { FlowNotes, StoryLayer } from './StoryLayer'

/** Width of the comments margin beside the pages, and the gap before it. */
const MARGIN_WIDTH = 288 + 24
/** Text width of pageless view, as in Google Docs. */
const PAGELESS_WIDTH = 816
const noop = () => () => undefined

/** The live page layout as React state. */
function usePageLayout(controller: DocumentController): PageLayout | null {
  const store = controller.runtime?.layout
  return useSyncExternalStore(store?.subscribe ?? noop, store ? store.getSnapshot : () => null)
}

/** Comment highlights: open threads are marked, the active one more strongly; resolved ones not at all. */
function commentCss(controller: DocumentController, scope: string): string {
  const threads = controller.model?.comments ?? []
  const rules: string[] = []
  const resolved = threads.filter((thread) => thread.resolved).map((thread) => `[data-comment-id="${CSS.escape(thread.id)}"]`)
  if (resolved.length) rules.push(`${scope} :is(${resolved.join(', ')}) { background: none; border-bottom: 0; }`)
  if (controller.activeThread && !controller.activeThread.startsWith('suggestion:')) {
    rules.push(`${scope} [data-comment-id="${CSS.escape(controller.activeThread)}"] { background: rgb(251 188 4 / 0.6); }`)
  }
  if (controller.activeThread?.startsWith('suggestion:')) {
    const id = CSS.escape(controller.activeThread.slice('suggestion:'.length))
    rules.push(`${scope} [data-suggestion-id="${id}"] { outline: 2px solid rgb(26 115 232 / 0.5); outline-offset: 1px; }`)
  }
  return rules.join('\n')
}

/**
 * The document area: the pages (or pageless paper) with the editor, headers, footers, and
 * footnotes, the ruler, the outline, the comments margin or panel, find, and the suggestion bar.
 */
export function DocumentCanvas({ controller }: { controller: DocumentController }) {
  if (!controller.runtime || !controller.editor || !controller.model) return <div className="pulpo-doc-scroller h-full" aria-busy />
  return <LoadedCanvas controller={controller} editor={controller.editor} />
}

function LoadedCanvas({ controller, editor }: { controller: DocumentController; editor: Editor }) {
  const { runtime, model, pageless, view, options } = controller
  const layout = usePageLayout(controller)
  const canvasId = useId()
  const scope = `[data-canvas="${canvasId}"]`
  const sheet = model?.styles
  const styles = useMemo(() => sheet ? documentStyleCss(sheet, scope) : '', [sheet, scope])
  const suggestions = useEditorState({ editor, selector: ({ editor }) => documentSuggestions(editor.state.doc) })
  const scroller = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [scrollerWidth, setScrollerWidth] = useState(0)
  const [scrollerHeight, setScrollerHeight] = useState(0)
  const dictation = useDocDictation(editor, controller.canEdit, options.dictationEnabled)
  controller.dictation.register(dictation.toggle)

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = () => {
      setScrollerWidth(element.clientWidth)
      setScrollerHeight(element.clientHeight)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const printLayout = !pageless && layout && !layout.pageless ? layout : null
  const columnWidth = printLayout?.columnWidth ?? Math.min(PAGELESS_WIDTH, Math.max(0, scrollerWidth - (options.narrow ? 0 : 48)))
  const hasReviews = controller.commentDraft || suggestions.length || model?.comments.some((thread) => !thread.resolved)
  const showMargin = Boolean(hasReviews) && !options.narrow && !options.preview && !controller.commentsPanel && scrollerWidth >= 900
  // A new blank document is ready for typing. Avoid stealing focus from the title,
  // a side panel or a phone's on-screen keyboard.
  useEffect(() => {
    if (options.narrow || options.preview || !controller.canEdit || !editor.isEmpty || !window.matchMedia('(pointer: fine)').matches) return
    if (document.activeElement === document.body) editor.view.focus()
  }, [editor]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fit width: the page and the margin fill the view.
  useEffect(() => {
    if (!printLayout || !scrollerWidth) return
    const available = scrollerWidth - (options.narrow ? 0 : 48) - (showMargin ? MARGIN_WIDTH : 0)
    controller.setFitZoom(Math.max(1, Math.min(100, Math.floor((available / printLayout.columnWidth) * 100))))
  }, [printLayout?.columnWidth, scrollerWidth, showMargin, options.narrow]) // eslint-disable-line react-hooks/exhaustive-deps
  const zoomPercent = controller.zoom === 'fit' ? (pageless ? 100 : controller.fitZoom) : controller.zoom
  const zoom = zoomPercent / 100

  // The text area inside the paper: page margins, or pageless padding.
  useLayoutEffect(() => {
    if (editor.isDestroyed) return
    const dom = editor.view.dom as HTMLElement
    if (printLayout) {
      const first = printLayout.pages[0]!
      dom.style.padding = `${first.bodyTop}px ${printLayout.insetRight}px 0 ${printLayout.insetLeft}px`
      dom.style.minHeight = `${printLayout.height}px`
      dom.style.setProperty('--doc-body-height', `${first.bodyBottom - first.bodyTop - 4}px`)
    } else {
      dom.style.removeProperty('--doc-body-height')
      const pad = options.narrow ? 16 : 56
      dom.style.padding = `${options.narrow ? 16 : 48}px ${pad}px 96px`
      dom.style.minHeight = options.narrow ? '100%' : '1056px'
    }
  }, [editor, printLayout, options.narrow])

  // Paint format: the next selection takes the copied formatting.
  useEffect(() => {
    if (!controller.paintFormat || !controller.canEdit) return
    const format = controller.paintFormat
    const apply = () => {
      if (editor.state.selection.empty) return
      pasteFormat(editor, format)
      controller.setPaintFormat(null)
    }
    const dom = editor.view.dom
    dom.addEventListener('mouseup', apply)
    return () => dom.removeEventListener('mouseup', apply)
  }, [editor, controller.paintFormat, controller.canEdit]) // eslint-disable-line react-hooks/exhaustive-deps

  const activeSuggestion = controller.activeThread?.startsWith('suggestion:')
    ? suggestions.find((suggestion) => `suggestion:${suggestion.id}` === controller.activeThread) ?? null
    : null

  if (!runtime || !model) return null

  const stepSuggestion = (direction: 1 | -1) => {
    if (!suggestions.length) return
    const index = activeSuggestion ? suggestions.indexOf(activeSuggestion) : direction > 0 ? -1 : 0
    const next = suggestions[(index + direction + suggestions.length) % suggestions.length]!
    controller.setActiveThread(`suggestion:${next.id}`)
    selectRange(editor, next.from)
  }
  const resolveAll = (action: 'accept' | 'reject') => {
    const tr = resolveDocumentSuggestions(editor.state.tr, editor.schema, () => true, action)
    if (tr.docChanged) {
      editor.view.dispatch(tr.setMeta(SUGGESTION_REVIEW_META, true))
      editor.view.focus()
    }
  }

  const styleCss = `${styles}\n${commentCss(controller, scope)}`
  const story = controller.story
  const stageWidth = columnWidth
  const showRuler = view.ruler && printLayout && !options.narrow && !options.preview
  const rulerPage = printLayout ? printLayout.pages[Math.min(printLayout.pages.length - 1, runtime.layout.pageAt(editor.state.selection.from))] ?? printLayout.pages[0]! : null

  return (
    <div className="flex h-full min-h-0">
      {view.outline && !options.narrow && !options.preview && <OutlineSidebar controller={controller} />}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div
          ref={scroller}
          className="pulpo-doc-scroller relative min-h-0 flex-1 overflow-auto [overflow-anchor:none]"
          onMouseDown={(event) => {
            // A click on the grey around the pages leaves header or note editing.
            if (story && !(event.target as HTMLElement).closest('.pulpo-story, .pulpo-note')) controller.setStory(null)
          }}
        >
          <style>{styleCss}</style>
          <div className={cn('flex min-w-fit justify-center gap-6', options.narrow ? 'p-0' : 'px-6 pb-12', !showRuler && !options.narrow && 'pt-6')}>
            <div className="shrink-0">
              {showRuler && rulerPage && (
                <div className="sticky top-0 z-20 mb-4 flex justify-center bg-transparent" style={{ width: stageWidth * zoom }}>
                  <Ruler controller={controller} page={rulerPage} zoom={zoom} />
                </div>
              )}
              <div
                ref={stage}
                className="pulpo-doc-stage"
                data-canvas={canvasId}
                data-pageless={printLayout ? undefined : ''}
                data-nonprinting={(!options.preview && view.nonPrinting) || undefined}
                data-story-editing={story && story.kind !== 'note' ? '' : undefined}
                style={{ width: stageWidth, zoom, minHeight: printLayout ? printLayout.height : options.narrow ? scrollerHeight / zoom : undefined }}
                onMouseDown={(event) => {
                  if (story && !(event.target as HTMLElement).closest('.pulpo-story, .pulpo-note')) controller.setStory(null)
                }}
              >
                {printLayout
                  ? printLayout.pages.map((page) => (
                    <div key={page.index} className="pulpo-doc-page" style={{ top: page.top, left: page.left, width: page.width, height: page.height }} aria-hidden />
                  ))
                  : <div className="pulpo-doc-paper" aria-hidden />}
                <EditorContent editor={editor} />
                {printLayout ? <StoryLayer controller={controller} layout={printLayout} /> : <div className={cn('relative pb-12', options.narrow ? 'px-4' : 'px-14')}><FlowNotes controller={controller} /></div>}
              </div>
            </div>
            {showMargin && (
              <div className={cn(showRuler && 'pt-10')}>
                <ReviewMargin controller={controller} stage={stage} />
              </div>
            )}
          </div>
        </div>
        <FindPanel controller={controller} />
        {suggestions.length > 0 && (
          <div className="flex shrink-0 items-center border-t bg-background px-3 py-1.5">
            <SuggestionBar hunks={suggestions} active={activeSuggestion} editable={controller.canEdit} onStep={stepSuggestion} onResolveAll={resolveAll} />
          </div>
        )}
        {dictation.enabled && controller.canEdit && <DocDictationBar dictation={dictation} />}
        <span className="sr-only" aria-live="polite">{printLayout ? (printLayout.pages.length === 1 ? ui("1 page") : uit`${printLayout.pages.length} pages`) : ''}</span>
      </div>
      {(controller.commentsPanel || (!showMargin && controller.commentDraft)) && (
        <div className={cn(options.narrow ? 'absolute inset-0 z-40' : 'w-80 shrink-0')}>
          <ReviewPanel controller={controller} onClose={() => { controller.setCommentsPanel(false); controller.cancelComment() }} />
        </div>
      )}
    </div>
  )
}
