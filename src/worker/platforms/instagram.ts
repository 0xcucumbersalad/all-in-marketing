import { createHash } from 'node:crypto'
import { z } from 'zod'
import { log } from '../lib/http'
import { PlatformError } from './errors'
import type { PageCredentials } from './facebook'
import { type GraphClient, graphClient, GraphError, type GraphParams, IG, requirePublicUrl, toPlatformError } from './meta-graph'
import type { PlatformAdapter, PublishJob, PublishMedia, PublishResult } from './types'

// Instagram publishes in steps: a container per image or video, one more
// around them for a carousel, a wait while Instagram downloads and processes
// them, then media_publish. Every id is saved as soon as it is known.
// https://developers.facebook.com/documentation/instagram-platform/content-publishing

type Job = PublishJob<PageCredentials>

const containerSchema = z.object({ id: z.string(), ready: z.boolean() })
type Container = z.infer<typeof containerSchema>

interface ContainerStatus {
  status_code?: 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'EXPIRED' | 'ERROR'
  /** On ERROR, a sentence with the error subcode in it. */
  status?: string
}

const stateSchema = z.object({
  /** What the containers were made from. Edited text needs new ones. */
  fingerprint: z.string(),
  startedAt: z.number(),
  /** One per image or video, in order. */
  items: z.array(containerSchema),
  carousel: containerSchema.optional(),
  polls: z.number(),
  /** When media_publish was last called, until Instagram gives a clear answer. */
  calledAt: z.number().optional(),
  calls: z.number(),
  /** How often we have looked for that answer. */
  checks: z.number(),
  mediaId: z.string().optional(),
})
type State = z.infer<typeof stateSchema>

const MAX_ALT_CHARS = 1_000
/** Containers last 24 hours. */
const CONTAINER_LIFETIME_MS = 23 * 3_600_000
/** About half an hour. */
const MAX_POLLS = 30
const MAX_CALLS = 2
/** Looks at the container after a dropped call, 30 seconds apart. Instagram may still be publishing at the first few. */
const CHECKS_BEFORE_RESEND = 3
const MAX_CHECKS = 5
const CLOCK_SLACK_MS = 60_000

export const instagram: PlatformAdapter<PageCredentials> = {
  platform: 'instagram',
  async publish(job) {
    const run = new Run(job)
    const saved = stateSchema.safeParse(job.state).data
    if (saved?.mediaId) return run.published(saved.mediaId)
    if (saved?.calledAt) {
      const outcome = await run.settle(saved, saved.calledAt)
      if (outcome !== 'not_published') return outcome
    }
    const isUsable = saved?.fingerprint === run.fingerprint && Date.now() - saved.startedAt < CONTAINER_LIFETIME_MS
    return run.advance(isUsable ? saved : run.freshState())
  },
}

class Run {
  readonly fingerprint: string
  private readonly graph: GraphClient
  private readonly user: string

  constructor(private readonly job: Job) {
    const { env, fetch, credentials, channel, text, media, options } = job
    this.graph = graphClient({ env, fetch, platform: 'Instagram', token: credentials.pageToken })
    this.user = channel.externalId
    const content = [text, options.instagramShareReelToFeed, media.map((item) => [item.publicUrl, item.alt])]
    this.fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('base64url')
  }

  freshState(): State {
    return { fingerprint: this.fingerprint, startedAt: Date.now(), items: [], polls: 0, calls: 0, checks: 0 }
  }

  /** Takes the post as far as it can go now: to published, or to the next wait. */
  async advance(initial: State): Promise<PublishResult> {
    let state = await this.createItems(initial)

    const items = await this.refresh(state.items)
    if (!items) return this.startOver()
    state = { ...state, items }
    if (!items.every((item) => item.ready)) return this.wait(state)

    if (items.length > 1) {
      let carousel = state.carousel
      if (!carousel) {
        carousel = await this.createCarousel(items)
        await this.job.saveState({ ...state, carousel })
      }
      const [refreshed] = (await this.refresh([carousel])) ?? []
      if (!refreshed) return this.startOver()
      state = { ...state, carousel: refreshed }
      if (!refreshed.ready) return this.wait(state)
    }
    return this.send(state)
  }

  // -------------------------------------------------------------- containers

  private async createItems(state: State): Promise<State> {
    const { media, env, text, options } = this.job
    if (state.items.length === media.length) return state
    requirePublicUrl(env, 'Instagram')
    const caption = text || undefined
    let next = state
    for (const item of media.slice(state.items.length)) {
      const params =
        media.length > 1
          ? { ...carouselItem(item), is_carousel_item: true }
          : item.kind === 'video'
            ? { media_type: 'REELS', video_url: item.publicUrl, caption, share_to_feed: options.instagramShareReelToFeed ?? true }
            : { image_url: item.publicUrl, caption, alt_text: altText(item) }
      const container = await this.createContainer(params).catch((error) => {
        throw media.length > 1 ? aboutFile(error, item) : error
      })
      next = { ...next, items: [...next.items, container] }
      await this.job.saveState(next)
    }
    return next
  }

