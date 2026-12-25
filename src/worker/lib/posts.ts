import { asc, count, eq } from 'drizzle-orm'
import type { Media, Post, PostTarget } from '../../shared/contract'
import { hasErrors, validateTarget } from '../../shared/validate'
import { type Db, inList, schema } from '../db'
import { HttpError } from './http'
import { toMedia, toTarget } from './serialize'

const { channels, media, postMedia, posts, postTargets } = schema

/** Full posts for rows already selected, in the same order. */
export async function hydratePosts(db: Db, rows: (typeof posts.$inferSelect)[]): Promise<Post[]> {
  if (rows.length === 0) return []
  const ids = rows.map((row) => row.id)
  const usage = db.select({ mediaId: postMedia.mediaId, uses: count().as('uses') }).from(postMedia).groupBy(postMedia.mediaId).as('usage')
  const [targetRows, mediaRows] = await db.batch([
    db.select().from(postTargets).where(inList(postTargets.postId, ids)).orderBy(asc(postTargets.id)),
    db
      .select({ postId: postMedia.postId, row: media, uses: usage.uses })
      .from(postMedia)
      .innerJoin(media, eq(media.id, postMedia.mediaId))
      .innerJoin(usage, eq(usage.mediaId, media.id))
      .where(inList(postMedia.postId, ids))
      .orderBy(asc(postMedia.position)),
  ])

  const targetsByPost = Map.groupBy(targetRows, (row) => row.postId)
  const mediaByPost = Map.groupBy(mediaRows, (row) => row.postId)
  return rows.map((row) => ({
    id: row.id,
    body: row.body,
    status: row.status,
    scheduledAt: row.scheduledAt,
    media: (mediaByPost.get(row.id) ?? []).map((m): Media => toMedia(m.row, m.uses)),
    targets: (targetsByPost.get(row.id) ?? []).map((t): PostTarget => toTarget(t)),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }))
}

export async function findPost(db: Db, id: string): Promise<Post | null> {
  const rows = await db.select().from(posts).where(eq(posts.id, id))
  return (await hydratePosts(db, rows))[0] ?? null
}

/** Refuses a post that some platform would reject, naming the first account and problem. */
export async function assertPublishable(db: Db, post: Post, targetIds?: string[]): Promise<void> {
  const targets = targetIds ? post.targets.filter((t) => targetIds.includes(t.id)) : post.targets
  if (targets.length === 0) throw new HttpError(422, 'no_accounts', 'Pick at least one account to post to.')

  const rows = await db.select().from(channels).where(inList(channels.id, targets.map((t) => t.channelId)))
  const channelById = new Map(rows.map((row) => [row.id, row]))
  for (const target of targets) {
    const channel = channelById.get(target.channelId)
    if (!channel || channel.status === 'disconnected') {
      throw new HttpError(422, 'disconnected', `${channel?.displayName ?? 'An account'} is no longer connected. Reconnect it or remove it from this post.`)
    }
    if (channel.status === 'needs_reconnect') {
      throw new HttpError(422, 'needs_reconnect', `${channel.displayName} needs reconnecting before it can publish.`)
    }
    const issues = validateTarget({
      platform: channel.platform,
      text: target.bodyOverride ?? post.body,
      media: post.media,
      options: target.options,
    })
    if (hasErrors(issues)) {
      const first = issues.find((issue) => issue.level === 'error')!
      throw new HttpError(422, 'not_publishable', `${channel.displayName}: ${first.message}`)
    }
  }
}
