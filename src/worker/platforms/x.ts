import { z } from 'zod'
import { PlatformError } from './errors'
import type { PlatformAdapter, PublishJob, PublishMedia, PublishResult } from './types'
import { requestTokens, requestX, type XCredentials } from './x-api'

// https://docs.x.com/x-api/media/quickstart/media-upload-chunked
// X takes segments of up to 8 MB. Its own SDK examples use 4, which also keeps memory low.
const SEGMENT_BYTES = 4 * 1024 * 1024
const MAX_ALT_CHARS = 1000
/** A long upload hands over to a new run after this, well before a queue job is cut off at 15 minutes. */
const RUN_BUDGET_MS = 4 * 60_000
const RESUME_SECONDS = 10

const uploadSchema = z.object({
  id: z.string(),
  /** How many bytes X has. */
  sent: z.number().int().nonnegative(),
  step: z.enum(['sending', 'processing', 'ready']),
})
type Upload = z.infer<typeof uploadSchema>

const stateSchema = z.object({
  /** One per media item, in the post's order. */
  uploads: z.array(uploadSchema).default([]),
  /** Set just before the request that creates the post. */
  creating: z.boolean().default(false),
})
type State = z.infer<typeof stateSchema>

const mediaSchema = z.object({
  data: z.object({
    id: z.string().min(1),
    processing_info: z
      .object({
        state: z.string(),
        check_after_secs: z.number().optional(),
        // Not in the current reference, but the older API sent it.
        error: z.object({ message: z.string().optional() }).optional(),
      })
      .optional(),
  }),
})
type ProcessingInfo = z.infer<typeof mediaSchema>['data']['processing_info']

const createdSchema = z.object({ data: z.object({ id: z.string().min(1) }) })

type XJob = PublishJob<XCredentials>
type Pending = Extract<PublishResult, { kind: 'pending' }>

export const x: PlatformAdapter<XCredentials> = {
  platform: 'x',
  mayHaveSent: (state) => Boolean(state.creating),

  async publish(job) {
    const state = stateSchema.parse(job.state ?? {})
    if (state.creating) {
      throw new PlatformError('connection_lost', 'The last run stopped while the post was being sent to X. It may be live.', { delivered: 'maybe' })
    }
    return (await prepareMedia(job, state)) ?? createPost(job, state)
  },

  // Tokens last two hours. This leaves room for the longest run.
  refreshWithinMs: 30 * 60_000,

  async refresh({ env, fetch, credentials }) {
    const { accessToken, refreshToken, tokenExpiresAt } = await requestTokens(
      env,
      fetch,
      { grant_type: 'refresh_token', refresh_token: credentials.refreshToken },
      'X ended the access for this account. Reconnect it, then retry.',
    )
    return { credentials: { accessToken, refreshToken: refreshToken ?? credentials.refreshToken }, tokenExpiresAt }
  },
}

/** Uploads whatever `state` does not have yet. Returns `pending` when there is more to do in a later run. */
async function prepareMedia(job: XJob, state: State): Promise<Pending | null> {
  const deadline = Date.now() + RUN_BUDGET_MS
  for (const [index, item] of job.media.entries()) {
    const upload = (state.uploads[index] ??= await startUpload(job, item))
    if (upload.step === 'ready') continue
    const waitSeconds = upload.step === 'sending' ? await sendFile(job, item, upload, deadline) : await checkProcessing(job, item, upload)
    if (waitSeconds === null) continue
    const message = upload.step === 'sending' ? `Uploading ${item.filename} to X.` : `X is processing ${item.filename}.`
    return { kind: 'pending', state: { ...state }, retryInSeconds: waitSeconds, message }
  }
  return null
}

async function startUpload(job: XJob, item: PublishMedia): Promise<Upload> {
  const { data } = await requestMedia(job, item, 'POST', '/2/media/upload/initialize', {
    media_type: item.mime,
    media_category: item.kind === 'video' ? 'tweet_video' : 'tweet_image',
    total_bytes: item.bytes,
  })
  return { id: data.id, sent: 0, step: 'sending' }
}

/**
 * Sends the rest of the file. Returns null once the media can go in a post, or
 * the seconds to wait before a new run carries on from `upload`.
 */