  private createCarousel(items: Container[]): Promise<Container> {
    return this.createContainer({ media_type: 'CAROUSEL', children: items.map((item) => item.id).join(','), caption: this.job.text || undefined })
  }

  private async createContainer(params: GraphParams): Promise<Container> {
    const { id } = await this.graph.post<{ id: string }>(`${this.user}/media`, params, { timeoutMs: 60_000 })
    return { id, ready: false }
  }

  /** Asks about the containers that were not ready yet. Null when one has expired. */
  private async refresh(containers: Container[]): Promise<Container[] | null> {
    const statuses = await Promise.all(containers.map((container) => (container.ready ? null : this.readStatus(container.id))))
    const failed = statuses.findIndex((status) => status?.status_code === 'ERROR')
    if (failed >= 0) throw await this.containerFailed(statuses[failed]?.status, containers.length > 1 ? this.job.media[failed] : undefined)
    if (statuses.some((status) => status?.status_code === 'EXPIRED')) return null
    return containers.map((container, i) => ({ ...container, ready: container.ready || statuses[i]?.status_code === 'FINISHED' }))
  }

  private readStatus(id: string): Promise<ContainerStatus> {
    return this.graph.get(id, { fields: 'status_code,status' })
  }

  /** A failed container stays failed, so its id is dropped and a retry makes new ones. */
  private async containerFailed(status: string | undefined, item: PublishMedia | undefined): Promise<PlatformError> {
    await this.job.saveState({})
    const subcode = Number(status?.match(/\b2207\d{3}\b/)?.[0])
    const known = Object.values<number>(IG).includes(subcode)
    const error = known
      ? toPlatformError({ error_subcode: subcode, message: status }, { platform: 'Instagram' })
      : new PlatformError('media', `Instagram could not process the media${status ? ` (${status})` : ''}. Replace the file, then retry.`)
    return item ? aboutFile(error, item) : error
  }

  private async wait(state: State): Promise<PublishResult> {
    if (state.polls >= MAX_POLLS) {
      await this.job.saveState({})
      throw new PlatformError('media', 'Instagram was still processing the media after half an hour. Check that any video is an MP4 or MOV with H.264 or HEVC video and AAC sound, then retry.')
    }
    const hasVideo = this.job.media.some((item) => item.kind === 'video')
    return {
      kind: 'pending',
      state: { ...state, polls: state.polls + 1 },
      // Images take seconds. For video, Meta asks for no more than one check a minute.
      retryInSeconds: Math.min(60, (hasVideo ? 15 : 3) * 2 ** state.polls),
      message: hasVideo ? 'Instagram is processing the video.' : 'Instagram is processing the images.',
    }
  }

  /** An expired container was never published, so making new ones is safe. */
  private startOver(): PublishResult {
    return { kind: 'pending', state: {}, retryInSeconds: 1, message: 'The upload to Instagram expired before it was published. Uploading again.' }
  }

  // ----------------------------------------------------------------- publish

  private async send(state: State): Promise<PublishResult> {
    const sent: State = { ...state, calledAt: Date.now(), calls: state.calls + 1, checks: 0 }
    await this.job.saveState(sent)

    let answer: { id?: string; config_issue?: string }
    try {
      answer = await this.graph.post(`${this.user}/media_publish`, { creation_id: containerOf(state)?.id }, { publishes: true, timeoutMs: 90_000 })
    } catch (error) {
      if (!(error instanceof PlatformError) || error.delivered === 'maybe') return this.askAgain(sent, error)
      const subcode = error instanceof GraphError ? error.subcode : undefined
      const isGone = subcode === IG.containerGone || subcode === IG.mediaExpired || subcode === IG.mediaNotFound
      // Clearly refused, so the marker goes: a retry may send again. A failed save only costs an extra check.
      await this.job.saveState(isGone ? {} : { ...state, calledAt: undefined }).catch(() => undefined)
      throw subcode === IG.quotaUsedUp ? await this.quotaUsedUp(error) : error
    }
    if (!answer.id) return this.askAgain(sent)
    if (answer.config_issue) log('warn', 'instagram_partly_published', { channel: this.job.channel.id, issue: answer.config_issue })
    await this.job.saveState({ ...sent, mediaId: answer.id }).catch(() => undefined)
    return this.published(answer.id)
  }

