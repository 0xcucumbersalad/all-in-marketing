import { z } from 'zod'
import { findUrls } from '../../shared/text'
import { PlatformError } from './errors'
import { type GraphClient, graphClient, type GraphParams, requirePublicUrl } from './meta-graph'
import type { PlatformAdapter, PublishJob, PublishResult } from './types'

/** Also what Instagram accounts store: Meta reaches them through their Page. */
export interface PageCredentials {
  pageToken: string
}

type Job = PublishJob<PageCredentials>

const stateSchema = z.object({
  /** Uploaded but unpublished photos, by media URL. */
  photos: z.record(z.string(), z.object({ id: z.string(), at: z.number() })).default({}),
  /** Set just before the post is sent, and cleared only when Facebook clearly refuses it. */
  sending: z.boolean().optional(),
  postId: z.string().optional(),
  videoId: z.string().optional(),
  polls: z.number().default(0),
})
type State = z.infer<typeof stateSchema>

/** Facebook deletes unpublished photos after about 24 hours. */
const PHOTO_LIFETIME_MS = 23 * 3_600_000
const VIDEO_POLL_SECONDS = 30
const MAX_VIDEO_POLLS = 40

export const facebook: PlatformAdapter<PageCredentials> = {
  platform: 'facebook',
  mayHaveSent: (state) => Boolean(state.sending || state.postId || state.videoId),
  async publish(job) {
    const graph = graphClient({ env: job.env, fetch: job.fetch, platform: 'Facebook', token: job.credentials.pageToken })
    const state = stateSchema.safeParse(job.state ?? {}).data ?? { photos: {}, polls: 0 }

    if (state.postId) return published(graph, state.postId)
    if (state.videoId) return followVideo(job, graph, state, state.videoId)
    if (state.sending) {
      throw new PlatformError('connection_lost', 'The app stopped while the post was being sent to Facebook. It may be live.', { delivered: 'maybe' })
    }

    if (job.media.length > 0) requirePublicUrl(job.env, 'Facebook')
    const video = job.media.find((item) => item.kind === 'video')
    if (video) {
      const id = await send(job, graph, state, 'videos', { file_url: video.publicUrl, description: job.text || undefined })
      return followVideo(job, graph, state, id)
    }
    const { photos, ids } = await uploadPhotos(job, graph, state)
    const id = await send(job, graph, { ...state, photos }, 'feed', ids.length > 0 ? photoPost(job.text, ids) : textPost(job.text))
    return published(graph, id)
  },
}

function textPost(text: string): GraphParams {
  const link = findUrls(text)[0]?.value
  // A post that is only a link needs no text repeating it under the preview.
  return { message: text.trim() === link ? undefined : text, link }
}

const photoPost = (text: string, ids: string[]): GraphParams => ({
  message: text || undefined,
  attached_media: ids.map((id) => ({ media_fbid: id })),
})

async function uploadPhotos(job: Job, graph: GraphClient, state: State) {
  let photos = Object.fromEntries(Object.entries(state.photos).filter(([, photo]) => Date.now() - photo.at < PHOTO_LIFETIME_MS))
  const ids: string[] = []
  for (const item of job.media) {
    let photo = photos[item.publicUrl]
    if (!photo) {
      const { id } = await graph.post<{ id: string }>(
        `${job.channel.externalId}/photos`,
        { url: item.publicUrl, published: false, alt_text_custom: item.alt || undefined },
        { timeoutMs: 60_000 },
      )
      photo = { id, at: Date.now() }
      photos = { ...photos, [item.publicUrl]: photo }
      await job.saveState({ ...state, photos })
    }
    ids.push(photo.id)
  }
  return { photos, ids }
}

/** The one request that makes the post public. Returns the id of the post or video. */
async function send(job: Job, graph: GraphClient, state: State, edge: 'feed' | 'videos', params: GraphParams): Promise<string> {
  await job.saveState({ ...state, sending: true })
  // From here on a failed save must not hide what Facebook answered. It leaves
  // the marker in place, which errs towards asking a person.
  const save = (next: State) => job.saveState(next).catch(() => undefined)
  try {
    const { id } = await graph.post<{ id?: string }>(`${job.channel.externalId}/${edge}`, params, { publishes: true, timeoutMs: edge === 'videos' ? 120_000 : 60_000 })
    if (!id) throw new PlatformError('connection_lost', 'Facebook took the post but did not say where it is. It may be live.', { delivered: 'maybe' })
    await save({ ...state, ...(edge === 'videos' ? { videoId: id } : { postId: id }) })
    return id
  } catch (error) {
    if (error instanceof PlatformError && error.delivered === 'no') await save(state)
    throw error
  }
}

/** Facebook accepts a video before it has processed it, and it is not live until that is done. */
async function followVideo(job: Job, graph: GraphClient, state: State, videoId: string): Promise<PublishResult> {
  const { status } = await graph
    .get<{ status?: { video_status?: string; processing_phase?: { error?: { message?: string } } } }>(videoId, { fields: 'status' })
    .catch(() => ({ status: undefined }))
  const phase = status?.video_status ?? ''

  if (['error', 'expired', 'upload_failed'].includes(phase)) {
    await job.saveState({ photos: {}, polls: 0 })
    const reason = status?.processing_phase?.error?.message
    throw new PlatformError('media', `Facebook could not process the video${reason ? `: ${reason}` : '.'} Replace the file, then retry.`)
  }
  // Only `ready` means live. No answer and words we do not know are not a yes.
  if (phase !== 'ready') {
    if (state.polls >= MAX_VIDEO_POLLS) {
      throw new PlatformError('connection_lost', 'Facebook took the video but has not said that it is live. It may still appear, so check the Page.', { delivered: 'maybe' })
    }
    return {
      kind: 'pending',
      state: { ...state, sending: undefined, videoId, polls: state.polls + 1 },
      retryInSeconds: VIDEO_POLL_SECONDS,
      message: 'Facebook is processing the video.',
      maybeSent: true,
    }
  }

  const pageId = job.channel.externalId
  const [postId, permalink] = await Promise.all([readField(graph, videoId, 'post_id'), readField(graph, videoId, 'permalink_url')])
  const url = permalink ?? `/${pageId}/videos/${videoId}`
  return {
    kind: 'published',
    // Ads promote a post by its full id, which joins the Page and the post.
    externalId: postId?.includes('_') ? postId : `${pageId}_${postId ?? videoId}`,
    url: new URL(url, 'https://www.facebook.com').toString(),
  }
}

const published = async (graph: GraphClient, postId: string): Promise<PublishResult> => ({
  kind: 'published',
  externalId: postId,
  url: (await readField(graph, postId, 'permalink_url')) ?? `https://www.facebook.com/${postId}`,
})

/** For details of a post that is already live, where a failure must not look like a failed post. */
async function readField(graph: GraphClient, id: string, field: string): Promise<string | null> {
  try {
    const node = await graph.get<Record<string, unknown>>(id, { fields: field }, { timeoutMs: 10_000 })
    const value = node[field]
    return typeof value === 'string' && value ? value : null
  } catch {
    return null
  }
}