async function sendFile(job: XJob, item: PublishMedia, upload: Upload, deadline: number): Promise<number | null> {
  const startedAt = upload.sent
  try {
    while (upload.sent < item.bytes) {
      if (upload.sent > startedAt && Date.now() > deadline) return 1
      await sendSegment(job, item, upload)
    }
    const { data } = await requestMedia(job, item, 'POST', `/2/media/upload/${upload.id}/finalize`)
    upload.step = 'processing'
    return await settle(job, item, upload, data.processing_info)
  } catch (error) {
    // Pick up where it broke, as long as each run gets further than the last.
    const worthResuming = error instanceof PlatformError && error.retryable && upload.step === 'sending' && upload.sent > startedAt
    if (!worthResuming) throw error
    return error.retryAfterSeconds ?? RESUME_SECONDS
  }
}

async function sendSegment(job: XJob, item: PublishMedia, upload: Upload): Promise<void> {
  const length = Math.min(SEGMENT_BYTES, item.bytes - upload.sent)
  const bytes = await item.read(upload.sent, length)
  if (bytes.byteLength !== length) {
    throw new PlatformError('media', `${item.filename} could not be read in full from the library. Upload it again, then retry.`)
  }
  const form = new FormData()
  form.set('segment_index', String(upload.sent / SEGMENT_BYTES))
  form.set('media', new Blob([bytes], { type: 'application/octet-stream' }), 'segment')
  await requestX({
    ...common(job, item),
    method: 'POST',
    path: `/2/media/upload/${upload.id}/append`,
    body: form,
    schema: z.unknown(),
    timeoutMs: 60_000,
  })
  upload.sent += length
}

async function checkProcessing(job: XJob, item: PublishMedia, upload: Upload): Promise<number | null> {
  const { data } = await requestMedia(job, item, 'GET', `/2/media/upload?command=STATUS&media_id=${upload.id}`)
  return settle(job, item, upload, data.processing_info)
}

/** Acts on what X says about its processing. Returns the same as `sendFile`. */
async function settle(job: XJob, item: PublishMedia, upload: Upload, info: ProcessingInfo): Promise<number | null> {
  if (info?.state === 'failed') {
    const reason = info.error?.message ? ` X said: "${info.error.message.slice(0, 300)}"` : ''
    const fix = item.kind === 'video' ? 'Export it as an MP4 with H.264 video and AAC audio' : 'Save it again as a JPEG or PNG'
    throw new PlatformError('media', `X could not process ${item.filename}.${reason} ${fix}, replace it, then retry.`)
  }
  if (info && info.state !== 'succeeded') return Math.max(1, info.check_after_secs ?? 5)
  await addAltText(job, item, upload)
  upload.step = 'ready'
  return null
}

async function addAltText(job: XJob, item: PublishMedia, upload: Upload): Promise<void> {
  // X takes descriptions for images only.
  const text = item.alt.trim()
  if (item.kind !== 'image' || !text) return
  await requestX({
    ...common(job, item),
    method: 'POST',
    path: '/2/media/metadata',
    body: { id: upload.id, metadata: { alt_text: { text: text.slice(0, MAX_ALT_CHARS).toWellFormed() } } },
    schema: z.unknown(),
  })
}

async function createPost(job: XJob, state: State): Promise<PublishResult> {
  const mediaIds = state.uploads.map((upload) => upload.id)
  await job.saveState({ ...state, creating: true })
  try {
    const { data } = await requestX({
      fetch: job.fetch,
      accessToken: job.credentials.accessToken,
      method: 'POST',
      path: '/2/tweets',
      body: { ...(job.text && { text: job.text }), ...(mediaIds.length > 0 && { media: { media_ids: mediaIds } }) },
      schema: createdSchema,
      step: 'post',
      publishes: true,
      // Giving up early leaves a person to find out whether it was posted, so wait longer than usual.
      timeoutMs: 60_000,
    })
    return { kind: 'published', externalId: data.id, url: `https://x.com/${job.channel.handle.replace(/^@/, '')}/status/${data.id}` }
  } catch (error) {
    if (error instanceof PlatformError && error.delivered === 'no') {
      // X refused it, so the record must not say it may be live. The refusal
      // matters more than this write: if it fails, a person is asked to check.
      await job.saveState({ ...state }).catch(() => undefined)
    }
    throw error
  }
}

const common = (job: XJob, item: PublishMedia) => ({
  fetch: job.fetch,
  accessToken: job.credentials.accessToken,
  step: 'media' as const,
  file: item.filename,
})

const requestMedia = (job: XJob, item: PublishMedia, method: 'GET' | 'POST', path: string, body?: object) =>
  requestX({ ...common(job, item), method, path, body, schema: mediaSchema })
