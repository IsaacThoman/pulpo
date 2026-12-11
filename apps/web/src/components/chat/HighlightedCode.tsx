import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Fragment, jsx, jsxs } from 'react/jsx-runtime'
import { toJsxRuntime } from 'hast-util-to-jsx-runtime'
import { highlightTree } from '@/lib/syntax-highlight'

const STREAM_HIGHLIGHT_THROTTLE_MS = 150

/**
 * Syntax-coloured token spans for `code`. Render inside an element with the `code-highlight` class;
 * falls back to the raw string for unknown languages and oversized input. `language` follows
 * `highlightTree`: a fence tag or grammar, `undefined`/empty to guess, `null` for plain text.
 *
 * When `streaming` is true:
 * - Untagged fences render plain text instead of running 19-grammar `highlightAuto` on every tick.
 * - Tagged fences throttle re-highlighting and append newly arrived characters smoothly without flash.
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
  const hasExplicitLanguage = Boolean(language?.trim())
  const latestRef = useRef({ code, language })
  latestRef.current = { code, language }
  const lastHighlightAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  const [streamSnapshot, setStreamSnapshot] = useState<{ code: string; language?: string | null; node: ReactNode } | null>(null)

  useEffect(() => {
    if (!streaming || !hasExplicitLanguage) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      return
    }
    if (streamSnapshot && streamSnapshot.code === code && streamSnapshot.language === language) return
    if (timerRef.current !== null) return
    const elapsed = Date.now() - lastHighlightAtRef.current
    const delay = Math.max(0, STREAM_HIGHLIGHT_THROTTLE_MS - elapsed)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      lastHighlightAtRef.current = Date.now()
      const current = latestRef.current
      const tree = highlightTree(current.code, current.language, { allowAutoDetect: false })
      setStreamSnapshot({
        code: current.code,
        language: current.language,
        node: tree ? toJsxRuntime(tree, { Fragment, jsx, jsxs }) : current.code,
      })
    }, delay)
  }, [code, hasExplicitLanguage, language, streamSnapshot, streaming])

  useEffect(() => () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const fullHighlighted = useMemo(() => {
    if (streaming) return null
    const tree = highlightTree(code, language)
    return tree ? toJsxRuntime(tree, { Fragment, jsx, jsxs }) : code
  }, [code, language, streaming])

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
