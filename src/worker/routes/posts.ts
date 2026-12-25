import { and, asc, desc, eq, gte, lt } from 'drizzle-orm'
import { Hono } from 'hono'
import { listPostsSchema, type Post, savePostSchema, type SavePostInput, scheduleSchema } from '../../shared/contract'
import { type Db, inList, schema } from '../db'
import { type AppEnv, HttpError, notFound, readJson, readQuery } from '../lib/http'
import { newId } from '../lib/ids'
import { assertPublishable, findPost, hydratePosts } from '../lib/posts'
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

/**
 * Takes a post back from the schedule so it can be changed. Only `scheduled`
 * targets move, the same condition the dispatcher claims on, so a post is
 * either edited or sent, never both.
 */
async function pullBack(db: Db, post: Post): Promise<void> {
  if (post.status !== 'draft' && post.status !== 'scheduled') {
    throw new HttpError(409, 'already_sent', 'This post has already started publishing, so it cannot be changed.')
  }
  if (post.status === 'draft') return
  const now = Date.now()
  await db
    .update(postTargets)
    .set({ status: 'draft', nextRunAt: null, updatedAt: now })
    .where(and(eq(postTargets.postId, post.id), eq(postTargets.status, 'scheduled')))
  const rows = await db.select({ status: postTargets.status }).from(postTargets).where(eq(postTargets.postId, post.id))
  if (rows.some((row) => row.status !== 'draft')) {
    throw new HttpError(409, 'already_sent', 'This post started publishing a moment ago, so it cannot be changed.')
  }
  await db.update(posts).set({ status: 'draft', updatedAt: now }).where(eq(posts.id, post.id))
}

async function putOnSchedule(db: Db, post: Post, scheduledAt: number, message: string): Promise<void> {
  const now = Date.now()
  await db.batch([
    db.update(posts).set({ status: 'scheduled', scheduledAt, updatedAt: now }).where(eq(posts.id, post.id)),
    db
      .update(postTargets)
      .set({ status: 'scheduled', nextRunAt: scheduledAt, attempts: 0, polls: 0, state: null, errorCode: null, errorMessage: null, updatedAt: now })
      .where(and(eq(postTargets.postId, post.id), eq(postTargets.status, 'draft'))),
    ...post.targets.map((target) =>
      db.insert(events).values({ postId: post.id, targetId: target.id, kind: 'scheduled', message, at: now }),
    ),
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
  if (input.baseUpdatedAt !== undefined && input.baseUpdatedAt !== post.updatedAt) {
    throw new HttpError(409, 'stale', 'This post changed somewhere else. Reload it before saving.')
  }
  await assertReferences(db, input)

  if (post.status === 'scheduled') {
    // Check the edit before touching the schedule, so a bad edit leaves the old version booked.
    const mediaRows = await db.select().from(media).where(inList(media.id, input.mediaIds))
    const byId = new Map(mediaRows.map((row) => [row.id, row]))
    await assertPublishable(db, {
      ...post,
      body: input.body,
      media: input.mediaIds.map((id) => ({ ...byId.get(id)!, url: '', usedIn: 0 })),
      targets: input.targets.map((t) => ({ ...blankTarget, ...t, id: t.channelId })),
    })
  }

  await pullBack(db, post)

  const now = Date.now()
  const existing = new Map(post.targets.map((t) => [t.channelId, t]))
  const keep = new Set(input.targets.map((t) => t.channelId))
  await db.batch([
    db.update(posts).set({ body: input.body, updatedAt: now }).where(eq(posts.id, post.id)),
    db.delete(postMedia).where(eq(postMedia.postId, post.id)),
    ...input.mediaIds.map((mediaId, position) => db.insert(postMedia).values({ postId: post.id, mediaId, position })),
    ...post.targets.filter((t) => !keep.has(t.channelId)).map((t) => db.delete(postTargets).where(eq(postTargets.id, t.id))),
    ...input.targets.map((t) => {
      const current = existing.get(t.channelId)
      return current
        ? db.update(postTargets).set({ bodyOverride: t.bodyOverride, options: t.options, updatedAt: now }).where(eq(postTargets.id, current.id))
        : db.insert(postTargets).values({ id: newId(), postId: post.id, ...t, updatedAt: now })
    }),
  ])

  if (post.status === 'scheduled' && post.scheduledAt) {
    await putOnSchedule(db, await requirePost(db, post.id), post.scheduledAt, 'Edited. Still scheduled for the same time.')
  }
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
  await assertPublishable(db, post)
  await pullBack(db, post)
  await putOnSchedule(db, post, scheduledAt, post.status === 'scheduled' ? 'Moved to a new time.' : 'Scheduled.')
  return c.json(await requirePost(db, post.id))
})

postRoutes.post('/posts/:id/unschedule', async (c) => {
  const db = c.get('db')
  const post = await requirePost(db, c.req.param('id'))
  await pullBack(db, post)
  const now = Date.now()
  await db.batch([
    db.update(posts).set({ scheduledAt: null, updatedAt: now }).where(eq(posts.id, post.id)),
    ...post.targets.map((target) =>
      db.insert(events).values({ postId: post.id, targetId: target.id, kind: 'canceled', message: 'Taken off the schedule.', at: now }),
    ),
  ])
  return c.json(await requirePost(db, post.id))
})

postRoutes.post('/posts/:id/publish', async (c) => {
  const db = c.get('db')
  const post = await requirePost(db, c.req.param('id'))
  await assertPublishable(db, post)
  await pullBack(db, post)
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
  await pullBack(db, post)
  await db.delete(posts).where(eq(posts.id, post.id))
  return c.body(null, 204)
})
