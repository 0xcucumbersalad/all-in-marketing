import { and, asc, desc, eq, gte, lt, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { Hono } from 'hono'
import { type EventKind, listPostsSchema, type Post, savePostSchema, type SavePostInput, scheduleSchema } from '../../shared/contract'
import { type Db, inList, schema } from '../db'
import { type AppEnv, HttpError, notFound, readJson, readQuery } from '../lib/http'
import { newId } from '../lib/ids'
import { assertPublishable, findPost, hydratePosts } from '../lib/posts'
import { toMedia } from '../lib/serialize'
import { dispatchDue } from '../publish/dispatch'

const { channels, events, media, postMedia, posts, postTargets } = schema

export const postRoutes = new Hono<AppEnv>()

async function requirePost(db: Db, id: string): Promise<Post> {
  const post = await findPost(db, id)
  if (!post) throw notFound('That post')
  return post
}

async function assertReferences(db: Db, input: SavePostInput) {
  const channelIds = input.targets.map((t) => t.channelId)
  const [channelRows, mediaRows] = await db.batch([
    db.select({ id: channels.id }).from(channels).where(inList(channels.id, channelIds)),
    db.select({ id: media.id }).from(media).where(inList(media.id, input.mediaIds)),
  ])
  if (channelRows.length !== channelIds.length) throw new HttpError(422, 'unknown_account', 'One of the accounts no longer exists. Reload and pick again.')
  if (mediaRows.length !== new Set(input.mediaIds).size) throw new HttpError(422, 'unknown_media', 'Some media was deleted. Remove it from the post.')
}

const isEditable = (post: Post) => post.status === 'draft' || post.status === 'scheduled'
const alreadySent = () => new HttpError(409, 'already_sent', 'This post has already started publishing, so it cannot be changed.')

/**
 * Runs `statements` in one transaction, and only while nothing of the post has
 * been handed over for publishing. The dispatcher claims targets with its own
 * single UPDATE, so a post is either changed or sent, never both.
 */
async function changeUnsent(db: Db, postId: string, statements: BatchItem<'sqlite'>[]): Promise<void> {
  // SQLite cannot abort a transaction on a condition outside a trigger, so
  // this breaks the NOT NULL rule on purpose when a target has moved on.
  const guard = db
    .update(posts)
    .set({ body: sql`NULL` })
    .where(
      and(eq(posts.id, postId), sql`EXISTS (SELECT 1 FROM ${postTargets} WHERE ${postTargets.postId} = ${postId} AND ${postTargets.status} NOT IN ('draft', 'scheduled'))`),
    )
  try {
    await db.batch([guard, ...statements])
  } catch (error) {
    if (/NOT NULL constraint failed: posts\.body/.test(fullMessage(error))) throw alreadySent()
    throw error
  }
}

/** Drizzle wraps the database's message in `cause`. */
const fullMessage = (error: unknown): string => (error instanceof Error ? `${error.message} ${fullMessage(error.cause)}` : '')

const note = (db: Db, postId: string, targetId: string, kind: EventKind, message: string, at: number) =>
  db.insert(events).values({ postId, targetId, kind, message, at })

const freshStart = { attempts: 0, polls: 0, state: null, claimedAt: null, errorCode: null, errorMessage: null }

async function putOnSchedule(db: Db, post: Post, scheduledAt: number, message: string): Promise<void> {
  const now = Date.now()
  await changeUnsent(db, post.id, [
    db.update(posts).set({ status: 'scheduled', scheduledAt, updatedAt: now }).where(eq(posts.id, post.id)),
    db.update(postTargets).set({ ...freshStart, status: 'scheduled', nextRunAt: scheduledAt, updatedAt: now }).where(eq(postTargets.postId, post.id)),
    ...post.targets.map((target) => note(db, post.id, target.id, 'scheduled', message, now)),
  ])
}

postRoutes.get('/posts', async (c) => {
  const db = c.get('db')
  const query = readQuery(c, listPostsSchema)
  const rows = await db
    .select()
    .from(posts)
    .where(
      and(
        query.from !== undefined ? gte(posts.scheduledAt, query.from) : undefined,
        query.to !== undefined ? lt(posts.scheduledAt, query.to) : undefined,
        query.status ? eq(posts.status, query.status) : undefined,
      ),
    )
    .orderBy(query.from !== undefined ? asc(posts.scheduledAt) : desc(posts.updatedAt))
    .limit(query.limit)
  return c.json(await hydratePosts(db, rows))
})

postRoutes.get('/posts/:id', async (c) => c.json(await requirePost(c.get('db'), c.req.param('id'))))

postRoutes.post('/posts', async (c) => {
  const db = c.get('db')
  const input = await readJson(c, savePostSchema)
  await assertReferences(db, input)
  const id = newId()
  const now = Date.now()
  await db.batch([
    db.insert(posts).values({ id, body: input.body, createdAt: now, updatedAt: now }),
    ...input.mediaIds.map((mediaId, position) => db.insert(postMedia).values({ postId: id, mediaId, position })),
    ...input.targets.map((t) => db.insert(postTargets).values({ id: newId(), postId: id, ...t, updatedAt: now })),
  ])
  return c.json(await requirePost(db, id), 201)
})

postRoutes.put('/posts/:id', async (c) => {
  const db = c.get('db')
  const input = await readJson(c, savePostSchema)
  const post = await requirePost(db, c.req.param('id'))
  if (!isEditable(post)) throw alreadySent()
  if (input.baseUpdatedAt !== undefined && input.baseUpdatedAt !== post.updatedAt) {
    throw new HttpError(409, 'stale', 'This post changed somewhere else. Reload it before saving.')
  }
  await assertReferences(db, input)

  const isScheduled = post.status === 'scheduled'
  if (isScheduled) {
    // An edit that could not be published must not replace one that can.
    const mediaRows = await db.select().from(media).where(inList(media.id, input.mediaIds))
    const byId = new Map(mediaRows.map((row) => [row.id, row]))
    await assertPublishable(db, {
      ...post,
      body: input.body,
      media: input.mediaIds.map((id) => toMedia(byId.get(id)!, 0)),
      targets: input.targets.map((t) => ({ ...blankTarget, ...t, id: t.channelId })),
    })
  }

  const now = Date.now()
  const existing = new Map(post.targets.map((t) => [t.channelId, t.id]))
  const picked = new Set(input.targets.map((t) => t.channelId))
  const booking = { status: isScheduled ? ('scheduled' as const) : ('draft' as const), nextRunAt: isScheduled ? post.scheduledAt : null }
  await changeUnsent(db, post.id, [
    db.update(posts).set({ body: input.body, updatedAt: now }).where(eq(posts.id, post.id)),
    db.delete(postMedia).where(eq(postMedia.postId, post.id)),
    ...input.mediaIds.map((mediaId, position) => db.insert(postMedia).values({ postId: post.id, mediaId, position })),
    ...post.targets.filter((t) => !picked.has(t.channelId)).map((t) => db.delete(postTargets).where(eq(postTargets.id, t.id))),
    ...input.targets.flatMap(({ channelId, ...text }) => {
      const id = existing.get(channelId) ?? newId()
      const save = existing.has(channelId)
        ? db.update(postTargets).set({ ...text, ...booking, updatedAt: now }).where(eq(postTargets.id, id))
        : db.insert(postTargets).values({ id, postId: post.id, channelId, ...text, ...booking, updatedAt: now })
      return isScheduled ? [save, note(db, post.id, id, 'scheduled', 'Edited. Still scheduled for the same time.', now)] : [save]
    }),
  ])
  return c.json(await requirePost(db, post.id))
})

const blankTarget = {
  status: 'draft' as const,
  attempts: 0,
  nextRunAt: null,
  externalUrl: null,
  errorCode: null,
  errorMessage: null,
  publishedAt: null,
}

/** Schedules a draft, or moves a post that is already scheduled. */
postRoutes.post('/posts/:id/schedule', async (c) => {
  const db = c.get('db')
  const { scheduledAt } = await readJson(c, scheduleSchema)
  if (scheduledAt < Date.now() - 60_000) throw new HttpError(422, 'in_the_past', 'That time has passed. Pick a later one.')
  const post = await requirePost(db, c.req.param('id'))
  if (!isEditable(post)) throw alreadySent()
  await assertPublishable(db, post)
  await putOnSchedule(db, post, scheduledAt, post.status === 'scheduled' ? 'Moved to a new time.' : 'Scheduled.')
  return c.json(await requirePost(db, post.id))
})

postRoutes.post('/posts/:id/unschedule', async (c) => {
  const db = c.get('db')
  const post = await requirePost(db, c.req.param('id'))
  const now = Date.now()
  await changeUnsent(db, post.id, [
    db.update(posts).set({ status: 'draft', scheduledAt: null, updatedAt: now }).where(eq(posts.id, post.id)),
    db.update(postTargets).set({ status: 'draft', nextRunAt: null, updatedAt: now }).where(eq(postTargets.postId, post.id)),
    ...post.targets.map((target) => note(db, post.id, target.id, 'canceled', 'Taken off the schedule.', now)),
  ])
  return c.json(await requirePost(db, post.id))
})

postRoutes.post('/posts/:id/publish', async (c) => {
  const db = c.get('db')
  const post = await requirePost(db, c.req.param('id'))
  if (!isEditable(post)) throw alreadySent()
  await assertPublishable(db, post)
  const now = Date.now()
  await putOnSchedule(db, post, now, 'Publish now.')
  await dispatchDue(c.env, now, post.id)
  return c.json(await requirePost(db, post.id))
})

postRoutes.post('/posts/:id/duplicate', async (c) => {
  const db = c.get('db')
  const post = await requirePost(db, c.req.param('id'))
  const id = newId()
  const now = Date.now()
  await db.batch([
    db.insert(posts).values({ id, body: post.body, createdAt: now, updatedAt: now }),
    ...post.media.map((m, position) => db.insert(postMedia).values({ postId: id, mediaId: m.id, position })),
    ...post.targets.map((t) =>
      db.insert(postTargets).values({ id: newId(), postId: id, channelId: t.channelId, bodyOverride: t.bodyOverride, options: t.options, updatedAt: now }),
    ),
  ])
  return c.json(await requirePost(db, id), 201)
})

postRoutes.delete('/posts/:id', async (c) => {
  const db = c.get('db')
  const post = await requirePost(db, c.req.param('id'))
  await changeUnsent(db, post.id, [db.delete(posts).where(eq(posts.id, post.id))])
  return c.body(null, 204)
})
