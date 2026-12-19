import { and, asc, countDistinct, desc, eq, inArray, ne, notInArray, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import type { FriendRelationship } from '@pulpo/contracts'
import { requireUser } from '../auth/service.js'
import { db } from '../database/client.js'
import { friendSuggestionDismissals, friendships, userBlocks, users } from '../database/schema.js'
import { AppError, notFound } from '../lib/errors.js'
import { newId } from '../lib/ids.js'
import { publicFriendProfile } from '../profile/service.js'
import { bumpAccountRevisions, friendNetworkIds, publishScopedStateChanges } from './sync.js'
import { publishPoolChanges, separatePoolOnBlock } from '../pools/service.js'
import { usageAccess } from '../usage/visibility.js'

export function orderedPair(left: string, right: string): [string, string] {
  return left < right ? [left, right] : [right, left]
}

export function escapeLikePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, '\\$&')}%`
}

export function friendRequestAction(
  existing: Pick<typeof friendships.$inferSelect, 'status' | 'requestedByUserId'> | undefined,
  requesterUserId: string,
): 'create' | 'keep' | 'accept' {
  if (!existing) return 'create'
  if (existing.status === 'accepted' || existing.requestedByUserId === requesterUserId) return 'keep'
  return 'accept'
}

export function friendSearchRelationship(
  targetUserId: string,
  currentUserId: string,
  relationship: { status: 'pending' | 'accepted'; requestedByUserId: string } | null,
): FriendRelationship {
  if (targetUserId === currentUserId) return 'self'
  if (relationship?.status === 'accepted') return 'friends'
  if (relationship?.requestedByUserId === currentUserId) return 'outgoing'
  if (relationship) return 'incoming'
  return 'none'
}

function pairWhere(left: string, right: string) {
  const [userAId, userBId] = orderedPair(left, right)
  return and(eq(friendships.userAId, userAId), eq(friendships.userBId, userBId))
}

async function blockedBetween(left: string, right: string): Promise<boolean> {
  const [row] = await db.select({ blocker: userBlocks.blockerUserId }).from(userBlocks).where(or(
    and(eq(userBlocks.blockerUserId, left), eq(userBlocks.blockedUserId, right)),
    and(eq(userBlocks.blockerUserId, right), eq(userBlocks.blockedUserId, left)),
  )).limit(1)
  return Boolean(row)
}

export const profileParamsSchema = z.object({ username: z.string().trim().toLowerCase().min(3).max(30) })

/** Resolves a profile the viewer may open, as a 404 when it is missing, blocked, pending, or blocked between the two. */
export async function findProfileTarget(viewerId: string, username: string) {
  const [target] = await db.select().from(users).where(and(
    sql<boolean>`lower(${users.username}) = ${username}`,
    eq(users.blocked, false),
    ne(users.role, 'pending'),
  )).limit(1)
  if (!target || (target.id !== viewerId && await blockedBetween(viewerId, target.id))) throw notFound('Profile')
  return target
}

async function requireAvailableTarget(id: string, currentUserId: string) {
  if (id === currentUserId) throw new AppError(409, 'cannot_friend_self', 'You cannot add yourself as a friend')
  const [target] = await db.select().from(users).where(and(
    eq(users.id, id), eq(users.blocked, false), ne(users.role, 'pending'),
  )).limit(1)
  if (!target || await blockedBetween(currentUserId, id)) throw notFound('User')
  return target
}

type FriendshipEndpoints = Pick<typeof friendships.$inferSelect, 'userAId' | 'userBId'>

export function mutualFriendIdsForTargets(
  rows: FriendshipEndpoints[],
  targetUserIds: string[],
  currentFriendIds: string[],
): Map<string, string[]> {
  const targets = new Set(targetUserIds)
  const currentFriends = new Set(currentFriendIds)
  const result = new Map(targetUserIds.map((id) => [id, new Set<string>()]))

  for (const row of rows) {
    if (targets.has(row.userAId) && currentFriends.has(row.userBId)) result.get(row.userAId)?.add(row.userBId)
    if (targets.has(row.userBId) && currentFriends.has(row.userAId)) result.get(row.userBId)?.add(row.userAId)
  }

  return new Map([...result].map(([targetId, ids]) => [targetId, [...ids].sort()]))
}

async function mutualFriendIdsByTarget(targetUserIds: string[], currentFriendIds: string[]): Promise<Map<string, string[]>> {
  const targets = [...new Set(targetUserIds)]
  const currentFriends = [...new Set(currentFriendIds)]
  if (!targets.length || !currentFriends.length) return new Map(targets.map((id) => [id, []]))
  const rows = await db.select({ userAId: friendships.userAId, userBId: friendships.userBId })
    .from(friendships)
    .where(and(
      eq(friendships.status, 'accepted'),
      or(
        and(inArray(friendships.userAId, targets), inArray(friendships.userBId, currentFriends)),
        and(inArray(friendships.userBId, targets), inArray(friendships.userAId, currentFriends)),
      ),
    ))
  return mutualFriendIdsForTargets(rows, targets, currentFriends)
}

/**
 * The viewer's accepted friends, minus anyone blocked either way or whose account is suspended
 * or pending: the friends that suggestions and their mutual counts are built from.
 */
async function visibleFriendIds(userId: string): Promise<string[]> {
  const friendId = sql<string>`case when ${friendships.userAId} = ${userId} then ${friendships.userBId} else ${friendships.userAId} end`
  const rows = await db.select({ id: users.id })
    .from(friendships)
    .innerJoin(users, eq(users.id, friendId))
    .where(and(
      eq(friendships.status, 'accepted'),
      or(eq(friendships.userAId, userId), eq(friendships.userBId, userId)),
      eq(users.blocked, false),
      ne(users.role, 'pending'),
      sql`not exists (
        select 1 from ${userBlocks}
        where (${userBlocks.blockerUserId} = ${userId} and ${userBlocks.blockedUserId} = ${users.id})
           or (${userBlocks.blockedUserId} = ${userId} and ${userBlocks.blockerUserId} = ${users.id})
      )`,
    ))
  return rows.map((row) => row.id)
}

/** How long a dismissed suggestion stays hidden even if the two people gain mutual friends. */
export const SUGGESTION_DISMISSAL_DAYS = 30

async function friendSuggestionCandidates(viewerId: string, currentFriendIds: string[], excludedUserIds: string[]) {
  if (!currentFriendIds.length) return []
  const suggestionConnections = alias(friendships, 'suggestion_connections')
  const userAIsFriend = inArray(suggestionConnections.userAId, currentFriendIds)
  const candidateUserId = sql<string>`case
    when ${userAIsFriend} then ${suggestionConnections.userBId}
    else ${suggestionConnections.userAId}
  end`
  const mutualFriendId = sql<string>`case
    when ${userAIsFriend} then ${suggestionConnections.userAId}
    else ${suggestionConnections.userBId}
  end`
  const mutualCount = countDistinct(mutualFriendId)

  return db.select({ target: users, mutualCount })
    .from(suggestionConnections)
    .innerJoin(users, eq(users.id, candidateUserId))
    .leftJoin(friendSuggestionDismissals, and(
      eq(friendSuggestionDismissals.userId, viewerId),
      eq(friendSuggestionDismissals.dismissedUserId, users.id),
    ))
    .where(and(
      eq(suggestionConnections.status, 'accepted'),
      or(
        inArray(suggestionConnections.userAId, currentFriendIds),
        inArray(suggestionConnections.userBId, currentFriendIds),
      ),
      notInArray(users.id, excludedUserIds),
      eq(users.blocked, false),
      ne(users.role, 'pending'),
    ))
    .groupBy(users.id, friendSuggestionDismissals.mutualFriendCount, friendSuggestionDismissals.createdAt)
    // Someone dismissed comes back only after the waiting period, and only once they share more
    // friends with the viewer than when they were dismissed. Hours, not days, so the wait is the
    // same length whatever the database's time zone and daylight saving.
    .having(sql`${friendSuggestionDismissals.mutualFriendCount} is null or (
      ${mutualCount} > ${friendSuggestionDismissals.mutualFriendCount}
      and ${friendSuggestionDismissals.createdAt} <= now() - make_interval(hours => ${SUGGESTION_DISMISSAL_DAYS * 24})
    )`)
    .orderBy(desc(mutualCount), asc(sql`lower(${users.username})`))
    .limit(6)
}

export async function friendUserIds(userId: string): Promise<string[]> {
  const [rows, blocks] = await Promise.all([
    db.select({ userAId: friendships.userAId, userBId: friendships.userBId })
      .from(friendships).where(and(
        eq(friendships.status, 'accepted'),
        or(eq(friendships.userAId, userId), eq(friendships.userBId, userId)),
      )),
    db.select({ blockerUserId: userBlocks.blockerUserId, blockedUserId: userBlocks.blockedUserId })
      .from(userBlocks).where(or(eq(userBlocks.blockerUserId, userId), eq(userBlocks.blockedUserId, userId))),
  ])
  const blockedIds = new Set(blocks.map((row) => row.blockerUserId === userId ? row.blockedUserId : row.blockerUserId))
  return [userId, ...rows
    .map((row) => row.userAId === userId ? row.userBId : row.userAId)
    .filter((id) => !blockedIds.has(id))]
}

export async function registerFriendRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/friends', async (request) => {
    const user = requireUser(request)
    const [connectionRows, allBlockRows] = await Promise.all([
      db.select().from(friendships).where(or(eq(friendships.userAId, user.id), eq(friendships.userBId, user.id))),
      db.select().from(userBlocks).where(or(eq(userBlocks.blockerUserId, user.id), eq(userBlocks.blockedUserId, user.id))),
    ])
    const blockRows = allBlockRows.filter((row) => row.blockerUserId === user.id)
    const blockedIds = new Set(allBlockRows.map((row) => row.blockerUserId === user.id ? row.blockedUserId : row.blockerUserId))
    const profileIds = [...new Set([
      ...connectionRows.map((row) => row.userAId === user.id ? row.userBId : row.userAId),
      ...blockRows.map((row) => row.blockedUserId),
    ])]
    const profiles = profileIds.length
      ? await db.select().from(users).where(inArray(users.id, profileIds))
      : []
    const byId = new Map(profiles.map((profile) => [profile.id, profile]))
    const visibleConnections = connectionRows.filter((row) => {
      const otherId = row.userAId === user.id ? row.userBId : row.userAId
      const profile = byId.get(otherId)
      return !blockedIds.has(otherId) && profile?.blocked === false && profile.role !== 'pending'
    })
    const currentFriendIds = visibleConnections
      .filter((row) => row.status === 'accepted')
      .map((row) => row.userAId === user.id ? row.userBId : row.userAId)
    const excludedUserIds = [...new Set([
      user.id,
      ...connectionRows.map((row) => row.userAId === user.id ? row.userBId : row.userAId),
      ...blockedIds,
    ])]
    const suggestionRows = await friendSuggestionCandidates(user.id, currentFriendIds, excludedUserIds)
    const pendingUserIds = visibleConnections
      .filter((row) => row.status === 'pending')
      .map((row) => row.userAId === user.id ? row.userBId : row.userAId)
    const mutualIds = await mutualFriendIdsByTarget(
      [...pendingUserIds, ...suggestionRows.map((row) => row.target.id)],
      currentFriendIds,
    )
    const mutualFriends = (targetId: string) => (mutualIds.get(targetId) ?? [])
      .map((id) => byId.get(id))
      .filter((profile): profile is typeof users.$inferSelect => Boolean(profile))
      .map(publicFriendProfile)
      .sort((left, right) => left.displayName.localeCompare(right.displayName) || left.username.localeCompare(right.username))
    const connection = (row: typeof friendships.$inferSelect) => {
      const otherId = row.userAId === user.id ? row.userBId : row.userAId
      const profile = byId.get(otherId)
      return profile ? {
        requestId: row.id,
        profile: publicFriendProfile(profile),
        requestedAt: row.createdAt.toISOString(),
        acceptedAt: row.acceptedAt?.toISOString() ?? null,
        ...(row.status === 'pending' ? { mutualFriends: mutualFriends(otherId) } : {}),
      } : null
    }
    return {
      friends: visibleConnections.filter((row) => row.status === 'accepted').map(connection).filter(Boolean),
      incoming: visibleConnections.filter((row) => row.status === 'pending' && row.requestedByUserId !== user.id).map(connection).filter(Boolean),
      outgoing: visibleConnections.filter((row) => row.status === 'pending' && row.requestedByUserId === user.id).map(connection).filter(Boolean),
      blocked: blockRows.map((row) => byId.get(row.blockedUserId)).filter(Boolean).map((profile) => publicFriendProfile(profile!)),
      suggestions: suggestionRows.map((row) => ({
        profile: publicFriendProfile(row.target),
        mutualFriends: mutualFriends(row.target.id),
      })),
    }
  })

  app.get('/api/profiles/:username', async (request) => {
    const user = requireUser(request)
    const target = await findProfileTarget(user.id, profileParamsSchema.parse(request.params).username)

    const [relationshipRows, currentFriendRows] = await Promise.all([
      target.id === user.id
        ? Promise.resolve([])
        : db.select().from(friendships).where(pairWhere(user.id, target.id)).limit(1),
      db.select({ userAId: friendships.userAId, userBId: friendships.userBId }).from(friendships).where(and(
        eq(friendships.status, 'accepted'),
        or(eq(friendships.userAId, user.id), eq(friendships.userBId, user.id)),
      )),
    ])
    const friendship = relationshipRows[0]
    const usageVisible = await usageAccess(user.id, target, { friends: friendship?.status === 'accepted' })
    const currentFriendIds = currentFriendRows.map((row) => row.userAId === user.id ? row.userBId : row.userAId)
    const mutualIds = target.id === user.id
      ? []
      : (await mutualFriendIdsByTarget([target.id], currentFriendIds)).get(target.id) ?? []
    const mutualRows = mutualIds.length
      ? await db.select().from(users).where(and(
        inArray(users.id, mutualIds),
        eq(users.blocked, false),
        ne(users.role, 'pending'),
      ))
      : []
    return {
      profile: publicFriendProfile(target),
      relationship: friendSearchRelationship(target.id, user.id, friendship ?? null),
      requestId: friendship?.id ?? null,
      friendsSince: friendship?.status === 'accepted'
        ? (friendship.acceptedAt ?? friendship.updatedAt).toISOString()
        : null,
      mutualFriends: mutualRows
        .map(publicFriendProfile)
        .sort((left, right) => left.displayName.localeCompare(right.displayName) || left.username.localeCompare(right.username)),
      usageVisible,
      usageVisibility: target.usageVisibility,
      joinedAt: target.createdAt.toISOString(),
    }
  })

  app.get('/api/friends/pending-count', async (request) => {
    const user = requireUser(request)
    const [result] = await db.select({ count: sql<number>`count(*)::int` }).from(friendships).where(and(
      eq(friendships.status, 'pending'), ne(friendships.requestedByUserId, user.id),
      or(eq(friendships.userAId, user.id), eq(friendships.userBId, user.id)),
      sql`exists (
        select 1 from ${users}
        where ${users.id} = case when ${friendships.userAId} = ${user.id} then ${friendships.userBId} else ${friendships.userAId} end
          and ${users.blocked} = false and ${users.role} <> 'pending'
      )`,
      sql`not exists (
        select 1 from ${userBlocks}
        where (${userBlocks.blockerUserId} = ${user.id}
            and ${userBlocks.blockedUserId} = case when ${friendships.userAId} = ${user.id} then ${friendships.userBId} else ${friendships.userAId} end)
          or (${userBlocks.blockedUserId} = ${user.id}
            and ${userBlocks.blockerUserId} = case when ${friendships.userAId} = ${user.id} then ${friendships.userBId} else ${friendships.userAId} end)
      )`,
    ))
    return { count: Number(result?.count ?? 0) }
  })

  app.get('/api/friends/search', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request) => {
    const user = requireUser(request)
    const raw = z.object({ q: z.string().trim().min(3).max(120) }).parse(request.query).q
    const query = raw.replace(/^@/, '').trim().toLowerCase()
    if (query.length < 3) throw new AppError(400, 'invalid_search_query', 'Enter at least 3 characters')

    const normalizedUsername = sql<string>`lower(${users.username})`
    const normalizedName = sql<string>`lower(${users.name})`
    const usernameSimilarity = sql<number>`similarity(${normalizedUsername}, ${query})`
    const nameSimilarity = sql<number>`similarity(${normalizedName}, ${query})`
    const matchCategory = sql<number>`case
      when ${normalizedUsername} = ${query} then 0
      when left(${normalizedUsername}, length(${query})) = ${query} then 1
      when ${normalizedName} = ${query} then 2
      when left(${normalizedName}, length(${query})) = ${query} then 3
      else 4
    end`
    const relationshipPriority = sql<number>`case
      when ${friendships.status} = 'pending' and ${friendships.requestedByUserId} <> ${user.id} then 0
      when ${friendships.status} = 'accepted' then 1
      when ${friendships.status} = 'pending' then 2
      else 3
    end`
    const likePattern = escapeLikePattern(query)
    const matchCondition = or(
      sql<boolean>`${normalizedUsername} like ${likePattern} escape '\\'`,
      sql<boolean>`${normalizedName} like ${likePattern} escape '\\'`,
      sql<boolean>`${normalizedUsername} % ${query}`,
      sql<boolean>`${normalizedName} % ${query}`,
    )
    const blockCondition = sql<boolean>`not exists (
      select 1 from ${userBlocks}
      where (${userBlocks.blockerUserId} = ${user.id} and ${userBlocks.blockedUserId} = ${users.id})
         or (${userBlocks.blockedUserId} = ${user.id} and ${userBlocks.blockerUserId} = ${users.id})
    )`
    const relationshipJoin = or(
      and(eq(friendships.userAId, user.id), eq(friendships.userBId, users.id)),
      and(eq(friendships.userBId, user.id), eq(friendships.userAId, users.id)),
    )
    const rows = await db.select({
      target: users,
      relationshipId: friendships.id,
      relationshipStatus: friendships.status,
      requestedByUserId: friendships.requestedByUserId,
      matchedOn: sql<'username' | 'displayName'>`case
        when ${normalizedUsername} = ${query} or left(${normalizedUsername}, length(${query})) = ${query} then 'username'
        when ${normalizedName} = ${query} or left(${normalizedName}, length(${query})) = ${query} then 'displayName'
        when ${usernameSimilarity} >= ${nameSimilarity} then 'username'
        else 'displayName'
      end`,
    }).from(users)
      .leftJoin(friendships, relationshipJoin)
      .where(and(matchCondition, blockCondition, eq(users.blocked, false), ne(users.role, 'pending')))
      .orderBy(matchCategory, sql`greatest(${usernameSimilarity}, ${nameSimilarity}) desc`, relationshipPriority, normalizedUsername)
      .limit(8)

    return {
      results: rows.map((row) => ({
        profile: publicFriendProfile(row.target),
        relationship: friendSearchRelationship(
          row.target.id,
          user.id,
          row.relationshipStatus && row.requestedByUserId
            ? { status: row.relationshipStatus, requestedByUserId: row.requestedByUserId }
            : null,
        ),
        requestId: row.relationshipId,
        matchedOn: row.matchedOn,
      })),
    }
  })

  app.post('/api/friends/requests', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = requireUser(request)
    const { userId } = z.object({ userId: z.uuid() }).parse(request.body)
    await requireAvailableTarget(userId, user.id)
    const [userAId, userBId] = orderedPair(user.id, userId)
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${userAId}:${userBId}`}))`)
      const [block] = await tx.select({ blocker: userBlocks.blockerUserId }).from(userBlocks).where(or(
        and(eq(userBlocks.blockerUserId, user.id), eq(userBlocks.blockedUserId, userId)),
        and(eq(userBlocks.blockerUserId, userId), eq(userBlocks.blockedUserId, user.id)),
      )).limit(1)
      if (block) throw notFound('User')
      const [existing] = await tx.select().from(friendships).where(and(
        eq(friendships.userAId, userAId), eq(friendships.userBId, userBId),
      )).limit(1)
      const action = friendRequestAction(existing, user.id)
      if (action === 'keep') return { relationship: existing!, changes: [] }
      if (action === 'accept') {
        const [accepted] = await tx.update(friendships).set({ status: 'accepted', acceptedAt: new Date(), updatedAt: new Date() })
          .where(eq(friendships.id, existing!.id)).returning()
        return {
          relationship: accepted!,
          changes: await bumpAccountRevisions(tx, await friendNetworkIds(tx, [userAId, userBId])),
        }
      }
      const [created] = await tx.insert(friendships).values({
        id: newId(), userAId, userBId, requestedByUserId: user.id,
      }).returning()
      return {
        relationship: created!,
        changes: await bumpAccountRevisions(tx, [userAId, userBId]),
      }
    })
    await publishScopedStateChanges(result.changes, ['friends'])
    reply.code(result.relationship.status === 'accepted' ? 200 : 201)
    return { requestId: result.relationship.id, status: result.relationship.status }
  })

  app.post('/api/friends/requests/:id/accept', async (request) => {
    const user = requireUser(request)
    const { id } = z.object({ id: z.uuid() }).parse(request.params)
    const [row] = await db.select().from(friendships).where(eq(friendships.id, id)).limit(1)
    if (!row || (row.userAId !== user.id && row.userBId !== user.id)) throw notFound('Friend request')
    const changes = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${row.userAId}:${row.userBId}`}))`)
      const [current] = await tx.select().from(friendships).where(eq(friendships.id, id)).limit(1)
      if (!current || (current.userAId !== user.id && current.userBId !== user.id)) throw notFound('Friend request')
      if (current.status === 'accepted') return []
      if (current.requestedByUserId === user.id) throw new AppError(409, 'cannot_accept_own_request', 'The recipient must accept this request')
      const [block] = await tx.select({ blocker: userBlocks.blockerUserId }).from(userBlocks).where(or(
        and(eq(userBlocks.blockerUserId, current.userAId), eq(userBlocks.blockedUserId, current.userBId)),
        and(eq(userBlocks.blockerUserId, current.userBId), eq(userBlocks.blockedUserId, current.userAId)),
      )).limit(1)
      if (block) throw notFound('Friend request')
      await tx.update(friendships).set({ status: 'accepted', acceptedAt: new Date(), updatedAt: new Date() }).where(eq(friendships.id, id))
      return bumpAccountRevisions(tx, await friendNetworkIds(tx, [current.userAId, current.userBId]))
    })
    await publishScopedStateChanges(changes, ['friends'])
    return { status: 'accepted' }
  })

  app.delete('/api/friends/requests/:id', async (request, reply) => {
    const user = requireUser(request)
    const { id } = z.object({ id: z.uuid() }).parse(request.params)
    const [row] = await db.select().from(friendships).where(eq(friendships.id, id)).limit(1)
    if (!row || (row.userAId !== user.id && row.userBId !== user.id)) throw notFound('Friend request')
    const changes = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${row.userAId}:${row.userBId}`}))`)
      const deleted = await tx.delete(friendships).where(and(
        eq(friendships.id, id), eq(friendships.status, 'pending'),
        or(eq(friendships.userAId, user.id), eq(friendships.userBId, user.id)),
      )).returning({ id: friendships.id })
      if (!deleted.length) throw notFound('Friend request')
      return bumpAccountRevisions(tx, [row.userAId, row.userBId])
    })
    await publishScopedStateChanges(changes, ['friends'])
    reply.code(204).send()
  })

  app.delete('/api/friends/:userId', async (request, reply) => {
    const user = requireUser(request)
    const { userId } = z.object({ userId: z.uuid() }).parse(request.params)
    const [userAId, userBId] = orderedPair(user.id, userId)
    const changes = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${userAId}:${userBId}`}))`)
      const deleted = await tx.delete(friendships).where(and(pairWhere(user.id, userId), eq(friendships.status, 'accepted'))).returning({ id: friendships.id })
      if (!deleted.length) throw notFound('Friendship')
      return bumpAccountRevisions(tx, await friendNetworkIds(tx, [userAId, userBId]))
    })
    await publishScopedStateChanges(changes, ['friends'])
    reply.code(204).send()
  })

  // Hides someone from the viewer's suggestions for at least SUGGESTION_DISMISSAL_DAYS, and after
  // that until they share more mutual friends than they do now; dismissing again restarts both. They are not told, and search and friend requests
  // still work in both directions.
  app.post('/api/friends/suggestions/dismissals', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request, reply) => {
    const user = requireUser(request)
    const { userId } = z.object({ userId: z.uuid() }).parse(request.body)
    if (userId === user.id) throw new AppError(409, 'cannot_dismiss_self', 'You cannot dismiss yourself')
    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1)
    if (!target) throw notFound('User')
    const mutualFriendCount = (await mutualFriendIdsByTarget([userId], await visibleFriendIds(user.id))).get(userId)?.length ?? 0
    const changes = await db.transaction(async (tx) => {
      await tx.insert(friendSuggestionDismissals)
        .values({ userId: user.id, dismissedUserId: userId, mutualFriendCount })
        .onConflictDoUpdate({
          target: [friendSuggestionDismissals.userId, friendSuggestionDismissals.dismissedUserId],
          set: { mutualFriendCount, createdAt: new Date() },
        })
      return bumpAccountRevisions(tx, [user.id])
    })
    await publishScopedStateChanges(changes, ['friends'])
    reply.code(204).send()
  })

  app.post('/api/friends/blocks', async (request, reply) => {
    const user = requireUser(request)
    const { userId } = z.object({ userId: z.uuid() }).parse(request.body)
    if (userId === user.id) throw new AppError(409, 'cannot_block_self', 'You cannot block yourself')
    const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1)
    if (!target) throw notFound('User')
    const [userAId, userBId] = orderedPair(user.id, userId)
    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${userAId}:${userBId}`}))`)
      const removed = await tx.delete(friendships).where(pairWhere(user.id, userId)).returning({ status: friendships.status })
      await tx.insert(userBlocks).values({ blockerUserId: user.id, blockedUserId: userId }).onConflictDoNothing()
      const poolUsers = await separatePoolOnBlock(tx, user.id, userId)
      const affectedUserIds = removed.some((row) => row.status === 'accepted')
        ? await friendNetworkIds(tx, [userAId, userBId])
        : [userAId, userBId]
      return { changes: await bumpAccountRevisions(tx, affectedUserIds), poolUsers }
    })
    await publishScopedStateChanges(result.changes, ['friends'])
    if (result.poolUsers.length) await publishPoolChanges(result.poolUsers)
    reply.code(204).send()
  })

  app.delete('/api/friends/blocks/:userId', async (request, reply) => {
    const user = requireUser(request)
    const { userId } = z.object({ userId: z.uuid() }).parse(request.params)
    const [userAId, userBId] = orderedPair(user.id, userId)
    const changes = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${userAId}:${userBId}`}))`)
      await tx.delete(userBlocks).where(and(eq(userBlocks.blockerUserId, user.id), eq(userBlocks.blockedUserId, userId)))
      return bumpAccountRevisions(tx, [userAId, userBId])
    })
    await publishScopedStateChanges(changes, ['friends'])
    reply.code(204).send()
  })
}
