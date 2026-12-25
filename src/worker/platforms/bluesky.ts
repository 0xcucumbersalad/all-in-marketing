import { z } from 'zod'
import {
  accessExpiresAt,
  type BlueskyCredentials,
  explain,
  sessionSchema,
  toCredentials,
  uploadBlob,
  xrpc,
  XrpcError,
} from './bluesky-api'
import { readLinkPreview } from './bluesky-card'
import { findFacets, findLinks } from './bluesky-text'
import { prepareVideo, type VideoState } from './bluesky-video'
import { PlatformError } from './errors'
import type { PlatformAdapter, PublishJob, PublishMedia, PublishResult } from './types'

const POSTS = 'app.bsky.feed.post'

type Job = PublishJob<BlueskyCredentials>

/**
 * `rkey` is the post's own id, chosen by us and saved before the post is sent.
 * It is what makes a resend safe: we can look up whether the first one arrived,
 * and Bluesky refuses a second post under the same id.
 */
interface State {
  rkey?: string
  /** `file` says which video this is about, in case the post was edited since. */
  video?: VideoState & { file: string }
}

export const bluesky: PlatformAdapter<BlueskyCredentials> = {
  platform: 'bluesky',
  mayHaveSent: (state) => Boolean(state.rkey),
  // Access tokens last two hours. Half an hour leaves room for a long video.
  refreshWithinMs: 30 * 60_000,

  async publish(job) {
    const state: State = { ...job.state }
    try {
      return await publish(job, state)
    } catch (error) {
      if (!(error instanceof XrpcError)) throw error
      // The converted video is gone from the account's server, so convert it again next time.
      if (error.code === 'BlobNotFound' && state.rkey) await job.saveState({ rkey: state.rkey })
      throw explain(error)
    }
  },

  async refresh({ fetch, credentials }) {
    const session = await xrpc({
      fetch,
      host: credentials.service,
      method: 'com.atproto.server.refreshSession',
      verb: 'POST',
      token: credentials.refreshJwt,
      answer: sessionSchema,
    }).catch((error: unknown) => {
      throw error instanceof XrpcError ? explainRefresh(error) : error
    })
    if (session.did !== credentials.did) throw new PlatformError('auth', 'Bluesky answered for a different account. Reconnect this one with an app password.')
    return {
      credentials: toCredentials(session, credentials.service, credentials.pds),
      tokenExpiresAt: accessExpiresAt(session.accessJwt),
    }
  },
}

/** Here an expired token is the refresh token, so only a person can fix it. */
function explainRefresh(error: XrpcError): PlatformError {
  if (error.code !== 'ExpiredToken') return explain(error, 'the sign-in')
  return new PlatformError(
    'auth',
    'The Bluesky sign-in for this account has ended. That happens when its app password is deleted, or after 90 days without use. Reconnect it with a new app password.',
  )
}

async function publish(job: Job, state: State): Promise<PublishResult> {
  if (state.rkey && (await isPublished(job, state.rkey))) return published(job, state.rkey)

  const text = job.text.trimEnd()
  const video = job.media.find((item) => item.kind === 'video')
  let embed: Embed | null
  if (video) {
    const file = video.publicUrl
    const result = await prepareVideo(job, video, state.video?.file === file ? state.video : {}, async (next) => {
      state.video = { ...next, file }
      await job.saveState({ ...state })
    })
    if (!result.ready) {
      return { kind: 'pending', state: { ...state, video: { ...result.state, file } }, retryInSeconds: result.retryInSeconds, message: result.message }
    }
    embed = { $type: 'app.bsky.embed.video', video: result.blob, ...(video.alt && { alt: video.alt }), ...aspectRatio(video) }
  } else {
    embed = job.media.length > 0 ? await embedImages(job) : await embedLinkCard(job, text)
  }

  const langs = languages(job.options.blueskyLanguage)
  const facets = await findFacets(text, (handle) => resolveHandle(job, handle))
  state.rkey ??= newRecordKey(Date.now())
  await job.saveState({ ...state })

  return createPost(job, state.rkey, {
    $type: POSTS,
    text,
    createdAt: new Date().toISOString(),
    ...(facets.length > 0 && { facets }),
    ...(langs.length > 0 && { langs }),
    ...(embed && { embed }),
  })
}

// ------------------------------------------------------------- sending once

