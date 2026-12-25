import { z } from 'zod'
import { findUrls } from '../../shared/text'
import { PlatformError } from './errors'
import { bearer, callThreads, dailyLimitError, requestLongLivedToken, THREADS_GRAPH, type ThreadsCredentials } from './threads-api'
import type { PlatformAdapter, PublishJob, PublishMedia, PublishResult } from './types'

// Threads posts in steps: create a container, wait until Threads has downloaded
// and processed what is in it, then publish it. A carousel is a container of
// containers. Containers that are never published expire after 24 hours.
// https://developers.facebook.com/documentation/threads/posts

type Job = PublishJob<ThreadsCredentials>

const stateSchema = z.object({
  /** Carousel items created so far, in order. */
  items: z.array(z.string()).default([]),
  /** The container that becomes the post. */
  container: z.string().optional(),
  /** Set before `threads_publish` is called: from here on the post may be live. */
  sent: z.boolean().default(false),
  /** How often we have looked and found Threads still working. */
  checks: z.number().default(0),
})
type State = z.output<typeof stateSchema>

// Meta suggests waiting 30 seconds, then asking once a minute for up to 5
// minutes. We allow longer, because a 1 GB video can take more than that and
// giving up early would fail a post that was about to work.
const FIRST_CHECK_SECONDS = 30
const NEXT_CHECK_SECONDS = 60
const MAX_CHECKS = 20

const MAX_ALT_CHARS = 1000

export const threads: PlatformAdapter<ThreadsCredentials> = {
  platform: 'threads',
  mayHaveSent: (state) => Boolean(state.sent),

  async publish(job) {
    const state = stateSchema.parse(job.state ?? {})
    if (state.container) return state.sent ? settle(job, state, state.container) : advance(job, state, state.container)

    requireReachableMedia(job)
    if (state.items.length === 0) await requireQuota(job)
    if (job.media.length < 2) return createPost(job, state)
    return state.items.length < job.media.length ? createItems(job, state) : createCarousel(job, state)
  },

  // A token lasts 60 days and can be renewed once it is a day old, so starting
  // 10 days early leaves many chances before it runs out.
  refreshWithinMs: 10 * 86_400_000,
  refresh: ({ fetch, credentials }) =>
    requestLongLivedToken(fetch, 'refresh_access_token', { grant_type: 'th_refresh_token', access_token: credentials.accessToken }),
}

// -------------------------------------------------------------- containers

async function createPost(job: Job, state: State): Promise<PublishResult> {
  const [item] = job.media
  const container = await createContainer(job, { ...(item ? mediaFields(item) : linkFields(job.text)), ...postFields(job) })
  // Text needs no processing, so it is usually ready at once.
  return item ? wait({ ...state, container }) : advance(job, { ...state, container }, container)
}

async function createItems(job: Job, state: State): Promise<PublishResult> {
  const items = [...state.items]
  for (const item of job.media.slice(items.length)) {
    items.push(await createContainer(job, { ...mediaFields(item), is_carousel_item: 'true' }))
    await job.saveState({ ...state, items })
  }
  return wait({ ...state, items })
}

async function createCarousel(job: Job, state: State): Promise<PublishResult> {
  for (const [index, id] of state.items.entries()) {
    const check = await checkContainer(job, id)
    if (check.status === 'IN_PROGRESS') return wait(state)
    await requireUsable(job, check, job.media[index]?.filename)
  }
  const container = await createContainer(job, { media_type: 'CAROUSEL', children: state.items.join(','), ...postFields(job) })
  return advance(job, { ...state, container, checks: 0 }, container)
}

const idSchema = z.object({ id: z.string().min(1) })

async function createContainer(job: Job, fields: Record<string, string>): Promise<string> {
  const { id } = await callThreads(job.fetch, userUrl(job, 'threads'), post(job, fields), idSchema)
  return id
}

function postFields({ text, options }: Job): Record<string, string> {
  return {
    ...(text.trim() && { text }),
    ...(options.threadsReplyControl && { reply_control: options.threadsReplyControl }),
  }
}

/** Only a post without media can carry a link preview. */
function linkFields(text: string): Record<string, string> {
  const link = findUrls(text).find(({ value }) => URL.canParse(value))
  return { media_type: 'TEXT', ...(link && { link_attachment: link.value }) }
}

