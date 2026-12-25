import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  type ActivityItem,
  type ActivityPage,
  activityQuerySchema,
  type DemoFeedItem,
  type PostTarget,
  resolveTargetSchema,
  retryTargetSchema,
} from '../../shared/contract'
import { type Db, inList, schema } from '../db'
import { type AppEnv, describe, HttpError, log, notFound, readJson, readQuery } from '../lib/http'
import { assertPublishable, findPost } from '../lib/posts'
import { mediaUrl, toTarget } from '../lib/serialize'
import { dispatchDue } from '../publish/dispatch'
import { rollupPost } from '../publish/rollup'

const { channels, demoFeed, events, media, postMedia, posts, postTargets } = schema

type TargetRow = typeof postTargets.$inferSelect
type View = z.infer<typeof activityQuerySchema>['view']

export const activityRoutes = new Hono<AppEnv>()

const EXCERPT = 500
const FEED_LIMIT = 200

const channelColumns = {
  id: channels.id,
  externalId: channels.externalId,
  platform: channels.platform,
  handle: channels.handle,
  displayName: channels.displayName,
  avatarUrl: channels.avatarUrl,
  isDemo: channels.isDemo,
  status: channels.status,
}

// ---------------------------------------------------------------- the log

const needsAttention = sql`${postTargets.status} IN ('failed', 'unknown')`

/** A target that is due but not picked up yet is in progress too: it goes out within the minute. */
const inProgress = (now: number) =>
  sql`(${postTargets.status} IN ('queued', 'publishing', 'waiting') OR (${postTargets.status} = 'scheduled' AND ${postTargets.nextRunAt} <= ${now}))`

function inView(view: View, now: number): SQL {
  if (view === 'attention') return needsAttention
  if (view === 'in_flight') return inProgress(now)
  // Most rows are published, so walk the newest-first index until the page is
  // full. The plus stops SQLite from reading and sorting every published row.
  if (view === 'published') return sql`+${postTargets.status} = 'published'`
  return sql`${postTargets.status} <> 'draft'`
}

/**
 * The last row seen, as `updatedAt.id`. The id separates rows that changed in
 * the same millisecond. `updatedAt` only grows, so a row that changes while
 * someone pages moves to the top and is never listed twice.
 */
const cursorOf = (row: TargetRow) => `${row.updatedAt}.${row.id}`

function olderThan(cursor: string): SQL {
  const [, at, id] = /^(\d{1,15})\.(.+)$/.exec(cursor) ?? []
  if (!at || !id) throw new HttpError(422, 'invalid', 'That page of the log does not exist. Reload to start from the top.')
  return sql`${postTargets.updatedAt} <= ${Number(at)} AND (${postTargets.updatedAt} < ${Number(at)} OR ${postTargets.id} < ${id})`
}

function excerpt(text: string): string {
  if (text.length <= EXCERPT) return text
  // Never end on half of a surrogate pair.
  return `${text.slice(0, EXCERPT).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`
}

async function toItems(db: Db, rows: TargetRow[]): Promise<ActivityItem[]> {
  if (rows.length === 0) return []
  const postIds = rows.map((row) => row.postId)
  const [postRows, channelRows, mediaRows, eventRows] = await db.batch([
    db
      .select({ id: posts.id, scheduledAt: posts.scheduledAt, body: sql<string>`substr(${posts.body}, 1, ${EXCERPT + 1})`.as('body') })
      .from(posts)
      .where(inList(posts.id, postIds)),
    db.select(channelColumns).from(channels).where(inList(channels.id, rows.map((row) => row.channelId))),
    db
      .select({ postId: postMedia.postId, key: media.key, kind: media.kind })
      .from(postMedia)
      .innerJoin(media, eq(media.id, postMedia.mediaId))
      .where(inList(postMedia.postId, postIds))
      .orderBy(asc(postMedia.position)),
    db.select().from(events).where(inList(events.targetId, rows.map((row) => row.id))).orderBy(asc(events.at), asc(events.id)),
  ])

  const postById = new Map(postRows.map((row) => [row.id, row]))
  const channelById = new Map(channelRows.map((row) => [row.id, row]))
  const mediaByPost = Map.groupBy(mediaRows, (row) => row.postId)
  const eventsByTarget = Map.groupBy(eventRows, (row) => row.targetId)

  return rows.flatMap((row) => {
    const post = postById.get(row.postId)
    const channel = channelById.get(row.channelId)
    // Deleted since the page was read.
    if (!post || !channel) return []
    const attached = mediaByPost.get(row.postId) ?? []
    const image = attached.find((item) => item.kind === 'image')
    return {
      target: toTarget(row),
      channel,
      post: {
        id: post.id,
        text: excerpt(row.bodyOverride ?? post.body),
        scheduledAt: post.scheduledAt,
        thumbnailUrl: image ? mediaUrl(image.key) : null,
        mediaCount: attached.length,
      },
      events: (eventsByTarget.get(row.id) ?? []).map(({ id, kind, message, at }) => ({ id, kind, message, at })),
      updatedAt: row.updatedAt,
    }
  })
}

