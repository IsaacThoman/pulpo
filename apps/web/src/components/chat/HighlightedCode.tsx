import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import {
  getCachedHighlightTree,
  loadSyntaxHighlight,
  subscribeSyntaxHighlight,
  type HighlightTreeFn,
} from './markdown-blocks'

const STREAM_HIGHLIGHT_THROTTLE_MS = 150
const LARGE_STREAM_CODE_CHARS = 16_384
const LARGE_STREAM_HIGHLIGHT_THROTTLE_MS = 300
const DEFER_STREAM_CODE_CHARS = 40_960

function useHighlightTree(needed: boolean): HighlightTreeFn | null {
  const fn = useSyncExternalStore(subscribeSyntaxHighlight, getCachedHighlightTree, getCachedHighlightTree)
  useEffect(() => {
    if (needed && !getCachedHighlightTree()) {
      void loadSyntaxHighlight().catch(() => undefined)
    }
  }, [needed])
  return needed ? fn : null
}

/**
 * Syntax-coloured token spans for `code`. Render inside an element with the `code-highlight` class;
 * falls back to the raw string until grammars load, for unknown languages, and for oversized input.
 * `language` follows `highlightTree`: a fence tag or grammar, `undefined`/empty to guess, `null` for plain text.
 *
 * When `streaming` is true:
 * - Untagged fences render plain text instead of running 19-grammar `highlightAuto` on every tick.
 * - Tagged fences throttle re-highlighting (150ms normal, 300ms >= 16 KB, deferred to completion >= 40 KB)
 *   and append newly arrived characters smoothly without flash.
 */
export function HighlightedCode({
  code,
  language,
  streaming = false,
}: {
  code: string
  language?: string | null
  streaming?: boolean
}) {
  const needsHighlight = Boolean(code && language !== null)
  const highlightTree = useHighlightTree(needsHighlight)
  const hasExplicitLanguage = Boolean(language?.trim())
  const latestRef = useRef({ code, language, highlightTree })
  latestRef.current = { code, language, highlightTree }
  const lastHighlightAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  const [streamSnapshot, setStreamSnapshot] = useState<{ code: string; language?: string | null; node: ReactNode } | null>(null)

  useEffect(() => {
    if (!streaming || !hasExplicitLanguage || !highlightTree || code.length >= DEFER_STREAM_CODE_CHARS) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }
    if (streamSnapshot && streamSnapshot.code === code && streamSnapshot.language === language) return
    if (timerRef.current !== null) return
    const throttleMs = code.length >= LARGE_STREAM_CODE_CHARS
      ? LARGE_STREAM_HIGHLIGHT_THROTTLE_MS
      : STREAM_HIGHLIGHT_THROTTLE_MS
    const elapsed = Date.now() - lastHighlightAtRef.current
    const delay = Math.max(0, throttleMs - elapsed)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      lastHighlightAtRef.current = Date.now()
      const current = latestRef.current
      if (!current.highlightTree || current.code.length >= DEFER_STREAM_CODE_CHARS) return
      const tree = current.highlightTree(current.code, current.language, { allowAutoDetect: false })
      setStreamSnapshot({
        code: current.code,
        language: current.language,
        node: tree ? toJsxRuntime(tree, { Fragment, jsx, jsxs }) : current.code,
      })
    }, delay)
  }, [code, hasExplicitLanguage, highlightTree, language, streamSnapshot, streaming])

  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const reusableSnapshotNode = !streaming
    && streamSnapshot !== null
    && streamSnapshot.code === code
    && streamSnapshot.language === language
    ? streamSnapshot.node
    : null

  const fullHighlighted = useMemo(() => {
    if (streaming) return null
    if (reusableSnapshotNode !== null) return reusableSnapshotNode
    if (!highlightTree) return code
    const tree = highlightTree(code, language)
    return tree ? toJsxRuntime(tree, { Fragment, jsx, jsxs }) : code
  }, [code, highlightTree, language, reusableSnapshotNode, streaming])

  if (!streaming) return fullHighlighted
  if (!hasExplicitLanguage) return code
  if (streamSnapshot && streamSnapshot.language === language) {
    if (streamSnapshot.code === code) return streamSnapshot.node
    if (code.startsWith(streamSnapshot.code)) {
      return (
        <>
          {streamSnapshot.node}
          {code.slice(streamSnapshot.code.length)}
        </>
      )
    }
  }
  return code
}
