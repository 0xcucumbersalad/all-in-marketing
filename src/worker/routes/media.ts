import { count, desc, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { schema } from '../db'
import type { AppEnv } from '../lib/http'
import { toMedia } from '../lib/serialize'

const { media, postMedia } = schema

export const mediaRoutes = new Hono<AppEnv>()

mediaRoutes.get('/media', async (c) => {
  const rows = await c
    .get('db')
    .select({ row: media, uses: count(postMedia.postId) })
    .from(media)
    .leftJoin(postMedia, eq(postMedia.mediaId, media.id))
    .where(eq(media.ready, true))
    .groupBy(media.id)
    .orderBy(desc(media.createdAt), desc(media.id))
  return c.json(rows.map(({ row, uses }) => toMedia(row, uses)))
})
