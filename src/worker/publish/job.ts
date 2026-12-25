import { and, asc, eq, max } from 'drizzle-orm'
import { type Db, schema } from '../db'
import { describe, log } from '../lib/http'
import { mediaUrl } from '../lib/serialize'
import { PlatformError } from '../platforms/errors'
import type { PublishMedia } from '../platforms/types'
import type { TargetRow } from './claim'

const { channels, events, media, postMedia, posts } = schema

/** Our own storage did not answer. Worth another try, as long as nothing was sent. */
export class StorageError extends Error {}

/** Everything a target needs to be published. */
export async function loadJob(db: Db, target: TargetRow) {
  const [[post], [channel], files, [waiting]] = await db
    .batch([
      db.select({ body: posts.body }).from(posts).where(eq(posts.id, target.postId)),
      db.select().from(channels).where(eq(channels.id, target.channelId)),
      db
        .select({ file: media })
        .from(postMedia)
        .innerJoin(media, eq(media.id, postMedia.mediaId))
        .where(eq(postMedia.postId, target.postId))
        .orderBy(asc(postMedia.position)),
      db
        .select({ since: max(events.at) })
        .from(events)
        .where(and(eq(events.targetId, target.id), eq(events.kind, 'waiting'))),
    ])
    .catch((error) => {
      log('error', 'publish_load_failed', { targetId: target.id, error: describe(error) })
      throw new StorageError('The post could not be read from the database.')
    })
  if (!post || !channel) throw new PlatformError('internal', 'The post or its account was deleted.')
  return {
    channel,
    text: target.bodyOverride ?? post.body,
    files: files.map((row) => row.file),
    /** When this attempt was first told to wait. */
    waitingSince: target.polls > 0 ? (waiting?.since ?? null) : null,
  }
}

export function toPublishMedia(env: Env, file: typeof media.$inferSelect): PublishMedia {
  const open = async (range?: R2Range) => {
    let object: R2ObjectBody | null
    try {
      object = await env.MEDIA.get(file.key, range && { range })
    } catch (error) {
      log('error', 'media_read_failed', { mediaId: file.id, error: describe(error) })
      throw new StorageError(`${file.filename} could not be read from storage.`)
    }
    if (!object) throw new PlatformError('media', `${file.filename} is missing from storage. Upload it again and add it to a new post.`)
    return object
  }

  return {
    kind: file.kind,
    mime: file.mime,
    filename: file.filename,
    bytes: file.bytes,
    width: file.width,
    height: file.height,
    durationMs: file.durationMs,
    alt: file.alt,
    publicUrl: new URL(mediaUrl(file.key), env.PUBLIC_URL).toString(),
    async read(offset, length) {
      const available = Math.min(length, file.bytes - offset)
      if (available <= 0) return new ArrayBuffer(0)
      const object = await open({ offset, length: available })
      return object.arrayBuffer().catch(() => {
        throw new StorageError(`${file.filename} could not be read from storage.`)
      })
    },
    stream: async () => (await open()).body,
  }
}