function mediaFields({ kind, publicUrl, alt }: PublishMedia): Record<string, string> {
  const altText = [...alt.trim()].slice(0, MAX_ALT_CHARS).join('')
  return {
    ...(kind === 'image' ? { media_type: 'IMAGE', image_url: publicUrl } : { media_type: 'VIDEO', video_url: publicUrl }),
    ...(altText && { alt_text: altText }),
  }
}

// ------------------------------------------------------------------ status

const containerSchema = z.object({ status: z.string(), error_message: z.string().nullish() })
type ContainerCheck = z.output<typeof containerSchema>

/** A check that fails for a passing reason tells us nothing, so it counts as "ask again later". */
async function checkContainer(job: Job, id: string): Promise<ContainerCheck> {
  try {
    const url = `${THREADS_GRAPH}/v1.0/${id}?fields=status,error_message`
    return await callThreads(job.fetch, url, { headers: bearer(job.credentials.accessToken) }, containerSchema)
  } catch (error) {
    if (error instanceof PlatformError && error.retryable) return { status: 'IN_PROGRESS' }
    throw error
  }
}

/** Moves a finished container on to being a post. */
async function advance(job: Job, state: State, container: string): Promise<PublishResult> {
  return act(job, state, container, await checkContainer(job, container))
}

/**
 * An earlier run asked Threads to publish and stopped before it wrote down the
 * answer. Nothing is sent again until Threads says what became of it.
 */
async function settle(job: Job, state: State, container: string): Promise<PublishResult> {
  const check = await checkContainer(job, container).catch((error: unknown) => {
    if (!(error instanceof PlatformError)) throw error
    throw new PlatformError(error.code, `${error.message} This post may already be live.`, { delivered: 'maybe' })
  })
  return act(job, state, container, check)
}

async function act(job: Job, state: State, container: string, check: ContainerCheck): Promise<PublishResult> {
  if (check.status === 'PUBLISHED') {
    const id = await publishedId(job, container)
    return id ? finish(job, id) : wait({ ...state, container, sent: true })
  }
  if (check.status === 'FINISHED') return send(job, state, container)
  await requireUsable(job, check, job.media.length === 1 ? job.media[0]?.filename : undefined)
  return wait({ ...state, container })
}

function wait(state: State): PublishResult {
  if (state.checks >= MAX_CHECKS) {
    throw state.sent
      ? new PlatformError('connection_lost', 'Threads has not said whether this post went out. It may be live.', { delivered: 'maybe' })
      : new PlatformError('media', `Threads was still processing this after ${MAX_CHECKS} minutes, so nothing was posted. Retry, or use a smaller file.`)
  }
  return {
    kind: 'pending',
    state: { ...state, checks: state.checks + 1 },
    retryInSeconds: state.checks === 0 ? FIRST_CHECK_SECONDS : NEXT_CHECK_SECONDS,
    message: 'Threads is preparing the post.',
  }
}

// https://developers.facebook.com/documentation/threads/troubleshooting ("ASPEC" is how Threads spells it)
const PROCESSING_ERRORS: Record<string, string> = {
  FAILED_DOWNLOADING_VIDEO: 'It could not be downloaded from this app. Check that the app opens from the internet, then retry.',
  FAILED_PROCESSING_AUDIO: 'Its sound could not be processed. Export it with AAC audio at 48 kHz or less.',
  FAILED_PROCESSING_VIDEO: 'It could not be processed. Export it as an MP4 with H.264 video.',
  INVALID_ASPEC_RATIO: 'Its shape is not allowed. Use something between 1:100 and 10:1.',
  INVALID_BIT_RATE: 'Its bitrate is too high. Export it at 100 Mbps or less.',
  INVALID_DURATION: 'It is too long. Threads allows 5 minutes.',
  INVALID_FRAME_RATE: 'Its frame rate is not allowed. Export it at 23 to 60 frames a second.',
  INVALID_AUDIO_CHANNELS: 'Its sound has too many channels. Export it in stereo or mono.',
  INVALID_AUDIO_CHANNEL_LAYOUT: 'Its sound has too many channels. Export it in stereo or mono.',
}