  /**
   * media_publish was called and its answer is missing. The container knows
   * whether it was published, so nothing is sent again until it says no.
   */
  async settle(state: State, calledAt: number): Promise<PublishResult | 'not_published'> {
    const container = containerOf(state)
    if (!container) return 'not_published'
    let answer: ContainerStatus
    try {
      answer = await this.readStatus(container.id)
    } catch (error) {
      return this.askAgain(state, error)
    }
    switch (answer.status_code) {
      case 'PUBLISHED':
        return this.findPublished(container.id, calledAt)
      case 'EXPIRED':
        return this.startOver()
      case 'ERROR':
        throw await this.containerFailed(answer.status, undefined)
      case 'FINISHED':
        if (state.checks >= CHECKS_BEFORE_RESEND && state.calls < MAX_CALLS) return 'not_published'
    }
    return this.askAgain(state)
  }

  private askAgain(state: State, error?: unknown): PublishResult {
    if (state.checks < MAX_CHECKS) {
      return {
        kind: 'pending',
        state: { ...state, checks: state.checks + 1 },
        retryInSeconds: 30,
        message: 'The connection to Instagram dropped while the post was being sent. Checking whether it is live.',
        maybeSent: true,
      }
    }
    throw new PlatformError(
      error instanceof PlatformError && error.code === 'auth' ? 'auth' : 'connection_lost',
      'The connection to Instagram dropped while the post was being sent, and Instagram has not said whether it went out. It may be live.',
      { delivered: 'maybe' },
    )
  }

  async published(mediaId: string): Promise<PublishResult> {
    const media = await this.graph.get<{ permalink?: string }>(mediaId, { fields: 'permalink' }, { timeoutMs: 10_000 }).catch(() => null)
    return { kind: 'published', externalId: mediaId, url: media?.permalink ?? null }
  }

  /** A container does not say which post it became, so the post is found by its time and caption. */
  private async findPublished(containerId: string, calledAt: number): Promise<PublishResult> {
    const recent = await this.graph
      .get<{ data?: { id: string; caption?: string; permalink?: string; timestamp: string }[] }>(`${this.user}/media`, { fields: 'id,caption,permalink,timestamp', limit: 10 })
      .catch(() => null)
    const caption = this.job.text.trim()
    const post = recent?.data?.find((item) => Date.parse(item.timestamp) >= calledAt - CLOCK_SLACK_MS && (item.caption ?? '').trim() === caption)
    return { kind: 'published', externalId: post?.id ?? containerId, url: post?.permalink ?? null }
  }

  // ------------------------------------------------------------------- quota

  private async quotaUsedUp(refusal: PlatformError): Promise<PlatformError> {
    try {
      const { total, freeAt } = await this.readQuota()
      const when = new Date(freeAt).toLocaleString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
      return new PlatformError('rate_limited', `This account has used all ${total} posts Instagram allows through apps in 24 hours. The next one can go out after ${when} UTC.`, {
        retryable: true,
        retryAfterSeconds: Math.max(60, Math.ceil((freeAt - Date.now()) / 1000)),
      })
    } catch {
      return refusal
    }
  }

  /**
   * The limit covers a moving 24 hours, so a place opens when the oldest post
   * leaves it. Meta only counts posts since a given time, so that time is
   * found by halving, to within about 25 minutes.
   */
  private async readQuota(): Promise<{ total: number; freeAt: number }> {
    const read = async (since?: number) => {
      const { data } = await this.graph.get<{ data: { quota_usage: number; config: { quota_total: number; quota_duration: number } }[] }>(
        `${this.user}/content_publishing_limit`,
        { fields: 'quota_usage,config', since },
      )
      if (!data[0]) throw new Error('No quota returned.')
      return data[0]
    }
    const { quota_total: total, quota_duration: duration } = (await read()).config
    let full = Math.floor(Date.now() / 1000) - duration
    let open = full + duration
    for (let i = 0; i < 6; i++) {
      const middle = Math.floor((full + open) / 2)
      if ((await read(middle)).quota_usage >= total) full = middle
      else open = middle
    }
    return { total, freeAt: (open + duration) * 1000 }
  }
}

/** The container that becomes the post. */
const containerOf = (state: State): Container | undefined => state.carousel ?? state.items[0]

/** Says which file of several a media problem is about. */
const aboutFile = <E>(error: E, item: PublishMedia): E | PlatformError =>
  error instanceof PlatformError && error.code === 'media' ? new PlatformError('media', `${item.filename}: ${error.message}`, error) : error

const carouselItem = (item: PublishMedia): GraphParams =>
  item.kind === 'video' ? { media_type: 'VIDEO', video_url: item.publicUrl } : { image_url: item.publicUrl, alt_text: altText(item) }

const altText = (item: PublishMedia) => [...item.alt].slice(0, MAX_ALT_CHARS).join('') || undefined
