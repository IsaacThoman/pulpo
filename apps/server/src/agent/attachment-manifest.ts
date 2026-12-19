import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { db } from '../database/client.js'
import { attachments, responses } from '../database/schema.js'
import { lineageFromLeaf } from '../messages/branching.js'
import { workspaceAttachments, type AttachmentPaths } from './workspace-attachments.js'

/** The files a reply's workspace starts with: this execution history's attachments, at the paths `paths` gives them. */
export async function loadWorkspaceAttachments(reply: { responseId: string; chatId: string; userId: string }, paths?: AttachmentPaths) {
  const rows = await db.select().from(attachments).where(and(
    eq(attachments.userId, reply.userId), eq(attachments.chatId, reply.chatId), eq(attachments.status, 'ready'),
  )).orderBy(asc(attachments.createdAt), asc(attachments.id))
  if (!rows.length) return []

  if (typeof db.execute === 'function') {
    const lineageRows = await db.execute<{ id: string; parent_response_id?: string | null; input: unknown }>(sql`
      with recursive lineage as (
        select
          r.id,
          r.parent_response_id
        from responses r
        where r.id = ${reply.responseId}::uuid
          and r.chat_id = ${reply.chatId}::uuid
          and r.user_id = ${reply.userId}::uuid
          and r.deleted_at is null
        union
        select
          p.id,
          p.parent_response_id
        from lineage l
        join responses p on p.id = l.parent_response_id
        where p.chat_id = ${reply.chatId}::uuid
          and p.user_id = ${reply.userId}::uuid
          and p.deleted_at is null
      )
      select r.id, r.parent_response_id, r.input
      from lineage l
      join responses r on r.id = l.id
    `)
    const rowsList = [...lineageRows]
    const ordered = rowsList.some((row) => row.parent_response_id !== undefined)
      ? lineageFromLeaf(
        rowsList.map((row) => ({
          id: row.id,
          parentResponseId: row.parent_response_id ?? null,
          input: typeof row.input === 'string' ? JSON.parse(row.input) : row.input,
        })),
        reply.responseId,
      )
      : rowsList.map((row) => ({
        id: row.id,
        input: typeof row.input === 'string' ? JSON.parse(row.input) : row.input,
      }))
    return workspaceAttachments(ordered, rows, paths)
  }

  const turns = await db.select({
    id: responses.id,
    parentResponseId: responses.parentResponseId,
    input: responses.input,
  }).from(responses).where(and(
    eq(responses.chatId, reply.chatId), eq(responses.userId, reply.userId), isNull(responses.deletedAt),
  )).orderBy(asc(responses.createdAt), asc(responses.id))
  const lineage = lineageFromLeaf(turns, reply.responseId)
  return workspaceAttachments(lineage, rows, paths)
}