async function requireUsable(job: Job, { status, error_message }: ContainerCheck, filename = 'this post'): Promise<void> {
  if (status === 'EXPIRED') {
    // A day late, so whether it should still go out is for a person to decide.
    throw new PlatformError('unavailable', 'Threads did not publish this within 24 hours, so nothing was posted. Retry if it should still go out.')
  }
  if (status !== 'ERROR') return

  const retryable = error_message === 'FAILED_DOWNLOADING_VIDEO'
  // State outlives automatic retries, and a failed container stays failed, so the retry has to build new ones.
  if (retryable) await job.saveState({})
  const reason = PROCESSING_ERRORS[error_message ?? ''] ?? 'It did not say why. Retry, or use another file.'
  throw new PlatformError('media', `Threads could not process ${filename}. ${reason}`, { retryable })
}

// ----------------------------------------------------------------- publish

async function send(job: Job, state: State, container: string): Promise<PublishResult> {
  await job.saveState({ ...state, container, sent: true })
  try {
    return finish(job, await requestPublish(job, container))
  } catch (error) {
    if (!(error instanceof PlatformError)) throw error
    if (error.delivered === 'no' && state.sent) {
      // This answers the second call. The first is still unanswered, and may have gone through.
      throw new PlatformError(error.code, `${error.message} An earlier try may have gone through, so check the account.`, { delivered: 'maybe' })
    }
    if (error.delivered === 'no') {
      // A clear refusal: nothing went out, so an automatic retry starts from the finished container.
      await job.saveState({ ...state, container, sent: false })
      throw error
    }
    // No clear answer. Threads can say whether the container went out, so ask once before leaving it to a person.
    const { status } = await checkContainer(job, container).catch(() => ({ status: '' }))
    const id = status === 'PUBLISHED' ? await publishedId(job, container) : null
    if (!id) throw error
    return finish(job, id)
  }
}

async function requestPublish(job: Job, container: string): Promise<string> {
  const { id } = await callThreads(job.fetch, userUrl(job, 'threads_publish'), post(job, { creation_id: container }), idSchema, {
    publishes: true,
    timeoutMs: 60_000,
  })
  return id
}

/**
 * The id of a post that is already live. Threads documents that publishing a
 * PUBLISHED container again posts nothing and returns the existing post's id.
 */
const publishedId = (job: Job, container: string): Promise<string | null> => requestPublish(job, container).catch(() => null)

/** The post is live, so nothing that goes wrong here may look like a failure. */
async function finish(job: Job, id: string): Promise<PublishResult> {
  const url = `${THREADS_GRAPH}/v1.0/${id}?fields=permalink`
  const found = await callThreads(job.fetch, url, { headers: bearer(job.credentials.accessToken) }, z.object({ permalink: z.string() })).catch(() => null)
  return { kind: 'published', externalId: id, url: found?.permalink ?? null }
}

// ------------------------------------------------------------ before posting

function requireReachableMedia({ env, media }: Job): void {
  if (media.length === 0) return
  const url = URL.canParse(env.PUBLIC_URL) ? new URL(env.PUBLIC_URL) : null
  const isLocal = /^(localhost|127\..*|\[::1\]|.*\.local(host)?)$/.test(url?.hostname ?? '')
  if (url?.protocol === 'https:' && !isLocal) return
  throw new PlatformError(
    'media',
    `Threads downloads images and videos from the internet, and this app is running at ${env.PUBLIC_URL}, which it cannot reach. Post this from the deployed app. Posts with only text work from here.`,
  )
}

const quotaSchema = z.object({
  data: z.array(z.object({ quota_usage: z.number(), config: z.object({ quota_total: z.number() }) })).catch([]),
})

async function requireQuota(job: Job): Promise<void> {
  const url = userUrl(job, 'threads_publishing_limit?fields=quota_usage,config')
  const { data } = await callThreads(job.fetch, url, { headers: bearer(job.credentials.accessToken) }, quotaSchema)
  const [quota] = data
  if (quota && quota.quota_usage >= quota.config.quota_total) throw dailyLimitError(quota.config.quota_total)
}

const userUrl = ({ channel }: Job, path: string) => `${THREADS_GRAPH}/v1.0/${channel.externalId}/${path}`

const post = ({ credentials }: Job, fields: Record<string, string>): RequestInit => ({
  method: 'POST',
  headers: bearer(credentials.accessToken),
  body: new URLSearchParams(fields),
})
