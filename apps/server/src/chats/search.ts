import { and, desc, eq, isNull, sql, type SQLWrapper } from 'drizzle-orm'
import { union } from 'drizzle-orm/pg-core'
import { db } from '../database/client.js'
import { chats, responses } from '../database/schema.js'
import { accessibleChatCondition } from './temporary.js'

export const chatListColumns = {
  id: chats.id,
  userId: chats.userId,
  folderId: chats.folderId,
  inFilesRoot: chats.inFilesRoot,
  title: chats.title,
  modelId: chats.modelId,
  pinned: chats.pinned,
  sortOrder: chats.sortOrder,
  temporary: chats.temporary,
  fileScopeIds: chats.fileScopeIds,
  fileScopeAccess: chats.fileScopeAccess,
  fileChangeMode: chats.fileChangeMode,
  filesBrowseAllowed: chats.filesBrowseAllowed,
  activeBranchLeafId: chats.activeBranchLeafId,
  activeResponseId: chats.activeResponseId,
  expiresAt: chats.expiresAt,
  createdAt: chats.createdAt,
  updatedAt: chats.updatedAt,
} as const

const resultLimit = 50
const recentChatLimit = 256
const responseLimit = 32
const newestFirst = [desc(chats.updatedAt), desc(chats.id)]

export function chatSearchConditions(userId: string, query: string) {
  const tsQuery = sql`plainto_tsquery('simple', ${query})`
  const anyTermQuery = sql`to_tsquery('simple', replace(${tsQuery}::text, ' & ', ' | '))`
  const visibleChat = and(
    eq(chats.userId, userId),
    isNull(chats.deletedAt),
    eq(chats.temporary, false),
    accessibleChatCondition(),
  )
  const visibleResponse = and(eq(responses.userId, userId), isNull(responses.deletedAt))
  const title = sql`to_tsvector('simple', ${chats.title})`
  const titleMatch = sql`${title} @@ ${tsQuery}`
  const responseMatch = (vector: SQLWrapper) => and(
    sql`${vector} @@ ${anyTermQuery}`,
    sql`(${title} || ${vector}) @@ ${tsQuery}`,
  )
  return { visibleChat, visibleResponse, titleMatch, responseMatch }
}

type ChatSearch = ReturnType<typeof chatSearchConditions>

/**
 * A full page from the newest chats is also the global top 50. Keep an unknown
 * (NULL) in the result for an oversized conversation or the 257th visible chat.
 * If either reaches the page, retry in full. Otherwise even a short page is
 * complete, so small accounts need only one query.
 */
export async function searchRecentChats(search: ChatSearch) {
  const { visibleChat, visibleResponse, titleMatch, responseMatch } = search
  const inChat = and(visibleResponse, eq(responses.chatId, chats.id))
  // Check the active lineage index before reading any vectors in a long conversation.
  const overflow = db.select({ one: sql`1` }).from(responses).where(inChat).offset(responseLimit)
  // Apply the vector predicates outside LIMIT so Postgres probes by chat instead
  // of repeating a global full-text index scan for each chat.
  const candidates = db.select({ searchVector: responses.searchVector }).from(responses)
    .where(inChat).limit(responseLimit).as('candidates')
  const bodyMatch = db.select({ one: sql`1` }).from(candidates).where(responseMatch(candidates.searchVector))
  const recent = db.select({
    ...chatListColumns,
    hit: sql<boolean | null>`case
      when row_number() over (order by ${sql.join(newestFirst, sql`, `)}) > ${recentChatLimit} then null
      when ${titleMatch} then true
      when exists (${overflow}) then null
      else exists (${bodyMatch})
    end`.as('hit'),
  }).from(chats).where(visibleChat)
    .orderBy(...newestFirst).limit(recentChatLimit + 1).as('recent')

  const rows = await db.select().from(recent).where(sql`${recent.hit} is not false`)
    .orderBy(desc(recent.updatedAt), desc(recent.id)).limit(resultLimit)
  return rows.every(row => row.hit) ? rows : null
}

export async function searchAllChats(search: ChatSearch) {
  const { visibleChat, visibleResponse, titleMatch, responseMatch } = search
  const titleMatches = db.select({ id: chats.id }).from(chats).where(and(visibleChat, titleMatch))
  const responseMatches = db.select({ id: chats.id }).from(responses)
    .innerJoin(chats, eq(chats.id, responses.chatId))
    .where(and(visibleResponse, visibleChat, responseMatch(responses.searchVector)))
  const matched = db.$with('matched').as(union(titleMatches, responseMatches))
  return db.with(matched).select(chatListColumns).from(chats)
    .innerJoin(matched, eq(chats.id, matched.id))
    .orderBy(...newestFirst).limit(resultLimit)
}
