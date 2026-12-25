import { Hono } from 'hono'
import type { AppEnv } from '../lib/http'

/** Serves `/m/:key` to anyone with the link, because Meta downloads media from here. No sign-in. */
export const publicMediaRoutes = new Hono<AppEnv>()

publicMediaRoutes.get('/m/:key', async (c) => {
  const object = await c.env.MEDIA.get(c.req.param('key'))
  if (!object) return c.text('Not found', 404)
  return new Response(object.body, {
    headers: { 'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' },
  })
})