async function createPost(job: Job, rkey: string, record: Record<string, unknown>): Promise<PublishResult> {
  try {
    await xrpc({
      fetch: job.fetch,
      host: job.credentials.pds,
      method: 'com.atproto.repo.createRecord',
      verb: 'POST',
      token: job.credentials.accessJwt,
      json: { repo: job.credentials.did, collection: POSTS, rkey, record },
      publishes: true,
      answer: z.unknown(),
    })
  } catch (error) {
    if (!(error instanceof PlatformError) || error.delivered !== 'maybe') throw error
    if (await isPublished(job, rkey).catch(() => false)) return published(job, rkey)
    throw uncertain(error)
  }
  return published(job, rkey)
}

/** Whether the post went out on an earlier run. If Bluesky does not say, the answer is still `maybe`. */
async function isPublished(job: Job, rkey: string): Promise<boolean> {
  try {
    await xrpc({
      fetch: job.fetch,
      host: job.credentials.pds,
      method: 'com.atproto.repo.getRecord',
      verb: 'GET',
      params: { repo: job.credentials.did, collection: POSTS, rkey },
      answer: z.object({ uri: z.string() }),
    })
    return true
  } catch (error) {
    // Older servers give this refusal no name of its own.
    if (error instanceof XrpcError && (error.code === 'RecordNotFound' || /^could not locate record/i.test(error.message))) return false
    throw uncertain(error)
  }
}

/** Retryable as well as `maybe`: with the saved state, trying again checks first and cannot post twice. */
function uncertain(cause: unknown): PlatformError {
  return new PlatformError('connection_lost', 'Bluesky did not confirm whether the post went out. It may be live. Trying again checks first, so it will not post twice.', {
    delivered: 'maybe',
    retryable: true,
    retryAfterSeconds: cause instanceof PlatformError ? cause.retryAfterSeconds : undefined,
  })
}

const published = ({ credentials: { did } }: Job, rkey: string): PublishResult => ({
  kind: 'published',
  externalId: `at://${did}/${POSTS}/${rkey}`,
  url: `https://bsky.app/profile/${did}/post/${rkey}`,
})

const S32 = '234567abcdefghijklmnopqrstuvwxyz'

/** A TID: 53 bits of microseconds and 10 random bits, in 13 sortable characters. https://atproto.com/specs/tid */
export function newRecordKey(now: number): string {
  const [micros, clock] = crypto.getRandomValues(new Uint16Array(2))
  let value = (BigInt(now * 1000 + (micros! % 1000)) << 10n) | BigInt(clock! % 1024)
  let key = ''
  for (let i = 0; i < 13; i++, value >>= 5n) key = S32[Number(value & 31n)] + key
  return key
}

// ------------------------------------------------------------ building a post

type Embed = { $type: `app.bsky.embed.${string}` } & Record<string, unknown>

async function embedImages(job: Job): Promise<Embed> {
  const images = await Promise.all(
    job.media.map(async (item) => {
      const file = { bytes: await item.read(0, item.bytes), mime: item.mime }
      const image = await uploadBlob(job.fetch, job.credentials, file).catch((error: unknown) => {
        throw error instanceof XrpcError ? explain(error, item.filename) : error
      })
      return { image, alt: item.alt, ...aspectRatio(item) }
    }),
  )
  return { $type: 'app.bsky.embed.images', images }
}

const aspectRatio = ({ width, height }: PublishMedia) => (width && height ? { aspectRatio: { width, height } } : {})

/** A post without its card is better than no post, so nothing here can fail it. */
async function embedLinkCard(job: Job, text: string): Promise<Embed | null> {
  const uri = findLinks(text)[0]?.value
  const preview = uri ? await readLinkPreview(job.fetch, uri) : null
  if (!preview) return null
  const { title, description } = preview
  const thumb = preview.thumb ? await uploadBlob(job.fetch, job.credentials, preview.thumb).catch(() => null) : null
  return { $type: 'app.bsky.embed.external', external: { uri, title, description, ...(thumb && { thumb }) } }
}

/** Null when nobody has the handle. A lookup that breaks twice counts as that too, so it cannot hold up the post. */
async function resolveHandle(job: Job, handle: string): Promise<string | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { did } = await xrpc({
        fetch: job.fetch,
        host: job.credentials.pds,
        method: 'com.atproto.identity.resolveHandle',
        verb: 'GET',
        params: { handle },
        timeoutMs: 8_000,
        answer: z.object({ did: z.string().startsWith('did:') }),
      })
      return did
    } catch (error) {
      if (error instanceof XrpcError) return null
    }
  }
  return null
}

function languages(tag: string | undefined): string[] {
  try {
    return Intl.getCanonicalLocales(tag)
  } catch {
    return []
  }
}
