import { useEffect, useRef, useState, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { FileNode, OfficeDocKind } from '@pulpo/contracts'
import { ui } from '@/i18n/ui'
import { cn } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { filesQueryKey, updateFileNode } from '@/features/files/api'
import { filesErrorMessage } from '@/features/files/file-display'
import { splitDocName } from './names'

/**
 * An Office document's name in its header. Only the base name is edited: the extension stays, as
 * a chip beside it, because a live document keeps its kind (the server refuses other extensions).
 * Typing the extension anyway is forgiven: "Budget.xlsx" saves as "Budget.xlsx", not
 * "Budget.xlsx.xlsx".
 */
export function OfficeTitle({ node, kind, inputRef }: {
  node: FileNode
  kind: OfficeDocKind
  /** For File › Rename, which focuses the field. */
  inputRef?: RefObject<HTMLInputElement | null>
}) {
  const queryClient = useQueryClient()
  const userId = useAuth((state) => state.user?.id)
  const { base, extension } = splitDocName(node.name, kind)
  const [draft, setDraft] = useState(base)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)
  useEffect(() => setDraft(base), [base])

  const save = async () => {
    if (cancelled.current) {
      cancelled.current = false
      setDraft(base)
      return
    }
    let trimmed = draft.trim()
    if (trimmed.toLowerCase().endsWith(extension.toLowerCase())) trimmed = trimmed.slice(0, trimmed.length - extension.length).trimEnd()
    if (!trimmed || trimmed === base) {
      setDraft(base)
      return
    }
    const name = `${trimmed}${extension}`
    try {
      await updateFileNode(node.id, { name, expectedRevision: node.revision })
      setError(null)
      await queryClient.invalidateQueries({ queryKey: filesQueryKey(userId) })
    } catch (cause) {
      setError(filesErrorMessage(cause, name))
      setDraft(base)
    }
  }

  const text = 'py-0.5 text-lg font-semibold tracking-tight'
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-center gap-1.5 focus-within:[&>span]:inline-flex">
        {/* As wide as its text, like the Markdown title: a hidden copy sizes the grid cell. */}
        <div className="inline-grid min-w-0 grid-cols-[minmax(0,auto)] align-top">
          <span aria-hidden className={cn('invisible col-start-1 row-start-1 truncate whitespace-pre px-1.5 pr-2.5', text)}>{draft || ' '}</span>
          <input
            ref={inputRef}
            value={draft}
            size={1}
            aria-label={ui("Document name")}
            aria-describedby={error ? `${node.id}-name-error` : undefined}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => void save()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur()
              if (event.key === 'Escape') { cancelled.current = true; setDraft(base); event.currentTarget.blur() }
            }}
            className={cn('col-start-1 row-start-1 w-full min-w-0 truncate rounded-md bg-transparent px-1.5 outline-none hover:bg-accent/60 focus:bg-accent/60', text)}
          />
        </div>
        <span
          className="hidden shrink-0 rounded border px-1 @sm/office:inline-flex py-px font-mono text-[10px] leading-4 font-medium text-muted-foreground uppercase"
          title={ui("Documents keep their file type")}
        >
          {extension.slice(1)}
        </span>
      </div>
      {error && <p id={`${node.id}-name-error`} className="px-1.5 text-xs text-destructive">{error}</p>}
    </div>
  )
}
