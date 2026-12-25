import { and, asc, count, desc, eq, lt, notExists } from 'drizzle-orm'
import { Hono } from 'hono'
import { completeUploadSchema, startUploadSchema, UPLOAD_MIMES, UPLOAD_PART_BYTES, updateMediaSchema } from '../../shared/contract'
import { SNIFF_BYTES, sniffType } from '../../app/lib/media-type'
import { type Db, getDb, schema } from '../db'
import { type AppEnv, describe, HttpError, log, notFound, readJson } from '../lib/http'
import { newId } from '../lib/ids'
import { toMedia } from '../lib/serialize'

const { media, postMedia } = schema
type MediaRow = typeof media.$inferSelect

const EXTENSIONS: Record<(typeof UPLOAD_MIMES)[number], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
}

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

mediaRoutes.post('/media', async (c) => {
  const input = await readJson(c, startUploadSchema)
  const key = `${newId()}.${EXTENSIONS[input.mime]}`
  // R2 drops an upload that never gets a row by itself after 7 days.
  const upload = await c.env.MEDIA.createMultipartUpload(key, { httpMetadata: { contentType: input.mime } })
  const [row] = await c
    .get('db')
    .insert(media)
    .values({ ...input, id: newId(), key, kind: input.mime.startsWith('image/') ? 'image' : 'video', uploadId: upload.uploadId, createdAt: Date.now() })
    .returning()
  return c.json(toMedia(row!, 0), 201)
})

mediaRoutes.put('/media/:id/parts/:n', async (c) => {
  const row = await requireMedia(c.get('db'), c.req.param('id'))
  if (!row.uploadId) throw new HttpError(409, 'already_uploaded', `${row.filename} has already finished uploading.`)

  const partNumber = Number(c.req.param('n'))
  const expected = partBytes(row.bytes, partNumber)
  const declared = c.req.header('content-length')
  const body = c.req.raw.body
  if (expected === null || !body || (declared !== undefined && Number(declared) !== expected)) {
    throw new HttpError(400, 'bad_part', `Part of ${row.filename} was the wrong size. Add the file again.`)
  }

  try {
    // R2 needs the length up front, and this stream fails if the body turns out longer or shorter.
    const part = await c.env.MEDIA.resumeMultipartUpload(row.key, row.uploadId).uploadPart(partNumber, body.pipeThrough(new FixedLengthStream(expected)))
    return c.json({ partNumber: part.partNumber, etag: part.etag })
  } catch (error) {
    log('warn', 'upload_part_failed', { mediaId: row.id, partNumber, error: describe(error) })
    throw new HttpError(502, 'part_failed', `Part of ${row.filename} did not arrive. Add the file again.`)
  }
})

mediaRoutes.post('/media/:id/complete', async (c) => {
  const db = c.get('db')
  const { parts } = await readJson(c, completeUploadSchema)
  const row = await requireMedia(db, c.req.param('id'))
  // Asked again because the first answer got lost.
  if (row.ready) return c.json(toMedia(row, await countUses(db, row.id)))

  const inOrder = parts.toSorted((a, b) => a.partNumber - b.partNumber)
  const whole = inOrder.length === Math.ceil(row.bytes / UPLOAD_PART_BYTES) && inOrder.every((part, index) => part.partNumber === index + 1)
  if (!whole) throw new HttpError(422, 'missing_parts', `Some of ${row.filename} is missing. Add the file again.`)

  const object = await assemble(c.env, row, inOrder)
  const problem = await findMismatch(c.env, row, object.size)
  if (problem) {
    await removeMedia(c.env, db, row)
    throw new HttpError(422, 'bad_file', problem)
  }

  const [done] = await db.update(media).set({ ready: true, uploadId: null }).where(eq(media.id, row.id)).returning()
  if (!done) {
    // Canceled while R2 was putting the parts together.
    await c.env.MEDIA.delete(row.key)
    throw notFound('That upload')
  }
  return c.json(toMedia(done, await countUses(db, done.id)))
})

mediaRoutes.patch('/media/:id', async (c) => {
  const db = c.get('db')
  const { alt } = await readJson(c, updateMediaSchema)
  const [row] = await db.update(media).set({ alt }).where(eq(media.id, c.req.param('id'))).returning()
  if (!row) throw notFound('That file')
  return c.json(toMedia(row, await countUses(db, row.id)))
})

