/**
 * Comment threads (`docComments`). Every comment, the first of a thread and each reply, is its
 * own entry: `docComments[id]` is a Y.Map `{ author, authorId, initials, text, createdAt,
 * editedAt, parentId, resolved, resolvedBy, resolvedAt, quote }`. Replies point at the thread's
 * first comment with `parentId` (Word's `commentsExtended` model), so concurrent replies are
 * separate keys and never conflict. Threads are anchored in the text by `comment` marks whose
 * `threadId` is the first comment's id; a thread whose anchor was deleted is still listed
 * (with the `quote` it was made on) until someone resolves or deletes it.
 */
import * as Y from 'yjs'
import { DOCUMENT_ROOTS } from '../kinds/index.js'

export interface DocumentComment {
  id: string
  /** The thread's first comment for replies, null for the first comment itself. */
  parentId: string | null
  /** Display name, as written into Word's `w:author`. */
  author: string
  /** The Pulpo user (or agent) who wrote it, when known. */
  authorId: string | null
  initials: string | null
  /** Plain text; line breaks separate paragraphs. */
  text: string
  /** ISO 8601. */
  createdAt: string
  editedAt: string | null
  /** Threads only. */
  resolved: boolean
  resolvedBy: string | null
  resolvedAt: string | null
  /** The text the thread was made on, kept for when its anchor is deleted. */
  quote: string | null
}

export interface CommentThread extends DocumentComment {
  parentId: null
  /** Replies, oldest first. */
  replies: DocumentComment[]
}

export interface NewComment {
  id: string
  parentId?: string | null
  author: string
  authorId?: string | null
  initials?: string | null
  text: string
  createdAt: string
  quote?: string | null
  resolved?: boolean
}

/** Longest comment text kept (Word has no limit; this keeps a document's state sane). */
export const MAX_COMMENT_LENGTH = 50_000

const str = (value: unknown): string | null => typeof value === 'string' ? value : null

function readComment(id: string, value: unknown): DocumentComment | null {
  const map = value instanceof Y.Map ? value : null
  if (!map) return null
  const text = str(map.get('text'))
  const createdAt = str(map.get('createdAt'))
  if (text === null || !createdAt) return null
  const parentId = str(map.get('parentId'))
  return {
    id,
    parentId: parentId && parentId !== id ? parentId : null,
    author: str(map.get('author')) ?? '',
    authorId: str(map.get('authorId')),
    initials: str(map.get('initials')),
    text,
    createdAt,
    editedAt: str(map.get('editedAt')),
    resolved: map.get('resolved') === true,
    resolvedBy: str(map.get('resolvedBy')),
    resolvedAt: str(map.get('resolvedAt')),
    quote: str(map.get('quote')),
  }
}

const byTime = (left: DocumentComment, right: DocumentComment) =>
  left.createdAt < right.createdAt ? -1 : left.createdAt > right.createdAt ? 1 : left.id < right.id ? -1 : left.id > right.id ? 1 : 0

/** Every comment by id (threads and replies). */
export function readComments(doc: Y.Doc): Map<string, DocumentComment> {
  const comments = new Map<string, DocumentComment>()
  doc.getMap<unknown>(DOCUMENT_ROOTS.comments).forEach((value, id) => {
    const comment = readComment(id, value)
    if (comment) comments.set(id, comment)
  })
  return comments
}

/**
 * Threads with their replies, oldest thread first. A reply whose thread is gone is dropped
 * (deleting a thread deletes its replies; this covers a reply added concurrently).
 */
export function readCommentThreads(doc: Y.Doc): CommentThread[] {
  const comments = readComments(doc)
  const threads = new Map<string, CommentThread>()
  for (const comment of comments.values()) {
    if (comment.parentId === null) threads.set(comment.id, { ...comment, parentId: null, replies: [] })
  }
  for (const comment of [...comments.values()].sort(byTime)) {
    if (comment.parentId === null) continue
    // Replies to replies (Word allows them) belong to the top thread.
    let root = comments.get(comment.parentId)
    for (let depth = 0; root?.parentId && depth < 32; depth++) root = comments.get(root.parentId)
    const thread = root && threads.get(root.id)
    if (thread) thread.replies.push(comment)
  }
  return [...threads.values()].sort(byTime)
}

function setFields(map: Y.Map<unknown>, fields: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined) map.delete(key)
    else map.set(key, value)
  }
}

/** Adds a comment (a new thread, or a reply when `parentId` is set). */
export function addComment(doc: Y.Doc, comment: NewComment): void {
  const root = doc.getMap<unknown>(DOCUMENT_ROOTS.comments)
  if (!comment.id || root.has(comment.id)) throw new Error(`Comment ${comment.id} already exists`)
  const map = new Y.Map<unknown>()
  setFields(map, {
    parentId: comment.parentId ?? null,
    author: comment.author,
    authorId: comment.authorId ?? null,
    initials: comment.initials ?? null,
    text: comment.text.slice(0, MAX_COMMENT_LENGTH),
    createdAt: comment.createdAt,
    quote: comment.parentId ? null : comment.quote?.slice(0, 1000) ?? null,
    resolved: comment.parentId ? null : comment.resolved || null,
  })
  root.set(comment.id, map)
}

function commentMap(doc: Y.Doc, id: string): Y.Map<unknown> | null {
  const value = doc.getMap<unknown>(DOCUMENT_ROOTS.comments).get(id)
  return value instanceof Y.Map ? value : null
}

/** Changes a comment's text. */
export function editComment(doc: Y.Doc, id: string, text: string, editedAt: string): boolean {
  const map = commentMap(doc, id)
  if (!map) return false
  doc.transact(() => setFields(map, { text: text.slice(0, MAX_COMMENT_LENGTH), editedAt }))
  return true
}

/** Resolves or reopens a thread. */
export function setThreadResolved(doc: Y.Doc, threadId: string, resolved: boolean, by: string | null = null, at: string | null = null): boolean {
  const map = commentMap(doc, threadId)
  if (!map) return false
  doc.transact(() => setFields(map, resolved ? { resolved: true, resolvedBy: by, resolvedAt: at } : { resolved: null, resolvedBy: null, resolvedAt: null }))
  return true
}

/**
 * Deletes a comment; deleting a thread's first comment deletes the whole thread. Removing the
 * thread's `comment` marks from the text is the caller's (editor's) job, in the same undo step.
 */
export function deleteComment(doc: Y.Doc, id: string): void {
  const root = doc.getMap<unknown>(DOCUMENT_ROOTS.comments)
  const comments = readComments(doc)
  const doomed = new Set([id])
  // Replies (and replies to them) go with the thread.
  for (let grew = true; grew;) {
    grew = false
    for (const comment of comments.values()) {
      if (comment.parentId && doomed.has(comment.parentId) && !doomed.has(comment.id)) {
        doomed.add(comment.id)
        grew = true
      }
    }
  }
  doc.transact(() => {
    for (const doomedId of doomed) root.delete(doomedId)
  })
}
