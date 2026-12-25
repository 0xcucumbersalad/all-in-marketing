import { z } from 'zod'
import { type Blob, blobSchema, type BlueskyCredentials, xrpc, type XrpcCall, XrpcError } from './bluesky-api'
import { PlatformError } from './errors'
import type { PublishJob, PublishMedia } from './types'

// Video goes to Bluesky's video service in parts. The service converts it,
// stores the result on the account's own server with the token we hand over,
// and gives back the blob to post. Lexicons: app/bsky/video/*.json.

const SERVICE = 'https://video.bsky.app'
const TOKEN_SECONDS = 30 * 60
const GIVE_UP_AFTER_MS = 60 * 60_000

/** Saved between runs. Everything uploaded so far can be picked up again from it. */
export interface VideoState {
  /** The open upload. */
  uploadId?: string
  /** The conversion, once every part is in. */
  jobId?: string
  jobStartedAt?: number
}

export type VideoResult = { ready: true; blob: Blob } | { ready: false; state: VideoState; retryInSeconds: number; message: string }

const jobStatusSchema = z.object({
  jobId: z.string(),
  state: z.string(),
  blob: blobSchema.nullish(),
  error: z.string().nullish(),
  failureCode: z.string().nullish(),
})
type JobStatus = z.output<typeof jobStatusSchema>

const uploadSchema = z.object({
  jobId: z.string(),
  partSizeBytes: z.number().int().positive(),
  receivedParts: z.array(z.number()).default([]),
  state: z.string().default('created'),
  completedJobId: z.string().optional(),
})
type Upload = z.output<typeof uploadSchema>

type Job = Pick<PublishJob<BlueskyCredentials>, 'fetch' | 'credentials'>
type Save = (state: VideoState) => Promise<void>

export async function prepareVideo(job: Job, video: PublishMedia, state: VideoState, save: Save): Promise<VideoResult> {
  if (state.jobId) return checkJob(job, video, state, save)

  const upload = (state.uploadId && (await findUpload(job, video, state.uploadId))) || (await startUpload(job, video, save))
  if (upload.state === 'finishing') return waiting({ uploadId: upload.jobId }, 5)
  if (upload.completedJobId) return checkJob(job, video, { jobId: upload.completedJobId, jobStartedAt: Date.now() }, save)

  await sendMissingParts(job, video, upload)
  return finishUpload(job, video, upload.jobId)
}

// ------------------------------------------------------------------ upload

async function startUpload(job: Job, video: PublishMedia, save: Save): Promise<Upload> {
  const upload = await callService(job, video, {
    method: 'app.bsky.video.startUpload',
    verb: 'POST',
    json: {
      sizeBytes: video.bytes,
      mimeType: video.mime,
      durationMs: video.durationMs ?? undefined,
      width: video.width ?? undefined,
      height: video.height ?? undefined,
    },
    answer: uploadSchema,
  })
  await save({ uploadId: upload.jobId })
  return upload
}

/** Null when the upload is no use any more and has to start again. */
async function findUpload(job: Job, video: PublishMedia, uploadId: string): Promise<Upload | null> {
  const upload = await callService(
    job,
    video,
    { method: 'app.bsky.video.getUploadStatus', verb: 'GET', params: { jobId: uploadId }, answer: uploadSchema },
    ['UploadNotFound'],
  )
  return upload && !['failed', 'aborted', 'expired'].includes(upload.state) ? upload : null
}

/** One part in memory at a time. Sending a part twice is harmless. */
async function sendMissingParts(job: Job, video: PublishMedia, upload: Upload): Promise<void> {
  const token = await serviceToken(job)
  const received = new Set(upload.receivedParts)
  for (let offset = 0, part = 1; offset < video.bytes; offset += upload.partSizeBytes, part++) {
    if (received.has(part)) continue
    const bytes = await video.read(offset, Math.min(upload.partSizeBytes, video.bytes - offset))
    await callService(job, video, {
      method: 'app.bsky.video.uploadPart',
      verb: 'POST',
      params: { jobId: upload.jobId, partNumber: String(part) },
      file: { bytes, mime: 'application/octet-stream' },
      token,
      timeoutMs: 120_000,
      answer: z.unknown(),
    })
  }
}

async function finishUpload(job: Job, video: PublishMedia, uploadId: string): Promise<VideoResult> {
  // The service keeps this request's token to store the converted video, so it is a fresh one.
  const finished = await callService(
    job,
    video,
    {
      method: 'app.bsky.video.finishUpload',
      verb: 'POST',
      json: { jobId: uploadId },
      timeoutMs: 120_000,
      answer: z.object({ completedJobId: z.string(), jobStatus: jobStatusSchema }),
    },
    ['UploadNotReady', 'MissingParts'],
  )
  // The next run asks which parts arrived and carries on from there.
  if (!finished) return waiting({ uploadId }, 5)
  // A file that was sent before comes back converted.
  if (finished.jobStatus.blob) return { ready: true, blob: finished.jobStatus.blob }
  return waiting({ jobId: finished.completedJobId, jobStartedAt: Date.now() }, 5)
}

// -------------------------------------------------------------- conversion