mediaRoutes.delete('/media/:id', async (c) => {
  const db = c.get('db')
  const row = await requireMedia(db, c.req.param('id'))
  if (!(await removeMedia(c.env, db, row))) {
    const uses = await countUses(db, row.id)
    if (uses > 0) {
      throw new HttpError(
        409,
        'in_use',
        `${row.filename} is in ${uses === 1 ? 'a post' : `${uses} posts`}, so it cannot be deleted. Take it out of any drafts and scheduled posts first. Published posts keep their media.`,
      )
    }
  }
  return c.body(null, 204)
})

/** Removes uploads that were started over a day ago and never finished. Returns how many. */
export async function cleanUpAbandonedUploads(env: Env, now: number): Promise<number> {
  const db = getDb(env)
  const rows = await db
    .select()
    .from(media)
    .where(and(eq(media.ready, false), lt(media.createdAt, now - 86_400_000), unused(db)))
    .orderBy(asc(media.createdAt))
    .limit(50)
  let removed = 0
  for (const row of rows) if (await removeMedia(env, db, row)) removed++
  return removed
}

// ----------------------------------------------------------------- helpers

async function requireMedia(db: Db, id: string): Promise<MediaRow> {
  const [row] = await db.select().from(media).where(eq(media.id, id))
  if (!row) throw notFound('That file')
  return row
}

async function countUses(db: Db, id: string): Promise<number> {
  const [row] = await db.select({ uses: count() }).from(postMedia).where(eq(postMedia.mediaId, id))
  return row?.uses ?? 0
}

const unused = (db: Db) => notExists(db.select({ postId: postMedia.postId }).from(postMedia).where(eq(postMedia.mediaId, media.id)))

/** The exact size part `n` must have, or null when a file this size has no such part. */
function partBytes(total: number, n: number): number | null {
  const start = (n - 1) * UPLOAD_PART_BYTES
  if (!Number.isInteger(n) || n < 1 || start >= total) return null
  return Math.min(UPLOAD_PART_BYTES, total - start)
}

async function assemble(env: Env, row: MediaRow, parts: R2UploadedPart[]): Promise<R2Object> {
  try {
    return await env.MEDIA.resumeMultipartUpload(row.key, row.uploadId!).complete(parts)
  } catch (error) {
    // An earlier try may have got this far and then lost its answer.
    const object = await env.MEDIA.head(row.key)
    if (object) return object
    log('warn', 'upload_not_assembled', { mediaId: row.id, error: describe(error) })
    throw new HttpError(502, 'not_assembled', `${row.filename} could not be put together. Add the file again.`)
  }
}

/** Checks what arrived against what was declared, in words, or null when they agree. */
async function findMismatch(env: Env, row: MediaRow, size: number): Promise<string | null> {
  if (size !== row.bytes) return `${row.filename} did not arrive whole, so it was not kept. Add the file again.`
  const start = await env.MEDIA.get(row.key, { range: { offset: 0, length: Math.min(SNIFF_BYTES, size) } })
  const found = start && sniffType(new Uint8Array(await start.arrayBuffer()))
  if (found === row.mime) return null
  return `${row.filename} is not the kind of file its name says, so it was not kept. Export it again as JPEG, PNG, WebP, MP4 or MOV.`
}

/**
 * Returns false, and changes nothing, when a post uses it. The check and the
 * delete are one statement, so a post saved at the same moment is safe.
 *
 * The row goes first: if R2 then fails, what is left is a file nobody can
 * reach, not a library entry whose file is gone.
 */
async function removeMedia(env: Env, db: Db, row: MediaRow): Promise<boolean> {
  const deleted = await db.delete(media).where(and(eq(media.id, row.id), unused(db))).returning({ id: media.id })
  if (deleted.length === 0) return false
  if (row.uploadId) {
    // Fails when the upload already finished or expired, which is fine: the delete below covers the first.
    await env.MEDIA.resumeMultipartUpload(row.key, row.uploadId).abort().catch(() => {})
  }
  await env.MEDIA.delete(row.key).catch((error: unknown) => log('error', 'media_file_left_behind', { key: row.key, error: describe(error) }))
  return true
}
