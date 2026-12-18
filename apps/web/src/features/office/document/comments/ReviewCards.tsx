import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Check, MoreVertical, RotateCcw, X } from 'lucide-react'
import type { CommentThread, DocumentComment } from '@pulpo/office/document'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import { ui, uit } from '@/i18n/ui'
import { timeAgo } from '@/lib/format'
import { cn } from '@/lib/utils'
import { describeHunk } from '@/features/files/editor/suggestion-review'
import { hasPrimaryModifier } from '@/features/files/browser/shortcuts'
import type { DocumentSuggestion } from '../editor/suggesting'

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  return (words.length > 1 ? `${words[0]![0]}${words[words.length - 1]![0]}` : (words[0] ?? '?').slice(0, 2)).toUpperCase()
}

/** A stable colour for a name, so each person's comments look alike. */
function nameColor(name: string): string {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return `oklch(0.6 0.13 ${Math.abs(hash) % 360})`
}

function Byline({ name, at, edited }: { name: string; at: string | null; edited?: boolean }) {
  const time = at ? Date.parse(at) : Number.NaN
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full text-[11px] font-semibold text-white" style={{ background: nameColor(name) }}>{initials(name)}</span>
      <span className="min-w-0 leading-tight">
        <span className="block truncate text-sm font-medium">{name}</span>
        {Number.isFinite(time) && (
          <time className="block text-xs text-muted-foreground" dateTime={at ?? undefined} title={new Date(time).toLocaleString()}>
            {timeAgo(time)}{edited ? ` · ${ui("Edited")}` : ''}
          </time>
        )}
      </span>
    </div>
  )
}

/** A text box for a comment or reply: Mod+Enter posts, Escape cancels. */
function CommentComposer({ placeholder, submitLabel, initial = '', autoFocus, onSubmit, onCancel }: {
  placeholder: string
  submitLabel: string
  initial?: string
  autoFocus?: boolean
  onSubmit: (text: string) => void
  onCancel: () => void
}) {
  const [text, setText] = useState(initial)
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true })
  }, [autoFocus])
  const submit = () => {
    const value = text.trim()
    if (!value) return
    onSubmit(value)
    setText('')
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && hasPrimaryModifier(event.nativeEvent)) {
      event.preventDefault()
      submit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }
  return (
    <div className="mt-2 space-y-2">
      <Textarea
        ref={ref}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-h-9 resize-none bg-background text-sm"
        rows={1}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" className="h-7 px-2.5 text-xs" onClick={onCancel}>{ui("Cancel")}</Button>
        <Button size="sm" className="h-7 px-2.5 text-xs" disabled={!text.trim()} onClick={submit}>{submitLabel}</Button>
      </div>
    </div>
  )
}

function CardFrame({ active, onActivate, label, children, className }: {
  active: boolean
  onActivate: () => void
  label: string
  children: ReactNode
  className?: string
}) {
  return (
    <section
      aria-label={label}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return
        event.preventDefault()
        onActivate()
      }}
      data-active={active || undefined}
      onMouseDown={(event) => {
        if ((event.target as HTMLElement).closest('button, textarea, input, a, [role="menuitem"]')) return
        onActivate()
      }}
      className={cn(
        'rounded-lg border bg-card p-3 text-card-foreground shadow-sm transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'shadow-md ring-1 ring-primary/30' : 'hover:shadow-md',
        className,
      )}
    >
      {children}
    </section>
  )
}

export interface ThreadActions {
  reply: (threadId: string, text: string) => void
  edit: (commentId: string, text: string) => void
  remove: (comment: DocumentComment, isThread: boolean) => void
  resolve: (threadId: string, resolved: boolean) => void
}