async function checkJob(job: Job, video: PublishMedia, state: VideoState, save: Save): Promise<VideoResult> {
  const status = await readJob(job, state.jobId!)
  // Checked before the state: a file converted earlier is reported as an error, with its blob.
  if (status?.blob) return { ready: true, blob: status.blob }
  if (!status?.state) {
    await save({})
    throw new PlatformError('media', `Bluesky lost ${video.filename} while processing it. It needs uploading again.`, { retryable: true })
  }
  if (status.state === 'JOB_STATE_FAILED') {
    await save({})
    if (status.failureCode === 'pds_upload_failure') {
      throw new PlatformError('media', `Bluesky could not store ${video.filename} on the account's server.`, { retryable: true })
    }
    throw refused(video, status.error ?? status.failureCode ?? undefined)
  }

  const startedAt = state.jobStartedAt ?? Date.now()
  const elapsed = Date.now() - startedAt
  if (elapsed > GIVE_UP_AFTER_MS) {
    await save({})
    throw new PlatformError('media', `Bluesky has been processing ${video.filename} for over an hour, so we stopped waiting. Retry to upload it again.`)
  }
  return waiting({ jobId: state.jobId, jobStartedAt: startedAt }, Math.min(60, Math.max(5, Math.round(elapsed / 10_000))))
}

/** Needs no token. A refusal can still carry a finished job, so its body is read too. */
async function readJob(job: Job, jobId: string): Promise<JobStatus | null> {
  const answer = await xrpc({
    fetch: job.fetch,
    host: SERVICE,
    method: 'app.bsky.video.getJobStatus',
    verb: 'GET',
    params: { jobId },
    answer: z.unknown(),
  }).catch((error: unknown) => {
    if (error instanceof XrpcError) return error.body
    throw error
  })
  return z.object({ jobStatus: jobStatusSchema }).safeParse(answer).data?.jobStatus ?? jobStatusSchema.safeParse(answer).data ?? null
}

const waiting = (state: VideoState, retryInSeconds: number): VideoResult => ({
  ready: false,
  state,
  retryInSeconds,
  message: 'Bluesky is processing the video.',
})

// ------------------------------------------------------------------- calls

type ServiceCall<S extends z.ZodType> = Omit<XrpcCall<S>, 'fetch' | 'host'>

function callService<S extends z.ZodType>(job: Job, video: PublishMedia, call: ServiceCall<S>): Promise<z.output<S>>
function callService<S extends z.ZodType>(job: Job, video: PublishMedia, call: ServiceCall<S>, expected: string[]): Promise<z.output<S> | null>
/** Puts refusals into words, except the `expected` ones, which give null. */
async function callService<S extends z.ZodType>(job: Job, video: PublishMedia, call: ServiceCall<S>, expected: string[] = []): Promise<z.output<S> | null> {
  // Outside the try: a refusal here comes from the account's server and is about its sign-in.
  const token = call.token ?? (await serviceToken(job))
  try {
    return await xrpc({ ...call, fetch: job.fetch, host: SERVICE, token })
  } catch (error) {
    if (!(error instanceof XrpcError)) throw error
    if (expected.includes(error.code)) return null
    throw explainVideo(error, video)
  }
}

/** Lets the video service store a file on the account's server, and nothing else. */
async function serviceToken({ fetch, credentials }: Job): Promise<string> {
  const { token } = await xrpc({
    fetch,
    host: credentials.pds,
    method: 'com.atproto.server.getServiceAuth',
    verb: 'GET',
    token: credentials.accessJwt,
    params: {
      aud: `did:web:${new URL(credentials.pds).hostname}`,
      lxm: 'com.atproto.repo.uploadBlob',
      exp: String(Math.floor(Date.now() / 1000) + TOKEN_SECONDS),
    },
    answer: z.object({ token: z.string() }),
  })
  return token
}

// ------------------------------------------------------------------ errors

function explainVideo(error: XrpcError, video: PublishMedia): PlatformError {
  switch (error.code) {
    case 'DailyLimitExceeded':
      return new PlatformError('media', "This account has used up Bluesky's daily allowance for video. Retry tomorrow.")
    case 'TooManyOpenUploads':
    case 'ServiceOverloaded':
      return new PlatformError('unavailable', "Bluesky's video service is busy.", { retryable: true })
    case 'UploadNotFound':
    case 'UploadExpired':
    case 'UploadAborted':
    case 'UploadNotReady':
    case 'UploadAlreadyCompleted':
    case 'PartSizeMismatch':
    case 'InvalidPartNumber':
      return new PlatformError('media', `The upload of ${video.filename} to Bluesky was interrupted.`, { retryable: true })
    case 'UploadForbidden':
      return new PlatformError('media', `Bluesky does not let this account upload video (${error.message}). Confirm the account's email address at bsky.app, then retry.`)
  }
  // A refused token here is the short-lived one, not the account's sign-in.
  if (error.status === 401) return new PlatformError('unavailable', `Bluesky's video service refused the upload (${error.message}).`, { retryable: true })
  return refused(video, error.code || error.message, error.message)
}

const REASONS: Record<string, string> = {
  video_too_long: 'is longer than Bluesky allows, which is 10 minutes',
  VideoTooLong: 'is longer than Bluesky allows, which is 10 minutes',
  VideoTooLarge: 'is larger than Bluesky allows, which is 300 MB, or than what is left of its daily allowance',
  encoded_video_too_large: 'is still too large after Bluesky converted it',
  pds_upload_unsupported_blob_size: "is larger than this account's server accepts",
  bad_aspect_ratio: 'has a shape Bluesky does not accept. It is too tall or too wide',
  BadAspectRatio: 'has a shape Bluesky does not accept. It is too tall or too wide',
  unsupported_codec: 'is in a format Bluesky cannot read. Export it as H.264 MP4',
  UnsupportedContentType: 'is in a format Bluesky cannot read. Export it as H.264 MP4',
}

function refused(video: PublishMedia, reason = 'no reason given', detail = reason): PlatformError {
  const known = REASONS[reason]
  return new PlatformError('media', known ? `${video.filename} ${known}.` : `Bluesky could not process ${video.filename} (${detail}).`)
}
