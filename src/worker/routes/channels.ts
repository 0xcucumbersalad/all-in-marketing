import { asc, ne } from 'drizzle-orm'
import { Hono } from 'hono'
import { schema } from '../db'
import type { AppEnv } from '../lib/http'
import { toChannel } from '../lib/serialize'

const { channels } = schema

export const channelRoutes = new Hono<AppEnv>()

channelRoutes.get('/channels', async (c) => {
  const rows = await c
    .get('db')
    .select()
    .from(channels)
    .where(ne(channels.status, 'disconnected'))
    .orderBy(asc(channels.platform), asc(channels.displayName))
  return c.json(rows.map(toChannel))
})