activityRoutes.get('/activity', async (c) => {
  const db = c.get('db')
  const { view, channelId, cursor, limit } = readQuery(c, activityQuerySchema)
  const now = Date.now()
  const inChannel = channelId ? eq(postTargets.channelId, channelId) : undefined
  // The app asks for the counts every 30 seconds, so they read only the few
  // rows that are counted, straight from the status index.
  const [rows, [counts]] = await db.batch([
    db
      .select()
      .from(postTargets)
      .where(and(inView(view, now), inChannel, cursor ? olderThan(cursor) : undefined))
      .orderBy(desc(postTargets.updatedAt), desc(postTargets.id))
      .limit(limit + 1),
    db
      .select({
        attention: sql<number>`COALESCE(SUM(${needsAttention}), 0)`.as('attention'),
        inFlight: sql<number>`COALESCE(SUM(NOT ${needsAttention}), 0)`.as('in_flight'),
      })
      .from(postTargets)
      .where(and(sql`(${needsAttention} OR ${inProgress(now)})`, inChannel)),
  ])
  const page = rows.slice(0, limit)
  return c.json<ActivityPage>({
    items: await toItems(db, page),
    nextCursor: rows.length > limit ? cursorOf(page.at(-1)!) : null,
    counts: counts ?? { attention: 0, inFlight: 0 },
  })
})

// -------------------------------------------------------- fixing a target

async function requireTarget(db: Db, id: string): Promise<TargetRow> {
  const [row] = await db.select().from(postTargets).where(eq(postTargets.id, id))
  if (!row) throw notFound('That post')
  return row
}

const readTarget = async (db: Db, id: string): Promise<PostTarget> => toTarget(await requireTarget(db, id))

const refusals: Record<Exclude<TargetRow['status'], 'failed'>, string> = {
  unknown: 'This may already be live. Look at the account and say whether it is there first.',
  published: 'This is already published.',
  draft: 'This is not scheduled yet.',
  scheduled: 'This is already on its way.',
  queued: 'This is already on its way.',
  publishing: 'This is already on its way.',
  waiting: 'This is already on its way.',
}

function assertFailed({ status }: TargetRow) {
  if (status !== 'failed') throw new HttpError(409, 'not_failed', refusals[status])
}

activityRoutes.post('/targets/:id/retry', async (c) => {
  const db = c.get('db')
  const input = await readJson(c, retryTargetSchema)
  const target = await requireTarget(db, c.req.param('id'))
  assertFailed(target)

  const post = await findPost(db, target.postId)
  if (!post) throw notFound('That post')
  const bodyOverride = input.bodyOverride === undefined ? target.bodyOverride : input.bodyOverride
  const targets = post.targets.map((t) => (t.id === target.id ? { ...t, bodyOverride } : t))
  await assertPublishable(db, { ...post, targets }, [target.id])

  const now = Date.now()
  const [claimed] = await db
    .update(postTargets)
    .set({
      bodyOverride,
      status: 'scheduled',
      attempts: 0,
      polls: 0,
      claimedAt: null,
      nextRunAt: now,
      // Forgetting how far the last attempt got is right only because `failed`
      // guarantees that nothing went public. Never do this from another status.
      state: null,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    })
    .where(and(eq(postTargets.id, target.id), eq(postTargets.status, 'failed')))
    .returning()
  if (!claimed) throw new HttpError(409, 'not_failed', refusals.scheduled)

  const changed = bodyOverride !== target.bodyOverride
  await db.batch([
    db.insert(events).values({
      postId: post.id,
      targetId: target.id,
      kind: 'retrying',
      message: changed ? 'You changed the text and sent it again.' : 'You sent it again.',
      at: now,
    }),
    rollupPost(db, post.id),
  ])

  try {
    await dispatchDue(c.env, now, post.id)
  } catch (error) {
    // The retry is on record and due, so the next run of the schedule sends it.
    log('error', 'retry_dispatch_failed', { targetId: target.id, error: describe(error) })
  }
  return c.json<PostTarget>(await readTarget(db, target.id))
})

activityRoutes.post('/targets/:id/resolve', async (c) => {
  const db = c.get('db')
  const input = await readJson(c, resolveTargetSchema)
  const target = await requireTarget(db, c.req.param('id'))
  const now = Date.now()
  const found = input.outcome === 'published'

  const [resolved] = await db
    .update(postTargets)
    .set({
      claimedAt: null,
      nextRunAt: null,
      updatedAt: now,
      ...(found
        ? {
            status: 'published' as const,
            externalUrl: input.url ?? target.externalUrl,
            errorCode: null,
            errorMessage: null,
            // It went out when the connection dropped, not when someone confirmed it.
            publishedAt: target.updatedAt,
          }
        : {
            status: 'failed' as const,
            errorCode: 'not_published',
            errorMessage: 'You checked, and it was not posted. It is safe to try again.',
          }),
    })
    .where(and(eq(postTargets.id, target.id), eq(postTargets.status, 'unknown')))
    .returning()
  if (!resolved) throw new HttpError(409, 'already_resolved', 'This has already been settled.')

  await db.batch([
    db.insert(events).values({
      postId: target.postId,
      targetId: target.id,
      kind: 'resolved',
      message: found ? 'You found it on the account.' : 'You checked, and it was not on the account.',
      at: now,
    }),
    rollupPost(db, target.postId),
  ])
  return c.json<PostTarget>(toTarget(resolved))
})

// -------------------------------------------------------------- demo feed

const demoFeedQuerySchema = z.object({ channelId: z.string().min(1).max(64).optional() })

activityRoutes.get('/demo-feed', async (c) => {
  const { channelId } = readQuery(c, demoFeedQuerySchema)
  const rows = await c
    .get('db')
    .select({ item: demoFeed, channel: channelColumns })
    .from(demoFeed)
    .innerJoin(channels, eq(channels.id, demoFeed.channelId))
    .where(channelId ? eq(demoFeed.channelId, channelId) : undefined)
    .orderBy(desc(demoFeed.at), desc(demoFeed.id))
    .limit(FEED_LIMIT)
  return c.json<DemoFeedItem[]>(
    rows.map(({ item, channel }) => ({ id: item.id, channel, body: item.body, mediaUrls: item.mediaKeys.map(mediaUrl), at: item.at })),
  )
})
