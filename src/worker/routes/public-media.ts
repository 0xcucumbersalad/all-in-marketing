import { and, eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { schema } from '../db'
import type { AppContext, AppEnv } from '../lib/http'
import { parseRange } from './range'

const { media } = schema

/** Serves `/m/:key` to anyone with the link, because Meta downloads media from here. No sign-in. Also answers HEAD. */
export const publicMediaRoutes = new Hono<AppEnv>()

publicMediaRoutes.get('/m/:key', async (c) => {
  const key = c.req.param('key')
  const [row] = await c
    .get('db')
    .select({ mime: media.mime, bytes: media.bytes, createdAt: media.createdAt })
    .from(media)
    .where(and(eq(media.key, key), eq(media.ready, true)))
  if (!row) return missing(c)

  // A key is random and its file never changes, so the key itself identifies the content.
  const etag = `"${key}"`
  const modified = new Date(row.createdAt).toUTCString()
  const headers = new Headers({
    'Content-Type': row.mime,
    ETag: etag,
    'Last-Modified': modified,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    // If a browser ever treats a file as a page, it can show itself and do nothing else. Scripts are off
    // twice over. Without `allow-same-origin`, a video opened by its link may not load itself.
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox allow-same-origin",
  })
  if (isUnchanged(c, etag, modified)) return new Response(null, { status: 304, headers })

  if (c.req.method === 'HEAD') {
    headers.set('Content-Length', String(row.bytes))
    return new Response(null, { headers })
  }

  const ifRange = c.req.header('if-range')
  const range = ifRange === undefined || ifRange === etag || ifRange === modified ? parseRange(c.req.header('range'), row.bytes) : null
  if (range === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${row.bytes}`)
    return new Response(null, { status: 416, headers })
  }

  const { start, end } = range ?? { start: 0, end: row.bytes - 1 }
  const length = end - start + 1
  const object = await c.env.MEDIA.get(key, range ? { range: { offset: start, length } } : undefined)
  if (!object) return missing(c)
  headers.set('Content-Length', String(length))
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${row.bytes}`)
  return new Response(object.body, { status: range ? 206 : 200, headers })
})

const missing = (c: AppContext) => c.text('There is no file at this address.', 404, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })

/** `If-None-Match` wins over `If-Modified-Since` when both are sent. */
function isUnchanged(c: AppContext, etag: string, modified: string): boolean {
  const known = c.req.header('if-none-match')
  if (known !== undefined) {
    return known.trim() === '*' || known.split(',').some((value) => value.trim().replace(/^W\//, '') === etag)
  }
  const since = Date.parse(c.req.header('if-modified-since') ?? '')
  return since >= Date.parse(modified)
}