function CommentBody({ comment, isThread, canEdit, actions, ownName }: {
  comment: DocumentComment
  isThread: boolean
  canEdit: boolean
  actions: ThreadActions
  ownName: string
}) {
  const [editing, setEditing] = useState(false)
  const mine = comment.author === ownName
  return (
    <div className="group/comment">
      <div className="flex items-start justify-between gap-1">
        <Byline name={comment.author} at={comment.createdAt} edited={Boolean(comment.editedAt)} />
        {canEdit && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" className="size-7" aria-label={ui("More comment actions")} title={ui("More comment actions")}><MoreVertical /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {mine && <DropdownMenuItem onSelect={() => setEditing(true)}>{ui("Edit")}</DropdownMenuItem>}
              <DropdownMenuItem variant="destructive" onSelect={() => actions.remove(comment, isThread)}>{isThread ? ui("Delete thread") : ui("Delete")}</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {editing ? (
        <CommentComposer
          placeholder={ui("Edit comment")}
          submitLabel={ui("Save")}
          initial={comment.text}
          autoFocus
          onSubmit={(text) => { actions.edit(comment.id, text); setEditing(false) }}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <p className="mt-1.5 text-sm break-words whitespace-pre-wrap">{comment.text}</p>
      )}
    </div>
  )
}

/** A comment thread: its comments, reply, resolve or re-open, edit and delete. */
export function ThreadCard({ thread, active, canComment, ownName, actions, onActivate, onDeactivate, detached }: {
  thread: CommentThread
  active: boolean
  canComment: boolean
  ownName: string
  actions: ThreadActions
  onActivate: () => void
  onDeactivate: () => void
  /** Its text was deleted: shown with the quote it was made on. */
  detached?: boolean
}) {
  const label = uit`Comment by ${thread.author}`
  return (
    <CardFrame active={active} onActivate={onActivate} label={label} className={cn(thread.resolved && 'opacity-80')}>
      {(detached || thread.resolved) && thread.quote && (
        <blockquote className="mb-2 border-l-2 border-amber-400 pl-2 text-xs text-muted-foreground line-clamp-2">{thread.quote}</blockquote>
      )}
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <CommentBody comment={thread} isThread canEdit={canComment} actions={actions} ownName={ownName} />
        </div>
        {canComment && (
          thread.resolved
            ? <Button size="icon-sm" variant="ghost" className="size-7" aria-label={ui("Re-open")} title={ui("Re-open")} onClick={() => actions.resolve(thread.id, false)}><RotateCcw /></Button>
            : <Button size="icon-sm" variant="ghost" className="size-7 text-primary" aria-label={ui("Mark as resolved and hide")} title={ui("Mark as resolved and hide")} onClick={() => actions.resolve(thread.id, true)}><Check /></Button>
        )}
      </div>
      {thread.replies.map((reply) => (
        <div key={reply.id} className="mt-3 border-t pt-3">
          <CommentBody comment={reply} isThread={false} canEdit={canComment} actions={actions} ownName={ownName} />
        </div>
      ))}
      {thread.resolved && thread.resolvedBy && (
        <p className="mt-2 text-xs text-muted-foreground">{uit`Resolved by ${thread.resolvedBy}`}</p>
      )}
      {active && canComment && !thread.resolved && (
        <CommentComposer
          placeholder={ui("Reply")}
          submitLabel={ui("Reply")}
          onSubmit={(text) => actions.reply(thread.id, text)}
          onCancel={onDeactivate}
        />
      )}
    </CardFrame>
  )
}

/** The comment being written on the selected text. */
export function DraftCard({ ownName, onSubmit, onCancel }: { ownName: string; onSubmit: (text: string) => void; onCancel: () => void }) {
  return (
    <CardFrame active onActivate={() => undefined} label={ui("New comment")}>
      <Byline name={ownName} at={null} />
      <CommentComposer placeholder={ui("Add a comment")} submitLabel={ui("Comment")} autoFocus onSubmit={onSubmit} onCancel={onCancel} />
    </CardFrame>
  )
}

function suggestionText(suggestion: DocumentSuggestion): string {
  if (suggestion.kind === 'format') return uit`Format: “${suggestion.inserted.slice(0, 80)}”`
  return describeHunk(suggestion)
}

/** A suggested change: who made it, what it does, accept or reject. */
export function SuggestionReviewCard({ suggestion, active, canResolve, onActivate, onResolve }: {
  suggestion: DocumentSuggestion
  active: boolean
  canResolve: boolean
  onActivate: () => void
  onResolve: (action: 'accept' | 'reject') => void
}) {
  const author = suggestion.author ?? ui("Pulpo")
  return (
    <CardFrame active={active} onActivate={onActivate} label={uit`Suggestion by ${author}`}>
      <div className="flex items-start justify-between gap-1">
        <Byline name={author} at={suggestion.date} />
        {canResolve && (
          <span className="flex shrink-0">
            <Button size="icon-sm" variant="ghost" className="size-7 text-emerald-600 dark:text-emerald-400" aria-label={ui("Accept suggestion")} title={ui("Accept suggestion")} onClick={() => onResolve('accept')}><Check /></Button>
            <Button size="icon-sm" variant="ghost" className="size-7 text-red-600 dark:text-red-400" aria-label={ui("Reject suggestion")} title={ui("Reject suggestion")} onClick={() => onResolve('reject')}><X /></Button>
          </span>
        )}
      </div>
      <p className="mt-1.5 text-sm break-words">{suggestionText(suggestion)}</p>
    </CardFrame>
  )
}
